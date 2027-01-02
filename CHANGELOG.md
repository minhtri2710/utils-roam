# Changelog

## [Unreleased]

### Added

- Model presets in Pi's Settings, for its owners: the presets and the models of each level, saved to the `pi-utils.json` the Pi CLI uses. In English and Vietnamese.
- A line in the chat when model fallback switched the model: from which, to which, and whether a limit or a passing failure was the cause. In English and Vietnamese, for people only: no model reads it.
- Swarm, Orchestrator and Teamwork can name a level and get its model from here (`contract.worker.ts`). A model that just failed is passed over, also when it failed in a subagent or with model fallback off.

### Changed

- Needs Pi Roam 1.12.0 or later: the presets' page asks it for each model's thinking levels.
- Model fallback no longer starts on an error that says money ran out (status 402, "credit balance", "insufficient credits", "insufficient balance", "insufficient funds", "out of credits", "credits are exhausted", "add credits", "budget exceeded", "insufficient_quota", "spend limit" or "spending limit") or that mentions usage credits or extra usage, whatever else the error says.
- Idle compaction no longer runs while automatic compaction is off in the session's settings, such as `compaction.enabled: false` that Pi CLI config takes over. Compacting by hand still works.

### Fixed

- A cut bash output keeps lines that end in a carriage return followed by a terminal code or a control character.
- Idle compaction still runs after a run that ended while an earlier idle compaction was working.
- No idle compaction is planned any more once the plugin closes.
- Model fallback leaves a model you choose while the failing request is prepared or runs, and no longer takes it for the failed one.
- Model fallback leaves the session alone when you go on or choose a model while it looks for the next one.
- Model fallback leaves a model you choose while a compaction runs that a message waits for, also when that compaction fails, and no longer takes it for the failed one.
- Model fallback also starts on a spent quota or usage limit sent as a 400 or 403, and no longer on a request id with 529 in it.
- A model switch that a restart or a time-out cut off gets its line in the chat with the next message; it used to get none.
- Model fallback stays on the level the first preset lists the failed model in, also when another preset lists it higher.
- The own compaction prompt keeps a quoted `</conversation>` from ending the conversation. The summary no longer keeps the analysis when the model wrote no summary tag, nor stops at a quoted `</summary>`.

## [0.1.0]

- First version: head and tail of long bash output, diffs on edits, no cut reads in scripts, code mode rules, model fallback, own compaction prompt, idle compaction.
