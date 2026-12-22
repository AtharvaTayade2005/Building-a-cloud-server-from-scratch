# Review 002 (summary)

Verdict: ITERATE. FIX-001 to FIX-015 confirmed fixed, with two follow-ups, both applied afterwards and covered by tests or docs:

- NEW-001 (major): a delete refused by a lock turned a `cleanup_failed`/`delete_failed` VM into a startable one. Fixed in `server/src/jobs/delete.ts`; tests in `power-delete.test.ts` failed before the fix and pass after it.
- DOC-001 (minor): `install.md` still said "restart" after changing `PUBLIC_URL`. Fixed.

The reviewer said only these two changes needed checking, not another full review. No reviewer has looked at them since; they were checked by the full test run.
