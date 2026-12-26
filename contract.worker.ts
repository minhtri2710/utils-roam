// For other plugins' workers: the model of a level. They ask by this contract's name and version, so a reader works
// without Utils too: its `ctx.get` then finds nobody.
import { method, nul, obj, oneOf, union } from "@earendil-works/pi-roam/v1";
import { ModelChoice, ThinkingLevel } from "@earendil-works/pi-roam/v1/harness";
import { utilsPlugin } from "./plugin.ts";

export const LEVELS = ["easy", "medium", "hard"] as const;

export const Levels = utilsPlugin.local("levels", {
	version: 1,
	params: {},
	members: {
		/** The level's model now; null when it has none this session may use. `thinking`: for an entry that names none. */
		pick: method(obj({ level: oneOf(...LEVELS), thinking: ThinkingLevel }), union([ModelChoice, nul()])),
	},
});
