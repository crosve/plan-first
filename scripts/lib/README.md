# gate.js internals

`scripts/gate.js` is the entry point the hooks run. It reads the hook input, calls the right handler in `events/` and
prints the answer. Everything else lives here. Each file starts with a one-line description of what it does.

## How a hook flows through the code

```
gate.js ──> events/<event>.js ──> state.js     (load / save the signed lock state)
                                ├─> plans.js     (newest plan, sections, verdicts, approval)
                                ├─> shell/analyze.js  (what a shell command really does)
                                ├─> mcp.js       (what an MCP tool call does)
                                └─> messages.js  (what Claude is told when something is blocked)

after session-start, prompt, post-tool, subagent-stop and stop:
gate.js ──> plan-view.js ──> markdown.js        (bring the plan page up to date)
```

## Files

| File | What it's for |
|---|---|
| **events/** | One file per hook event |
| `events/session-start.js` | Explains the rules and the current state to Claude |
| `events/prompt.js` | The phrases (`approve plan`, `quick fix`, `allow risky step`, `approve push`, `cancel plan`) |
| `events/pre-tool.js` | Allows or blocks an edit, command or MCP call |
| `events/post-tool.js` | Records code changes, test passes and reviewer verdicts (PostToolUse, PostToolUseFailure, SubagentStop) |
| `events/stop.js` | Closes a finished plan, or reminds Claude once per turn |
| **core** | |
| `constants.js` | Phrases, required plan sections, tool groups |
| `state.js` | Per-project lock state in the plugin data folder, signed with a private key |
| `plans.js` | Finding and checking plans in `docs/plans/` |
| `paths.js` | Protected paths, plan docs, temporary files, quick-fix limits |
| `secrets.js` | Real-looking keys in text |
| `repo.js` | Read-only git queries against the project |
| `mcp.js` | Classifying MCP tool calls |
| `messages.js` | Messages shown to Claude when blocked, and the one-time grant check |
| `explain.js` | Readable explanation of a decision: which module classified each part, and who decided |
| `plan-view.js` | The plan page (`docs/plans/<name>.html`): rendering it, where the plan stands, keeping it up to date |
| `markdown.js` | A small, escaping Markdown-to-HTML renderer for the plan page |
| `util.js` | Small helpers |
| **shell/** | Understanding shell commands without running them |
| `shell/tokenize.js` | Splits a command into simple commands, words, redirects and here-docs |
| `shell/analyze.js` | The analyser: classifies each part, follows `$( )`, `bash -c`, `eval`, scripts, aliases |
| `shell/vocab.js` | Command lists and word-level helpers |
| `shell/prefixes.js` | Wrappers in front of a command (`env`, `sudo`, `xargs`, `npx`, `uv run`...) |
| `shell/tests.js` | Test, lint and audit commands, and the flags that disqualify them |
| `shell/readonly.js` | Commands that are read-only only with some flags (`sed`, `awk`, `sort`, `tee`...) |
| `shell/git.js` | git: read, local, push or destructive |
| `shell/cli.js` | `gh`, `claude`, and HTTP clients |
| `shell/infra.js` | Deploys, publishing, cloud tools, database resets, containers |
| `shell/sql.js` | Destructive SQL |
| `shell/powershell.js` | PowerShell cmdlets |
| `shell/result.js` | Combining results of nested commands |
| `shell/options.js` | Per-project options for the analyser (git aliases, package scripts) |

## Rules for changing it

- **Dependencies point one way.**
  - `events/` uses the core modules and `shell/`.
  - `shell/` uses `vocab`, `result` and the core helpers.
  - Nothing imports `events/` or `gate.js`.
- **The one require cycle is deliberate.** `shell/analyze.js` calls `shell/git.js` and `shell/prefixes.js`, and those call back into the analyser for nested commands. They load it lazily (see the comment at the top of each), so keep it that way.
- **No dependencies outside Node.js itself.** The lock must work anywhere Node does.
- **Fail closed.** When in doubt, a command counts as `build` (blocked while locked), not `read`.
- **Every rule has tests, in two places.**
  - **Unit:** `tests/unit/` mirrors this folder, so `lib/shell/git.js` is tested by `tests/unit/shell/git.test.js`.
  - **Integration:** `tests/integration/` checks whole-hook behaviour, including every bypass attempt.
  - Add both for a new rule. Run `npm test`. `npm run test:coverage` fails if coverage drops below the floor.
- **Say who decided.**
  - Classifiers tag their result with `by` (the module) and `rule`, via `by()` in `shell/analyze.js`.
  - Every `deny()` in `events/pre-tool.js` names its module.
  - `explain.js` turns these into the lines shown by `node scripts/gate.js explain` and by failing tests.
  - Keep new rules tagged. `tests/unit/explain.test.js` fails if a denial falls back to "unknown".
