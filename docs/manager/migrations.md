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
| `users` | The canonical user schema, `@omega.js/account`'s, from which the backfill defaults, the validation shape, the nullable fields and the defaults a stored null resets to (number, boolean and timestamp fields, and the open maps `owns`, `connections` and `trackingConsent`) are all derived: orphan docs deleted, the [subscription whole](#what-users-makes-of-an-old-subscription), `oauth2.<provider>` → `connections.<provider>` with a `type: 'oauth2'` stamp and the original deleted, its used sign-in code too ([#788](https://github.com/omegajs-dev/omega/issues/788); a disconnected service, with no token and no identity, is not carried over), each moved record gaining the `identity.id` the connections route matches on: from Google's `sub` or Kick's `user_id`, as a string, the backfill itself deleting nothing ([#793](https://github.com/omegajs-dev/omega/issues/793)), each one-level `connections.<provider>` record moved under its identity id (`connections.<provider>.<identityId>`; only the old record's own fields move, so an account connected beside them before the migration ran stays a keyed sibling, and a provider already keyed is left alone. The move drops an old record in two cases, each with one log line naming the uid and the provider, "Would drop" on an audit and "Dropped" under `--execute`: the backfill could give it no `identity.id`, so no route could address it and the person has to connect again ([`Settle by hand`](#what-a-run-cannot-settle)), or a record already sits under its id, the user's reconnect, which wins), deprecated fields removed, timestamps reconciled against Firebase Auth's canonical creation time, auth/consent/attribution backfills, dynamic values generated, sentinels (`''`, `127.0.0.1`, `ZZ`, `Unknown`) normalized to null, `usage.*.period` → `usage.*.monthly`. |
| `orders` | `payments-orders`: the legacy `attribution.utm` blob → first/last touches. |
| `payments-intents` | The same fold on `payments-intents`, the upstream copy of the same degradation. |
| `payment-provider` | The [#428](https://github.com/omegajs-dev/omega/issues/428) word rename's DATA half: the stored `processor` → `provider` in the four payment collections: `payments-orders` (`processor` and `unified.payment.processor`), `payments-intents`, `payments-webhooks` and `payments-disputes` (`alert.processor`). An account's own is converted by `users`. |
| `feedback` | A person's answers: `owner: { uid }` → the id itself, `null` for nobody's. |
| `payments-disputes` | `match.uid` → `owner`, `null` for a dispute that matched nobody. |
| `payment-amounts` | The decimal amounts of `payments-orders`, `payments-intents` and `payments-disputes` → [`unitAmount`](#an-amount-of-money), with its `currency` beside it. An account's own are converted by `users`. |
| `emails` | `emails` and `emails-queue`, the sent mails and the waiting ones: `owner`, the account the mail's one reader has, `null` for several readers or an address no account has. In a sent one `created` → `metadata.created`, and its `request.bcc` goes ([why](../backend/email-system.md#transactional-pipeline-transactionalindexjs)). |

- **`users` puts two more fields right in every record**, a wrong value as well as a missing one:
  - `owner` is the id the record stands under ([why](../backend/firestore.md#the-fields-every-document-shares));
  - `auth.disabled` is what Firebase Auth says of the account ([what it does](../backend/common-operations.md#an-account-that-is-turned-off)). So a run brings in line whoever was turned off in Google's own console.

- **What `users` does with the terms**: it fills in an agreement only for an account whose record says nothing about them, one from before there was a consent record. It never writes over "not agreed" ([consent.md](../backend/consent.md#legacy-user-migration)).
  - It marks every account that agreed as finished, and leaves an account made in the last day alone.
  - Run it with the backend's deploy: until then an old account without the mark is taken for a new one at its next visit, and gets the welcome mails.

- **No two migrations write the same field of a record**, and an account is converted whole by `users`. So they run in any order and any number of times, one alone too.
- A run without `--execute` names the same fields of the same records as the run with it.

### An amount of money

- **`users` and `payment-amounts` turn each stored decimal into [a whole number](../shared/config.md#amounts-of-money)**: `payment.price: 9.99` becomes `payment.unitAmount: 999`.

| Record | Before | After |
|---|---|---|
| `users/{uid}.subscription` | `payment.price`, `discount.amount` | `payment.unitAmount`, `discount.unitAmount` |
| `payments-orders/{id}` | `unified.payment.price`, `unified.payment.refund.amount`, `requests.refund.amount`, `discount.amount`, `requests.winback.discount.amount` | the same paths, each ending in `unitAmount` |
| `payments-intents/{id}` | `discount.amount` | `discount.unitAmount` |
| `payments-disputes/{id}` | `alert.amount` | `alert.unitAmount`. `match.amountRefunded` was a whole number already, and stays |

- An amount above 0 with no currency beside it gets `USD`, what every price was charged in until then. An account that never paid keeps `null`.
- **The name says what is done.** A record with an old name is not converted, so a second run writes nothing, and a run that broke off goes on where it stopped.
- Of an old and a new name side by side the new one wins, unless it is empty and the old one is worth something: a payment event wrote it later.
- **Only the amount of a dispute's alert is rounded to the digits of its currency**, since it stands as Chargeblast sent it, `128.44000001` say.
- **Any other value that is no amount, or has too many digits, is named under its record**, and the amounts of that record stay as they are. The run ends as warned, with `Retry failed: --ids=<ids>`: correct the value by hand and run it again.
- The counts of `payment-amounts` are kept as `payment-amounts:<collection>`, beside those of the other migrations of a collection.

### What `users` makes of an old subscription

- **Where an old and a new name stand side by side the newer one wins, unless it is empty.** Nothing that is worth something goes without a line that names the person.

| The old record | What it becomes |
|---|---|
| a paid `plan`, and a `subscription` that shows no payment | the plan with its payment, its trial and its limits |
| a `plan` beside a `subscription` with a payment | `subscription` stays. Of `plan` only a used trial and its extra limits come along |
| an active `plan` that ended more than a day ago, or names no end | `cancelled`, as the old backend counted it |
| a cancelled `plan` with days left | `cancelled` at once, and one line names the person and the date |
| `subscription.id` and `.name` | `subscription.product`, unless a paid product is there. Another paid plan in `id` then goes, and one line names it |
| `trial.activated` | `trial.claimed`, true when either was |
| `payment.processor` | `payment.provider`. Where neither holds a name, a payment service that stands in `payment.method` |
| a free account that never paid, stored as cancelled with a start of payment | active, with no start of payment |
| `subscription.limits` and a `plan`'s | `usage.overrides`, only what is higher than the plan gives |

- "Shows no payment" and "never paid" are one test: the free plan, with no payment service, no order and no id at a service.
- A count in `usage` goes only when its day, its month and its total are all 0.

### What a run cannot settle

- **It names each account omega would refuse or serve wrong**, under the person's id, and ends as warned with `Review invalid: --ids=<ids>`:
  - a field of the brand's own that is called like a property of `User`, such as `profile`, `email` or `active`: omega refuses the whole account. Rename the field, in the code and in the records;
  - a paid plan the config does not sell: the person has the limits of `basic`;
  - a paid plan with an order and no payment service: nobody can cancel, change or refund it.
- **What it decided and a person may want otherwise it says once**, in the run that converts the record: `Settle by hand: --ids=<ids>`. A plan cut short, a limit no feature counts and a service to connect again are such lines. So is an older paid plan id that lost to a newer one. They stay in that run's `_summary.json`, under `noticeDocIds`.

Register a new one by adding a handler in `src/services/migrations/ensure/` and an entry in
`operations.js`'s `OPERATIONS.migrations`.

## How a migration writes

- **Each page, at most 500 documents, is one change** ([the road every service takes](index.md#how-a-step-changes-an-outside-service)). An audit is its dry run.
- **A document is saved before it is written.** The file with it as it was and as it will be lands in `.omega/migrations/<collection>/<time>/<id>.json`, a folder named to the millisecond. Only then is its page written, and an audit saves the same files.
  - Every document a run looks at is saved, so `emails` puts each stored mail on this computer once a run. A brand with very many mails needs the disk space. The files hold people's own words: delete them once the run is checked.
- **A document that changed since the migration read it is not written**, or a payment that landed in between would be undone.
- **A refused document fails the service and holds back no other**, on its page or after it. It counts as an error alone, never as valid or invalid.
  - Its id is on the `--ids` line the run ends on, and the next run does it.
- **A read that fails ends that migration and those after it**, and the page it was on is not written. That counts for another document a fix asks for too, such as the user who referred an account.
  - A sign-in service that does not answer for one person only warns, and that person's document stays.

## Config and credentials

- No config of its own. Every migration needs a `backend` target and the brand's own service account at `.omega/secrets/service-account.json` (Identity Toolkit + `FirestoreREST`, not `firebase-admin`); without either the service skips, naming what is missing.
- A brand's old folders and files (`apps/`, `.omega/state.json` sections, `.omega/deploys.json`) move by hand ([breaking-changes.md](../shared/breaking-changes.md#2026-12-17-omega-stops-converting-old-brand-folders-and-files-1383)).

## Gotchas

- **Every migration but `notifications` and `users` runs without schema validation, on purpose.** The code that writes a record owns its shape: the payment pipelines, the mailer, the feedback route. So these migrations touch the fields named above and declare nothing else.
- **A payment service moves by one rule, in `users` and `payment-provider` alike**: no old name
  is a strict no-op, a name beats a `null`, since `null` is what the defaults write and never an
  answer, and with a name in both `provider` stays. The old name goes in the same write.
- **The `users` connections move follows the same rule** ([#788](https://github.com/omegajs-dev/omega/issues/788)):
  no `oauth2` is a strict no-op, both keys present keeps `connections` and deletes only the
  leftover, and the original is deleted in the same write — the standing ruling on a migration
  that MOVES a field. It runs ahead of the defaults backfill, or the backfill would write an
  empty `connections` object the move then collides with.
- **Legacy one-offs stay in omega-manager.** Its other 25 registered migrations repair one
  company's historical data, not the schema.
