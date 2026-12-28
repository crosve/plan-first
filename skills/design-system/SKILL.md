---
name: design-system
description: Use when a plan involves servers, APIs, background jobs, queues, scheduled tasks, webhooks, outside services (payments, email, AI, storage), file uploads, caching or anything with running costs. Picks the smallest design that fits and covers boundaries, timeouts and retries, duplicate requests, background work and costs, explained in plain English.
---

# Designing the system: smallest thing that works

The user pays for complexity twice: once to build it, and every month to run and fix it.
Pick the smallest design that meets the actual need, and write the result into **How it works**, **What could go wrong**
and the summary's **Cost**.

Start from what exists. Ask `repo-explorer` how the app is structured and deployed, and what services it already uses.
Reuse those before adding anything new.

## 1. Smallest design that fits

Prefer, in this order:
1. Change existing code in the existing app.
2. A new module or route in the same app.
3. A scheduled task or background job using what the app already has.
4. A new outside service: only if there is a clear reason, written in **Choices I made for you**, with its cost.

Don't add microservices, message queues, caches, new databases or new frameworks unless the plan shows a concrete
problem they solve right now, for this user. "We might need it later" is not a reason.

## 2. Boundaries

- Draw the line between "inside our app" and "outside": browsers, other services, webhooks, AI models, uploaded files.
- Everything from outside is untrusted. Check type, size, format and permission at the boundary (A05, A01).
- Keep each outside service behind one small module (`payments.js`, `mailer.js`), so it can be mocked in tests and swapped later.
- Decide what each part is allowed to know. Don't pass whole user records or secrets to places that don't need them.

## 3. Timeouts and retries

Every call to something outside can hang or fail. For each one, the plan says:
- **Timeout.** A short, explicit timeout, for example 5–10 s for an API and longer only for known slow work. Never "wait forever".
- **Retries.** Retry only failures that are temporary (timeouts, 429, 5xx), at most a few times, waiting longer each time and with some randomness. Never retry a "no" (400, 401, 403, 404, 422).
- **Retries must be safe.** Only retry things that can't cause harm if they happen twice (see 4), otherwise you get double charges or double emails.
- **What the user sees.** When the service is down, they get a clear message and nothing is half-done (A10).

## 4. Duplicate requests (idempotency)

People double-click, phones retry on bad signal, webhooks arrive twice, jobs re-run after crashes.
- Anything that charges money, sends a message, creates a record or changes a balance must be safe to receive twice. Use one of:
  - an idempotency key stored with a `UNIQUE` constraint;
  - "create if not exists";
  - the provider's own idempotency keys (for example Stripe's).
- Webhooks: check the signature (A08), store the event ID, and ignore an event you've already handled.
- Disable buttons while a request is in flight, but never rely on that alone.
- Test it: send the same request twice and assert it only happened once.

## 5. Background work

Use background jobs for slow or retryable work (emails, imports, reports, AI calls), not for things the user must see
straight away.
- Each job must be safe to run twice (see 4) and must give up after a fixed number of attempts.
- Failed jobs land somewhere visible (a "failed" status or a dead-letter list), are logged (A09), and someone is told.
- Long jobs save progress, so a restart doesn't start over or double-process.
- Scheduled tasks say how often they run, what happens if one run overlaps the next, and how to switch them off.
- The user sees the job's status ("sending…", "failed, retry?"), not silence.

## 6. Running costs

Every plan states the money it will cost to run, in the summary's **Cost**, even if the answer is "nothing new".
- List each paid service, its pricing model (per request, per GB, per seat, per token) and a rough monthly estimate at the user's expected usage, plus what happens at 10× that.
- Things that can surprise the user:
  - AI model calls (cost per token, and loops that call the model again and again);
  - email and SMS;
  - storage and bandwidth for uploads;
  - always-on servers or databases;
  - logs kept for a long time.
- Add limits that cap the damage: rate limits per user, maximum upload size, a maximum number of AI calls per request, and budget alerts where the provider supports them.
- Say what happens when a free tier runs out (does it stop, or start charging?).

## 7. Things that fail together

- Name the single points of failure (one database, one third-party API) and what the user experiences when each is down.
- Don't let a non-essential feature (analytics, recommendations) break an essential one (checkout, sign-in).

## 8. Tests to include

- Outside services mocked, including their slow, failing and "returns garbage" cases.
- A timeout test: the user gets a clear error and nothing is half-saved.
- Duplicate request and duplicate webhook tests.
- Job retry tests: it retries temporary failures, stops after the limit, and records the failure.
