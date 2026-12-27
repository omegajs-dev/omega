# The assets service — the brand's derived visual collateral

The `assets` service generates everything derived from the brand's logo sources: the wordmark
and combomark, colour and black SVG variants with PNG size ladders, the PSD templates and
their exports, the macOS/Windows app icons and the social profile icons.
It runs on the BOOT lane too — `omega dev` and a brand-root `omega deploy` both redistribute
it — because it is local file work the target legs consume.

- **Sources** are committed collateral: `assets/logo/*.svg`, `assets/templates/*.psd` and the `brand.font` file, each in the brand repo or its company tree, the brand's own winning ([the ruling](../shared/rulings.md)).
- **Derived files** land in the gitignored `.omega/assets/`.

**What a deployed site gets.** Nothing from `.omega/assets/`. A web build takes its brand
image through the one lookup order of [`@omega.js/devkit/brand-image`](../devkit/index.md):
the target's own file, then `assets/logo/brandmark.svg` at the brand or its company, then the
framework default. It derives the favicon set, the brandmark png and the social image it lacks into the
brand's cache and its build output, never into the target's source
([docs/web/index.md](../web/index.md), the static channel), so this service need not run
before a deploy and nothing it makes rides the snapshot. The `social-icons` operation and the
web build share one social-square recipe (`makeSocialSquare`).

## What it reconciles

| Operation | What it does |
|---|---|
| `logo-gen` | Wordmark + combomark SVGs from the brandmark and `brand.font`, text rendered as PATH OUTLINES so the SVGs are self-contained. Missing-only: one the brand or its company holds (possibly hand-tuned) is never generated over, and a generated one lands in the brand. The service renders the path data itself, since opentype.js rounds a coordinate sitting within float noise of an integer to NaN and truncates the glyph there ([#916](https://github.com/omegajs-dev/omega/issues/916)), and a path that still carries NaN or Infinity fails the run naming the font file and the text rather than writing a sliver. |
| `process` | Per logo source: the colour SVG as-is plus an all-black conversion, exported as SVG + PNGs at every ladder size. |
| `templates` | Resolves each `assets/templates/<name>.psd` at the strongest level holding it ([the ruling](../shared/rulings.md)): the brand's own, else its company's, never copied. Replaces the logo and text layers in memory, exports the PNGs, and writes the PSD back only when the brand holds it (replaced text shows once that PSD is saved in Photoshop). |
| `icons` | macOS `.icns` and Windows `.ico`, from the composited `icon.png` the templates op produced when there is one, else the brandmark. |
| `social-icons` | The square brandmark centred on white with padding, for profile pictures, through the shared `makeSocialSquare`. |
| `reconcile` | Deletes the files inside the operations' own output dirs that the brand's current sources no longer derive ([#636](https://github.com/omegajs-dev/omega/issues/636)) — dropping `assets/logo/wordmark.svg` takes its variants and ladders with it. Runs last, so everything this walk generated is already derived; the derived NAMES come from the same lib the writers generate from (`lib/derived.js`). The brand's committed sources are never touched. |

## Config

- `assets.enabled: false` (or `assets: false`): skip.
- `brand.font`: a font FILE NAME without extension, resolved from `assets/fonts/` at the
  strongest level holding it (the brand's, else its company's, else omega's own), then the
  system font dirs. omega ships one font, `Inter-Bold`. No font configured means nothing to
  generate a wordmark with (noted and passed); configured but not found is an ERROR, since the
  config intent failed.
- `brand.name`, `brand.images.brandmark` and the other brand values the templates read.

**Credentials** (optional): `MRLOGO_SERVICE_ACCOUNT` / `MRLOGO_API_KEY` / `LOGO_API_ID_TOKEN`
are the product-service ladder for AI brandmark generation via MrLogo when neither the brand nor
its company has an `assets/logo/brandmark.svg` yet; the new one is written to the brand. Zero config options by design: setting a credential IS the
consent to spend the call. Interactive runs ask for optional art direction; dry runs never
mint.

- `MRLOGO_SERVICE_ACCOUNT` is a path: a relative one is the brand's own file, else the one in its company's folder ([server.md](server.md#config-and-credentials)).
- The strongest one set is used, in that order. `LOGO_API_ID_TOKEN` is a sign-in token pasted for one run, since it lives an hour, so no `.env` offers a line for it.
- omega sends none of the three to a target.
- A MrLogo call that is refused leaves the brand without a logo, and the next run asks again.

## The starter logo

- A brand with no logo gets one, so its first website has no empty pictures: a rounded square in `brand.color` with the brand's first letter cut out of it. It needs no key and no network.
- It is written once, to `assets/logo/brandmark.svg`, in the same run that makes everything else from it. A file that is there is never written over. Commit it, and put the real logo in its place whenever you have one.
- It is made only when all of these hold:
  - neither the brand nor its company has an `assets/logo/brandmark.svg`;
  - `brand.images.brandmark` is not set, since such a brand has its logo at an address;
  - no MrLogo key is set. To have MrLogo draw one after the starter, set the key, delete the file and run again;
  - the brand's company is on this machine, since it may hold the logo. Where it is not, the service skips and says so.
- The color is `brand.color`, else omega's blue. The letter is the first letter or digit of `brand.name` the font can draw, else of `brand.id`, in `brand.font` when one is named.
- A dry run says that it would make one.

## The force refresh

The `assets` service is mtime-diffed, so a converged brand rebuilds nothing; `omega manage --reset-assets` ([#214](https://github.com/omegajs-dev/omega/issues/214)) is the force refresh for the cases no timestamp records. It clears the derived cache under `.omega/assets/` before the walk, then the same operations regenerate it and the run names what was cleared. Bare resets both kinds; `--reset-assets=logos` takes the logo variants, app icons and social icons, `--reset-assets=templates` the PSD exports. The brand's committed `assets/logo/*.svg` and `assets/templates/*.psd` are sources, never cache, so they are never touched (the port of omega-manager's `--reset-logos` / `--reset-templates`).

Invalidation IS deletion: `isStale()` calls a missing derived file stale, so removing a kind's
outputs is precisely what makes the same walk regenerate them — no second freshness mechanism
to keep in sync.

## Gotchas

- **The brandmark is the root of every derived asset.** Where no level holds one and
  [no starter is made](#the-starter-logo), the whole service skips.
- **A website built by itself**, before `omega manage`, `npm start` or a brand-root deploy ran, has no logo yet, and neither does a website project outside a brand.
- **A PSD stores each layer's raster.** Replaced TEXT content lands in the layer metadata and
  Photoshop re-renders it on open, so a text change appears in the exports only after the PSD
  is opened and saved once. The LOGO layers are re-rastered here, so they are always current.
- **Manual Photoshop edits persist and re-trigger the pass**: editing a PSD bumps its mtime, so
  the next run re-replaces the logo/text layers and re-exports.
