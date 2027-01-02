// "Model presets" in Pi's Settings, for its owners: the presets, and each one's levels. Every change is saved at once.
import { PI_WORKSPACE } from "@earendil-works/pi-roam/v1";
import { THINKING_LEVELS } from "@earendil-works/pi-roam/v1/harness";
import type { ProviderId } from "@earendil-works/pi-roam/v1/providers";
import {
	ActionRow,
	AddIcon,
	ArrowDownwardIcon,
	ArrowUpwardIcon,
	CheckIcon,
	ConfirmSheet,
	DeleteIcon,
	EditIcon,
	ErrorLine,
	type Held,
	InputRow,
	LayersIcon,
	PickRow,
	RowHeading,
	RowList,
	RowNote,
	RowSheet,
	SheetFrame,
	SmartToyIcon,
	useAction,
	useHeld,
	useMessages,
	useSheet,
	useWorkspace,
	ValueRow,
	WarningIcon,
} from "@earendil-works/pi-roam/v1/web";
import { ModelPicker, useSessionModels } from "@earendil-works/pi-roam/v1/web/providers";
import { useEffect, useMemo, useState } from "react";
import { LEVELS } from "./contract.worker.ts";
import { messages } from "./messages.ts";
import { type Entry, type Level, type Preset, PresetDesk, type PresetEdit, type PresetFile } from "./preset-desk.ts";
import { type Offer, offering } from "./src/models.ts";

const FILE = ["file"] as const;
type Desk = Held<typeof PresetDesk, typeof FILE>;
type ReadFile = Extract<PresetFile, { kind: "read" }>;

export function PresetsRow() {
	const { t } = useMessages(messages);
	const hold = useHeld(PresetDesk, {}, FILE);
	const sheet = useSheet();
	if (hold.kind === "failed") return <ValueRow description={hold.error} Icon={LayersIcon} label={t("presets")} />;
	if (hold.kind !== "ready") return null;
	const { file } = hold.held.data;
	return (
		<>
			<ValueRow
				data={{ "data-utils-presets-row": "" }}
				Icon={LayersIcon}
				label={t("presets")}
				onChoose={() => sheet.open("presets")}
				value={file.kind === "broken" ? t("fileHasError") : (file.active ?? t("noPresets"))}
			/>
			{sheet.isOpen("presets") ? (
				<SheetFrame onClose={sheet.close} title={t("presets")}>
					{file.kind === "broken" ? <Broken file={file} /> : <Presets desk={hold.held} file={file} />}
				</SheetFrame>
			) : null}
		</>
	);
}

function Broken({ file: { why, at } }: { readonly file: Extract<PresetFile, { kind: "broken" }> }) {
	const { t } = useMessages(messages);
	return (
		<ErrorLine
			text={
				why === "presets" ? t("presetsMistake", at ?? "presets") : t(why === "settings" ? "settingsMistake" : why)
			}
		/>
	);
}

/** Changes of the file as the page shows it now. `save` answers whether the change was made. */
function useEdit(desk: Desk, file: ReadFile) {
	const action = useAction(desk);
	const save = async (edit: PresetEdit) =>
		(await action.run((ctx) => desk.plain.edit({ revision: file.revision, edit }, ctx))).kind === "done";
	return { save, error: action.error, pending: action.pending };
}

function Presets({ desk, file }: { readonly desk: Desk; readonly file: ReadFile }) {
	const { t } = useMessages(messages);
	const sheet = useSheet();
	const { save, error, pending } = useEdit(desk, file);
	const [name, setName] = useState("");
	const [chosen, setChosen] = useState("");
	const open = (which: "levels" | "acts", preset: string) => {
		setChosen(preset);
		sheet.open(which);
	};
	const add = async () => {
		if (name.trim() !== "" && (await save({ kind: "add", name: name.trim() }))) setName("");
	};
	const { presets, active, older } = file;
	return (
		<>
			<RowNote>{t("presetsNote")}</RowNote>
			{older ? <RowNote Icon={WarningIcon}>{t("older")}</RowNote> : null}
			<RowList data={{ "data-utils-presets": "" }}>
				{presets.map(({ name: preset, levels }) => (
					<ValueRow
						data={{ "data-utils-preset": preset }}
						description={t("counts", levels.easy.length, levels.medium.length, levels.hard.length)}
						key={preset}
						label={preset}
						more={{
							label: t("actionsFor", preset),
							onChoose: () => open("acts", preset),
							data: { "data-utils-preset-acts": preset },
						}}
						onChoose={() => open("levels", preset)}
						value={preset === active ? t("active") : undefined}
					/>
				))}
				<InputRow
					data={{ "data-utils-new-preset": "" }}
					label={t("newPreset")}
					onChange={setName}
					onSubmit={() => void add()}
					placeholder={t("newPresetHint")}
					value={name}
				/>
				<ActionRow
					data={{ "data-utils-add-preset": "" }}
					disabled={pending || name.trim() === ""}
					Icon={AddIcon}
					label={t("addPreset")}
					onChoose={() => void add()}
				/>
			</RowList>
			<ErrorLine text={error} />
			{sheet.isOpen("levels") ? (
				<SheetFrame onClose={sheet.close} title={chosen}>
					<Levels desk={desk} file={file} preset={presets.find((one) => one.name === chosen)} />
				</SheetFrame>
			) : null}
			{sheet.isOpen("acts") ? (
				<PresetActs desk={desk} file={file} onClose={sheet.close} onRenamed={setChosen} preset={chosen} />
			) : null}
		</>
	);
}

function PresetActs({
	desk,
	file,
	preset,
	onClose,
	onRenamed,
}: {
	readonly desk: Desk;
	readonly file: ReadFile;
	readonly preset: string;
	readonly onClose: () => void;
	readonly onRenamed: (name: string) => void;
}) {
	const { t } = useMessages(messages);
	const sheet = useSheet();
	const { save, error, pending } = useEdit(desk, file);
	const { presets, active, revision } = file;
	const at = presets.findIndex(({ name }) => name === preset);
	return (
		<RowSheet
			data={{ "data-utils-acts": "" }}
			Icon={LayersIcon}
			line={at === -1 ? t("gone") : t("place", at + 1, presets.length)}
			onClose={onClose}
			onRename={async (name, ctx) => {
				await desk.plain.edit({ revision, edit: { kind: "rename", preset, name } }, ctx);
				onRenamed(name);
			}}
			title={preset}
		>
			{({ close, rename }) =>
				at === -1 ? (
					<ErrorLine text={error} />
				) : (
					<>
						<RowList>
							{preset === active ? null : (
								<ActionRow
									data={{ "data-utils-use": "" }}
									disabled={pending}
									Icon={CheckIcon}
									label={t("use")}
									onChoose={async () => {
										if (await save({ kind: "use", preset })) close();
									}}
								/>
							)}
							<ActionRow
								data={{ "data-utils-rename": "" }}
								Icon={EditIcon}
								label={t("rename")}
								onChoose={rename}
							/>
							<Moves at={at} of={presets.length} onMove={(by) => void save({ kind: "move", preset, by })} />
							<ActionRow
								danger
								data={{ "data-utils-remove": "" }}
								Icon={DeleteIcon}
								label={t("remove")}
								onChoose={() => sheet.open("remove")}
							/>
						</RowList>
						<ErrorLine text={error} />
						{sheet.isOpen("remove") ? (
							<ConfirmSheet
								act={t("remove")}
								onClose={sheet.close}
								onConfirm={async (ctx) => {
									await desk.plain.edit({ revision, edit: { kind: "remove", preset } }, ctx);
								}}
								text={t("removePresetText")}
								title={t("removePreset", preset)}
							/>
						) : null}
					</>
				)
			}
		</RowSheet>
	);
}

function Moves({
	at,
	of,
	onMove,
}: {
	readonly at: number;
	readonly of: number;
	readonly onMove: (by: "up" | "down") => void;
}) {
	const { t } = useMessages(messages);
	return (
		<>
			<ActionRow
				data={{ "data-utils-up": "" }}
				disabled={at === 0}
				Icon={ArrowUpwardIcon}
				label={t("moveUp")}
				onChoose={() => onMove("up")}
			/>
			<ActionRow
				data={{ "data-utils-down": "" }}
				disabled={at === of - 1}
				Icon={ArrowDownwardIcon}
				label={t("moveDown")}
				onChoose={() => onMove("down")}
			/>
		</>
	);
}

const INFO = ["info"] as const;
/** The models a new session at Pi may use, with each provider's type, by which the file names it. */
function usePiModels(desk: Desk) {
	const pi = useWorkspace(PI_WORKSPACE, INFO);
	const info = pi.kind === "ready" ? pi.held.data.info : undefined;
	const offered = useSessionModels(info?.present === true ? info.workspace : undefined, "new");
	const rows = offered.kind === "ready" ? offered.rows : undefined;
	const { overlap, error } = useAction(desk);
	const { plain } = desk;
	const [types, setTypes] = useState<{ readonly of: string; readonly byProvider: Readonly<Record<string, string>> }>();
	const providers = rows?.map(({ provider }) => provider).join("\n");
	useEffect(() => {
		if (providers === undefined) return;
		const ids = providers.split("\n").filter((id) => id !== "") as ProviderId[];
		void overlap(async (ctx) =>
			setTypes({ of: providers, byProvider: await plain.providerTypes({ providers: ids }, ctx) }),
		);
	}, [providers, overlap, plain]);
	return useMemo(() => {
		const why = offered.kind === "failed" ? offered.error : offered.kind === "unavailable" ? offered.why : error;
		if (rows === undefined || types === undefined || types.of !== providers) return { error: why };
		const offers = rows.flatMap(({ provider, models }): Offer[] => {
			const type = types.byProvider[provider];
			return type === undefined
				? []
				: [{ provider, type, has: (model) => models.some((one) => one.model === model) }];
		});
		return { error: why, rows, offers };
	}, [offered, error, rows, types, providers]);
}
type PiModels = ReturnType<typeof usePiModels>;

function Levels({
	desk,
	file,
	preset,
}: {
	readonly desk: Desk;
	readonly file: ReadFile;
	readonly preset: Preset | undefined;
}) {
	const { t } = useMessages(messages);
	const models = usePiModels(desk);
	if (preset === undefined) return <RowNote>{t("gone")}</RowNote>;
	return (
		<>
			<ErrorLine text={models.error} />
			{LEVELS.map((level) => (
				<LevelRows desk={desk} file={file} key={level} level={level} models={models} preset={preset} />
			))}
		</>
	);
}

function LevelRows({
	desk,
	file,
	level,
	models,
	preset: { name: preset, levels },
}: {
	readonly desk: Desk;
	readonly file: ReadFile;
	readonly level: Level;
	readonly models: PiModels;
	readonly preset: Preset;
}) {
	const { t } = useMessages(messages);
	const sheet = useSheet();
	const { save, error } = useEdit(desk, file);
	const [chosen, setChosen] = useState(0);
	const entries = levels[level];
	const { rows, offers } = models;
	const entry = entries[chosen];
	return (
		<div data-utils-level={level}>
			<RowHeading>{t(level)}</RowHeading>
			<RowList>
				{entries.length === 0 ? <ValueRow label={t("noModels")} /> : null}
				{entries.map((one, index) => {
					const { name, line, problem } = shownModel(one, models);
					return (
						<ValueRow
							data={{ "data-utils-model": one.model, "data-utils-unusable": problem }}
							description={problem === undefined ? line : t(problem)}
							Icon={problem === undefined ? SmartToyIcon : WarningIcon}
							// A model may be listed twice, by hand.
							key={`${one.model} ${index}`}
							label={`${index + 1}. ${name}`}
							onChoose={() => {
								setChosen(index);
								sheet.open("model");
							}}
							value={one.thinking}
						/>
					);
				})}
				<ValueRow
					control={
						<ModelPicker
							models={offers && rows}
							onChange={({ provider, model }) => {
								const type = offers?.find((offer) => offer.provider === provider)?.type;
								if (type !== undefined)
									void save({ kind: "addModel", preset, level, model: `${type}/${model}` });
							}}
							value={null}
						/>
					}
					Icon={AddIcon}
					label={t("addModel")}
				/>
			</RowList>
			<ErrorLine text={error} />
			{sheet.isOpen("model") && entry !== undefined ? (
				<ModelActs
					at={chosen}
					entry={entry}
					error={error}
					models={models}
					of={entries.length}
					onClose={sheet.close}
					onMove={async (by) => {
						if (await save({ kind: "moveModel", preset, level, index: chosen, by }))
							setChosen(by === "up" ? chosen - 1 : chosen + 1);
					}}
					onRemove={() => save({ kind: "removeModel", preset, level, index: chosen })}
					onThink={(thinking) => void save({ kind: "think", preset, level, index: chosen, thinking })}
				/>
			) : null}
		</div>
	);
}

/** An entry's model as people know it, and why it can't be used: nothing is said of that while the models load. */
function shownModel({ model: spec }: Entry, { rows, offers }: PiModels) {
	if (rows === undefined || offers === undefined) return { name: spec };
	const [found, ...more] = offering(spec, offers);
	if (found === undefined) return { name: spec, problem: "unavailable" as const };
	if (more.length > 0) return { name: spec, problem: "ambiguous" as const };
	const info = rows
		.find(({ provider }) => provider === found.provider)
		?.models.find(({ model }) => model === found.model);
	return { name: info?.name ?? spec, line: spec, info };
}

function ModelActs({
	entry,
	at,
	of,
	models,
	error,
	onClose,
	onMove,
	onRemove,
	onThink,
}: {
	readonly entry: Entry;
	readonly at: number;
	readonly of: number;
	readonly models: PiModels;
	readonly error: string | undefined;
	readonly onClose: () => void;
	readonly onMove: (by: "up" | "down") => void;
	readonly onRemove: () => Promise<boolean>;
	readonly onThink: (thinking: NonNullable<Entry["thinking"]> | null) => void;
}) {
	const { t } = useMessages(messages);
	const { name, info } = shownModel(entry, models);
	const levels = THINKING_LEVELS.filter(
		(one) => info === undefined || info.thinkingLevels.includes(one) || one === entry.thinking,
	);
	return (
		<RowSheet
			data={{ "data-utils-acts": "" }}
			Icon={SmartToyIcon}
			line={t("place", at + 1, of)}
			onClose={onClose}
			title={name}
		>
			{({ close }) => (
				<>
					<RowList>
						<PickRow
							data={{ "data-utils-thinking": "" }}
							label={t("thinking")}
							onPick={(picked) => onThink(levels.find((one) => one === picked) ?? null)}
							options={[
								{ value: "", label: t("thinkingUnset") },
								...levels.map((one) => ({ value: one as string, label: one })),
							]}
							presentation="dropdown"
							value={entry.thinking ?? ""}
						/>
						<Moves at={at} of={of} onMove={onMove} />
						<ActionRow
							danger
							data={{ "data-utils-remove": "" }}
							Icon={DeleteIcon}
							label={t("remove")}
							onChoose={async () => {
								if (await onRemove()) close();
							}}
						/>
					</RowList>
					<ErrorLine text={error} />
				</>
			)}
		</RowSheet>
	);
}
