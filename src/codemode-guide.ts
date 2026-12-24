import { CODEMODE_TOOL_NAME, section } from "@earendil-works/pi-roam/v1/worker";

const RULES = [
	"MCP tools are flat: tools.mcp__<server>__<tool>, with each character not valid in a JavaScript identifier replaced by _ (mcp__dev-radius__search is tools.mcp__dev_radius__search).",
	"When unsure a path exists, find it (find or grep) first instead of guessing file names.",
	"Use store() only for small state (at most 262144 characters per value); keep large data in files or in the script.",
	"Wrap independent calls in Promise.allSettled so one failure does not discard the other results.",
	"When a script fails, read the error message and change the script to fix it; never retry the same script unchanged.",
	"In a script, read fails when the file, or the range asked for, is too long to return whole: page with offset and limit. Change files with edit instead of writing back what read returned.",
	"The sandbox has no setTimeout: to wait, run sleep through bash. For multiline text, backticks or complex regex, use tools.write or a single-quoted heredoc (<<'EOF') instead of inlining it in a shell string.",
];
const GUIDE = RULES.map((rule) => `- ${rule}`).join("\n");

/** The rules, while the setting is on and the request offers code mode. */
export const codemodeGuide = (enabled: () => boolean) =>
	section("codemode_guidelines", ({ agent }) =>
		enabled() && agent.tools.some(({ name }) => name === CODEMODE_TOOL_NAME) ? GUIDE : undefined,
	);
