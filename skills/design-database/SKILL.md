---
name: design-database
description: Use when a plan adds or changes stored data — new tables, collections or fields, relations, migrations, imports, deleting data, or anything with personal data. Covers constraints, ownership columns, indexes, transactions, safe step-by-step migrations, rollback and privacy, explained so a non-programmer can follow the Data section of the plan.
---

# Designing data changes safely

Data mistakes are the hardest to undo. A bug in a screen can be fixed in minutes. A lost or leaked table can't be.
Work through every heading below and write the results into the plan's **Data** section. Explain each one in plain
English for the user, and put the technical detail underneath.

Start from what exists. Ask `repo-explorer` for:
- the current schema;
- the migration tool and how migrations are run;
- the naming conventions;
- how the app connects to the database.

Follow those conventions, and don't introduce a second migration tool.

## 1. Model the smallest thing that works

- Only store what the feature needs now. Every extra field is something to protect, migrate and delete later.
- Prefer adding a column or table to repurposing an existing one.
- Name things the way the app already does.

## 2. Constraints: let the database say no

Rules enforced only in code get broken by the next script, import or bug. Put them in the database too:
- `NOT NULL` for required fields, and sensible `DEFAULT`s.
- `UNIQUE` where duplicates would be a bug (emails, slugs, one membership per person per team, idempotency keys).
- Foreign keys between related records. Choose `ON DELETE` deliberately and write the choice in the plan:
  - `RESTRICT`: can't delete while things depend on it;
  - `CASCADE`: deleting removes the children too, which is dangerous and can't be undone;
  - `SET NULL`: keeps the children, unlinked.
- `CHECK` constraints for simple rules (amount ≥ 0, a status from a fixed list).
- Store money as whole cents (integers) or a decimal type, never as floating point.
- Store time in UTC with a time zone.

## 3. Ownership columns: every row has an owner

Access control needs to know whose data a row is.
- Every user-owned row gets an owner (`user_id`, `team_id` / `org_id`, or both), set by the server from the signed-in user, never from the request.
- Every query that reads or changes user data filters by owner. A test proves another user gets "not found" (A01).
- Consider `created_by`, `created_at` and `updated_at` for an audit trail.
- If the database supports row-level security (for example Postgres RLS or Supabase policies), describe the policies in the plan, and test them for both the owner and a stranger.

## 4. Indexes: fast for real use, not for everything

- Index the columns used to look things up, filter, join or sort in the feature's real queries. That usually means owner columns, foreign keys, and unique business keys.
- Don't add indexes "just in case": each one slows writes and uses space.
- On big tables, use the database's non-blocking index creation (for example `CREATE INDEX CONCURRENTLY` in Postgres). Say in the plan if a step could lock a table while people are using the app.

## 5. Transactions: all or nothing

- Group writes that must succeed together (create an order **and** its lines, move money from A **and** to B) in one transaction, so a failure halfway leaves nothing half-done.
- Keep transactions short. Never wait on outside services (payments, email, HTTP calls) inside one.
- For "check then write" logic (stock, seat limits, balances), use a unique constraint, a conditional update (`UPDATE ... WHERE stock > 0`) or row locking, so two requests at once can't both win.
- Repeated requests should not create duplicates. See `design-system` (idempotency).

## 6. Migrations: safe, small steps

Every structural change is a migration file, committed with the code, run by the project's tool. Never hand-edit a live database.

For changes to tables that already have data, use **expand, then contract**:
1. **Expand.** Add the new column or table as optional, without removing anything. Old code still works.
2. **Backfill.** Copy or convert existing data, in batches if the table is large. The script must be safe to re-run.
3. **Switch.** Deploy code that reads and writes the new shape.
4. **Tighten.** Add `NOT NULL` or constraints once the data is clean.
5. **Contract.** Remove the old column only in a later, separate change, after checking nothing uses it.

Further rules:
- Renames are add new → copy → switch → remove old, never a direct rename on a live table.
- Each migration does one thing, and is tested on a copy of realistic data before it touches real data.
- Anything that deletes or rewrites data (`DROP`, `TRUNCATE`, deleting columns, `DELETE` without `WHERE`, database resets) is destructive. plan-first blocks it until the user types `allow risky step`. The plan must name it under **How to undo it** as "can't be undone without a backup".
- Before any destructive step on real data, the plan says how a backup is taken and how to restore it.

## 7. Rollback

For every migration, write how to undo it:
- the down migration;
- whether data written since would be lost;
- how long a restore would take.

If a step can't be reversed, say so in plain words under **How to undo it** and **Can't be undone** in the summary.

## 8. Privacy

- List every piece of personal data: names, emails, addresses, IPs, location, messages, photos, anything about health, money or children.
- For each: why it's needed, who can see it, how long it's kept, and how it's deleted when a person leaves.
- Don't store what you don't need. Don't copy personal data into logs, analytics, error reports or AI prompts.
- Passwords are never stored, only a slow salted hash from a proven library (A04, A07). Secrets and tokens are encrypted or stored only as a hash.
- Use seed data and test data that are fake, never copies of real users.
- **Health data, payment card data and children's data** come with legal duties (for example HIPAA, PCI DSS, COPPA or GDPR). Say plainly in the plan that a professional review is needed before real data goes in.

## 9. Tests to include

- Constraint tests: duplicate, missing and out-of-range values are rejected by the database.
- Ownership tests: user B can't read, change or delete user A's rows.
- Transaction tests: a failure halfway leaves no partial data.
- Concurrency tests where it matters: two requests at once don't both succeed.
- Migration tests: up, then down, then up again works on a copy with realistic data.
