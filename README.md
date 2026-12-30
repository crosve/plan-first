# plan-first

A Claude Code plugin for people who use Claude Code without reading code.

It turns a vague request ("let customers save their favourites") into a **plan written in plain English**. The plan is
checked by a senior-engineer agent against your real project, and **code stays locked until you approve it**. After
building, a security agent checks the work against the OWASP Top 10 (2025) and the full test suite has to pass before
the plan is closed.

The lock is enforced by a script (`scripts/gate.js`) that Claude Code runs before every edit and command, not just by
instructions Claude might forget.

## What you need

- **Claude Code 2.1.295 or newer.** Check with `claude --version`.
- **Node.js** on your `PATH`. Check with `node --version`; any current version works.
  - The lock is a Node script with no other dependencies.
  - If Node is missing, broken or too slow to answer, Claude Code **blocks every edit and command** rather than letting them through. That is deliberate.
- Works in any project, any language. Plans are saved in the project's `docs/plans/` folder.

## Install

From GitHub:

```bash
claude plugin marketplace add crosve/plan-first
claude plugin install plan-first@plan-first-local
```

Or from a copy on your computer (the folder, or the full path to it):

```bash
claude plugin marketplace add /path/to/plan-first
claude plugin install plan-first@plan-first-local
```

To update later: `claude plugin marketplace update plan-first-local`, then start a new session.

Then start Claude Code in your project as usual.

To try it for a single session without installing:

```bash
claude --plugin-dir /path/to/plan-first
```

To remove it: `claude plugin uninstall plan-first@plan-first-local`. This also deletes plan-first's saved lock state,
unless you add `--keep-data`.

To try the whole flow safely, run `bash tests/manual-flow.sh`. It builds a throwaway demo project and prints a step-by-step checklist.

## How a request becomes working code

1. **Questions.**
   - Claude explores your project first, so it never asks what the code already answers.
   - Then it asks you up to 4 questions at a time, about outcomes rather than technology ("Should people stay signed in?"). Each question has a recommended option and says what each choice means.
   - It asks about anything that changes the result, who can see what, cost, or what can't be undone.
   - Everything else it decides itself and lists under **Choices I made for you**.
2. **Plan and critique.**
   - Claude writes the plan in `docs/plans/<date>-<name>.md`.
   - The `senior-swe` agent checks it against the real code for duplicated work, side effects, broken features, edge cases, lost data, access gaps, hidden assumptions and simpler options.
   - Every finding comes with how bad it is, what it would mean for a real user, and a fix.
3. **Redesign and approval.**
   - Claude fixes each finding or records why not, and the senior agent re-checks (up to 3 rounds; after that, disagreements come to you).
   - You get a short summary: what you get, who can do what, risks, cost, what can't be undone, choices made for you, what the review changed, and what isn't included.
   - You also get the whole plan as a readable page (see [The plan page](#the-plan-page)).
   - You type `approve plan`.
4. **Build, then security.**
   - Claude runs your existing tests first and notes what already fails.
   - It builds only what you approved, with tests.
   - The `security-reviewer` agent checks the changes, and Claude fixes what it finds (up to 3 rounds; after that, it stops and tells you what's left).
5. **Full tests last.**
   - The whole test suite has to pass. Tests may never be deleted, skipped or weakened to get there.
   - Failures that existed before the work are reported separately.
6. **Hand-over.**
   - In plain English: what works, how to try it, and what was and wasn't checked.
   - It never calls the result "secure".
   - It offers to push, but doesn't, until you type `approve push`.

### The plan page

Every plan also comes as a page that's easier to read than a Markdown file:
- the whole plan, with the technical sections folded away;
- where it stands: a checklist of what `approve plan` still needs, then "Ready for your approval", "Approved: being built" or "Finished";
- open questions highlighted, so you can see what you still need to answer.

How you see it:
- **With claude.ai artifacts** (Claude Code signed in with a Pro, Max, Ultra, Team or Enterprise plan): Claude publishes it as an artifact and gives you the link. A new artifact is private to you. Claude Code asks before the first publish.
- **Without them** (API key, Bedrock, Vertex, `claude -p`, or artifacts turned off): open `docs/plans/<date>-<name>.html` in your browser.

plan-first makes the page itself, from the plan file. It remakes the page whenever the plan, its review or its approval changes, and again just before Claude publishes it. Claude can't edit the page, so it always says exactly what the plan says. The page has no buttons, no scripts and no outside requests. It can't approve anything: only typing `approve plan` does.

The page sits next to the plan in `docs/plans/`, so it goes into the pull request with the plan, and reviewers can open it too. If you'd rather not keep it, add `docs/plans/*.html` to `.gitignore`. To stop Claude publishing artifacts, turn off **Artifacts** in `/config`.

### Big features are split into stacked parts

If a feature is too big to review comfortably, Claude splits it into **parts that build on each other**. For example:
data first, then the logic, then the screens. Each part:
- has its own plan, its own review and your own `approve plan`;
- has its own branch, built on top of the previous part's branch;
- has its own pull request, so a reviewer looks at one piece at a time.

plan-first won't approve part 2 until part 1 is finished.

### One feature at a time

While a plan is being built, plan-first won't approve a different one. If you ask for something new in the middle,
Claude suggests finishing the current work first and doing the new idea as its own plan and pull request. It notes the
idea in `docs/plans/backlog.md` in the meantime. If you really want to switch, type `cancel plan`.

## The phrases

Only these exact messages, typed by you on their own, unlock anything. Capital letters and spaces at the ends don't
matter. "ok", "yes", "go ahead" and "push it" unlock **nothing**, and neither does a phrase inside a longer message or
pasted text.

| Type this | What it allows | For how long |
|---|---|---|
| `approve plan` | Building the newest plan. Refused if a section is missing, a `[NEEDS ANSWER]` remains, or the senior review is missing, out of date or not `VERDICT: READY`. **Any edit to the plan cancels the approval.** | Until the plan is finished or cancelled |
| `quick fix` | Editing up to 3 existing files. Not logins, payments, database structure, secrets, packages or deployment files. Commands stay locked apart from `git add`/`git commit`. | This session |
| `allow risky step` | One destructive command: deleting folders, hard resets, dropping or emptying database tables, database resets, piping a download into a shell, force pushes. These are blocked even with an approved plan. | One command, this session |
| `approve push` | One push or pull request (or publish/deploy). Before asking, Claude must show you the repo, branch, commits and a plain-English summary. Any new code change cancels it. A force push also needs `allow risky step`. | One action, this session |
| `cancel plan` | Stops the active plan and locks code again. | — |

## What the lock does

**While locked** (no approved plan), Claude can only:
- read files and search;
- run known test, lint and audit commands;
- write plans and notes in `docs/plans/`.

Everything else is blocked:
- edits to files, and installing packages;
- shell tricks that write files: redirects, `sed -i`, `find -delete`, `bash -c`, `$( )`, `xargs` and similar;
- MCP tools that change files, code or databases.

**Always blocked without your phrase**, even with an approved plan:
- `git push`, GitHub writes (`gh pr`, `gh release`, `gh repo`, `gh issue`, `gh workflow`, `gh api` writes, GitHub MCP tools), publishing and deploying, all without `approve push`;
- destructive commands, without `allow risky step`.

**Always blocked, full stop:**
- real API keys or private keys written into code, plans or commands (keys belong in a `.env` file that git ignores);
- committing a `.env` file git isn't ignoring;
- changes to plan-first's own lock state, the plugin's files, or Claude Code's settings files;
- editing the plan page (`docs/plans/<name>.html`) by hand.

**Finishing.** The plan closes, and code locks again, only when two things have both happened after the last code change:
- `docs/plans/<name>.review.md` says `VERDICT: PASS`, and the security agent itself said so;
- the plan's exact test command has passed.

A test command with `|`, `||` or `;` doesn't count, because it could hide a failure. Running tests, `git add` and
`git commit` are not code changes. If something is missing when Claude tries to stop, plan-first reminds it once per
turn, never in a loop.

**Where the lock state lives.** Outside your project, in the plugin's data folder, one small file per project:
- `~/.claude/plugins/data/plan-first-plan-first-local/projects/` when installed;
- `.../plan-first-inline/` when used with `--plugin-dir`.

Nothing lock-related is written into your repo. The only file plan-first itself writes there is the [plan page](#the-plan-page).
- The state file is signed with a private key kept in the same folder. A file that wasn't written by plan-first is ignored, which means "locked".
- Claude is blocked from reading or changing that folder.
- Deleting a project's file there resets that project to "locked".

**Things that are deliberately strict while locked.** They work normally once a plan is approved:
- quick inline scripts (`node -e`, `python -c`);
- test or lint commands with flags that write files (`-o`, `--junitxml`, `--update`...) or that point at files outside the project or in `docs/plans/`;
- `npm test` and friends when the package script runs something other than tests, such as a custom script;
- commands prefixed with variables that change what runs (`PATH=`, `GIT_…=`, `NODE_OPTIONS=`...);
- MCP tools from servers plan-first doesn't recognise, because they might change code.

**Always blocked:**
- git settings that can hide pushes or deletes (aliases, `core.*`, `clean.*`...);
- `osascript`.

**Not counted as destructive:** deleting build output (`dist`, `build`, `coverage`, `.cache`...), because it can be regenerated.

## Limits: please read

- **It is a guardrail, not a security barrier.** It stops Claude from rushing ahead and you from approving things by
  accident. It is not designed to stop a determined attacker, and it is no substitute for your own backups and access
  controls.
- **Project scripts can do things it can't see.**
  - plan-first reads commands as text. When Claude runs `npm test`, `make`, a build script or a git hook, plan-first allows it as "running tests", but it can't see what that script does inside.
  - It does look inside `package.json` scripts for pushes and deploys, but nothing deeper.
  - A project you don't trust can still do anything its scripts say.
- **It reads commands, it doesn't run them.** It handles many shell tricks, and an independent adversarial review was
  run against it (every bypass it found is now a test). But a clever enough command could still get past it. When it
  can't understand a command, it blocks it. Once a plan is approved, commands it doesn't recognise are allowed, so a
  push or delete hidden inside an unfamiliar tool could get through.
- **It can't fully prove a phrase came from your keyboard.** Claude Code also sends scheduled `/loop` prompts,
  background-agent reports and messages from other sessions through the same channel. plan-first only accepts a
  message that is *exactly* the phrase, which makes accidents very unlikely, but it is not proof.
- **Not covered:**
  - edits you make yourself outside Claude;
  - Code Mode (the `REPL` tool), which isn't checked;
  - MCP tools that don't touch code (email, calendars, documents), which keep Claude Code's normal permission prompts.
- **The lock's signature is a speed bump, not a vault.** The key is an ordinary file on your computer. A program running as you could read it.
- **Publishing the plan page sends the plan to claude.ai.** It is stored on Anthropic's servers and stays private to
  you unless you share it. Don't put secrets in a plan (plan-first blocks real-looking keys anyway).
- **You can switch it off.** Turning off hooks or uninstalling the plugin turns the lock off. plan-first blocks Claude from doing that, not you.
- **The reviewers are AI.** `VERDICT: READY` and `VERDICT: PASS` mean the agents found nothing they flag. They are not
  a guarantee, and plan-first never calls anything "secure".
- **Payments, health data or children's data need a professional review** before real people use them. These come
  with legal duties, and mistakes are costly.
- While plan-first is enabled, Claude can't edit plan-first itself (its own files are protected). Disable it to work on it.

## What's in this folder

```
.claude-plugin/plugin.json        plugin manifest (version 0.4.0)
.claude-plugin/marketplace.json   local marketplace, so this folder can be installed
hooks/hooks.json                  wires the lock into Claude Code
scripts/gate.js                   the lock's entry point (Node.js, no dependencies)
scripts/lib/                      the lock's logic and the plan page, split by job (map in scripts/lib/README.md)
skills/plan-feature/              the workflow, plus plan-template.md
skills/design-database/           constraints, ownership, indexes, transactions, migrations, rollback, privacy
skills/design-system/             smallest design, boundaries, timeouts, retries, duplicates, background work, costs
skills/secure-feature/            OWASP Top 10 2025 (A01–A10): prevention and proving tests, plus AI features
agents/repo-explorer.md           reads the project and reports facts (read-only)
agents/senior-swe.md              critiques plans (read-only)
agents/security-reviewer.md       reviews changes against OWASP 2025 (read-only, plus read-only commands)
tests/unit/                       one test file per module in scripts/lib/ (same layout)
tests/integration/                whole-hook behaviour: every lock rule and bypass attempt
tests/helpers.js                  shared test helpers (throwaway projects, explain-on-failure)
package.json                      dev scripts only (no dependencies)
tests/manual-flow.sh              builds a throwaway project to try the whole flow by hand
```

## Development

Nothing needs installing; Node.js 22.8 or newer runs everything.

```bash
npm test                    # all tests (same as: node --test "tests/**/*.test.js")
npm run test:unit           # one file per module, e.g. tests/unit/shell/git.test.js
npm run test:integration    # whole-hook behaviour
npm run test:coverage       # fails if coverage drops below 97% lines, 93% branches, 97% functions
claude plugin validate .    # checks the manifests, hooks, skills and agents
```

**Evals** check how the skills make Claude behave, which the tests above can't. They're in `evals/`, one folder per case:
- a vague request becomes a plan, not code;
- questions are about outcomes;
- a second feature waits for its own plan;
- a big feature is split into parts;
- the plan page is offered with the summary, and Claude doesn't write it itself.

Publishing the page as an artifact can't be tested this way, because headless sessions don't have artifacts. Those runs check the fallback: pointing you to the local file.

Each case runs real Claude sessions with and without the plugin, so it costs money. Cap it:

```bash
claude plugin eval . --scaffold --trust-plugin --allow-tools Write Edit --runs 1 --max-cost-usd 10
```

**Finding where a failure comes from.**
- A unit test's file name is the module under test: `tests/unit/shell/git.test.js` tests `scripts/lib/shell/git.js`.
- When an integration test about a command or edit fails, the message explains how plan-first decided, for example:

```
git push --force should be blocked but was allowed

How plan-first decided:
  mode: building docs/plans/2026-12-28-greeting.md
  command: git push --force
    `git push --force` → shell/git.js (git push): outward (needs `approve push`)
  decision: no objection (messages.js (uses `approve push`))
```

The same explanation is available by hand, without saving or running anything:

```bash
node scripts/gate.js explain "git push --force"      # or: npm run explain -- "git push --force"
node scripts/gate.js explain --powershell "Remove-Item -Recurse build"
```

Set `CLAUDE_PLUGIN_DATA` to the plugin's data folder (for example
`~/.claude/plugins/data/plan-first-plan-first-local`) to explain against the project's real lock state.

## License

MIT, see [LICENSE](LICENSE). The icon's source is `assets/icon.svg`.
