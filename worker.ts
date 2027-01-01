// Every feature is a hook or a prompt section in each of the session's conversations; the config is read at each use.
import {
	type Context,
	type Ctx,
	contribute,
	defineFacet,
	type PiRoamPrincipal,
	reportError,
	until,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ModelProvider, SessionModels } from "@earendil-works/pi-roam/v1/providers";
import {
	type Agent,
	CompactionTask,
	type ConversationId,
	chord,
	defineExtension,
	type GenerationCheckpoint,
	GenerationTask,
	hook,
	WorkerBusy,
	WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import {
	HarnessPlugins,
	HarnessSettings,
	type InterfaceHeld,
	SessionHarness,
	SessionSettings,
	thingHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { LEVELS, Levels } from "./contract.worker.ts";
import { utilsPlugin } from "./plugin.ts";
import { codemodeGuide } from "./src/codemode-guide.ts";
import { compact } from "./src/compact.ts";
import { type Config, configFile, parseConfig, readConfig } from "./src/config.ts";
import { IdleCompaction } from "./src/idle-compact.ts";
import { Cooldowns, fallBack, tellCutOff } from "./src/model-fallback.ts";
import { levelModel, type Offer, resolveModel } from "./src/models.ts";
import { toolOutput } from "./src/tool-output.ts";

/** The config now; its last good value while the file can't be read, reported once per error. */
function liveConfig(file: string): () => Config {
	let value = parseConfig("{}");
	let reported: string | undefined;
	return () => {
		try {
			value = readConfig(file);
			reported = undefined;
		} catch (error) {
			const text = String(error);
			if (text !== reported) reportError("utils: pi-utils.json was not read", error);
			reported = text;
		}
		return value;
	};
}

export default defineFacet((host) => {
	const config = liveConfig(configFile());
	let offers: (ctx: Ctx<PiRoamPrincipal>) => Promise<readonly Offer[]> = async () => [];
	let cooldowns: (context: Context) => Promise<Readonly<Record<string, number>>> = async () => ({});
	host.serve(Levels, () => ({
		pick: async ({ level, thinking }, ctx) => {
			const { presets } = config();
			const found = levelModel(presets, await offers(ctx), LEVELS.indexOf(level), await cooldowns(ctx), Date.now());
			return found === undefined ? null : { thinking, ...found };
		},
	}));
	contribute(host, utilsPlugin.id("worker"), (self) => {
		const { session } = self.registry(WorkerRuntime).value;
		const settings = self.registry(SessionSettings);
		const run = self.registry(HarnessSettings);
		const open = self.registry(SessionHarness);
		const harness = () => (open.value?.closing === false ? open.value : undefined);
		const timers = self.writable(0);
		self.contribute(WorkerBusy, timers);

		let held: readonly InterfaceHeld<typeof ModelProvider>[] = [];
		thingHarness(self, ModelProvider, (things) => {
			held = things.filter(({ granted }) => granted.has("use"));
			return {};
		});
		const offersBy = (has: (provider: Offer["provider"]) => Offer["has"]): Offer[] =>
			held.map(({ thing, ref }) => ({ provider: thing, type: ref.info.value.providerType, has: has(thing) }));
		cooldowns = async (context) => (await harness()?.durable.snapshot(Cooldowns, context))?.until ?? {};
		offers = async (ctx) => {
			const models = await ctx.get(SessionModels, { workspace: session, agents: "own" });
			// Listed only once their models are in.
			await until(models.complete, (complete) => complete, ctx);
			const rows = (await withTicks(models, "worker")?.list({}, ctx)) ?? [];
			const listed = offersBy((provider) => {
				const models = new Set(rows.find((row) => row.provider === provider)?.models.map(({ model }) => model));
				return (model) => models.has(model);
			});
			return listed.map((offer) => {
				const row = rows.find(({ provider }) => provider === offer.provider);
				if (row === undefined) return offer;
				const nameOf: Offer["nameOf"] = (model) => row.models.find((one) => one.model === model)?.name;
				return { ...offer, title: row.providerName, nameOf };
			});
		};
		const envOf = async (id: ConversationId, context: Context) => {
			const at = await open.value?.location(conversationKey(id), context);
			return at && open.value?.env(at, context);
		};

		/** The model each conversation's latest request, or the compaction it waits for, asked: the one a failed run failed on. */
		const asked = new Map<ConversationId, Agent["model"]>();

		/** The conversations whose switch runs in this worker: it writes its own line. */
		const switching = new Set<ConversationId>();

		const idle = new IdleCompaction(
			config,
			harness,
			(provider) => held.find(({ thing }) => thing === provider)?.ref.promptCache.value.retention,
			(count) => timers.set(count),
			() => run.value?.compaction,
		);
		self.open(
			async () => idle,
			() => idle.close(),
		);

		self.contribute(HarnessPlugins, [
			defineExtension({
				name: utilsPlugin.id("agent"),
				sections: [codemodeGuide(() => config().codemodeGuide)],
				hooks: [
					toolOutput(config, envOf),
					hook(CompactionTask, {
						beforeCompact: async (_compaction, api, context) => {
							// Only one a run waits for ends that run when it fails.
							const task = await harness()?.durable.getTask(api.taskId, context);
							if (task?.owner !== undefined) asked.set(api.conversationId, (await api.agent(context)).model);
							return undefined;
						},
					}),
					compact(config, harness, (spec, api) => {
						// Only models some conversation of the session runs on are loaded in its worker.
						const found = resolveModel(
							spec,
							offersBy((provider) => (model) => api.models.getModel(provider, model) !== undefined),
						);
						return found && api.models.getModel(found.provider, found.model);
					}),
					hook(GenerationTask, {
						beforeRequest: async (_request, api, context) => {
							idle.cancel(api.conversationId);
							const durable = harness()?.durable;
							// The request's own model: the conversation's may be a newer choice already.
							const { state } = (await durable?.getTask(api.taskId, context)) ?? {};
							const checkpoint = state?.checkpoint as GenerationCheckpoint | undefined;
							asked.set(api.conversationId, checkpoint?.phase === "request" ? checkpoint.model : undefined);
							if (durable !== undefined && !switching.has(api.conversationId))
								await tellCutOff(durable, api.conversationId, context);
							return undefined;
						},
						onRunEnd: async (end, api, context) => {
							const id = api.conversationId;
							const failed = asked.get(id);
							asked.delete(id);
							await idle.ended(end, api, context);
							const sources = {
								config,
								harness,
								settings,
								offers: (context: Context) => chord(offers, context),
							};
							switching.add(id);
							try {
								await fallBack(sources, id, failed, end, context);
							} finally {
								switching.delete(id);
							}
						},
					}),
				],
			}),
		]);
	});
});
