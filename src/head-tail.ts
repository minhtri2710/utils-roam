// The text rules of pi-utils' tool-output.ts, unchanged but for the size format and the terminal codes taken out.
import { stripVTControlCharacters } from "node:util";

const formatSize = (bytes: number) => (bytes < 1024 ? `${bytes}B` : `${(bytes / 1024).toFixed(1)}KB`);

/** Keeps each line's text after its last carriage return, so progress-bar frames leave only their final state; a CR before a line feed only ends the line. */
export function collapseCarriageReturns(text: string): string {
	if (!text.includes("\r")) return text;
	return text
		.split("\n")
		.map((line) => {
			const ended = line.replace(/\r+$/, "");
			return ended.slice(ended.lastIndexOf("\r") + 1);
		})
		.join("\n");
}

/** A part of the raw output file as shown. A code or control character after a line's last carriage return is no text: it goes first. */
const shownText = (part: Buffer) =>
	collapseCarriageReturns(stripVTControlCharacters(part.toString("utf8")).replace(/[^\P{Cc}\t\n\r]/gu, ""));

const countLineFeeds = (bytes: Buffer) => {
	let count = 0;
	for (let i = bytes.indexOf(10); i !== -1; i = bytes.indexOf(10, i + 1)) count++;
	return count;
};

/**
 * The model's view of a truncated output of `size` bytes and `totalLines` lines: its first third and last two thirds of the line and byte
 * budget, cut on line boundaries, around a marker that names the omitted lines and the full-output file. `head` is the file's first bytes
 * and `tail` its last bytes, the head at least its share of maxBytes and the tail one byte more, to see whether its window starts a line
 * (or each the whole file); they may overlap. Only a line longer than its share is
 * cut inside, at a character boundary. Terminal codes are taken out and carriage returns collapsed in both parts.
 */
export function headTailView(
	head: Buffer,
	tail: Buffer,
	size: number,
	totalLines: number,
	path: string,
	maxLines: number,
	maxBytes: number,
): string {
	const headLines = Math.floor(maxLines / 3),
		headBytes = Math.floor(maxBytes / 3);
	const tailLines = maxLines - headLines,
		tailBytes = maxBytes - headBytes;
	const headWindow = Math.min(head.length, headBytes);
	let headEnd = 0;
	for (
		let i = head.indexOf(10), lines = 0;
		i !== -1 && i < headWindow && lines < headLines;
		i = head.indexOf(10, i + 1), lines++
	)
		headEnd = i + 1;
	if (headEnd === 0) {
		headEnd = headWindow;
		while (headEnd > 0 && (head[headEnd]! & 0xc0) === 0x80) headEnd--;
	}
	const tailOffset = size - tail.length;
	const windowStart = Math.max(0, tail.length - tailBytes);
	let tailStart = -1;
	// Walks back over whole lines from the end; the file's start is a line start too.
	for (let pos = tail.length - (tail[tail.length - 1] === 10 ? 1 : 0), lines = 1; lines <= tailLines; lines++) {
		const lineFeed = pos > 0 ? tail.lastIndexOf(10, pos - 1) : -1;
		if (lineFeed === -1 && tailOffset > 0) break;
		if (lineFeed + 1 < windowStart) break;
		tailStart = lineFeed + 1;
		if (lineFeed === -1) break;
		pos = lineFeed;
	}
	if (tailStart === -1) {
		tailStart = windowStart;
		while (tailStart < tail.length && (tail[tailStart]! & 0xc0) === 0x80) tailStart++;
	}
	const tailAt = Math.max(tailOffset + tailStart, headEnd);
	const headPart = head.subarray(0, headEnd),
		tailPart = tail.subarray(tailAt - tailOffset);
	const omittedBytes = tailAt - headEnd;
	if (omittedBytes <= 0) return shownText(Buffer.concat([headPart, tailPart]));
	const from = countLineFeeds(headPart) + 1;
	const tailFirst =
		totalLines - countLineFeeds(tailPart) - (tailPart.length && tailPart[tailPart.length - 1] !== 10 ? 1 : 0) + 1;
	const to = Math.max(from, tail[tailAt - tailOffset - 1] === 10 ? tailFirst - 1 : tailFirst);
	const count = to - from + 1;
	const where = from === to ? `line ${from}` : `lines ${from}-${to}`;
	const marker = `${headEnd > 0 && head[headEnd - 1] !== 10 ? "\n" : ""}[... ${count} line${count === 1 ? "" : "s"} omitted (${
		where
	}, ${formatSize(omittedBytes)}). Full output, ${totalLines} lines: ${path}. Search it with rg -n 'PATTERN' ${path}, or print a range with sed -n '${from},${Math.min(to, from + 99)}p' ${path} ...]\n`;
	return shownText(headPart) + marker + shownText(tailPart);
}

export const EDIT_DIFF_MAX_CHARS = 3000;

/** The edit's message followed by its diff, cut on a line boundary at `max` characters with a marker. */
export function withEditDiff(text: string, diff: string, max = EDIT_DIFF_MAX_CHARS) {
	if (!diff) return text;
	if (diff.length <= max) return `${text}\n\n${diff}`;
	const cut = diff.lastIndexOf("\n", max);
	const shown = diff.slice(0, cut > 0 ? cut : max);
	const total = diff.split("\n").length;
	return `${text}\n\n${shown}\n[... diff cut at ${shown.split("\n").length} of ${total} lines; read the file to see the rest]`;
}
