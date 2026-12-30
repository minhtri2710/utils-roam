// The note of a switch in the real page: where it stands, in both languages, after a reload, and what is left of the chat
// once the plugin is set back to the version before the note, or removed.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	idOf,
	ThingsList,
	until,
	uuidv7,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { makeThing, makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	DESKTOP,
	ids,
	openPage,
	owner,
	SHOTS,
	TEST_MODEL_PROVIDER,
	targetPath,
	within,
} from "@earendil-works/pi-roam/v1/testing";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
/** The last version without the note. */
const BEFORE = "a44ca44892bb6fc5d8dfe48669ec6027773ef0b5";
const EN = "faux-1 reached its limit, so this session now uses faux-thinking.";
const VI = "faux-1 đã hết hạn mức, nên phiên này chuyển sang dùng faux-thinking.";

/** Pi's test model whose first model has hit its limit: its plugin's folder. Its own name is reserved for Pi's plugins. */
function limitedModel(folder: string): string {
	const model = join(folder, "model");
	cpSync(TEST_MODEL_PROVIDER, model, { recursive: true });
	symlinkSync(join(ROOT, "node_modules"), join(folder, "node_modules"));
	for (const [name, from, to] of [
		["plugin.json", '"pi.test-model-provider"', '"beowulf.limited-model", "version": "0.0.0"'],
		["contract.ts", 'plugin("pi.test-model-provider")', 'plugin("beowulf.limited-model")'],
		[
			"worker.ts",
			"faux.setResponses([answerOf(",
			`faux.setResponses([model.id === "faux-1" ? fauxAssistantMessage("", { stopReason: "error", errorMessage: "You have hit your usage limit" }) : answerOf(`,
		],
	] as const) {
		const text = readFileSync(join(model, name), "utf8");
		assert.equal(text.split(from).length, 2, name);
		writeFileSync(join(model, name), text.replace(from, to));
	}
	return model;
}

it("tells people of a switch in the chat, which still opens without the note's plugin", async () => {
	const folder = mkdtempSync(join(tmpdir(), "utils-page-"));
	process.env.PI_CODING_AGENT_DIR = folder;
	writeFileSync(
		join(folder, "pi-utils.json"),
		JSON.stringify({ levels: { easy: [{ model: "faux/faux-1" }, { model: "faux/faux-thinking" }] } }),
	);
	try {
		const model = limitedModel(folder);
		const { FauxModelProvider } = await import(join(model, "contract.ts"));
		const page = await openPage(
			{ plugins: [model], as: owner, viewport: DESKTOP, ownServer: "it changes plugins" },
			context,
		);
		const { browser, server } = page;
		const plugin = join(server.userRoot, "utils");
		const put = (files: () => void) => {
			rmSync(plugin, { recursive: true, force: true });
			mkdirSync(plugin);
			files();
			symlinkSync(join(ROOT, "node_modules"), join(plugin, "node_modules"));
		};
		const applied = async () => assert.equal((await server.apply(context)).stopped, undefined);
		try {
			put(() => {
				const listed = ["ls-files", "--cached", "--others", "--exclude-standard"];
				for (const file of execFileSync("git", ["-C", ROOT, ...listed], { encoding: "utf8" })
					.trim()
					.split("\n"))
					if (!file.startsWith("test/")) cpSync(join(ROOT, file), join(plugin, file));
			});
			await applied();
			const by = await owner(server, context);
			const { pi, session } = await server.host.root(async (ctx) => {
				const things = await ctx.get(Things, {});
				const pi = await things.pi({}, ctx);
				const person = { kind: "person", person: by.person } as const;
				const input = { script: ["Here is the answer."] };
				const { thing } = await makeThing(
					things,
					FauxModelProvider,
					{ workspace: pi, name: "Faux", input, by: person },
					ctx,
				);
				const model = { provider: thing as never, model: ids.model("faux-1"), thinking: "off" } as const;
				const args = { workspace: pi, name: "Shop", input: { model }, by: person } as const;
				return { pi, session: (await makeWorkspace(things, SessionWorkspace, args, ctx)).workspace };
			}, context);
			await (await server.client(by, context)).root(async (ctx: Ctx) => {
				const things = await ctx.get(ThingsList, { workspace: session, kind: AgentKind.name, from: "" });
				const [row] = (await until(things.list, ({ rows }) => rows.length > 0, within("the agent", ctx))).rows;
				const agent = await ctx.get(AgentKind.contract, { workspace: session, thing: idOf(AgentKind, row!)! });
				const main = (await until(agent.main, (key) => key !== null, within("its conversation", ctx)))!;
				const talk = await ctx.get(AgentConversation, { session: session as never, conversation: main });
				await withTicks(talk, "send")!.submit({ parts: ["Hello."], whenBusy: "steer", requestId: uuidv7() }, ctx);
			}, context);
			const path = targetPath([pi, session], { kind: "workspace", workspace: session });
			const answered = 'document.body.textContent.includes("Here is the answer.")';
			const notes = () =>
				browser.evaluate<string[]>(
					'[...document.querySelectorAll("[data-utils-switched]")].map((e) => e.textContent)',
				);
			const shot = (name: string) => browser.screenshot(join(SHOTS, `switched-${name}.png`));

			await page.open(path);
			await browser.wait(answered);
			assert.deepEqual(await notes(), [EN]);
			await shot("1280");
			// Between the message and the answer.
			assert.match(await browser.text("body"), /Hello\..*faux-1 reached its limit.*Here is the answer\./s);

			await browser.size({ width: 380, height: 844, phone: true });
			await page.open(path);
			await browser.wait(answered);
			assert.deepEqual(await notes(), [EN]);
			assert.ok(
				await browser.evaluate(
					`(() => { const { left, right } = document.querySelector("[data-utils-switched]").getBoundingClientRect(); return left >= 0 && right <= 380; })()`,
				),
				"it fits",
			);
			await browser.call("Emulation.setUserAgentOverride", { userAgent: "test", acceptLanguage: "vi" });
			await browser.evaluate('dispatchEvent(new Event("languagechange"))');
			await browser.wait(`document.body.textContent.includes(${JSON.stringify(VI)})`);
			await shot("380-vietnamese");

			for (const [what, change] of [
				[
					"set back",
					() =>
						put(() =>
							execFileSync("tar", ["-x", "-C", plugin], {
								input: execFileSync("git", ["-C", ROOT, "archive", BEFORE]),
							}),
						),
				],
				["removed", () => rmSync(plugin, { recursive: true, force: true })],
			] as const) {
				change();
				await applied();
				await page.open(path);
				await browser.wait(answered);
				assert.match(await browser.text("body"), /Hello\./, what);
				assert.deepEqual(await notes(), [], what);
				assert.doesNotMatch(await browser.text("body"), /reached its limit|hết hạn mức/, what);
				await shot(what.replace(" ", "-"));
			}
			assert.deepEqual(server.pageErrors, []);
			assert.deepEqual(server.errors, []);
		} finally {
			await page.close(context);
		}
	} finally {
		delete process.env.PI_CODING_AGENT_DIR;
		rmSync(folder, { recursive: true, force: true });
	}
});
