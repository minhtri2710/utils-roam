// "Model presets" in the real page: an owner sets up a preset with a mouse, on a phone and with the keys alone.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import {
	DESKTOP,
	type OpenedPage,
	openPage,
	owner,
	person,
	SHOTS,
	TEST_MODEL_PROVIDER,
	targetPath,
} from "@earendil-works/pi-roam/v1/testing";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const PHONE = { width: 380, height: 844, phone: true };
const ROW = "[data-utils-presets-row]";
type Entry = { model: string; thinking?: string; max?: number };
const START: {
	unknown: object;
	presets: { name: string; levels: Record<string, Entry[]> }[];
	activePreset: string;
} = {
	unknown: { a: 1 },
	presets: [
		{
			name: "gpt",
			levels: {
				easy: [
					{ model: "faux/faux-1", max: 2 },
					{ model: "openai/gone", thinking: "low" },
				],
				hard: [{ model: "faux/faux-thinking", thinking: "high", max: 1 }],
			},
		},
		{ name: "claude", levels: { easy: [{ model: "faux/faux-1" }] } },
	],
	activePreset: "gpt",
};

let dir: string;
let file: string;
let page: OpenedPage;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "utils-presets-page-"));
	file = join(dir, "pi-utils.json");
	process.env.PI_CODING_AGENT_DIR = dir;
	writeFileSync(file, JSON.stringify(START));
});
afterEach(async () => {
	await page?.close(context);
	delete process.env.PI_CODING_AGENT_DIR;
	rmSync(dir, { recursive: true, force: true });
});
const stored = () => JSON.parse(readFileSync(file, "utf8"));

/** Pi's Settings as `as` sees them, with Pi's test models. */
async function settings(as: typeof owner = owner, viewport = DESKTOP) {
	page = await openPage(
		{ plugins: [ROOT, TEST_MODEL_PROVIDER], as, viewport, ownServer: "its settings folder is the case's" },
		context,
	);
	const { FauxModelProvider } = await import(join(TEST_MODEL_PROVIDER, "contract.ts"));
	const { person } = await owner(page.server, context);
	const pi = await page.server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const pi = await things.pi({}, ctx);
		const input = { script: ["Hi."] };
		await makeThing(
			things,
			FauxModelProvider,
			{ workspace: pi, name: "Faux", input, by: { kind: "person", person } } as never,
			ctx,
		);
		return pi;
	}, context);
	await page.open(targetPath([pi], { kind: "workspace", workspace: pi }, { kind: "settings" }));
	return page.browser;
}
const quiet = () => {
	assert.deepEqual(page.server.pageErrors, []);
	assert.deepEqual(page.server.errors, []);
	assert.deepEqual(page.browser.errors, []);
};
/** Waits for the file, then for the page to hear of it: until then it takes no second press. */
const isSaved = async (check: (now: typeof START) => boolean) => {
	for (let tries = 0; !check(stored()); tries++) {
		assert.ok(tries < 100, readFileSync(file, "utf8"));
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	await new Promise((resolve) => setTimeout(resolve, 200));
};
const model = (level: string, name: string) => `[data-utils-level="${level}"] [data-utils-model="${name}"]`;

it("edits a level: what Pi lacks stays and says so, and a model is added, moved, set and removed", async () => {
	const browser = await settings();
	await browser.click(ROW);
	await browser.click('[data-utils-preset="gpt"]');
	await browser.wait(`document.querySelector('${model("easy", "openai/gone")}[data-utils-unusable]') !== null`);
	assert.match(await browser.text(model("easy", "openai/gone")), /openai\/gone.*Not usable: no model provider/);
	assert.doesNotMatch(await browser.text(model("easy", "faux/faux-1")), /Not usable/);

	await browser.click('[data-utils-level="easy"] [data-providers-model-trigger]');
	await browser.click('[data-providers-model="faux-thinking"]');
	await isSaved(({ presets }) => presets[0]?.levels.easy?.length === 3);
	await browser.click(model("easy", "faux/faux-thinking"));
	await browser.click("[data-utils-acts] [data-utils-up]");
	await isSaved(({ presets }) => presets[0]?.levels.easy?.[1]?.model === "faux/faux-thinking");
	await browser.wait('document.querySelector("[data-utils-acts]").textContent.includes("2 of 3")');
	await browser.click("[data-utils-acts] [data-utils-up]");
	await isSaved(({ presets }) => presets[0]?.levels.easy?.[0]?.model === "faux/faux-thinking");
	await browser.click("[data-utils-thinking] button, button[data-utils-thinking]");
	await browser.wait(`[...document.querySelectorAll('[role="option"]')].some((e) => e.textContent === "medium")`);
	await browser.evaluate(
		`[...document.querySelectorAll('[role="option"]')].find((e) => e.textContent === "medium").setAttribute("data-test-pick", "")`,
	);
	await browser.click("[data-test-pick]");
	await isSaved(({ presets }) => presets[0]?.levels.easy?.[0]?.thinking === "medium");
	await browser.click("[data-utils-acts] [data-utils-remove]");
	await isSaved(({ presets }) => presets[0]?.levels.easy?.length === 2);
	assert.deepEqual(stored(), START);
	quiet();
});

it("adds, uses, renames, moves and removes a preset with the keys alone", async () => {
	const browser = await settings();
	const key = async (name: string, code: number, modifiers = 0) => {
		const press = { key: name, code: name, windowsVirtualKeyCode: code, modifiers };
		for (const type of ["rawKeyDown", "keyUp"]) await browser.call("Input.dispatchKeyEvent", { type, ...press });
	};
	/** Tabs to `selector`, as far as one goes round a page. */
	const tabTo = async (selector: string) => {
		await browser.wait(`document.querySelector(${JSON.stringify(selector)}) !== null`);
		for (let tabs = 0; tabs < 120; tabs++) {
			if (await browser.evaluate(`document.activeElement?.matches(${JSON.stringify(selector)}) === true`)) return;
			await key("Tab", 9);
		}
		assert.fail(`no Tab reaches ${selector}`);
	};
	const press = async (selector: string) => {
		await tabTo(selector);
		await browser.enter();
	};
	await press(ROW);
	await tabTo("input[data-utils-new-preset], [data-utils-new-preset] input");
	await browser.call("Input.insertText", { text: "mix" });
	await browser.enter();
	await isSaved(({ presets }) => presets[2]?.name === "mix");
	await press('[data-utils-preset-acts="mix"]');
	await press("[data-utils-acts] [data-utils-up]");
	await isSaved(({ presets }) => presets[1]?.name === "mix");
	await press("[data-utils-acts] [data-utils-rename]");
	await tabTo("[data-things-row-rename]");
	await browser.evaluate('document.querySelector("[data-things-row-rename]").select()');
	await browser.call("Input.insertText", { text: "both" });
	await browser.enter();
	await isSaved(({ presets }) => presets[1]?.name === "both");
	await press("[data-utils-acts] [data-utils-use]");
	await isSaved(({ activePreset }) => activePreset === "both");
	await browser.wait('document.querySelector("[data-utils-acts]") === null');
	await press('[data-utils-preset-acts="both"]');
	await press("[data-utils-acts] [data-utils-remove]");
	await press("[data-things-confirm-go]");
	await isSaved(({ presets }) => presets.length === 2);
	assert.deepEqual(stored(), { ...START, activePreset: "claude" });
	quiet();
});

it("says so when the file changed or broke meanwhile, and leaves the file", async () => {
	const browser = await settings();
	await browser.click(ROW);
	await browser.click('[data-utils-preset-acts="claude"]');
	await browser.wait('document.querySelector("[data-utils-use]") !== null');
	// Changed and pressed at once, before the page follows the file.
	const other = JSON.stringify({ ...START, unknown: { a: 2 } });
	await browser.settled("[data-utils-use]");
	writeFileSync(file, other);
	await browser.evaluate('document.querySelector("[data-utils-use]").click()');
	await browser.wait('document.body.textContent.includes("The file was changed elsewhere")');
	assert.equal(readFileSync(file, "utf8"), other);
	await browser.click("[data-utils-use]");
	await isSaved(({ activePreset }) => activePreset === "claude");
	writeFileSync(file, '{"token": SECRET');
	await browser.wait('document.body.textContent.includes("pi-utils.json is not valid JSON")');
	assert.doesNotMatch(await browser.text("body"), /SECRET/);
	assert.equal(await browser.evaluate('document.querySelector("[data-utils-presets]") === null'), true);
});

it("shows nothing of it to someone who is no owner", async () => {
	const browser = await settings((server, ctx) => person(server, { name: "Mai" }, ctx));
	await browser.wait('document.readyState === "complete" && document.body.textContent.trim() !== ""');
	await new Promise((resolve) => setTimeout(resolve, 1000));
	assert.equal(await browser.evaluate(`document.querySelector("${ROW}") === null`), true);
});

it("fits a phone and a desktop, light and dark, in both languages", async () => {
	const browser = await settings();
	const open = async () => {
		await browser.reload();
		await browser.click(ROW);
		await browser.settled('[data-utils-preset="gpt"]');
	};
	for (const [width, viewport] of [
		[1280, DESKTOP],
		[380, PHONE],
	] as const)
		for (const scheme of ["light", "dark"] as const) {
			await browser.size(viewport);
			await browser.colorScheme(scheme);
			const shot = async (name: string) => {
				assert.equal(
					await browser.evaluate(
						`[...document.querySelectorAll("[data-utils-preset], [data-utils-model], [data-utils-acts]")].every((e) => { const r = e.getBoundingClientRect(); return r.left >= 0 && r.right <= ${width}; })`,
					),
					true,
					`${name} fits ${width}`,
				);
				await browser.screenshot(join(SHOTS, `${name}-${width}-${scheme}.png`));
			};
			const language = scheme === "light" ? "en" : "vi";
			await browser.call("Emulation.setUserAgentOverride", { userAgent: "test", acceptLanguage: language });
			await open();
			await shot("presets");
			await browser.click('[data-utils-preset-acts="gpt"]');
			await browser.settled("[data-utils-acts] [data-utils-remove]");
			await shot("preset-actions");
			await open();
			await browser.click('[data-utils-preset="gpt"]');
			await browser.settled(model("easy", "openai/gone"));
			await browser.wait(`document.querySelector('${model("easy", "openai/gone")}[data-utils-unusable]') !== null`);
			assert.match(await browser.text("body"), language === "en" ? /Not usable/ : /Không dùng được/);
			await shot("levels");
			await browser.click(model("easy", "openai/gone"));
			await browser.settled("[data-utils-acts] [data-utils-remove]");
			await shot("model-actions");
		}
	assert.deepEqual(stored(), START);
	// Pi itself has no Vietnamese: its page reports each of its own texts shown in English.
	const own = page.browser.errors.filter((line) => !line.includes("kind: messages"));
	assert.deepEqual([page.server.pageErrors, page.server.errors, own], [[], [], []]);
});
