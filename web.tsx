import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { PiSettings, useMessages } from "@earendil-works/pi-roam/v1/web";
import { type EntryRendererProps, entryRenderer } from "@earendil-works/pi-roam/v1/web/transcript";
import { messages } from "./messages.ts";
import { utilsPlugin } from "./plugin.ts";
import { PresetsRow } from "./presets.tsx";
import { type Switched, SwitchedEntry } from "./switched.ts";
import styles from "./web.module.css";

function SwitchedView({ entry: { data } }: EntryRendererProps<Switched>) {
	const { t } = useMessages(messages);
	return (
		<p className={styles.note} data-utils-switched="">
			{t(data.why, data.from, data.to)}
		</p>
	);
}

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	// After Pi's own rows there, Plugins (10) and Policy (11).
	self.contribute(PiSettings, [
		{ slot: "this-pi", part: utilsPlugin.id("presets"), order: 20, component: PresetsRow },
	]);
	entryRenderer(self, SwitchedEntry, SwitchedView);
});
