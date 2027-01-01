# Key Files Reference

| Purpose | File |
|---------|------|
| The `Omega` class and its one instance | `src/omega/index.js` |
| `Context` (the `ctx` every handler receives) | `src/omega/context.js`, `src/omega/context/` |
| Request pipeline (the ordered steps) | `src/omega/pipeline.js` |
| `omega_api` dispatch (MCP, a company's route, framework route) | `src/omega/router.js` |
| The build of `dist/`, and the company's code in it | `src/cli/utils/stage-functions.js`, `src/cli/utils/company-code.js` |
| Event dispatcher (`omega.events.run()`) | `src/omega/events.js` |
| Cron runner | `src/omega/cron.js` |
| Custom-server mode | `src/omega/server.js` |
| Schema adapter (the one schema system) | `src/omega/helpers/schema.js` |
| Schema loading and validation into `ctx.data` | `src/omega/services/settings.js` |
| Counted-feature gate (`ctx.usage`) | `src/omega/services/usage.js` |
| What a caller's address is, and its network | `src/omega/helpers/address.js`, read by `src/omega/context/client-info.js` |
| `User` id generators | `src/omega/services/user.js` |
| Shared utilities (`omega.utilities`) | `src/omega/services/utilities.js` |
| Auth: before-create | `src/omega/events/auth/before-create.js` |
| Auth: before-signin | `src/omega/events/auth/before-signin.js` |
| Auth: on-create | `src/omega/events/auth/on-create.js` |
| Auth: on-delete | `src/omega/events/auth/on-delete.js` |
| Auth: shared utilities | `src/omega/events/auth/utils.js` |
| The account's base record (its one writer) | `src/omega/libraries/user-doc.js` |
| Making an account from code | `src/omega/libraries/create-account.js` |
| The browser's part of a sign-up | `src/omega/routes/user/activity/post.js` |
| The slow work of a sign-up, part by part | `src/omega/libraries/signup/`, run by `src/omega/events/firestore/users-signups/on-write.js` |
| Background jobs: their start (`ctx.jobs`), their run and their end | `src/omega/services/jobs.js`, `src/omega/libraries/background-job.js`, run by `src/omega/events/firestore/background-jobs/on-write.js` |
| The search for a person's documents | `src/omega/libraries/person/records.js` |
| Whether an account may end, the one list of checks | `src/omega/libraries/person/may-end.js` |
| A deletion that waits: asking, holding and keeping | `src/omega/libraries/person/deletion-request.js`, run each night by `src/omega/events/cron/daily/waiting-deletions.js`. Its mails: `deletion-mails.js` beside it |
| The end of an account: sessions, job, sign-in, mail | `src/omega/libraries/person/end-account.js` |
| How a plan stands at its payment service now | `src/omega/libraries/payment/live-subscription.js` |
| The deletion of what a gone account left | `src/omega/libraries/person/erase.js`, run by `src/omega/events/firestore/users-deletions/on-write.js`. Its job and the goodbye: `deletion-job.js` and `goodbye.js` beside it |
| The copy of a person's data | `src/omega/libraries/person/copy.js`, run by `src/omega/jobs/data-copy.js`. Its nightly start and its end: `src/omega/events/cron/daily/data-requests.js`. How an open request is cancelled: `src/omega/libraries/person/data-request.js` |
| How many days a request waits, and the walk over those whose days are over | `src/omega/events/cron/helpers/each-due.js` |
| A person's files, and the link to one | `src/omega/libraries/person/files.js` |
| The project's storage bucket | `src/omega/libraries/bucket.js` |
| A write that brings no deleted document back | `src/omega/libraries/existing-doc.js` |
| The start of a background job from a page | `src/omega/routes/background-jobs/post.js` |
| The claim on a job a trigger runs | `src/omega/libraries/take-job.js` |
| The sweep of failed and lost jobs | `src/omega/events/cron/helpers/job-sweep.js` |
| The starter config a backend used alone gets in its folder (examples to edit, read by nothing else) | `templates/config/omega.json5` |
| CLI entry | `src/cli/index.js` |
| CLI command table (dispatch order + generated help) | `src/cli/command-table.js` |
| Stripe webhook forwarding | `src/cli/commands/stripe.js` |
| Firebase init helper (CLI) | `src/cli/commands/firebase-init.js` |
| The Firebase project of a target | `src/cli/utils/project-id.js` |
| Firestore CLI commands | `src/cli/commands/firestore.js` |
| Auth CLI commands | `src/cli/commands/auth.js` |
| Logs CLI commands | `src/cli/commands/logs.js` |
| Intent creation | `src/omega/routes/payments/intent/post.js` |
| Webhook ingestion | `src/omega/routes/payments/webhook/post.js` |
| Webhook processing (on-write) | `src/omega/events/firestore/payments-webhooks/on-write.js` |
| The report of a payment for an account that is turned off | `src/omega/events/firestore/payments-webhooks/report-turned-off.js` |
| Payment analytics | `src/omega/events/firestore/payments-webhooks/analytics.js` |
| Transition detection | `src/omega/events/firestore/payments-webhooks/transitions/index.js` |
| Payment provider libraries | `src/omega/libraries/payment/providers/` |
| Stripe library | `src/omega/libraries/payment/providers/stripe.js` |
| PayPal library | `src/omega/libraries/payment/providers/paypal.js` |
| Order ID generator | `src/omega/libraries/payment/order-id.js` |
| The brand's currency, and a stored sum as a text or a decimal | `src/omega/libraries/payment/money.js` |
| Required Firestore indexes (SSOT) | `src/cli/commands/setup-tests/helpers/required-indexes.js` |
| Test accounts (the door) | `src/test/test-accounts.js` |
| Seed table (persona groups joined) | `src/test/account-table.js` |
| Pre-test wipe | `src/test/account-wipe.js` |
| Check of the documents after the last suite | `src/test/record-check.js` |
