// What the model and scripts get of a read, a bash command and an edit.
import { stripVTControlCharacters } from "node:util";
import type { Context } from "@earendil-works/pi-roam/v1";
import {
	type ConversationId,
	type ExecutionEnv,
	hook,
	type ToolExecutionResult,
	ToolTask,
} from "@earendil-works/pi-roam/v1/worker";
import type { Config } from "./config.ts";
import { headTailView, withEditDiff } from "./head-tail.ts";

/** Durable's limits of a tool that sets none. */
const MAX_LINES = 2000;
const MAX_BYTES = 50 * 1024;

export function toolOutput(
	config: () => Config,
	envOf: (conversation: ConversationId, context: Context) => Promise<ExecutionEnv | undefined>,
) {
	return hook(ToolTask, {
		afterTool: async (call, result, api, context) => {
			if (call.name === "read") return call.parent === undefined ? undefined : cutRead(call.arguments.path, result);
			if (call.name === "edit") return config().editDiff ? withDiff(result) : undefined;
			// A script gets `structuredOutput`, never the text.
			if (call.name !== "bash" || call.parent !== undefined || !config().bashOutput) return undefined;
			const { truncated, fullOutputPath } = (result.structuredOutput ?? {}) as Partial<{
				truncated: boolean;
				fullOutputPath: string;
			}>;
			if (!truncated || fullOutputPath === undefined) return undefined;
			const limits = (await api.agent(context)).tools.find(({ name }) => name === "bash")?.outputLimits;
			const env = await envOf(api.conversationId, context);
			// A file that can't be read leaves the tail as it is.
			const shown = env && (await headAndTail(env, fullOutputPath, limits ?? {}, context).catch(() => undefined));
			return shown === undefined ? undefined : withText(result, shown);
		},
	});
}

/** A cut read in a script is an error, so the script never takes the part for the whole file. */
function cutRead(path: unknown, result: ToolExecutionResult): ToolExecutionResult | undefined {
	if (result.isError || !result.diagnostics?.some(({ code }) => code === "truncated")) return undefined;
	const text = `read cut ${String(path)}: it is too long to return whole. To change the file use edit; to view more, page with offset and limit.`;
	return { isError: true, output: [{ type: "text", text }] };
}

function withDiff(result: ToolExecutionResult): ToolExecutionResult | undefined {
	const text = textOf(result);
	const { diff } = (result.details ?? {}) as { diff?: string };
	return result.isError || !diff || text === undefined ? undefined : withText(result, withEditDiff(text, diff));
}

/** The head and tail of the output file at `path`, read on the machine the command ran on. */
async function headAndTail(
	env: ExecutionEnv,
	path: string,
	limits: { readonly maxLines?: number; readonly maxBytes?: number },
	context: Context,
): Promise<string> {
	// Room for the marker, which names the path three times: past the limits Durable would cut the head off again.
	const maxLines = (limits.maxLines ?? MAX_LINES) - 3;
	const maxBytes = (limits.maxBytes ?? MAX_BYTES) - 512 - 3 * Buffer.byteLength(path);
	const file = got(await env.openBinaryReader(path, undefined, context));
	try {
		const { size } = got(await file.info(context));
		const { newlines } = got(await file.scanLines({ startLine: 0 }, context));
		const read = async (from: number, length: number) => Buffer.from(got(await file.read(from, length, context)));
		const headBytes = Math.floor(maxBytes / 3) + 4;
		const tailBytes = Math.min(size, maxBytes - Math.floor(maxBytes / 3) + 1);
		const tail = await read(size - tailBytes, tailBytes);
		const lines = newlines + (tail.at(-1) === 10 ? 0 : 1);
		const shown = headTailView(await read(0, headBytes), tail, size, lines, path, maxLines, maxBytes);
		// The file is raw; Durable takes these out of the output it shows.
		return stripVTControlCharacters(shown).replace(/[^\P{Cc}\t\n]/gu, "");
	} finally {
		await file.close(context);
	}
}

function got<T>(result: { ok: true; value: T } | { ok: false; error: Error }): T {
	if (!result.ok) throw result.error;
	return result.value;
}

const textOf = ({ output }: ToolExecutionResult) => output?.find((block) => block.type === "text")?.text;

function withText(result: ToolExecutionResult, text: string): ToolExecutionResult {
	const at = result.output?.findIndex(({ type }) => type === "text");
	return {
		...result,
		output: (result.output ?? []).map((block, index) => (index === at ? { type: "text", text } : block)),
	};
}
