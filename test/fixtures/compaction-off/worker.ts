import { defineFacet } from "@earendil-works/pi-roam/v1";
import { HarnessSettings } from "@earendil-works/pi-roam/v1/worker/harness";

export default defineFacet((_host, self) => {
	self.contribute(HarnessSettings, { compaction: { enabled: false } });
});
