# Publishing

`OMEGA_IS_PUBLISH=true npm run build` packages AND uploads to extension stores in one step.

## Supported stores

- **Chrome Web Store** (Chrome / Edge / Brave / Opera users)
- **Firefox Add-ons** (AMO)
- **Microsoft Edge Add-ons** (separate from Chrome Web Store — Edge Insiders + corporate environments)

Which stores a publish talks to is the brand's DECLARATION, `targets.<name>.platforms.<chrome|firefox|edge>.formats.store` ([#867](https://github.com/omegajs-dev/omega/issues/867)): presence is the switch and every store defaults on, so a brand drops one with `false`. A DECLARED store with a missing credential is not skipped: the publish refuses, naming the key, the declaration that requires it, and the walk that collects it (`omega manage --service publishing`). A declared store whose LISTING does not exist yet is neither: its zip is on the GitHub release and one manual step prints.

## Setup: two files, one rule ([#893](https://github.com/omegajs-dev/omega/issues/893))

- Each store knows this extension by an ID, and that id is PUBLIC (it is the id in the listing URL every user sees).
- Chrome also asks which account owns the listing: its publisher ID, an identifier and no secret.
- Public values live in config; credentials live in `.env`.

`config/omega.json5`, beside that store's own listing url:

```json5
targets: {
  extension: {
    type: 'extension',
    listings: {
      chrome:  { id: '...', publisher: '...', url: 'https://chromewebstore.google.com/detail/...' },
      firefox: { id: 'extension@example.com', url: 'https://addons.mozilla.org/...' },
      edge:    { id: '...', url: 'https://microsoftedge.microsoft.com/addons/...' },
    },
  },
},
```

The store API credentials go in the `.env` of your company, for every brand of it, or in the brand's own (both gitignored). `npx omega manage --service=publishing` asks for each and saves it there:

```bash
# Chrome Web Store
CHROME_CLIENT_ID="..."
CHROME_CLIENT_SECRET="..."
CHROME_REFRESH_TOKEN="..."

# Firefox Add-ons
FIREFOX_API_KEY="..."
FIREFOX_API_SECRET="..."

# Microsoft Edge Add-ons
EDGE_CLIENT_ID="..."
EDGE_API_KEY="..."
```

`CHROME_EXTENSION_ID`, `FIREFOX_EXTENSION_ID` and `EDGE_PRODUCT_ID` are RETIRED
env keys: nothing reads them, and the brand-root `npx omega migrate` names each one
still in a `.env` with its config home.

## Getting credentials

### Chrome Web Store

1. Create an OAuth client via [Google Cloud Console](https://console.cloud.google.com/) (Web application type)
2. Enable the [Chrome Web Store API](https://developer.chrome.com/docs/webstore/using_webstore_api/)
3. Generate a refresh token via the OAuth flow (one-time)
4. `listings.chrome.id` is the item's 32-letter id: in its listing URL, and on its Package tab in the [Developer Dashboard](https://chrome.google.com/webstore/devconsole)
5. `listings.chrome.publisher` is the publisher ID of the account that owns the item, under Publisher > Settings in the same dashboard
   - Brands that publish from one account share it, so `omega manage` saves it in the company's config when there is one ([company.md](../manager/company.md#where-an-answer-is-saved)), at the same path (`targets.<name>.listings.chrome.publisher`)
   - From there it reaches each brand that declares a target of that name, and a brand without it is untouched. A brand whose extension target has another name is asked for it again
6. With credentials set and either value missing, nothing uploads to Chrome: the publish prints the manual step naming what to set, and goes on with the other stores

### Firefox Add-ons

1. Sign in to [Add-on Developer Hub](https://addons.mozilla.org/developers/)
2. Generate JWT credentials at "Manage API Keys"
3. `listings.firefox.id` IS the manifest's `browser_specific_settings.gecko.id` (AMO uses it as the add-on guid): config is its one home, the package task writes it into the manifest, and a manifest declaring a different one fails the build naming both

> **Settle `listings.firefox.id` before your FIRST publish.** It must stay the same across every release, and an id assigned at submission can never be changed ([#574](https://github.com/omegajs-dev/omega/issues/574)).
>
> - With none declared, it is DERIVED: `extension@<brand.url host>`, or `extension@<brand.id>.extension` when the brand has no url. Only a brand with neither fails.
> - The local scaffold pins that derived id into `config/omega.json5` the first time a verb runs in the target, so a later `brand.url` change cannot move it ([#893](https://github.com/omegajs-dev/omega/issues/893)). A publish writes nothing back.
> - To use an id of your own, declare it before you submit.

#### The FIRST Firefox publish carries the listing metadata ([#884](https://github.com/omegajs-dev/omega/issues/884))

addons.mozilla.org builds the listing from the FIRST version it receives and reuses it on every update, so a publish with `listings.firefox.id` set needs credentials and nothing else. Creating the listing is the one moment AMO demands three more fields, and without them the submission comes back after a green build:

```
WebExtError: Submission failed (2): Bad Request
  "version": { "license": [ "This field, or custom_license, is required for listed versions." ] }
```

So a publish with no `listings.firefox.id` writes `.temp/amo-metadata.json` and signs with `--amo-metadata <path>`:

| Field | Where it comes from |
|---|---|
| `summary['en-US']` | `brand.description`, cut to AMO's 250-character cap with a warning naming the key. Translated summaries follow the same `translations/` the store description already uses |
| `categories` | `targets.extension.categories` in `config/omega.json5`: a list of AMO's own slugs, default `['alerts-updates']` (the most generic one that is not `other`, since AMO has no utilities or productivity slug). A slug AMO does not know fails the build listing the live set, never at the store |
| `version.license` | The target `package.json` `license` field. Absent or npm's `UNLICENSED` lists as AMO's `all-rights-reserved` (what every OMEGA scaffold writes, closed-source commercial); one of `MPL-2.0`, `Apache-2.0`, `MIT`, `ISC`, `BSD-2-Clause`, `GPL-2.0-only`, `GPL-3.0-only`, `LGPL-2.1-only`, `LGPL-3.0-only`, `AGPL-3.0-only`, `Unlicense` passes through; anything else (a compound expression, a deprecated id like `GPL-3.0`) fails loudly with that list |

Chrome and Edge pick their category and license in their own dashboards, so neither lane sends any of this.

### Microsoft Edge Add-ons

1. Sign up for the [Microsoft Edge Add-ons Partner Center](https://partner.microsoft.com/dashboard/microsoftedge)
2. Generate API credentials in the "API publishing" section
3. `listings.edge.id` is the GUID assigned to your extension by Microsoft

## Publish flow

```bash
OMEGA_IS_PUBLISH=true npm run build
```

What happens:

1. `npm run build` runs the full gulp pipeline (build → package → packaged/<browser>/raw + zip)
2. `gulp/tasks/package.js` detects `OMEGA_IS_PUBLISH=true`
3. For each browser, reads the store credentials from `.env` and the listing values from config
4. Uploads the `.zip` via each declared store's API
   - A missing developer key refuses before any store upload
   - A missing listing value prints the manual step (create the listing, upload the zip that is already on the release, set the config path, re-run) and the rest of the run continues
5. Logs success / failure per store, each failed store with its reason (a version the store already holds says to bump `version` in package.json and deploy again); exits non-zero if any upload fails

- Chrome and Firefox upload through a command-line tool that `npx` runs: `chrome-webstore-upload-cli` and `web-ext`.
  - Each runs at one named version, stated in `STORE_TOOLS` in [publish.js](../../packages/extension/src/gulp/tasks/publish.js), so a new release of a tool never changes a publish by itself.
  - The store keys go in the tool's environment, never on its command line, which any program on the machine can read.

## Manual upload

Run `npm run build` without `OMEGA_IS_PUBLISH=true` — you get unsigned `.zip` files per browser under `packaged/`:

```
packaged/
├── chrome/<ExtensionName>.zip
└── firefox/<ExtensionName>.zip
```

Upload these manually via each store's web dashboard.

## CI / GitHub Actions

- A release on GitHub reads the store keys among the repo's Actions secrets. `omega deploy` sends them there from the `.env`, so set none by hand: [what omega sends for no target is deleted](../shared/deploys.md#what-github-keeps-of-your-keys).
- The step of the workflow omega writes:

```yaml
- name: Build + publish
  env:
    OMEGA_IS_PUBLISH:        true
    CHROME_CLIENT_ID:      ${{ secrets.CHROME_CLIENT_ID }}
    CHROME_CLIENT_SECRET:  ${{ secrets.CHROME_CLIENT_SECRET }}
    CHROME_REFRESH_TOKEN:  ${{ secrets.CHROME_REFRESH_TOKEN }}
    # ...same for FIREFOX_*, EDGE_*
    GOOGLE_ANALYTICS_SECRET_EXTENSION: ${{ secrets.GOOGLE_ANALYTICS_SECRET_EXTENSION }}
  run: npm run build
```

No listing id or publisher ID appears there: they are config, and the config rides the checkout.
The block is GENERATED from the env schema anyway, so a brand never types it.

- **The zips also land on a GitHub release** ([#883](https://github.com/omegajs-dev/omega/issues/883)), BEFORE any store upload, so a store that refuses never leaves the release empty.
  - The publish task attaches `extension-<browser>.zip` to the tag `<target name>-v<version>` (`extension-v<version>` for the default target).
  - The repo is the brand's ONE public releases repo, `<brand.id>-releases` under `repo.owner`: the same channel desktop distributes installers through, and where the site's download links point. Nothing names it: it derives from the config.
  - The transport is the `gh` CLI, so the credential is `GH_TOKEN`: the brand's cross-repo token, never the run-scoped `secrets.GITHUB_TOKEN`, which cannot reach another repo.

- **The store credentials are not the only secret CI needs.** A dispatched run has no `.env`, so the Measurement Protocol secret the build BAKES into `OMEGA_BUILD_JSON` reaches the build through the workflow env alone.
  - On GitHub and in the run it has the name it has in the brand's `.env`, `GOOGLE_ANALYTICS_SECRET_EXTENSION`. The build's own verb shortens it to `GOOGLE_ANALYTICS_SECRET`, the name the code reads.
  - The scaffolded `publish.yml` injects it. A build-mode build of a brand that HAS `analytics.providers.google.id` fails loudly when the secret is empty rather than publishing a dead sender ([#582](https://github.com/omegajs-dev/omega/issues/582)).

Same pattern EM uses for its desktop apps. Each store does its own review afterward (Chrome / Firefox: hours to a few days; Edge: typically same day).

## What about Safari?

Safari (Apple) uses a different extension model and requires Xcode-based packaging via `safari-web-extension-converter`. Not currently in scope for @omega.js/extension's auto-publish. Manual conversion + App Store Connect upload is the route.

## Store listing description (`config/description.md`)

`config/description.md` is the Chrome Web Store listing description. When writing or rewriting it, first read `config/omega.json5` (brand), `config/messages.json` (extension name + short description), `src/manifest.json` (permissions/features), and the component JS under `src/assets/js/components/` to understand what the extension actually does — be specific about real features, not generic copy.

The package task renders `{{ brand.* }}` tokens against `config/omega.json5` before writing `packaged/assets/description/<lang>.md` — the English source and every translated variant — so the store listing carries the resolved brand, never a literal token.

**Format:**

```
[emoji] [Key Feature Headline 1]
[emoji] [Key Feature Headline 2]
[emoji] [Key Feature Headline 3]
[emoji] [Key Feature Headline 4]
[emoji] [Key Feature Headline 5]

[Extension Name] is [compelling one-sentence pitch]. [Pain point 1]. [Pain point 2]. [Pain point 3].
If you [target audience description] — [Extension Name] was made for you.

[emoji] How it works
[Extension Name] [brief mechanism description].

[emoji] [Feature 1]: [One-line description]
[emoji] [Feature 2]: [One-line description]
[emoji] [Feature 3]: [One-line description]
[emoji] [Feature 4]: [One-line description]

[Brief usage instructions — 2-3 sentences].
No complicated setup. No learning curve. Just [core value proposition].

[emoji] Why [Extension Name] is a game changer

[Benefit 1 title]: [Description].
[Benefit 2 title]: [Description].
[Benefit 3 title]: [Description].
[Benefit 4 title]: [Description].
[Benefit 5 title]: [Description].

[emoji] The [Extension Name] Difference
Most people either:

[Alternative 1 that's worse]
[Alternative 2 that's worse]

[Extension Name] gives you a [better option description].
[Catchy metaphor with emoji]
[Closing sentence about who benefits].

[emoji] Install [Extension Name] now and [call to action].
[Short imperative sentence].

:money_with_wings: Bonus:
While you're browsing, the extension also finds and applies shopping deals from top partners like Amazon, Capital One, and NordVPN. Get discounts and bonuses without lifting a finger. When you buy through links on our extension, we may earn an affiliate commission.

:locked_with_key: Your privacy is respected — we do not sell or misuse your data. By using our extension, you agree to our terms of service and privacy policy.
When you buy through links on our extension, we may earn an affiliate commission.
```

**Rules:**

- **Keep the Bonus section and Privacy section EXACTLY as shown** — do not modify these
- Name the extension with `{{ brand.name }}` (or its literal name from `config/messages.json`) — the token resolves at package time
- Be specific about features — reference what the code actually does
- Tone: enthusiastic, conversational, persuasive; emojis for section headers and feature bullets
- Feature headlines short and punchy (under 50 characters)
- 300-500 words (excluding the Bonus and Privacy sections)

**After rewriting**, have the user run `npm run build` on their own machine and commit `translations/`: the edited source misses the committed cache, so every language retranslates it, and the saved entries for the old text are pruned (see [translations.md](translations.md)).

## See also

- [build-system.md](build-system.md) — packaging pipeline that produces the per-browser zips
- [hooks.md](hooks.md) — `build:pre` and `build:post` hooks run before/after publish
- [cli.md](cli.md) — env var conventions
