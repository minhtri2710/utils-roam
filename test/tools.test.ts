// Tool results, the guide and the summary in a real session worker, with the real coding tools on this machine.
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import {
	builtInPlugin,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxToolCall, ROOT_CONVERSATION_ID } from "@earendil-works/pi-roam/v1/worker";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

let dir: string;
let server: TestServer;
let h: TestHarness;
const settings = (value: unknown) =>
	writeFile(join(dir, "pi-utils.json"), typeof value === "string" ? value : JSON.stringify(value));

before(async () => {
	dir = await realpath(await mkdtemp(join(tmpdir(), "utils-roam-")));
	process.env.PI_CODING_AGENT_DIR = dir;
	server = await testServer({ plugins: [ROOT, TEST_MODEL_PROVIDER] }, context);
	const machine = await server.host.root(
		async (ctx) => (await ctx.get(OneThing, { kind: ThisDevice.name })).thing.value,
		context,
	);
	h = await testHarness(
		server,
		{
			plugins: [ROOT, builtInPlugin("environments"), builtInPlugin("tools")],
			location: { machine: machine as MachineId, folder: dir } as never,
		},
		context,
	);
});
after(async () => {
	await h?.close(context);
	await server?.close(context);
	delete process.env.PI_CODING_AGENT_DIR;
	await rm(dir, { recursive: true, force: true });
});

/** What the model gets back of one call of `tool`. */
async function call(tool: string, args: Record<string, unknown>) {
	h.respond([
		fauxAssistantMessage([fauxToolCall(tool, args as never)], { stopReason: "toolUse" }),
		fauxAssistantMessage("ok"),
	]);
	await h.ask("go", context);
	return h.results().at(-1)!;
}

it("shows the head and tail of a long output, within the tool's limits, the exit code kept", async () => {
	const { text, isError } = await call("bash", { command: "seq 1 5000; printf 'x\\ry\\n'; exit 3" });
	assert.ok(isError);
	assert.ok(text.startsWith("1\n2\n"), text.slice(0, 200));
	assert.match(text, /\n665\n\[\.\.\. 3004 lines omitted \(lines 666-3669, .*Full output, 5001 lines: \//);
	assert.match(text, /\n5000\ny\n/);
	assert.match(text, /exited with code 3/);
	assert.doesNotMatch(text, /Output truncated/);
});

it("keeps a long output within the byte limit too", async () => {
	const { text } = await call("bash", { command: "for i in $(seq 1 900); do printf '%0200d\\n' $i; done" });
	assert.match(text, /^0+1\n/);
	assert.match(text, /lines omitted/);
	assert.match(text, /0900\n/);
	assert.doesNotMatch(text, /Output truncated/);
});

it("shows no terminal codes of the output file, and gives a script all of it", async () => {
	const command = "printf '\\033[31mred\\033[0m\\n'; seq 1 5000";
	const { text } = await call("bash", { command });
	assert.ok(text.startsWith("red\n1\n"), JSON.stringify(text.slice(0, 40)));
	const code = `const r = await tools.bash(${JSON.stringify({ command })}); return [r.truncated, r.output]`;
	const script = (await call("codemode", { code })).text;
	const all = `red\n${Array.from({ length: 5000 }, (_, i) => `${i + 1}\n`).join("")}`;
	assert.deepEqual(JSON.parse(script.slice(script.indexOf("["))), [false, all]);
});

it("adds the diff to an edit", async () => {
	await writeFile(join(dir, "a.txt"), "one\ntwo\n");
	const { text } = await call("edit", { path: "a.txt", edits: [{ oldText: "two", newText: "three" }] });
	assert.match(text, /Successfully replaced[\s\S]*-2 two\n\+2 three/);
	await settings({ editDiff: { enabled: false } });
	const off = await call("edit", { path: "a.txt", edits: [{ oldText: "three", newText: "four" }] });
	assert.doesNotMatch(off.text, /four/);
	await settings({});
});

it("fails a script's cut read, not a page of it, nor the model's own read", async () => {
	await writeFile(join(dir, "long.txt"), "line\n".repeat(3000));
	const caught = (args: string) =>
		call("codemode", {
			code: `try { return "got " + (await tools.read(${args})).length } catch (e) { return String(e) }`,
		});
	assert.match((await caught('{ path: "long.txt" }')).text, /read cut long\.txt/);
	assert.match((await caught('{ path: "long.txt", limit: 10 }')).text, /got \d+/);
	assert.equal((await call("read", { path: "long.txt" })).isError, false);
});

it("adds the code mode rules while they are on, keeping the last good settings", async () => {
	assert.equal(h.sections().get("codemode_guidelines"), undefined);
	await settings({ codemodeGuide: { enabled: true } });
	await call("bash", { command: "true" });
	assert.match(h.sections().get("codemode_guidelines") ?? "", /Promise\.allSettled/);
	await settings("{");
	await call("bash", { command: "true" });
	assert.match(h.sections().get("codemode_guidelines") ?? "", /Promise\.allSettled/);
	await settings({});
});

it("compacts with its own prompt, and with Pi Roam's when that fails", async () => {
	const open = await h.harness(context);
	const conversation = (await open.durable.conversation(ROOT_CONVERSATION_ID, context))!;
	const compact = async (...answers: ReturnType<typeof fauxAssistantMessage>[]) => {
		h.respond([fauxAssistantMessage("w".repeat(120_000))]);
		await h.ask("a long one", context);
		h.respond([fauxAssistantMessage("fine")]);
		await h.ask("and another", context);
		const prompts: string[] = [];
		h.respond(
			answers.map((answer) => ({ messages }) => {
				prompts.push(JSON.stringify(messages));
				return answer;
			}),
		);
		await open.durable.waitForTask(await conversation.compact("keep names", context), context);
		return { prompts, shown: JSON.stringify((await conversation.context(context)).messages) };
	};
	await settings({ compact: { enabled: true } });
	const own = await compact(fauxAssistantMessage("<analysis>a</analysis><summary>OURS</summary>"));
	assert.equal(own.prompts.length, 1);
	assert.match(own.prompts[0]!, /Respond with TEXT ONLY[\s\S]*Additional Instructions:\\nkeep names/);
	assert.match(own.shown, /OURS/);
	assert.doesNotMatch(own.shown, /<analysis>/);

	const failed = await compact(
		fauxAssistantMessage("", { stopReason: "error", errorMessage: "400 bad request" }),
		fauxAssistantMessage("BUILT IN"),
	);
	assert.equal(failed.prompts.length, 2);
	assert.match(failed.prompts[1]!, /context summarization assistant/);
	assert.match(failed.shown, /BUILT IN/);
});

it("compacts an idle conversation shortly before its cache expires, unless a new request came first", async () => {
	const open = await h.harness(context);
	const conversation = (await open.durable.conversation(ROOT_CONVERSATION_ID, context))!;
	const shown = async () => JSON.stringify((await conversation.context(context)).messages);
	const turn = (text: string, cacheSeconds: number) => {
		h.respond([
			(_sent, _options, _state, model) => {
				Object.assign(model, { promptCache: { short: cacheSeconds } });
				return fauxAssistantMessage(text);
			},
			fauxAssistantMessage("IDLE SUMMARY"),
		]);
		return h.ask("go", context);
	};
	const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
	const idleCompact = { minTokens: 1, minCacheTtlSeconds: 10 };

	// Due a second after the run (an 11 second cache, less the ten seconds of margin).
	await settings({ idleCompact });
	await turn("w".repeat(120_000), 11);
	await settings({ idleCompact: { ...idleCompact, minTokens: 1_000_000_000 } });
	await turn("next", 11);
	await wait(1500);
	assert.doesNotMatch(await shown(), /IDLE SUMMARY/);

	await settings({ idleCompact });
	await turn("last", 11);
	assert.doesNotMatch(await shown(), /IDLE SUMMARY/);
	for (let tries = 0; tries < 50 && !(await shown()).includes("IDLE SUMMARY"); tries++) await wait(100);
	assert.match(await shown(), /IDLE SUMMARY/);
	await settings({});
});

it("compacts again after a run that ended while the idle compaction was still working", async () => {
	const open = await h.harness(context);
	const conversation = (await open.durable.conversation(ROOT_CONVERSATION_ID, context))!;
	const shown = async () => JSON.stringify((await conversation.context(context)).messages);
	const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
	let summarizing = false;
	const answer = () => fauxAssistantMessage("w".repeat(120_000));
	await settings({ idleCompact: { minTokens: 1, minCacheTtlSeconds: 10 } });
	h.respond([
		(_sent, _options, _state, model) => {
			Object.assign(model, { promptCache: { short: 11 } });
			return answer();
		},
		async () => {
			summarizing = true;
			await wait(700);
			return fauxAssistantMessage("FIRST SUMMARY");
		},
		answer(),
		fauxAssistantMessage("SECOND SUMMARY"),
	]);
	await h.ask("go", context);
	while (!summarizing) await wait(20);
	await h.ask("meanwhile", context);
	for (let tries = 0; tries < 40 && !(await shown()).includes("SECOND SUMMARY"); tries++) await wait(100);
	assert.match(await shown(), /SECOND SUMMARY/);
	await settings({});
});
