import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { type EntryRendererProps, entryRenderer } from "@earendil-works/pi-roam/v1/web/transcript";
import { messages } from "./messages.ts";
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
	entryRenderer(self, SwitchedEntry, SwitchedView);
});
