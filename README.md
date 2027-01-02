# Utils

Small helpers for Pi Roam's agent, ported from the Pi CLI extension [pi-utils](https://github.com/minhtri2710/pi-utils). They work in every session by themselves; only the model presets have a page, in Settings.

## What it does

| Feature | Setting | Default |
| --- | --- | --- |
| A bash output that was cut shows its first third and last two thirds, with a marker naming the missing lines and the full output's file | `bashOutput` | on |
| An edit's result includes the diff (at most 3000 characters) | `editDiff` | on |
| A `read` in a script fails when its result was cut, so a script never takes a part for the whole file | none | always on |
| Short rules for writing scripts are added to the prompt | `codemodeGuide` | off |
| After a temporary model error or a usage limit, the session switches to the next model of the same level (the active preset first, then the others) and goes on; a line in the chat says so | `modelFallback` | on |
| Compaction uses a more detailed summary prompt | `compact` | off |
| A large idle conversation is compacted shortly before its prompt cache expires, unless automatic compaction is off in the session's settings | `idleCompact` | on |

## Settings

The plugin reads the Pi CLI's `pi-utils.json`, in `PI_CODING_AGENT_DIR` or else `~/.pi/agent`, on the machine Pi Roam runs on. It writes the file only when an owner of Pi changes the presets in Settings (see [Model presets](#model-presets)); every other setting is changed in the file. Changes apply at once. While the file has an error, the last good settings stay and the error is logged.

```json
{
  "compact": { "enabled": true, "model": "openai/some-model" },
  "idleCompact": { "enabled": true, "minTokens": 200000, "minCacheTtlSeconds": 1800 },
  "activePreset": "main",
  "presets": [
    {
      "name": "main",
      "levels": {
        "easy": [{ "model": "openai/small" }, { "model": "anthropic/small" }],
        "hard": [{ "model": "anthropic/large", "thinking": "high" }]
      }
    }
  ]
}
```

The levels also serve other plugins: Swarm, Orchestrator and Teamwork can name a level (`easy`, `medium` or `hard`) instead of a model. They get the level's first model that the session may use, the active preset first, then the others. A model that failed in the session on a limit or another passing error, also in a subagent, is passed over until its 30 minutes are up, unless all of them failed. This also holds with `modelFallback` off, which then switches no agent's model.

Without `presets`, an older top-level `levels` is used as the only preset.

A model is written `provider/id`, as in the Pi CLI. It is matched to a model provider of that type in the session. If there is none, the only provider offering that model id is used. With several, the model is skipped.

## Model presets

Owners of Pi find **Model presets** in Pi's Settings, under "This Pi". There they add, rename, reorder and remove presets, make one active, and in each level add, reorder and remove models and set their thinking level. Models are chosen from those a new session may use. A model in the file that Pi doesn't offer stays listed, marked as not usable, until someone removes it.

- The server takes changes from owners only. Agents get no tool for them.
- Each change is saved at once to the same file the Pi CLI uses. Everything else in the file stays, also `max` and settings the plugin doesn't know; the file is laid out anew with two spaces. Its mode stays, and a symbolic link stays one.
- If the file changed since the page read it, nothing is saved, and the page shows the file as it is now.
- While the file has an error, the page says so and changes nothing.

## Limits

- Between the last look at the file and the saving of a change there is a moment in which a change by another program is lost.
- The line about a switch names both models, not the provider's error. It says a limit was reached only where the error does, such as "usage limit reached", "rate limit exceeded", "quota exceeded", "too many requests", "cooling down" or status 429; for any other error it says the model can't answer right now. If a restart or a time-out cuts the switch off once the model is set, the line comes with your next message. Without this plugin, or with a version before the line, old chats open as ever and don't show it.
- Fallback only starts from a model that is listed in a level. It changes the session's model, and it stays changed. A failed model is skipped for 30 minutes. Subagents do not fall back. A restart of the server just as a run fails can lose the switch; send the message again.
- An error that says money ran out or more would cost some (status 402, "credit balance", "insufficient credits", "insufficient balance", "insufficient funds", "out of credits", "credits are exhausted", "add credits", "budget exceeded", "insufficient_quota", "spend limit", "spending limit", "usage credits", "extra usage" or "Claude Code billing:") switches no model, on purpose: another model could spend money you did not agree to. A usage limit that only offers usage credits also stops and waits for you. This goes by the words of the error, also with a colon or a dash between them, so a model or path named with them switches nothing either, and a provider that words it otherwise may still cause a switch.
- An agent with a shell can edit `pi-utils.json`, and with it the levels.
- `compact.model` is used only while a conversation of the session runs on that model. Otherwise the session's own model writes the summary.
- A model you choose while a compaction runs is lost if the session's worker restarts and that compaction then fails: fallback may switch to another. Choose it again.
- Idle compaction timers do not survive a restart. Most models' caches are shorter than the default 30 minutes, so nothing happens for them.
- Pi Roam removes carriage returns from bash output before plugins see it. Progress bars are cleaned up only in output long enough to be cut.

## Differences from pi-utils

- No autocomplete: Pi Roam's composer gives plugins no way to read the draft or show ghost text.
- No changed description of the `read` tool.
- A level gives its first usable model. It does not spread work by how busy a model is, and `max` is ignored.
- Rules that are not true in Pi Roam were changed or left out.

## Development

```sh
npm install --ignore-scripts
mkdir -p node_modules/@earendil-works
ln -sfn "$(npm root -g)/@earendil-works/pi-roam" node_modules/@earendil-works/pi-roam
for name in react @types/react; do
	ln -sfn "$(npm root -g)/@earendil-works/pi-roam/node_modules/$name" "node_modules/$name"
done
npm run check
npm test
```

The page test needs Chrome or Chromium; `CHROMIUM_BIN` names one it does not find by itself.
