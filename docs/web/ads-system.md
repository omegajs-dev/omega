---
status: ratified
created: 2026-07-20
---
# OMEGA Ads System — spec (RATIFIED with amendments, Ian 2026-07-20)

> Queue item (b), Ian 2026-07-20: ads are "super important" — provider ads first (AdSense), in-house/fallback ads hostable on the parent company OR the brand itself. Grounded in the legacy survey (vert.js, promo-server-website/backend, UJM adunits, `ultimate-jekyll-manager/plans/unified-vert-ad-units.md`).
>
> **Ian's amendments (2026-07-20)**: (1) Detection is a FULL REWRITE — don't preserve the legacy poll mechanics, just the behavior: adblock detected OR no-fill for any reason → in-house fallback. (2) Serving is RUNTIME (function/Firestore read), not build-time — cost handled by an in-memory inventory cache in the function (TTL ~5 min → one Firestore read per instance per interval, not per impression). (3) `weight` required; RELEVANCE required: contextual targeting v1 (per-ad tags × the requesting brand/page's tags, match-score × weight) — no user tracking; viewer-level targeting is a later layer on the same scoring. (4) Company model confirmed: ITW Creative Works is the company; legacy brands (soundgrail, sweet-saucy, …) eventually migrate and look to the COMPANY for ads etc. promo-server.itwcreativeworks.com stays online untouched until that migration; its inventory imports into the company module then.

## What the legacy system got right (preserved)

- The **fallback ladder**: provider fills → shown; unfilled / timeout / script-load-failure → in-house unit → nothing. No adblock library, graceful always.
- **Origin-validated postMessage** with a tiny fixed vocabulary (set-dimensions, click) + sandboxed iframe.
- **Fail-closed redirect validation** (origin+pathname allowlist) and UTM-tagged click-throughs.
- **Lazy rendering** — units cost nothing until near-viewport.
- **One SSOT for the publisher ID** feeding both the ad tag and `ads.txt`.
- Per-ad **whitelist/blacklist + enabled** flags; client-side shuffle rotation.

## What it kills by design

1. **The vert.js parked-build problem**: the legacy client was a standalone IIFE that could not share the page's runtime instance without a second copy of it. The new client is a **`verts/unit` SECTION**: its `section.js` rides the §7 main-bundle lane (DOM-presence init) and receives the page's one `omega` instance like every other section. `core/js/modules/vert.js` and the `adunits/*` includes die.
2. **The self-refresh "chrome-error" bug**: rotation lived INSIDE the cross-origin iframe (a sleep/offline refresh strands `chrome-error://` with no JS left to recover). New rule: **the HOST owns all lifecycle** — rotation timer, staleness recovery (`visibilitychange`/`online` → reload iframe if stale), fill monitoring. The iframe only renders and reports.
3. **Raw hardcoded consumer iframes** (the Tabblar antipattern): every surface gets the same first-class unit — web via the section, desktop/extension via the shared client's verts module bound to a `data-omega-vert` element (mirrored-implementation rule).
4. Cargo-cult remnants: the dead `popupads.js` "detector" stub, duplicated AdSense in-feed layout keys (one JS-side table), allow-all Firebase rules.

## Config (omega.json5 — provider-discriminated, D12 shape)

```json5
advertising: {
  providers: {
    adsense: {
      client: 'ca-pub-XXXX',            // the ONE adsense switch: ad tag + ads.txt + the managed account (SSOT)
      displaySlot: '…', inArticleSlot: '…', inFeedSlot: '…', multiplexSlot: '…',
    },
    inhouse: {
      source: 'company',                 // 'self' (this brand's backend) | 'company' (parent's api) | full URL
    },
  },
  fallback: 'inhouse',                   // provider role to fall through to; false = none
  tags: ['music', 'audio-tools'],        // this brand's contextual tags (targeting match input)
}
```

- Shared-section key, overridable per target. Key presence enables; no keys = no ads anywhere.
- **One switch, one polarity** ([#527](https://github.com/omegajs-dev/omega/issues/527)): `client` presence decides EVERYTHING adsense — the manager service reconciles the account it names, the ad units render off it, and `ads.txt` carries the record. No key set it out. There is no `units` gate and no provider `enabled` gate: a second switch is how one config told the manager "stop managing" while the site kept serving ads off the same id. The managed-but-ad-free brand is deliberately inexpressible — such a brand omits the block, and the account is managed by hand. This is case 1 of the gating doctrine in [docs/shared/config.md](../shared/config.md#feature-gating-polarity-527).
- The house/promo lanes are independent of adsense: a brand with no `client` still fills its slots from in-house inventory if it configures any, and the promo lane still terminates the ladder.
- `source: 'company'` resolves through the config company layer to the parent's api URL — sub-brands inherit the parent inventory with one word. `'self'` serves the brand's own inventory. **No hard company requirement** (Ian): a brand alone is fully functional. In DEV mode every source resolves the local stack, `company.url` included — dev makes no live server hits (ratified, [#34](https://github.com/omegajs-dev/omega/issues/34); the mechanism note lives in [docs/shared/config.md](../shared/config.md)).
- Legacy `advertising.<provider>` flat shape already converts via the existing migrate lane (`advertising.providers.*`).

## House inventory — a backend module (modern replacement for the Jekyll-file verts)

- **Firestore collection `verts`**: `{ enabled, title, description, button, link, image, footer, weight, targeting: { sites: [], categories: [], keywords: [] }, whitelist: [], blacklist: [], metadata }` — the legacy frontmatter shape, DB-backed + targeting. Public-read via routes only (no direct Firestore reads from foreign origins).
- **Selection scoring**: eligibility (enabled + white/blacklist + never-advertise-self) → contextual match score (ad `targeting` tags vs the request's `tags` — brand-configured + page context) → weighted random among the top scorers (`weight`, default 1). No tags anywhere = pure weighted shuffle (legacy behavior).
- **Inventory cache**: the serve route holds the `verts` collection in function memory (TTL ~5 min) — runtime serving at ~zero Firestore read cost per impression (Ian's ruling: runtime read is correct; this makes it cheap).
- **Routes** (built-in, `/omega/verts/*`):
  - `GET /omega/verts/serve?parent=<host>&…`: selection (filter enabled + white/blacklist + never-advertise-self, weighted shuffle) → the rendered unit page (self-contained HTML: card layout, dimension reporting, click postMessage). Serves from the backend's hosting surface, so 'self' needs only the backend target.
- **One unit document, one renderer**: every vert unit document comes from `@omega.js/client`'s `modules/vert-document.js` — the serve route maps a stored vert onto it (the backend holds no template of its own; the CJS route pulls the ESM module in by dynamic import), and the client's terminal promo lane calls the same function with the house promo data. The look is one media row: thumbnail left, title with a clamped muted description, a hairline, then a muted label ('Sponsored', or the vert's own footer) on the left and the accent CTA button on the right. The card is content-sized — its natural height IS the card height, and the slot preset stays a ceiling the host clamps to, never a floor the card stretches into. A short or narrow slot tightens the row (smaller thumbnail, no description) on a spacing budget that keeps the compact card under the leaderboard ceiling — the shortest preset, the one a taller card would be cropped by; a skyscraper-shaped slot stacks. Colours are literal pairs per theme inside the document; the accent pair is an option, defaulting to neutral ink for served verts and passing the omega indigo for the promo. Every field from vert data is escaped; the single trusted-markup slot (the thumbnail) takes framework constants only. The document declares `color-scheme` (both modes when it follows the OS, the pinned one when a theme is passed) so the canvas the browser falls back to whenever it rasterizes the frame without the root's transparency — first paint, a re-raster on scroll or zoom — matches the card instead of defaulting to light-mode white, which is what showed as white corner notches around the card's radius and a sliver under its bottom edge. The card owns ALL the chrome (background, border, radius) and the host is invisible — the `.omega-vert-unit` element and any theme sheet carry no surface, no radius and no clipping, so the visible box IS the card. Sizing follows from the same rule: the document reports its CARD box (never `documentElement`, which can never measure shorter than the frame it fills), and the host shrinks the frame to it.
  - `GET /omega/verts/redirect?id&parent&brand`: fail-closed, only to the link stored on that vert → UTM'd redirect. View/click events tracked server-side (Analytics lane) — no gtag dependency inside the frame.
  - Admin CRUD rides the standard admin routes + an **admin dashboard card** (list/create/edit/toggle, image via the assets lane).
- **Company mode**: the SAME module on the parent company's backend IS the ad network (promo-server successor). Sub-brands point `source: 'company'` at it. A parent can scope inventory per sub-brand via the white/blacklists.

## Client unit — the `verts/unit` section (+ mirrored surfaces)

- `{% section "verts/unit" %}` with args: `type` (`display`/`in-article`/`in-feed`/`multiplex`/`house`), `size` preset (banner/leaderboard/rectangle/…), optional `vert_id` pin. Neutral json5 defaults; markup is context-free per §sections doctrine.
- `section.js` (§7 presence-init, `(el, { omega })`):
  1. Lazy: IntersectionObserver arms the unit near viewport.
  2. Provider lane (FULL REWRITE — Ian: don't trust the legacy mechanics): adblock detection first (script-load failure of `adsbygoogle.js` IS the detector — no bait divs, no separate library); blocked → straight to fallback. Otherwise build the `<ins>` and await fill via a `data-ad-status` attribute observer (MutationObserver + timeout, not a 100ms poll) — `filled` → done; `unfilled`/timeout → fallback lane (if configured).
  3. Fallback lane: sandboxed iframe → resolved inhouse source's `/omega/verts/serve`; origin-validated postMessage (set-dimensions/click); HOST-side rotation + staleness recovery.
  4. Paying users: unit hides on `auth.user.active` via the standard bindings.
- Desktop/extension: no AdSense (policy/no-web-context). The client base class ships the same fallback-lane logic as its `omega.verts` module, binding `data-omega-vert` elements straight to the house/company inventory. Web section uses the same module under the hood (one implementation, three surfaces).
- `ads.txt`: web build emits it from `providers.adsense.client` when present (closes the parity-gap item) — the same presence that renders the units, because the file is the declaration that this domain sells inventory through that account.

### Google's ads wait for a yes

- **Google's ad script loads on a website only while the visitor allows marketing**, by the same record as every other marketing script ([analytics.md § Consent](../shared/analytics.md#consent)). `render()` of `omega.verts` is the one way to that script, so the section, the blog's own slots and a brand's own call are all covered.
- **With a no, or no answer yet**, no request goes to Google. The slot shows what it shows when Google has no ad to give: the brand's or its company's own ad with `advertising.fallback: 'inhouse'`, else omega's promotion. No slot is ever empty.
- **A yes given later fills the slots of that page with no reload**: those in view at once, each other one when it comes near. Until then a slot keeps its own ad. A slot taken out of the page meanwhile gets nothing.
- After a later no an ad that is there stays until the next page, and a slot that is drawn then shows an own ad.
- With `client.consent.enabled: false` in a place that needs a yes nobody can say one, so no Google ad loads there.
- `omega.verts.unmount($el)` ends one slot and leaves it empty, so `mount($el)` works on it again.
- An app and an extension show the brand's or its company's own ads alone, so nobody is asked there.
- Which ads Google shows to visitors from Europe behind omega's banner: [manager/advertising.md](../manager/advertising.md#ads-for-visitors-from-europe).

### Automatic placements (#44 items 24/25, 2026-07-31)

- The AUTOMATIC placements — blog post in-article unit, blog index in-feed unit, mid-article insertion (`[slug].js`, every 4th paragraph), and the dashboard rail slot — are build-time gated on `site.advertising`: no advertising config, zero vert markup. Hand-authored `{% section "verts/unit" %}` calls stay ungated — an author who writes the tag asked for it.
- A post opts out with `verts: false` frontmatter: suppresses the layout unit and stamps `data-omega-verts="false"` on the article, which the mid-article inserter honors.
- The dashboard rail slot keys on the sidebar data's `bottom.vert.enabled` AND `site.advertising`; the admin sidebar carries no bottom block, so staff surfaces stay vert-free.
- Visual QA: `/test/libraries/verts` shows every format and size preset with the literal producing tag and a config-state banner.
- **A unit follows the PAGE's theme, not the OS**: mount reads `data-bs-theme` off the root element and passes it into both lanes — the house serve URL's `theme` param and the promo document's `data-theme` stamp — so a site toggled dark on a light machine renders dark cards. A host's own `data-omega-vert-theme` pins the frame and wins; nothing stamped anywhere leaves the frame on its own `prefers-color-scheme` branch. A flip AFTER render re-stamps every live promo frame from one `MutationObserver` on that attribute (a `srcdoc` assignment, zero network); a house frame keeps the theme it mounted with, because re-theming it would mean re-fetching it.

- **The ladder ends in the promo, never in nothing** (Ian's QA ruling 2026-07-31): when every configured lane fails (provider no-fill/blocked AND the fallback source unresolvable or unreachable), the unit renders the built-in omegajs.dev promo at the slot's reserved size. The promo is a REAL unit, not a stub: the same sandboxed iframe (`title="Sponsored"`, the house sandbox set minus `allow-same-origin`, which a srcdoc frame cannot safely carry), the same `omega-vert:set-dimensions` / `omega-vert:click` postMessage vocabulary, the same host-owned sizing and max-height clamp, and the same `target="_blank" rel="noopener noreferrer sponsored"` link contract the backend-served unit uses. Its document comes from the SAME renderer a served vert's does (`@omega.js/client`'s `modules/vert-document.js`) — only the trusted inline-svg thumbnail and the indigo accent are promo-specific. The difference is delivery: the document arrives inline by `srcdoc`, so the lane makes ZERO network requests and carries literal colours per theme (css variables do not cross the frame boundary, so it holds in light, dark, and on an unthemed page). Because a sandboxed srcdoc frame posts with origin `null`, the host validates the promo frame by `contentWindow` identity; the house lane's origin check is untouched. `omega-vert:no-fill` still fires first (nothing was sold), then `omega-vert:promo`. A unit never renders empty.

### Click tracking and UTM (#44, Ian's QA 2026-07-31)

- **Every click destination is UTM-tagged automatically**, both lanes, through one tagger: `applyVertUtm` in `@omega.js/client`'s `modules/vert-document.js`. The promo lane tags its own `https://omegajs.dev` link in the browser (`utm_medium=omega-vert`, `utm_campaign=omega-promo`, `utm_content=<the slot's size preset>`); a served vert is tagged by the backend redirect route on the STORED link (`utm_medium=omega-vert`, `utm_campaign=<vert id>`), which is where the final destination is known.
- **`utm_source` is the HOST brand's `brand.id`** (Ian's ruling 2026-07-31), with the parent host as the fallback when no id is available. The promo lane reads the id straight off the client's own config; the house lane sends it to the backend as the serve URL's `brand` param, the serve route stamps it on the redirect URL it builds, and the redirect route tags the stored link with it. Targeting is untouched: `?parent=<host>` still flows exactly as before (eligibility, postMessage origin, and the utm fallback), and only the tag's value changed. The backend accepts a `brand` value only when it matches `brand.id`'s own slug pattern, so nothing caller-supplied can write free text onto an advertiser's URL.
- **Existing params win.** The tagger only fills keys the URL does not already carry, so an advertiser's own tagging survives verbatim and nothing double-appends. Non-http(s) or unparseable values come back untouched.
- **Analytics fires HOST-side, on the click message.** Analytics cannot run inside a cross-origin frame, which is why the legacy stack bounced every click through a top-level forward page (`/verts/redirect`) that fired a `vert_redirect` gtag event, waited on the event callback, and only then navigated. The new unit already forwards clicks OUT of the frame, so the host handles it: on `omega-vert:click` the host fires `vert_click` through this brand's own `@omega.js/client` analytics with `vert_id`, `vert_lane` (`house`/`promo`), `vert_campaign`, `vert_slot`, and `vert_source`. **There is no forward page and there never will be one** — no interstitial, no navigation delay, and the server-side `verts/redirect` analytics event still records the same click from the other end.

## Sequencing (proposed)

1. Backend module (collection + serve/redirect routes + tests) — provable offline via emulator.
2. Client ads module in `@omega.js/client` + the web `verts/unit` section (§7 lanes, goldens, showcase entry).
3. Admin CRUD card.
4. Desktop/extension `data-omega-vert` binding.
5. Retire `core/js/modules/vert.js`, `adunits/*` includes, the assets.js skip-guard note; blog `[slug].js` flips to the section. (DONE)
6. Company-mode proof on the playground (OMEGA Playground serves, a second in-repo brand consumes). (DONE: root `npm test` / test/e2e/verts-company.serial.test.js; The Daily Build carries the standing `source: 'company'` + `company.url` config)
- AdSense LIVE verification stays gated behind the real publish (Ian 2026-07-14: AdSense console needs the published site).

## Resolved questions (Ian 2026-07-20)

1. Serve surface: backend routes (`/omega/verts/serve`), runtime reads — ratified (with the in-memory cache).
2. Weight: required, default 1, composed with contextual match scoring.
3. Legacy promo-server: site stays online untouched until the ITW brands migrate to OMEGA; inventory imports into the ITW company module at that migration.

## Naming: vert (cp258, Ian's ruling 2026-07-21)

Adblock-safe naming: the ad system speaks **vert** EVERYWHERE at runtime (paths `/omega/verts/*`, DOM `data-omega-vert*`/`.omega-vert-unit`, Firestore collection `verts`, postMessage `omega-vert:*`, client `omega.verts`/`Verts`/`VertUnit`, section `verts/unit`, admin `/admin/verts`). Only ads.txt, Google's own ad* tokens (adsbygoogle, `data-ad-*`), and the `advertising` config key say "ad". This plan file keeps its historical name.
