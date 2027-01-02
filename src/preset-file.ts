// The presets of pi-utils.json, read and written for the page. The Pi CLI's pi-utils reads and writes the same file, so
// what is checked here is what it accepts. Everything else in the file is written back as it was.
import { createHash, randomUUID } from "node:crypto";
import {
	chmodSync,
	mkdirSync,
	readFileSync,
	readlinkSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
import { THINKING_LEVELS } from "@earendil-works/pi-roam/v1/harness";
import { LEVELS } from "../contract.worker.ts";
import type { Entry, Level, Preset, PresetEdit, PresetFile } from "../preset-desk.ts";
import { MODEL_SPEC, parseConfig } from "./config.ts";

type Json = Record<string, unknown>;
type StoredLevels = Partial<Record<Level, Json[]>>;
type StoredPreset = Json & { name: string; levels?: StoredLevels };

/** Why an edit was not made: a key of the plugin's messages. */
export class EditRefused extends Error {
	readonly why: "fileChanged" | "fileBroken" | "badName" | "nameTaken" | "badModel" | "modelListed";
	constructor(why: EditRefused["why"]) {
		super(why);
		this.why = why;
	}
}

/** A mistake in the presets, by its place in the file. */
class PresetMistake extends Error {}

const errno = (error: unknown) => (error as NodeJS.ErrnoException).code;
const isRecord = (value: unknown): value is Json =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** The file's bytes; `undefined` without a file. */
function bytesOf(file: string): Buffer | undefined {
	try {
		return readFileSync(file);
	} catch (error) {
		if (errno(error) === "ENOENT") return undefined;
		throw error;
	}
}

const revisionOf = (bytes: Buffer | undefined) =>
	bytes === undefined ? "" : createHash("sha256").update(bytes).digest("hex");

/** The file's text. Bytes that are no UTF-8 throw: they would not be written back as they were. */
const textOf = (bytes: Buffer | undefined) =>
	bytes === undefined ? "{}" : new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);

export function readPresets(file: string): PresetFile {
	let bytes: Buffer | undefined;
	try {
		bytes = bytesOf(file);
	} catch {
		return { kind: "broken", why: "unreadable" };
	}
	return shown(bytes);
}

function shown(bytes: Buffer | undefined): PresetFile {
	let text: string;
	let root: unknown;
	// What the parser says quotes the file, so it goes no further.
	try {
		text = textOf(bytes);
		root = JSON.parse(text);
	} catch {
		return { kind: "broken", why: "syntax" };
	}
	if (!isRecord(root)) return { kind: "broken", why: "settings" };
	let presets: Preset[];
	try {
		presets = checked(root);
	} catch (error) {
		if (error instanceof PresetMistake) return { kind: "broken", why: "presets", at: error.message };
		throw error;
	}
	// A mistake elsewhere keeps the whole file from counting, so a change of the presets would do nothing.
	try {
		parseConfig(text);
	} catch {
		return { kind: "broken", why: "settings" };
	}
	return {
		kind: "read",
		revision: revisionOf(bytes),
		...(presets.length > 0 && { active: root.activePreset as string }),
		presets,
		older: presets.length === 0 && root.levels !== undefined,
	};
}

const isName = (name: unknown): name is string => typeof name === "string" && /^[^\s\p{Cc}]+$/u.test(name);

function checked(root: Json): Preset[] {
	const must = (isRight: boolean, at: string) => {
		if (!isRight) throw new PresetMistake(at);
	};
	const { presets = [], activePreset } = root;
	if (!Array.isArray(presets)) throw new PresetMistake("presets");
	const names = new Set<unknown>();
	const found = presets.map((preset: unknown, index): Preset => {
		const at = `presets[${index}]`;
		if (!isRecord(preset)) throw new PresetMistake(at);
		const { name, levels = {} } = preset;
		if (!isName(name) || names.has(name)) throw new PresetMistake(`${at}.name`);
		names.add(name);
		if (!isRecord(levels)) throw new PresetMistake(`${at}.levels`);
		must(
			Object.keys(levels).every((level) => LEVELS.includes(level as Level)),
			`${at}.levels`,
		);
		const entries = (level: Level): Entry[] => {
			const listed = levels[level] ?? [];
			if (!Array.isArray(listed)) throw new PresetMistake(`${at}.levels.${level}`);
			return listed.map((entry: unknown, place) => {
				const where = `${at}.levels.${level}[${place}]`;
				if (!isRecord(entry)) throw new PresetMistake(where);
				const { model, thinking, max } = entry;
				must(typeof model === "string" && MODEL_SPEC.test(model), `${where}.model`);
				must(thinking === undefined || THINKING_LEVELS.includes(thinking as never), `${where}.thinking`);
				must(max === undefined || (Number.isSafeInteger(max) && (max as number) > 0), `${where}.max`);
				return {
					model: model as string,
					...(thinking !== undefined && { thinking: thinking as Entry["thinking"] }),
				};
			});
		};
		return { name, levels: { easy: entries("easy"), medium: entries("medium"), hard: entries("hard") } };
	});
	must(found.length === 0 ? activePreset === undefined : names.has(activePreset), "activePreset");
	return found;
}

/** Makes one change in the file, as long as it still is the one of `revision`; else throws and writes nothing. */
export function editPresets(file: string, revision: string, edit: PresetEdit): void {
	const bytes = bytesOf(file);
	if (revisionOf(bytes) !== revision) throw new EditRefused("fileChanged");
	if (shown(bytes).kind === "broken") throw new EditRefused("fileBroken");
	// A number keeps its digits, also those a JavaScript number can't hold.
	const root = JSON.parse(textOf(bytes), ((_key: string, value: unknown, { source }: { source: string }) =>
		typeof value === "number" ? rawJSON(source) : value) as (key: string, value: unknown) => unknown) as Json;
	change(root, edit);
	replaceFile(file, `${JSON.stringify(root, null, 2)}\n`, () => {
		if (revisionOf(bytesOf(file)) !== revision) throw new EditRefused("fileChanged");
	});
}
const { rawJSON } = JSON as unknown as { rawJSON: (text: string) => unknown };

function change(root: Json, edit: PresetEdit): void {
	const presets = (root.presets ?? []) as StoredPreset[];
	const newName = (name: string, own?: string) => {
		if (!isName(name)) throw new EditRefused("badName");
		if (name !== own && presets.some((preset) => preset.name === name)) throw new EditRefused("nameTaken");
		return name;
	};
	if (edit.kind === "add") {
		presets.push({ name: newName(edit.name) });
		root.presets = presets;
		root.activePreset ??= edit.name;
		return;
	}
	const at = presets.findIndex(({ name }) => name === edit.preset);
	const preset = presets[at];
	if (preset === undefined) throw new Error("utils: no such preset");
	switch (edit.kind) {
		case "rename":
			preset.name = newName(edit.name, preset.name);
			if (root.activePreset === edit.preset) root.activePreset = edit.name;
			return;
		case "remove":
			presets.splice(at, 1);
			if (presets.length === 0) {
				delete root.presets;
				delete root.activePreset;
			} else if (root.activePreset === edit.preset) root.activePreset = presets[at % presets.length]?.name;
			return;
		case "move":
			move(presets, at, edit.by);
			return;
		case "use":
			root.activePreset = edit.preset;
			return;
		default: {
			const levels = preset.levels ?? {};
			levels[edit.level] = changeLevel(levels[edit.level] ?? [], edit);
			if (levels[edit.level]?.length === 0) delete levels[edit.level];
			preset.levels = levels;
			if (Object.keys(levels).length === 0) delete preset.levels;
		}
	}
}

function changeLevel(entries: Json[], edit: Extract<PresetEdit, { level: Level }>): Json[] {
	if (edit.kind === "addModel") {
		if (!MODEL_SPEC.test(edit.model)) throw new EditRefused("badModel");
		if (entries.some(({ model }) => model === edit.model)) throw new EditRefused("modelListed");
		return [...entries, { model: edit.model }];
	}
	const entry = entries[edit.index];
	if (entry === undefined) throw new Error("utils: no such model in the level");
	if (edit.kind === "removeModel") entries.splice(edit.index, 1);
	else if (edit.kind === "moveModel") move(entries, edit.index, edit.by);
	else if (edit.thinking === null) delete entry.thinking;
	else entry.thinking = edit.thinking;
	return entries;
}

/** Moves one place; the ends stay put. */
function move(list: unknown[], from: number, by: "up" | "down"): void {
	const to = by === "up" ? from - 1 : from + 1;
	if (to < 0 || to >= list.length) return;
	[list[from], list[to]] = [list[to], list[from]];
}

/**
 * Puts `text` in the file's place in one step, `check` being the last thing before it. A link stays one and its target is
 * replaced, with the mode it had.
 */
function replaceFile(file: string, text: string, check: () => void): void {
	let target = file;
	let mode: number | undefined;
	try {
		target = realpathSync(file);
		mode = statSync(target).mode & 0o7777;
	} catch (error) {
		if (errno(error) !== "ENOENT") throw error;
		const link = linkOf(file);
		if (link !== undefined) {
			replaceFile(resolve(realpathSync(dirname(file)), link), text, check);
			return;
		}
	}
	mkdirSync(dirname(target), { recursive: true });
	const temporary = `${target}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
	try {
		writeFileSync(temporary, text, { flag: "wx", mode: 0o600, flush: true });
		if (mode !== undefined) chmodSync(temporary, mode);
		check();
		renameSync(temporary, target);
	} catch (error) {
		rmSync(temporary, { force: true });
		throw error;
	}
}

/** Where a link whose target is missing points; `undefined` for no link. */
function linkOf(file: string): string | undefined {
	try {
		return readlinkSync(file);
	} catch {
		return undefined;
	}
}
