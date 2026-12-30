# The edge service — the brand's Cloudflare zone

The `edge` service reconciles the brand's zone to `edge.providers.cloudflare` in
`config/omega.json5`: the zone itself, DNS records, zone settings, the six
rulesets, scheduled speed tests, Web Analytics, and workers. It runs early — third in the walk — because
every DNS-dependent service after it needs the zone to exist. Every handler follows
read → diff → write (Cloudflare requires fetching current state before patching), and each
read step is cached to `.omega/cache/cloudflare/{op}.json` as a debugging aid.

## What it reconciles

| Operation | What it does |
|---|---|
| `zone` | The zone exists; created when missing. A pending zone reports its nameservers, and an interactive run on a manual registrar opens the registrar's nameserver page and polls until the zone activates. The resolved id lands in `edge.providers.cloudflare.zone` ([#434](https://github.com/omegajs-dev/omega/issues/434)) — the id `omega purge` targets from a build, where no Cloudflare token is in play — and rides the run as state for every later operation. |
| `dns-records` | The required platform record set (GitHub Pages, `www`, the email provider's MX/SPF, DMARC; BIMI and the SendGrid CNAMEs only when configured) plus `dns.records` custom entries, diff-synced: create, update, delete. What wins at a name, and which mail servers stay: [DNS records](#dns-records-what-wins-what-stays). |
| `zone-settings` | A flat map matching Cloudflare's own setting IDs, diffed in one bulk read, each setting that differs a change of its own (Cloudflare has no bulk PATCH). Addon settings (`speed_brain`, `fonts`) need their own GET each. Read-only and absent settings are skipped. |
| `cache-rules` | The `http_request_cache_settings` entrypoint ruleset, rules matched by description. The framework ships the whole default set (below), so a brand that declares nothing still gets both cache lifetimes. |
| `rules-managed-transforms` | Cloudflare's managed request/response headers, enabled or disabled per config name, PATCHed in one call. |
| `rules-redirect` | The `http_request_dynamic_redirect` ruleset — the ONE home for a brand's templated redirects ([#466](https://github.com/omegajs-dev/omega/issues/466), below). |
| `rules-configuration` | The `http_config_settings` ruleset. |
| `rules-response-headers` | The `http_response_headers_transform` ruleset. |
| `rules-request-headers` | One rule of omega's own in `http_request_late_transform`, which sends the brand's edge key and the visitor's address to `api.<domain>`, once that is behind Cloudflare. Every other rule of that phase stays: [The edge key](#the-edge-key). |
| `rules-security` | Custom firewall rules in `http_request_firewall_custom`. |
| `speed-scheduled-tests` | The homepage's Speed Test schedule (a create-or-replace POST on the custom Speed API endpoint). Cloudflare takes none for a zone that is not active yet: the step then warns, with the command that finishes it. |
| `web-analytics` | Cloudflare Web Analytics, the beacon Cloudflare injects at the edge. It is ACCOUNT-level: the operation lists the account's RUM sites, finds the one for this zone, and makes its `enabled` match `webAnalytics` (on unless it is `false`, or its `enabled` is; a missing site is created with automatic install only when it is on). |
| `workers` | Worker scripts + routes from `edge.providers.cloudflare.workers`: `script` names a file in the brand's `workers/` folder, else the company tree's `workers/`, else the service's own `workers/` dir (a name in none fails the walk, naming where it looked); `env` becomes `plain_text` bindings beside the one every worker gets, `FUNCTIONS_REGION` (config's Cloud Functions region), and `secrets[]` names keys of the brand's or its company's `.env`, sent as `secret_text` bindings (a key with no value fails the walk before any request; values are never logged). A key the env schema does not know is a custom one, and the env delivery sends every custom key to every target's deploy ([config.md's custom-key rule](../shared/config.md#the-env-schema-srcenv-schemajs--581)): the worker's secret also lands in the web and backend deploy secrets, which never read it. Nothing filters it today. `route` supports `{ domain }` templating. Every run re-uploads each worker and the upload replaces its bindings, so a secret set outside omega is dropped unless `secrets[]` names it. What it deletes: [What the edge steps delete](#what-the-edge-steps-delete). |

### When Cloudflare refuses

- **Each write is one change** ([the road every service takes](index.md#how-a-step-changes-an-outside-service)): a refused one fails its step, and the step's other changes and the rest of the run go on.
- **What replaces something is made first.** The old record, rule, route or worker stays while its replacement was refused, and a dim `⊘` line says so.
- **With no zone the later steps do nothing.** When the zone is only planned or was refused, the `zone` step says so, and each later step prints one dim line.

### DNS records: what wins, what stays

- **A record the brand writes in `dns.records` wins over omega's own at its name**, and an alias (`CNAME`) wins over addresses too.
  - Where the zone holds records of the other kind at that name, one change replaces them. If Cloudflare refuses it, the old ones stay. omega's own records never replace what stands there.
  - A `TXT` entry never pushes out one of omega's, since many can share a name.
- **A picked mailbox provider's MX records replace another registry provider's at the apex, in the same run.** With none picked, every existing MX record stays.
- **A mail server that config does not name, and that is not the picked provider's, stays.** omega then adds none of its own beside it, the old provider's stay too, and the step warns and names it.
  - To keep it, set `domain.email.providers` to `false`, or, with no provider picked, write it in `dns.records`. Else delete it.
  - One the brand writes in `dns.records` is made as written.
- **What counts as there already:** a `CAA` or an `SRV` counts by its type and name, and its value is not compared. A last dot, or the long form of an IPv6 address, makes no other record.
- **A wrong alias is corrected in place**, never deleted.

- The mail Cloudflare routes is turned on by the next service, once the zone is active: [domain.md](domain.md#email-routing).

### The edge key

- The edge key, `OMEGA_EDGE_KEY`, is what the brand's zone and its backend share. The zone sends it, and the visitor's address, with every request to `api.<domain>`, and the backend reads both.
- **A deployed backend that holds the key turns away every request that does not bring it.** So the API answers at `api.<domain>` alone ([what the caller gets](../backend/routes.md#the-api-answers-at-one-address)).
- **Which brand gets one**: a brand with a backend at a real cloud project of its own (no demo one, and `cloud.shared` is not `true`), an address of its own and this service on. Every other brand passes the step over with one line.
- **No brand gets one before Cloudflare stands in front of its API**: the zone is in charge of the domain and not paused, and the DNS record of `api.<domain>` is proxied. Until then the step says so and writes nothing.
- **One walk looks for that twice**: this step, and [`edge-key`](cloud.md#what-it-reconciles) of the cloud service, right after the step that puts the record behind Cloudflare. So a new brand takes one `omega manage` and one `omega deploy`.
- **The rule** is named `omega: key of api.<domain>`. It stands behind every rule that is not omega's, and leaves all others as they are. The rules of two brands in one zone may stand in either order.
- **The key is made with the rule**, and saved in the brand's `.env` once the rule is there. A `.env` without the key takes the rule's, so a second computer makes no other.
- **The step asks the live backend first**, with one request to `/omega/health` as an admin:

| What the live backend answers | What the step does |
|---|---|
| It is new enough for the rule | Makes or corrects the rule |
| It turns the request away for want of the key: the API is closed | The same, which opens the API again |
| Nothing is live: a 404, or an address that does not exist | The same |
| It works, and does not hold the key the rule would send | Writes nothing, and says how to bring the two together |
| It is older than the rule | Writes nothing, and names the command: `npx omega deploy --target=backend`, then `npx omega manage` |
| Anything else | Writes nothing, names the answer and asks for another run |

- So an API that is open never gets a rule whose key its live backend does not hold. A server of the brand's own (`projectType: 'custom'`) turns nobody away, and is not asked about that.
- After a new key the step says when the backend still has to be deployed.
- So a brand that is live already runs three commands, in this order. Each names the next:

```bash
npx omega deploy --target=backend
npx omega manage
npx omega deploy --target=backend
```

- **When Cloudflare no longer sends the key, the API is closed to everybody** until `npx omega manage` has run again. The backend's log names that command, and so does the [health check](testing.md#what-it-checks).
- **A `.env` that holds a key while Cloudflare does not stand in front of the API gets a warning**, since the next deploy would close the API:

| What stands in the way | What to do |
|---|---|
| The domain's nameservers are not at Cloudflare yet | Set them at the registrar, then run `npx omega manage`. No command helps before that |
| Cloudflare is paused for the domain | End the pause in its dashboard, then run `npx omega manage` |
| The DNS record of `api.<domain>` is not proxied | `npx omega manage --service=cloud` |
| No certificate at Cloudflare reaches the name, or the token may not see one ([a subdomain](#gotcha-a-subdomain-projects-api-host-stays-dns-only-so-it-gets-no-cloudflare-geo-headers)) | Take the key away |

- A brand whose backends are all servers of its own (`projectType: 'custom'`) gets no such warning, since such a server turns nobody away. The step tells it what a brand without a key is told.

- **To change the key**:
  1. put a new value before the old one, `OMEGA_EDGE_KEY="<new>,<old>"`: the backend takes both, and the zone sends the first;
  2. put that line in the `.env` of every computer that runs omega for this brand, before the next `manage` or `deploy` there;
  3. run `npx omega deploy --target=backend`, then `npx omega manage`;
  4. take the old value out and deploy the backend again.
- **To take the key away**, for a brand that is to have none:
  1. take the line out of the `.env`;
  2. run `gh secret delete OMEGA_EDGE_KEY --repo <owner>/<brand.id>-omega`. No command of omega deletes GitHub's copy [while the brand has a Firebase backend](../shared/deploys.md#what-github-keeps-of-your-keys);
  3. run `npx omega deploy --target=backend`.
- What a deploy asks before it takes the key along: [deploys.md](../shared/deploys.md#a-deploy-that-would-close-the-api).
- The key is on no line of a run and in no error. The step's read on disk holds `***` for every header value of this phase.
- The backend takes the key and the address off a request as it reads them, so no route, schema, hook or log line holds the key.
- The [testing service](testing.md) checks that both sides hold the same key.

### What the edge steps delete

- **Inside the brand's own zone, config is the whole list.** The zone matches config exactly, and whatever the zone holds that config does not name is removed, hand-made things included.
  - The zone's things: worker routes; cache, redirect, configuration, security and response header rules. The forwarding rules of its mail go by the same rule, in the [`domain`](domain.md#what-it-deletes) service.
  - Only an apex brand runs these steps, so the zone is always its own. A subdomain project runs `zone`, `dns-records` and `rules-request-headers` alone on its parent's zone ([below](#subdomain-projects-use-the-parent-zone)).
  - Request header rules are the exception: config names none, and one that is not omega's own stays ([The edge key](#the-edge-key)).
- **What is shared beyond the zone is removed only when it carries this brand's mark.**
  - **Workers** live on the whole Cloudflare account. Each upload tags the worker `omega:<brand.id>`, keeping the tags it has, and a worker config does not name is deleted only when that is the one `omega:` tag it carries. A worker with no tag, another brand's tag, or two brands' tags stays.
  - SendGrid's temporary segments and other Google accounts' verification records are the other two shared things ([campaigns.md](campaigns.md), [search.md](search.md)).
- **Worker routes:** a route config does not name is deleted, whatever worker it points at, or none.
  - A new worker's route waits when the worker was refused. An old route stays until its new one is made, and a worker goes only when no route of the zone names it.
  - A workers list naming one worker twice, or one route pattern twice once `{ domain }` is filled in, fails the step before any request: `config names the worker "<name>" twice: ...` or `config names the route "<pattern>" twice: ...`.
- **Cache, redirect, configuration, security and response header rules** are matched by their name (Cloudflare's `description`) and carry no mark.
  - A rule config names is updated in place, keeping its `id`; one config does not name is dropped, hand-made or nameless.
  - A name is kept once: under each name config gives, the first rule the zone lists stays and every later one (a twin) is dropped, named on the removed line as `"<name>" (<id>)`.
  - A config list naming one rule twice fails the step before anything is written, in a dry run too: `config names the rule "<name>" twice: a rule is matched by its name, so each name appears once in the list`. Every list's refusal reads this way, through one helper, `refuseTwice` (`services/edge/lib/ruleset-helper.js`).
  - A rule an earlier run wrote with an `omega: ` reference (`ref`) keeps it, untouched.
  - These five steps write config's list whole, in config's order, with one write. So a hand-made rule beside matching ones, or another order, causes that one write.
- **An empty list is a list.** A step whose config list is empty or unset removes everything of its kind.
  - `[]` under `cacheRules` or a `rules` key, an unset `rules.configuration`, an unset or empty `workers`: every rule of that phase, or every route on the zone and every worker only this brand tagged, goes. A missing ruleset with an empty list is not created.
  - So the `workers` step reads the account's workers and the zone's routes on every apex brand's walk.
- **What goes is said:** each step prints one dim `− Removing: <names>` line naming everything it removes, before it writes and in a dry run too, and nothing when nothing goes. The rules of one phase go with the one write of its list; every other removal is a change with a line of its own.
- **The token reads both worker lists**, the account's workers and the zone's routes. One it may not read fails the `workers` step ([how a missing permission is told](index.md#when-a-key-or-a-sign-in-lacks-a-permission)).
- A worker omega uploaded before the tag existed has none. One still in config gets it on the next run; one taken out of config before that run stays on the account: delete it by hand in the Cloudflare dashboard.

## Config

Everything sits under `edge.providers.cloudflare`:

- `enabled: false` (or `false` at `cloudflare`, `providers` or `edge`): the tri-state opt-out; the whole service skips.
- `zone` — the resolved zone id, written back by the `zone` operation.
- `dns` — `spf` (`'strict'`/`'soft'`), `dmarcPolicy`, `spfIncludes` (default
  `['_spf.google.com', 'sendgrid.net']`, plus the picked mailbox provider's), `dmarcReports.{rua,ruf}`, `bimiLogo`, and `records[]` for custom entries such as verification TXTs. The SendGrid
  domain-auth values are NOT here — they are read live off SendGrid every run
  ([#692](https://github.com/omegajs-dev/omega/issues/692), below).
- `settings` — the zone-settings map, keyed by Cloudflare's setting IDs exactly.
- `cacheRules[]`, `rules.{managedTransforms,redirect,configuration,responseHeaders,security}`,
  `speedTest.{frequency,region}`, `workers[]` (`{ name, route, script, env, secrets }`: `script`
  from the brand's `workers/` folder, else the company tree's, else the service's; `secrets`
  names keys of the brand's or its company's `.env`).
- `webAnalytics.enabled`: default `true`, so the zone carries the beacon unless a brand or
  company layer says `false`; `webAnalytics: false` is the short form. The beacon sits outside the consent gate
  ([docs/shared/analytics.md](../shared/analytics.md)). So the first manage run of a brand
  whose zone has no Web Analytics site creates one with automatic install, and the zone starts
  injecting the beacon on that run. Every update sends `auto_install: true`, so a site set up
  for a hand-installed snippet becomes an automatic one.

The schema's defaults hold PLATFORM answers only; company-specific values (DMARC report
addresses, the BIMI logo, extra CSP hosts) belong in the company or brand layer.

**Credential**: `CLOUDFLARE_TOKEN`, asked for through the shared setup contract and saved for every brand of the company ([company.md](company.md#where-an-answer-is-saved)).

- The question names every permission it needs, off [the key's row](../shared/config.md#what-a-row-says-of-a-file-a-sign-in-or-a-permission). They are the "Edit" ones, which read too, so one token serves every brand of a company, with or without a worker.
- The web deploy clears the cache with the same token.

No `brand.url` → the service skips. A `brand.url` on a default Pages host (`*.github.io`, the address an unset `brand.url` resolves to,
[config.md](../shared/config.md)) skips it too, with `brand.url is the hosting provider's
default address (<host>): no domain to manage`: an address the host owns is no zone to add.
Both skip before the token ask.

**The mailbox ask.** The service's setup asks for the mailbox provider when none is picked
(`domain.email.providers`, a choice from the registry's mailbox providers, landed as the
presence pick), after the token gate and the `brand.url` check and before any operation, so
`dns-records` reads the pick on the same walk, and its MX records land on that walk
([DNS records](#dns-records-what-wins-what-stays)). No provider is picked while the key is
unset, `{}` or `false`. Disable writes `false` at that key and stops
the ask, and every reader takes `false` as none: no MX or SPF include and no rules. A headless or dry run never asks: it prints the one line naming the key and
`config/omega.json5`. The first forwarding rule is the [`domain`](domain.md#config) service's ask. A subdomain project is never asked, since its parent brand owns the
apex mail records.

## Cache lifetimes: /assets and /build.js for a year, HTML for a minute

The schema's defaults carry the whole `cacheRules` set, so a brand that declares no rules
still reconciles both of them ([#751](https://github.com/omegajs-dev/omega/issues/751)):

| Rule | Matches | Edge TTL | Browser TTL |
|---|---|---|---|
| `Assets: Cache for 1 Year` | `/assets/*` plus `/__/auth/iframe.js` and `/build.js`, on any host | 1 year | 1 year |
| `HTML: Short Browser Cache` | a SITE host (not `api.`), outside `/assets`, with no file extension or ending `.html` | 2 hours | 1 minute |

The safety in the one-year rule is the CONTENT HASH, and only the CSS and JS bundles carry
one (`main-39ce99d8.css`, `first-paint-A7T6PAIK.js`): new bytes get a new URL, so the old
one can be held forever. **Fonts and images under `/assets` are NOT hashed** — they land at
stable names by design (`assets/fonts/inter-normal-latin.woff2`,
`assets/images/brand/brandmark-640px.webp`), because `@font-face` src URLs are written into
theme CSS. So replacing a font file or a logo in place pins the OLD file in visitors'
browsers for up to a year, and a purge cannot reach a browser copy: ship such a replacement
under a new filename, or accept the year.

`/build.js`, the build snapshot every page and the service worker load, keeps ONE URL on
purpose, so its safety is the BUILD STAMP instead of a hash: every loader of it names the
build in its query string. The head writes `/build.js?cb=<stamp>`, and the service worker's
`importScripts` carries the same stamp, baked into the worker bundle at build
(`__OMEGA_BUILD_STAMP__`). A new build is a new URL at every loader, so the old copy can be
held for a year.

HTML is the opposite of a hashed bundle: its URL never changes, so whatever a browser holds
IS what a returning visitor sees until it expires. One minute is short enough that a deploy
is visible almost immediately; the rule sets its own 2-hour edge TTL (a cache rule overrides
the zone's `edge_cache_ttl` setting) and a deploy purges it.

**A cache rule is ZONE-scoped, so the HTML rule is guarded by host.** The zone serves the
brand's site AND `api.<domain>`, whose Firebase rewrites answer extensionless, user-scoped
GETs (`/authorize`, `/token`, `/omega/**`, `/mcp/**`) — edge-caching one of those would hand
one user's answer to the next. The zone also serves `emailurl.<domain>`, the proxied SendGrid
link-tracking CNAME, whose extensionless click and open URLs must reach SendGrid on every hit or
campaign counts undercount. The guard is `not starts_with(http.host, "api.")` plus the same for
`emailurl.`, rather than an equality on the site host, because every OTHER host on the zone is
a site host: the apex, `www`, and a subdomain project served under the parent zone. Those two
are the non-site hosts the stack creates, at every shape it builds (`api.brand.com`,
`api.app.brand.com` — `packages/manager/src/services/cloud/ensure/hosting.js`;
`emailurl.<domain>` — `packages/manager/src/services/edge/lib/dns-records-helpers.js`). A
hand-added `dns.records` host for some other service is not covered; declare your own
`cacheRules` in that case. The assets rule needs no guard: all three of its paths are static files
wherever they are served from.

The two rules cannot both match one request — the HTML expression excludes `/assets` across
BOTH of its path shapes (extensionless and `.html`), not just the extensionless one.
Extensionless is the normal page shape here, since the default redirect rule strips trailing
slashes (`/about`), and `not … contains "."` is how the free plan says "no file extension"
(`matches` needs Business).

`cacheRules` is an ARRAY, and arrays REPLACE across the config merge chain: a brand
declaring its own `edge.providers.cloudflare.cacheRules` replaces the framework set whole
(the same doctrine as `rules.redirect`), so its block has to carry any platform rule it still
wants. A subdomain project never runs this operation at all (below) — the parent brand's
zone owns the rules its subdomains are served under. A TTL of `0` is a legal value that
reaches Cloudflare as declared rather than falling back to the default
([#754](https://github.com/omegajs-dev/omega/issues/754)): `browserTtl: 0` is `max-age=0`,
revalidate on every request, and a `0` edge TTL means whatever Cloudflare's own rules grammar
makes of it (a full edge bypass is a MODE there, not a TTL).

**Static hosting contributes nothing here.** The web target publishes to GitHub Pages, which
has no header configuration, and nothing in the stack writes a hosting config for the built
site — so the edge is the ONE place a brand's cache lifetimes are set
([docs/shared/deploys.md](../shared/deploys.md)).

## Templated redirects live here, not in the web config

A redirect whose destination is COMPUTED from the request path — DashQR's printed QR codes
point at `/c/<id>` for unbounded ids, and every one of them must land on `/code?id=<id>` —
cannot be enumerated as a page, and static hosting has no server to answer it with. It needs
edge computing, so `edge.providers.cloudflare.rules.redirect` is its one home
([#466](https://github.com/omegajs-dev/omega/issues/466)): the web target's own
`targets.web.redirects` block shipped in 0.45.0 and is retired, and a config still carrying
it fails validation naming this key.

An entry is `{ name, expression, statusCode, preserveQueryString, targetUrl, enabled }`, in
Cloudflare's own filter language — nothing is translated, because the edge is what evaluates
it:

```json5
{
  name: 'Redirect: QR short code',
  expression: '(starts_with(http.request.uri.path, "/c/"))',
  statusCode: 301,
  // The target carries its OWN `?id=`, so an inbound querystring must not be appended
  preserveQueryString: false,
  targetUrl: { expression: 'concat("https://", http.host, "/code?id=", substring(http.request.uri.path, 3))' },
  enabled: true,
}
```

`targetUrl` takes `{ value }` for a fixed destination and `{ expression }` for a computed
one. The ruleset is reconciled whole — a configured rule is created or updated by `name`,
and a rule in Cloudflare that config does not name is REMOVED — so the block is the complete
desired set, the schema's platform defaults (the trailing-slash rule) included.

A redirect whose URLs CAN be enumerated is not this: it is a redirect PAGE in the web target
(`redirect.url` in frontmatter on the `modules/utilities/redirect` layout,
[docs/web/index.md](../web/index.md)).

**`omega dev` does not answer these routes** (the manager call, 2026-08-30). The edge owns
them, so `/c/<id>` is a plain 404 in dev, exactly as it is against the built output — a
local mirror of Cloudflare's filter language would exist only to disagree with production.
Verify a rule against the zone.

## Subdomain projects use the parent zone

- When `brand.url` is not an apex (`playground.omegajs.dev`), the service works on the PARENT zone (`omegajs.dev`). Zone-level settings, rules and workers belong to the parent brand.
- It runs three steps there, each on what is the project's own:
  - `zone`;
  - `dns-records`, which only touches records belonging to the subdomain;
  - `rules-request-headers`, once the DNS record of the project's `api` host is behind Cloudflare. Until then it says so and does nothing.
- Creating the parent zone is inert until the registrar's nameservers point at it, which the `domain` service handles right after.

## Gotcha: a subdomain project's API host stays DNS-only, so it gets no Cloudflare geo headers

Cloudflare's Universal SSL — every plan, free included — covers the apex and exactly ONE
label below it (`*.omegajs.dev`). A subdomain project's API host is two labels deep
(`api.playground.omegajs.dev`), so no certificate at the proxy can terminate TLS for it, and
the `cloud` service's hosting ensure leaves that CNAME **DNS-only** (grey cloud) with
Firebase serving the certificate instead (`packages/manager/src/services/cloud/ensure/hosting.js`,
`zoneTlsCoverage`). Traffic therefore never passes through Cloudflare, and Cloudflare's
visitor-location headers — the ones the `addVisitorLocationHeaders` managed transform turns
on — never reach that API. Region and city read null in the backend
([#638](https://github.com/omegajs-dev/omega/issues/638)) and no edge setting fixes it:
nothing is missing, the name is simply outside the certificate.

- **Top-level brands are unaffected**: `api.brand.com` is one label under the zone, Universal
  SSL covers it, the record is proxied, and the geo headers arrive.
- **The fix for a subdomain project is the paid Cloudflare add-on** — Advanced Certificate
  Manager / Total TLS on the zone. The gate already recognizes it: the hosting ensure asks the
  zone for its ACTUAL coverage (`/acm/total_tls`, then active certificate packs) and proxies
  the name the moment a certificate covers it, printing which coverage let it through.
  - A lookup Cloudflare refuses because the zone has no such add-on counts as not covered: a DNS-only record works on every plan, a wrongly proxied one never does.
  - A token that lacks `Zone > SSL and Certificates > Edit` may not look. A proxied record then stays as it is, and the step warns and names the permission. Only a brand on a subdomain needs it.
  - A 429, a 5xx or no answer says nothing about the zone, so the hosting step stops and the record stays as it is.
- **The log line names it either way**: verified-but-uncovered prints "Universal SSL stops at
  `*.<zone>`; no Total TLS or deeper cert pack on this zone — CNAME stays DNS-only, Firebase
  serves the certificate".

## The SendGrid records come from SendGrid, not from config

`emailauth.<domain>`, the `<id>.<domain>` owner CNAME, `emailurl.<domain>` and both DKIM keys
are all built from one host, `u<id>.<whitelabel>.sendgrid.net`. Those values are SendGrid's own
observed facts about the domain, so `dns-records` READS them per run
(`GET /v3/whitelabel/domains`, the same client the campaigns service uses, `SENDGRID_API_KEY`
from the brand `.env`) instead of carrying a config copy that nothing ever wrote back
([#692](https://github.com/omegajs-dev/omega/issues/692)).

Every no-answer skips the whole SendGrid set and prints the reason: no `SENDGRID_API_KEY`, no
authenticated domain for this brand's domain (the campaigns service creates it), an unreachable
SendGrid (the step then ends as **warned**, with SendGrid's own reason), or a `mail_cname` that is not the `u<id>.<whitelabel>.sendgrid.net` shape — that last
one names the host it got. A read that answers prints `✓ SendGrid domain auth read live: <host>`,
in a dry run too; a subdomain project never asks, because the apex record set belongs to the
parent brand.

## Gotcha: the branded-link CNAME is grey until SendGrid validates it

`emailurl.<domain>` is the one SendGrid record that rides Cloudflare's proxy. SendGrid
validates a branded link by resolving that host as a CNAME to `sendgrid.net`, and a
Cloudflare-PROXIED record answers with the edge's own addresses instead — so proxying it
before validation locks the branding out of ever validating and every emailed link stays
broken ([#646](https://github.com/omegajs-dev/omega/issues/646)). The handler therefore
asks SendGrid first (`GET /v3/whitelabel/links`) and only proxies once that host reports
`valid: true`.

- **The walk waits for that answer** once the zone holds the link's records, in an active zone, with a terminal and without one. Every 10 seconds, for up to 30 minutes, it asks SendGrid to check them, and the same pass proxies the CNAME.
  - SendGrid checks a link only when it is asked to (`POST /v3/whitelabel/links/{id}/validate`), so each look asks for a check and reads its answer. A key that may not ask ends the wait at once.
  - While the zone lacks one of them, or has it proxied, SendGrid has nothing to find. So nobody waits: the step writes them, warns and names its command.
  - A wait that is skipped or runs out keeps the record grey and ends as **warned**: "SendGrid has not validated the branded link, so the emailurl CNAME stays unproxied; finish it with npx omega manage --service=edge".
  - In a zone that is not active nobody waits, since nobody sees its records.
- With no key or no authenticated domain, and on a subdomain project, the SendGrid records are skipped outright.

- **A read SendGrid does not answer keeps what stands.** A proxied record stays proxied, since it was validated once, and a new one lands grey. The step ends as **warned** with SendGrid's own reason and its command.

- **A host with NO link-branding entry is the one NO that never waits.** The `campaigns` service creates and validates the branding LATER IN THE SAME WALK ([#693](https://github.com/omegajs-dev/omega/issues/693)), so waiting on it here would never end.
  - That holds with marketing email off too: account email needs the branding, so the service [still makes it](campaigns.md#with-marketing-email-off).
  - The line says so, the record lands grey (exactly the state SendGrid validates against), and the step is not **warned**: there is nothing pending for this service to finish.
  - When the campaigns service's validation passes, it flips that same record to proxied itself. This handler's next live read agrees, because a valid branding desires a proxied record.
  - On a brand's FIRST walk this handler writes no SendGrid records at all, since the live domain-auth read finds nothing yet. The campaigns service writes both link CNAMEs itself.

## Other gotchas

- **The Speed API rejects a zone that is not active yet** (`speed.errors.zone_not_active`). With a
  schedule in the config, which is the default, the step warns and names its command. With none it says nothing.
- **A never-used ruleset phase** answers "could not find entrypoint ruleset"; that is detected,
  and the first write of any of the six rule steps POSTs a new ruleset. A ruleset the zone
  holds takes a PUT.
- **Rules are matched by their `name`** (Cloudflare's `description`): rename a rule in config
  and the old one is removed and a new one created.
  - A name is kept once: a second rule under it in the zone is removed, and a config list giving it twice fails the step.
- **`omega-api-proxy.js`** is for a brand whose api host fronts a dedicated non-Firebase
  backend: the worker carves `/omega` (and the legacy `/backend-manager` alias) out at the
  edge and proxies it to the brand's Cloud Functions in the region its `FUNCTIONS_REGION`
  binding names, passing everything else through.
