// Compacts a large idle conversation shortly before its prompt cache entry expires. Timers live in the worker, which stays
// up for them; a restart drops them.
import { BACKGROUND_CONTEXT, type Context, reportError } from "@earendil-works/pi-roam/v1";
import {
	type Agent,
	AssistantEntry,
	type CompactionSettings,
	type ConversationId,
	getCacheWarmingDelayMs,
	getPromptCacheTtlMs,
	LiveDoc,
	type RunEnd,
	type RunEndApi,
	type SimpleStreamOptions,
} from "@earendil-works/pi-roam/v1/worker";
import { type OpenHarness, topLevel } from "@earendil-works/pi-roam/v1/worker/harness";
import type { Config } from "./config.ts";

export class IdleCompaction {
	readonly #timers = new Map<ConversationId, NodeJS.Timeout>();
	readonly #config: () => Config;
	readonly #harness: () => OpenHarness | undefined;
	readonly #retention: (provider: string) => SimpleStreamOptions["cacheRetention"];
	readonly #busy: (timers: number) => void;
	readonly #policy: () => CompactionSettings | undefined;
	#closed = false;

	constructor(
		config: () => Config,
		harness: () => OpenHarness | undefined,
		retention: (provider: string) => SimpleStreamOptions["cacheRetention"],
		busy: (timers: number) => void,
		policy: () => CompactionSettings | undefined,
	) {
		this.#config = config;
		this.#harness = harness;
		this.#retention = retention;
		this.#busy = busy;
		this.#policy = policy;
	}

	cancel(id: ConversationId): void {
		clearTimeout(this.#timers.get(id));
		if (this.#timers.delete(id)) this.#busy(this.#timers.size);
	}

	close(): void {
		this.#closed = true;
		for (const timer of this.#timers.values()) clearTimeout(timer);
		this.#timers.clear();
	}

	/** Arms the timer when the run that ended left a large enough context in a long enough cache. */
	async ended(end: RunEnd, api: RunEndApi, context: Context): Promise<void> {
		const { enabled, minTokens, minCacheTtlSeconds } = this.#config().idleCompact;
		const durable = this.#harness()?.durable;
		if (!enabled || end.kind !== "answered" || durable === undefined) return;
		const id = api.conversationId;
		const endedAt = Date.now();
		const answer = (await api.entry(AssistantEntry, end.answer, context))?.model?.[0];
		if (answer?.role !== "assistant" || answer.usage.totalTokens < minTokens) return;
		const ref = (await (await durable.conversation(id, context))?.agent(context))?.model;
		const model = ref && api.models.getModel(ref.provider, ref.modelId);
		if (ref === undefined || model === undefined) return;
		const cacheRetention = this.#retention(ref.provider);
		const ttl = getPromptCacheTtlMs(model, cacheRetention && { cacheRetention });
		const delay = ttl === undefined || ttl < minCacheTtlSeconds * 1000 ? undefined : getCacheWarmingDelayMs(ttl);
		if (delay === undefined) return;
		// Nobody comes back to a subagent's conversation.
		if (!(await topLevel({ commit: durable.commit.bind(durable), conversationId: id }, context))) return;
		if ((await durable.snapshot(LiveDoc, id, context))?.run !== undefined || this.#closed) return;
		this.cancel(id);
		const timer = setTimeout(
			() => {
				this.#compact(id)
					.catch((error: unknown) => reportError("utils: idle compaction", error, BACKGROUND_CONTEXT))
					// A run that ended meanwhile armed the next one.
					.finally(() => this.#timers.get(id) === timer && this.cancel(id));
			},
			Math.max(0, endedAt + delay - Date.now()),
		);
		this.#timers.set(id, timer);
		this.#busy(this.#timers.size);
	}

	async #compact(id: ConversationId): Promise<void> {
		const durable = this.#harness()?.durable;
		if (durable === undefined || !this.#config().idleCompact.enabled) return;
		const live = await durable.snapshot(LiveDoc, id, BACKGROUND_CONTEXT);
		if (live?.run !== undefined || live?.compactions !== undefined) return;
		const conversation = await durable.conversation(id, BACKGROUND_CONTEXT);
		const agent = await conversation?.agent(BACKGROUND_CONTEXT);
		if (agent === undefined || !compacts(agent, this.#policy())) return;
		const task = await conversation?.compact(undefined, BACKGROUND_CONTEXT);
		if (task === undefined) return;
		const { outcome } = (await durable.waitForTask(task, BACKGROUND_CONTEXT)).state;
		if (outcome.status === "failed") throw new Error(outcome.error.message);
	}
}

/** Whether `agent`'s conversation compacts by itself, by Durable's own order; `session` is the session's policy. */
function compacts(
	{ model, compaction: own }: Pick<Agent, "model" | "compaction">,
	session?: CompactionSettings,
): boolean {
	const key = `${model?.provider}/${model?.modelId}`;
	const chosen = own?.modelOverrides?.[key]?.enabled;
	if (chosen !== undefined) return chosen;
	if (own?.enabled === false) return false;
	return session?.modelOverrides?.[key]?.enabled ?? own?.enabled ?? session?.enabled ?? true;
}
