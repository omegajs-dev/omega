# Marketing Campaign System

## Campaign CRUD Routes (admin-only)

| Method | Endpoint | Purpose |
|--------|----------|---------|
| POST | `/marketing/campaigns` | Create campaign (immediate or scheduled) |
| GET | `/marketing/campaigns` | List/filter campaigns by date range, status, type, or read one by `id` |
| PUT | `/marketing/campaigns` | Update pending campaigns (reschedule, edit) |
| DELETE | `/marketing/campaigns` | Delete pending campaigns |

- The list answers page by page in [the shape every list has](routes.md#the-shape-of-a-records-routes), 100 at a time unless `limit` says fewer.
- `start` and `end` read a date, a unix second or `now`, as a `sendAt` is read. An unreadable one is a 400.
  - A date alone is its first second in UTC, so `end: 2027-01-31` leaves out that day's later campaigns.

## Firestore Collection: `marketing-campaigns/{id}`

```javascript
{
  settings: { name, subject, preheader, content, template, sender, segments, excludeSegments, ... },
  sendAt: 1743465600,        // Unix timestamp (any format normalizeSendAt() reads, normalized on create; an ISO 8601 string with no offset is UTC; any other string is answered 400)
  status: 'pending',         // pending | processing | sent | failed
  type: 'email',             // email | push
  recurrence: { pattern, day, hour, minute?, nth? },  // Optional — makes it recurring
  generator: 'newsletter',   // Optional — runs content generator before sending
  recurringId: '_recurring-sale',      // Present on history docs (links to parent template)
  generatedFrom: '_recurring-newsletter', // Present on generated docs
  results: { campaigns: {...}, newsletter: {...} },
  processingStartedAt: 1743465610,  // Set while claimed by a cron run (lease)
  sendStartedAt: 1743465620, // UNIX second written right before the send; the next claim clears it
  generatorAttempts: 2,      // Consecutive empty generator runs (retry-cap bookkeeping)
  error: 'Unknown generator "..."',  // Set when marked failed without sending
  metadata: { created: {...}, updated: {...} },
}
```

## Campaign Types

- **Email**: `mailer.sendCampaign()` sends it through each role it names: `campaigns` (SendGrid, a Single Send) and `newsletter` (Beehiiv, a post). The provider behind each role is its row in `@omega.js/config`'s `EMAIL_PROVIDERS` ([email-system.md](email-system.md#email-providers-and-roles))
  - `settings.providers` names the roles, as the admin calendar's checkboxes send them: `['campaigns']`, `['newsletter']`, or both.
  - **A campaign that names none goes through `campaigns` alone** (`DEFAULT_ROLES` in `marketing/roles.js`), since a person on both lists would get it twice. With that role off it fails, and never turns to Beehiiv.
  - A newsletter the AI writes that names none goes out as a newsletter.
  - A word there that is no role fails the campaign with a coded 400 naming the word (keyed by that word in the results), and nothing is sent on any role.
- **One publish point**: `sendCampaign()` is the one place a campaign is published, generator campaigns included (the newsletter generator builds the content and creates no post). Its newsletter leg makes one post whose title is the campaign's `subject` (else its `name`), whose tags are the settings' `contentTags`, and which is a draft whenever the run is a testing one (`ctx.isTesting()`), whatever `sendAt` says
- **A testing run mails no real subscriber**, `--extended` included: a SendGrid campaign goes to one made-up address that mails nobody ([Test mode](#test-mode))
- **A newsletter campaign that names a group is email only.** Its Beehiiv post has no copy on the web, since a group means these people and no others, and anyone with the address can read a page. That holds for a group to reach and for one to leave out.
  - The groups to reach go in `recipients.email.include_segment_ids`, those to leave out in `exclude_segment_ids`. With only groups to leave out, the post also names the free tier (`tier_ids: ['free']`), the one Beehiiv picks when nobody names one.
  - A campaign that names no group sends no `recipients`, so it goes to the free tier, on the web and by email.
- **Push**: dispatches to FCM via `notification.send()` (shared library). The icon falls back to `brand.images.brandmark` and is omitted when unset; the click target falls back to `brand.url` and throws when unset — a push never wears a framework identity.
  - The emulator counts each token in `captured` and reaches no device ([test-framework.md](test-framework.md#push-notifications-are-captured-too)); `omega serve` and production send it.
  - A captured push campaign reads `sent`: `Marketing.campaignSucceeded(results)` is the one rule every sender asks, and it takes a role that succeeded, a token sent or a token captured.
  - `results.push` is what `notification.send()` answers: `subscribers`, `batches`, `sent`, `captured`, `deleted`, and `error` (the first failure's message) when a batch or the token read failed. A campaign that reached some of its subscribers reads `sent` and keeps that `error`.
- Content is **markdown** — converted to HTML at send time. Template variables resolved before conversion.

## Claim/Lease Lifecycle

Every due campaign is **claimed** before any work happens: the cron transactionally flips `status: 'pending'` → `'processing'` (stamping `processingStartedAt`, and clearing an older `sendStartedAt` so each occurrence starts clean). A campaign another (overlapping) run already claimed is skipped, so two runs never send one campaign.

- **The send is written down before it starts**: right before the send, on the generated lane and the plain one alike, the cron writes `sendStartedAt`. A write that fails sends nothing, and the campaign is retried like any crashed run.
- **The end state is the first write after the send answers** (`endCampaign()`), ahead of the newsletter's report and the history doc, on every lane.
  - So nothing that fails later leaves a sent campaign at `processing`. A history doc that cannot be stored is logged and costs that record alone.
- Every terminal path writes a final status: `sent`/`failed` for one-offs, back to `pending` (with an advanced `sendAt`) for recurring
- If a run dies mid-flight (crash, function timeout), the doc stays `processing` until the **stale-lease reclaim** takes it after `PROCESSING_LEASE_SECONDS` (30 min).
  - The reclaim is one transaction (`reclaimCampaign()`) that reads the campaign again and acts only while its claim is still the stale one, so two overlapping runs never undo each other.
  - **No `sendStartedAt`**: the run died before sending, so the campaign goes back to `pending` and is sent: a natural retry backoff.
  - **`sendStartedAt` on a one-off**: it may have gone out, so it ends `failed` and is never sent again by itself. Its `error` reads `The send started at <ISO time> and its result was never stored, so it may have gone out. Check the provider before sending it again.` (`unconfirmedSendError()`), also logged with `ctx.error`.
  - **`sendStartedAt` on a recurring campaign**: a history doc with status `failed` and that error, and the move to its next future occurrence, land in the same transaction, so one lost confirmation never stops a weekly newsletter.
  - Neither email provider takes a key that makes a repeat harmless, so a send is never guaranteed exactly once. Between a repeat and a miss, the miss is the one a person can see and fix: the admin calendar's results window shows the `error`, and its Retry button opens a new campaign to check and send.
- **An immediate campaign from the admin route** (`POST /marketing/campaigns` with a `sendAt` of now or past, `email` or `push`) is stored as `processing` with `processingStartedAt` and `sendStartedAt` from its first write, so the cron never sees it due while the request sends it.
  - A send that throws there is stored as `failed` with its message, and the route answers as it always did (a missing `brand.url` is still the 400).
- A `POST` or `PUT` naming a `type` that is not `email` or `push` is refused 400 at the request (`Invalid settings {type}: must be one of [email, push]`), so nothing is stored; both schemas declare `enum: CAMPAIGN_TYPES`.
- Unknown campaign `type`s on a stored doc and unknown `generator`s are marked `failed` with an `error` field (a config typo must not retry every 10 minutes forever)
- A **coded 400**, the framework's permanent-fault convention (`errorWithCode(..., 400)` from `@omega.js/client/modules/error-with-code.js`, and the AI library's invalid-request rejects), is finalized as `failed` with the message in `error`, in ONE pass. Such a fault never heals, so before `sendStartedAt` the lease reclaim would retry it forever (after it, the reclaim fails it, never resends); recurring campaigns fail outright too, since the next occurrence meets the same hole. It is caught in all four places it can arrive:
  - thrown by the send;
  - thrown by a generator's `generate()` (which the empty-generation attempts ladder never counts);
  - **carried** in a provider result: `sendCampaign()` converts each provider's throw to `{ success: false, error, code }`, so the email path's config-hole 400s reach the cron as data, not as throws;
  - thrown by the recurrence when the campaign moves on ([below](#recurring-campaigns)), after a send, a skipped occurrence or the reclaim.
- Every other failure keeps its existing path: a code-less throw stays `processing` for the reclaim, a code-less provider failure rides the `success: false` bookkeeping
  - A throw before the send starts (no `sendStartedAt`) is retried by the reclaim.
  - A throw after it is marked `failed` by the reclaim (a recurring campaign moves on), never resent: nothing can tell that the send did not go out.
- `PUT /marketing/campaigns` only edits `pending` campaigns, so a mid-flight campaign can't be edited out from under the cron
- A `PUT` writes every field its request names, read through `sentFields()` ([schemas.md](schemas.md#edits-the-fields-the-caller-sent)), and keeps every field it does not name, so a drag reschedule sending `{ id, sendAt }` changes nothing else.
  - A value replaces the stored one; each type's empty value removes the stored key, so the campaign reads as one where the field was never set: `''` for a text field, `[]` for a list, and `{}` or `null` for an object field (`data`, `filters`, `utm`, `recurrence`). `false` and `0` are values: `all: false` turns send-to-all off.
  - `null` on any other field is a wrong type, refused 400 at the request before anything is written (`Invalid settings {preheader}: must be a string`, `{sendAt}: must be one of the types [string, number]`); the `update_campaign` MCP tool's description and its JSON Schema say the same ([schemas.md](schemas.md#as-an-mcp-tools-inputs)).
  - `sendAt`, `type`, `recurrence`, `generator` and `recurringId` are written whole, so a new `recurrence` never keeps a stale `nth` or `month`, and `recurrence: null` makes the campaign a one-off.
  - A settings object (`data`, `utm`, `filters`) is entered key by key: a key the edit does not name inside it is kept, so an edit of `data.content.message` keeps `data.content.title`. An object whose every key is sent empty has each key removed and is kept as an empty map (`settings.utm: {}`), which every reader treats as absent. Any other value, a list included, is replaced whole.
  - `name`, `subject`, `type` and `sendAt` cannot be cleared: an edit sending one of them empty is answered 400 naming it, and nothing is written. An empty `type` is refused by the schema's enum, before the route runs.
  - `test: true` stamps the editing admin as `_testUid`, as a create does, for [a test push](#test-mode); `test: false` removes the stamp.
  - The write is one `update()` with a `FieldPath` per path, so a key holding a `.` stays one key and `metadata.created` is untouched.
- The calendar editor sends every field it shows for the campaign's type, blank or not, so emptying a field and saving clears it: no provider ticked sends `providers: []`, which removes the key, so `campaigns` alone sends; an unticked "recurring" sends `recurrence: null`.
  - A stored `template`, `sender` or `nth` its dropdown does not list gets an option of its own while that campaign is open, so a save sends it back.
- A `POST` stores only set values, dropping an empty one at any depth of an open object. A `POST` with no `sendAt` is due now and with no `type` is an `email`

## Recurring Campaigns

Campaigns with a `recurrence` field repeat automatically:
- Cron fires → sends → advances `sendAt` to the next occurrence → creates a **history doc** (same collection, `recurringId` set, or `generatedFrom` on a generator campaign)
- Status returns to `pending` on the recurring template after each run, history docs are `sent`/`failed`
- `_` prefix on IDs groups them at top of Firestore console

Recurrence patterns: `daily`, `weekly`, `monthly`, `monthly-weekday`, `quarterly`, `yearly`

The `monthly-weekday` pattern targets the Nth weekday of each month (e.g., 2nd Wednesday). It requires `day`, a whole number from 0 (Sunday) to 6, and `hour`, a whole number from 0 to 23 (UTC); `nth` is the occurrence, the 1st when left out. All other patterns use simple interval addition from the current `sendAt`.

- A `POST` or `PUT` whose recurrence names an unknown `pattern`, or a `monthly-weekday` without a valid `day` or `hour`, is refused 400 naming the field, and nothing is stored (`Campaign field "recurrence.day" must be a whole number from 0 to 6 (0 is Sunday), got 15`). The check is `checkRecurrence()`.
- A stored `monthly-weekday` recurrence with such a `day` or `hour` has no next occurrence: `getNextOccurrence()` throws the same coded 400, and the cron marks that campaign alone `failed` with the message in `error`. The occurrence it just sent still gets its history doc.

All scheduling helpers live in `constants.js` (SSOT): `nextWeekday()`, `nextNthWeekday()`, `nextMonthDay()`, `checkRecurrence()`, `getNextOccurrence()`, `getNextFutureOccurrence()`. The cron job imports from there — no duplicated logic.

**Catch-up safety:** the cron advances recurring campaigns with `getNextFutureOccurrence()`, which skips ALL missed occurrences and always lands in the future. A weekly campaign stalled for 3 weeks (cron outage, dried-up sources) sends ONE issue and resumes its schedule — never a catch-up burst of back-to-back sends.

### What omega sends by itself

- **Collecting a list and sending to it by itself are two switches.** The list is collected until the brand turns it off. omega sends nothing to it by itself until the brand or its company turns that on:

| Switch | Default | What it says |
|---|---|---|
| `marketing.campaigns.enabled` | on | The SendGrid list is collected, and a person can send to it |
| `marketing.campaigns.recurring.enabled` | off | omega makes and sends the four monthly sales |
| `marketing.newsletter.enabled` | on | The Beehiiv list is collected, and a person can send to it |
| `marketing.newsletter.recurring.enabled` | off | omega writes the weekly newsletter with AI and sends it |

- Only `true` turns a `recurring` switch on, and the brand's own line wins over its company's. One under a list that is off sends nothing.
- `recurringOff(config, { id, generator })` in `recurring-campaigns.js` is the one check. The step that makes the campaigns and the step that sends them both ask it.
- **A campaign is omega's own when its id is one of the five below, or when the AI writes it** (`generator: 'newsletter'`). So the switch holds one back whatever a brand changed in it, its type and its providers included.
- A campaign a person made, a repeating one too, is never held back.

### The built-in recurring campaigns

- omega has five: four sales and the newsletter. Their one definition is `recurringCampaigns()` in `src/omega/libraries/email/recurring-campaigns.js`.
- The frequent campaign cron makes them at the start of every run, through `ensureRecurringCampaigns()`. Each is made only while its list and its `recurring` switch are both on.
- A missing campaign is created from its definition, first due at its next occurrence.
- An existing campaign has only its `enforced` fields put back (its type, sender, providers, template, generator and segments), with `metadata.updated` stamped. Every other field is the brand's to change: content, subject, `sendAt`, recurrence timing.
- A run with nothing to put back writes nothing, so running it twice equals running once.
- **While a switch is off**, its campaigns are neither created nor enforced, and one that is there is kept as the brand left it. A deleted one stays deleted.
  - One that is due ends as [any campaign whose roles are off](#a-campaign-whose-roles-are-off), before its generator runs. Nothing is asked of the AI, of GitHub or of a mail service.
- A brand with the AI newsletter on and no `BEEHIIV_API_KEY` still gets its issue: nothing is posted, and [the report](#asset-hosting-production-cron-flow) has it for an upload by hand. The report and the history doc both name the missing key.
- The suites that seed a newsletter campaign take its settings from the same definitions, never a copy.

| ID | Type | Description |
|----|------|-------------|
| `_recurring-sale-free` | email (campaigns) | Sale targeting free users, 2nd Wednesday of the month, 17:30 UTC |
| `_recurring-sale-churned-trial` | email (campaigns) | Sale targeting churned trial users, 2nd Wednesday, 17:30 UTC |
| `_recurring-sale-churned-paid` | email (campaigns) | Sale targeting churned paid users, 2nd Wednesday, 17:30 UTC |
| `_recurring-sale-cancelled` | email (campaigns) | Sale targeting cancelled users, 2nd Wednesday, 17:30 UTC |
| `_recurring-newsletter` | email (newsletter) | AI-generated newsletter (`generator: 'newsletter'`), every Wednesday, 17:30 UTC |

### A campaign whose roles are off

- A role is off by a line of the config, or by a missing key.
- **When every role a campaign goes through is off, nothing is sent**, no service is asked for anything and no audience is built. The same holds for omega's own campaign while [its `recurring` switch](#what-omega-sends-by-itself) is off:
  - A one-off is finalized as `failed`, with the reason in its `error`, which the admin calendar shows.
  - A recurring one skips the occurrence. It did not fail: `sendAt` advances to the next future occurrence, the status stays `pending`, and no history doc is written. The log reads `Campaign <id>: <reason>, occurrence skipped, next occurrence: <time>`.
  - One sent at once from the admin route is `failed`, and the result of each role it names holds that role's reason.
- With one of its roles on, a campaign goes out through that one, and its results hold that one alone.
- **One helper words the reason**, `Marketing.rolesOff(config, roles, { env, keys })`, for a campaign, the newsletter and the monthly prune alike: `the campaigns role is off (marketing.campaigns.enabled: false)`. With both roles off it names both.
  - The part in brackets is the config's own word on it ([`offLine`](../shared/config.md#the-env-schema-srcenv-schemajs--581)), such as `marketing.newsletter.enabled: false`, else the missing key: `no SENDGRID_API_KEY`.
- With the role on and the `recurring` switch off, the reason names that switch: `omega's own campaigns mail is off (marketing.campaigns.recurring.enabled is not true)`.
- A newsletter campaign is judged by the config alone, since with no key it is still written.

## Generator Campaigns

Campaigns with a `generator` field (e.g. `generator: 'newsletter'`) are handled by the frequent cron inline — generate content and send in one shot when `sendAt` is due:
1. Frequent cron claims the generator campaign past its `sendAt`
2. Runs the generator module (e.g., `generators/newsletter.js`)
3. Sends the generated content immediately
4. Recurring: advances the template's `sendAt` to the next FUTURE occurrence and returns it to `pending`. One-off: finalized to `sent`/`failed` so it is never picked up again
5. Sends the newsletter's report, then stores a history record with generated content + send results (the bulky byproducts `article`, `structure`, `mjml` and the image buffers are stripped from the stored settings)

**Empty-run retry cap:** when the generator yields nothing (no sources, filter dropped everything), the campaign returns to `pending` with `generatorAttempts` incremented and retries next run. After `GENERATOR_MAX_ATTEMPTS` (36 ≈ 6h at the 10-minute cadence) a recurring campaign skips to its next occurrence (counter reset); a one-off is marked `failed`.

- **Test gating:** `generate()` short-circuits to `null` under `ctx.isTesting()` without `TEST_EXTENDED_MODE`, the same convention as the marketing providers and the blog cron. So a normal consumer test run never spends AI tokens or touches GitHub/Beehiiv.
  - An extended run does what production does, except that its post is a draft, it uploads none of its files ([Asset hosting](#asset-hosting-production-cron-flow)) and it never publishes the linked article ([ghostii.md](ghostii.md#architecture)).

The generator creates no post: the send in step 3 publishes it, through `sendCampaign()`'s newsletter leg (see [Campaign Types](#campaign-types)), published in production and a draft on a testing run. The generator returns the post's tags as `contentTags` and the report email's facts as `report`; once the send has answered, the cron mails the report (`generators/newsletter.js` `sendReport()`) to `alerts@{brandDomain}` with all asset links, its subject adapting to whether the post was published.

## Email Rendering

All campaign emails are rendered server-side via the unified MJML template system — no SendGrid dynamic templates (`d-xxx` IDs). The marketing pipeline calls `prepare.render()` to compile campaign content through the same MJML pipeline used by transactional emails.

Campaign content is **markdown** — converted to HTML via `renderContent()`, then passed to the resolved email template (default: `card`). The rendered HTML goes into SendGrid's `html_content` field on the Single Send.

See [docs/backend/email-system.md](email-system.md) for the full template system reference (composable base blocks, template registry, the email templates).

## Template Variables

- Filled in at send time by `resolveTemplateVars()` of `libraries/email/template-vars.js`, for the send, for a generated newsletter and for the `utm_` values of every mail alike. Single braces `{var}` for campaign-level.
- The dates, the season and the holiday are UTC's.

| Variable | Example Output |
|----------|---------------|
| `{brand.name}` | Somiibo |
| `{brand.id}` | somiibo |
| `{brand.url}` | https://somiibo.com |
| `{season.name}` | Winter, Spring, Summer, Fall |
| `{holiday.name}` | Black Friday, Christmas, Valentine's Day, etc. |
| `{date.month}` | November |
| `{date.year}` | 2026 |
| `{date.full}` | March 17, 2026 |

## UTM Auto-Tagging

- Every link of a campaign and of a newsletter gets `utm_` values, which the brand's `marketing.utm` changes and a campaign's own `settings.utm` wins over. The rule's one home is [email-system.md § UTM Auto-Tagging](email-system.md#utm-auto-tagging).
- The built-in campaigns carry no values of their own, so the config reaches them. In December the sale for free users says `utm_campaign=christmas_sale_free_users`.

## Segments SSOT

- The `SEGMENTS` dictionary in `constants.js` holds every definition, and `segmentsOf(config)` answers them as one brand has them: `{ key, name, display, conditions, logic, skip }` each.
- `omega manage` makes each one at SendGrid and asks for it at Beehiiv, but on a service its `skip` list names. @omega.js/backend turns a key into the service's own id at runtime with `resolveSegmentIds()` (cached).
- A segment is listed at a service under its key. `test_admin` alone has the brand's address in its name too, `test_admin <address>`, so a changed address is a segment that is missing.

| Category | Segments |
|----------|----------|
| Subscription | `subscription_free`, `subscription_paid`, `subscription_trialing`, `subscription_cancelling`, `subscription_suspended`, `subscription_cancelled`, `subscription_churned_paid`, `subscription_churned_trial`, `subscription_ever_paid`, `subscription_never_paid` |
| Lifecycle | `lifecycle_7d`, `lifecycle_30d`, `lifecycle_90d`, `lifecycle_6m`, `lifecycle_1y` |
| Engagement | `engagement_active_30d`, `engagement_active_90d`, `engagement_inactive_90d`, `engagement_inactive_5m`, `engagement_inactive_6m` |
| Test | `test_admin`, at Beehiiv alone ([Test mode](#test-mode)). A brand with no `brand.contact.email` has none |

Campaigns reference segments by SSOT key: `segments: ['subscription_free']`. Auto-translated to each role's provider IDs.

**A campaign whose audience resolves to nothing fails before anything is sent**, with a coded 400 (`{ success: false, error, code: 400 }` on the role's result) that names the key, so the cron finalizes it as `failed` instead of retrying:

- a segment key (include or exclude) the role's provider does not know;
- a requested segment whose query has no `WHERE` condition (it would drop out of the AND and widen the audience to the whole brand);
- a `campaigns` send with no segments, no lists and no brand list.

Any one of these on any role sends nothing on every role: each role's audience is resolved before the first send. A campaign that names no segment keys never lists a provider's segments. A provider that cannot be reached while resolving segment ids is a code-less failure instead (`{ success: false, error }`, no `code`) that fails its own role only: the other roles still send. It is not finalized as a config fault: it rides the `success: false` bookkeeping, which marks a one-off `failed` when no role succeeded and moves a recurring campaign on to its next occurrence. It is not retried.

## Brand-Scoped Dynamic Segments (SendGrid)

### The problem

All brands share one SendGrid account. SendGrid segments are account-wide — `subscription_cancelled` contains cancelled users from ALL brands. `send_to.segment_ids` is a UNION (OR), so you can't intersect a segment with a brand's list. Custom fields like `brand_id` are global per contact (last brand to sync wins), so multi-brand contacts have unreliable `brand_id` values.

### The workaround (current)

At **send time**, the marketing pipeline creates a temporary SendGrid segment that ANDs the original segment's query with `"brand_id" = '<brand>'`. This scopes the audience to the current brand.

**Flow:**
1. Resolve segment names → SendGrid IDs (cached `resolveSegmentIds()`)
2. Fetch each segment's `query_dsl` via `GET /marketing/segments/2.0/{id}`
3. Extract WHERE clauses (a query may span lines), combine with `AND "brand_id" = '<brand>'`; a segment with no WHERE clause makes the whole temp segment resolve to nothing
4. `POST /marketing/segments/2.0` → creates temp segment (~3s)
5. Use temp segment ID in `send_to.segment_ids`
6. Schedule the Single Send — SendGrid evaluates the query at dispatch time
7. Delete the temp segment after scheduling (query already captured)

Same strategy for exclude segments — a separate temp segment is created and passed in `send_to.exclude_segment_ids`.

### Test mode

- **A test email campaign goes to the brand's own address alone, `brand.contact.email`**, whatever audience it asked for. It has no lists and no excludes, and its name starts with `[TEST]`.
- **On a testing run the address is a made-up one**, `_test-campaign@example.com` (`TEST_ADDRESS` in `constants.js`), so SendGrid mails nobody.
  - `omega dev` and `omega emulator` are testing runs too. To see a test campaign in an inbox, send it from the live site.
- **Test mode is on for a campaign that says `test: true`, and for every send through the `campaigns` role on a testing run**, `--extended` included. The rule sits in `sendCampaign()`, so no test, job or admin page on a testing run reaches a brand's real subscribers.
- A test campaign of a live brand with no `brand.contact.email` is refused with the coded 400 `Missing brand.contact.email in config/omega.json5`, and neither service is asked for anything.
- **At SendGrid the campaign makes a temporary segment of that one address**, and deletes it after the send as every campaign does ([above](#the-workaround-current)). A `test_admin` segment that an older omega left there is not read.
  - A segment finds only a contact, so SendGrid gets the address as one first. A testing run leaves that step out.
  - **SendGrid takes a new contact in a little later, so the first test campaign to a new address can come too early.** Send it again.
  - The contact is on no list. So a campaign to a list or a group passes it by, but one with `all: true` reaches every contact of the account, this one too.
  - When SendGrid refuses the contact, that role fails with `SendGrid did not take the test address as a contact: <its words>`, and the other role still sends.
- **At Beehiiv the post goes to the segment `test_admin <address>`**, the address in small letters. [`omega manage` asks for it](../manager/newsletter.md#what-it-reconciles).
  - A publication without it fails the campaign, on both roles, and the message names `test_admin`.
  - The segment finds only a reader of the publication. An entry of `account.admins` for the address with `marketing: true` makes it one ([manager/account.md](../manager/account.md#what-it-reconciles)).
  - On a testing run a campaign for both roles is a test send whole, so its draft aims at that segment too. A campaign for the `newsletter` role alone keeps its own segments there, and its post is a draft.
- **A test push goes to the devices of the admin who saved the campaign.**

### Timing

- Temp segment creation: ~3s (API call)
- Segment materialization: ~10-15s (contacts_count populates)
- SendGrid evaluates the query at send dispatch, NOT at segment creation — so materialization delay doesn't matter
- Total overhead per campaign send: ~3-7s (create + cleanup)

### Known limitation: `brand_id` is last-write-wins

`brand_id` is a global custom field on the contact. When multiple brands sync the same email address, the last sync overwrites `brand_id`. For 99.9% of contacts (single-brand users), this is correct. Multi-brand contacts (e.g. admin emails) may have the wrong `brand_id`.

### Ideal solution: SendGrid subusers

Per-brand subusers provide full contact/segment/field isolation under one billing account. Requires SendGrid Pro plan ($90/month+). Each subuser gets its own API key, contacts, segments, and custom fields. OMEGA would create a subuser per brand during onboarding. This eliminates all the workarounds above.

### Key files

| Purpose | File |
|---------|------|
| Dynamic segment creation | `sendgrid.js` → `createBrandScopedSegment()`, and `createAddressSegment()` for a test campaign |
| Segment query fetch | `sendgrid.js` → `getSegmentQuery()` |
| Send pipeline integration | `marketing/index.js` → `campaignsAudience()`, `sendCampaignsEmail()` (the `campaigns` row of `ROLE_LEGS`) |
| Where a test campaign goes | `prepare.js` → `testAddress()`, `marketing/index.js` → `testAudience()` |
| Segment SSOT (conditions) | `constants.js` → `segmentsOf(config)` |
| OMEGA segment setup | `@omega.js/manager` `src/services/campaigns/ensure/segments.js` |

## Contact Pruning

- **The prune is off until the brand or its company writes `marketing.prune.enabled: true`**, since it deletes contacts ([the rule](../shared/config.md#feature-gating-polarity-527)).
  - A `null` is off too, at the switch or above it. The brand's own line wins over its company's.
  - Write every switch of `marketing` in its shared section: `omega manage` reads the shared lines, never one under `targets.backend`.
  - It cleans both lists, each while its role is on.
  - While the prune is off, the run logs `Marketing prune: disabled (marketing.prune.enabled is not true)` and deletes nothing. While it is on, the per-provider safety floors below bound what it may delete.
- **No testing run prunes**, `--extended` included: it logs `Marketing prune: skipped on a testing run (extended included)` and asks neither provider for anything.
- A role that is off skips its prune stages, 1 and 2 for `campaigns` and 3 for `newsletter`. The log says why for each: `Marketing prune: the <role> role is off (<why>), skipping`, in [the shared words](#a-campaign-whose-roles-are-off).

`cron/daily/marketing-prune.js` runs on the UTC 1st of each month. Pruning is strictly PER-PROVIDER: each provider's own engagement decides that provider's removals, so a reader who opens every newsletter but ignores offer mail is never deleted from the newsletter on a SendGrid-only signal ([#365](https://github.com/omegajs-dev/omega/issues/365)). Three stages:
1. **Re-engagement**: send email to `engagement_inactive_5m` (excluding `engagement_inactive_6m`), its text in `data.content.message`, through the `campaigns` role alone (`providers: ['campaigns']`): that provider holds the engagement segments, which Beehiiv cannot create by API.
2. **Prune (SendGrid)**: export `engagement_inactive_6m` contacts, bulk delete from SendGrid only. Never prunes paying customers: the `subscription_paid` segment is excluded from the delete list, and when that exclusion cannot be built (the paid segment has no usable query, or its export fails) the stage logs one error line and deletes nothing that run. An export that comes back empty is no failure: nobody is paying, and the prune goes on.
3. **Prune (Beehiiv)**: list the publication's active subscriptions with Beehiiv's own per-subscriber stats (`expand[]=stats`) and delete the ones that have received at least `NEWSLETTER_RECEIVED_FLOOR` newsletters, joined more than `NEWSLETTER_MIN_AGE_DAYS` ago, and have never opened or clicked. A quiet channel keeps everyone under the floor and prunes nobody, which is the guard working. Never prunes paying customers either: Beehiiv cannot see app subscriptions, so each candidate's email is resolved to its user doc and skipped when its `User` reads `active` (an active paid plan), which is the same `subscription_paid` rule stage 2 uses. A lookup that finds no user doc leaves the subscriber a delete target; a lookup that FAILS keeps the subscriber for that run, and the run logs how many it kept in one error line, their addresses only at the debug level. The skipped count rides the run log as `skippedPaid`, as it does for SendGrid.

Both lanes DELETE the contact/subscription and never unsubscribe it (an unsubscribe revokes marketing consent in Firestore permanently), and both log the deleted emails to `marketing-prune-logs/{brandId}/runs/{YYYY-MM}` (the Beehiiv lane under `{YYYY-MM}-newsletter`) for recoverability.

- The address of somebody who deletes their account goes out of every month's log. The month's count stays ([personal-data.md](personal-data.md#the-deletion)).
- The prune's log lines, and the consent and validation skips of `add()` and `sync()`, name an address at the debug level only.
  - A `log` or `error` line (a subscriber already gone, a failed delete, a user doc that did not load, the kept count) says what happened.
  - A skip's `warn` line says what happened and carries no part of the address; a validation skip also names each failed check and its reason.
  - A `debug` line beside it carries the address.

## Newsletter Generator

`generators/newsletter.js` orchestrates a multi-step pipeline that produces a fully rendered, email-safe newsletter. Output is HTML (not markdown) — the marketing library detects `settings.contentHtml` and uses it directly, skipping the markdown pipeline.

Pipeline:
1. Resolve sources: `resolveSources({ sources, count: sourceCount || 6, categories })` — the unified blog/newsletter resolver (source-resolver.js). Each pick is a RANDOM source from the entry's `sources` array; failures follow the type hierarchy ($feed → other feeds → $parent; $parent → other parent items; nothing falls to $brand). Firestore-checked so used items never repeat, session-checked so one issue never gets duplicates. See [docs/backend/ghostii.md](ghostii.md#source-picking--fallback-hierarchy) for the full hierarchy.
2. **structure.js** — Generic dispatcher. Resolves the active template, merges `BASE_SCHEMA` (universal fields: subject, preheader, signoff, citations) with the template's own `schema` fragment, calls the template's `buildPrompt({brand, newsletterConfig, sources})` to get the AI brief, runs the AI call, and normalizes the result via the template's optional `normalize()`. Default provider: `openai` (a brand picks another with `content.provider.structure`).
3. **image-illustrator.js** (default): one flat-vector PNG per section in parallel (`Promise.all`), generated directly via `ctx.ai.image()` → `gpt-image-2`. Iterates `structure.sections`; templates whose content shape isn't section-based (e.g. field-report uses `dispatches`) populate `sections` in their `normalize()` step so this loop keeps working unchanged. The prompt enforces a clean flat 2D vector style (Stripe / Linear / undraw.co aesthetic) built from [the newsletter's colors](#the-newsletters-colors), on a white background, no text. **Legacy method:** set `marketing.newsletter.content.method.image = 'svg'` to use the older `svg-illustrator.js` (AI authors an `<svg>`, rasterized via `@resvg/resvg-js`). Both methods return the same `{ png: Buffer, fallback, meta }` contract.
4. **mjml-template.js**: resolves the template by name from `templates/index.js`, calls `template.build({structure, imagePaths, theme, ...})` for the MJML, compiles to email-safe HTML via the `mjml` package. Its links get [their `utm_` values](email-system.md#utm-auto-tagging) here, the names in braces in them filled in first.
5. Mark used: `trackContentSource()` per source into the local `content-sources` collection — ONLY after generation succeeds. No PUT to the parent; the child tracks its own usage.

> **Step 3 runs concurrently with the linked-article build** (see below) when `article.enabled` is on — both are slow AI calls, so they share one `Promise.all`. The article URL is stamped onto the lead section before steps 4/5 render.

- **A harmful source is left out.** Between the first two steps `filterSources()` asks [the check of a text](ai-library.md#the-check-of-a-text) about each source by itself, and the AI scores the harmless ones.
  - The log says `Newsletter filter: left out <id>, the check found it harmful`. The source is marked used with the rest, so it does not come back.
  - With none left there is no newsletter that time. A check that fails ends the run with its 503, as a model that is down does.

## Newsletter-driven blog article (`article.enabled`)

- With `marketing.newsletter.content.article.enabled: true`, the newsletter generator expands its **lead section** (`structure.sections[0]`) into a full blog article and links to it from the newsletter.
- It is a part of the AI newsletter, so it needs [the newsletter's `recurring` switch](#what-omega-sends-by-itself) too.

Flow (runs in parallel with SVG generation, between structure and render):
1. `buildLinkedArticle()` builds a brief from the lead section's title + body, folded with the shared `tone` + `instructions`.
2. **Ghostii** (`libraries/content/ghostii.js` → `writeArticle()`) expands it into a full article + hero image.
3. `publishArticle()` calls `POST /admin/posts` (commits markdown + images to the website repo). Public URL = `{brand.url}/blog/{slug}`. On a testing run, `--extended` included, it sends nothing and answers no path, so the newsletter ships with no article link.
4. The URL is injected as `structure.sections[0].cta = { label: 'Read the full article', url }`. The MJML `sectionCard` and the markdown renderer both render `section.cta` automatically.

**Failure is isolated** — if the article build throws, it resolves to `null`, no CTA is injected, and the newsletter ships normally. The newsletter never depends on the article succeeding.

The published URL is surfaced on the return as `assets.articleUrl` and `meta.article`. Config block: `marketing.newsletter.content.article = { enabled, author }` (`enabled` default `false`; `author` is the post author slug). Standalone article publishing (independent of the newsletter) lives in the daily `blog-auto-publisher.js` cron, which uses the same `libraries/content/ghostii.js` engine — see [docs/backend/admin-post-route.md](admin-post-route.md). Standalone blog publishing is **disabled by default** (`blog.enabled: false`).

## Template-owned schemas

Each template under `lib/templates/` owns its own content shape. Templates export:

```js
module.exports = {
  build({ structure, imagePaths, theme, brandName, brandUrl, brandAddress, sponsorships, now }),  // → MJML
  meta:     { name, description, requires, optional, supports },
  schema:   { required, properties },  // JSON schema FRAGMENT — merged into BASE_SCHEMA
  normalize(structure, { brand, newsletterConfig }),  // optional post-AI normalization
  buildPrompt({ brand, newsletterConfig, sources }),  // optional — defaults to classic prompt
};
```

`BASE_SCHEMA` (in `structure.js`) declares the universals every newsletter must have: `subject`, `preheader`, `signoff`, `citations`. Templates merge their own fields on top via `schema.properties` + `schema.required`.

**Adding a new template:**
1. Create `lib/templates/<name>.js` with `build`, `meta`, `schema`, and `normalize`. Add `buildPrompt` if the content shape requires a custom AI brief.
2. Register it in `lib/templates/index.js`.
3. **Add a matching fixture** at `test/fixtures/email/<name>.json` with the same content shape. This is REQUIRED — the iteration test loads it by default when the active brand's template is your new one. Without it, the default test run fails with "fixture not found".
4. Add the template name to the `TEMPLATES` array in `test/email/newsletter/templates.test.js` so the fixture suite renders it. Add per-template assertions if the new template renders unique identity markers (e.g. field-report's `LEAD DISPATCH` kicker).
5. Audit graceful omission — every template's `build()` must handle missing optional fields (return `''` for omitted blocks rather than throwing). Existing templates (clean, editorial, field-report) all do this.

Existing classic-shape templates (`clean`, `editorial`) share their schema via `lib/templates/classic-schema.js`. New templates with the same `{intro, sections: [{title, body, cta, image_prompt}]}` shape should reuse `CLASSIC_SCHEMA` + `normalizeClassic` rather than duplicating.

## Iteration test default behavior

`test/email/newsletter/generate.test.js` runs in **fixture mode by default** — it loads `test/fixtures/email/<active-template>.json` and renders straight through MJML. ~25-50ms, no AI, $0. This is what runs in CI and what you use for layout iteration.

Set `TEST_EXTENDED_MODE=1` to switch to the full AI pipeline against real sources from the parent server. That mode requires `OPENAI_API_KEY`, `OMEGA_ADMIN_KEY` and a parent URL, plus `ANTHROPIC_API_KEY` when a step's provider is `anthropic`.

- Per-brand customization lives under `marketing.newsletter.content`, since the newsletter role owns the content pipeline.
- The whole pipeline runs only while the newsletter role and [its `recurring` switch](#what-omega-sends-by-itself) are both on.
- Each role names its vendor as a KEY under `providers` ([#425](https://github.com/omegajs-dev/omega/issues/425)). Provider-hung facts (the publication id) live inside it, while `enabled`, `recurring` and `content` stay role-level: `content` is generator config, not Beehiiv config.

```js
marketing.newsletter = {
  recurring: { enabled: true },
  providers: {
    beehiiv: {
      publicationId: 'pub_xxxxx',
    },
  },
  content: {
    categories: ['social-media', 'marketing'],
    instructions: '...',           // free-form text for the AI
    tone: 'professional',          // 'casual' | 'actionable' | 'witty' | etc.
    template: 'field-report',      // clean | editorial | field-report
    theme: { primaryColor, secondaryColor, accentColor, font },  // each key optional: The newsletter's colors, below
    sponsorships: [ ... ],
  },
}
```

- **The AI provider of the filter, structure and SVG steps**: `openai`, unless the brand names another in `marketing.newsletter.content`.
  - `provider.filter`, `provider.structure` and `provider.svg` each take `openai`, `anthropic` or `claude-code`.
  - `model.filter`, `model.structure` and `model.svg` name the model. Unset, each step asks for the provider's own default ([ai-library.md](ai-library.md)), but for the SVG step on `openai`, which asks for `gpt-5.3-codex`.
  - `provider.svg` is read only when `method.image` is `'svg'`. The default PNG illustrator always uses `openai`.
  - The env vars `NEWSLETTER_PROVIDER_STRUCTURE` and `NEWSLETTER_PROVIDER_SVG` set the same keys for one run of the iteration test. No production run reads them.

## The newsletter's colors

- **A newsletter takes its color from `brand.color`**, in its pictures, links and buttons alike. A key written in `marketing.newsletter.content.theme` wins over it.

| `theme` key | What it colors | When it is not written |
|---|---|---|
| `primaryColor` | the pictures and the button of `clean`; links, small labels, thin lines and the big first letter of `editorial` | `brand.color`. All but the pictures and that button take its darker shade when it is too pale to read |
| `secondaryColor` | the text, the second color of the pictures, the head and the button of `editorial` | `#1E1E2A` |
| `accentColor` | the page behind the cards, and the light color of the pictures | `#F6F7FB` |
| `font` | the font of the letter | `Inter, system-ui, sans-serif` |

- With no `brand.color` and no `primaryColor`, or a `brand.color` that is no hex color, the main color is omega's `#5B5BFF`.
- The darker shade is the one a website draws with in light mode, 3 to 1 or better ([theming.md](../shared/theming.md#brandcolor--the-accent-ramps)).
- The words on the button of `clean` are dark or white, whichever reads better on it.
- A written color is used as it is, for links too, however pale. Write it as a hex color, since the button's words are picked from it.
- An empty key counts as not written.
- `field-report` has a paper, a text color and fonts of its own, and its button is an outline in the main color. `editorial` puts white words on its button.
- `emailTheme({ brand, newsletterConfig })` in `lib/email-theme.js` works all of this out. It is the one home of the colors of every email and of omega's defaults, and both picture makers and the templates read it.
- Every other email takes `brand.color` by the same rule, and never a color written in `theme` ([email-system.md](email-system.md#the-colors-of-an-email)).

## Asset hosting (production cron flow)

The frequent cron uploads per-section PNGs + the rendered `newsletter.html` + `newsletter.md` + `summary.md` to the public `itw-creative-works/newsletter-assets` repo. Each brand pushes to its own branch (branch name = brandId) — zero contention when multiple brands upload concurrently. New brand branches are created automatically as empty orphans on first upload. Folder layout:

```
Branch: {brandId}
  content/{campaignId}/
    section-N.png       — per-section illustration (embedded in HTML)
    newsletter.html     — final rendered email-safe HTML
    newsletter.md       — programmatic markdown view (per-section ## blocks, ready for Beehiiv paste)
    summary.md          — short editorial recap (2-3 sentences)
```

The `main` branch is a viewer hub (GitHub Pages) — no newsletter content.

- **No testing run uploads anything, `--extended` included.** `uploadAssets()` (`lib/image-host.js`), the one function every upload goes through, checks the files, sends nothing and answers no folder. The campaign doc's `folderUrl`, `htmlUrl`, `markdownUrl` and `summaryUrl` are then `null`.
  - The emulator is a testing run too, so its ten-minute job uploads nothing either.
  - The repo's owner and name are fixed in the code: no option, config key or env var changes them.
  - The upload itself is tested live in the private test repo ([test-framework.md](test-framework.md)).
- **The files are read through a CDN address**, but for the folder: `https://cdn.<host>/newsletters/{brandId}/content/{campaignId}/<file>`. `<host>` is that of `company.url`, which is the brand's own url when it names no company. With neither set, they are read from `raw.githubusercontent.com`.

`newsletter.md` is built programmatically from the same `structure` JSON the HTML is rendered from (no AI cost) by `lib/markdown-renderer.js`. Each section/dispatch becomes a standalone `## heading` block — drop it into the Beehiiv editor one block at a time and insert ad blocks between dispatches.

The `campaignId` is the same Firestore doc ID the cron uses for the generated `marketing-campaigns/{newId}` doc, reserved up front so the GitHub URLs and the Firestore doc always match.

Asset URLs are stamped onto the generated campaign doc:

```js
marketing-campaigns/{newId}: {
  settings:    { subject, preheader, contentHtml, ... },
  assets: {
    campaignId,           // same as the doc id
    folderUrl,            // https://github.com/itw-creative-works/newsletter-assets/tree/{brandId}/content/{campaignId}
    htmlUrl,              // https://cdn.<host>/newsletters/{brandId}/content/{campaignId}/newsletter.html: paste this into Beehiiv as one block
    markdownUrl,          // .../newsletter.md: per-section blocks (ads between)
    summaryUrl,           // .../summary.md: share-snippet recap
    imageUrls: [...],     // .../section-N.png, already embedded in contentHtml, on a testing run too
    tags: [...]           // AI-generated content tags (also the settings' `contentTags`, the post's tags)
  },
  meta:        { tokens, cost, durations, source scores },
  results:     { newsletter: { success, id } },   // the post sendCampaign() published
  ...
}
```

**`structure` schema (universals)** — every newsletter the generator produces satisfies this regardless of template:

| Field | Purpose |
|---|---|
| `subject` | Email subject (≤80 chars) |
| `preheader` | Inbox preview text (≤120 chars) |
| `summary` | 2-3 sentence editorial recap (≤600 chars) — written to `summary.md` and used as share snippet. Distinct from preheader (which is an inbox hook). |
| `tags` | 0-5 topical tags (lowercase kebab-case), returned as the settings' `contentTags`, which the newsletter post carries as Beehiiv `content_tags` |
| `signoff` | Two-line closing |
| `citations` | 0-10 `{note, source}` pairs rendered as footnotes |

Templates add their own fields on top (e.g. classic adds `intro` + `sections`; field-report adds `tldr` + `dateline` + `dispatches`).

**No AI-authored CTAs in generated content.** The schema intentionally does NOT include section-level CTAs / outbound links. The AI cannot author URLs reliably — it has no browse access to your site and no real source URLs to reference, so any URL it produces is invented. Newsletters are self-contained reads; outbound links come from sponsorship blocks rendered by the template shell (driven by `marketing.newsletter.content.sponsorships[]`), not from generated section bodies. The **one exception** is the linked-article CTA: when `article.enabled` is on, `section.cta = { label, url }` is injected onto the lead section by code *after* the article is published (a real, verified URL) — never authored by the AI. Both `sectionCard` (MJML) and the markdown renderer render `section.cta` when present.

- **The newsletter's report is mailed after every generated send.** Once `sendCampaign()` has answered, the cron calls the generator's `sendReport()` with the send's newsletter result, which mails an internal report via `sender: 'internal'` (resolves to `alerts@{brandDomain}`). It holds:
  - The post's status (published with its id, or the failure reason; the subject line adapts)
  - A prominent "Preview Newsletter" button (GitHub Pages viewer), in the brand's color
  - Subject, preheader, tags
  - Direct links to the rendered HTML, per-section markdown, and summary
  - Linked articles (published ones only, never an unpublished one)
  - All sources used (linked when they have real URLs, feed hostname in parentheses)
  - The full GitHub folder
- So an issue is never stuck: with no Beehiiv key, or with Beehiiv failing, you get an email pointing to ready-to-paste assets.
- With [the newsletter list or its `recurring` switch](#what-omega-sends-by-itself) off there is no report, since no issue is written.
- The report is best-effort: a failure to send it is logged and does not block the Firestore campaign-doc write.
- **The upload needs `GH_TOKEN`** (org-scoped, write access to `newsletter-assets`). Without it, or when GitHub refuses, the generator logs `asset upload failed` and goes on: the newsletter still sends, its folder, HTML, markdown and recap addresses are `null`, and nothing is at its picture addresses.
- A testing run asks for no token.

## Iteration test asset story

- The iteration test (`test/email/newsletter/generate.test.js`) keeps its files on the machine, in `.temp/newsletter/run-<stamp>/`, and uploads none, `--extended` included.
- After an AI run, its `newsletter.html` and `newsletter.md` show the pictures saved beside them (`section-N.png`), since nothing is at their public address.
- `NEWSLETTER_BEEHIIV_UPLOAD=1` beside `NEWSLETTER_THEME_ONLY=1` makes a Beehiiv draft to look at. It stays there until you delete it.
- The test's other switches: [ghostii.md](ghostii.md#newsletter-generation-full-ai-pipeline).

| Module | Purpose |
|---|---|
| `lib/structure.js` | Generic AI dispatcher — merges template schema with BASE_SCHEMA, calls template.buildPrompt, normalizes |
| `lib/email-theme.js` | The colors of every email, [the newsletter's](#the-newsletters-colors) among them: `emailTheme()`, and omega's defaults |
| `lib/svg-illustrator.js` | Per-section SVG → PNG (rasterized via `@resvg/resvg-js`) |
| `lib/mjml-template.js` | Template dispatcher → MJML → email-safe HTML, UTM-tagged |
| `lib/templates/index.js` | Template registry (`clean`, `editorial`, `field-report`) |
| `lib/templates/classic-schema.js` | Shared content schema for `clean` + `editorial` |
| `lib/templates/newsletter-shared.js` | Newsletter-specific `shell()` + primitives (sponsorship, citations, footer, address) |
| `lib/templates/shared-campaign.js` | Shared utilities for all templates (`escape()`, `resolveTheme()`, `formatAddress()`) |
| `lib/templates/editorial/helpers.js` | Editorial-only helpers (pullquote, issue number, eyebrow) |
| `lib/templates/field-report/helpers.js` | Field-report-only helpers (kicker, dispatch dateline, terminal block, terminator) |
| `newsletter.js` | Orchestrator — resolves sources via the unified source-resolver, calls lib modules, tracks usage locally |
| `test/fixtures/email/{name}.json` | Hand-crafted structure per template (loaded by iteration test in fixture mode) |

## Marketing Config

- Every `enabled` below is omega's default, which a brand has when neither it nor its company writes one.
- What each switch says: [What omega sends by itself](#what-omega-sends-by-itself) and [Contact Pruning](#contact-pruning). The `utm` section, which every mail reads: [email-system.md](email-system.md#the-utm-section).

```javascript
marketing: {
  campaigns: {
    enabled: true,                          // the SendGrid list is collected
    recurring: { enabled: false },          // omega's own monthly sales
    providers: { sendgrid: { listId: '' } },
  },
  newsletter: {
    enabled: true,                          // the Beehiiv list is collected
    recurring: { enabled: false },          // omega's own weekly newsletter
    providers: { beehiiv: { publicationId: 'pub_xxxxx' } },
    content: {
      categories: ['social-media', 'marketing'],
      instructions: '',                     // free-form AI instructions
      tone: 'professional',
      template: 'clean',                    // clean | editorial | field-report
      article: {                            // expand the lead section into a linked blog post (Ghostii → /admin/posts)
        enabled: false,
        author: 'alex-raeburn',             // author slug for the linked article
      },
      theme: { primaryColor, secondaryColor, accentColor, font },  // each key optional: The newsletter's colors, above
      sponsorships: [ ... ],
    },
  },
  prune: { enabled: false },
}
```

## Key Marketing Files

| Purpose | File |
|---------|------|
| Marketing library | `src/omega/libraries/email/marketing/index.js` |
| The email roles: which are on, and why one is off | `src/omega/libraries/email/marketing/roles.js` |
| Shared preparation (brand, sender, render) | `src/omega/libraries/email/prepare.js` |
| Email template registry | `src/omega/libraries/email/generators/lib/templates/index.js` |
| Composable base blocks (skeleton, logo, card, etc.) | `src/omega/libraries/email/generators/lib/templates/base.js` |
| Field + segment SSOT | `src/omega/libraries/email/constants.js` |
| UTM tagging | `src/omega/libraries/email/utm.js` |
| Newsletter generator | `src/omega/libraries/email/generators/newsletter.js` |
| Newsletter copy (AI) | `src/omega/libraries/email/generators/lib/structure.js` |
| The colors of every email | `src/omega/libraries/email/generators/lib/email-theme.js` |
| Newsletter SVG (AI) | `src/omega/libraries/email/generators/lib/svg-illustrator.js` |
| Newsletter MJML → HTML | `src/omega/libraries/email/generators/lib/mjml-template.js` |
| Newsletter asset host (GitHub upload: PNGs + newsletter.html + newsletter.md + summary.md) | `src/omega/libraries/email/generators/lib/image-host.js` |
| Newsletter markdown renderer (programmatic, no AI) | `src/omega/libraries/email/generators/lib/markdown-renderer.js` |
| Ghostii article engine (writeArticle + publishArticle) | `src/omega/libraries/content/ghostii.js` |
| Standalone blog article cron (off by default) | `src/omega/events/cron/daily/blog-auto-publisher.js` |
| Unified AI library | `src/omega/libraries/ai/index.js` (OpenAI + Anthropic via `ctx.ai.request({ provider, ... })`) |
| Notification library | `src/omega/libraries/notification.js` |
| SendGrid provider | `src/omega/libraries/email/providers/sendgrid.js` |
| Beehiiv provider | `src/omega/libraries/email/providers/beehiiv.js` |
| Campaign routes | `src/omega/routes/marketing/campaigns/{get,post,put,delete}.js` |
| Campaign + newsletter cron | `src/omega/events/cron/frequent/marketing-campaigns.js` |
| Recurring campaign definitions + ensure | `src/omega/libraries/email/recurring-campaigns.js` |
| Pruning cron | `src/omega/events/cron/daily/marketing-prune.js` |
