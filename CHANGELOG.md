# Changelog

All notable changes to plan-first. Versions follow [semantic versioning](https://semver.org/).

## 0.4.0 (2026-12-30)

### Added
- **The plan page.** plan-first keeps a readable page of the newest plan at `docs/plans/<name>.html`. It shows the whole plan (technical sections folded) and where it stands: a checklist of what `approve plan` still needs, or "Approved" or "Finished".
  - Claude publishes it as a private claude.ai artifact and links it with the plan summary. Without artifacts, you open the file in a browser.
  - plan-first makes it from the plan whenever the plan, its review or its approval changes, and again just before it is published, so it always matches the plan. Claude can't edit it.
  - It has no scripts, forms or outside requests, and approves nothing.
- The lock now checks the `Artifact` tool:
  - it can't publish or read plan-first's private files or Claude's settings, or publish a file containing a real-looking key;
  - a publish with `edits` changes a file, so it is checked like an edit;
  - saving artifact files into the project needs an approved plan;
  - review agents can't publish.
- An eval case, `plan-page-is-offered`.

### Changed
- `approve plan` and the plan page share one list of checks (`approvalChecks` in `plans.js`). The refusal messages are unchanged.

## 0.3.0 (2026-12-28)

### Security fixes in the lock
Found by two adversarial reviews and new unit tests. Each one now has a regression test.

**Pushes and publishes that got past `approve push`:**
- brace expansion: `git {push,}`, `npm {publish,}`, `{git,push}`;
- wildcards: `git pus?`;
- parentheses: `(git push)`;
- wrappers and tools: `script`, `setsid`, `arch`, `watch`, `flock`, `osascript`, git `send-pack` / `subtree` / `lfs` / `submodule foreach` / `rebase -x`, git aliases, httpie / xh / wget methods, `curl -K`, and many deploy and publish tools.

**Destructive commands that got past `allow risky step`:**
- `rm -rf dist/../src`;
- git option abbreviations (`--har`);
- discarding changes via checkout, switch and restore;
- SQL inside comments, files, pipes and containers;
- `manage.py flush`, `sail`;
- download-then-run;
- PowerShell `iex (iwr …)`.

**Code changes while locked:**
- `git log --output`, `sed -I`, `uniq -`;
- environment variables in front of commands (`GIT_*`, `LESSOPEN`, `NODE_OPTIONS`, `PATH`);
- `node -e … --test` and `python -c … -m pytest`;
- test-runner output flags;
- `npx` of arbitrary packages;
- tests and sourcing after `cd` out of the project;
- `history -w`, `hash -p`, `less -o`, `sort --compress-program`, `rg --hostname-bin`, and pager options;
- unknown MCP servers.

**The lock itself:**
- Lock state is now signed, and Claude can't read or change plan-first's data folder.
- Hooks running at the same time no longer lose updates. Before, parallel edits could exceed `quick fix`'s 3-file limit.
- A `.env` staged via `git stage`, `add -Av`, magic pathspecs or `update-index` is now caught.

### Fixed
- Found in a live end-to-end run:
  - The plan didn't close when Claude finished the work after a Stop-hook reminder. It closed only on a later turn.
  - `approve plan` refused plans whose headings used contractions ("What you'll get"). The skill now also lists the exact headings, in case Claude can't read the template.
- Wrongly blocked commands while locked, now allowed:
  - `awk` and `base64`;
  - venv `source`, `export`, `set` and loops;
  - test logs written to temp folders;
  - read-only `docker`, `kubectl`, `terraform`, `aws` and `helm` queries;
  - `git fetch`, `git tag --sort`, `gh -R`;
  - `php artisan test` and `format:check` scripts.
- GitHub and GitLab MCP reads like `list_merge_requests`, `get_commit` and `get_workflow_run` are no longer treated as writes.
- Claude's usual here-doc commit messages work.
- Deleting build output (`dist`, `coverage`...) is no longer treated as destructive.
- Windows: paths compare correctly regardless of case, slashes and short names, and `/tmp` in Git Bash is treated as the temp folder. Line endings are kept as LF.

### Added
- **`node scripts/gate.js explain "<command>"`** shows which module classified each part of a command and who made the decision. Nothing is run or saved. Failing tests print the same explanation.
- The lock is split into small modules under `scripts/lib/`, with a map in `scripts/lib/README.md`.
- Tests:
  - unit tests per module (`tests/unit/`, same layout as `scripts/lib/`) and integration tests per behaviour (`tests/integration/`), 810 in all;
  - a coverage floor (`npm run test:coverage`);
  - CI on Linux, macOS and Windows (Node 22 and 24).
- Evals (`evals/`) for how the skills make Claude behave. Run them with `claude plugin eval . --scaffold --allow-tools Write Edit`.

## 0.2.0 (2026-12-28)

First version: the plan-feature workflow, the design-database, design-system and secure-feature skills, the read-only repo-explorer, senior-swe and security-reviewer agents, and the lock (`approve plan`, `quick fix`, `allow risky step`, `approve push`, `cancel plan`).
