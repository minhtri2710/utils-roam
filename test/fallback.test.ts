// The fallback on a session whose settings are the real agent thing's, so setModel is written and followed for real.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	constant,
	BACKGROUND_CONTEXT as context,
	method,
	nul,
	obj,
	oneOf,
	plugin,
	union,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { conversationKey, ModelChoice, ThinkingLevel } from "@earendil-works/pi-roam/v1/harness";
import type { ProviderId } from "@earendil-works/pi-roam/v1/providers";
import {
	builtInPlugin,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import {
	fauxAssistantMessage,
	fauxToolCall,
	LiveDoc,
	ROOT_CONVERSATION_ID,
	type RunEnd,
	withChordHost,
} from "@earendil-works/pi-roam/v1/worker";
import { parseConfig } from "../src/config.ts";
import { fallBack } from "../src/model-fallback.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const LEVELS = { easy: [{ model: "faux/faux-1" }, { model: "elsewhere/faux-thinking" }] };
const LIMIT = "You have hit your usage limit";

let dir: string;
let server: TestServer;
let h: TestHarness;
let asked: string[] = [];
/** What each of those requests sent. */
let read: string[] = [];

const settings = (value: unknown) => writeFile(join(dir, "pi-utils.json"), JSON.stringify(value));

before(async () => {
	dir = await mkdtemp(join(tmpdir(), "utils-roam-"));
	process.env.PI_CODING_AGENT_DIR = dir;
	server = await testServer({ plugins: [ROOT, TEST_MODEL_PROVIDER] }, context);
});
beforeEach(async (t) => {
	asked = [];
	read = [];
	await settings({ levels: LEVELS });
	h = await testHarness(server, { plugins: [ROOT], settings: "agent thing" }, context);
	(t as { after(fn: () => Promise<void>): void }).after(() => h.close(context));
});
after(async () => {
	await server?.close(context);
	delete process.env.PI_CODING_AGENT_DIR;
	await rm(dir, { recursive: true, force: true });
});

const step = (error?: string) => (sent: unknown, _options: unknown, _state: unknown, model: { id: string }) => {
	asked.push(model.id);
	read.push(JSON.stringify(sent));
	return error === undefined
		? fauxAssistantMessage("answered")
		: fauxAssistantMessage("", { stopReason: "error", errorMessage: error });
};

/** The conversation once nothing changed for a while. */
async function settled() {
	const { durable } = await h.harness(context);
	const live = () => durable.snapshot(LiveDoc, ROOT_CONVERSATION_ID, context);
	for (let quiet = 0, seen = -1; quiet < 10; quiet++) {
		await new Promise((resolve) => setTimeout(resolve, 100));
		if (asked.length !== seen || (await live())?.run !== undefined) quiet = 0;
		seen = asked.length;
	}
	const agent = await (await durable.conversation(ROOT_CONVERSATION_ID, context))!.agent(context);
	return { model: agent.model?.modelId, failure: (await live())?.runFailure?.reason };
}

const Level = oneOf("easy", "medium", "hard");
/** The contract as Swarm, Orchestrator and Teamwork have it, written out: they find Utils by this name and version. */
const Levels = plugin("beowulf.utils").local("levels", {
	version: 1,
	params: {},
	members: { pick: method(obj({ level: Level, thinking: ThinkingLevel }), union([ModelChoice, nul()])) },
});
const pick = (level: "easy" | "medium" | "hard") =>
	h.host.root(async (ctx) => {
		const answer = await (await ctx.get(Levels, {}, { readyTimeout: 2000 })).pick({ level, thinking: "low" }, ctx);
		return answer && [answer.model, answer.thinking];
	}, context);

it("passes a failed model over for other plugins with fallback off, and switches nothing", async () => {
	await settings({ levels: LEVELS, modelFallback: { enabled: false } });
	h.respond([step(LIMIT), step()]);
	await h.ask("hello", context);
	assert.deepEqual(await settled(), { model: "faux-1", failure: "model_error" });
	assert.deepEqual(asked, ["faux-1"]);
	assert.deepEqual(await pick("easy"), ["faux-thinking", "low"]);
});

it("passes a subagent's failed model over for other plugins, and switches neither agent", async () => {
	const first = h;
	h = await testHarness(server, { plugins: [ROOT, builtInPlugin("subagents")], settings: "agent thing" }, context);
	try {
		const code = 'return await tools.pi__subagents__tools__spawn({ name: "ann", task: "ANN_TASK", wait: true })';
		let spawned = false;
		h.respond(
			Array.from({ length: 8 }, () => (...request: Parameters<ReturnType<typeof step>>) => {
				const { messages } = request[0] as { messages: readonly { role: string }[] };
				if (JSON.stringify(messages.find(({ role }) => role === "user")).includes("ANN_TASK"))
					return step(LIMIT)(...request);
				if (spawned) return fauxAssistantMessage("ok");
				spawned = true;
				return fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" });
			}) as never,
		);
		await h.ask("hello", context);
		assert.deepEqual(await settled(), { model: "faux-1", failure: undefined });
		assert.deepEqual(asked, ["faux-1"], "the subagent asked once");
		assert.deepEqual(await pick("easy"), ["faux-thinking", "low"]);
	} finally {
		await h.close(context);
		h = first;
	}
});

it("tells other plugins a level's model as the settings are now", async () => {
	await h.harness(context);
	assert.deepEqual(await pick("easy"), ["faux-1", "low"]);
	assert.equal(await pick("hard"), null);
	await settings({ levels: { ...LEVELS, hard: [{ model: "faux/faux-thinking", thinking: "high" }] } });
	assert.deepEqual(await pick("hard"), ["faux-thinking", "high"]);

	h.respond([step(LIMIT), step()]);
	await h.ask("hello", context);
	await settled();
	assert.deepEqual(await pick("easy"), ["faux-thinking", "low"], "the failed model cools down");
});

it("goes on once on the level's next model, and stays there", async () => {
	h.respond([step(LIMIT), step(), step()]);
	await h.ask("hello", context);
	assert.deepEqual(await settled(), { model: "faux-thinking", failure: undefined });
	assert.deepEqual(asked, ["faux-1", "faux-thinking"]);
	await h.ask("again", context);
	assert.deepEqual(asked, ["faux-1", "faux-thinking", "faux-thinking"]);
});

it("ends when every model failed, and still skips them after a restart", async () => {
	h.respond([step(LIMIT), step(LIMIT), step(), step(LIMIT), step()]);
	await h.ask("hello", context);
	assert.deepEqual(await settled(), { model: "faux-thinking", failure: "model_error" });
	assert.deepEqual(asked, ["faux-1", "faux-thinking"]);
	await h.restart(context);
	await h.ask("fine", context);
	await h.ask("fails again", context);
	assert.deepEqual(await settled(), { model: "faux-thinking", failure: "model_error" });
	assert.deepEqual(asked, ["faux-1", "faux-thinking", "faux-thinking", "faux-thinking"]);
});

it("leaves a refused request, a model in no level and the setting off alone", async () => {
	for (const [config, error] of [
		[{ levels: LEVELS }, "401 unauthorized"],
		[{ levels: { hard: [{ model: "faux/faux-thinking" }] } }, LIMIT],
		[{ levels: LEVELS, modelFallback: { enabled: false } }, LIMIT],
	] as const) {
		asked = [];
		await settings(config);
		h.respond([step(error), step()]);
		await h.ask("hello", context);
		assert.deepEqual(await settled(), { model: "faux-1", failure: "model_error" });
		assert.deepEqual(asked, ["faux-1"]);
	}
});

it("ends the run with the provider's own error when money ran out, and switches nothing", async () => {
	// The second is one Pi Roam itself asks again for, a few times.
	for (const [error, most] of [
		["402 quota exceeded", 1],
		["429 spending limit reached", 4],
	] as const) {
		asked = [];
		h.respond(Array.from({ length: most }, () => step(error)));
		await h.ask("hello", context);
		assert.deepEqual(await settled(), { model: "faux-1", failure: "model_error" });
		assert.deepEqual(asked, Array(most).fill("faux-1"));
		const { durable } = await h.harness(context);
		const live = await durable.snapshot(LiveDoc, ROOT_CONVERSATION_ID, context);
		assert.equal(live?.runFailure?.detail, error);
	}
});

it("never switches after a stop", async () => {
	const { durable } = await h.harness(context);
	h.respond([
		async () => {
			asked.push("faux-1");
			await new Promise((resolve) => setTimeout(resolve, 300));
			return fauxAssistantMessage("", { stopReason: "error", errorMessage: LIMIT });
		},
		step(),
	]);
	const asking = h.ask("hello", context);
	while (asked.length === 0) await new Promise((resolve) => setTimeout(resolve, 10));
	await (await durable.conversation(ROOT_CONVERSATION_ID, context))!.abort(context);
	await asking;
	assert.deepEqual(await settled(), { model: "faux-1", failure: "aborted" });
	assert.deepEqual(asked, ["faux-1"]);
});

/** Chooses a model as a person does in the session's settings, and waits until the conversation runs on it. */
async function choose(model: string, thinking: "off" | "high") {
	const open = await h.harness(context);
	const conversation = (await open.durable.conversation(ROOT_CONVERSATION_ID, context))!;
	const { provider } = (await conversation.agent(context)).model!;
	const configure = withTicks(open.objects!.agent, "configure")!;
	const chosen = { provider, model, thinking } as never;
	await h.host.root(
		(ctx) => configure.setModel({ conversation: conversationKey(ROOT_CONVERSATION_ID), model: chosen }, ctx),
		context,
	);
	for (;;) {
		const agent = await conversation.agent(context);
		if (agent.model?.modelId === model && agent.thinkingLevel === thinking) return;
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
}

it("leaves a model someone chose while the failing request ran, and does not take it for the failed one", async () => {
	h.respond([
		async () => {
			asked.push("faux-1");
			await choose("faux-thinking", "high");
			return fauxAssistantMessage("", { stopReason: "error", errorMessage: LIMIT });
		},
		step(),
	]);
	await h.ask("hello", context);
	assert.deepEqual(await settled(), { model: "faux-thinking", failure: "model_error" });
	assert.deepEqual(asked, ["faux-1"]);
});

it("leaves a model someone chose while the compaction before a request failed", async () => {
	h.respond([
		fauxAssistantMessage("w".repeat(600_000)),
		async (...request: Parameters<ReturnType<typeof step>>) => {
			await choose("faux-thinking", "high");
			return step(LIMIT)(...request);
		},
		step(),
	]);
	await h.ask("a long one", context);
	await h.ask("hello", context);
	assert.deepEqual(await settled(), { model: "faux-thinking", failure: "model_error" });
	assert.deepEqual(asked, ["faux-1"], "the summary's request alone");
	assert.deepEqual(await pick("easy"), ["faux-thinking", "low"], "the model that failed cools down");
});

it("does not take the model of a compaction someone starts meanwhile for the one a request failed on", async () => {
	const { durable } = await h.harness(context);
	const compacting = Promise.withResolvers<void>();
	let compaction: Promise<unknown> | undefined;
	h.respond([
		fauxAssistantMessage("w".repeat(120_000)),
		async (...request: Parameters<ReturnType<typeof step>>) => {
			await choose("faux-thinking", "high");
			const conversation = (await durable.conversation(ROOT_CONVERSATION_ID, context))!;
			compaction = conversation.compact(undefined, context).then((task) => durable.waitForTask(task, context));
			await compacting.promise;
			return step(LIMIT)(...request);
		},
		() => {
			compacting.resolve();
			return fauxAssistantMessage("summary");
		},
		step(),
	]);
	await h.ask("a long one", context);
	await h.ask("hello", context);
	await compaction;
	assert.deepEqual(await settled(), { model: "faux-thinking", failure: "model_error" });
	assert.deepEqual(asked, ["faux-1"]);
});

it("goes on with the next model when the compaction before a request failed", async () => {
	h.respond([fauxAssistantMessage("w".repeat(600_000)), step(LIMIT), step(), step()]);
	await h.ask("a long one", context);
	await h.ask("hello", context);
	assert.equal((await settled()).model, "faux-thinking");
	assert.deepEqual(asked.slice(0, 2), ["faux-1", "faux-thinking"]);
});

it("leaves a model someone chose while the failing request was still prepared", async () => {
	const slow = join(dir, "slow");
	await mkdir(slow);
	const files = {
		"plugin.json": JSON.stringify({
			name: "test.slow",
			version: "0.1.0",
			title: "Slow",
			description: "A slow prompt section",
			requires: ["pi.harness"],
		}),
		"package.json": JSON.stringify({
			name: "slow",
			version: "0.1.0",
			type: "module",
			private: true,
			engines: { node: ">=26.15.1" },
			peerDependencies: { "@earendil-works/pi-roam": "^1.11.0" },
		}),
		"worker.ts": `import { defineFacet } from "@earendil-works/pi-roam/v1";
import { defineExtension, section } from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";
const slow = section("slow", async () => { await globalThis.whilePreparing(); return "slow"; });
export default defineFacet((_host, self) => {
	self.contribute(HarnessPlugins, [defineExtension({ name: "test.slow.agent", sections: [slow] })]);
});`,
	};
	for (const [name, text] of Object.entries(files)) await writeFile(join(slow, name), text);
	const other = await testServer({ plugins: [ROOT, slow, TEST_MODEL_PROVIDER] }, context);
	const first = h;
	try {
		h = await testHarness(other, { plugins: [ROOT, slow], settings: "agent thing" }, context);
		let chosen: Promise<void> | undefined;
		const whilePreparing = () => {
			chosen ??= choose("faux-thinking", "high");
			return chosen;
		};
		Object.assign(globalThis, { whilePreparing });
		h.respond([step(LIMIT), step()]);
		await h.ask("hello", context);
		assert.deepEqual(await settled(), { model: "faux-thinking", failure: "model_error" });
		assert.deepEqual(asked, ["faux-1"]);
		const { durable } = await h.harness(context);
		const conversation = (await durable.conversation(ROOT_CONVERSATION_ID, context))!;
		assert.equal((await conversation.agent(context)).thinkingLevel, "high");
	} finally {
		if (h !== first) await h.close(context);
		h = first;
		await other.close(context);
	}
});

for (const [what, meanwhile, model, failure, thinking] of [
	["chose a model", () => choose("faux-thinking", "high"), "faux-thinking", "model_error", "high"],
	["went on", () => h.ask("again", context), "faux-1", undefined, "off"],
] as const)
	it(`leaves the session alone when someone ${what} while it looked for the next model`, async () => {
		await settings({ levels: LEVELS, modelFallback: { enabled: false } });
		h.respond([step(LIMIT), step()]);
		await h.ask("hello", context);
		await settled();
		const open = await h.harness(context);
		const { taskId } = (await open.durable.snapshot(LiveDoc, ROOT_CONVERSATION_ID, context))!.runFailure!;
		const conversation = (await open.durable.conversation(ROOT_CONVERSATION_ID, context))!;
		const agent = await conversation.agent(context);
		const provider = agent.model!.provider as ProviderId;
		const set = { provider, model: "faux-thinking" };
		const applied = {
			known: true,
			conversations: new Map([[conversationKey(ROOT_CONVERSATION_ID), { model: set }]]),
		};
		await fallBack(
			{
				config: () => parseConfig(JSON.stringify({ levels: LEVELS })),
				harness: () => open,
				settings: constant(applied as never),
				offers: async () => {
					await meanwhile();
					return [{ provider, type: "faux", has: () => true }];
				},
			},
			ROOT_CONVERSATION_ID,
			agent.model,
			{ kind: "unanswered", reason: "model_error", detail: LIMIT, taskId } as RunEnd,
			withChordHost(h.host, context),
		);
		assert.deepEqual(await settled(), { model, failure });
		assert.equal((await conversation.agent(context)).thinkingLevel, thinking);
	});

/** The notes of a switch in the conversation, and the kind of the entry before each. */
async function notes() {
	const { durable } = await h.harness(context);
	const { items } = await durable.commit(
		(tx) => tx.scanEntries({ conversationId: ROOT_CONVERSATION_ID }, 100),
		context,
	);
	return items.filter(({ kind }) => kind === "beowulf.utils.model-switched");
}

it("notes each switch once for people, also after a restart, and no model reads it", async () => {
	h.respond([step(`${LIMIT} key sk-secret`), step(), step()]);
	await h.ask("hello", context);
	await settled();
	await h.restart(context);
	await h.ask("again", context);
	assert.deepEqual(asked, ["faux-1", "faux-thinking", "faux-thinking"]);
	const [note, ...more] = await notes();
	assert.deepEqual(note?.data, { from: "faux-1", to: "faux-thinking", why: "limit" });
	assert.equal(note?.model, undefined);
	assert.deepEqual(more, []);
	for (const sent of read) assert.doesNotMatch(sent, /model-switched|sk-secret|"why"/);
});

it("tells a passing failure from a limit", async () => {
	// Pi Roam itself asks again for this one, a few times.
	h.respond([...Array.from({ length: 4 }, () => step("websocket_connection_limit_reached")), step()]);
	await h.ask("hello", context);
	assert.equal((await settled()).model, "faux-thinking");
	assert.deepEqual(
		(await notes()).map(({ data }) => data),
		[{ from: "faux-1", to: "faux-thinking", why: "failed" }],
	);
});

it("notes no switch where there was none", async () => {
	h.respond([step("402 quota exceeded"), step()]);
	await h.ask("hello", context);
	await settled();
	await settings({ levels: LEVELS, modelFallback: { enabled: false } });
	h.respond([step(LIMIT), step()]);
	await h.ask("hello", context);
	assert.equal((await settled()).model, "faux-1");
	assert.deepEqual(await notes(), []);
});

for (const [what, before, noted] of [
	["with the next message", async () => {}, 1],
	["not when someone chose another model since", () => choose("faux-1", "high"), 0],
] as const)
	it(`notes a switch that a restart cut off: ${what}`, async () => {
		await settings({ levels: LEVELS, modelFallback: { enabled: false } });
		h.respond([step(LIMIT), step(), step()]);
		await h.ask("hello", context);
		await settled();
		const open = await h.harness(context);
		const { taskId } = (await open.durable.snapshot(LiveDoc, ROOT_CONVERSATION_ID, context))!.runFailure!;
		const conversation = (await open.durable.conversation(ROOT_CONVERSATION_ID, context))!;
		const { model } = await conversation.agent(context);
		const provider = model!.provider as ProviderId;
		// The model is set, and nothing after it happens any more.
		const held = new Proxy(open, {
			get: (target, name) =>
				name === "ready" ? () => Promise.reject(new Error("worker gone")) : Reflect.get(target, name, target),
		});
		const applied = {
			known: true,
			conversations: new Map([
				[conversationKey(ROOT_CONVERSATION_ID), { model: { provider, model: "faux-thinking" } }],
			]),
		};
		const cut = fallBack(
			{
				config: () => parseConfig(JSON.stringify({ levels: LEVELS })),
				harness: () => held,
				settings: constant(applied as never),
				offers: async () => [{ provider, type: "faux", has: () => true }],
			},
			ROOT_CONVERSATION_ID,
			model,
			{ kind: "unanswered", reason: "model_error", detail: LIMIT, taskId } as RunEnd,
			withChordHost(h.host, context),
		);
		await assert.rejects(cut, /worker gone/);
		await h.restart(context);
		await before();
		await h.ask("again", context);
		await h.ask("and again", context);
		assert.deepEqual(asked.slice(1), Array(2).fill(noted === 1 ? "faux-thinking" : "faux-1"));
		assert.deepEqual(
			(await notes()).map(({ data }) => data),
			Array(noted).fill({ from: "faux-1", to: "faux-thinking", why: "limit" }),
		);
	});

for (const [what, meanwhile, noted] of [
	["chose another model", () => choose("faux-1", "high"), 0],
	["wrote", () => h.ask("again", context), 1],
] as const)
	it(`notes ${noted === 0 ? "no switch" : "the switch once"} when someone ${what} just after it`, async () => {
		await settings({ levels: LEVELS, modelFallback: { enabled: false } });
		h.respond([step(LIMIT), step(), step()]);
		await h.ask("hello", context);
		await settled();
		const open = await h.harness(context);
		const { taskId } = (await open.durable.snapshot(LiveDoc, ROOT_CONVERSATION_ID, context))!.runFailure!;
		const conversation = (await open.durable.conversation(ROOT_CONVERSATION_ID, context))!;
		const { model } = await conversation.agent(context);
		const provider = model!.provider as ProviderId;
		// The fourth commit is the one that notes the switch and goes on.
		let commits = 0;
		const durable = new Proxy(open.durable, {
			get: (target, name) => {
				const value = Reflect.get(target, name, target);
				if (name === "commit")
					return async (...args: Parameters<typeof target.commit>) => {
						commits += 1;
						if (commits === 4) await meanwhile();
						return target.commit(...args);
					};
				return typeof value === "function" ? value.bind(target) : value;
			},
		});
		const held = new Proxy(open, {
			get: (target, name) => (name === "durable" ? durable : Reflect.get(target, name, target)),
		});
		const set = { provider, model: "faux-thinking" };
		const applied = {
			known: true,
			conversations: new Map([[conversationKey(ROOT_CONVERSATION_ID), { model: set }]]),
		};
		await fallBack(
			{
				config: () => parseConfig(JSON.stringify({ levels: LEVELS })),
				harness: () => held,
				settings: constant(applied as never),
				offers: async () => [{ provider, type: "faux", has: () => true }],
			},
			ROOT_CONVERSATION_ID,
			model,
			{ kind: "unanswered", reason: "model_error", detail: LIMIT, taskId } as RunEnd,
			withChordHost(h.host, context),
		);
		await settled();
		assert.equal(commits, 4);
		assert.equal((await notes()).length, noted);
		assert.equal(asked.length, 2, "one turn more");
	});
