// The Pi CLI's `provider/id` names as this session's models.
import type { ModelId, ProviderId } from "@earendil-works/pi-roam/v1/providers";
import type { Config, LevelEntry } from "./config.ts";

/** A model provider the session holds: its thing's id, its provider type, whether it offers a model, and their names. */
export type Offer = {
	readonly provider: ProviderId;
	readonly type: string;
	readonly has: (model: ModelId) => boolean;
	readonly title?: string;
	readonly nameOf?: (model: ModelId) => string | undefined;
};
export type Choice = { readonly provider: ProviderId; readonly model: ModelId };

/** The providers offering the model: of the named type when any is, else of any type (a compatible endpoint keeps no Pi CLI name). */
export function offering(spec: string, offers: readonly Offer[]): Choice[] {
	const slash = spec.indexOf("/");
	const model = spec.slice(slash + 1) as ModelId;
	const all = offers.filter(({ has }) => has(model));
	const typed = all.filter(({ type }) => type === spec.slice(0, slash));
	return (typed.length > 0 ? typed : all).map(({ provider }) => ({ provider, model }));
}

/** The one provider offering the model. None or several: `undefined`. */
export function resolveModel(spec: string, offers: readonly Offer[]): Choice | undefined {
	const [found, ...more] = offering(spec, offers);
	return more.length > 0 ? undefined : found;
}

/** Both models' names for people; with their providers' where the models' alone are the same. */
export function namesOf(offers: readonly Offer[], from: Choice, to: Choice): { from: string; to: string } {
	const name = ({ provider, model }: Choice, isFull: boolean) => {
		const offer = offers.find((each) => each.provider === provider);
		const own = offer?.nameOf?.(model) ?? model;
		return isFull && offer?.title !== undefined ? `${own} (${offer.title})` : own;
	};
	const isSame = name(from, false) === name(to, false);
	return { from: name(from, isSame), to: name(to, isSame) };
}

export const choiceKey = ({ provider, model }: Choice): string => `${provider}/${model}`;

type Offered = Choice & Pick<LevelEntry, "thinking">;

/** A level's models the session holds, in order. */
const offered = (level: readonly LevelEntry[], offers: readonly Offer[]): Offered[] =>
	level.flatMap(({ model, thinking }) => {
		const choice = resolveModel(model, offers);
		return choice === undefined ? [] : [{ ...choice, ...(thinking !== undefined && { thinking }) }];
	});

/** Level number `level`'s model: the first, preset by preset, not cooling at `now`; when all are, the soonest back. */
export function levelModel(
	presets: Config["presets"],
	offers: readonly Offer[],
	level: number,
	coolUntil: Readonly<Record<string, number>>,
	now: number,
): Offered | undefined {
	const wait = (choice: Choice) => Math.max(0, (coolUntil[choiceKey(choice)] ?? 0) - now);
	return presets.flatMap((levels) => offered(levels[level] ?? [], offers)).toSorted((a, b) => wait(a) - wait(b))[0];
}

/** The next model after `failed`: from the levels the first preset listing it has it in, preset by preset, one not `cooling`. */
export function nextModel(
	presets: Config["presets"],
	offers: readonly Offer[],
	failed: Choice,
	cooling: (key: string) => boolean,
): Offered | undefined {
	const resolved = presets.map((levels) => levels.map((level) => offered(level, offers)));
	const lists = (level: readonly Choice[] | undefined) =>
		level?.some((choice) => choiceKey(choice) === choiceKey(failed)) === true;
	const listing = resolved.find((levels) => levels.some(lists));
	const own = [0, 1, 2].filter((level) => lists(listing?.[level]));
	return resolved
		.flatMap((levels) => own.flatMap((level) => levels[level] ?? []))
		.find((choice) => choiceKey(choice) !== choiceKey(failed) && !cooling(choiceKey(choice)));
}
