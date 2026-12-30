# Email System

Unified MJML-based email rendering for transactional, marketing, and newsletter emails. All email types go through the same pipeline: **prepare → render (MJML) → deliver (SendGrid)**. No SendGrid dynamic templates (`d-xxx` IDs) — everything is rendered server-side.

## Architecture

### Pipeline Overview

```
Caller (route/transition/cron)
  → prepare.js (shared: brand, sender, signoff, content, categories, unsubscribe URL)
    → templates/index.js (resolve template by name)
      → template.build({ data, theme }) → MJML string
        → mjml-template.js (compile MJML → email-safe HTML, UTM-tag all links)
          → transactional/index.js (recipients, dedup, SendGrid Mail Send)
             OR marketing/index.js (audience, Single Send)
```

### Entry Points

| Context | API | Delivers via |
|---|---|---|
| Transactional (individual) | `ctx.email.send(options)` (or `omega.email.send(options)` outside a request) | SendGrid Mail Send |
| Marketing (campaign) | `ctx.email.sendCampaign(options)` | The provider of each role it names: `campaigns` (SendGrid Single Send), `newsletter` (Beehiiv post). With none named, `campaigns` alone |
| Newsletter (generated) | `generators/newsletter.js` → `renderNewsletter()` | Same as marketing |

### Email providers and roles

Each email-marketing provider's facts live in ONE row: `EMAIL_PROVIDERS` in `@omega.js/config` ([`packages/config/src/email-providers.js`](../../packages/config/src/email-providers.js)). Read the rows there; nothing else names a provider's role, key or fields. A row's fields mean:

- `id`: the provider (`sendgrid`, `beehiiv`), the name of its file in `libraries/email/providers/`.
- `role`: the role it serves (`campaigns` or `newsletter`), exactly one provider per role.
- `envKey`: the key that turns the role on.
- `nativeFields`: catalog fields the provider stores in its own columns, so it never takes them as custom fields (`fieldsForProvider()` leaves them out).
- `operations`: the functions the role's callers use, each exported by the provider's file.

How the rows are reached:

- `emailProvider(id)` and `emailProviderForRole(role)` answer a row, or null for an unknown id or role.
- The provider functions stay in the backend, one file per row at `libraries/email/providers/<id>.js`, gathered by the registry `libraries/email/providers/index.js` (static requires; `providerModule(id)` answers the module and throws for an id with none). `test/email/provider-registry.test.js` pins rows against files and every listed operation against the file's exports.
- Callers reach a provider through its role, never its name: `Marketing.roleProvider(role)` (`marketing/index.js`) answers the module through the registry. The marketing library and the daily prune read it this way, and the manager's campaigns and newsletter services find their row with `emailProviderForRole`.
- **`Marketing.roleOff(config, role, { env, keys })` is the one role gate**, in `marketing/roles.js`. It answers why a role is off, in the words of a log, and `null` while the role is on. `Marketing.roleOn` is on when it answers `null`.
  - In the config a role is on by `emailRoleOn(role)` of `@omega.js/config` ([the named rules](../shared/config.md#the-env-schema-srcenv-schemajs--581)): its switch is on, and its provider is picked. While it is off the answer is the line that turned it off, such as `marketing.newsletter.enabled: false` or `marketing.newsletter.providers.beehiiv: false`.
  - A role the config has on still needs its row's `envKey`. Without the key the answer is `no <envKey>`. `keys: false` asks the config alone.
  - `Marketing.rolesOff(config, roles, { env, keys })` is the same question for a whole send, in [one wording](marketing-campaigns.md#a-campaign-whose-roles-are-off). It answers `null` while one of the roles is on.
  - A role says whether its list is collected and a person can send to it. What omega sends to that list by itself has [a switch of its own](marketing-campaigns.md#what-omega-sends-by-itself).
  - A role that is off is never asked: `add()`, `sync()` and `remove()` call the other role alone, and their result has no entry for it.
- The role words are the public shape: results, `settings.providers`, `data.providers.*` and config keep `campaigns` and `newsletter`.

### Whether an address is on the lists

- `GET /omega/marketing/contacts` with an `email` answers an admin `{ success: true, contact: { email, uid, consent, campaigns, newsletter } }`. In code it is `ctx.email.find(email, { uid })`, which answers the two roles.

| Field | What it says |
|---|---|
| `uid` | the account behind the address, or `null` |
| `consent` | that account's `consent.marketing.status`, or `null` |
| `campaigns`, `newsletter` | `{ listed, status }`, or `null` for a role that is off |

- `listed` is about this brand's own list. SendGrid holds the contacts of every brand of a company together, so being known there is not enough.
- `status` is Beehiiv's own word for whether the address gets mail, and `null` for SendGrid. So an address that left the newsletter is still `listed: true` there, with `status: inactive`.
- An address with no account, listed nowhere, is a 404, `Contact not found`.
- **A service that does not answer is a 503, never "not listed".**
- A removal whose look-up failed answers `success: false` for that service, and nothing is deleted there.
- A plain test run asks no service: both roles are `null`.

### Shared Preparation (`prepare.js`)

Both transactional and marketing paths share the same preparation layer:

| Function | Purpose |
|---|---|
| `resolveBrand(omega)` | Clones brand config, sanitizes images (SVG→PNG via CDN naming) |
| `resolveSender({ sender, from, group }, brand, brandDomain, omega)` | Resolves sender from/display-name by category key (through `senderFrom`), and the ASM group id from config (`marketing.campaigns.providers.sendgrid.groups.<key>`); see [Unsubscribe groups](#unsubscribe-groups) |
| `renderContent({ content, html, trusted })` | Markdown→HTML via markdown-it, its links with no `utm_` value yet. Raw HTML in `content` is DISABLED unless `trusted` is set: see [Content trust](#content-trust) |
| `resolveSignoff(signoff)` | The caller's signoff, passed through untouched; none is the team signoff (`{ type: 'team' }`). Nothing is filled from config |
| `buildCategories(type, brandId, extra)` | Builds categories array: `['transactional', brandId, ...extra]` |
| `buildUnsubscribeUrl({ email, groupId, template, websiteUrl, env })` | HMAC-signed one-click unsubscribe URL |
| `buildTemplateData({ brand, subject, ... })` | Deep-merges system defaults with caller data into the template data tree |
| `render({ brand, template, data, utm })` | Compiles MJML template to email-safe HTML via `renderEmail()`, its links tagged with `utm`, what [`mailUtm()`](#utm-auto-tagging) answered |
| `normalizeSendAt(sendAt)` | The one reader of a send time, for transactional mail, campaigns and `sendCampaign`: unix seconds, milliseconds (a number or digit string past 2100) or an ISO 8601 string, one with no offset read as UTC. Empty, `'now'` or 0 answers null: send now. Any other string throws a coded 400 naming it, never a guessed date, and nothing is sent |

### Identity is config, or it is an error

Nothing in the email path carries a built-in human or company identity. Every name, logo and audit address comes from the merged config, and a missing one **fails loudly instead of falling back**: a silent default would sign a brand's mail as someone else.

| Surface | Config key | Missing behavior |
|---|---|---|
| Email footer parent entity | `company.name` (RESOLVED from `company: { id }`, [#677](https://github.com/omegajs-dev/omega/issues/677)) | Falls back to `brand.name`, and a brand with no company resolves to its own name anyway |
| Email footer parent wordmark | `company.images.wordmark` (RESOLVED from the parent's own `brand.images.wordmark`) | The wordmark block is **omitted**: never another company's logo |
| The brand's own address | `brand.contact.email` | Every send throws 400, `Missing brand.contact.email in config/omega.json5`, and a campaign ends `failed` |
| Audit BCCs, on every send that does not say `copy: false` | `brand.contact.carbonCopy` (`[{ email, name }]`) | No BCCs. A listed entry missing `email` throws 400 |

- A send is copied unless it says `copy: false`, whether it comes from `ctx.email.send()`, `POST /admin/emails` or the `send_email` tool.
- A copied send also CCs the brand's own `brand.contact.email`: that is the brand copying itself and needs no extra config.

No config names a person. Every send signs off as the brand's team ("The {Brand} Team") unless its caller passes its own `data.signoff`: a `personal` one carries its own `name`, `image`, `url` and `urlText`, and passes through untouched. The signup welcome, discount-nudge and checkup emails speak as the brand's team and sign off as it.

### Content trust

Email bodies arrive from two very different places, so `renderContent()` has two lanes and the SAFE one is the default:

| Lane | Who uses it | markdown-it |
|---|---|---|
| **Untrusted** (default) | AI-authored campaign/newsletter bodies, user-submitted fields, anything arriving over a route or the MCP `send_email`/`create_campaign` tools | `html: false` — smuggled `<script>`/`<img onerror>` renders as inert text |
| **Trusted** (`trustedContent: true` on the send settings) | First-party callers that hand-build markup: the dispute alert (`events/firestore/payments-disputes/send-dispute-email.js`) and the newsletter report email (`generators/newsletter.js`) | `html: true` |

- **A name a person wrote goes into a mail through `mailName()`, and any other words of theirs through `escapeMarkdown()`** (`constants.js`), such as the reason of a data request. Markdown has links of its own, on both lanes, and the address may be somebody else's.

Rules for the trusted lane:

- A caller may set `trustedContent: true` ONLY for markup it authored itself — and only an INTERNAL caller may set it at all, see [Internal-only send fields](#internal-only-send-fields).
- Every third-party or AI-authored value interpolated into that markup must go through `escapeHtml()` (`constants.js`) first — otherwise the trusted lane becomes an injection lane. Both current trusted callers do this for their webhook/AI values.
- Every URL interpolated into an `href` must go through `safeUrl()` (`constants.js`), not `escapeHtml()` — see [Link schemes](#link-schemes).
- `data.content.html` is a raw-HTML passthrough by declaration — INTERNAL callers only, see [Internal-only send fields](#internal-only-send-fields).

Newsletter template rendering (`generators/lib/templates/newsletter-shared.js`) is independently `html: false` — those bodies are always AI-authored — and escapes every AI field it interpolates via the shared `escapeHtml()`.

### Internal-only send fields

Four send/campaign fields hand the renderer raw HTML, or the trust to render it. Each is a real first-party lane AND a complete bypass of the escaped one, so first-party callers keep all four and **no caller arriving over the API may set any of them**. Ian's call on [#90](https://github.com/omegajs-dev/omega/issues/90), extended to `html` on [#125](https://github.com/omegajs-dev/omega/issues/125).

| Field | What it does | Its internal user |
|---|---|---|
| `data.content.html` | Skips markdown — the body lands in the inbox as live markup | Pre-rendered first-party bodies |
| `html` (top level) | Replaces the rendered MJML document outright (`transactional/index.js` build) | Callers that hand over a complete document |
| `contentHtml` (top level) | Same, on the campaign lane — read AHEAD of the escaped renderer (`marketing/index.js`), and it persists into the stored campaign doc that cron sends later | `generators/newsletter.js` |
| `trustedContent` | Flips the body renderer to `html: true` (raw HTML *and* `javascript:` hrefs survive) | The dispute alert + the newsletter report email |

| Lane | All four fields |
|---|---|
| Internal callers (generators, transition handlers, cron, auth hooks) | Accepted — unchanged |
| `POST /admin/emails` (the surface behind the MCP `send_email` tool) | **Blocked** — the route schema strips them (belt); the guard 400s any that slip past (braces) |
| `POST` / `PUT /marketing/campaigns` (the MCP `create_campaign` / `update_campaign` tools) | **Blocked** — same belt-and-braces pair |

The check is one shared helper over one field table: `prepare.internalOnlyFieldFault(settings)` returns a coded-400 permanent fault (naming the offending field and the rule) when the caller's settings carry any of them, else null. In practice the route schemas strip these keys first, so over HTTP the guard is the braces behind that belt — it fires only for a lane whose schema misses a field. Every caller-facing email lane runs its resolved settings through it BEFORE handing them to the library — and, on the campaign routes, before `buildCampaignDoc()`, which blacklists doc-level fields rather than allowlisting and would otherwise persist whatever the caller sent. An external lane added later must do the same. Rejection is on the FIELD's presence, not its contents: an external caller has no legitimate reason to send any of these keys at all, and the rejection is logged by field name (never the payload).

Three of the four (`html`, `contentHtml`, `trustedContent`) are also undeclared on the route schemas, and a zod object strips unknown keys — that strip is the belt, this guard the braces, and it is the guard that holds the moment a schema gains the field or a consumer route forwards raw settings. `data.content.html` has no belt: `data` is a schema passthrough, so the guard is its only stop.

`html` was a declared field on the `POST /admin/emails` schema and a documented MCP `send_email` parameter until [#125](https://github.com/omegajs-dev/omega/issues/125); Ian ruled the admin/MCP lane matches the API lane exactly, so both the schema field and the tool parameter are gone and the guard covers it like the rest.

Markdown in `data.content.message` is the external caller's lane, and it renders through the untrusted (escaped) renderer.

### Link schemes

An `href` is not made safe by `escapeHtml()` — `javascript:alert(1)` survives escaping intact, and third-party or AI-authored URLs (a dispute alert's `stripeUrl`, a newsletter source's `url`, an AI-written CTA) land in exactly that position. Every URL interpolated into an href goes through `safeUrl()` (`constants.js`) instead:

- **Allowed**: `http:`, `https:`, `mailto:`, and relative/anchor values (no scheme — they cannot carry script). The kept value is still `escapeHtml()`d, which also closes attribute-breakout via a quote in the URL.
- **Dropped**: everything else (`javascript:`, `data:`, `vbscript:`, `file:`), including the obfuscated forms clients still execute — whitespace, control characters, and zero-width/format characters inside the scheme (`java<TAB>script:`, `java<ZWSP>script:`) are all stripped before the scheme is matched. The href comes back empty — the link goes dead — and the drop is logged. It does not throw: one bad URL inside a webhook or AI payload must not take down the whole alert email.

Markdown LINKS need no extra guard — markdown-it's own `validateLink` blocks these schemes in `[text](url)` syntax on both lanes. It is not a guard on the trusted lane's raw HTML: an `<a href="javascript:...">` written directly into a `trustedContent` body is markup, not markdown link syntax, so `validateLink` never sees it. That anchor is the caller's responsibility — hence the `safeUrl()` rule above, and hence `trustedContent` being internal-only.

### Transactional Pipeline (`transactional/index.js`)

Steps inside `build()`:

1. **Brand + sender** — `prepare.resolveBrand()` + `prepare.resolveSender()`
2. **Recipients** — normalize to `{ email, name }`, UID lookup from Firestore, dedup across to/cc/bcc
3. **Content** — `prepare.renderContent()` (markdown→HTML if needed)
4. **Template data** — `prepare.buildTemplateData()` merges brand/signoff/email/categories with caller data
5. **Render** — `prepare.render()` → MJML template → compiled HTML → UTM-tag all links
6. **Assemble** — SendGrid Mail Send object with `content: [{ type: 'text/html', value: html }]`

- After `build()`, `send()` delivers via SendGrid, handles scheduled sends (>71h → queue), and ends once the record in `emails/{messageId}` is written. A queue write that fails is a send that failed.
- **A sent mail and a waiting one belong to a person** as [every document](firestore.md#the-fields-every-document-shares) does: `owner` is the account a mail goes to alone. It is `null` for a mail to several, or to an address alone. `metadata.created` is when the record was made.
- **The record of a sent mail names no blind copy.** `request` holds the mail as it went out, without its `bcc`. So [the copy of their data](personal-data.md#the-copy) shows a person no address the mail itself hid from them.
- **`record: false` sends a mail that leaves no copy in `emails`.** It is for a mail that names a person and belongs to nobody there, since such a copy would outlive [their account](personal-data.md#the-deletion). omega's own are the confirmation of a deleted account and the brand's mails about a dispute and a recovered payment. The brand has each in its mailbox.
- **When the lookup of one reader fails, a direct send ends with a 503 and nobody gets the mail.** A reader whose account is gone or has no address is left out, with a warning.
- What SendGrid says of a refused mail is filtered before it is printed or thrown, since it can quote the address it refused.
- **Its log line names nobody**: `to=uid:<id>` for a user, `to=2 addresses` for the rest, and never the subject, which can open with a name. The address is in a `debug` line ([logging.md](../shared/logging.md#pii-and-secrets)).

### Queued emails (`cron/frequent/email-queue.js`)

- The frequent cron sends each `emails-queue` email that is now inside the 71-hour window back through `send()`.
- **The queue keeps an account by its uid alone**, whatever the caller handed over. The mailer looks it up when the mail is due, so the mail goes to the address the account has then.
- An account that is gone gets no mail. A mail with no reader left is dropped, with one log line.
- Each email is claimed in a transaction that writes `sendStartedAt` (a UNIX second), then sent, then removed, so an email whose removal never landed is never sent again.
- A failed send clears the claim and counts a retry: a 4xx is dropped at once, anything else, a failed lookup of a reader too, is retried up to `MAX_RETRIES` (5). A failed removal is logged and never counts as a failed send.
- An email found already claimed is skipped while the claim is under `PROCESSING_LEASE_SECONDS` (30 min, shared with the campaigns cron) old. Past that it is dropped, and a `ctx.error` line names its id and says it may have gone out.
- When the campaigns cron and the admin route store a campaign's send: [marketing-campaigns.md § Claim/Lease Lifecycle](marketing-campaigns.md#claimlease-lifecycle).

### Marketing Pipeline (`marketing/index.js`)

`sendCampaign()` reads each role's two legs from one table (`ROLE_LEGS`): it builds every role's audience first (`campaignsAudience()`, `newsletterAudience()`), then dispatches each role's sender: `sendCampaignsEmail()` follows the same prepare → render → deliver pattern, and `sendNewsletterPost()` creates one post. Content comes from `data.content.message` (markdown), the same location as transactional callers. Key difference: audience targeting uses brand-scoped dynamic segments, and a segment key or an audience that resolves to nothing fails the campaign before anything is sent (see [marketing-campaigns.md](marketing-campaigns.md#segments-ssot)).

### Recurring campaigns (`recurring-campaigns.js`)

- omega's own recurring campaigns have their one definition here, `recurringCampaigns()`. The frequent cron makes them through `ensureRecurringCampaigns()`, each only while its switch is on (`recurringOff()`).
- The switches, the ids, the enforced fields and the schedule are in [marketing-campaigns.md](marketing-campaigns.md#the-built-in-recurring-campaigns).
- When the cron stores a campaign's end state: [marketing-campaigns.md § Claim/Lease Lifecycle](marketing-campaigns.md#claimlease-lifecycle).

### Email Validation Pipeline (`validation.js`)

All marketing contact operations (`add`, `sync`) pass through `validate()` before reaching providers. Checks run in order; the first failure short-circuits. (The library consent gate runs even earlier — a user with `consent.marketing.status === 'revoked'` returns `{ blocked: 'consent', email }` before validation; see [consent.md](consent.md#email-library-consent-gate).)

| # | Check | What it catches | Cost | Default |
|---|---|---|---|---|
| 1 | `format` | Regex: must have `@`, domain, no spaces | Free | Yes |
| 2 | `disposable` | ~7k known disposable domains (vendor list + custom additions) | Free | Yes |
| 3 | `corporate` | Social/corporate domains (instagram.com, facebook.com, etc.) | Free | Yes |
| 4 | `localPart` | Junk local parts (test, noreply, all-numeric, `_test.*`) | Free | Yes |
| 5 | `typo` | Common domain misspellings via prefix match (`gamil.`, `gmai.`, `aol.con`, `gmail.cok`, etc.) | Free | Yes |
| 6 | `dns` | No MX record, null MX (RFC 7505), loopback MX, domain not found | Free | Opt-in |
| 7 | `mailbox` | SMTP mailbox verification via NeverBounce or ZeroBounce | Paid | Opt-in |

- **`DEFAULT_CHECKS`** = checks 1–5 (all free, run on every `mailer.add()`/`mailer.sync()` call)
- **`ALL_CHECKS`** = checks 1–7 (used at signup to include paid mailbox verification)
- The `dns` check is opt-in (not in DEFAULT_CHECKS) because it's async/slower — include it for bulk validation
- The `dns` check blocks only on an answer (`ENOTFOUND`, `ENODATA`, null or loopback MX): a DNS server failure (`ESERVFAIL`) or a network error skips it and never blocks
- The `typo` check uses prefix matching (`"gamil."` catches `gamil.com`, `gamil.con`, `gamil.co`) — see `data/typo-domains.js`
- Custom disposable domains go in `data/custom-disposable-domains.json` (not the vendor list)
- Run `npm test -- test/email/validation/case-corpus.test.js` in `packages/backend` to verify all checks against the address corpus

### The disposable-domain dataset: seed + refresh cache

The vendor list is a committed **seed** plus a gitignored **refresh cache**, owned by `libraries/email/disposable-domains.js`. A refresh can never dirty the git tree.

| | Path | Written by |
|---|---|---|
| Seed (committed) | `src/omega/libraries/email/data/disposable-domains.json` | `node scripts/promote-disposable-domains.js`, nothing else, ever |
| Cache (gitignored) | `.cache/email/disposable-domains.json` | `node scripts/update-disposable-domains.js` (also the `npm prepare` before-hook) |

`load()` reads the cache when it is present and parseable, else the seed — so an offline clone, a CI box with no network, and a deployed function (which ships the seed and no cache) all resolve the same committed baseline.

**To advance the committed baseline**: `node scripts/update-disposable-domains.js` to refresh the cache, then `node scripts/promote-disposable-domains.js` to copy it over the seed, then review and commit the diff.

## Data Contract

The template receives one `data` object with a clear separation of concerns:

- **`data.content`** — template-specific payload. **Callers provide this.** What goes inside depends on the template.
- **`data.signoff`** — shared across templates. **Callers provide this** (defaults to team if omitted).
- **`data.brand`** / **`data.email`** / **`data.personalization`** — **system-injected by `prepare.js`**. Callers never touch these.

`trustedContent: true` (a top-level send setting, not part of `data`) opts the body out of HTML escaping — first-party markup only, see [Content trust](#content-trust).

Every caller — transactional, marketing, transition handler — passes data the same way:

```js
await email.send({
  template: 'card',
  subject: 'Welcome!',
  to: 'user@example.com',
  sender: 'hello',
  categories: ['account/welcome'],
  data: {
    content: { title: 'Welcome!', message: '# Hello!\n\nMarkdown here.' },
  },
});
```

### Per-template `data.content` shapes

| Template | `data.content` fields |
|---|---|
| **card** | `{ title, message, button: { text, url } }` |
| **plain** | `{ greeting, message, link: { url, text }, signoff }` |
| **order** | `{ event, id, type, unified, _computed, provider }` |
| **feedback** | (none — self-contained) |

Marketing campaigns add `discountCode` to `data.content`:
```js
data: {
  content: {
    title: 'Summer Sale!',
    message: 'Markdown with **{discount.code}**...',
    button: { text: 'Upgrade Now →', url: '{brand.url}/pricing' },
    discountCode: 'SUMMER15',
  },
}
```

- The names in braces (`{brand.name}`, `{discount.code}`, `{holiday.name}` and the like) are filled in over the whole settings object before rendering, by `resolveTemplateVars()` in `libraries/email/template-vars.js`. The newsletter generator fills in its links' names the same way.

## Template System

### Template Registry (`templates/index.js`)

Two registries, two resolve functions:

```js
resolveEmailTemplate('card')         // → card | plain | order | feedback
resolveNewsletterTemplate('clean')   // → clean | editorial | field-report
```

No aliases. Callers use direct template names, and a send that names none renders `card`. An unknown name never renders as another template: `resolveEmailTemplate` throws a 400 naming the four, and `resolveNewsletterTemplate` throws naming its three.

### Template Builder Signature

Every email template exports `{ build, meta }`:

```js
function build({ data, theme, templateName }) {
  return '<mjml>...</mjml>';
}
const meta = { name: 'card', description: '...' };
module.exports = { build, meta };
```

### Composable Base Blocks (`base.js`)

`card`, `order` and `feedback` compose from shared building blocks. `skeleton()` is required; everything else is opt-in. `plain` writes a bare MJML document of its own.

| Block | Purpose | Used by |
|---|---|---|
| `skeleton(opts, content)` | Required wrapper. `<mjml>` + `<mj-head>` (title, preview, styles, and from `opts.theme` the look of every button and the color of every link) + `<mj-body>` + hidden ASM tags + hidden category tags | card, order, feedback |
| `logo(brand, theme)` | Centered brandmark image (or fallback text) | card, order, feedback |
| `cardWrapper(content)` | White card with border + 16px rounded corners | card, order, feedback |
| `signoff(data, theme)` | Team ("The Brand Team") or personal (headshot + name + link) | card, order |
| `button(btn)` | CTA button, in the look `skeleton()` gives every button | card |
| `footer(brand, email)` | ITW wordmark, footer text, links (account/terms/privacy/unsub), copyright, address | card, order, feedback |

### Hidden Tags (inside `skeleton()`)

Every email includes hidden elements that SendGrid and email clients process but users don't see:

- **ASM tags**: `<%asm_group_unsubscribe_raw_url%>` + `<%asm_preferences_raw_url%>` — suppress SendGrid's auto-inserted unsubscribe text
- **Category tags**: `category=transactional`, `category=order/confirmation`, etc.: used for email sorting/filtering

### The colors of an email

- **Every email takes its button, its links and its accents from `brand.color`**, by the one helper [the newsletter](marketing-campaigns.md#the-newsletters-colors) uses, `emailTheme({ brand })` in `lib/email-theme.js`.

| Part of the mail | Its color |
|---|---|
| the button | the brand's color itself |
| the words on the button | dark or white, whichever reads better on it |
| links, the brand's name at the top when it has no logo picture, the link under a person's signature | the brand's color, or its darker shade when it is too pale to read |

- The color is the one the config answers: the brand's own, else its company's, else omega's `#5B5BFF`. A `brand.color` that is no hex color gets omega's too.
  - `targets.backend.brand.color` gives a brand's mails a color of their own.
  - A color written in `marketing.newsletter.content.theme` colors the newsletter alone, and a caller's `data.brand` colors nothing.
- **Money off and money back stay green**, `#16a34a`, whatever the brand's color: the free trial line, the promo code line and the amount refunded. The grays of text, small print and footer links stay too.
- A link takes its color from the mail's style sheet, so a mail app that ignores style sheets shows its own blue. The one link `plain` adds itself carries its color in the tag.
- Mails omega does not draw keep their own look: Firebase's password reset, a complete page a caller hands over as `html`, and a hand-written campaign sent through Beehiiv, which is posted as text.

### Email Templates

#### `card` (default)

The workhorse. White card on gray background with logo, title, markdown body, optional CTA button, signoff, and full footer. Used for: welcome emails, account notifications, data requests, general transactional, marketing campaigns.

#### `plain`

Looks like a regular email from a person. No logo, no card, no button: only its links take [the brand's color](#the-colors-of-an-email). Full-width (`<mj-body width="100%">`). Just message + signoff + minimal gray footer with unsubscribe link. Used for: personal outreach, plain notifications.

#### `order`

Handles ALL 9 order event types in one template. Event from `data.content.event`. Componentized into sections:

| Section | Purpose |
|---|---|
| `_header()` | Emoji + title + subtitle per event type |
| `_summary()` | Product/price/discount/total table (only for `SUMMARY_EVENTS`) |
| `_details()` | Date, provider, frequency, account email |
| `_explanation()` | Conditional paragraphs: trial notice, promo code, cancellation reason, etc. |
| `_ctaButton()` | CTA pointing to dashboard/billing/pricing depending on event. The cart reminder's opens the checkout with the cart's product and term |
| `_helpText()` | "Questions? Contact support" |

**Event types:**

| Event | Fired by | Emoji |
|---|---|---|
| `confirmation` | new-subscription, purchase-completed | :tada: |
| `payment-failed` | payment-failed transition | :warning: |
| `payment-recovered` | payment-recovered transition | :white_check_mark: |
| `cancellation-requested` | cancellation-requested transition | :wave: |
| `cancelled` | subscription-cancelled transition | :x: |
| `plan-changed` | plan-changed transition | :arrows_counterclockwise: |
| `refunded` | payment-refunded transition | :moneybag: |
| `trial-ending` | (future) trial-ending cron | :hourglass: |
| `abandoned-cart` | abandoned-carts cron | :shopping_cart: |

#### `feedback`

Rating faces (dislike/neutral/like/love) with gift card incentive. Four clickable faces linking to a feedback URL with a `rating` query param — unicode glyphs, not hosted images, so the mail fetches nothing from a third-party CDN. Invisible placeholder labels on empty cells for vertical alignment. Used by the signup post-onboarding feedback email.

### Newsletter Templates

Newsletter templates are separate from email templates — different input shape, different registry. See [marketing-campaigns.md](marketing-campaigns.md) for the full newsletter system.

| Template | Style |
|---|---|
| `clean` | Simple, minimal |
| `editorial` | Full-width hero sections, editorial tone |
| `field-report` | Structured dispatch format |

## UTM Auto-Tagging

- **Every `http` and `https` link of every mail gets `utm_` values by itself**, whoever's site it leads to. So a brand, a partner and a sponsor each see which mail a visit came from.
- One config section, `utm`, changes them, for every mail or for one kind of mail. Nothing in it has to be written.
- In `utm.js`, `mailUtm()` works out the values of a mail and `tagLinks()` puts them on its links.

### The `utm` section

```json5
marketing: {
  utm: { utm_source: 'acme_mail' },                              // every mail
  newsletter: { utm: { utm_campaign: 'digest_{date.month}' } },  // the newsletter alone
  transactional: { utm: false },                                 // none in account mails and receipts
},
```

- It has one shape at each of its four places:

| Where | The mails |
|---|---|
| `marketing.utm` | every mail |
| `marketing.transactional.utm` | a mail to one person or to the brand's own team: account mails, receipts, reminders, alerts, the feedback mail, and what an admin or your own code sends |
| `marketing.campaigns.utm` | a campaign through SendGrid |
| `marketing.newsletter.utm` | what goes out through Beehiiv, and a newsletter's two copies for pasting by hand |

- Its keys, with the defaults that stand at `marketing.utm` alone:

| Key | Default |
|---|---|
| `enabled` | `true` |
| `utm_source` | `{brand.id}` |
| `utm_medium` | `email` |
| `utm_campaign` | `{mail.name}` |
| `utm_content` | `{mail.type}` |
| `utm_term` | none |

- **A value is a fixed text, names in braces, or both.** It is written in small letters, digits and underscores, so `Acme Mail` arrives as `acme_mail`. `null` at a key leaves that value off the links.

| Name | What it gives |
|---|---|
| `{mail.name}` | the name of a campaign or a newsletter. For any other mail its first category, such as `account_welcome`, else its sender, else its template |
| `{mail.type}` | `transactional`, `marketing` (a campaign) or `newsletter` |
| `{brand.id}`, `{brand.name}` | the brand's |
| `{date.month}`, `{date.year}`, `{season.name}`, `{holiday.name}` | [as in a campaign](marketing-campaigns.md#template-variables), in UTC |

- No name gives anything of the reader, so no address gets into a link.
- The config check refuses any other key, any other name, a value that is no text, and `utm: true`.
- It refuses `marketing.transactional: false` too, which would read as turning those mails off.

### Which value a link gets

For each value on its own, the first of these places that has one:

1. the link itself;
2. the campaign's own `settings.utm`, or the `utm` a call to `ctx.email.send()` passes. `POST /admin/emails` takes none;
3. the config for that kind of mail;
4. the config for every mail;
5. omega's default.

- Each config value is the brand's own, else its company's. The kind's is laid over the one for every mail after that.
- So a company's value for one kind wins over its brand's value for every mail. The brand then writes its own for that kind.
- One campaign through SendGrid and Beehiiv is two kinds of mail, so each can carry values of its own.

### Turning them off

- `utm: false` is short for `utm: { enabled: false }`, at each of the four places.
- With every mail off, `utm: { enabled: true }` at one kind turns that kind on, with omega's defaults.
- `utm: null` takes back what the company wrote at that place.
- A call to `ctx.email.send()` says `utm: false` for its one mail.
- While the config has the values off, a campaign's or a call's own `utm` adds none either.

### What a link keeps

- **A mail is tagged once, whole, right before it leaves**: its text, its buttons and its footer. So is a complete page (`html`) or a finished body (`contentHtml`) your code hands over.
- **A link is read as a browser reads it**, `&amp;` as `&`, and written back in HTML's codes. So every value a link carries arrives under its own name.
- **A value the link has already stays.** A link that has every value already is not touched.
- A `mailto:` link is left as it is. So is an address that holds a mail service's own mark, SendGrid's `<%...%>` or Beehiiv's `{{...}}`, since the service fills it in later.
- **A signed link breaks.** The address of a file at Amazon or Google can carry a code made from the whole address. An added value makes the other side refuse it. Send that mail with `utm: false`.
- In a newsletter's markdown copy (`tagMarkdownLinks()`) an address standing by itself becomes a link that shows it as it was. A picture's address stays.
- A Beehiiv post whose links omega tagged says `utm_params_enabled: false`, so Beehiiv adds none of its own. With omega's values off the field is left out, and Beehiiv's own setting holds.
- Mails omega does not make carry none of omega's values: Firebase's password reset, and what Beehiiv sends by itself.

## Transition Handler Email Convention

- Every order mail goes through one helper, `sendOrderEmail()` in `transitions/send-email.js`, with `template: 'order'` and `data.content`. The payment transitions call it, and so does the cron of the [abandoned cart reminders](payment-system.md#abandoned-cart-reminders), which sends as `marketing` and with no copy to the brand:

```js
// In transitions/subscription/new-subscription.js:
return sendOrderEmail({
  template: 'order',
  subject: 'Your order #...',
  categories: ['order/confirmation'],
  data: {
    content: { event: 'confirmation', ...order, _computed: { ... } },
  },
});
```

- It rejects when the send fails. The dispatch logs that, and the payment stands.
- Its caller waits for it, since a function that has ended may send nothing more.

The order template reads `data.content` for all rendering decisions. The single `order.js` handles every event, with no template file per event.

- **The money in `_computed` is finished text with its sign**, `$9.99`: `totalToday`, `firstChargeAmount`, `promoAmount`, `promoSavings` and `refundAmount`. `unified.payment` holds [the whole number and its currency](payment-system.md#what-each-record-holds), and the template writes that one.
- Every sum is in the currency of the order the mail is about, whatever the brand sells in by now.
- A receipt for a thing bought once names what was paid, the code taken off.
- A refund mail names no sum when the payment service names none.

### Personalization

Recipient display name in Gmail comes from the `to` field: `{ email: 'user@example.com', name: 'Taylor Trial' }`. In the email body, templates use `data.personalization.name` for greetings like "Hey Taylor".

- Names are resolved during recipient normalization in the transactional pipeline, from the user's `personal.name.first`.
- The name on the record is used when it is one: letters and marks of any language, spaces, apostrophes, hyphens and the dots of initials, up to 40 characters. With anything else the mail greets as it greets a person with no name.

## The mails of a new account

- Each is a part of [the sign-up's slow work](auth-hooks.md#the-steps-of-a-sign-up), in `libraries/signup/mails.js`. They go out once the person has agreed to the terms:

| Mail | When |
|---|---|
| Welcome | At once. It carries the button "Confirm your address" while the address is not confirmed |
| A code in exchange for a reply | After 24 hours |
| How it is going | After 5 days |
| Feedback | After 10 days |

- **A mail is marked before it is sent**, and the mark is taken back when the send fails. A run that dies in between costs one mail and never sends a second one.
- **With no `SENDGRID_API_KEY` the mails are skipped** and marked done, with one log line each. A provider that is there and refuses is a failure, and is tried again.
- **Confirming an address** is one flow behind two buttons (`libraries/confirm-address.js`): the welcome mail's, and the account page's, which asks `POST /omega/user/confirm-address`.
  - The link is Firebase's own and leads back to the account page. omega never marks an address confirmed itself.
  - A confirmed address gets no mail, and the route takes 5 tries in a counting period.

## Sender Categories

Defined in `constants.js` → `SENDERS`. Each category auto-resolves a from address, display name, and unsubscribe-group KEY:

| Category | From | Display Name | Group key |
|---|---|---|---|
| `orders` | `orders@{domain}` | {Brand} Orders | `orders` |
| `hello` | `hello@{domain}` | {Brand} | `hello` |
| `account` | `account@{domain}` | {Brand} Account | `account` |
| `marketing` | `offers@{domain}` | {Brand} | `marketing` |
| `security` | `security@{domain}` | {Brand} Security | `security` |
| `newsletter` | `newsletter@{domain}` | {Brand} | `newsletter` |
| `internal` | `alerts@{domain}` | {Brand} Alerts | `internal` |

- `senderFrom(key, { brandName, domain })` in `constants.js` is the one place a row becomes a from address and name (`{ email, name }`, null for an unknown key); `prepare.resolveSender()` calls it.
- The manager's campaigns service calls the same function to make one verified SendGrid sender per row, so a campaign can send from any category ([manager/campaigns.md](../manager/campaigns.md)).

## Unsubscribe groups

A SendGrid unsubscribe (ASM) group id belongs to the SendGrid ACCOUNT that created
it, so ids are never code. `constants.js` carries `GROUP_KEYS` — the seven keys
above — and nothing else; the id of each lives in the brand's own config at
`marketing.campaigns.providers.sendgrid.groups.<key>`
([#649](https://github.com/omegajs-dev/omega/issues/649)).

- The manager's campaigns service provisions the groups (matched by NAME, so
  sibling brands on one account converge on the same ids) and writes each id back
  into `config/omega.json5`. Nothing here creates them.
- `prepare.resolveSender()` reads the id at build time. A missing one throws a
  coded-400 naming the config path: it means the manage walk never ran, and
  sending anyway would attach a group from somebody else's account.
- **Turning marketing email off never takes a group away.** With `marketing.campaigns.enabled: false` the ids stay in the config, and `omega manage` still makes the groups ([manager/campaigns.md](../manager/campaigns.md#with-marketing-email-off)).
  - `false` or `null` at a section above the ids would drop them, so the config check refuses it ([config.md](../shared/config.md#validation)).
- A caller may pass `group:` explicitly — a KEY resolves through config, a raw
  numeric id is used as-is.

## Testing

### The testing-mode capture (the SendGrid stand-in)

Outside extended mode, `Transactional.send()` **records** the email instead of delivering it and returns `{ status: 'captured' }` ([#774](https://github.com/omegajs-dev/omega/issues/774)). The seam sits past `build()` (after the brand, the recipients, the template data and the MJML render, before SendGrid is even required), so a broken template or a config hole fails a test rather than reaching production, and the audit trail and the `admin/emails` analytics event (both facts about a DELIVERY) are not written.

**The gate is the library's, not the caller's.** `isCapturing(ctx)` (`src/omega/libraries/capture-gate.js`) is the one gate, true on a testing run without `--extended`, read from the instance's [env object](index.md#the-env-object):

- Asked by the libraries: the mailer, the push library ([test-framework.md](test-framework.md#push-notifications-are-captured-too)), the marketing library's `add`/`sync`/`remove`, the newsletter generator and the blog auto-publisher.
- Asked by a handler for its own outside work: the sign-up's mailing lists and its mails, the marketing contact, email-preferences and webhook routes, and the payment transition handlers.
- Do not add an `isTesting()` check around a new `send()` call: the seam already covers it.
- Not covered: a send scheduled past `SEND_AT_LIMIT` is queued to `emails-queue` before the seam is reached (assert it there), and extended mode still sends real mail.
- Stricter: four steps ask `ctx.isTesting()`, so extended mode holds them back too:
  - publishing an AI-written article, which is still written ([ghostii.md](ghostii.md#architecture));
  - uploading a newsletter's files, which are still made ([marketing-campaigns.md](marketing-campaigns.md#asset-hosting-production-cron-flow));
  - sending a SendGrid campaign to its audience: it goes to one made-up address, so to nobody ([test mode](marketing-campaigns.md#test-mode));
  - the monthly prune, which does nothing ([contact pruning](marketing-campaigns.md#contact-pruning)).

**The store is a file:** `<projectDir>/.temp/test-emails-<hub port>.jsonl`, one JSON record per line, [one for each local stack](test-framework.md#two-runs-at-once). A file rather than a `_test/emails` Firestore collection because a test drives the mailer from three places and only a file serves all three: the emulator's function worker (another process from the test runner, so an in-memory array is impossible), the test-runner process itself, and a plain-node case with no emulator and therefore no Firestore to read. It also needs no rules, no index and no cleanup lane, and `.temp/` is already gitignored. Cross-process appends stay atomic by keeping every record under `PIPE_BUF` (the summary absorbs the trim).

**The helpers are test-only** (`src/test/utils/email-capture.js`, never a framework export, exactly like `test-mode-file.js`):

```javascript
const capture = require('../../dist/test/utils/email-capture.js');

capture.clearCaptured(omega);                // before the act
await http.as('signup-emails').post('omega/user/activity', { consent });
// The job of the sign-up sends them: wait until users-signups/{uid} reads `completed`
capture.readCaptured(omega);                 // [{ to, template, subject, summary, sendAt }]
```

The record's `summary` is the rendered body reduced to visible text, where a test finds the product name a receipt exists to state. The field table, and what the capture is not: [test-framework.md](test-framework.md#testing-mode-email-capture--how-a-test-reads-what-was-sent).

All email tests live under `test/email/`, mirroring the source at `src/omega/libraries/email/`:

| Test file | What it tests | Extended? |
|---|---|---|
| `content/templates.test.js` | MJML rendering for card/plain/order/feedback | No |
| `content/link-values.test.js` | [The values of every link](#utm-auto-tagging) in a finished mail and newsletter: the brand's own, the `utm_` ones, the names in braces | No |
| `content/utm-config.test.js` | [The `utm` section](#the-utm-section): every kind of mail, whose value wins, the off switches, a Beehiiv post and the markdown copy | No |
| `content/brand-color.test.js` | The color of every email's button, links and brand name, from `brand.color` or omega's own | No |
| `transactional/testing-capture.test.js` | The [testing-mode capture](#the-testing-mode-capture-the-sendgrid-stand-in): the gate, the store, the summary, the mailer's seam | No |
| `transactional/library.test.js` | Transactional email building (assertions on output shape) | No |
| `validation/rules.test.js` | Email format/disposable/corporate/local-part/typo/dns checks | No |
| `transactional/send.test.js` | Single transactional email send via SendGrid | Yes |
| `campaigns/send.test.js` | One real campaign through SendGrid, and [the clear](test-framework.md#a-live-campaign) that leaves nothing of it there. The clear's own cases run on the harness's fake | Only its two live cases |
| `campaigns/test-address.test.js` | [Where a test campaign goes](marketing-campaigns.md#test-mode), at SendGrid and at Beehiiv, on a testing run and off it | No |
| `campaigns/provider-off.test.js` | A due campaign or newsletter [whose roles or whose own switch are off](marketing-campaigns.md#a-campaign-whose-roles-are-off), and one with no key | No |
| `transactional/feedback-and-plain-send.test.js` | Feedback + plain template visual test sends | Yes |
| `newsletter/templates.test.js` | Newsletter MJML rendering | No |
| `newsletter/theme.test.js` | [The newsletter's colors](marketing-campaigns.md#the-newsletters-colors), in its pictures, links and button | No |
| `newsletter/generate.test.js` | Full AI newsletter generation pipeline (5min timeout) | Yes |
| `marketing/contact-lifecycle.test.js` | Contact lifecycle (add/sync/remove) | Yes |
| `marketing/find-contact.test.js` | [Whether an address is on the lists](#whether-an-address-is-on-the-lists), as each service answers it | No |
| `marketing/consent-lifecycle.test.js` | Consent webhook round-trip | Yes |
| `content/render-content.test.js` | The [content-trust](#content-trust) render lanes | No |
| `identity.test.js` | Config-driven identity + the loud failures | No |
| `validation/case-corpus.test.js` | Address corpus for the free checks + NeverBounce parsing | No |
| `content/sanitize-images.test.js` | Brand-image absolutization | No |
| `marketing/consent-gate.test.js` | The marketing consent gate | No |
| `unsubscribe-groups.test.js` | [Unsubscribe groups](#unsubscribe-groups) resolve from config, with marketing email off too, and a missing id fails loudly | No |

- Extended tests (`TEST_EXTENDED_MODE`) send real emails to `_test-*@{domain}` addresses, and the live campaign to a made-up one. See [test-framework.md](test-framework.md) for the full test framework reference.

None of the others reaches a provider. The suites that read or write Firestore (`marketing/consent-gate`, `marketing/prune-per-provider`, the `campaigns/` crons) do it on the emulator, and the rest are plain calls. All run with `npm test -- test/email` in `packages/backend`.

### Test recipient convention

- Extended email tests send to `_test-<purpose>@{domain}` addresses, `{domain}` the brand's own. This keeps test emails separate from real user traffic and makes filtering easy.
- The live campaign is the one exception: it goes to `_test-campaign@example.com`, as every campaign of a testing run does ([test mode](marketing-campaigns.md#test-mode)).

## Key Files

| Purpose | File |
|---|---|
| Shared preparation | `src/omega/libraries/email/prepare.js` |
| Transactional pipeline | `src/omega/libraries/email/transactional/index.js` |
| Marketing pipeline | `src/omega/libraries/email/marketing/index.js` |
| The role gate | `src/omega/libraries/email/marketing/roles.js` |
| The colors of every email | `src/omega/libraries/email/generators/lib/email-theme.js` |
| Recurring campaign definitions + ensure | `src/omega/libraries/email/recurring-campaigns.js` |
| MJML compiler (both email + newsletter) | `src/omega/libraries/email/generators/lib/mjml-template.js` |
| Template registry | `src/omega/libraries/email/generators/lib/templates/index.js` |
| Base blocks | `src/omega/libraries/email/generators/lib/templates/base.js` |
| Card template | `src/omega/libraries/email/generators/lib/templates/card.js` |
| Plain template | `src/omega/libraries/email/generators/lib/templates/plain.js` |
| Order template (9 events) | `src/omega/libraries/email/generators/lib/templates/order.js` |
| Feedback template | `src/omega/libraries/email/generators/lib/templates/feedback.js` |
| UTM link tagging | `src/omega/libraries/email/utm.js` |
| Constants (senders, groups, fields, segments) | `src/omega/libraries/email/constants.js` |
| Provider rows (role, env key, native fields, operations) | `@omega.js/config` `src/email-providers.js` |
| Provider row ↔ file test | `test/email/provider-registry.test.js` |
| Email validation | `src/omega/libraries/email/validation.js` |
| Typo domain prefixes | `src/omega/libraries/email/data/typo-domains.js` |
| Custom disposable domains | `src/omega/libraries/email/data/custom-disposable-domains.json` |
| Disposable-domain seed/cache contract | `src/omega/libraries/email/disposable-domains.js` |
| NeverBounce provider | `src/omega/libraries/email/validation-provider-neverbounce.js` |
| Capture gate (`isCapturing()`) | `src/omega/libraries/capture-gate.js` |
| Testing-mode capture (the SendGrid stand-in) | `src/test/utils/email-capture.js` |
| ZeroBounce provider | `src/omega/libraries/email/validation-provider-zerobounce.js` |
| Validation tests | `test/email/validation/rules.test.js`, `test/email/validation/case-corpus.test.js` |
| Content-trust test (render lanes + escaping) | `test/email/content/render-content.test.js` |
| Identity test (config-driven + loud failures) | `test/email/identity.test.js` |
| Transition email dispatcher | `src/omega/events/firestore/payments-webhooks/transitions/send-email.js` |
