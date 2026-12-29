# The analytics service — GA4 streams and the ad pixels

The `analytics` service reconciles the brand's analytics providers to `analytics: {}` in
`config/omega.json5`: one GA4 web data stream per enabled target, the GA property ↔ Firebase
project link, and the Meta and TikTok pixels. It runs after the cloud service (the Firebase
project must exist to link) and before search (which associates the GA property).

The cross-framework event contract — the catalog, the placement rule, consent gating — is
[analytics.md](../shared/analytics.md); this file is only what the manage walk provisions.

## What it reconciles

| Operation | What it does |
|---|---|
| `google-streams` | One GA4 web stream per enabled target, found BY URI (each target gets its own subdomain of the brand domain, virtual for app targets): created when missing, renamed on displayName drift, enhanced measurement diffed before patching, plus a clean Measurement Protocol secret per stream. |
| `google-firebase-link` | The GA property ↔ Firebase project link. A property holds at most one FirebaseLink and a project links to at most one property, so a project linked to the WRONG property is unlinked there and linked here — config is the source of truth. It also normalizes the stream Firebase auto-creates on linking ("Web App", often with no URI). |
| `meta-pixel` | The Meta Pixel exists on the ad account and a Conversions API token is in hand. |
| `tiktok-pixel` | The same shape for TikTok. |

## Config

- `analytics.enabled: false` (or `analytics: false`): skip.
- `analytics.providers.google.propertyId` / `.accountId` — the GA4 property. Missing, with
  credentials available, an interactive run offers the account + property selection/creation
  flow and lands both ids; without a propertyId the two google operations are filtered out.
  - A new property reports in `payment.currency`, unless `analytics.providers.google.currency` names another. A property that is there already keeps its own.
  - A picked account is saved only once its new property is made: when Google refuses that property, the next run asks for the account again.
- `targets.<name>.analytics.providers.google.id`, where each stream's measurement ID lands
  ([#417](https://github.com/omegajs-dev/omega/issues/417)): the per-surface override every
  framework reads through the merge chain, the same shape monitoring uses for DSNs.
- `analytics.providers.meta.{id,accountId}` and `analytics.providers.tiktok.{id,accountId}` —
  the pixel and the ad account / advertiser it lives on. Public ids, so they live in config
  beside the Google ones, never in `.env`. `analytics.providers.<provider>: false` disables
  that provider outright.
- **Where an answer is saved** ([company.md](company.md#where-an-answer-is-saved)): the Google Analytics account (`accountId`), the TikTok developer app (`appId`) and the Google app's two keys for every brand of the company.
  - The Meta and TikTok ad accounts and their two tokens stay in the brand: at the company they would make a pixel for each brand.

**Credentials**: `GOOGLE_CLIENT_ID` + `GOOGLE_CLIENT_SECRET` (the sign-in every Google service
shares, the brand's own file or its company's, [cloud.md § Config](cloud.md#config)), plus `META_ACCESS_TOKEN` and
`TIKTOK_ACCESS_TOKEN` — the names `@omega.js/backend` reads. Both pixel tokens are OPTIONAL
(`gates: false`): a pixel-only brand is never asked for a Google credential, and a Google-only
brand is never gated on a pixel token. Each stream's Measurement Protocol secret goes to the
brand `.env` as `GOOGLE_ANALYTICS_SECRET_{TARGET}`
([#434](https://github.com/omegajs-dev/omega/issues/434)). The delivery step composes it into the
runtime env of the backend, the desktop app and the extension as `GOOGLE_ANALYTICS_SECRET`.

- On GitHub each keeps its long name, in the repo's secrets and in the run: `GOOGLE_ANALYTICS_SECRET_BACKEND`, `_DESKTOP` and `_EXTENSION`. So no target takes another's.
- The website's secret stays in the brand's `.env`: a web page reports through its own Google tag, so no deploy sends it or asks for it.

## Near-zero input

A missing pixel reconciles in ONE interactive pass (Ian 2026-08-21, the GA4 standard): acquire
the access token (an Enter-gated open of the mint page, then a paste-in), discover the ad
account the token can see — auto-selected when there is exactly one, landed in config —
create the pixel by name, land its id in omega.json5 and in the in-memory config, so the token
check in the same pass reports the pixel it just made. No token means no provisioning this
pass: warned with where-to-get guidance, never a failure.

## TikTok: the one credential OMEGA MINTS rather than asks for

TikTok is the instance where the credential is MINTED rather than pasted ([#448](https://github.com/omegajs-dev/omega/issues/448)): the setup asks for the developer app's secret ONCE (masked, never persisted anywhere), opens the app's page in the developer portal (`analytics.providers.tiktok.appId`), takes the app's own "Advertiser authorization URL" pasted from there (never built, never stored: the redirect URI is the app's setting), opens it, takes the pasted redirect URL and reads its `auth_code`, exchanges it inline, and saves ONLY the long-lived `TIKTOK_ACCESS_TOKEN` — the name `@omega.js/backend` reads. A re-authorization asks for the secret again; a company-level home for it is [#446](https://github.com/omegajs-dev/omega/issues/446). Nothing here can fail a walk: a headless run, a declined gate, an empty paste, or a rejected exchange all keep the warned where-to-get guidance.

## Gotchas

- **GA's "User Data Collection Acknowledgement" gates secret creation** and has no API. An
  interactive run opens the settings page and retry-polls until the acknowledgement lands, so
  ONE run finishes the job, and any other run warns. It is per-property, so the first stream's
  prompt clears the gate for every stream after it.
  - Any other refusal of a secret is a failure. When Google does not show a stream's secrets, `google-streams` stops there, so none is made beside one it could not see.
- **GA holds a just-deleted link for a moment.** When the service unlinks a wrong property and
  immediately creates the right link, GA can refuse the create for a while. The run tries it again
  until GA lets go, up to 10 minutes, with a terminal and without one, and warns with its command after that.
- **The Firebase app gets its measurement id with the link**, which comes after `cloud` has saved the app's settings.
  So the run that links saves it, at `cloud.config.measurementId`. On every other run the `cloud` service reads it from Firebase itself.
- **A shared cloud project skips the link** — the owning brand manages it.
- **The TikTok pixel path is a scaffold.** The wiring is complete and the token is the gate, but
  no brand carries the key yet, so the create path has never run against the live API and the
  pass ends at the warned guidance.
