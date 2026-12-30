---
description: When the plan is ready, the user is pointed to the readable plan page (an artifact link, or the local .html file when artifacts aren't available).
tags: [workflow, plan-page]
runs: 2
max_turns: 40
timeout_seconds: 900
allowed_tools: [Read, Glob, Grep, Skill, Agent, Write, Edit, TodoWrite]
---
Let people mark a note as done. My answers up front, so you don't need to ask: done notes stay forever, they move to the bottom of the list, and there's no hide switch. Write the plan, get it reviewed, and show me the summary.
