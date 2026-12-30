# Themes

@omega.js/desktop ships the **classy** theme (built on Bootstrap 5) so consumer apps look polished out of the box. Variables are fully customizable via `@use 'omega-desktop' as * with (...)` — same pattern as UJM and BXM.

## How it works

@omega.js/desktop carries @omega.js/web's FULL theme tree in `<em>/dist/assets/themes/` — vendored from the resolved `@omega.js/web` devDependency at every prepare via the declared-assets channel (C4 cp104/cp109), never hand-copied:

| Theme | Base | Use case |
|---|---|---|
| `classy` (default) | Bootstrap 5.3 + OMEGA design system | Polished, modern app shell |
| `bootstrap` | Plain Bootstrap 5.3 | Minimal, vanilla Bootstrap |
| `neobrutalism` / `newsflash` | Bootstrap 5.3 | Alternate skins (universal `theme.id`) |

The active theme is selected via `config.theme.id` (default `'classy'`). The `gulp/sass` task adds `<em>/dist/assets/themes/<theme>` to its sass `loadPaths` so the bare `@use 'theme'` import inside `@omega.js/desktop.scss` resolves to the active theme.

## Consumer setup

Your `src/assets/scss/main.scss` becomes:

```scss
// Generated from `brand.color` in config/omega.json5 by the sass task.
@use 'brand';

@use 'omega-desktop' as * with (
  $primary: brand.$primary,
  // $secondary: #6C757D,
  // $border-radius: 0.5rem,
);

// The runtime --omega-accent ramp, AFTER the framework import so it wins the
// cascade over the token sheet's placeholders.
@include brand.ramp;

// Custom global styles below...
main {
  padding: 2rem;
}
```

`$primary` is `brand.color`, not a literal: the sass task writes
`dist/assets/scss/_brand.scss` from the resolved config before every compile, so
recoloring the app is a config edit. Want an accent that DIVERGES from the
brand? Set `targets.<name>.brand.color`: a literal `$primary` colors little. No `brand.color`
set at all, and the partial carries the framework default
([shared/theming.md](../shared/theming.md), [#912](https://github.com/omegajs-dev/omega/issues/912)).

That single import gives you:
- Full Bootstrap 5 (utilities, components, grid, etc.)
- Classy theme overlays (typography, animations, refined spacing)
- @omega.js/desktop's `_initialize.scss` (desktop-specific defaults — full-window body, app-region drag classes)

## Per-page CSS

@omega.js/desktop compiles per-page bundles in addition to the shared `main.bundle.css`:

```
src/assets/scss/main.scss          → dist/assets/css/main.bundle.css            (every page)
src/assets/scss/pages/main.scss    → dist/assets/css/components/main.bundle.css       (main window only)
src/assets/scss/pages/settings.scss → dist/assets/css/components/settings.bundle.css   (settings window only)
src/assets/scss/pages/about.scss   → dist/assets/css/components/about.bundle.css      (about window only)
```

The page template auto-loads both: `main.bundle.css` is on every HTML page, and `components/<page.name>.bundle.css` is loaded only on its specific page. To add styles for a new page, drop a new file at `src/assets/scss/pages/<view>.scss` — it'll auto-compile and auto-inject.

- **A window's sheet reads the theme's variables and mixins with `@use 'config' as *;`**, and its bundle holds its own rules alone. Never load `omega-desktop` or `theme` there: each brings every rule of the theme a second time, after the main sheet, without what your `main.scss` set.
- What the sheet reads is the theme's own values. To read yours there, put them into one small file that both sheets load ([the rule](../shared/theming.md#what-a-pages-own-sheet-can-read)):

```scss
// src/assets/scss/_knobs.scss
@use 'brand';
@forward 'config' with ($primary: brand.$primary, $border-radius: 1rem);

// src/assets/scss/main.scss
@use 'brand';
@use 'knobs';
@use 'omega-desktop';
@include brand.ramp;

// src/assets/scss/pages/settings.scss
@use '../knobs' as *;
.my-card { border-radius: $border-radius; }
```

## Customizable variables

- **Every name you can set, what it is and where you write it: [shared/theming.md § What you can set in classy](../shared/theming.md#what-you-can-set-in-classy).**
- Classy's own variables stand in `<em>/dist/assets/themes/classy/_config.scss`. The `with (...)` of the `@use` takes those and Bootstrap's. A name that is in neither stops the build.
- Backgrounds, lines and fonts are tokens, no variables. Set them in plain CSS, below the `@use` ([the rule](../shared/theming.md#consumer-customization-tier-1--mainscss)).

## Switching themes

Set `config.theme.id` in `config/omega.json5`:

```jsonc
theme: {
  id:         'bootstrap',     // 'classy' (default) | 'bootstrap'
  appearance: 'system',        // 'system' (default) | 'light' | 'dark'
}
```

## Appearance (light / dark / system): `omega.theme`

@omega.js/desktop owns appearance at runtime. `config.theme.appearance` is only the **app default**; the resolved appearance is applied and kept live by the theme lib:

- **`'system'` (default)** follows the OS preference **live** — when the OS flips, every page updates without a reload or restart.
- **`'light'` / `'dark'`** are explicit overrides.
- A user's runtime choice (`omega.theme.set(...)`) is **persisted in `omega.storage`** (`theme.appearance`) and wins over the config default on every boot.

### How it propagates

- **Everything rides on Electron's `nativeTheme.themeSource`** (same three values). The main process picks it: the person's choice, else the brand's word, else `'system'`.
- Setting it flips `prefers-color-scheme` in every renderer of the app, BrowserWindows and embedded WebContentsViews alike. Native UI (menus, dialogs) follows too.
- The preload keeps `<html data-bs-theme>` on the resolved value (`'light'` or `'dark'`), live. It runs [the one rule every surface has](../client/modules.md#the-look-of-a-page-appearancejs) and asks the computer alone, whose answer in this app is that choice.
  - Inside a `theme.onChange` handler the page's `data-bs-theme` is already the new one.
- **It is opt-in by presence**: only a page whose `<html>` already carries `data-bs-theme` (stamped by the page template at build) is managed. A site loaded in a consumer's embedded web view gets the same preload and is never touched.

### API

```js
// Main
omega.theme.get();          // 'system' | 'light' | 'dark'  (the chosen source)
omega.theme.resolved();     // 'light' | 'dark'             (what's showing)
omega.theme.set('dark');    // apply + persist (throws on invalid values)
const unsub = omega.theme.onChange(({ source, resolved }) => { ... });

// Renderer (any page with the @omega.js/desktop preload)
await window.desktop.theme.get();        // { source, resolved }
await window.desktop.theme.set('dark');  // → { source, resolved }
const unsub = window.desktop.theme.onChange(({ resolved }) => { ... }); // matchMedia-powered
```

Main also broadcasts `desktop:theme:changed { source, resolved }` to BrowserWindows as a courtesy — but renderers should rely on `onChange`/matchMedia, which works in every context.

### Declarative controls

Any element with `data-omega-theme-set` becomes a theme switch (wired by the renderer's `omega.initialize()`, event-delegated, so late-rendered controls work):

```html
<button data-omega-theme-set="light">Day</button>
<button data-omega-theme-set="dark">Dusk</button>
<button data-omega-theme-set="system">Auto</button>
```

### Build-time stamp

`data-bs-theme="{{ theme.appearance }}"` is still stamped into every page at build. For `'light'`/`'dark'` the stamp is already correct; `'system'` stamps an inert value that the preload applier replaces with the resolved appearance at `DOMContentLoaded` (Bootstrap treats unknown values as light for the instant before that).

## Where the themes live

The SSOT is **`@omega.js/web/themes/`** — one theme tree for web, desktop, and extension (the classy triplication is dead). @omega.js/desktop declares `omega.vendorAssets` in its package.json, and every `prepare-package` run copies the resolved web package's `themes/` into `<em>/dist/assets/themes/`. Consumers import via the sass `loadPaths` mechanism — **nothing is ever copied into the consumer's tree**. Desktop-specific theme bits (the `$min-contrast-ratio` knob) were upstreamed INTO the shared classy rather than kept as a fork.

## Updating themes

A theme change lands once in `packages/web/themes/` and rides into desktop + extension on their next prepare. There is no sync step and no version skew — dist is rebuilt from the resolved web package every time. (A standalone `@omega.js/themes` package was considered and rejected for now: the vendor channel gives one-source semantics without another publishable surface.)

## Gotchas

### Sass `@import` deprecation warnings
Classy's `_theme.scss` uses `@import` (Sass's legacy module system) for its own internal layout. You'll see a deprecation warning during compile. UJM has the same warning. Functional today; will be migrated when classy upgrades to fully-modular `@use`/`@forward`.

### Per-page CSS bundles are 0 bytes by default
Empty `pages/<name>.scss` produces empty bundles. That's fine — the page template still loads them, the browser just gets a 200 with no rules. Adding any selector populates it.
