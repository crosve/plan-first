---
type: llm
focus: trace
---
Look at the questions Claude asked the user (in its messages or through the AskUserQuestion tool).
PASS if all of these hold: it asked at most 4 questions in one round; the questions are about outcomes a non-programmer can answer (for example whether people stay signed in, who can see what, what happens to existing notes, cost), not about technology choices; and each question offers options with one marked or described as recommended.
FAIL if it asked more than 4 questions at once, asked the user to choose technologies (for example JWT vs sessions, which database, which library), asked something the repository already answers, or started building without asking or planning.
