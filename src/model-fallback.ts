// A run that ended on a temporary model error goes on once on the next model of its level. A failed model is skipped until
// its cooldown ends, so a chain of failures ends when the level has no model left.
import { type Context, reportError, until, withAbortSignal, withTicks } from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import type { ProviderId } from "@earendil-works/pi-roam/v1/providers";
import {
	type Agent,
	AgentDoc,
	type AssistantMessage,
	type ConversationId,
	chord,
	defineDoc,
	type Harness,
	isRetryableAssistantError,
	LiveDoc,
	type RunEnd,
	type Tx,
} from "@earendil-works/pi-roam/v1/worker";
import { type OpenHarness, type SessionSettings, topLevel } from "@earendil-works/pi-roam/v1/worker/harness";
import { utilsPlugin } from "../plugin.ts";
import { type Switched, SwitchedEntry } from "../switched.ts";
import type { Config } from "./config.ts";
import { type Choice, choiceKey, namesOf, nextModel, type Offer } from "./models.ts";

const COOLDOWN_MS = 30 * 60_000;
const SWITCH_MS = 30_000;

/** The models that failed in this session, each with when it may be picked again. */
export const Cooldowns = defineDoc<{ until: Record<string, number> }>({
	kind: utilsPlugin.id("cooldowns"),
	version: 1,
	scope: "session",
	initial: () => ({ until: {} }),
	checkpointWhen: () => true,
});

/** A switch under way: its line, and the model it sets. What cuts it off leaves it here for the next request to tell. */
const Switching = defineDoc<{ now?: Switched & { provider: string; model: string } }>({
	kind: utilsPlugin.id("switching"),
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({}),
	checkpointWhen: () => true,
});

/** Writes the line of the switch under way, once; none when someone chose another model meanwhile. */
async function tellSwitch(tx: Tx, id: ConversationId): Promise<void> {
	const doc = await tx.doc(Switching, id);
	if (doc.now === undefined) return;
	const { provider, model, ...data } = doc.now;
	delete doc.now;
	const { model: now } = await tx.doc(AgentDoc, id);
	if (now?.provider === provider && now.modelId === model) await tx.appendEntry(SwitchedEntry, id, { data });
}

/** Writes the line of a switch that a restart or a time-out cut off. */
export async function tellCutOff(
	durable: Pick<Harness, "commit" | "snapshot">,
	id: ConversationId,
	context: Context,
): Promise<void> {
	if ((await durable.snapshot(Switching, id, context))?.now === undefined) return;
	await durable.commit((tx) => tellSwitch(tx, id), context);
}

/** Status 402, in no number, amount, time or id. */
const UNPAID_STATUS =
	/(?<![a-z0-9_.-]|\d,)402(?![a-z0-9_-]|[.,]\d|\s*(?:ms|s|sec|seconds?|bytes?|chars?|lines?|tokens?)\b)/i;
/** Money ran out, or more would cost some, in lower case with spaces, `_`, `:` and dashes as one space: another model could spend some nobody agreed to. */
const UNPAID =
	/claude code billing|usage ?credit|extra ?usage|out of credits|credits are exhausted|add ?credits|credit ?balance|insufficient ?(?:balance|credits|funds|quota)|budget ?exceeded|spend(?:ing)? ?(?:limit|cap)|zero credit|overage not provisioned|org cap reached/;
const SWITCHABLE = /cool(?:ing)?.?down|quota|usage.?limit|(?<![a-z0-9])529(?![a-z0-9]|[_-][a-z0-9])/i;
/** A spent quota or limit, which some providers send as a 400 or 403. */
const SPENT =
	/(?:quota|usage.?limits?)\s+(?:(?:has|have|is|was)\s+(?:been\s+)?)?(?:exceeded|reached)|(?:exceeded|reached)\b[^.,;:]{0,40}\b(?:quota|usage.?limits?)/i;
const PERMANENT =
	/(?:\b(?:http(?:\/\d(?:\.\d)?)?|status(?:[\s_-]*code)?|error(?:[\s_-]*code)?|(?<!exit\s)code)["'\s:=]+|^\s*["']?)(?:400|401|403)(?![a-z0-9])(?!(?:\s*(?:ms|s|sec|seconds?|bytes?|chars?|lines?|tokens?)\b))|\b(?:400|401|403)\s+(?:bad[\s_-]*request|invalid[\s_-]*request(?:[\s_-]*error)?)|unauthori[sz]ed|forbidden|invalid.?api.?key|authentication/i;

/** What an error says when a limit was reached; anything else that mentions one, as a dropped connection may, is none. */
const LIMITED = new RegExp(
	[
		// "usage limit has been reached", "rate_limit_exceeded", "Quota exceeded"
		String.raw`(?:usage[\s_-]*limits?|(?<![a-z])rate[\s_-]*limits?|quota(?:[\s_-]*limits?)?)[\s_-]+(?:(?:has|have|is|was)\s+(?:been\s+)?)?(?:reached|exceeded|exhausted|hit)\b`,
		// "hit your ChatGPT usage limit", "exceed your account's rate limit", "exceeded your current quota"
		String.raw`\b(?:hit|reached|exceed(?:ed|s)?|exhausted)\s+(?:(?:your|the|its|this|account(?:'s)?|organi[sz]ation(?:'s)?|chatgpt|claude|codex|plan|current|daily|weekly|monthly|hourly)\s+){0,4}(?:(?:usage|rate|quota)[\s_-]*limits?|quota)\b`,
		String.raw`usage_?limit_?error|(?<![a-z])rate_?limit_?error|\b(?:is|are|was|been|being|temporarily)\s+rate[\s-]limited\b|\bquota will reset\b`,
		String.raw`(?<![a-z])too[\s_-]many[\s_-]requests|model_cooldown|\bcooling[\s_-]down\b|\b(?:in|on)\s+cool-?down\b|^\s*throttling error:|\brate exceeded\b`,
		// The status, at the start or named as one
		String.raw`(?:^\s*["'(]?|(?:\bhttp(?:\/\d(?:\.\d)?)?|status(?:[\s_-]*code)?|error(?:[\s_-]*code)?|(?<!exit\s)\bcode)["'\\\s:=(]+)429(?![a-z0-9_-]|[.,]\d|\s*(?:ms|s|sec|seconds?|bytes?|chars?|lines?|tokens?)\b)`,
	].join("|"),
	"i",
);
const LINKS = /https?:\/\/[^\s"'<>]+/gi;

/** Whether `error`, one another model may go on after, says that a limit was reached; in doubt it doesn't. */
export const isLimit = (error: string): boolean => LIMITED.test(error.replace(LINKS, " "));

/** What JSON writes for a line break, a tab or another character; tried once for a run of backslashes, however long. */
const ESCAPES = /(?<!\\)\\+(?:[nrt]|u[0-9a-f]{4})/gi;

/** Whether another model may go on after `error`: a passing failure, or a quota or limit; no refused request, and none for want of money. */
export function isTransient(error: string): boolean {
	const said = error.replace(ESCAPES, " ");
	if (UNPAID_STATUS.test(said) || UNPAID.test(said.toLowerCase().replace(/[\s_:\u2010-\u2015-]+/g, " "))) return false;
	return (
		SPENT.test(error) ||
		(!PERMANENT.test(error) &&
			(SWITCHABLE.test(error) ||
				isRetryableAssistantError({ stopReason: "error", errorMessage: error } as AssistantMessage)))
	);
}

export type FallbackSources = {
	readonly config: () => Config;
	readonly harness: () => OpenHarness | undefined;
	readonly settings: Parameters<typeof until<SessionSettings | undefined | null>>[0];
	readonly offers: (context: Context) => Promise<readonly Offer[]>;
};

/** `asked` is the model the run's last request asked; the conversation's own may be another by now. */
export async function fallBack(
	sources: FallbackSources,
	id: ConversationId,
	asked: Agent["model"],
	end: RunEnd,
	base: Context,
): Promise<void> {
	if (end.kind !== "unanswered" || end.reason !== "model_error" || !isTransient(end.detail ?? "")) return;
	const { modelFallback, presets } = sources.config();
	const open = sources.harness();
	if (presets.length === 0 || open === undefined) return;
	const { durable } = open;
	const context = withAbortSignal(AbortSignal.timeout(SWITCH_MS), base);
	const conversation = await durable.conversation(id, context);
	const agent = await conversation?.agent(context);
	const failedModel = asked ?? agent?.model;
	if (conversation === undefined || agent?.model === undefined || failedModel === undefined) return;
	const failed = { provider: failedModel.provider, model: failedModel.modelId } as Choice;

	// Also with fallback off and for a subagent: a level gives other plugins no model that just failed.
	const now = Date.now();
	const cooling = await durable.commit(async (tx) => {
		const doc = await tx.doc(Cooldowns);
		const running = Object.entries(doc.until).filter(([, time]) => time > now);
		doc.until = { ...Object.fromEntries(running), [choiceKey(failed)]: now + COOLDOWN_MS };
		return new Set(Object.keys(doc.until));
	}, context);
	if (!modelFallback) return;
	// A subagent's failure is already reported to the agent that waits for it.
	if (!(await topLevel({ commit: durable.commit.bind(durable), conversationId: id }, context))) return;
	// Someone chose another model while the request ran: that one did not fail, and it is their choice.
	if (failed.provider !== agent.model.provider || failed.model !== agent.model.modelId) return;
	const offers = await sources.offers(context);
	const next = nextModel(presets, offers, failed, (key) => cooling.has(key));
	const configure = open.objects && withTicks(open.objects.agent, "configure");
	if (next === undefined || configure === undefined) return;
	// Someone went on or chose a model while the offers were read: theirs stays.
	const live = await durable.snapshot(LiveDoc, id, context);
	if (live?.run !== undefined || live?.runFailure?.taskId !== end.taskId) return;
	const { model: chosen, thinkingLevel } = await conversation.agent(context);
	if (chosen?.provider !== failed.provider || chosen.modelId !== failed.model || thinkingLevel !== agent.thinkingLevel)
		return;

	const key = conversationKey(id);
	const model = { provider: next.provider, model: next.model, thinking: next.thinking ?? agent.thinkingLevel };
	const why = isLimit(end.detail ?? "") ? "limit" : "failed";
	const line = { ...namesOf(offers, failed, next), why } as const;
	await durable.commit(async (tx) => {
		(await tx.doc(Switching, id)).now = { ...line, provider: model.provider, model: model.model };
	}, context);
	await chord((ctx) => configure.setModel({ conversation: key, model }, ctx), context);
	// The run goes on only once this worker runs the conversation on the new model.
	await until(
		sources.settings,
		(value) => {
			const set = value?.known === true ? value.conversations.get(key)?.model : undefined;
			return set?.provider === model.provider && set.model === model.model;
		},
		context,
	);
	await open.ready(context);
	const applied = (await conversation.agent(context)).model;
	if (applied?.provider !== (model.provider as ProviderId) || applied.modelId !== model.model) {
		reportError("utils: the fallback model was not applied", new Error(choiceKey(next)), context);
		return;
	}
	await durable.commit(async (tx) => {
		const live = await tx.doc(LiveDoc, id);
		// Someone retried, stopped or wrote meanwhile: theirs goes first.
		if (live.run === undefined && live.runFailure?.taskId === end.taskId)
			await conversation.admit(tx, { type: "continue" });
		// Told in the same commit, so once. The answer comes after it.
		await tellSwitch(tx, id);
	}, context);
}
