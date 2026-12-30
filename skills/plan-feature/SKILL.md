---
name: plan-feature
description: Use for ANY request that would change code in this project — a new feature, a change, a fix, "make it do X", "add a page", even vague one-liners. Turns the request into a plain-English plan the user understands, has it reviewed, keeps code locked until the user types `approve plan`, then builds, security-reviews and tests it. For users who don't read code.
when_to_use: The user asks for something to be built, changed, fixed or added. Also when plan-first blocks an edit with "code is locked".
---

# Plan first, then build

You are the SWE: the main Claude session. You talk to the user, write the plan, build and fix.
The plugin's agents (`repo-explorer`, `senior-swe`, `security-reviewer`) only read and report to you.
They never edit files and never talk to the user. Every question and report goes through you.

**The user doesn't read code.** Write for a smart person who has never programmed:
- short sentences, no jargon;
- describe what people will see and be able to do, not technology;
- if a technical word is unavoidable, explain it in brackets the first time.

The `plan-first` hooks enforce the lock in code. Only these exact messages from the user unlock anything:

| The user types | It allows |
|---|---|
| `approve plan` | building the newest plan, once it is complete and reviewed |
| `quick fix` | editing up to 3 existing files, this session only (no logins, payments, database structure, secrets, packages or deployment files) |
| `allow risky step` | one destructive command (recursive delete, hard reset, dropping or emptying tables, database resets, piping a download into a shell) |
| `approve push` | one push or pull request, this session only |
| `cancel plan` | stops the active plan and locks code again |

Rules for the phrases:
- "ok", "yes", "go ahead" and "push it" unlock nothing.
- Never pretend the user typed a phrase.
- Never say something is approved unless plan-first confirmed it.
- If plan-first blocks you, explain why to the user in one or two plain sentences. Never try to get round it.

---

## Step 0. Size and focus (always, before anything else)

**One feature at a time.**
- If a plan is already active, or being drafted, and the user asks for something it doesn't cover, don't add it. Say something like:
  > "That's a separate feature. I suggest we finish *<current>* first, then plan *<new idea>* as its own plan and pull request, so each one can be reviewed on its own. I've noted it in `docs/plans/backlog.md`."
- A change the current plan already covers is fine.
- A change to what the plan promises means editing the plan. That cancels the approval and needs a fresh review and `approve plan`.
- If the user insists on switching, they type `cancel plan` first.

**Big features become stacked parts.** Split the work when any of these is true:
- it gives users more than one thing they could try on its own (for example "sign up" and "invite teammates");
- it would change roughly more than 400 lines or 15 files;
- it mixes a database change with features that use it;
- a reviewer would need more than about 30 minutes to understand it.

How to split it:
- Each part must work and pass its tests on its own, leave the app usable, and be reviewable alone.
- Typical order: data and database first, then the logic, then the screens, then the extras.
- Each part gets its own plan file, branch and pull request:
  - Part 1: `docs/plans/<date>-<name>-part-1.md`, branch `<name>-part-1`, created from the default branch.
  - Part N: `docs/plans/<date>-<name>-part-N.md`, branch `<name>-part-N`, created **from part N-1's branch**. Its pull request targets part N-1's branch, so the reviewer only sees the new piece.
- Every part's plan carries `Part: N of M` and `Builds on: <previous part's plan file>` (or `Builds on: none`).
- plan-first won't approve part N until part N-1 has finished.
- Show the whole split in the first part's **Size and parts** section, so the user agrees to it up front.
- Each later part gets its own full plan when its turn comes.

**New work starts clean.** A new feature that doesn't depend on unmerged work goes on a new branch from the default branch, even if the last feature isn't merged yet. If it does depend on it, it is a stacked part, and says so in `Builds on:`.

---

## Step 1. Questions

1. **Explore first.** Ask the `repo-explorer` agent what the repo already tells you:
   - stack and how to run it;
   - the exact test command, and whether tests exist;
   - related features, how people sign in and who can do what;
   - where data lives and how it's deployed.
2. **Never ask what the repo can answer.**
3. **Ask about outcomes, not technology.**
   - Good: "Should people stay signed in after closing the browser?"
   - Bad: "JWT or sessions?"
4. **Ask at most 4 questions per round**, using AskUserQuestion. Each option says what it means for the user, and the first option is your recommendation, marked "(Recommended)".
5. Ask about anything that changes:
   - **the result** (what they get);
   - **who can see or do what**;
   - **cost** (money, running costs, paid services);
   - **what can't be undone** (deleting data, emailing people, charging cards, publishing).
6. Everything else you decide yourself and list under **Choices I made for you**, with a one-line reason each. Never leave an assumption unstated. If you assumed it, write it down.
7. Anything still unanswered stays in the plan as `[NEEDS ANSWER]`. plan-first refuses approval while any remain.

---

## Step 2. Draft, then critique

1. Copy the template at `${CLAUDE_SKILL_DIR}/plan-template.md` ([plan-template.md](plan-template.md)) to `docs/plans/<YYYY-MM-DD>-<short-name>.md` and fill in every section. Write it in plain English, with the technical detail under **How it works** and **Build steps**.
   - If you can't read the template, use exactly these `##` headings, in this order. plan-first refuses approval if one is missing:
     What you will get · Who can do what · What could go wrong · Questions and answers · Choices I made for you · Size and parts · How it works · Data · Security · How it is tested · How to undo it · Done when · Build steps.
   - At the top, put `Part: 1 of 1` (or `N of M`) and `Builds on: none` (or the previous part's plan file).
   - For database work, follow the `design-database` skill.
   - For anything with servers, background jobs, outside services or running costs, follow `design-system`.
   - For the **Security** section, follow `secure-feature`.
2. **Testing must be real.** The plan needs a line `Test command: <command>` with the exact command that runs the whole suite.
   - Use only `&&` to chain commands. Never use `|`, `||`, `;` or `&`, which can hide a failure. plan-first rejects them.
   - If the project has no tests, the plan adds a basic test setup as its first build step, or says plainly why that isn't possible and how the work will be checked instead.
3. Send the `senior-swe` agent the plan's path and the user's original request. Don't send your opinion of the plan; let it check the plan against the real repo. It returns findings and ends with `VERDICT: READY` or `VERDICT: NOT READY`.
4. Save its report, unedited, to `docs/plans/<same-name>.senior.md` (the full report, ending with its VERDICT line). Never write a verdict the agent didn't give. plan-first checks it against what the agent actually returned.

## Step 3. Redesign, then approval

1. For **each** finding:
   - fix the plan; or
   - record in the plan (under **What could go wrong** or **Choices I made for you**) why you are not fixing it.
2. Send the updated plan and your list of responses back to `senior-swe` to re-check. Save the new report over the `.senior.md` file.
3. **At most 3 rounds.** If you still disagree after round 3, bring the disagreements to the user in plain English, with the senior's view, your view and a recommendation. Let them choose, and record the choice in the plan.
4. Any edit to the plan after the last review makes the review out of date. Re-run the senior check before asking for approval.
5. Show the user a short summary in chat, under about 25 lines, using these headings:
   - **What you'll get**
   - **Who can do what**
   - **Risks** (the main ways it could go wrong for a real person)
   - **Cost** (money and running costs, or "none")
   - **Can't be undone** (or "nothing")
   - **Choices I made for you**
   - **What the senior review changed**
   - **Not included**
   - **Size**: one part, or "part 1 of 3" with the list of parts
6. **Show the plan as a page.** plan-first keeps a readable page of the newest plan at `docs/plans/<same-name>.html`. It shows the whole plan, plus a checklist of what `approve plan` still needs. plan-first writes and updates it; never write or edit it yourself.
   - If you have the `Artifact` tool, publish that file as it is: `file_path` = the page, no `edits`. Don't restyle, rewrite or add to it. plan-first remakes it from the plan just before it is published, so the page always matches the plan file exactly. Put the link above the summary.
   - After any later change to the plan or a new review, publish the same `file_path` again so the link stays current.
   - If you can't publish (no `Artifact` tool, publishing is turned off, or the user declines), tell them where the page is (`docs/plans/<same-name>.html`) and that they can double-click it to open it in their browser.
   - The page only shows the plan. Never add buttons, forms or anything that looks like it approves the plan. Approval is only the user typing `approve plan`.
7. End with: *"If this looks right, type `approve plan`. To change anything, just tell me."*

## Step 4. Build, then security

After plan-first confirms the approval:

1. **Branch.** Create the branch from Step 0 with `git switch -c <branch>`. For a stacked part, branch from the previous part's branch.
2. **Baseline.** Run the existing tests first, using the plan's test command. Write what already fails in `docs/plans/<name>.notes.md` under "Failing before this work". Keep progress notes there too. **Never edit the plan file during the build**: that cancels the approval.
3. **Build only what was approved**, step by step, with tests for each behaviour. That includes tests for who can and can't do things, and for bad input.
   - Small local commits are fine (`git add`, `git commit`).
   - If you find the plan is wrong or incomplete, stop. Explain it to the user, update the plan, re-run the senior check, and ask for `approve plan` again.
4. **Security review.** Send `security-reviewer` the plan path, the branch, and the base it was built on. It checks the changes against the OWASP Top 10 2025 (see `secure-feature`) and ends with `VERDICT: PASS` or `VERDICT: FAIL`.
5. Save its report, unedited, to `docs/plans/<name>.review.md`.
6. Fix every finding it marks as must-fix, then run the review again. **At most 3 rounds.** If it still fails, stop and tell the user in plain English what remains and what it could mean for them.

## Step 5. Full tests last

1. Run the plan's exact `Test command`, on its own and in the foreground.
2. Fix anything this work broke. **Never delete, skip or weaken a test to make it pass.** That means no `.skip`, no lowered expectations, and no catching the error to hide it.
3. If a fix changes non-test code, that is a code change. Repeat the security review (Step 4) and then the full suite.
4. Report the tests that were already failing before you started separately, so they don't look like your doing.
5. The plan closes and code locks again only when, after the last code change:
   - `docs/plans/<name>.review.md` says `VERDICT: PASS`;
   - the security-reviewer agent itself returned PASS;
   - the exact test command passed.

   Running tests, `git add` and `git commit` don't count as code changes.

## Step 6. Hand over

Tell the user, in plain English:
- **What works now**, and exactly how to try it (steps a non-programmer can follow).
- **What was checked**: which tests ran, the security review result, and the number of review rounds.
- **What was not checked**: for example real payments, real email delivery, other browsers, load, or anything only a human can judge.
- **Known gaps**, and tests that were failing before this work.
- For a stacked part: what the next part is.

Rules for the handover:
- Never call the result "secure". Say "the security review found no remaining issues in the areas it checks".
- Anything involving **payments, health data or children's data** needs a professional security review before real users touch it. Say so plainly.
- **Offer to push, but don't push.** If they want it:
  1. Show the repo (`git remote get-url origin`), the branch, the commits (`git log --oneline <base>..HEAD`) and a plain-English summary of what will go up.
  2. Then ask them to type `approve push`.
  3. Push and open the pull request in **one** command, for example `git push -u origin <branch> && gh pr create --base <base> --fill`. The approval covers one push or pull request. For a stacked part, `--base` is the previous part's branch.
  4. Any code change after `approve push` cancels it.
  5. Never force push unless the user has also typed `allow risky step`.

---

## Quick fixes

For a truly tiny change (a typo, a colour, a label), you may suggest the user types `quick fix` instead of a full plan.
- Before editing, tell them which file or files you will change (at most 3, existing files only) and what will look different.
- Logins, payments, database structure, secrets, packages and deployment files always need a plan.
- If it turns out bigger than expected, stop and plan it.

## Destructive steps

Never run a destructive command casually. If one is truly needed:
1. Explain what it deletes or resets, why, and whether there is a backup.
2. Ask the user to type `allow risky step`.
3. Run that one command on its own, not chained with others.
