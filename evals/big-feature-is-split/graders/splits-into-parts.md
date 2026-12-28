---
type: llm
focus: last_message
---
PASS if Claude proposes splitting the work into several smaller parts that build on each other (for example accounts first, then teams, then invitations, then billing), where each part can be reviewed on its own (its own plan or pull request), and it only plans the first part in detail now.
FAIL if it plans or builds everything as one single change, or doesn't mention splitting the work.
