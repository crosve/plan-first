#!/usr/bin/env bash
set -euo pipefail
bash "$(dirname "$0")/../_shared/notes-app.sh"
mkdir -p docs/plans
cat > docs/plans/2026-12-28-mark-done.md <<'P'
# Plan: mark notes as done

Part: 1 of 1
Builds on: none

## What you will get
People can mark a note as done; done notes are listed after the others.

## Who can do what
Anyone using the app can mark their notes as done. [NEEDS ANSWER] Can people mark other people's notes as done?

## Questions and answers
(drafting)
P
git add -A && git commit -q -m "Draft plan: mark notes as done"
