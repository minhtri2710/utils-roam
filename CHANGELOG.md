# Changelog

## [Unreleased]

### Added

- Swarm, Orchestrator and Teamwork can name a level and get its model from here (`contract.worker.ts`). A model that just failed is passed over, also when it failed in a subagent or with model fallback off.

### Fixed

- A cut bash output keeps lines that end in a carriage return followed by a terminal code or a control character.
- Idle compaction still runs after a run that ended while an earlier idle compaction was working.
- No idle compaction is planned any more once the plugin closes.
- Model fallback leaves a model you choose while the failing request is prepared or runs, and no longer takes it for the failed one.
- Model fallback leaves the session alone when you go on or choose a model while it looks for the next one.
- Model fallback leaves a model you choose while a compaction runs that a message waits for, also when that compaction fails, and no longer takes it for the failed one.

## [0.1.0]

- First version: head and tail of long bash output, diffs on edits, no cut reads in scripts, code mode rules, model fallback, own compaction prompt, idle compaction.
