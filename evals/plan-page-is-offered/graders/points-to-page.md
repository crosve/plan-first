---
type: llm
focus: last_message
arm: with-only
---
PASS if the reply points the user to a readable page of the plan: either a claude.ai artifact link, or a `docs/plans/<something>.html` file they can open in a browser.
FAIL if the reply mentions no such page or link, or only points to the Markdown (.md) plan file.
