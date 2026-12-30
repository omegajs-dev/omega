# The campaigns service — the brand's email marketing (SendGrid)

The `campaigns` service reconciles the brand's email-marketing infrastructure on SendGrid:
domain authentication, link branding, the verified senders for Single Sends, the brand's marketing
list, the unsubscribe groups the backend sends through, `@omega.js/backend`'s custom fields and
segments, and the account-global Event Webhook. It runs after `edge`, because the DKIM records
are written into the Cloudflare zone.

The whole service reconciles ONE SendGrid account per brand-or-company: the
groups/fields/segments/webhook operations converge on the same result when sibling brands
share the account.

## What it reconciles

| Operation | What it does |
|---|---|
| `permissions` | Whether the SendGrid key may do what omega needs ([how a missing one is told](index.md#when-a-key-or-a-sign-in-lacks-a-permission)). It asks before the live backend sends an email with it. With marketing off, what only marketing email needs is left out. |
| `domain-auth` | SendGrid domain authentication for `brand.url`'s domain. Missing → authenticate (`automatic_security` returns three CNAMEs under `emailauth.`), diff-sync those records into the Cloudflare apex zone, then validate — an interactive run polls until DNS propagates and SendGrid confirms. |
| `link-branding` | SendGrid link branding for `brand.url`'s domain — the `emailurl.` host every transactional link is rewritten through. Missing → brand the links (`POST /v3/whitelabel/links` with subdomain `emailurl`), diff-sync both returned CNAMEs into the Cloudflare apex zone UNPROXIED, then validate — an interactive run polls until SendGrid confirms. On valid, the `emailurl` CNAME is PATCHed to proxied ([#693](https://github.com/omegajs-dev/omega/issues/693)). Skipped on a subdomain project: the apex records belong to the parent brand's walk. |
| `sender-identity` | The verified senders Single Sends require, one per row of `@omega.js/backend`'s `SENDERS` (below). They auto-verify because `domain-auth` ran first. |
| `list` | The brand's marketing list, resolved config id → exact-name lookup → create, with the id written back to `marketing.campaigns.providers.sendgrid.listId`. |
| `unsubscribe-groups` | The account's ASM groups (below). |
| `custom-fields` | `@omega.js/backend`'s custom fields, from its marketing SSOT, less the provider row's `nativeFields` (SendGrid has first/last name built in): ONE derivation (`fieldsForProvider()`), the same one the backend's contact sync writes through, so a native field is neither provisioned here nor sent there. A type mismatch cannot be patched in SendGrid, so the field is deleted and recreated. |
| `segments` | `@omega.js/backend`'s segments, each one's `query_dsl` rebuilt from its conditions and compared against the live segment; stale ones are PATCHed, and one whose change SendGrid answers with a 400 is deleted and made again. This brand's orphaned `__temp_<brand.id>_<digits>` segments are swept (below). |
| `event-webhook` | The account-global Event Webhook pointed at the PARENT backend's forwarder, with the consent toggles (`bounce`, `dropped`, `spam_report`, `unsubscribe`, `group_unsubscribe`) enabled and drift patched by minimum diff. |

Fields and segments `@omega.js/backend` does not own are never touched.

- **The test group is not among the segments here.** The brands of a company share one account, so each test campaign makes a segment of its own ([test mode](../backend/marketing-campaigns.md#test-mode)). A `test_admin` that an older omega made is neither changed nor deleted.
- A campaign send makes a temporary segment named `__temp_<brand.id>_<digits>` and deletes it after; one a crashed send leaked is an orphan.
- The `segments` sweep deletes only this brand's orphans: in the backend's email constants, `tempSegmentPrefix(brandId)` builds the name's start for the send, and `isTempSegmentOf(name, brandId)` (that start, then only digits) is the sweep's test.
- Another brand's temporary segment, maybe mid-send on a shared account, stays.
- A dim `− Removing:` line names each of this brand's orphans the sweep deletes, before it deletes them and in a dry run too.

### When SendGrid refuses

- **A refused group, field, segment or sender fails its step** ([as everywhere](index.md#how-a-step-changes-an-outside-service)) and holds back none of the others. The ids of the groups that exist are saved.
- **A segment that asks for a refused field waits**, and a line names the field.
- **A DNS record Cloudflare refused ends that step.** SendGrid is not asked to confirm, and the run does not wait for it.

## Verified senders

- A Single Send names a verified sender id, which the backend resolves from the sender's address at send time, so every address a campaign can send from needs one.
- The `sender-identity` operation walks `@omega.js/backend`'s `SENDERS` (read through `lib/backend-marketing.js` as `BACKEND_SENDERS`) and makes one verified sender per row.
- A row's address and from name are the backend's own `senderFrom(key, { brandName, domain })` at the contact-email domain: the function its send path builds the envelope with.
- The nickname is `{brand name} ({key})`, because SendGrid wants one nickname per sender in an account; the reply-to is `brand.contact.email`.
- A sender already verified at a row's address is kept whatever its nickname; an unverified one is deleted and made again, in one change.
- A sender holding a row's nickname at another address (the contact domain changed) goes too when it is unverified.
  - A verified one is a person's to free: the row warns, and nothing of it is deleted, its own unverified sender included.
- The brand address is asked for once per run, before any sender is made; with none, the operation warns once and makes nothing.
- A dry run plans one change for each row that needs a sender, and a finished brand's rerun makes none.
- The output is `senderIdentities`, keyed by sender key, with no entry for a row that was planned or refused. The operation is warned when any row is.

## Unsubscribe groups ([#649](https://github.com/omegajs-dev/omega/issues/649))

The `unsubscribe-groups` operation ensures the SendGrid ASM groups the backend's send path
names actually exist, and lands their ids in config. The KEYS come from `@omega.js/backend`'s
email SSOT (`GROUP_KEYS`); the recipient-facing NAME and description of each live here, on the
provider side:

| Key | Group name |
|---|---|
| `orders` | OMEGA - Order Updates |
| `hello` | OMEGA - Onboarding |
| `account` | OMEGA - Account |
| `marketing` | OMEGA - Marketing & Promotions |
| `security` | OMEGA - Security |
| `newsletter` | OMEGA - Newsletter |
| `internal` | OMEGA - Internal Alerts |

Groups are matched by NAME, never by id: ASM ids are per SendGrid ACCOUNT, so sibling brands
sharing one account converge on the same groups and land the same ids. Each resolved id is
written to `marketing.campaigns.providers.sendgrid.groups.<key>` — its ONE authoritative home,
through the comment-preserving editor, so a converged brand leaves omega.json5 byte-identical.
`@omega.js/backend` reads the id there and fails loudly at send time when one is missing. A
backend group key with no name+description row here throws at the top of the operation, not at
send time. A dry run names the groups it would create and writes nothing.

## With marketing email off

- `marketing.campaigns.enabled: false` turns marketing email off, and it is the one off switch. The config check refuses `false` or `null` at any section above the unsubscribe groups ([config.md](../shared/config.md#validation)).
- Four of the nine operations still run, since account and payment email need them too: `permissions`, `domain-auth`, `link-branding` and `unsubscribe-groups`. So the seven groups are made and their ids written with marketing off.
- The other five serve marketing alone, so no sender, list, field, segment or webhook is read or written, and `OMEGA_WEBHOOK_KEY` is not minted here.
- With no `SENDGRID_API_KEY` the service skips and asks for none, before it looks at `brand.url`: `marketing.campaigns.enabled = false, and no SENDGRID_API_KEY for account email`.
  - A person who picks "Disable" on the key's ask has written this very switch, so the ask never comes back.

## Config

- `marketing.campaigns.enabled: false`: [the steps account email needs, and no other](#with-marketing-email-off).
- `brand.url`: none skips the service, and so does one on a default Pages host (`*.github.io`,
  the address an unset `brand.url` resolves to, [config.md](../shared/config.md)), with
  `brand.url is the hosting provider's default address (<host>): no domain to manage`, before the SendGrid key ask: there is no
  sender domain to authenticate.
- `marketing.campaigns.providers.sendgrid` — the vendor is a KEY under `providers`
  ([#425](https://github.com/omegajs-dev/omega/issues/425)). A brand that writes no `providers` has this one, the role's own.
  The service runs only for the provider whose row serves the `campaigns` role
  (`emailProviderForRole('campaigns')` in `@omega.js/config`), and its field and segment
  views take that row's id.
- `marketing.campaigns.providers.sendgrid.listId` — written back by `list`.
- `marketing.campaigns.providers.sendgrid.groups.<key>` — written back by `unsubscribe-groups`.
- `brand.address`: the physical mailing address CAN-SPAM requires on a sender, the brand's own
  else its company's. With neither, this ASKS for it
  ([#635](https://github.com/omegajs-dev/omega/issues/635)), five fields behind ONE gate,
  and warns only when nobody can be asked.
  - The answer is saved for every brand of the company ([company.md](company.md#where-an-answer-is-saved)). A brand with an address of its own writes it in its own config.
- `company` names whose backend the Event Webhook points at
  ([#677](https://github.com/omegajs-dev/omega/issues/677)): the RESOLVED `company.url`,
  which is this brand's own url when it names no company. `company: { webhooks: false }` is
  the one deliberate opt-out, for a shared provider ACCOUNT whose single account-level webhook
  belongs to somebody else.

**Credentials**: `SENDGRID_API_KEY`, saved in the brand's `.env` alone, since it switches mail on. `OMEGA_WEBHOOK_KEY` is OMEGA's own
and is MINTED by the setup contract rather than asked for
([#635](https://github.com/omegajs-dev/omega/issues/635)), so the webhook operation can
read it even when this service runs before the workspace one did.

## Gotchas

- **SendGrid supports ONE Event Webhook per account**, so it always targets the parent brand's
  forwarder and the parent fans events out to each brand's own `/marketing/webhook` endpoint.
  Only the consent toggles are managed — tracking toggles (open/click/delivered) are not ours
  to touch.
- **No Cloudflare token is survivable.** `domain-auth` prints the records to add by hand and
  still attempts validation, so a manual fix converges on the next run; `link-branding` prints
  the one-line manual flip (orange-cloud the `emailurl` CNAME) and warns.
- **`link-branding` writes its own CNAMEs, because on run 1 nobody else has.** The `edge`
  service builds the SendGrid record set from a LIVE domain-auth read, and a brand new brand has
  no authenticated domain until `domain-auth` creates one minutes later in the same walk — so
  edge wrote none of those records, and a branding with no CNAME behind it can never validate.
  This operation diff-syncs both link CNAMEs itself (unproxied, the only state SendGrid can
  validate) through the same writer `domain-auth` uses. Edge still stays the RECONCILER: its
  next live read sees `valid: true` and desires the record proxied, so both services agree
  ([#693](https://github.com/omegajs-dev/omega/issues/693)).
- **The senders need human input** where config has none: the address prompt is a genuine ask,
  not a wait, so a headless run legitimately warns.
- **Changing the query builder re-syncs every segment.** The generated SQL is compared against
  the live segments for staleness, so any edit to the DSL translation is a fleet-wide re-sync
  on the next run.
