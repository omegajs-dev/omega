# The migrations service: Firestore migrations

- The `migrations` service runs migrations against the brand's Firestore collections, only when `--migration` is set, so a normal manage walk never touches collection data.
- `--migration` (bare, or `=<name>`) runs the migrations service ALONE: no other service is walked and the preflight judges only this one ([#1233](https://github.com/omegajs-dev/omega/issues/1233)). A `--service=<another>` beside it is refused before anything runs.
- Even then a run is an AUDIT: it prints what every fix WOULD do and writes nothing until `--execute`, and `--execute` writes only what the chosen migration writes.

```
npx omega manage --migration                       # every migration, audit only
npx omega manage --migration=users                 # one migration, audit only
npx omega manage --migration=users --execute       # perform it
```

An unknown `--migration=<name>` lists the available ones and skips.

## The registered migrations

| Migration | What it converges |
|---|---|
| `notifications` | Push-subscription docs to the canonical shape: `uid` → `owner`, flattened `owner.uid`, legacy timestamps → `metadata.*`, `url` → `context.client.url`, the legacy `attribution.utm` blob folded into `first`/`last`, string trimming — then schema validation. |
| `users` | The canonical user schema, `@omega.js/account`'s, from which the backfill defaults, the validation shape, the nullable fields and the defaults a stored null resets to (number, boolean and timestamp fields, and the open maps `owns`, `connections` and `trackingConsent`) are all derived: orphan docs deleted, `plan` → `subscription`, flat `subscription.id` → `subscription.product`, `oauth2.<provider>` → `connections.<provider>` with a `type: 'oauth2'` stamp and the original deleted ([#788](https://github.com/omegajs-dev/omega/issues/788)), each moved record gaining the `identity.id` the connections route matches on: from Google's `sub` or Kick's `user_id`, as a string, the backfill itself deleting nothing ([#793](https://github.com/omegajs-dev/omega/issues/793)), each one-level `connections.<provider>` record moved under its identity id (`connections.<provider>.<identityId>`; only the old record's own fields move, so an account connected beside them before the migration ran stays a keyed sibling, and a provider already keyed is left alone. The move drops an old record in two cases, each with one log line naming the uid and the provider, "Would drop" on an audit and "Dropped" under `--execute`: the backfill could give it no `identity.id`, so no route could address it, or a record already sits under its id, the user's reconnect, which wins), deprecated fields removed, timestamps reconciled against Firebase Auth's canonical creation time, auth/consent/attribution backfills, dynamic values generated, sentinels (`''`, `127.0.0.1`, `ZZ`, `Unknown`) normalized to null, `usage.*.period` → `usage.*.monthly`. |
| `orders` | `payments-orders`: the legacy `attribution.utm` blob → first/last touches. |
| `payments-intents` | The same fold on `payments-intents`, the upstream copy of the same degradation. |
| `payment-provider` | The [#428](https://github.com/omegajs-dev/omega/issues/428) word rename's DATA half: the stored `processor` field → `provider`, across all five payment-touching collections (`users.subscription.payment.processor`, `payments-orders.processor`, `payments-intents.processor`, `payments-webhooks.processor`, `payments-disputes.alert.processor`). |

- **What `users` does with the terms**: it fills in an agreement only for an account whose record says nothing about them, one from before there was a consent record. It never writes over "not agreed" ([consent.md](../backend/consent.md#legacy-user-migration)).
  - It marks every account that agreed as finished, and leaves an account made in the last day alone.
  - Run it with the backend's deploy: until then an old account without the mark is taken for a new one at its next visit, and gets the welcome mails.

Register a new one by adding a handler in `src/services/migrations/ensure/` and an entry in
`operations.js`'s `OPERATIONS.migrations`.

## How a migration writes

- **Each page, at most 500 documents, is one change** ([the road every service takes](index.md#how-a-step-changes-an-outside-service)). An audit is its dry run.
- **A document is saved before it is written.** The file with it as it was and as it will be lands in `.omega/migrations/<collection>/<time>/<id>.json`, a folder named to the millisecond. Only then is its page written, and an audit saves the same files.
- **A document that changed since the migration read it is not written**, or a payment that landed in between would be undone.
- **A refused document fails the service and holds back no other**, on its page or after it. It counts as an error alone, never as valid or invalid.
  - Its id is on the `--ids` line the run ends on, and the next run does it.
- **A read that fails ends that migration and those after it**, and the page it was on is not written. That counts for another document a fix asks for too, such as the user who referred an account.
  - A sign-in service that does not answer for one person only warns, and that person's document stays.

## Config and credentials

- No config of its own. Every migration needs a `backend` target and the brand's own service account at `.omega/secrets/service-account.json` (Identity Toolkit + `FirestoreREST`, not `firebase-admin`); without either the service skips, naming what is missing.
- A brand's old folders and files (`apps/`, `.omega/state.json` sections, `.omega/deploys.json`) move by hand ([breaking-changes.md](../shared/breaking-changes.md#2026-12-17-omega-stops-converting-old-brand-folders-and-files-1383)).

## Gotchas

- **Migrations without schema validation are deliberate.** The payment collections' shapes are
  owned by the webhook pipeline, so `orders`, `payments-intents` and `payment-provider` touch
  their one field and declare nothing else.
- **`payment-provider` is idempotent by construction**: no legacy key is a strict no-op, both
  keys present keeps `provider` (written by current code, so newer) and drops the leftover, and
  a `null` value still moves — `null` is what the schema stores for an account that never paid.
- **The `users` connections move follows the same rule** ([#788](https://github.com/omegajs-dev/omega/issues/788)):
  no `oauth2` is a strict no-op, both keys present keeps `connections` and deletes only the
  leftover, and the original is deleted in the same write — the standing ruling on a migration
  that MOVES a field. It runs ahead of the defaults backfill, or the backfill would write an
  empty `connections` object the move then collides with.
- **Legacy one-offs stay in omega-manager.** Its other 25 registered migrations repair one
  company's historical data, not the schema.
