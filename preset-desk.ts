// The page's side of the presets in pi-utils.json: what an owner sees of them, and the changes an owner can ask for.
import {
	arr,
	bool,
	int,
	lit,
	map,
	method,
	nul,
	obj,
	oneOf,
	opt,
	Server,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { ThinkingLevel } from "@earendil-works/pi-roam/v1/harness";
import { ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { LEVELS } from "./contract.worker.ts";
import { utilsPlugin } from "./plugin.ts";

const Level = oneOf(...LEVELS);
export type Level = Static<typeof Level>;

const Entry = obj({ model: str(), thinking: opt(ThinkingLevel) });
export type Entry = Static<typeof Entry>;
const Preset = obj({ name: str(), levels: obj({ easy: arr(Entry), medium: arr(Entry), hard: arr(Entry) }) });
export type Preset = Static<typeof Preset>;

/**
 * The file as the page shows it: its presets and nothing else of it. `revision`: what an edit is based on. `older`: it
 * has no presets, so its older top-level `levels` count. `broken`: it is not changed until someone mends it; `at` names
 * the place where that is in the presets.
 */
export const PresetFile = union([
	obj({ kind: lit("read"), revision: str(), active: opt(str()), presets: arr(Preset), older: bool() }),
	obj({ kind: lit("broken"), why: oneOf("unreadable", "syntax", "presets", "settings"), at: opt(str()) }),
]);
export type PresetFile = Static<typeof PresetFile>;

const By = oneOf("up", "down");
const inLevel = { preset: str(), level: Level };
const entry = { ...inLevel, index: int({ min: 0 }) };
const PresetEdit = union([
	obj({ kind: lit("add"), name: str({ max: 200 }) }),
	obj({ kind: lit("rename"), preset: str(), name: str({ max: 200 }) }),
	obj({ kind: lit("remove"), preset: str() }),
	obj({ kind: lit("move"), preset: str(), by: By }),
	obj({ kind: lit("use"), preset: str() }),
	obj({ kind: lit("addModel"), ...inLevel, model: str({ max: 500 }) }),
	obj({ kind: lit("removeModel"), ...entry }),
	obj({ kind: lit("moveModel"), ...entry, by: By }),
	obj({ kind: lit("think"), ...entry, thinking: union([ThinkingLevel, nul()]) }),
]);
export type PresetEdit = Static<typeof PresetEdit>;

/** For Pi's owners alone. */
export const PresetDesk = utilsPlugin.remote("preset-desk", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: { file: PresetFile },
	methods: {
		edit: method(obj({ revision: str(), edit: PresetEdit })),
		/** Each model provider's type, by which the file names it; it never changes. One that is gone is left out. */
		providerTypes: method(obj({ providers: arr(ProviderId) }), map(str())),
	},
});
