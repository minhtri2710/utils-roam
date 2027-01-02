// The desk on a real server: who may use it, and that a change counts for the Levels contract in a running session.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, until } from "@earendil-works/pi-roam/v1";
import {
	owner,
	person,
	TEST_MODEL_PROVIDER,
	type TestServer,
	testHarness,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { Levels } from "../contract.worker.ts";
import { PresetDesk, type PresetEdit } from "../preset-desk.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
let dir: string;
let file: string;
let server: TestServer;
before(async () => {
	dir = mkdtempSync(join(tmpdir(), "utils-desk-"));
	file = join(dir, "pi-utils.json");
	process.env.PI_CODING_AGENT_DIR = dir;
	server = await testServer({ plugins: [ROOT, TEST_MODEL_PROVIDER] }, context);
});
after(async () => {
	await server?.close(context);
	delete process.env.PI_CODING_AGENT_DIR;
	rmSync(dir, { recursive: true, force: true });
});

const write = (model: string) =>
	writeFileSync(
		file,
		JSON.stringify({ presets: [{ name: "a", levels: { easy: [{ model, max: 2 }] } }], activePreset: "a" }),
	);

it("lets only an owner of Pi in, never a session's agents", async () => {
	write("faux/faux-1");
	const before = readFileSync(file, "utf8");
	const h = await testHarness(server, { plugins: [ROOT] }, context);
	try {
		const member = await person(server, { name: "Other" }, context);
		const worker = { kind: "worker", session: h.session };
		for (const principal of [member, worker]) {
			const edit = { revision: "", edit: { kind: "add", name: "x" } } as const;
			await assert.rejects(
				server.host.root(async (ctx) => (await ctx.get(PresetDesk, {})).edit(edit, ctx), context, {
					principal,
				} as never),
				/owner's only/,
			);
		}
		assert.equal(readFileSync(file, "utf8"), before);
	} finally {
		await h.close(context);
	}
});

it("gives Swarm, Orchestrator and Teamwork the new model at once, and shows a change made elsewhere", async () => {
	write("faux/faux-1");
	const h = await testHarness(server, { plugins: [ROOT] }, context);
	const pick = () =>
		h.host.root(
			async (ctx) => (await (await ctx.get(Levels, {})).pick({ level: "easy", thinking: "low" }, ctx))?.model,
			context,
		);
	try {
		assert.equal(await pick(), "faux-1");
		const page = await server.client(await owner(server, context), context);
		await page.root(async (ctx) => {
			const desk = await ctx.get(PresetDesk, {});
			const read = () => {
				const now = desk.file.value;
				assert.ok(now.kind === "read");
				return now;
			};
			const edit = (change: PresetEdit, { revision } = read()) => desk.edit({ revision, edit: change }, ctx);
			const level = { preset: "a", level: "easy" } as const;
			const old = read();
			await edit({ kind: "addModel", ...level, model: "faux/faux-thinking" });
			await until(desk.file, () => read().revision !== old.revision, within("the change", ctx));
			await edit({ kind: "moveModel", ...level, index: 1, by: "up" });
			assert.equal(await pick(), "faux-thinking");

			// The page's view follows the file; what is based on an older one is refused.
			write("faux/elsewhere");
			await until(
				desk.file,
				() => read().presets[0]?.levels.easy.length === 1,
				within("the change made elsewhere", ctx),
			);
			const now = readFileSync(file, "utf8");
			await assert.rejects(edit({ kind: "remove", preset: "a" }, old), /fileChanged/);
			assert.equal(readFileSync(file, "utf8"), now);
		}, context);
	} finally {
		await h.close(context);
	}
});
