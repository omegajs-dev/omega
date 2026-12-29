# CSS Architecture

@omega.js/desktop styles are SCSS, compiled by the pipeline's `sass` task into per-window bundles on top of a shared base. Bootstrap 5 (via @omega.js/desktop's classy theme) is the foundation — consumers restyle Bootstrap, they don't replace it.

## Main entry

`<consumer>/src/assets/scss/main.scss` — loaded by EVERY window. It configures the theme via `@use ... with (...)`:

```scss
// Generated from `brand.color` by the sass task (#912).
@use 'brand';

@use 'omega-desktop' as * with (
  $primary: brand.$primary,
  $dark: #1a1a2e,
  $border-radius: 0.5rem,
);

// The runtime --omega-accent ramp, after the framework import.
@include brand.ramp;

// The page and a card in dark mode. Each -rgb line is the same color, for Bootstrap's own classes
:root[data-bs-theme='dark'] {
  --omega-ground: #0f0f1a;
  --bs-body-bg-rgb: 15, 15, 26;
  --omega-surface: #161628;
  --bs-tertiary-bg-rgb: 22, 22, 40;
}

// Custom global styles below
```

Compiles to `dist/assets/css/main.bundle.css` (Bootstrap + classy theme + your globals).

## Per-window styles

`src/assets/scss/pages/<window>.scss` → `dist/assets/css/components/<window>.bundle.css`, loaded ONLY on that window's page. One file per window (`main.scss`, `settings.scss`, …) — page-specific chrome lives here, shared styles live in the main entry.

- A window's sheet reads the theme's variables with `@use 'config' as *;`, never with `omega-desktop`, which repeats the whole theme: [themes.md § Per-page CSS](themes.md#per-page-css).

## Theme integration

The `@use 'omega-desktop'` entry pulls in Bootstrap 5 + @omega.js/desktop's classy theme. Appearance (`system`/`light`/`dark`) defaults from `config.theme.appearance` and is applied + kept live on `<html data-bs-theme>` by `omega.theme` (OS-following, runtime-switchable, persisted override, see [themes.md](themes.md)). Theme variables (`$dark`, headings, corners) are overridable via the `with (...)` block, the backgrounds and the fonts are tokens set in plain CSS, and the accent arrives from `brand.color` through the generated `dist/assets/scss/_brand.scss` ([#912](https://github.com/omegajs-dev/omega/issues/912)). Every name you can set: [shared/theming.md](../shared/theming.md#what-you-can-set-in-classy).

## Icon presentation

Icon CSS is ONE sheet for every omega target, vendored from @omega.js/web at prepare (package.json `omega.vendorAssets` → `dist/assets/css/core/_fontawesome.scss`) and loaded by the `omega-desktop` entry. It ships the square glyph-centered box every rendered `<i>` gets, the `fa-2xs`…`fa-6xl` size scale, and the `fa-spin` / `fa-bounce` / `fa-beat` utilities (each parked under `prefers-reduced-motion`). Nothing to import and nothing to hand-fix. See [shared/icons.md](../shared/icons.md).

## App shell

Dashboard/admin windows use the `.omega-shell` layout — a sidebar + topbar + main grid with a collapsible desktop rail and a mobile drawer. Two layers ship, both vendored from @omega.js/web at prepare: the MECHANICS (`dist/assets/css/shell/_index.scss` — the grid, region geometry, states, and the `--omega-shell-*` tokens, loaded by the `omega-desktop` entry before the theme) and the theme's SKIN (`dist/assets/themes/<theme-id>/css/layout/_shell.scss`, layered over it). Nothing to import — `@use 'omega-desktop'` gets both.

Emit the shell markup in the window's HTML; its one home, with the toggles, states and API, is [shared/theming.md § The app shell markup](../shared/theming.md#the-app-shell-markup).

The renderer instance wires the behavior during `omega.initialize()` (the vendored `__main_assets__/js/core/app-shell.js`, the same module @omega.js/web runs), so a view that renders the markup needs no script of its own. The API is `omega.shell`.

## Bootstrap-first convention

NEVER create custom classes for things Bootstrap already provides — use `btn`, `card`, `form-*`, `d-flex`, `gap-*`, `rounded-*`, `bg-body-*`, `text-*` natively, and use `bg-body` variants (not `bg-light`/`bg-dark`) so dark mode adapts. Theme SCSS overrides how Bootstrap components LOOK; custom CSS is only for genuinely novel components with no Bootstrap equivalent. Same rule in BXM and UJM.

## See also

- [themes.md](themes.md) — theme variables, appearance modes
- [build-system.md](build-system.md) — where the `sass` task runs in the pipeline
- [templating.md](templating.md) — the page template that loads the bundles
