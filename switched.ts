// The note of a model switch: an entry for people, which no model reads.
import { obj, oneOf, type Static, str } from "@earendil-works/pi-roam/v1";
import { utilsPlugin } from "./plugin.ts";

/** Stored in conversations, which are never migrated: only optional fields may join. Names as people know the models. */
export const Switched = obj({ from: str(), to: str(), why: oneOf("limit", "failed") });
export type Switched = Static<typeof Switched>;
export const SwitchedEntry = utilsPlugin.entry<Switched>("model-switched");
