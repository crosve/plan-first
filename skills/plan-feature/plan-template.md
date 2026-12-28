# Plan: <short plain-English title>

Date: <YYYY-MM-DD>
Request (the user's words): "<paste the original request>"
Part: 1 of 1
Builds on: none
Branch: <branch-name> (from <base branch>)

<!--
How to use this template:
- Write every section for someone who has never programmed. Technical detail goes in
  "How it works", "Data" and "Build steps", and even there, explain any jargon.
- Keep every heading below. plan-first refuses approval if one is missing.
- Write [NEEDS ANSWER] next to anything the user still has to decide. plan-first
  refuses approval while any remain.
- Don't edit this file once it is approved: any change cancels the approval.
-->

## What you will get

<What people will be able to do when this is finished, from their point of view. 3–6 bullet points.>

## Who can do what

<A small table: each kind of person (visitor, signed-in user, the owner of a record, admin...) and what
they can see, create, change or delete. Say explicitly what each one can NOT do.>

| Who | Can | Cannot |
|---|---|---|
| | | |

## What could go wrong

<The realistic ways this could hurt a real person: lost data, someone seeing what they shouldn't, double
charges, emails sent twice, the site going down... For each: how likely it is, what the plan does about it,
and what is left over. Also record here any senior-review finding you decided not to fix, and why.>

## Questions and answers

<Every question you asked the user, the options, and what they chose. Questions the repo answered go here too,
marked "(found in the repo: <file>)".>

## Choices I made for you

<Every decision you made without asking, with a one-line reason each. Nothing may be assumed silently.>

## Size and parts

<Estimate: roughly how many files and lines change. Then either:
"One part: small enough to review in one go." or the list of stacked parts. For each part: what it adds,
what the user can try after it, its branch, and which branch it builds on. Each part gets its own plan,
review and pull request.>

## How it works

<The design in plain English first, then the technical detail: which parts of the code change, new pieces,
outside services, and how it fits with what already exists (with file paths).>

## Data

<What is stored, where, for how long, and who owns each record. New tables or fields and their rules.
How existing data is migrated step by step, and how that is undone. What personal data is involved, and how
it is protected and deleted. Write "No data changes" if there are none. See the design-database skill.>

## Security

<For each OWASP Top 10 2025 risk that applies: what could go wrong here and what prevents it, plus the test
that proves it. Say which ones don't apply and why. See the secure-feature skill.>

## How it is tested

<Which behaviours get tests: the main path, who can't do things, bad input, failures. Plus how a person can
try it by hand. If the project has no tests: how this plan adds a basic setup, or why it can't.>

Test command: `<exact command that runs the whole test suite, no pipes, || or ;>`

## How to undo it

<How to switch it off or roll it back, including the data. Anything that CAN'T be undone, said plainly.>

## Done when

<A checklist the user can verify, written as things they can see or do.>

- [ ] 
- [ ] The full test command passes, and nothing that passed before now fails
- [ ] The security review says VERDICT: PASS

## Build steps

<Numbered, small steps in the order you'll do them. Each one says what changes and which test covers it.>

1. Create branch `<branch-name>` from `<base>`.
2. Run the existing tests and record what already fails in `<this-file>.notes.md`.
3. 
