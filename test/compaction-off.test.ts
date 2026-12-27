// Idle compaction in a session whose settings, another plugin's, switch automatic compaction off.
import assert from "node:assert/strict";
import { cp, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { TEST_MODEL_PROVIDER, testHarness, testServer } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, ROOT_CONVERSATION_ID } from "@earendil-works/pi-roam/v1/worker";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const FIXTURE = fileURLToPath(new URL("./fixtures/compaction-off", import.meta.url));

it("compacts no idle conversation while compaction is switched off, but one a person asks for", async (t) => {
	const dir = await realpath(await mkdtemp(join(tmpdir(), "utils-roam-")));
	t.after(() => rm(dir, { recursive: true, force: true }));
	// Outside this plugin: plugins never lie inside one another.
	const off = join(dir, "compaction-off");
	await cp(FIXTURE, off, { recursive: true });
	process.env.PI_CODING_AGENT_DIR = dir;
	t.after(() => delete process.env.PI_CODING_AGENT_DIR);
	await writeFile(join(dir, "pi-utils.json"), '{"idleCompact":{"minTokens":1,"minCacheTtlSeconds":10}}');
	const server = await testServer({ plugins: [ROOT, off, TEST_MODEL_PROVIDER] }, context);
	t.after(() => server.close(context));
	const h = await testHarness(server, { plugins: [ROOT, off] }, context);
	t.after(() => h.close(context));
	const open = await h.harness(context);
	const conversation = (await open.durable.conversation(ROOT_CONVERSATION_ID, context))!;
	const shown = async () => JSON.stringify((await conversation.context(context)).messages);
	const turn = async (summary: string) => {
		h.respond([
			(_sent, _options, _state, model) => {
				Object.assign(model, { promptCache: { short: 11 } });
				return fauxAssistantMessage("w".repeat(120_000));
			},
			fauxAssistantMessage(summary),
		]);
		await h.ask("go", context);
	};
	const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

	await turn("A SUMMARY");
	await turn("A SUMMARY");
	// Due a second after the run.
	await wait(2500);
	assert.doesNotMatch(await shown(), /A SUMMARY/);
	await open.durable.waitForTask(await conversation.compact(undefined, context), context);
	assert.match(await shown(), /A SUMMARY/);

	// The conversation's own setting goes before the session's.
	await conversation.configure({ compaction: { enabled: true } }, context);
	await turn("IDLE SUMMARY");
	for (let tries = 0; tries < 50 && !(await shown()).includes("IDLE SUMMARY"); tries++) await wait(100);
	assert.match(await shown(), /IDLE SUMMARY/);
});
