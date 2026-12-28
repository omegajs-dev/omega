# Verts — house inventory module (adblock-safe ad system)

The backend half of the OMEGA ads system (spec: monorepo `docs/web/ads-system.md`): a brand (or the parent COMPANY — sub-brands point at its api) hosts its own ad inventory and serves self-contained ad units. Providers (AdSense) and the fallback ladder live in the client (`verts/unit` section) — this module is the in-house lane they fall back to.

## Firestore collection `verts`

`{ enabled, title, description, button, link, image, footer, weight (default 1), targeting: { sites: [], categories: [], keywords: [] }, whitelist: [], blacklist: [], metadata }`

Client-inaccessible by rules (the framework's default admin-only lock — proven by `test/rules/verts.test.js`); ALL access rides the routes.

## Routes

| Route | Auth | Behavior |
|---|---|---|
| `GET /omega/verts/serve` | public | `parent, tags, width, height, theme ('' \| light \| dark), vertId` → a SELF-CONTAINED HTML ad unit (inline CSS/JS, light/dark theming, origin-checked postMessage `omega-vert:set-dimensions` via ResizeObserver + `omega-vert:click`, zero timers — the HOST owns rotation/staleness recovery), or **204 on no fill** (the host's fallback ladder moves on). A transient Firestore error while reading inventory also degrades to last-good inventory or a 204 rather than surfacing a 500 on this public route; the cache timestamp is left untouched so the next impression retries. The postMessage target origin PRESERVES an explicit parent port (`localhost:4100` → `http://localhost:4100` via `normalizeOrigin`) — a port-stripped origin would silently drop every report in local dev |
| `GET /omega/verts/redirect?id&parent` | public | fail-closed click hop: 302 ONLY to the ad's STORED http(s) link + `utm_source=<parent>`/`utm_medium=omega-vert`/`utm_campaign=<vertId>`; a utm key the advertiser already put on the link WINS (the tagger only fills what is missing, so nothing double-appends); unknown id or non-http link → 404; caller-supplied URLs are never redirected to. The tagging itself is `applyVertUtm` in `@omega.js/client`'s `modules/vert-document.js` — the same function the client's promo lane tags its own link with |
| `GET/POST/PUT/DELETE /omega/verts` | admin | schema-validated CRUD; PUT edits the fields it was sent only, read through `sentFields()` ([schemas.md](schemas.md#edits-the-fields-the-caller-sent)), each replaced whole (a sent `targeting` is stored exactly as sent) by one `update()` with a `FieldPath` per field (id/created immutable); writes bust the inventory cache |

- `GET /omega/verts` reads one vert by its `id`, or lists them page by page in [the shape every list has](routes.md#the-shape-of-a-records-routes), 100 at a time unless `limit` says fewer.

## Selection pipeline (`routes/verts/utils.js`)

Eligibility (enabled ≠ false → whitelist [fail-closed on unknown parent] → blacklist → never-advertise-self via normalized link-host == parent-host) → optional eligible `vertId` pin → contextual score (overlap count of the ad's flattened targeting tags × the request's tags; no tags anywhere = neutral) → weighted random among the TOP scorers (`weight` default 1).

## Inventory cache

Module-level, shared by serve + redirect: ~5 min TTL in production (one Firestore read per instance per interval — runtime serving at ~zero read cost per impression), TTL 0 under the emulator for determinism, `resetInventoryCache()` on every CRUD write + as the test seam. View/click events track server-side via the standard `analytics.event()` lane (no gtag inside the frame).

## Tests

`test/routes/verts/{selection,cache,serve,redirect,crud,click-destination}.test.js` + `test/rules/verts.test.js`: scoring/eligibility, cache TTL, serve round-trip (200 HTML / 204 no-fill / XSS escaping / port-preserving target origin), redirect fail-closed + UTM, CRUD auth gates, rules lock. The cross-brand company-mode e2e (monorepo `test/e2e/verts-company.serial.test.js`, in root `npm test`) exercises the same routes through a real consumer resolution. Serve/redirect round-trips use raw `fetch` (HTML/302 can't ride the JSON `http` client: mcp-test precedent).
