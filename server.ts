// The presets' desk: Pi's owners read and change the presets of pi-utils.json here.
import { unwatchFile, watchFile } from "node:fs";
import { defineFacet, invalid, PI_WORKSPACE, reportError } from "@earendil-works/pi-roam/v1";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import { admitOwner, ServerRuntime, thingAs } from "@earendil-works/pi-roam/v1/server";
import { messages } from "./messages.ts";
import { PresetDesk } from "./preset-desk.ts";
import { configFile } from "./src/config.ts";
import { EditRefused, editPresets, readPresets } from "./src/preset-file.ts";

export default defineFacet((host) => {
	const path = configFile();
	host.serve(
		PresetDesk,
		(_params, _principal, _admitted, self) => {
			const runtime = self.registry(ServerRuntime);
			const asProvider = thingAs(self, ModelProvider);
			const file = self.writable(readPresets(path));
			const refresh = () => {
				const now = readPresets(path);
				if (JSON.stringify(now) !== JSON.stringify(file.value)) file.set(now);
			};
			// The Pi CLI changes the file too. Asked each second, as file events can stop coming to a long-running server.
			self.open(
				async () => watchFile(path, { interval: 1000, persistent: false }, refresh),
				() => unwatchFile(path, refresh),
			);
			return {
				file: self.derive([file], ([now]) => now),
				edit: async ({ revision, edit }) => {
					try {
						editPresets(path, revision, edit);
					} catch (error) {
						if (!(error instanceof EditRefused)) reportError("utils: pi-utils.json was not written", error);
						const why = error instanceof EditRefused ? error.why : "notWritten";
						throw invalid("args", `utils: the presets were not changed: ${why}`, {
							message: messages.message(why),
						});
					} finally {
						refresh();
					}
					return null;
				},
				// Only code on the server holds a thing by its interface.
				providerTypes: ({ providers }, ctx) =>
					runtime.value.host.root(async (root) => {
						const types = await Promise.allSettled(
							providers.map(async (thing) => {
								const { info } = await asProvider({ workspace: PI_WORKSPACE, thing }, root);
								return [thing, info.value.providerType] as const;
							}),
						);
						return Object.fromEntries(types.flatMap((one) => (one.status === "fulfilled" ? [one.value] : [])));
					}, ctx),
			};
		},
		{ admit: admitOwner },
	);
});
