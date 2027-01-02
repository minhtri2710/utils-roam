// The presets' part of pi-utils.json: what a change leaves alone, and when nothing is written.
import assert from "node:assert/strict";
import {
	chmodSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import type { PresetEdit } from "../preset-desk.ts";
import { EditRefused, editPresets, readPresets } from "../src/preset-file.ts";

let dir: string;
let file: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "utils-presets-"));
	file = join(dir, "pi-utils.json");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const START = {
	autocomplete: { enabled: false, later: [1, { deep: null }] },
	presets: [
		{
			name: "gpt",
			note: "mine",
			levels: {
				easy: [{ model: "openai/small", max: 2, own: "kept" }, { model: "openai/mini" }],
				hard: [{ model: "openai/large", thinking: "high", max: 3 }],
			},
		},
		{ name: "claude" },
	],
	unknown: { a: 1 },
	activePreset: "gpt",
};
const put = (value: unknown) => writeFileSync(file, JSON.stringify(value));
const stored = () => JSON.parse(readFileSync(file, "utf8"));
const shown = () => {
	const now = readPresets(file);
	assert.ok(now.kind === "read", JSON.stringify(now));
	return now;
};
const edit = (change: PresetEdit) => editPresets(file, shown().revision, change);
const refused = (why: EditRefused["why"]) => (error: unknown) => error instanceof EditRefused && error.why === why;

it("changes only what was asked and keeps max and every unknown key", () => {
	put(START);
	edit({ kind: "moveModel", preset: "gpt", level: "easy", index: 0, by: "down" });
	edit({ kind: "think", preset: "gpt", level: "easy", index: 1, thinking: "low" });
	edit({ kind: "think", preset: "gpt", level: "hard", index: 0, thinking: null });
	edit({ kind: "addModel", preset: "gpt", level: "hard", model: "anthropic/big" });
	edit({ kind: "rename", preset: "gpt", name: "main" });
	edit({ kind: "move", preset: "main", by: "down" });
	const [gpt, claude] = START.presets;
	assert.deepEqual(stored(), {
		...START,
		activePreset: "main",
		presets: [
			claude,
			{
				...gpt,
				name: "main",
				levels: {
					easy: [{ model: "openai/mini" }, { model: "openai/small", max: 2, own: "kept", thinking: "low" }],
					hard: [{ model: "openai/large", max: 3 }, { model: "anthropic/big" }],
				},
			},
		],
	});
	edit({ kind: "remove", preset: "main" });
	assert.deepEqual(stored(), { ...START, activePreset: "claude", presets: [claude] });
	edit({ kind: "remove", preset: "claude" });
	assert.deepEqual(stored(), { autocomplete: START.autocomplete, unknown: START.unknown });
});

it("keeps a number's digits", () => {
	writeFileSync(file, '{"id": 12345678901234567890, "rate": 1.50}');
	edit({ kind: "add", name: "a" });
	assert.match(readFileSync(file, "utf8"), /"id": 12345678901234567890,\n {2}"rate": 1\.50,/);
});

it("takes an emptied level and a preset's last levels out, and makes the next preset active", () => {
	put({ presets: [{ name: "a", levels: { easy: [{ model: "x/y" }] } }, { name: "b" }], activePreset: "b" });
	edit({ kind: "removeModel", preset: "a", level: "easy", index: 0 });
	edit({ kind: "remove", preset: "b" });
	assert.deepEqual(stored(), { presets: [{ name: "a" }], activePreset: "a" });
});

it("keeps the file's mode and a link to it, also one whose target is missing", () => {
	const target = join(dir, "dotfiles", "utils.json");
	mkdirSync(join(dir, "dotfiles"));
	symlinkSync("dotfiles/utils.json", file);
	edit({ kind: "add", name: "a" });
	assert.equal(statSync(target).mode & 0o777, 0o600);
	chmodSync(target, 0o640);
	edit({ kind: "add", name: "b" });
	assert.ok(lstatSync(file).isSymbolicLink());
	assert.equal(statSync(target).mode & 0o777, 0o640);
	assert.deepEqual(stored(), { presets: [{ name: "a" }, { name: "b" }], activePreset: "a" });
	assert.deepEqual(readdirSync(join(dir, "dotfiles")), ["utils.json"]);
});

it("refuses a change of a file that changed, came or went since it was read", () => {
	const none = shown().revision;
	put(START);
	assert.throws(() => editPresets(file, none, { kind: "add", name: "x" }), refused("fileChanged"));
	const { revision } = shown();
	const other = JSON.stringify({ ...START, unknown: { a: 2 } });
	writeFileSync(file, other);
	assert.throws(() => editPresets(file, revision, { kind: "add", name: "x" }), refused("fileChanged"));
	assert.equal(readFileSync(file, "utf8"), other);
	rmSync(file);
	assert.throws(() => editPresets(file, revision, { kind: "add", name: "x" }), refused("fileChanged"));
	assert.ok(!existsSync(file));
});

it("shows a file with a mistake without quoting it, and never writes it", async (t) => {
	const { createHash } = await import("node:crypto");
	const entry = (one: unknown) => ({ presets: [{ name: "a", levels: { easy: [one] } }], activePreset: "a" });
	const broken: [string | Buffer, object][] = [
		['{"token": SECRET', { why: "syntax" }],
		[Buffer.from([0x7b, 0x22, 0xff, 0x22, 0x3a, 0x31, 0x7d]), { why: "syntax" }],
		["[]", { why: "settings" }],
		[JSON.stringify({ compact: { enabled: "SECRET" } }), { why: "settings" }],
		[JSON.stringify({ presets: [{ name: "a" }] }), { why: "presets", at: "activePreset" }],
		[
			JSON.stringify({ presets: [{ name: "a" }, { name: "a" }], activePreset: "a" }),
			{ why: "presets", at: "presets[1].name" },
		],
		[JSON.stringify(entry({ model: "SECRET" })), { why: "presets", at: "presets[0].levels.easy[0].model" }],
		[JSON.stringify(entry({ model: "a/b", max: 0 })), { why: "presets", at: "presets[0].levels.easy[0].max" }],
	];
	for (const [text, why] of broken)
		await t.test(String(text), () => {
			writeFileSync(file, text);
			const revision = createHash("sha256").update(text).digest("hex");
			assert.deepEqual(readPresets(file), { kind: "broken", ...why });
			assert.throws(() => editPresets(file, revision, { kind: "add", name: "x" }), refused("fileBroken"));
			assert.deepEqual(readFileSync(file), Buffer.from(text));
		});
});

it("refuses a name or model the file can't hold", () => {
	put(START);
	assert.throws(() => edit({ kind: "add", name: "two words" }), refused("badName"));
	assert.throws(() => edit({ kind: "rename", preset: "gpt", name: "claude" }), refused("nameTaken"));
	const add = (model: string) => () => edit({ kind: "addModel", preset: "gpt", level: "easy", model });
	assert.throws(add("compatible/my model"), refused("badModel"));
	assert.throws(add("openai/mini"), refused("modelListed"));
	assert.deepEqual(stored(), START);
});
