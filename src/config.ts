// Reads the Pi CLI's pi-utils.json (preset-file.ts writes its presets). The checks and defaults are pi-utils' own.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { THINKING_LEVELS } from "@earendil-works/pi-roam/v1/harness";
import { LEVELS } from "../contract.worker.ts";

type ThinkingLevel = (typeof THINKING_LEVELS)[number];
/** One model of a level: `model` is the Pi CLI's `provider/id`. */
export type LevelEntry = { readonly model: string; readonly thinking?: ThinkingLevel };
export type Config = {
	readonly bashOutput: boolean;
	readonly editDiff: boolean;
	readonly codemodeGuide: boolean;
	readonly modelFallback: boolean;
	readonly compact: { readonly enabled: boolean; readonly model?: string };
	readonly idleCompact: {
		readonly enabled: boolean;
		readonly minTokens: number;
		readonly minCacheTtlSeconds: number;
	};
	/** The presets' levels in the order they are tried: the active preset's first. */
	readonly presets: readonly (readonly (readonly LevelEntry[])[])[];
};

/** The config file: in `PI_CODING_AGENT_DIR`, else `~/.pi/agent`. */
export function configFile(env: NodeJS.ProcessEnv = process.env): string {
	const dir = env.PI_CODING_AGENT_DIR || "~/.pi/agent";
	return join(dir === "~" || dir.startsWith("~/") ? join(homedir(), dir.slice(1)) : dir, "pi-utils.json");
}

/** The file's config, the defaults without a file. Throws on a file it can't read or that is malformed. */
export function readConfig(file: string): Config {
	try {
		return parseConfig(readFileSync(file, "utf8"));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return parseConfig("{}");
		throw error;
	}
}

export function parseConfig(text: string): Config {
	const root = record(JSON.parse(text), "the file");
	const feature = (name: string) => record(root[name] ?? {}, name);
	const enabled = (name: string, first: boolean) => {
		const value = feature(name).enabled ?? first;
		if (typeof value !== "boolean") throw new Error(`${name}.enabled must be true or false`);
		return value;
	};
	const positive = (name: string, first: number) => {
		const value = feature("idleCompact")[name] ?? first;
		if (!Number.isSafeInteger(value) || (value as number) <= 0)
			throw new Error(`idleCompact.${name} must be a positive integer`);
		return value as number;
	};
	const { model } = feature("compact");
	return {
		bashOutput: enabled("bashOutput", true),
		editDiff: enabled("editDiff", true),
		codemodeGuide: enabled("codemodeGuide", false),
		modelFallback: enabled("modelFallback", true),
		compact: {
			enabled: enabled("compact", false),
			...(model !== undefined && { model: modelSpec(model, "compact.model") }),
		},
		idleCompact: {
			enabled: enabled("idleCompact", true),
			minTokens: positive("minTokens", 200_000),
			minCacheTtlSeconds: positive("minCacheTtlSeconds", 1800),
		},
		presets: presetsOf(root),
	};
}

/** `presets` from the active one on, wrapping round; without any, the older top-level `levels` as the only one. */
function presetsOf({ presets = [], activePreset, levels }: Record<string, unknown>): Config["presets"] {
	if (!Array.isArray(presets)) throw new Error("presets must be an array");
	if (presets.length === 0) return levels === undefined ? [] : [levelsOf(levels, "levels")];
	const named = presets.map((preset, index) => record(preset, `presets[${index}]`));
	const active = named.findIndex(({ name }) => name === activePreset);
	if (active === -1) throw new Error("activePreset must be the name of one of the presets");
	const parsed = named.map((preset, index) => levelsOf(preset.levels ?? {}, `presets[${index}].levels`));
	return [...parsed.slice(active), ...parsed.slice(0, active)];
}

function levelsOf(value: unknown, at: string): LevelEntry[][] {
	const levels = record(value, at);
	return LEVELS.map((level) => {
		const entries = levels[level] ?? [];
		if (!Array.isArray(entries)) throw new Error(`${at}.${level} must be an array`);
		return entries.map((entry, index) => {
			const where = `${at}.${level}[${index}]`;
			const { model, thinking } = record(entry, where);
			if (thinking !== undefined && !THINKING_LEVELS.includes(thinking as ThinkingLevel))
				throw new Error(`${where}.thinking must be one of ${THINKING_LEVELS.join(", ")}`);
			return {
				model: modelSpec(model, `${where}.model`),
				...(thinking !== undefined && { thinking: thinking as ThinkingLevel }),
			};
		});
	});
}

/** A model as the file names it: `provider/id`. */
export const MODEL_SPEC = /^[^\s/]+\/\S+$/;

function modelSpec(value: unknown, at: string): string {
	if (typeof value !== "string" || !MODEL_SPEC.test(value)) throw new Error(`${at} must be "provider/id"`);
	return value;
}

function record(value: unknown, at: string): Record<string, unknown> {
	if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`${at} must be an object`);
	return value as Record<string, unknown>;
}
