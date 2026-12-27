// Compaction with pi-utils' prompt. Any failure returns nothing, and Pi Roam's own summary runs.
import { type Context, reportError } from "@earendil-works/pi-roam/v1";
import {
	type Api,
	type AssistantMessage,
	CompactionTask,
	type HookApi,
	hook,
	type Message,
	type Model,
	recordUsage,
	uuidv7,
} from "@earendil-works/pi-roam/v1/worker";
import type { OpenHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { PROMPT_HEAD, PROMPT_TAIL } from "./compact-prompt.ts";
import type { Config } from "./config.ts";

const RESULT_MAX_CHARS = 2000;

export function compact(
	config: () => Config,
	harness: () => OpenHarness | undefined,
	modelOf: (spec: string, api: HookApi) => Model<Api> | undefined,
) {
	return hook(CompactionTask, {
		beforeCompact: async ({ messages, instructions }, api, context) => {
			const { enabled, model: spec } = config().compact;
			if (!enabled) return undefined;
			try {
				const { model: ref, thinkingLevel } = await api.agent(context);
				const model =
					(spec === undefined ? undefined : modelOf(spec, api)) ??
					(ref && api.models.getModel(ref.provider, ref.modelId));
				if (model === undefined) return undefined;
				const prompt = buildPrompt(serialize(messages), instructions);
				const answer = await api.models.completeSimple(
					model,
					{ messages: [{ role: "user", content: prompt, timestamp: api.now() }] },
					{
						cacheRetention: "none",
						sessionId: uuidv7(),
						...(context.abortSignal && { signal: context.abortSignal }),
						...(model.reasoning && thinkingLevel !== "off" && { reasoning: thinkingLevel }),
					},
				);
				await record(harness(), api, answer, context);
				return { kind: "summary", summary: summaryOf(answer) };
			} catch (error) {
				if (context.abortSignal?.aborted) throw error;
				reportError("utils: the summary failed, Pi Roam's own runs instead", error, context);
				return undefined;
			}
		},
	});
}

async function record(open: OpenHarness | undefined, api: HookApi, answer: AssistantMessage, context: Context) {
	const { provider, model, usage } = answer;
	await open?.durable.commit(
		(tx) => recordUsage(tx, api.conversationId, "models", `${provider}/${model}`, usage),
		context,
	);
}

function summaryOf({ stopReason, errorMessage, content }: AssistantMessage): string {
	if (stopReason !== "stop") throw new Error(errorMessage ?? `the answer ended with ${stopReason}`);
	const summary = extractSummary(content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n"));
	if (summary === "") throw new Error("the summary was empty");
	return summary;
}

export function buildPrompt(conversation: string, instructions?: string): string {
	const extra = instructions?.trim();
	// A quoted tag must not end the conversation's block.
	const quoted = conversation.replace(/<(?=\s*(?:\/\s*)?conversation\b)/gi, "&lt;");
	return [
		`<conversation>\n${quoted}\n</conversation>\n\n`,
		PROMPT_HEAD,
		extra ? `\nAdditional Instructions:\n${extra}\n` : "",
		PROMPT_TAIL,
	].join("");
}

/** The conversation as text, tool results cut as Pi Roam's own summary cuts them; an earlier summary is its first message. */
export function serialize(messages: readonly Message[]): string {
	const parts: string[] = [];
	for (const message of messages) {
		if (message.role === "system") continue;
		const content =
			typeof message.content === "string" ? [{ type: "text" as const, text: message.content }] : message.content;
		const text = content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n");
		if (message.role === "user" && text) parts.push(`[User]: ${text}`);
		if (message.role === "toolResult" && text) {
			const over = text.length - RESULT_MAX_CHARS;
			parts.push(
				`[Tool result]: ${over > 0 ? `${text.slice(0, RESULT_MAX_CHARS)}\n\n[... ${over} more characters truncated]` : text}`,
			);
		}
		if (message.role !== "assistant") continue;
		if (text) parts.push(`[Assistant]: ${text}`);
		const calls = content.flatMap((block) =>
			block.type === "toolCall" ? [`${block.name}(${JSON.stringify(block.arguments)})`] : [],
		);
		if (calls.length > 0) parts.push(`[Assistant tool calls]: ${calls.join("; ")}`);
	}
	return parts.join("\n\n");
}

/** What goes in the session: the last <summary> body, or the reply without its analysis when the model wrote no such tag. */
export function extractSummary(text: string) {
	let analysisDepth = 0,
		summaryDepth = 0,
		summaryStart = -1,
		lastSummary: string | undefined;
	for (const match of text.matchAll(/<\/?(analysis|summary)>/giu)) {
		const closing = match[0][1] === "/",
			tag = match[1].toLowerCase();
		if (summaryDepth > 0) {
			if (tag === "summary") {
				summaryDepth += closing ? -1 : 1;
				if (summaryDepth === 0) {
					lastSummary = text.slice(summaryStart, match.index).trim();
				}
			}
			continue;
		}
		if (tag === "analysis") {
			if (closing) analysisDepth = Math.max(0, analysisDepth - 1);
			else analysisDepth++;
		} else if (closing && analysisDepth === 0 && lastSummary !== undefined) {
			// The close before was only quoted in the summary.
			lastSummary = text.slice(summaryStart, match.index).trim();
		} else if (!closing && analysisDepth === 0) {
			summaryStart = (match.index ?? 0) + match[0].length;
			summaryDepth = 1;
		}
	}
	if (lastSummary !== undefined) return lastSummary;
	if (summaryDepth > 0 && summaryStart >= 0) return text.slice(summaryStart).trim();
	return text.replace(/<analysis>[\s\S]*?(?:<\/analysis>|$)/giu, "").trim();
}
