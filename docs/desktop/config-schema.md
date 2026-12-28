# Config schema

@omega.js/desktop validates `config/omega.json5` against the canonical OMEGA schema in **`@omega.js/config`** (vendored into `dist/vendor/config/` at prepare time; also exposed to consumers as `require('@omega.js/desktop/config')`). The shared schema covers the cross-framework sections (brand, cloud, analytics, payment, monitoring, connections, theme, targets); the desktop-specific refinements (app.category, the `platforms` shipping declaration, platforms.windows.signing.strategy, startup.mode, restartManager.*, …) live in the same package's `TARGET_SCHEMAS.desktop` and apply when validating with `{ target: 'desktop' }`. Validation always runs against the RESOLVED config: `targets.desktop` contents land at the top level (see the monorepo's `docs/shared/config.md` for the format).

Validation runs in two places:

1. **`omega.initialize()` (boot, main)**: hard-fails the app at boot if a field it carries is invalid or a required one is missing. So a misconfigured app never reaches the "white window of confusion" phase: it tells you exactly which field is broken.
   - A packaged app does not carry every section. The rules on one that stays in the build, such as `platforms`, are silent here: the build has asked them ([config.md](../shared/config.md#the-browser-subset-one-client-flag-one-omega_build_json-one-buildjs-894-743)).
2. **`build.getConfig()` (every command that reads the config)**: a bad one stops the command there, before anything is bundled, signed or sent, with [the text every target prints](../shared/config.md#validation).
   - That is `dev`, `build`, `package`, `publish`, `deploy`, `release`, `finalize-release`, `sign-windows`, `validate-certs`, `launch` when it is given arguments for the app, and the `omega cdp` commands that look up the app's name.

## Schema entry shape

```js
{
  path:        'brand.id',                     // dot-path into the config
  type:        'string' | 'boolean' | 'number' | 'array' | 'object',
  required:    true | false | (config) => bool,
  match:       /^[a-z][a-z0-9+\-.]*$/,         // string-value regex
  enum:        ['normal', 'hidden'],           // value-must-be-in-this-list
  itemType:    'string',                       // the type of every item of an array
  itemMatch:   /^--?[a-z0-9][^=\s]*$/i,        // a pattern every text item of an array fits
  description: 'Used for the deep-link scheme + default appId.',
}
```

- `itemMatch` skips an item that is not text: `itemType` names that one.

## The `required` flag

@omega.js/desktop keeps validation simple: **`required` is either `true`, `false`, or a function**.

```js
required: true                    // hard-fail if missing
required: false                   // OK to omit (but if present, match/enum/type still run)
required: (cfg) => bool           // conditional — predicate gets the full config
```

The function form is for "this field is mandatory only when another part of config is set." Illustrative shape (no current entry uses it — every present-day field is `true` or `false`):

```js
{
  path:     'analytics.providers.google.id',
  required: (cfg) => Boolean(cfg?.analytics?.providers?.google?.secret),  // id mandatory only when a secret is configured
  match:    /^G-[A-Z0-9]+$/,
}
```

This is identical strictness in dev and production. There's no separate `'publish-only'` tier — if a field truly matters only for builds, validate it inside `gulp/audit.js` (next to `fileMustExist` calls for icons, etc.) rather than the schema.

## How `match` / `enum` / `type` interact with absence

They **only run when the value is present**. A missing field with `required: false` is silent. A missing field with `required: true` fires the "missing" error and nothing else — so consumers don't see a confusing flood of "missing AND wrong type AND doesn't match" for the same field.

## Presence-driven feature flags (@omega.js/backend convention)

A non-empty credential value enables a feature — there is no separate `enabled: true/false` flag for credential-gated features:

| Feature | Enable signal | Disable signal |
|---|---|---|
| Sentry | `monitoring.providers.sentry.dsn = 'https://...'` | `monitoring.providers.sentry.dsn = ''` |
| GA4 analytics | `analytics.providers.google.id = 'G-XXXXX'` | `analytics.providers.google.id = ''` |
| Firebase Auth (main and renderer) | `cloud.config.apiKey = '...'` | no `cloud.config.apiKey` (`''` or missing) |

- **Exceptions where an explicit `enabled` flag exists:** `remoteConfig.enabled`, `autoUpdate.enabled`, `releases.enabled`, `restartManager.enabled`, `startup.openAtLogin.enabled`. These toggle BEHAVIOR, not credentials: a fork can keep the brand's `repo.owner` and still want releases off, for example.
  - Each is off too when its whole section is `false`, such as `autoUpdate: false`. `startup: false` turns off opening at login, and the app launches in the `normal` mode. Absent, each is on.
  - The snap has no such flag: it is a declared FORMAT, so `platforms.linux.formats.snap: false` turns it off.

## Derived defaults

- `app.appId` and `app.productName` derive from the brand when unset. The rule: [index.md § Config flow](index.md#config-flow).
- Example: the Apple prefix `com.example` and the brand id `my-app` give the app id `com.example.my.app`.

## Adding a new field

When you add a new config knob anywhere in @omega.js/desktop:

1. Add an entry to `TARGET_SCHEMAS.desktop` in `@omega.js/config` (`packages/config/src/schema.js` in the Omega monorepo) — or to `SHARED_SCHEMA` if the field is genuinely cross-framework.
2. If it has a default, write it on that entry, as `default:`. omega writes no default into a brand's file ([config.md § Defaults](../shared/config.md#defaults)).
3. That's it. No separate validation logic to add elsewhere — the schema entry is the validation.

## What's NOT in the schema

These checks live in [`gulp/tasks/audit.js`](../../packages/desktop/src/gulp/tasks/audit.js) instead, because they depend on build-pipeline state rather than the config shape:

- **`src/main.js` / `src/preload.js` existence** — the bundle task skips them with a warning but the schema doesn't know about consumer entry points.
- **`brand.images.icon` file existence** — only enforced when packaging (`isBuildMode()` / `isPublishMode()`); dev runs with the default Electron icon.
- **An addressable releases repo** (`repo.owner` + `brand.id`), only enforced in publish mode, and not at all with releases off.
- **Warnings, which never fail the build**:
  - whatever the config load itself warns about;
  - a brand still on the scaffold's `myapp` id or `MyApp` name;
  - `platforms.mac.mas.enabled: true`, since the Mac App Store build is not wired up yet.

These are kept in `audit.js` so the schema stays a pure description of the config shape, callable from any context without dragging in build state.

## Examples

Required field missing:

```
@omega.js/desktop: config validation failed — fix the following in config/omega.json5:
  1. config.brand.id is required — URL-scheme-safe slug. Used as deep-link scheme + default appId. Must be lowercase, start with a letter, alnum/+/-/.
```

Field present but invalid:

```
  1. config.startup.mode "tray-only" is not allowed — must be one of [normal, hidden]
  2. config.brand.id "My App!" does not match expected pattern /^[a-z][a-z0-9+\-.]*$/ — URL-scheme-safe slug. Used as deep-link scheme + default appId. Must be lowercase, start with a letter, alnum/+/-/.
```

Errors are numbered so you can fix everything in one pass instead of fix-rebuild-fix-rebuild.

## Adding payment fields (@omega.js/backend-shaped)

The `payment` section is one shared section of the brand's config ([docs/shared/config.md](../shared/config.md)), so the same product catalog reads identically on backend, web, and desktop:

```js
{
  payment: {
    providers: {
      stripe: { publishableKey: 'pk_live_...' },     // schema: match /^pk_(test|live)_/
      paypal: { clientId: '...' },
    },
    products: [
      { id: 'basic', name: 'Basic', type: 'subscription', features: { credits: 100 } }, // `credits` is defined in the top-level `features`
    ],
  },
}
```

The schema only enforces shape for the few well-defined publishable keys — the product catalog itself is freeform so @omega.js/backend can extend it without @omega.js/desktop caring.

## Source

- Schema definitions + validator engine: `@omega.js/config` (`packages/config/src/{schema,validate}.js` in the Omega monorepo; vendored copy at `dist/vendor/config/`)
- @omega.js/desktop integration tests: [`test/build/config/validate.test.js`](../../packages/desktop/test/build/config/validate.test.js)
