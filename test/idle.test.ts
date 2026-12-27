import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import type { ConversationId, RunEnd, RunEndApi } from "@earendil-works/pi-roam/v1/worker";
import type { OpenHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { parseConfig } from "../src/config.ts";
import { IdleCompaction } from "../src/idle-compact.ts";

it("arms no timer for a run whose end was still being read at the close", async () => {
	const counts: number[] = [];
	const config = parseConfig('{"idleCompact":{"minTokens":1,"minCacheTtlSeconds":10}}');
	const durable = {
		conversation: async () => ({ agent: async () => ({ model: { provider: "p", modelId: "m" } }) }),
		commit: async () => ({}),
		snapshot: async () => ({}),
	};
	const idle = new IdleCompaction(
		() => config,
		() => ({ durable }) as unknown as OpenHarness,
		() => undefined,
		(count) => counts.push(count),
		() => undefined,
	);
	const api = {
		conversationId: 1 as ConversationId,
		entry: async () => ({ model: [{ role: "assistant", usage: { totalTokens: 10 } }] }),
		models: { getModel: () => ({ promptCache: { short: 3600 } }) },
	} as unknown as RunEndApi;
	const end = { kind: "answered", answer: 1 } as unknown as RunEnd;
	await idle.ended(end, api, context);
	assert.deepEqual(counts, [1], "armed while open");
	idle.cancel(api.conversationId);
	const ending = idle.ended(end, api, context);
	idle.close();
	await ending;
	const armed = counts.at(-1);
	idle.cancel(api.conversationId);
	assert.equal(armed, 0);
});
