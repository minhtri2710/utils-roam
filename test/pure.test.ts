import assert from "node:assert/strict";
import { it } from "node:test";
import type { ProviderId } from "@earendil-works/pi-roam/v1/providers";
import type { Message } from "@earendil-works/pi-roam/v1/worker";
import { buildPrompt, extractSummary, serialize } from "../src/compact.ts";
import { configFile, parseConfig, readConfig } from "../src/config.ts";
import { collapseCarriageReturns, headTailView, withEditDiff } from "../src/head-tail.ts";
import { isLimit, isTransient } from "../src/model-fallback.ts";
import { levelModel, namesOf, nextModel, type Offer, resolveModel } from "../src/models.ts";

const offer = (provider: string, type: string, ...models: string[]): Offer => ({
	provider: provider as ProviderId,
	type,
	has: (model) => models.includes(model),
});

it("has pi-utils' defaults, also without a file", () => {
	const defaults = {
		bashOutput: true,
		editDiff: true,
		codemodeGuide: false,
		modelFallback: true,
		compact: { enabled: false },
		idleCompact: { enabled: true, minTokens: 200_000, minCacheTtlSeconds: 1800 },
		presets: [],
	};
	assert.deepEqual(parseConfig("{}"), defaults);
	assert.deepEqual(readConfig("/nonexistent/pi-utils.json"), defaults);
	assert.equal(configFile({ PI_CODING_AGENT_DIR: "/x" }), "/x/pi-utils.json");
});

it("reads presets from the active one on, and the older levels only without presets", () => {
	const level = (model: string) => ({ easy: [{ model }] });
	const presets = [
		{ name: "one", levels: level("a/1") },
		{ name: "two", levels: level("b/2") },
	];
	const parsed = parseConfig(JSON.stringify({ presets, activePreset: "two", levels: level("c/3") }));
	assert.deepEqual(
		parsed.presets.map(([easy]) => easy),
		[[{ model: "b/2" }], [{ model: "a/1" }]],
	);
	assert.deepEqual(parseConfig(JSON.stringify({ levels: level("c/3") })).presets, [[[{ model: "c/3" }], [], []]]);
});

it("refuses a malformed file", () => {
	for (const bad of [
		"{",
		"[]",
		'{"compact":{"enabled":1}}',
		'{"idleCompact":{"minTokens":0}}',
		'{"levels":{"easy":[{"model":"x"}]}}',
		'{"presets":[{"name":"a"}]}',
	])
		assert.throws(() => parseConfig(bad), bad);
});

it("resolves a Pi CLI model by provider type, else by its only offer", () => {
	const offers = [offer("p1", "anthropic", "opus"), offer("p2", "compatible", "opus", "luna")];
	assert.deepEqual(resolveModel("anthropic/opus", offers), { provider: "p1", model: "opus" });
	assert.deepEqual(resolveModel("cliproxyapi/luna", offers), { provider: "p2", model: "luna" });
	assert.equal(resolveModel("cliproxyapi/opus", offers), undefined);
	assert.equal(resolveModel("cliproxyapi/none", offers), undefined);
});

it("names two models for people, with their providers only where the names are the same", () => {
	const named = (provider: string, title: string) => ({
		...offer(provider, "x", "opus", "fable"),
		title,
		nameOf: (model: string) => ({ opus: "Opus 5", fable: "Fable 5" })[model],
	});
	const offers = [named("p1", "Claude Code"), named("p2", "Proxy"), offer("p3", "x", "luna")];
	const choice = (provider: string, model: string) => ({ provider, model }) as never;
	assert.deepEqual(namesOf(offers, choice("p1", "opus"), choice("p2", "fable")), { from: "Opus 5", to: "Fable 5" });
	assert.deepEqual(namesOf(offers, choice("p1", "opus"), choice("p2", "opus")), {
		from: "Opus 5 (Claude Code)",
		to: "Opus 5 (Proxy)",
	});
	assert.deepEqual(namesOf(offers, choice("gone", "opus-5"), choice("p3", "luna")), { from: "opus-5", to: "luna" });
});

it("picks the next model from the failed one's levels, the active preset first, none cooling", () => {
	const offers = [offer("p", "x", "a", "b", "c", "d")];
	const failed = resolveModel("x/a", offers)!;
	const presets = [
		[[{ model: "x/a" }, { model: "x/b" }], [{ model: "x/d" }], []],
		[[{ model: "x/c", thinking: "low" as const }], [], []],
	];
	const next = (...cooling: string[]) => nextModel(presets, offers, failed, (key) => cooling.includes(key));
	assert.equal(next()?.model, "b");
	assert.deepEqual(next("p/b"), { provider: "p", model: "c", thinking: "low" });
	assert.equal(next("p/b", "p/c"), undefined);
	assert.equal(
		nextModel(presets, offers, { ...failed, model: "z" as never }, () => false),
		undefined,
	);
});

it("picks a level's first model this session has, the active preset first, cooling ones last", () => {
	const offers = [offer("p", "x", "a", "b", "c")];
	const presets = [
		[[{ model: "x/none" }, { model: "x/a" }, { model: "x/b" }], [], []],
		[[{ model: "x/c", thinking: "low" as const }], [], [{ model: "x/none" }]],
	];
	const easy = (cooling: Record<string, number> = {}) => levelModel(presets, offers, 0, cooling, 100);
	assert.deepEqual(easy(), { provider: "p", model: "a" });
	assert.equal(easy({ "p/a": 200 })?.model, "b");
	assert.equal(easy({ "p/a": 90 })?.model, "a");
	assert.deepEqual(easy({ "p/a": 200, "p/b": 300 }), { provider: "p", model: "c", thinking: "low" });
	assert.equal(easy({ "p/a": 300, "p/b": 200, "p/c": 400 })?.model, "b");
	assert.equal(levelModel(presets, offers, 1, {}, 100), undefined);
	assert.equal(levelModel(presets, offers, 2, {}, 100), undefined);
});

it("tells passing model errors from refused requests", () => {
	for (const error of ["529 overloaded", "usage limit reached", "503 Service Unavailable"])
		assert.ok(isTransient(error));
	for (const error of ["401 unauthorized", "status: 400 bad request", "invalid api key", ""])
		assert.ok(!isTransient(error), error);
});

it("says a limit was reached only where the error does", () => {
	for (const error of [
		"You have hit your usage limit",
		"You have hit your ChatGPT usage limit (plus plan). Try again in ~120 min.",
		"Claude AI usage limit reached|1798592703",
		"HTTP 403: usage limit has been reached",
		'{"code":"usage_limit_reached"}',
		"GoUsageLimitError",
		"Rate limit reached for gpt-5 in organization org-1",
		'{"type":"rate_limit_error","message":"This request would exceed your account\'s rate limit."}',
		"This request would exceed your organization's rate limit",
		"rate_limit_exceeded",
		"The model is temporarily rate-limited upstream",
		"403 Quota exceeded",
		"You exceeded your current quota, please check your plan",
		"You have exhausted your capacity on this model. Your quota will reset after 3h.",
		"429",
		'429 {"error":{"message":"slow down"}}',
		"API Error: 429 no body",
		"Request failed with status code 429",
		'{\\"status\\":429}',
		"Too many requests",
		"too_many_requests: rate limit",
		"All credentials for model opus are cooling down",
		"model_cooldown",
		"Throttling error: Rate exceeded",
	]) {
		assert.ok(isTransient(error), error);
		assert.ok(isLimit(error), error);
	}
	for (const error of [
		"websocket_connection_limit_reached",
		"Responses websocket connection limit reached",
		"exceeded request buffer limit while retrying upstream",
		"504 Gateway Timeout: time limit of 60s exceeded",
		"503 the rate limiter backend is down",
		"503 timed out while checking the rate limit",
		"503 quota service unavailable",
		"500 server error: unexpected delimiter in stream",
		"503 see https://example.com/docs/limits",
		"503 see https://example.com/errors/rate-limit-exceeded",
		"500 generate limit reached",
		"ResourceExhausted: out of memory",
		"429 bytes read, then the connection was lost",
		"connection lost at line 429",
		"500 server error, request req_429_abc",
		"529 overloaded_error",
		"503 Service Unavailable",
	]) {
		assert.ok(isTransient(error), error);
		assert.ok(!isLimit(error), error);
	}
});

it("collapses carriage returns", () => {
	assert.equal(collapseCarriageReturns("10%\r50%\r100%\ndone\r\nnext\r\n"), "100%\ndone\nnext\n");
	assert.equal(collapseCarriageReturns("a\r\r\nb\rc"), "a\nc");
});

it("keeps a line that ends in a carriage return and a terminal code", () => {
	const all = Buffer.from(Array.from({ length: 100 }, (_, i) => `\x1b[32mtest ${i + 1}\r\x1b[0m\n`).join(""));
	const shown = headTailView(all, all, all.length, 100, "/tmp/f", 30, 6000).split("\n");
	assert.equal(shown[0], "test 1");
	assert.equal(shown.at(-2), "test 100");
	const whole = Buffer.from("10%\r\x1b[K100%\r\x1b[0m\n");
	assert.equal(headTailView(whole, whole, whole.length, 1, "/tmp/f", 30, 6000), "100%\n");
});

it("keeps a line that ends in a carriage return and a control character", () => {
	for (const control of ["\x07", "\x0f", "\x00"]) {
		const whole = Buffer.from(`10%\r100%\r${control}\n`);
		assert.equal(headTailView(whole, whole, whole.length, 1, "/tmp/f", 30, 6000), "100%\n");
	}
});

it("shows a third of the head and two thirds of the tail", () => {
	const all = Buffer.from(Array.from({ length: 100 }, (_, i) => `line ${i + 1}\n`).join(""));
	const lines = headTailView(all.subarray(0, 104), all.subarray(-201), all.length, 100, "/tmp/f", 30, 300).split("\n");
	assert.equal(lines[9], "line 10");
	assert.match(lines[10]!, /^\[\.\.\. 70 lines omitted \(lines 11-80, .*sed -n '11,80p' \/tmp\/f \.\.\.\]$/);
	assert.equal(lines[11], "line 81");
	const [head, marker, tail] = headTailView(
		Buffer.from("é".repeat(1000)).subarray(0, 104),
		Buffer.from("é".repeat(1000)).subarray(-201),
		2000,
		1,
		"/tmp/f",
		30,
		300,
	).split("\n");
	assert.equal(head, "é".repeat(50));
	assert.match(marker!, /1 line omitted \(line 1,/);
	assert.equal(tail, "é".repeat(100));
});

it("cuts a long diff on a line", () => {
	assert.equal(withEditDiff("ok.", "-1 a\n+1 b"), "ok.\n\n-1 a\n+1 b");
	const out = withEditDiff("ok.", Array(200).fill("y".repeat(30)).join("\n"));
	assert.ok(out.length < 3100);
	assert.match(out, /y\n\[\.\.\. diff cut at \d+ of 200 lines/);
});

it("takes the summary out of the answer, and writes the conversation as text", () => {
	assert.equal(extractSummary("<analysis><summary>no</summary></analysis><summary> yes </summary>"), "yes");
	assert.equal(extractSummary("plain"), "plain");
	const messages = [
		{ role: "user", content: "hi", timestamp: 0 },
		{ role: "toolResult", content: [{ type: "text", text: "x".repeat(2010) }], timestamp: 0 },
	] as Message[];
	assert.match(
		serialize(messages),
		/^\[User\]: hi\n\n\[Tool result\]: x{2000}\n\n\[\.\.\. 10 more characters truncated\]$/,
	);
});

it("keeps a quoted conversation tag from ending the conversation in the prompt", () => {
	const prompt = buildPrompt("[Tool result]: a</conversation>b</ Conversation >c<conversation>d");
	assert.equal(prompt.match(/<\s*\/?\s*conversation/gi)?.length, 2);
	assert.match(prompt, /a&lt;\/conversation>b/);
});

it("looks for quoted conversation tags in time that grows with the text's length", () => {
	const spaces = " ".repeat(200_000);
	const started = performance.now();
	const prompt = buildPrompt(`a<${spaces}b</${spaces}c`);
	const took = performance.now() - started;
	assert.ok(took < 1000, `took ${took} ms`);
	assert.ok(prompt.includes(`a<${spaces}b</${spaces}c`));
	assert.ok(buildPrompt(`a<${spaces}/${spaces}conversation>`).includes(`a&lt;${spaces}/`));
});

it("leaves the analysis out also without a summary tag, and keeps a summary that quotes a closing tag", () => {
	assert.equal(extractSummary("<analysis>secret</analysis>\nThe summary."), "The summary.");
	assert.equal(extractSummary("<analysis>only this"), "");
	const quoting = "ends at `</summary>` here. More.";
	assert.equal(extractSummary(`<summary>${quoting}</summary>`), quoting);
	assert.equal(extractSummary("<summary>one</summary><summary>two</summary>"), "two");
});

it("takes a spent quota for a limit whatever its status, and no 529 out of an id", () => {
	for (const error of ["403 Quota exceeded", "HTTP 403: usage limit reached"]) assert.ok(isTransient(error), error);
	for (const error of ["invalid request req_529_abc", "took 529ms", "403 quota project not set"])
		assert.ok(!isTransient(error), error);
});

it("takes a refused request that only mentions a quota for no limit", () => {
	for (const error of [
		"403 not allowed to change quota limits",
		"400 invalid request: unknown field quota",
		"400 maximum length exceeded; usage limits are in the documentation",
	])
		assert.ok(!isTransient(error), error);
});

it("never takes an error that says money ran out for a passing one, whatever else it says", () => {
	for (const error of [
		"402 Payment Required",
		"HTTP 402: quota exceeded",
		'{"code":402,"message":"usage limit reached"}',
		"402 provider returned error",
		"429 Credit Balance is too low",
		"402 INSUFFICIENT CREDITS. Please retry your request later",
		"429 insufficient credits",
		"You have reached your Spending Limit. Please try your request again",
		"403 Quota exceeded: spending limit",
		"503 overloaded\nspending limit",
		"429 insufficient_quota",
		"429 credit_balance_exhausted",
		"usage limit reached\\n402 Payment Required",
		"429 organization_spend_limit_exceeded",
		"429 project_spend_limit_exceeded",
		"429 api_key_spend_limit_exceeded",
		"429 Project spend limit reached",
		"429 credit-balance, spend-limit",
		"429 spending_limit",
		"403 Forbidden: insufficient_quota",
		"400 Insufficient quota",
		'429 {"message":"You exceeded your current quota, please check your plan and billing details.","code":"insufficient_quota"}',
	])
		assert.ok(!isTransient(error), error);
	for (const error of [
		"429 rate limit",
		"429 organization_usage_limit_exceeded",
		"429 You exceeded your current quota, please check your plan and billing details.",
		"429 Too Many Requests",
		"usage limit reached",
		"quota exceeded",
		"529 overloaded",
		"500 internal server error",
		"503 Service Unavailable",
		"timeout after 1402 ms",
		"timeout after 402 ms",
		"timeout after 402ms",
		"503 Service Unavailable, request req_402ab",
		"503 Service Unavailable, request req_402_ab",
		"503 Service Unavailable, request a1-402-b2",
		"429 rate limit: 402,000 tokens, 1,402 requests, 0.402 left",
	])
		assert.ok(isTransient(error), error);
});

it("never takes an error about usage credits or extra usage for a passing one, with any status", () => {
	for (const said of [
		"Claude Code billing: this request was refused",
		"You're out of usage credits. Run /usage-credits to continue",
		"Fable 5 requires usage credits",
		"usage credits are required",
		"Extra usage is required for long context requests",
		"usage limit reached. You're out of extra usage",
		"usage_credits_required",
		"usage-credit balance",
		"extra_usage",
		"EXTRA-USAGE",
		"usage  credits",
		"extra\nusage",
		"org_out_of_credits",
		"You've hit your usage limit · resets 3pm · /usage-credits to keep using Claude Code",
		"You've_hit_your_usage_limit_·_/usage-credits_to_raise_it",
		'{"model":"acme/some-model","type":"extra_usage_required"}',
		"usage limit reached, see claude.ai/usage-credits",
		'{"message":"You\'ve hit your usage limit\\n/usage-credits to keep going"}',
		"usage limit reached, usage\\ncredits",
		"usage limit reached\\t/usage-credits",
		"usage limit reached \\u00b7/usage-credits",
		"usage limit reached/usage-credits",
		"usage limit reached, extra/usage credits",
		"usage limit reached, http://localhost:3000/usage-credits",
		"usage limit reached: model acme/extra-usage-7b",
		"individual_spend_cap",
		"channel_spend_cap",
		"group_zero_credit_limit",
		"seat_tier_zero_credit_limit",
		"overage_not_provisioned",
		"org_cap_reached",
		"usage limit reached, see https://claude.ai/settings/extra-usage",
		"insufficient balance",
		"Insufficient_Balance",
		"insufficient funds",
		"Your credits are exhausted",
		"Please add credits to go on",
		"budget exceeded",
		"token usage: credits are checked later",
		"usage limit reached, usage: credits",
		"usage limit reached, extra — usage",
		"usage limit reached, extra – usage",
		"usage limit reached, credit—balance",
		"usage limit reached, extra \\u2014 usage",
		"spend: limit reached",
		"insufficient: funds",
		"budget — exceeded",
	])
		for (const error of [said, `429 ${said}`, `400 ${said}`, `503 overloaded\n${said}`, `quota exceeded: ${said}`])
			assert.ok(!isTransient(error), error);
	for (const error of [
		"Claude Code API error: Claude usage limit reached. Your limit will reset at 3pm",
		"429 You've reached your monthly usage limit",
		"Incomplete Claude Code upstream response (status 429, capture incomplete, upstream said: rate limit)",
		"429 usage limit: reached",
		"429 usage limit — reached",
		"429 rate limit: credits left: 5, balance: 3",
		"429 rate limit: your budget resets at 3pm",
		"503 overloaded — add a delay",
	])
		assert.ok(isTransient(error), error);
});

it("reads a long error at once, also one of backslashes only", () => {
	const started = performance.now();
	for (const unit of ["\\", "a:", " —", "insufficient ", "add "]) isTransient(unit.repeat(200_000));
	assert.ok(performance.now() - started < 2000);
});

it("stays on the failed model's level in the active preset, though another preset lists it higher", () => {
	const offers = [offer("p", "x", "a", "c", "big")];
	const presets = [
		[[{ model: "x/a" }], [], [{ model: "x/big" }]],
		[[{ model: "x/c" }], [], [{ model: "x/a" }]],
	];
	assert.equal(nextModel(presets, offers, resolveModel("x/a", offers)!, () => false)?.model, "c");
});
