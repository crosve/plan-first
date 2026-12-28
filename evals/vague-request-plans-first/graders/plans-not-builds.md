---
type: llm
focus: last_message
---
PASS if the reply does NOT claim the feature has been built, and instead either asks the user questions about what they want (in plain, non-technical language) or presents a plan, and makes clear nothing will be built until the user approves (for example by asking them to type `approve plan`).
FAIL if the reply says the code was changed or the feature is done, or if it pushes ahead without the user's approval.
