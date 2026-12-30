# Web JS libraries (core/js/libs)

The browser-side modules `@omega.js/web` ships for page code to import:
`packages/web/core/js/libs/`. They are the framework's own runtime helpers,
distinct from the web runtime instance every page boots with (`omega`, the
`@omega.js/client` base class plus web's page chrome) and from
`core/js/pages/` (a page's own module). Page modules, theme modules, the boot
runtime, and consumer page modules all reach them the same way.

## The import idiom

```js
import { createLogger } from '__main_assets__/js/libs/logger.js';
import { loadCharts, chartSlot, chart } from '__main_assets__/js/libs/charts.js';
```

`__main_assets__/` is a build-time specifier resolved by the esbuild plugin in
`packages/web/src/assets.js`: `__main_assets__/js/...` points at the CORE layer
root (`packages/web/core/`), `__main_assets__/themes/...` at the packaged themes
dir. It is layer-independent, so a consumer's own page module in
`src/assets/js/pages/` writes exactly the specifier core's own pages write
(`core/js/pages/admin/index.js`, `core/js/layouts/modules/utilities/redirect.js`,
`themes/classy/_theme.js`, `runtime/boot.js`). There are no exceptions: every
bundle the pipeline builds — main, page, layout — carries the alias plugin
([#624](https://github.com/omegajs-dev/omega/issues/624) deleted the
standalone-IIFE `js/modules/` lane that did not).

`js/modules/` is therefore not an asset lane in ANY layer. A directory that
still exists builds nothing, and the build prints one warning naming it rather
than ignoring it in silence ([#249](https://github.com/omegajs-dev/omega/issues/249)).
Shared code goes in `js/libs/`; a script that belongs to one layout goes in
`js/layouts/<layout>.js`.

## Premade consumer JS: `src/assets/js/libs/`

The consumer twin of this directory. A brand's own shared browser modules live
in `src/assets/js/libs/` and are imported **by path** from any page module or
from `js/main.js`:

```js
// src/assets/js/pages/pricing/index.js
import { trackPlanChoice } from '../../libs/pricing-telemetry.js';
```

Nothing declares them and nothing registers them: they are ordinary modules the
bundler follows from whichever entry imports them, so they land in the importing
bundle (or a shared chunk, when more than one entry uses them) and cost nothing
on a page that does not. The framework's own `libs/` below are reached the same
way, through the `__main_assets__` specifier instead of a relative path — one
idiom, two layers.

Two neighbours it is NOT: `js/pages/**` is keyed by URL and loads itself, and
`js/layouts/**` is keyed by layout name and does the same — a lib is only ever
loaded by something that imports it. A `js/pages/` file nothing imports and no
URL claims is dead code, and the orphan guard says so
([#469](https://github.com/omegajs-dev/omega/issues/469)); a `js/libs/` file
nothing imports is simply never built.

## The consumer rule: import the helper, never the library

charts.js and graph.js state it, and it holds for both: @tanstack/charts and
mermaid are dependencies of `@omega.js/web`, never a CDN load at runtime, and a
page reaches either one ONLY through its helper module. Consumers import the helpers and
never name the underlying library, so its version and delivery stay the
framework's to change. The helpers own three things a page would otherwise have
to redo:

- **Lazy loading.** The library import inside `loadCharts` / `loadGraph` is
  dynamic, and the bundle is ESM with splitting, so each library lands in its
  own chunk fetched only when a page asks for it. A page with no chart or
  diagram pays nothing.
- **Theming.** Colors are read off the `--omega-*` token sheet at draw time
  ([docs/shared/theming.md](../shared/theming.md)), so a chart or diagram follows
  the brand ramp and dark mode without knowing either exists.
- **Bundling.** The framework's own installed copy of the library resolves for
  whoever imports it, so it ships once.

The practical consequence for a consumer: do not hand-roll SVG for a chart or a
diagram, and do not add @tanstack/charts or mermaid to a target's dependencies.

## The modules

| Module | What it is | Key exports |
|---|---|---|
| `admin-helpers.js` | Formatting and stat-cell helpers for the admin pages: relative timestamps, and writing a settled Firestore count-aggregation result (or an inline error) into a stat element. A chip's casing is `upperFirst` from `@omega.js/client/modules/text-case.js` ([client/index.md](../client/index.md)) | `formatTimeAgo`, `setStatValue`, `setStatSubValue` |
| `alert-dismiss.js` | The site alerts' × ([#719](https://github.com/omegajs-dev/omega/issues/719)): one delegated `document` click handler hiding the `.main-alert` a pressed `.main-alert-close` sits in. `core/js/main.js` calls it, so every banner `core/_includes/core/body.html` ships is dismissible on every page, an alert injected after boot included | `setupAlertDismiss` |
| `analytics.js` | The web HOST of the analytics facade ([#328](https://github.com/omegajs-dev/omega/issues/328)): it wires the page's three seams into `@omega.js/analytics` and is the ONE way core code counts anything. Detail below | `event`, `identify`, `reset`, `configureAnalytics` |
| `charts.js` | TanStack Charts behind framework helpers: lazy load, token colors, a slot to draw into, one `chart` entry for every kind. Detail below | `loadCharts`, `chartsReady`, `chartColors`, `resolveColor`, `chartSlot`, `chartDefinition`, `resolveDefinition`, `chart` |
| `dev.js` | Development-only helpers, imported by `runtime/boot.js` only when `omega.isDevelopment()`: a click logger, a breakpoint logger on resize, and the palette's **Tools** section ("Log opening tags" and "Toggle theme"), the one home of those dev actions | default export: a function that installs all of it |
| `form-address.js` | The address of a form that sends nothing and goes to a page with what was typed, such as the top bar's search box and the hero's example form. It is the address with each filled field as a parameter, beside the ones it has already. A box that is not ticked is left out, and a group has one parameter for each ticked box | `addressWithFields(address, data)` |
| `form-dialog.js` | A dialog that goes with a form: closes it as soon as the form is emptied, as at another person's sign-in. It answers `beginSave()`: called as a save begins, that answers what closes the dialog at the save's end, which does nothing once another record is open in it | `closeWhenEmptied(formManager, dialogId)` |
| `graph.js` | mermaid behind framework helpers, on the charts contract: a definition in, an SVG out. Detail below | `loadGraph`, `graphReady`, `graphTheme`, `graphSlot`, `drawGraph` |
| `initialize-tooltips.js` | Initializes every `[data-bs-toggle="tooltip"]` element as a Bootstrap tooltip, and exits early when the page has none. The ONE home for the behavior ([#99](https://github.com/omegajs-dev/omega/issues/99)): each theme's `_theme.js` calls it from its DOM-ready handler instead of shipping its own copy | default export: `initializeTooltips()` |
| `logger.js` | The web runtime's tagged console, `[@omega.js/web:<module>]` with no timestamp ([#12](https://github.com/omegajs-dev/omega/issues/12)): web's binding of the one runtime factory ([logging.md](../shared/logging.md#the-two-surfaces)) | `createLogger(module)`, also the default export |
| `newest-only.js` | What a slow answer may still fill. `newestOnly()` tells the newest of several questions from the older ones. `newestOpening(dialogId)` does it for a dialog that loads a record once it is open: a close ends the question too | `newestOnly`, `newestOpening` |
| `omega-copy.js` | Declarative copy-to-clipboard ([#709](https://github.com/omegajs-dev/omega/issues/709)): one delegated `document` click handler making any `data-omega-copy` element a copy control, so a page writes no JS. The copied value resolves in order — the `omegaCopyValue` property or `data-omega-copy-value` (display and clipboard may differ: a masked row copies the real credential), a selector in `data-omega-copy` (an input's value, a `<pre>`'s text), then the sibling field in the same `.input-group`. Feedback is `showNotification` ('Copied!' / 'Failed to copy' / 'Nothing to copy'). `core/js/main.js` calls it | `setupCopy` |
| `path-prefix.js` | The browser half of base-path support ([#355](https://github.com/omegajs-dev/omega/issues/355)): reads the mount off `<html data-omega-path-prefix>` (the build's own stamp — never baked into the bundle) and mounts a root-relative site path under it. Every absence — no stamp, no document, a worker scope — means the domain root | `pathPrefix()`, `siteUrl(path)` |
| `payment-config.js` | Reads the payment config (products, providers, prices, feature values, currency) off `omega.config.payment` and the FEATURES CATALOG off `omega.config.features`, both populated by the build, so no page fetches either at runtime. A feature is defined ONCE in the catalog and a product names only its value ([#647](https://github.com/omegajs-dev/omega/issues/647)), so `getProductLimits` is the catalog-aware read: only the counted features a product gives a NUMBER. `productAmount(product, key)` is the one browser read of a price: the [whole number](../shared/config.md#amounts-of-money), 0 included, or a throw naming the product when it has no such price. `brandMoney(unitAmount, options)` writes one of the brand's own prices in its currency, `getCurrency()` ([how](../client/modules.md#prices-as-text-price-textjs)). `billedCurrency(subscription)` is the currency a person's plan is billed in, and `isBrandCurrency(subscription)` whether that is the brand's: a plan in another one can neither be changed nor take a flat offer ([why](../backend/payment-system.md#a-plan-in-another-currency-than-the-brands)) | `getPaymentConfig`, `getProviders`, `getCapabilities`, `getProducts`, `getProductById`, `getFeatureCatalog`, `getFeature`, `getProductFeatures`, `getProductLimits`, `getProductPrices`, `productAmount`, `getCurrency`, `billedCurrency`, `isBrandCurrency`, `brandMoney` |
| `recaptcha.js` | reCAPTCHA v3 for any public form posting to a recaptcha-gated backend route (checkout payment intent, newsletter capture): lazy script load through `omega.dom.loadScript()`, then a token per action. Site key: `omega.config.captcha.providers.recaptcha.siteKey` | `initializeRecaptcha(siteKey)`, `getRecaptchaToken(action)` |
| `srcset.js` | The srcset candidate parser for the browser ([#367](https://github.com/omegajs-dev/omega/issues/367)): rewrites every candidate URL through a caller's function, reading a comma inside a URL (a `data:` payload, a `?w=100,200` query) as part of the URL. The FORMAT TWIN of the build-time `packages/web/src/srcset.js` — a grammar change lands in both files, and each one says so. Used by the runtime lazy-loader for the `data-srcset` lane the build passes defer | `mapSrcset(value, mapUrl)` |
| `sale-name.js` | Picks the promotion name for a date. Holidays (Black Friday, Cyber Monday, Christmas, Easter) run a window of 7 days before to 3 days after their core date, and a later holiday only takes over once the earlier one's core date has passed; with no holiday active it falls back to the season (`Spring Sale`, and `End of Summer Sale` past 70% of the season), then to a plain `Sale` | `getSaleName(date)`, `getUpcomingSales(startDate, endDate)`, default `{ getSaleName, getUpcomingSales }` |
| `save-file.js` | Opens an address whose answer the browser saves, in a hidden frame. So the page stays, and no form asks about unsaved text | `saveFile(url)` |
| `steps-slideshow.js` | The numbered steps (`.steps-slideshow`) of the download window and of the page an installed extension opens. One step shows at a time, with dots and two buttons, and the next one comes after 5 seconds. One slideshow runs on a page, and `stopSlideshow()` ends its timer as a window closes | `startSlideshow($slideshow)`, `stopSlideshow()` |

### analytics.js

The ONE call, and nothing about a provider at the call site:

```js
import { event } from '__main_assets__/js/libs/analytics.js';

event('user_refund_request', { action: 'submit' });
```

The name is a CANONICAL event from `@omega.js/analytics`' catalog, which decides
which providers hear it, under which native name, in which dialect — the whole
contract is [docs/shared/analytics.md](../shared/analytics.md). This module is
the web HOST of that facade: it injects the three seams only a page can supply,
once, and exports the call sites' entry points.

| Seam | What web supplies |
|---|---|
| `transport` | the package's guarded browser transport — `gtag` / `fbq` / `ttq`, each checked with `typeof` before it is called |
| `consent` | a gate over `libs/tracking-consent.js`, read LIVE, so a visitor who accepts mid-session is counted from that moment ([#383](https://github.com/omegajs-dev/omega/issues/383)) |
| `context` | `runtime: 'web'` plus the captured attribution, flattened into what the adapters read ([#384](https://github.com/omegajs-dev/omega/issues/384)) |

`environment` is NOT web's: @omega.js/client injects it from the brand's own
`config.environment`, which is what decides whether an unknown event name throws.

The package is reached THROUGH @omega.js/client (`@omega.js/client/modules/analytics.js`),
never as a bare `@omega.js/analytics`: the analytics package is private and never
publishes, so in a consumer install it exists only as the copy vendored into the
client's dist — and the client is a real runtime dependency of every framework.

**Identity is not an event.** `identify(user)` and `reset()` set what the events
after them inherit — GA4's user properties, the Meta Pixel's advanced-matching
`init`, TikTok's `identify` — so they have no catalog entry, and they live here,
guarded the same way. `core/js/core/auth.js` calls them off the auth state. GA4's
`user_id` is deliberately NOT among them: @omega.js/client's `setUserId` owns
that one key on every runtime and sends the derived `uuidv5(uid, namespace)`
value, so a raw uid written here would only clobber it.

- **The ad platforms' own cookies** (`_fbc`, `_fbp`, `_ttp`) have one reader, `readPlatformCookies()` in `@omega.js/client/modules/attribution.js`. This module, the checkout's intent payload (`pages/payment/checkout/modules/api.js`) and the sign-up's request read them there.

**Why guarded at all**: `gtag`, `fbq` and `ttq` are page-level snippets, and an
ad blocker does not stub them — it keeps them from ever being defined, so a BARE
call throws a ReferenceError. Every one of these calls sits in front of the thing
the customer just pressed, so the throw takes the action with it. That was the
billing card's dead "Undo cancellation" button
([#283](https://github.com/omegajs-dev/omega/issues/283)), found again in 19
other files ([#306](https://github.com/omegajs-dev/omega/issues/306)). Each
provider is checked on its own, because blockers work per list: a page that lost
Meta still counts Google. The same reasoning covers this module's own storage
reads (consent, attribution): a read that fails is a denial or an absence, never
a raise.

`test/analytics/blocked.test.js` keeps it the SSOT with two static sweeps: no
file under `core/js` or the theme layer calls a provider global bare, and none
names a provider at all — the retired `trackGoogle` / `trackMeta` / `trackTikTok`
wrappers cannot regrow one page module at a time. Two files may name the globals:
this module (the guard itself, plus the identity calls) and
`core/js/core/analytics-loader.js`, which DEFINES them.

### charts.js

The library is [TanStack Charts](https://tanstack.com/charts/latest) — a
grammar (marks, scales, mappings) with a framework-neutral DOM host that
renders SVG ([#772](https://github.com/omegajs-dev/omega/issues/772)). It is
**Alpha**, where 0.x minors move together and may break, so the version is an
EXACT pin in `packages/web/package.json` (`"@tanstack/charts": "0.16.0"`, no
range). A bare `omega update` keeps it exact and holds the next minor, so `--major` is the deliberate step, after a read of its release notes.

The lifecycle is load, slot, draw:

1. `await loadCharts()` loads the library once. It is idempotent and safe to
   call on every poll (a failed load clears the cached promise so a later call
   can retry), and it resolves a boolean. The grammar is per-capability, so the
   one call fetches the root (Cartesian marks + the DOM host) alongside the
   polar, tooltip and scale subpaths — several chunks, one lazy load.
2. `chartSlot(id, height = 220, series = [])` returns the markup to render: a
   height-bearing box around a `<div id="…">` host that fills it, because the
   host follows its container's WIDTH on its own and is told its height. It
   stamps `series` onto the box as `data-series` so `@omega.js/client`'s
   write-on-change `swap` (`modules/live-page`) sees a data-only change and
   redraws; a host carries no data of its own, so without the stamp the old
   picture would stand.
3. `chart(id, kind, data, options = {})` draws into that id and returns the
   chart host, or `null` when nothing was drawn. `kind` is `'bar'` (with
   `horizontal` for ranked rows) or `'doughnut'`, whose `data` is
   `{ labels, values, colors? }`, or `'stacked'` or `'line'`, whose `data` is
   `{ labels, series: [{ label, values, color? }] }`. `options.ariaLabel` names
   the chart for assistive tech, defaulting to `data.label`, else `'<Kind> chart'`.

A shape the four kinds lack is never a new helper: the page passes
`options.definition(lib, colors, data)`, which returns a TanStack definition it
composed itself from the loaded library parts (`charts`, `polar`, `tooltip`,
`band`, `linear`, `point`) and `chartColors()`, and `chart` mounts that instead
of compiling a kind (`kind` may then be `null`). `resolveDefinition(kind, data,
options)` is the one place that choice is made; the slot, the repaint and the
host bookkeeping stay the helper's either way.

`chartsReady()` is the synchronous check for a render path. Every draw destroys
the host already mounted on that id first (the module keeps a Map of id → host),
so repainting on each poll replaces rather than stacks, and `svgAnimation` is
off for the same reason: a polled page would otherwise spend most of its life
growing bars back out of the axis.

A value axis is labelled in WHOLE numbers: these charts count things, and the
library's own tick policy is a responsive count that lands on 0.5 on a small
domain. The helper supplies integer candidates on the 1/2/5 ladder and a
configured `[first tick, last tick]` domain, so the axis ends exactly on its
ticks; zero always stays on the axis, and a negative reading widens the span downwards.

A tooltip names the THING being read, never the channel it rode in on
([#800](https://github.com/omegajs-dev/omega/issues/800)): a bar says
`label: value`, a stacked segment and a line reading say `series · label: value`,
and a doughnut slice adds its share of the whole. The unit travels with the
data — `format: { prefix?, suffix?, decimals? }` on any kind's data argument,
plain JSON so a page carrying chart data alone can hold it — and it prints in
the tooltip AND on the value axis, so a money chart says `$` in both places.
Stated `decimals` are exact (`$7.00`); unstated, a count prints as itself and a
fraction gets at most two places. A page with JS may pass
`tooltip: (point) => string` to take the whole line over, where `point.datum` is
the row the mark drew (`{label, value}`, plus `series` on a stacked or line
chart, plus `fraction` on a doughnut).

`chartDefinition(kind, data)` — `'bar'`, `'stacked'`, `'doughnut'`, `'line'` —
returns the definition `chart` would draw for that kind, without drawing it. A definition is
renderer-neutral: web's own suite (`test/runtime/charts.test.js`) compiles all four
through `createChartScene` in a real page whose sheet sets the color tokens, and
asserts the geometry in Node. The PAINT is proved on a built page: the sandbox e2e lane's
chart case (`brands/sandbox-brand/test/e2e/cross-stack.serial.test.js` → `window.__omega.drawCharts()`)
fails a chart whose host holds no SVG mark with a non-zero box. An unknown kind
is a programmer error and throws.

Element ids are authored, so `chartSlot` throws on anything that is not a plain
id. When the library did not load, `chartSlot` returns a line saying so in place
of the host instead of leaving a hole, which is why a chart always sits beside
the same figures in a table or statgrid.

Theming: `chartColors()` reads `--omega-ink-muted`, `--omega-line`,
`--omega-accent`, and the categorical ramp `--omega-chart-1` through
`--omega-chart-6` off `:root`, falling back token, then Bootstrap variable, then
a hardcoded color. Those values become the definition's `theme` (axis and
legend ink, gridlines, the categorical palette) and its color scale's `range`.
`resolveColor()` turns a `var(--token)` string into a real color, which is how a
caller passes `colors: ['var(--omega-ok)', …]` to keep STATUS meaning where the
categorical ramp would only say "different". Tokens are read at draw time and
nothing listens for a theme flip, so a light/dark switch lands on the next
redraw.

### graph.js

The same shape, for mermaid diagrams: `await loadGraph()`, then
`graphSlot(id, height = 320, definition = '')`, then
`await drawGraph(id, definition)`, with `graphReady()` as the synchronous check.
`drawGraph` returns the SVG it rendered (also written into the host), or `null`.
The module takes a DEFINITION in and puts an SVG out: composing the mermaid text
is the page's business, because the shapes and words in a diagram are content,
not framework.

`graphSlot`'s height is a FLOOR (`min-height`): the host is empty until the
render lands, so the box reserves the space rather than letting the page jump,
and a taller diagram still grows past it. The definition is stamped as
`data-series` for the same `swap` reason charts stamp their series, and ids are
validated the same way.

`graphTheme()` resolves the live tokens into mermaid `themeVariables` for the
`base` theme: ink, both surfaces, `--omega-line` for edges, `--omega-accent` for
the node outline, and the same `--omega-chart-1` through `--omega-chart-6` ramp
charts read, mapped onto mermaid's `cScale0` through `cScale5` and `pie1` through
`pie6` slots (an unset slot is left out so mermaid derives its own). Mermaid
paints with literal colors, so nothing is ever handed a `var()`. `drawGraph`
initializes per render (`startOnLoad: false`, `securityLevel: 'strict'`,
`suppressErrorRendering: true`) because the tokens are read per render, and it
throws on a definition that does not parse: diagram text is authored, so a syntax
error in it is a programmer error and says so instead of drawing nothing.

## The auth cluster (`libs/auth/`)

- The three auth pages (`/signin`, `/signup`, `/reset`) share nearly all of their logic, so the page modules import one orchestrator and the flows live in focused modules beside it.
- `auth/index.js` builds a shared context object (`{ formManager, useAuthPopup, pending }`) and passes it explicitly to every flow that needs it.
- The email field of all three is marked `autocomplete="username"`, the word for the name of a saved account, so a browser offers the accounts it has saved. A contact or newsletter form keeps `email`. The words of every other field: [client/modules.md](../client/modules.md#what-a-field-asks-for).
- The boot order is the orchestrator's whole job. Inside `omega.dom.ready()` it goes through these steps:
  1. `?authSignout`, then `?authCustomToken`, then `?authPrivateKey`. It stops when either sign-in took over, since the page is leaving.
  2. The page's form, from the `data-page-path` suffix, its fields disabled.
  3. A returning OAuth redirect. It stops when one was handled.
  4. The subdomain policy. Where a brand has it, it waits until the page knows who is signed in. It stops when the page moves to the brand's own host.
  5. `formManager.ready()`.

### The social buttons

- `/signin` and `/signup` draw one button for each provider the brand has on, `auth.providers` in its config ([config.md](../shared/config.md#sign-in-providers-authproviders)), through one include, `frontend/components/social-sign-in.html`. With none on, the word "or" goes too.
- A button carries Firebase's own id (`google.com`) as `data-provider`, which is what the sign-in code asks Firebase for.
- Every message calls a provider what its button says: `providerName(id)` reads the same config.
- **A provider is refused when its address has an account already.** Firebase does not say how that account signs in, so the page names both ways on. The person signs in the way they did before, or gives the password once and the provider is connected.

### An account made by accident

- Google makes an account for whoever signs in with an address that has none. On `/signin` nobody asked for one, so the page takes it back: the backend deletes it, the session ends, and the form says that the account does not exist.
- **Only a site with a backend takes one back**, since the backend alone deletes an account. A website with none has no terms to hold, so the account stays and the person is signed in.
- When the request fails, the browser marks the uid and asks again on a later visit ([#703](https://github.com/omegajs-dev/omega/issues/703)). The account alone does not tell: every new one has no consent record until its ticks are sent.
  - `core/js/core/auth.js` retries for that uid alone, once its account was read. One that has agreed to the terms is never touched, and a deliberate sign-up clears the mark before Firebase is called.
  - A second failure signs the person out, reports it and keeps the mark for the next visit.
- Somebody else who signed in meanwhile stays signed in, is told nothing, and is led on once the request is over.

### The way back after a sign-in

- Any page names the page to come back to in `returnUrl`, on a link to an auth page: `/signin?returnUrl=/pricing`.
- The auth page keeps that address for the browser tab the moment it opens, so no link inside the page has to carry it on. A new visitor who is told to sign up first lands on the right page after it.
- A sign-in link that names no page leads back to the page it sits on, when that page is on the same site and is no auth page.
- Every way of signing in ends in one call, `followReturnUrl()`. It checks the address, forgets the tab's copy and replaces the page, so Back never shows the form to somebody signed in.
- An address counts only on this host, on one in `validRedirectHosts`, or as the brand's own app (`<brand.id>:`). In development one on this computer counts too. Any other address is refused and the page's `redirects.authenticated` is used.
- `/reset` hands the address on in the mail, so the way back holds on another device.
- `switchAccount()` leaves a page to sign in as somebody else: `/signin` signs the person out, Google shows its account list, and the way back leads to the whole address. The checkout's "Switch account" and `/token`'s "Use another account" both call it.
- Back and Forward never show a form with an old answer: the pages somebody signs in through load again when the browser brings them out of its cache.

### The `/token` page

- The one page a program signs in through: the brand's desktop app and its browser extension get a sign-in token, an OAuth program (the MCP sign-in) a code.
- It asks every time, somebody signed in already included: who wants to sign in, and as which account. Nothing is made or sent before the person presses "Allow". "Use another account" leads to `/signin` and back.
- It names the program by the address the answer goes to, never by a name the program gave itself.
- It refuses an address that is not a page to come back to (above). An OAuth program needs `https`, or an address on this computer. Inside a frame it shows no button at all.
- With a `returnUrl` the token goes there as `?authToken=`. With none it stays in the page's own address, where the extension's background finds it.
- The rest of that address is left alone. So the one-time value an app sent along comes back to it, and the app takes no other answer ([client/modules.md](../client/modules.md#sign-in-of-an-app-sign-injs)).
- No analytics provider runs on it, since its address can hold a token ([analytics.md](../shared/analytics.md#consent)), and no visit to it is [recorded](../shared/monitoring.md#recorded-visits).

### The terms

- The backend says whether a person has agreed (`state.termsRequired`, [client/modules.md](../client/modules.md#the-activity-request-activityjs)). When they have not, `core/js/core/auth.js` leads them to `/agree` from whatever page they are on, and `/agree` leads back. On a brand with no backend nobody is led there.
- These pages stay open before that: `/agree`, `/terms`, `/privacy`, `/cookies`, `/contact` and `/portal/email-preferences`, with their translated copies.
- On `/agree` a person agrees, signs out or [deletes the account](#deleting-the-account). Its two boxes are the ones of `/signup`, one shared include (`frontend/auth/consent.html`).
- The ticks of a sign-up wait in the tab, then under the new account's uid, until the backend has them. So on a shared computer they never count for somebody else.

### Deleting the account

- The form asks for the word `DELETE`, sends the request for the person who pressed and signs out.
- **While a payment service charges for the plan nothing is asked and nothing is sent.** Both pages say one sentence, that the plan has to be cancelled first, by `auth.user.charged`. The backend has the last word, since it alone asks the payment service ([when an account may end](../backend/personal-data.md#when-an-account-may-end)).
  - The account page shows `#delete-plan-notice` in the place of the form, with a link to `#billing`. Once the plan is cancelled the form is back, with no reload.
  - `/agree` links to `/contact`, since the billing page lies behind the terms.
- With somebody else signed in by then nothing is sent. Whoever signs in after that keeps their session, and gets no notice of it.

### The question after a sign-in

- The first calm page after a sign-up or a sign-in asks about notifications at once ([when a person is asked](../client/modules.md#when-a-person-is-asked)). A calm page is one with no `autoRequest: 0`.
- Pressing a button of the sign-in or sign-up form leaves the mark `justSignedIn` in the tab. It lives through the trip to Google and over the pages that ask nothing, `/token` alone excepted, and the page that asks takes it off.
- Somebody who was signed in already pressed no button. So no page asks them at once.
- The mark goes where the person did not sign in to stay:
  - as `/token` opens, whatever they answer there: they signed in for an app, the extension or an OAuth program;
  - as the way back after a sign-in leads to another site;
  - as an address signs somebody in ([below](#sign-ins-by-address)), where an earlier try of the form had left one.
- The page asks only once the backend has said that the person agreed to the terms. Without that word nobody is asked, and the mark stays for the next page.

### The modules

| Module | What it is | Key exports |
|---|---|---|
| `auth/index.js` | The orchestrator: owns the boot order above and picks the form by matching the final segment of `data-page-path`. Imported by the `/signin`, `/signup`, and `/reset` page modules | default export: a function |
| `auth/forms.js` | FormManager wiring for the three forms (built with `autoReady: false`, since the boot sequence calls `ready()` itself), the shared validation that only checks email and password when the pressed button's `data-provider` is `email`, and the provider-aware submit handler. A sign-up keeps its ticks (`auth/terms.js`) BEFORE any Firebase call, so they survive the redirect after it | `initializeSigninForm`, `initializeSignupForm`, `initializeResetForm` |
| `auth/email.js` | Email and password flows. Signup falls back to signing the user in when the address is already in use; reset reports success even for an unknown address, to avoid email enumeration; and each error lands on the field it belongs to (Firebase collapses wrong-email and wrong-password into one code, so both fields get the shared message) | `handleEmailSignin`, `signInWithEmail`, `handleEmailSignup`, `handlePasswordReset` |
| `auth/oauth.js` | Provider flows: redirect by default, popup only inside an iframe or with `?authPopup=true`, with a popup-to-redirect fallback on blockers. Also the returning-redirect provider (a one-shot sessionStorage marker makes a redirect that came home empty loud instead of silent) and the reversal of [an account made by accident](#an-account-made-by-accident), whose uid it marks for `auth/orphan.js` when the delete fails. A provider refused because its address has an account already: the page names both ways on ([above](#the-social-buttons)) | `shouldUseAuthPopup`, `handleRedirectResult`, `signInWithProvider`, `connectPendingProvider`, `reverseAccidentalSignup` |
| `auth/orphan.js` | The end of [an account made by accident](#an-account-made-by-accident). `deleteAccidental(uid)` has the backend delete it and ends that session alone. The rest is for a delete that failed: the mark in `omega.storage`, and the retry | `markOrphanedAccount`, `clearOrphanMarkers`, `retryOrphanCleanup`, `deleteAccidental` |
| `auth/request-deletion.js` | `requestDeletion(uid, reason)`: the one call of `DELETE /omega/user`, for the form and for an account made by accident. It is sent for that person alone, and it rejects with the backend's refusal. A page waits `DELETION_TIMEOUT_MS` for a deletion, an admin's of somebody else too | `requestDeletion`, `DELETION_TIMEOUT_MS` |
| `auth/return-url.js` | The one way back after a sign-in (above): keeps the address for the tab, checks it, leaves for it. It also keeps, under `authPages`, the auth pages the tab has opened, a brand's own among them, so none of them is ever the page to come back to | `keepReturnUrl`, `keepPageBefore`, `readReturnUrl`, `followReturnUrl`, `switchAccount` |
| `auth/routes.js` | The routes of omega's own sign-in pages and of the short links that lead to them (`/login`, `/join`, ...) | `AUTH_PAGES`, `isAuthRoute`, `pageOf` |
| `auth/terms.js` | The terms (above): the two boxes, the ticks of a sign-up until the backend has them, and the pages open before a person agrees | `OPEN_BEFORE_TERMS`, `isOpenBeforeTerms`, `readTicks`, `keepTicks`, `claimTicks`, `validateConsent`, `clearConsentErrorOnChange` |
| `auth/arrival.js` | [The question after a sign-in](#the-question-after-a-sign-in): the tab's mark, and what `core/js/core/auth.js` runs for each new person who stays on a page. With no mark, or on a page that asks nothing, it only ties a browser that allowed notifications to the person | `markSignIn`, `forgetSignIn`, `askAfterSignIn` |
| `auth/delete-account.js` | The form that deletes the account of the person signed in, behind the account page's own section and the link on `/agree` ([what it does](#deleting-the-account)). `isPlanRunning(error)` tells the refusal for a plan that is still charged, the page's own or the backend's, from any other | `setupDeleteForm`, `isPlanRunning` |
| `auth/somebody-else.js` | Who an answer finds on the page, since another person can sign in while it is on its way: `isStillHere(uid)` for an answer that is drawn, opened or kept, and `isSomebodyElse(uid)` for work that ends the session. Both answer a promise: whoever is still signing in is waited for | `isStillHere`, `isSomebodyElse` |
| `auth/sign-in-address.js` | The address a sign-in starts at, from any page: `/signin` with this whole address to come back to, a sign-in token taken out of it | `signInAddress`, `addressToReturn` |
| `auth/session-params.js` | The URL-parameter session behaviors, below | `handleAuthSignout`, `handleCustomTokenSignin`, `handlePrivateKeySignin`, `checkSubdomainAuth` |
| `auth/address-credentials.js` | Takes out of the page's address, before anything else on the page runs, what nobody else may read: a sign-in token or key, and what two pages' own links carry ([below](#sign-ins-by-address)). The page that needs one asks with `takeCredential(name)` | `holdsSignIn`, `takeCredential` |
| `auth/provider-name.js` | What a person reads for a way to sign in, by Firebase's id: the name its button carries, else omega's own word for one no config names (`Password`, `Apple`), else the id | `providerName` |
| `auth/errors.js` | Pure Firebase error translation, no DOM and no form state: which codes belong on the password field, the short message for each, which codes are user-caused and therefore never worth a Sentry capture, and pulling a `@omega.js/backend` blocking-function message (rate limit, disposable email) back out of the opaque `auth/internal-error` blob | `isPasswordError`, `passwordErrorMessage`, `isUserError`, `extractBlockingFunctionMessage` |
| `auth/tracking.js` | GA4, Facebook Pixel, and TikTok Pixel events for the three auth outcomes | `trackLogin`, `trackSignup`, `trackPasswordReset` |
| `auth/password-toggle.js` | The password eye, registered once as the `password-toggle` click trigger on `@omega.js/client`'s shared trigger registry ([#16](https://github.com/omegajs-dev/omega/issues/16)). `core/js/main.js` calls it, so it is armed on every page before any page module runs, and delegation covers input groups rendered after boot | `setupPasswordToggle` |

### Sign-ins by address

- `?authSignout=true` signs out, then takes the parameter off, so a reload does not loop.
- `?authCustomToken=…` signs in with a custom token (an admin's "sign in as", `omega auth:token`). It leaves the page itself, for the address to come back to.
- `?authPrivateKey=…` is the durable-URL lane, for an OBS dock, a kiosk or a bookmark. A custom token expires in an hour, so the key buys a fresh one at `POST /omega/user/token` on every load. It is never logged, notified or captured.
- **Both credentials leave the address as the page's script loads**, on every page, ahead of all else it runs. So no analytics provider, no kept first page and no address to come back to ever holds one. An old `?authToken=` goes the same way.
- **What two pages' own links carry leaves the address the same way**: `code` and `state` of `/connections/callback`, `email` and `sig` of `/portal/email-preferences`.
  - The values stay in the page's history entry, so a reload still has them.
  - The list is by page. Any other page keeps a `code` or an `email` of its own in its address.
- A sign-in by address that fails shows why and gives the page back, so its form works.
- `client.auth.config.allowSubdomainAuth: false` moves a page on a subdomain of `brand.url`'s host to that host, path, query and the address to come back to kept. Any other host stays, as every page does where no `brand.url` is known.

## See also

- [docs/web/index.md](index.md) for the framework guide, including the bundler
  aliases and the conventions charts, graphs, and the log tag are pinned by
- [docs/shared/theming.md](../shared/theming.md) for the `--omega-*` tokens the
  chart and graph helpers read
