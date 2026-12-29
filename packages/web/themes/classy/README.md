# Classy Theme Customization Guide

Classy is a skin over the base layer: structural markup (layouts, sections, includes, components) lives in `themes/base` with the `omega-*` vocabulary, and this theme styles those selectors (css, fonts, `_theme.js`, `_config.scss`).

## How to Customize in Your Consuming Project

A website restyles classy from its own `src/assets/css/main.scss`, in two ways:

- **Sass variables** decide what is worked out at build time: headings, corners, paddings, the fill of a gray or a green button. They go in the `with (...)` of the `@use`.
- **Tokens** (`--omega-*`) are what a page is painted from: its backgrounds, words, lines and fonts, in light and dark mode. They are plain CSS, below the `@use`.

> **How the import actually resolves:** your `main.scss` does `@use 'omega:main' with (…);`,
> which finds the framework's own `main.scss` below yours. That one loads the active theme:
> the folder `themes/<theme.id>/` of the website's `src/`, else of the brand root, else of the
> company, else the packaged one. You never import the theme file by path.
> The full mechanism: [`docs/shared/theming.md`](../../../../docs/shared/theming.md).

### Example: your own corners, headings and backgrounds

```scss
// 1. The framework, with your values in the theme's variables
@use 'omega:main' with (
  $border-radius: 0.375rem,
  $headings-font-weight: 700,
);

// 2. The background, one value for each mode. The -rgb line is the same color, for `.bg-body`
:root[data-bs-theme='light'] {
  --omega-ground: #f2f2f7;
  --bs-body-bg-rgb: 242, 242, 247;
}

:root[data-bs-theme='dark'] {
  --omega-ground: #101018;
  --bs-body-bg-rgb: 16, 16, 24;
}

// 3. Your own styles
.my-custom-class {
  color: var(--omega-ink);
}
```

To change component styles or markup too, **shadow the theme**:

- Make `src/themes/classy/` in the website with a `_theme.scss` whose first line is `@forward 'omega:theme';`. That brings classy's main sheet along, and your own rules go below it.
- The folder wins whole. Without that line none of classy's styles are there, and its sheets for one page alone (`css/pages/`) never come along: copy the ones you keep.
- A wholly new look is a theme of its own: `docs/shared/theming.md`.

## What you can set

- Every name, what it is and where you write it: [`docs/shared/theming.md` § "What you can set in classy"](../../../../docs/shared/theming.md#what-you-can-set-in-classy).
- `_config.scss` holds every variable of the theme, and the `with (...)` takes Bootstrap's too. A name that is in neither stops the build.
- Bootstrap paints `.bg-body`, `.text-body` and their kind from channels of its own. Which one goes with which token: `docs/shared/theming.md` § "Consumer customization".

## File Structure

```
classy/
├── _config.scss       ← every variable, with !default, and Bootstrap's
├── _theme.scss        ← the entry: the config, Bootstrap's rules, then the parts below
├── _theme.js          ← what the theme starts on a page
├── fonts/             ← Inter and Newsreader
└── css/
    ├── base/          ← _root.scss points Bootstrap's CSS variables at the tokens
    ├── components/    ← buttons, cards, forms, badges
    ├── layout/        ← navigation, footer, the app shell
    ├── app/           ← the panels of the dashboard and the admin pages
    ├── marketing/     ← hero, bento, sections
    └── pages/         ← the sign-in pages, and sheets for one page alone
```

## How It Works

1. **`_config.scss`** defines each variable with `!default`, so a value of yours wins.
2. **`_theme.scss`** loads that config, then Bootstrap's rules with those values in them, then classy's own parts.
3. **`_root.scss`** points Bootstrap's CSS variables at the tokens. So a token you set reaches every Bootstrap component, in both modes, and nothing is compiled again for it.
