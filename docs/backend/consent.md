# Marketing Consent System

Captures, stores, and synchronizes user consent for legal terms (ToS + Privacy) and marketing communications across SendGrid + Beehiiv. Designed for GDPR / CASL / CAN-SPAM compliance with full audit metadata.

This doc covers the **server-side** (@omega.js/backend) part of the system. The pages are in [web/libs.md](../web/libs.md) (the boxes, the terms page) and the sender in [client/modules.md](../client/modules.md).

## Why this exists

1. **Capture explicit, affirmative consent** at signup with separate checkboxes for legal terms (required) and marketing communications (optional). Store the exact label text the user agreed to.
2. **Let users withdraw consent at any time** via the account-page toggle or the email-footer unsubscribe link.
3. **Stay in sync with provider-side actions** — when a user clicks unsubscribe in a SendGrid or Beehiiv email, the user doc updates AND the OTHER provider is also notified.
4. **Never re-add an unsubscribed user** — `email.add()` and `email.sync()` short-circuit in the library itself when `consent.marketing.status === 'revoked'`, so every call site (payment-event syncs, admin re-syncs, public newsletter form, legacy API commands) is covered. See "Email library consent gate" below.

## Canonical user-doc shape

Every user doc has a `consent` object with two sub-trees:

```js
consent: {
  legal: {
    status: 'granted' | 'revoked',
    grantedAt: { timestamp, timestampUNIX, source, ip, text },
  },
  marketing: {
    status: 'granted' | 'revoked',
    grantedAt: { timestamp, timestampUNIX, source, ip, text },
    revokedAt: { timestamp, timestampUNIX, source, ip, text },
  },
}
```

**Field semantics:**

- `status` — single-source-of-truth boolean state, expressed as a string enum so future states (`'pending'`, `'expired'`) don't break the schema.
- `grantedAt` / `revokedAt` — full audit metadata for the **most recent** transition of each kind. Both ALWAYS present on the doc; nulls live at the leaves (e.g. `grantedAt: { timestamp: null, ... }`), never at the object boundary. Matches @omega.js/backend's `subscription.expires` / `payment.startDate` conventions.
- `legal` only has `grantedAt` (no `revokedAt`) because revoking legal consent = deleting the account.
- `text` records the **exact wording** the user agreed to. Critical for audit defense if a marketing label is challenged later.

**Object always present, nulls at leaves.** No special-casing required when reading — `account.consent.marketing.grantedAt.timestamp` is either an ISO string or `null`, never `undefined`.

### Source enum

| Source | Where it fires | Side |
|---|---|---|
| `'signup'` | The boxes of the sign-up page, and [the users migration](#legacy-user-migration) | both |
| `'agree'` | The boxes of the terms page, `/agree` | both |
| `'service'` | An account code makes for a program ([common-operations.md](common-operations.md#make-an-account-from-code)). Legal alone | grant only |
| `'account'` | `/account` notifications page toggle | both |
| `'admin'` | [An admin removes the contact](#5-admin-contact-removal) | revoke only |
| `'sendgrid'` | SendGrid webhook event (`group_unsubscribe`, etc.), which only revokes, and the link in an email's footer | both |
| `'beehiiv'` | Beehiiv webhook event (`subscription.unsubscribed`, etc.) | revoke only |

## Capture points

- Each place below records or updates consent, and all of them write the one canonical shape.
- `POST /omega/admin/users/sync` never fills in an answer about the terms: a record that says nothing keeps saying nothing.

### 1. The sign-up page and the terms page

- Both have the same two boxes: the terms (required) and the marketing mails (optional). The browser sends them with [`POST /omega/user/activity`](../../packages/backend/src/omega/routes/user/activity/post.js):

```js
{
  consent: {
    source: 'signup', // or 'agree', from the terms page
    legal: { granted: true, text: 'I agree to ...' },
    marketing: { granted: false, text: 'I agree to receive ...' },
  },
}
```

- `agreedConsent()` in `record-fields.js` beside the route turns them into the shape above:
  - the terms ticked: `legal.status: 'granted'`, with the source, the time, the IP the server saw and the exact words of the box;
  - the marketing box ticked: `marketing.status: 'granted'`, the same way;
  - the marketing box not ticked: `marketing.status: 'revoked'` with its `revokedAt`, unless the record holds a marketing grant already. That one stays.
- **The time is the server's, never the browser's.** An agreement at sign-up carries the time the account was made, `metadata.created`, which the users migration holds it to. One on the terms page carries the present.
- **Only `granted: true` counts.** No boxes, or another word, is no agreement.
- **An agreement on the record is never written over.**
- **An account is finished only once its person has agreed** (`flags.signupProcessed`). Until then it gets no welcome mail, counts for no referral and joins no list, and no mail goes out when it is deleted.
- **The marketing lists**: the sign-up's job adds the person only when `consent.marketing.status` is `granted`. A finished account that says yes to the mails on `/agree` gets a job for the lists alone.

#### Who is sent to the terms page

- One rule, on the website alone: a signed-in person who has not agreed is sent to `/agree`, whatever page they are on, and comes back to it after. The desktop app, the extension and an MCP program sign in through a page of the website, so they meet it there.
- The answer `{ agreed }` of `POST /omega/user/activity` decides, never a missing record or a failed read.
- A website of a brand with no backend sends no such request, so it leads nobody there. The ticks of a sign-up wait in the browser until the brand has a backend ([client/modules.md](../client/modules.md#the-activity-request-activityjs)).
- `user.agreed` on the backend is the same question (`consent.legal.status === 'granted'`). No route and no database rule of omega's refuses for it.
- `/agree`, `/terms`, `/privacy`, `/cookies`, `/contact` and `/portal/email-preferences` stay open to a person who has not agreed.
- An account whose record was lost and made again is asked again: whether its person agreed went with the record.

### 2. Account-page toggle (Phase D)

[src/omega/routes/marketing/email-preferences/post.js](../../packages/backend/src/omega/routes/marketing/email-preferences/post.js): authenticated mode.

```
POST /omega/marketing/email-preferences
Body: { action: 'subscribe' | 'unsubscribe' }
```

- Requires authentication (uses the calling user's auth UID and email).
- Rate-limited per-user via `ctx.usage.consume('email-preferences', 1, { limit: RATE_LIMIT })` (5 per counting period) — an anti-abuse gate with an explicit limit, not a plan feature ([usage-rate-limiting.md](usage-rate-limiting.md)).
- Writes `consent.marketing.{status, grantedAt|revokedAt}` to the user doc with `source: 'account'` + server time + server IP.
- Calls `mailer.sync(uid)` on subscribe, `mailer.remove(email, { uid })` on unsubscribe (`uid`: the account its log lines name). Both reach SendGrid + Beehiiv via the email library.

Note: `grantedAt.text` is `null` for account-page subscribes because the marketing label text is not currently passed from the frontend toggle (TODO if needed).

### 3. HMAC unsubscribe link (legacy, Phase D)

Same route, anonymous mode. The existing email-footer unsubscribe link flow:

```
POST /omega/marketing/email-preferences
Body: { email, asmId, sig, action: 'subscribe' | 'unsubscribe' }
```

- `sig = HMAC-SHA256(email, UNSUBSCRIBE_HMAC_KEY)` — proves we generated the link.
- Limited to 5 a day for each network ([how an address is counted](usage-rate-limiting.md#anonymous-counting-is-explicit)).
- **Also writes the user doc** if the email maps to a user — `consent.marketing.{status, revokedAt}` with `source: 'sendgrid'` (since HMAC links only appear in SendGrid email footers).
- **Unsubscribe is cross-provider**: besides the SendGrid ASM suppression, the route calls `mailer.remove(email, { uid })` (best-effort) so the contact is removed from Beehiiv too. ASM suppression alone only stops SendGrid sends.
- **Subscribe actually re-adds the contact** — the user-doc mirror writes `granted` BEFORE the provider calls, then the route calls `mailer.sync(uid)` when the email maps to a user (the fresh grant passes the library consent gate — no bypass flags) or `mailer.add({ email, source: 'resubscribe' })` when it doesn't. Best-effort, same testing guard as the ASM call.
- Backward-compatible — old in-flight email links continue to work.

### 4. Provider webhooks (Phase E)

[src/omega/routes/marketing/webhook/post.js](../../packages/backend/src/omega/routes/marketing/webhook/post.js): receives unsub / spam / bounce events from SendGrid and Beehiiv.

```
POST /omega/marketing/webhook?provider=sendgrid&key=<OMEGA_WEBHOOK_KEY>
POST /omega/marketing/webhook?provider=beehiiv&key=<OMEGA_WEBHOOK_KEY>
```

The dispatcher loads `providers/{provider}.js`, parses the event(s), and for each event:

1. Checks `isSupported(eventType)` — filters out non-revoke events like `delivered` / `open`.
2. Calls `handleEvent({ omega, ctx, parsed })` on the provider.

There is **no idempotency ledger**. Both handler side effects — writing `consent.marketing.status = 'revoked'` and calling `mailer.remove()` — are idempotent, so a provider retry (or a duplicate fan-out from the parent) re-runs to the same end state with no extra side effects. This is the key difference from `payments-webhooks`, where dedup is load-bearing because payment side effects are not idempotent.

Each provider's `handleEvent` does the same shape of work:

1. Look up the user by `auth.email` in THIS brand's Firestore. Silent skip if not found (the email may belong to a sibling brand — see "Parent forwarder" below).
2. Write `consent.marketing.status = 'revoked'` with the appropriate `source` ('sendgrid' or 'beehiiv'), preserving `grantedAt` as informational audit history.
3. Call `mailer.remove(email, { uid })` to sync the unsubscribe to the OTHER provider (best-effort, idempotent on 404).

**Supported event types:**

| Provider | Event types treated as revoke |
|---|---|
| SendGrid | `unsubscribe`, `group_unsubscribe`, `spamreport`, `bounce`\*, `dropped`\* |
| Beehiiv | `subscription.unsubscribed`, `subscription.deleted`, `subscription.paused` |

\* `bounce` and `dropped` only revoke consent when `bounce_classification` is `'Invalid Address'` (hard bounce). Technical bounces (DMARC, TLS, DNS, reputation) are sender-side issues: the recipient's email is still valid, so consent is preserved.

**Beehiiv publication filter.** Each Beehiiv event includes a `publication_id`. The provider compares this against `beehiivProvider.getPublicationId()`, which reads `omega.config.marketing.newsletter.providers.beehiiv.publicationId` (populated at brand-onboarding time by OMEGA's `newsletter/ensure/publication.js`). Mismatch → silent skip. This is how shared-publication events (e.g. devbeans shared by 6 brands) get routed correctly: each brand processes only events matching its own publication. Brands without `publicationId` in config silently skip all Beehiiv webhook events. The same convention applies to SendGrid: `marketing.campaigns.providers.sendgrid.listId` is populated by OMEGA's `campaigns/ensure/list.js`.

### 5. Admin contact removal

[src/omega/routes/marketing/contacts/delete.js](../../packages/backend/src/omega/routes/marketing/contacts/delete.js): admin-only endpoint.

```
DELETE /omega/marketing/contacts
Body: { email }
```

After removing the contact from all providers, the route mirrors `consent.marketing.status = 'revoked'` to the user doc when the email maps to a user — `revokedAt` from server time with `source: 'admin'`, same write shape as the webhook providers (`grantedAt` preserved as audit history). Without this mirror, the next `sync()` (payment event, admin re-sync) would re-add the contact the admin just removed. Best-effort and silent when no user matches.

## Parent forwarder (Phase E)

[src/omega/routes/marketing/webhook/forward/post.js](../../packages/backend/src/omega/routes/marketing/webhook/forward/post.js)

SendGrid and Beehiiv only let you configure a small number of webhook URLs (often one per account). With many brands sharing the same SendGrid account, we can't point the webhook at every brand's @omega.js/backend directly. Instead:

```
SendGrid → POST https://api.itwcreativeworks.com/omega/marketing/webhook/forward?provider=sendgrid&key=X
Beehiiv  → POST https://api.itwcreativeworks.com/omega/marketing/webhook/forward?provider=beehiiv&key=X
```

The **parent @omega.js/backend** (the one whose config names no company, or `company: { id: 'self' }`) exposes the forwarder route. Every other @omega.js/backend has the route but it returns 404 (gated on `omega.isParent()`).

The parent forwarder:

1. Validates `?provider=X&key=Y` (same `OMEGA_WEBHOOK_KEY` env var — shared across all brands).
2. Reads the `brands` collection from the parent's own Firestore.
3. For each brand: derives the child API URL as the `apiAddress` of the brand's URL (`https://somiibo.com` → `https://api.somiibo.com/omega/marketing/webhook?provider=X&key=Y`). A child on a default Pages host has no address there (a registry doc carries no project id), so it counts as a failed forward.
4. POSTs the raw provider body to every child in parallel via `Promise.allSettled`.
5. Returns 200 even if some children fail — idempotent child handlers make provider retries (and re-fans) safe.

### Why fan-out instead of central processing

Each brand has its own Firebase project, so its `users` collection is separate. The parent can't write to a child's Firestore. By having each child process the event against its own users, we get:

- **Correct per-brand updates** — only brands where the user actually has an account update their user docs.
- **Failure isolation** — one child being down doesn't block updates on the others.
- **Idempotent handlers** — re-processing the same event (provider retry or re-fan) produces the same end state, so no dedup ledger is needed.
- **No new schema** — no need for the parent to maintain a brand → publication map; each child filters on its own.

### Why self IS in the fan-out

The parent @omega.js/backend has its own brand (e.g. `itw-creative-works`) with its own users. By fanning out via HTTP to itself like any other child, the parent's brand processes its users the same way as siblings — no special-case inline path.

### Shared-publication scenario (Beehiiv devbeans)

1. User on shared "devbeans" publication clicks unsubscribe.
2. Beehiiv posts event with `publication_id: pub_69c961a7...` to parent's `/marketing/webhook/forward`.
3. Parent fans out the raw event to all N brands.
4. The 6 brands sharing the devbeans publication: `getPublicationId()` matches, they each look up the user, only the brand(s) with the user write the doc and call `mailer.remove`.
5. The brands with dedicated publications: `getPublicationId()` mismatch, silent skip.

## Email library consent gate

[src/omega/libraries/email/marketing/index.js](../../packages/backend/src/omega/libraries/email/marketing/index.js)

`email.add()` and `email.sync()` check the user's `consent.marketing.status` IN THE LIBRARY, before validation and provider calls. Because the gate lives in the library rather than at call sites, every caller is covered: the sign-up's job, the email-preferences toggle, payment-event syncs ([events/firestore/payments-webhooks/on-write.js](../../packages/backend/src/omega/events/firestore/payments-webhooks/on-write.js)), the admin PUT re-sync (`routes/marketing/contacts/put.js`), the public newsletter form (`routes/marketing/contacts/post.js`).

**Semantics:**

- **Revoked-only skip.** ONLY the literal string `'revoked'` blocks. Missing consent, `null`, or any other value proceeds — legacy users have no `consent` field and must keep syncing.
- **`sync()`** — after the user doc is resolved (whether passed as a doc or fetched by uid), a revoked doc logs a warn and returns `{ blocked: 'consent', email }` (mirrors the `{ blocked: 'validation', ... }` shape) BEFORE validation and provider calls.
- **`add()`** — looks up the user doc by email first (same `auth.email` equality query the webhook providers use). Doc found + revoked → `{ blocked: 'consent', email }`. No doc found → proceed (pure newsletter contact). Lookup failure → proceed (fail open, logged) — a rare duplicate add is recoverable; silently dropping contacts is not.
- **`remove()` is never gated** — removal is always safe.

- The sign-up's `marketing` part ([libraries/signup/marketing.js](../../packages/backend/src/omega/libraries/signup/marketing.js)) asks for `granted` itself, ahead of the paid NeverBounce or ZeroBounce mailbox check, so a person who declined never triggers one. The library gate is the safety net for everyone else.

The gate is tested in [test/email/marketing/consent-gate.test.js](../../packages/backend/test/email/marketing/consent-gate.test.js) over user docs on the emulator, with no provider reached. Run it with `npm test -- test/email/marketing/consent-gate.test.js` in `packages/backend`.

## Configuration

### Env vars (per brand)

```bash
# All brands
OMEGA_WEBHOOK_KEY="<shared-across-all-brands>"

# Minted by the manager (brand-generated — nothing to paste)
UNSUBSCRIBE_HMAC_KEY="<32 random bytes, hex>"

# Existing (unchanged)
SENDGRID_API_KEY="<account-wide>"
```

The webhook key is shared because it has to be the same value the parent forwards to each child. Rotate by updating every brand's env in lockstep.

`UNSUBSCRIBE_HMAC_KEY` has no dashboard behind it: `omega manage` mints it into the brand `.env` when the cascade serves none, and each verb composes it into the backend's staged `dist/.env` as it starts ([#569](https://github.com/omegajs-dev/omega/issues/569)). A brand's backend **refuses to boot without it, in every environment** ([#581](https://github.com/omegajs-dev/omega/issues/581) — the boot guard validates every required key of the env schema at once and names them all) — signing an email with nothing, and only finding out at a real customer's first receipt, is the failure that bought this guard. There is ONE reader of the key, `libraries/env.js`, on both the signing and the verifying side.

### Provider dashboard setup

**SendGrid Event Webhook** (Settings → Mail Settings → Event Webhook):
```
URL: https://api.itwcreativeworks.com/omega/marketing/webhook/forward?provider=sendgrid&key=<OMEGA_WEBHOOK_KEY>
Events: Group Unsubscribe, Unsubscribe, Spam Report, Bounce, Dropped
```

**Beehiiv Webhooks** (per-publication setup):
- Dedicated publications: point at the single brand's parent URL.
- Shared "devbeans" publication: point at the parent URL — fan-out handles the routing.

```
URL: https://api.itwcreativeworks.com/omega/marketing/webhook/forward?provider=beehiiv&key=<OMEGA_WEBHOOK_KEY>
Events: subscription.unsubscribed, subscription.deleted, subscription.paused
```

### Parent vs child config

Parent's `config/omega.json5` (top level):
```js
{
  company: { id: 'self' },
  brand: { id: 'itw-creative-works', url: 'https://itwcreativeworks.com', ... },
  ...
}
```

Every other brand:
```js
{
  company: { id: 'itw-creative-works' },  // the parent's own brand.id
  brand: { id: 'somiibo', url: 'https://somiibo.com', ... },
  ...
}
```

- **Only the parent's `brand.id` is typed.** The loader fills in the parent's website URL as `company.url` ([company.md](../manager/company.md)), and `omega.getParentApiUrl()` derives the API address from it at call time.

**Three helpers** on the instance for working with this:

- `omega.getParentUrl()`: returns the parent's website URL, `config.company.url`, else this brand's own `config.brand.url`.
- `omega.getParentApiUrl()`: returns the parent's API URL, its `apiAddress`: `https://api.{host}` on an owned host, the parent project's `omega_api` functions url on a default Pages host, from the resolved `company.cloud.config.projectId` (the parent's own, read from its config by the loader; the brand's own when it IS its parent). A Pages-hosted parent whose config holds no project id answers `''`. **Always live**: it does NOT redirect to localhost in dev mode, because you can't run two Firebase emulators simultaneously. The parent's API is always the production URL regardless of which environment THIS brand is in.
- `omega.isParent()`: boolean, true when the config names no company or `company: { id: 'self' }`.

Only the @omega.js/backend where `omega.isParent()` returns true exposes `/marketing/webhook/forward`. Everywhere else, the route is invisible (404).

## Legacy user migration

- An account from before there was a consent record says nothing about the terms. Its sign-up was the agreement, and `npx omega manage --migration=users --execute` writes it down ([migrations.md](../manager/migrations.md)).
- It fills only a record with no `consent.legal.status`: `granted`, dated to the day the account was made, with the source `signup`. The marketing half is filled the same way where it says nothing either.
- **A status is an answer, and `revoked` is one too.** The migration never writes over it.
- It marks every account that agreed as finished (`flags.signupProcessed`), so nobody gets a welcome mail years late.
- It corrects the date of an agreement made at sign-up to `metadata.created`. One made on `/agree` or on the account page keeps its date.
- An account made in the last day is left alone: its sign-up may still be under way.

## Test coverage

**@omega.js/backend tests:**

- [test/user/model.test.js](../../packages/backend/test/user/model.test.js): the canonical schema, defaults, granted/revoked states, round-tripping
- [test/routes/user/activity/flow.test.js](../../packages/backend/test/routes/user/activity/flow.test.js): what an agreement leaves on the record (both boxes, the marketing box declined, no boxes, an agreement that is there already)
- [test/routes/user/activity/orders.test.js](../../packages/backend/test/routes/user/activity/orders.test.js): the same in every order the steps of a sign-up can come in
- [test/routes/marketing/email-preferences.test.js](../../packages/backend/test/routes/marketing/email-preferences.test.js): the email-preferences route (anonymous HMAC + authenticated)
- [test/routes/marketing/webhook.test.js](../../packages/backend/test/routes/marketing/webhook.test.js): the SendGrid and Beehiiv providers against the emulator
- [test/routes/marketing/webhook-forward.test.js](../../packages/backend/test/routes/marketing/webhook-forward.test.js): verifies the forwarder route returns 404 on non-parent backends
- [test/routes/marketing/webhook-forward-fan-out.test.js](../../packages/backend/test/routes/marketing/webhook-forward-fan-out.test.js): the forwarder called directly over `brands` docs on the emulator, with only `fetch` replaced (each child is another brand's live backend). Fan-out, URL derivation, failure isolation, self-inclusion, edge cases
- [test/email/marketing/consent-gate.test.js](../../packages/backend/test/email/marketing/consent-gate.test.js): the library consent gate over user docs on the emulator. Revoked-only skip semantics, `{ blocked: 'consent' }` from `sync()`/`add()`, the by-email lookup and its normalization, and fail-open on a lookup that throws, the one fault laid over it

Run with `npm test` in `packages/backend` (full suite) or `npm test -- test/routes/marketing/webhook.test.js` (just the webhook tests).

### Live-provider tests (extended mode only)

Most @omega.js/backend tests are self-contained against the local emulator. The marketing-consent system has one test that's an exception — [test/email/marketing/consent-lifecycle.test.js](../../packages/backend/test/email/marketing/consent-lifecycle.test.js) — which makes real API calls to SendGrid + Beehiiv to verify the full round-trip works end-to-end.

The validation pipeline (`src/omega/libraries/email/validation.js`) blocks all `_test.*` emails from reaching providers via the `/^_test\.(?!allow_)/` pattern in `blocked-local-patterns.js`. The two `_test.allow_*` sentinels (`_test.allow_consent-granted` and `_test.allow_consent-declined`) used by the lifecycle test bypass that gate intentionally, and the test cleans up after itself (phase-3 removes the granted contact via `omega.email.remove()`).

The "all cleanup runs at start, never at the end" rule documented in [docs/backend/test-framework.md](test-framework.md) applies to all test data, including third-party providers.

## Frontend pieces (cross-references)

- **The two boxes**: [frontend/auth/consent.html](../../packages/web/themes/base/_includes/frontend/auth/consent.html), one include for the sign-up page and `/agree`.
- **What the pages do with them**: [libs/auth/terms.js](../../packages/web/core/js/libs/auth/terms.js) reads the boxes, keeps a sign-up's answer until the backend has it, and lists the pages that stay open.
- **The page guard** that leads to `/agree`: [core/auth.js](../../packages/web/core/js/core/auth.js). The page itself: [pages/agree/index.js](../../packages/web/core/js/pages/agree/index.js).
- **The sender** of `POST /omega/user/activity`: [modules/activity.js](../../packages/client/src/modules/activity.js) in the client.
- **The account page's toggle**: `sections/notifications.js` under `packages/web/core/js/pages/dashboard/account/`.

## Future work

- **Country-aware default checkbox state**: pre-check both checkboxes in jurisdictions where it's legally permitted (e.g. US under CAN-SPAM). Out of scope for the initial rollout; the TODO comment is in the boxes' include.
- **Re-consent flow for material label changes** — if the marketing label text changes meaningfully, prompt existing users to re-consent (versioning via the stored `text` field).
- **Audit-log sub-collection** — currently only the most-recent transition is kept. If legal needs full history, add `users/{uid}/consent-history/{transition-id}`.
- **ECDSA / HMAC signature verification** on webhooks — SendGrid supports it, Beehiiv requires HMAC. Currently bearer-token only (`?key=`). Future hardening.
