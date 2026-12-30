# Theming — the OMEGA design system contract

> classy v2 (the flagship skin) + the shared machinery every theme and, at C4,
> every target rides. Visual spec: [docs/web/classy-v2/DIRECTION.md](../web/classy-v2/DIRECTION.md).

The one-hex/one-token half of this contract is checkable per edit: the plugin's `omega:brandcheck` skill,
[agent-plugins/claude/skills/brandcheck/SKILL.md](../../agent-plugins/claude/skills/brandcheck/SKILL.md), and
its quality hook fires on every stylesheet edit (contrast, focus, and reduced-motion checks ride `omega:accessibility`).

## The three layers

1. **Tokens**: `packages/web/core/css/tokens/_index.scss` emits the `--omega-*` custom-property contract. **Names are the stable API; values are the skin.**
   - Neutrals: `ground`, `surface`, `surface-2`, `ink`, `ink-muted`, `ink-faint`, `line`, `line-strong`. The raised card: `raised`, `raised-line`, `raised-shadow`.
   - The accent family: `accent`, `-rgb`, `-hover`, `-active`, `-subtle`, `-ink`, `-ring`, and the brand's own color for a filled shape, `accent-fill`, with its `-rgb`, `-hover` and `-active`.
   - Status: `ok`, `warn`, `danger`, each with an `-rgb` channel twin ([One status hue site-wide](#one-status-hue-site-wide)).
   - The categorical ramp, `chart-1` to `chart-6`: series 1 rides the accent, the rest are CVD-validated muted hues, the cool half before the warm.
   - Shadows (`shadow-1`, `shadow-2`), shape (`radius-xs/s/m/l/xl`) and motion (`speed`, `speed-slow`, `speed-first-paint`, `ease`).
   - The type slots: `font-ui`, `font-serif`, `font-mono`, plus the pairing slots `font-marketing` and `font-display`.
   - Light and dark values ship together: OS preference carries via `@media (prefers-color-scheme: dark)`, and the `data-bs-theme` stamp beats it in both directions. The one rule that writes the stamp, on every surface, is [@omega.js/client's](../client/modules.md#the-look-of-a-page-appearancejs).
2. **Mechanics** — `core/css/shell/_index.scss` (the `.omega-shell` app
   chrome: 264px sidebar / 68px rail / 60px topbar, drawer under 1200px; the
   rail clips nothing — its nav scrolls inside the `__sidebar-scroll` region
   so rail popovers can escape, [#319](https://github.com/omegajs-dev/omega/issues/319);
   main claims the `1fr` row explicitly, so a page that turns the topbar off
   still scrolls inside main instead of handing the scroll back to the
   document, [#741](https://github.com/omegajs-dev/omega/issues/741)),
   `core/css/motion/_index.scss` (below), and `core/css/components/_index.scss`
   (the shared component vocabulary: `omega-chip` and its `--accent`/`--ink`
   modifiers, plus the app-chrome pair the base topbar/sidebar renders —
   `.btn-icon`, the square ghost icon button, and `.omega-search`, the ⌘K field
   with its input and its `kbd` shortcut badge). All three paint exclusively through tokens so a skin restyles
   them without touching structure, and all three emit BEFORE the theme so a
   skin's own rules win. **Promotion rule
   ([#242](https://github.com/omegajs-dev/omega/issues/242))**: a component
   the BASE layer renders belongs in the component sheet, never in one theme's
   partials — the icon-CSS ruling (presentation SSOT in the shared sheet).
   Theme-only components (classy's marketing vocabulary) stay in their theme.
3. **Theme** — `themes/<id>/`, a skin over `themes/base` (the structural
   `omega-*` markup layer every theme chain terminates at; classy is the
   flagship and the default skin). classy v2's `css/base/_root.scss` bridges Bootstrap's CSS
   variables onto the tokens, so every Bootstrap component follows the theme,
   the brand ramp, and consumer overrides with zero recompilation.

## The three surface tiers (and which way elevation runs)

`--omega-ground` is the page, `--omega-surface` is a card lifted off it, and
`--omega-surface-2` is the second tier: table heads, chips, code blocks, hover
fills, receipt panels, segmented tracks. The tiers move in OPPOSITE directions
per mode, and a component may not assume one of them: dark elevates by getting
LIGHTER (`#0d0d0e` ground → `#151516` surface → `#1d1d1f` surface-2), light
elevates with white plus a shadow and recesses by getting DARKER (`#f5f5f4`
ground → `#ffffff` surface → `#ececeb` surface-2, the well).

Light surface-2 shipped at `#f6f6f5`, one point off the ground, so every
component that painted it directly on the page was invisible in light mode and
correct in dark ([#152](https://github.com/omegajs-dev/omega/issues/152)).
The value is now a real well: readable on the ground AND inside a white card,
still lighter than `--omega-line`. Its Bootstrap twins move with it:
`$classy-surface-2-light` (compile-time `$body-secondary-bg`) and
`--bs-secondary-bg-rgb` in classy's root bridge.

- **Two readings of a segmented control are both sanctioned**, and both work in both modes:
  - a RAISED track (surface + `--omega-line-strong` + `shadow-1`), its selected segment recessed to surface-2: the billing toggle;
  - a RECESSED track (surface-2 with an `--omega-line` edge), its selected segment raised as a card: a [button group](#sliders-and-button-groups).
- **The raised card has three tokens of its own**: `--omega-raised` (its ground), `--omega-raised-line` (its edge, and a slider's groove) and `--omega-raised-shadow` (its shadow, and a slider handle's). `.omega-ink-panel`, dark in both modes, sets their dark values for what lies on it.

## brand.color → the accent ramps

- `omega.json5 → brand.color` is an optional hex string (`#RGB` / `#RRGGBB`), which the schema checks ([#272](https://github.com/omegajs-dev/omega/issues/272)). Unset leaves the token sheet's neutral placeholder standing.
- `composeBrandTokens()` (`packages/devkit/src/brand-tokens.js`) makes two ramps from it, one for light mode and one for dark.
- `core/_includes/core/head.html` emits both as inline `:root` blocks AFTER the css bundles, with the same three-stamp plumbing as the token sheet, so the ramp wins the cascade everywhere.
- **Each ramp holds the brand's color twice: the fill and the accent.**
  - `--omega-accent-fill` is the brand's own color, for a shape that carries words. In dark mode a darker color is lifted first, for the charcoal ground, and an already light one passes through.
  - `--omega-accent` is the shade that is drawn. It is the fill itself when that reaches 3 to 1 on the page and on a card, the contrast a shape needs to be seen (WCAG 1.4.11).
  - A color that does not is moved until it reaches 3 to 1 on the page, on a card and on the well (`--omega-surface-2`): darker in light mode, lighter in dark mode.
    - Only its lightness moves, so a yellow is drawn as a dark gold. Its hover and active shades go further the same way.
  - The hover and the active shade of a color that is not moved are each checked on all three. One that can be seen stays. One that cannot goes the other way: lighter in dark mode, darker in light mode.
    - So a deep color can get darker under the mouse and lighter when pressed.
  - The fill's own two (`--omega-accent-fill-hover` and `-active`) are each checked against the words on it, since a filled button is read by its words. One that reaches 4.5 to 1 stays (WCAG 1.4.3). One that does not goes the other way by the same step.
    - So a button with dark words gets lighter under the mouse where a darker shade would hide them.
  - `--omega-accent-ring` follows the accent, and `--omega-accent-subtle` is a light tint of the fill.
  - `--omega-accent-ink` is the color of the words on the fill: dark or white, whichever reads better on it by contrast.
  - With no `brand.color` the fill is the accent, and the token sheet says so once for every theme. A theme sets only the fill's hover and active shade, and only where its words cannot be read on the accent's own two.
    - Classy does, for dark mode, in `themes/classy/css/base/_root.scss`: `#749cf2` and `#87a9f4`. They must be the two shades `composeBrandTokens('#2563EB')` gives, and a case in `packages/web/test/styles/tokens.test.js` holds them to it.
- **Which one a rule reads**: a shape with words in `--omega-accent-ink` on it reads the fill. Everything else reads the accent.

  | The fill | The accent |
  |---|---|
  | primary buttons, and an outline button under the mouse or pressed | links, `.text-primary`, `.border-primary`, an outline button at rest |
  | `.bg-primary` and `.text-bg-primary`, badges and cards included | sliders, progress bars, checked boxes, switches |
  | the active item of a list, a menu or the page numbers | focus rings, dots, icons, charts |
  | the browser's own bar (`theme-color`) | the native controls of desktop and extension |
  | the words on it: `--omega-accent-ink` | the mark on a checked box (below): `--omega-accent-ink` too |

- **The page, card and well colors stand in two files**: the token sheet, and `packages/devkit/src/brand-tokens.js` for the contrast sum. A change to one is made in both.
  - A case in `packages/web/test/styles/tokens.test.js` reads all three from the compiled sheet, and fails when any `brand.color` is drawn under 3 to 1 on the page or on a card, or a moved one on the well. A color that is not moved can be a little under on the well.
  - A second case there holds the shades under the mouse and pressed at 3 to 1 on the page, a card and the well, for every three-digit hex.
  - They are the default theme's. In a theme with a darker page or a lighter dark card, a color can land a little under.
- **In every theme the accent comes from the tokens, not from `$primary`.** Two files under `themes/bootstrap/` do it once for all of them:
  - `overrides/_accent.scss` points Bootstrap's `--bs-primary`, `--bs-primary-rgb` and link variables at the accent, and `.bg-primary` and `.text-bg-primary` at the fill.
    - So links, `.text-primary`, `.bg-primary` and `.border-primary` follow the brand and obey their opacity classes.
    - `.bg-primary-soft` is `--omega-accent-subtle` (`overrides/_soft-colors.scss`).
    - A theme's own color for `.bg-primary` needs two classes to win, such as `.card.bg-primary`.
  - `_config.scss` hands Bootstrap the tokens where it would bake `$primary`: the fill for active items, and the accent for checked and half-checked boxes, progress bars, sliders and focus rings.
    - It holds Bootstrap's variables and mixins and writes no rule: those are in `_rules.scss` beside it ([what each is for](#what-a-pages-own-sheet-can-read)). A theme with a Bootstrap of its own takes both, and never `scss/bootstrap.scss`. A value in a theme's or a brand's own `with (...)` still wins.
    - A theme that passes `$component-active-bg` also passes `$form-check-input-checked-bg-color` and `$form-check-input-indeterminate-bg-color`, or its checked boxes keep the other shade.
- **What `$primary` still colors**: the shades Sass mixes from it (`.bg-primary-subtle`, `.border-primary-subtle`, `.text-primary-emphasis`, `.table-primary`, `.link-primary` on hover) and, in newsflash and neobrutalism, `.btn-primary` and `.btn-outline-primary`. The other themes import `overrides/_buttons-primary.scss`, which fills those two from the tokens.
  - Neobrutalism and the starter theme (`_template`) also take their accent tokens from it, and newsflash its dark ones, until `brand.color` fills them.
- **The secondary, success, danger, warning and info outline buttons take their words and edge from the tokens too, so they follow the mode.** Their words reach 4.5 to 1 on the page and on a card, at rest, under the mouse and pressed.
  - `overrides/_buttons-outline.scss` mixes a token with a quarter of the page's ink: `--omega-ink-muted` for secondary, `--omega-ok` for success, `--omega-danger` for danger, `--omega-warn` for warning and `--omega-chart-2` for info.
  - `$secondary`, `$success`, `$danger`, `$warning` and `$info` color only the fill of these buttons under the mouse.
  - `btn-outline-light` and `btn-outline-dark` have one color in both modes. They are for a place that is always dark or always light.
  - The two adaptive ones take the page's own word color, `--bs-body-color`, from the shared `overrides/_buttons-adaptive.scss`.
  - An outline button that is off keeps the color of its words, only paler: the accent on the primary one.
- **A theme that paints outline words in its own ink leaves `_buttons-outline.scss` out**, as newsflash and neobrutalism do. Their word is `--omega-ink`, so it follows an ink panel.
  - Such a theme also covers a toggle's label under the mouse, which Bootstrap paints from `--bs-btn-color`: neobrutalism sets that variable, and newsflash names the label in its hover rule.
- **`$card-bg` in classy is a token**, `var(--omega-surface)`. So it is right in both modes, also on a page whose sheet loads the whole theme again.
- **A theme or a sheet that re-values `--omega-accent` re-values `--omega-accent-rgb` with it**, in each mode. The twin holds the same color as plain channels (`37, 99, 235`), which is what Bootstrap paints an accent with an opacity from. The three status hues have [the same rule](#one-status-hue-site-wide).
  - Where a `brand.color` is set the fill is a color of its own, so filled shapes follow `--omega-accent-fill` and its own `-rgb` twin.
  - A sheet that sets `--omega-accent` on an element, not on `:root`, sets `--omega-accent-fill` and its `-rgb` twin there too, or the filled shapes inside it keep the page's color.
- **The mark on a checked box takes `--omega-accent-ink`**, the color of the words on the fill, in every theme and both modes: the check mark, the dot of a radio button, the dash of a half-checked box, and the knob of a switch that is on.
  - One sheet does it, `themes/bootstrap/overrides/_form-check.scss`. Bootstrap draws a mark as a `data:` image, which cannot read a token, so the image is a stencil: a layer of the ink shows through its shape (CSS `mask`). A browser with no `mask`, such as Chrome before 120, keeps the white mark.
  - The knob is a gradient (`$form-switch-checked-bg-image` in `_config.scss`), so it can still slide. The same sheet gives it its size. Without that it would not slide.
  - In newsflash and neobrutalism the primary button is filled from the theme's own color, so there the mark matches the words on a badge in the brand's color, not the button's.
  - In the high contrast mode of Windows the four marks take the system's text color. A switch that is on sets its own system colors there, because the browser drops a gradient.

- **ONE hex, four surfaces**: web, desktop, the extension ([#912](https://github.com/omegajs-dev/omega/issues/912)) and the emails.
  - Desktop and the extension have no `<head>` of their own to inline into, so their sass tasks write the SAME ramp to a generated partial before every compile, rendered by `renderBrandScss()` beside the ramp math.
    - It is `<dist>/assets/scss/_brand.scss` on desktop and `<dist>/assets/css/_brand.scss` on the extension.
  - The partial carries `$primary` (the brand's own color, which Bootstrap's color ramp compiles from) plus a `ramp` mixin holding the runtime `--omega-accent` family.
  - The scaffold's `main.scss` reads both: `@use 'brand'` above the framework import for the variable, `@include brand.ramp;` below it for the css.
  - The mixin is why the include sits below: a used module's css is emitted at its LOAD position, ahead of the token sheet and theme it has to beat. A root-level rule in the partial would lose to the very placeholders it replaces.
  - Every email reads the light ramp, through `emailTheme` in the backend's `lib/email-theme.js`: the fill for its button and the newsletter's pictures, the accent for its links ([email-system.md](../backend/email-system.md#the-colors-of-an-email)).
- **A target that wants an accent of its own names it in the config**, `targets.<name>.brand.color`, the backend's for its emails. A literal `$primary` in the `with (...)` block recolors only what `$primary` still colors, above.
- With no `brand.color` at all, the renderer's own fallback (`#2563EB`, the hex the classy theme declares with `!default`) is what compiles. An email then takes omega's `#5B5BFF`.

## Sliders and button groups

- **A `.form-range` is filled with the accent up to a white handle**, in every theme (`themes/bootstrap/overrides/_form-range.scss`). The groove is `--omega-raised-line`, and a ring in `--omega-accent-ring` shows on hover, drag and focus.
  - It is CSS alone. The handle carries a view timeline, so the browser itself says where it is, and the fill is right for a slider a script adds and after a script's `.value =` that fires no event.
  - `--omega-range-fill` is the filled part, from 0 to 1. At -1 the browser does not know the handle's place: the groove and the handle show, with no fill.
  - Chrome and Edge fill it since version 116 and Safari since 26. Firefox has a filled part of its own, which takes the same color.
- **In classy a `.btn-group` with a selected button is a tray, with that button raised on it as a card** (`themes/classy/css/components/_buttons.scss`). Selected is `.btn.active` or `.btn-check:checked`; the markup needs no class or attribute for the look. A group with nothing selected keeps Bootstrap's joined shape.
  - `data-omega-segmented` on the group makes the card glide, where the page runs the [motion engine](#motion-library). Only web starts it by itself.
  - The other themes keep the joined shape and fill the selected button.
  - A gliding group's first child is the engine's thumb, so Bootstrap joins the first button to it. `themes/bootstrap/overrides/_button-groups.scss` gives that button its start back. A theme whose grouped buttons have a radius of their own names it in `--omega-group-radius`.
- **Every `.btn` shows a ring when the keyboard is on it**, in the accent. Newsflash adds an outline in volt, alone on its outline buttons, and neobrutalism one in ink. Bootstrap paints the accent one from `--bs-btn-focus-shadow-rgb`, which `overrides/_buttons-adaptive.scss` sets once for all of them. A variant with a value of its own keeps it.
  - A button whose look takes its `box-shadow` away has no ring left. It gets an `outline` in `--omega-accent-ring`, as the segments of the billing toggle do.

## Fields and gray words

- **`--omega-ink-muted` is the gray for words.** The token sheet's own reads at 4.5 to 1 or better on the page, on a card and on the well, in both modes.
  - In classy the part beside a field, such as `https://`, takes it. So do the hints of the two search boxes, the top bar's and the blog's.
- **The hint in an empty field is the field's own words, at 72%**, in every theme. Its one home is `$input-placeholder-color` in `themes/bootstrap/_config.scss`. So it is read wherever the field stands, in both modes.
  - A theme or a brand that wants another one passes it in its own `with (...)`.
  - Never give the hint `--omega-ink-muted`. On an ink panel that token is a light gray, and a theme can keep its fields white there, as neobrutalism does.
- **A field that is switched off is read on an ink panel too.** In classy its ground is a token (`$input-disabled-bg`), as its words are, since the panel sets both anew.
- **A theme that sets one of Bootstrap's body colors sets its `-rgb` twin for the same modes**, such as `--bs-body-color-rgb` beside `--bs-body-color`. `.text-body`, `.bg-body-secondary` and `.bg-body-tertiary` are painted from the twin, so without it they keep Bootstrap's own color.

## Consumer customization (tier 1 — main.scss)

- **Discovery**: `omega customize --list` prints the layered override map —
  every shadowable file (sections, includes, css, pages), its owning layer
  (framework / `theme:<id>` / consumer), and whether you already shadow it.
  - Each file's path is spelled from the folder the command runs in (`src/assets/css/main.scss`). `omega customize <path>` takes exactly that string and writes the file there with a provenance header, so nobody reads the theme source tree to guess a path.
  - The css lane lists `main.scss` alone, the one sheet sass resolves by layer: a page sheet loads from every layer, so a copy would double its rules, and a partial resolves against the file importing it, so a copy would never load.
- **Recolor**: set `brand.color` in omega.json5. No CSS, and no `$primary`, which [colors little](#brandcolor--the-accent-ramps).
- **Sass knobs**: every variable in `themes/classy/_config.scss` is `!default`: `@use 'omega:main' with ($headings-font-weight: …, $border-radius: …)` from the consumer main.scss.
  - A name that neither the theme nor Bootstrap has stops the build: "This variable was not declared with !default in the @used module".
  - Classy's backgrounds, its gray and dark words, its lines and its fonts are tokens. A variable such as `$body-bg`, `$classy-ground-light` or `$font-family-sans-serif` changes nothing a page shows.
- **Token overrides**: redefine any `--omega-*` property in plain CSS, below the `@use`, a color's `-rgb` twin with it.
  - A gray or a shadow has a value for each mode, so write it under `:root[data-bs-theme='light']` and under `:root[data-bs-theme='dark']`. A plain `:root`, or `[data-bs-theme='dark']` alone, is weaker than the token sheet and changes nothing.
  - A radius, a speed and a font are the same in both modes: write those under `:root`.
  - Bootstrap paints `.bg-body`, `.text-body` and their kind from channels of its own. So set the same color there too, as `15, 15, 26`: `--bs-body-bg-rgb` with `--omega-ground`, `--bs-tertiary-bg-rgb` with `--omega-surface`, `--bs-secondary-bg-rgb` with `--omega-surface-2`, `--bs-body-color-rgb` with `--omega-ink`.
- **Type presets**: stamp `data-omega-type="sans|serif|mono"` on `<html>`
  (via `theme.html.attributes`) or re-point `--omega-font-marketing`
  / `--omega-font-display` directly. Default is the mix pairing — serif
  marketing display over sans UI.
- **Fonts (D5, shipped)**: classy vendors **Inter** (UI grotesk) and
  **Newsreader** (marketing serif); newsflash vendors **Schibsted Grotesk**
  and **Fraunces** the same way (cp187 — its Google Fonts CDN link is dead) —
  variable woff2, latin + latin-ext, OFL —
  in `themes/<theme>/fonts/`; the asset pipeline copies every layer's `fonts/`
  dir to `/assets/fonts` (first layer wins, and a consumer-local theme is
  followed by the packaged theme it SHADOWS — inheriting that skin's sheet
  through the hatch inherits the files its `@font-face` rules point at,
  [#773](https://github.com/omegajs-dev/omega/issues/773)), `css/base/_fonts.scss` carries
  the `@font-face` blocks (`font-display: swap`), and `css/base/_root.scss`
  re-points `--omega-font-ui` / `--omega-font-serif` at them. The core token
  sheet keeps system stacks as the framework default AND the fallback tail —
  swapping faces stays a values-only change (two custom properties + the
  files). Ordering note: core main.scss MUST load the token sheet before the
  theme `@forward` (Sass emits a module's CSS at its first load), or theme
  token overrides lose the cascade. The head PRELOADS the first-paint faces,
  and the list is read off those `@font-face` rules in the compiled sheet
  ([#765](https://github.com/omegajs-dev/omega/issues/765)) — a face with no
  `unicode-range`, or one whose range reaches basic latin (U+0000-00FF), is a
  first-paint face; the `-latin-ext` subsets stay out. So a theme naming its
  files its own way, or vendoring ONE variable face, preloads correctly with
  nothing to declare: the declaration IS the `@font-face`
  ([docs/web/index.md](../web/index.md)).
  And the face that paints BEFORE it lands is metric-matched
  ([#768](https://github.com/omegajs-dev/omega/issues/768)): the css lane
  measures each vendored family's own font file, measures the system family the
  theme's stack already names next, and generates
  `@font-face { font-family: '<Family> Fallback'; src: local('<system family>'), ...;
  size-adjust; ascent-override; descent-override; line-gap-override }` (one
  `local()` per measured family the stack names, so the face resolves on macOS
  and Windows alike; the overrides follow the first), then
  names that face right after the web family in the `--omega-font-*` stack. The
  system font occupies the same lines the webfont will, so `font-display: swap`
  moves nothing (classy: Inter over `Helvetica Neue` at size-adjust 105.508%,
  Newsreader over `georgia` at 91.224%). A theme gets this for FREE: the
  transform reads the compiled sheet, so a theme's own faces and its own stacks
  are all it has to declare, and no scss file names a fallback family. What a
  theme owes is the tail: a stack that reaches none of the measured system
  families (Arial, Helvetica, Helvetica Neue, Georgia, Times New Roman,
  Verdana) gets no fallback face and one build warning naming the family.

- **Where a full theme may live**: `themes/<id>` at any level, the strongest holding it winning the folder WHOLE: the target's `src/themes/<id>`, the brand root's `themes/<id>`, the company tree's `company/themes/<id>`, then the packaged one.
  - `base` resolves by the same rule, so a company can ship its own floor, and it is always the last theme layer.
  - What a winning folder lacks falls to `base`, never to a weaker level's folder of its id, but for the packaged fonts and `_theme.js` behind a packaged id.
  - `omega dev` watches the winner wherever it lives, and a deploy carries the company's `themes/` to the runner ([deploys.md](deploys.md)).
  - Desktop and the extension read their packaged themes only ([extension/themes.md](../extension/themes.md)).

Tier 2 stays: fork `themes/_template` for a full theme; `themes/base` remains
the fall-through layer for anything the theme doesn't cover, and base's
`_theme.scss` forwards classy's theme as the default skin css. The tier is
PROVEN in a real build by the brand-shape corpus's `shape-theme-override` cell
([#773](https://github.com/omegajs-dev/omega/issues/773)): a consumer-local
theme shadows the packaged one of the same id, and every file kind the cascade
resolves — layout, include, the scss entry, a section's html, its own section
js, and a lane left to the chain with `inherit: ['js']` — is read back out of
`dist/` ([testing.md](testing.md)).

### What you can set in classy

| Name | What it is | Where you write it |
|---|---|---|
| `$secondary`, `$success`, `$info`, `$warning`, `$danger`, `$light`, `$dark` | Bootstrap's colors beside the brand's own | the `with (...)` of the `@use` |
| `$headings-font-weight`, `$headings-line-height`, `$h1-font-size` to `$h6-font-size` | the headings | the same |
| `$font-size-base` | the base size of the words | the same |
| `$border-radius`, `$border-radius-sm`, `$border-radius-lg`, `$border-radius-xl` | the corners | the same |
| `$btn-border-radius`, `$input-border-radius`, `$card-border-radius` | the corners of the buttons, the fields or the cards alone | the same |
| `--omega-ground` | the page | `:root[data-bs-theme='light']` and `:root[data-bs-theme='dark']` |
| `--omega-surface`, `--omega-surface-2` | a card, and a box in one | the same two |
| `--omega-ink`, `--omega-ink-muted` | the words, and the gray ones | the same two |
| `--omega-line` | the lines | the same two |
| `--omega-font-ui`, `--omega-font-mono` | the font of the words, and of code | `:root` |
| `--omega-font-display`, `--omega-font-marketing` | the font of the headings, and of a website's big ones | `:root` |

- The brand's color is none of these: it is `brand.color` in the config.
- The other variables, for paddings and shadows say, are in classy's `_config.scss`. The other tokens are in `packages/web/core/css/tokens/_index.scss`.
- Classy has no gradients to set.

### What a page's own sheet can read

- **`@use 'config' as *;` gives a sheet the variables and the mixins of the theme and of Bootstrap, and no rule.** So the sheet of a page, a layout or a section holds its own rules alone. One that only reads variables is empty once it is built.
  - The same holds for [a window of a desktop app](../desktop/themes.md#per-page-css) and [a view of an extension](../extension/css.md#per-component-styles).
- **A page's sheet never loads `theme`, `omega:theme` or `omega:main`.** Each brings every rule of the theme a second time, after the main sheet, and the page loses what the brand set in its `main.scss`.
- `$primary` in a page's sheet is the theme's stock color. The brand's own is `var(--omega-accent)`.
- **A page's sheet is built alone, so it does not see what `main.scss` sets.** Put the brand's values into one small file that both read, under any name but `config`:

```scss
// src/assets/css/_knobs.scss
@forward 'config' with ($border-radius: 1rem);

// src/assets/css/main.scss
@use 'knobs';
@use 'omega:main';

// src/assets/css/pages/pricing/index.scss
@use '../../knobs' as *;
.my-card { border-radius: $border-radius; }
```

- All of the brand's values then stand in that file. A `main.scss` that loads it and sets one itself stops the build: "This module was already loaded, so it can't be configured".
- In an app and an extension `main.scss` loads `omega-desktop` or `omega-extension` in place of `omega:main`. There the file takes the brand's color too: `@use 'brand';` above the `@forward`, and `$primary: brand.$primary` in it.
- The page sheets that newsflash and neobrutalism ship take the theme's own values, also where a brand has set another one.
- **What a theme of a brand's own passes with `@forward 'omega:theme' with (...)` does not reach a page's sheet.** To have it there too:
  - write the values in the theme's `_config.scss`, as `@forward '../classy/config' with (...)`;
  - load that file first in its `_theme.scss`: `@use 'config' as *;`, then a plain `@forward 'omega:theme';`.
- **A sheet that extends a class of Bootstrap, or uses its mixins `btn-close-white` or `carousel-dark`, needs Bootstrap's rules**: `@use '../bootstrap/rules' as *;`.
  - A section's sheet adds that line. It is built into the main sheet, so Bootstrap stays in there once.
  - A page's sheet does not, since Bootstrap would stand twice on the page. Move the rule to `main.scss`. An `@extend` works there as it is, and the two mixins need the line.

### CSS fall-through — the two lanes (cp190, closes the audit's asymmetry)

Layouts/includes fall through per-file, but a theme's `_theme.scss` never
did — a non-classy theme rendered the shared `omega-*` vocabulary
unstyled on fall-through pages. Two blessed lanes now cover it, both
proven:

- **Partial/consumer themes** (no Bootstrap of their own): put
  `@forward 'omega:theme';` at the top of the theme's `_theme.scss` — the
  importer resolves through the layer roots and SELF-SKIPS the requesting
  file, so the forward lands on base's `_theme.scss` (a bridge forwarding
  classy's theme as the default skin css) and emits classy's whole
  chain (Bootstrap included, configured through the forward); the theme's
  own rules land after and win the cascade. Pinned in
  `test/themes/tiers.test.js` ("inheritance hatch").
- **Full sibling themes** (own Bootstrap config — newsflash): do NOT
  inherit wholesale (two Bootstraps); import classy's app/auth partials
  directly as the vocabulary FLOOR — they are deliberately TOKEN-PURE
  (zero Sass config coupling), so they paint through the importing theme's
  token re-values. The set: `layout/shell` (+ `.page-header`),
  `layout/footer` (the shared footer include speaks `omega-footer`
  vocabulary on every page — the floor supplies structure, the theme
  re-inks it), `app/panels` (table/statgrid/iconbtn/count), `pages/auth`,
  `components/receipt`, `components/badges` (dot-status; the chip left for the
  core component sheet in #242, so every theme gets it with no floor at all). Import
  EARLY (the floor sits UNDER the theme's voice, so later theme rules win
  collisions like classy's `.badge` base). Live models:
  `themes/newsflash/_theme.scss`, `themes/neobrutalism/_theme.scss`.
  NOT in the floor and never needed there: `components/buttons` and
  `components/forms` are Sass-config coupled, so the two app-chrome pieces they
  used to hide — `.btn-icon` and `.omega-search` — moved to the core component
  sheet in [#303](https://github.com/omegajs-dev/omega/issues/303). A sibling
  theme that skipped them rendered a native UA button box beside the breadcrumb
  and a native search field with reboot's inverted `kbd` (a solid cream slab on
  a dark skin). Anything else a base surface renders takes the same route: the
  core sheet, never a widened floor.

**The guard ([#98](https://github.com/omegajs-dev/omega/issues/98))**: the web
asset lane reads the COMPILED main bundle for three sentinels the two lanes both
guarantee — `.omega-auth`, `.omega-statgrid`, `.omega-footer`, one per
fall-through surface (the other floor partials ride along unsentineled) — and a
non-classy theme missing ANY of them gets one loud build WARNING (never a failure)
naming the theme, the missing piece (hatch vs floor — decided by whether the
bundle defines `--bs-body-bg`, i.e. whether the theme ships its own Bootstrap),
and the exact line to add. `packages/web/src/theme-vocabulary.js`; every bundled
theme is silent, pinned in `test/themes/tiers.test.js` ("fall-through guard").

- **A theme with a Bootstrap of its own loads the rules itself**: `@use '../bootstrap/rules';` in its `_theme.scss`, right under `@use 'config' as *;`. Nothing loads them for it, since a theme may have no Bootstrap at all.
- A theme that reads Bootstrap's variables and lacks that line has no grid, no buttons and no forms. The build warns of that alone, and names the line.

Rule for classy authors: app/auth vocabulary partials MUST stay token-pure
— a Sass config dependency there breaks every sibling theme's floor.

### What a theme of your own keeps to

- **Write a dark rule the plain way**: `[data-bs-theme='dark'] .thing`. The build puts it into the styles of the first paint when `.thing` is painted first ([web/index.md](../web/index.md)), so a dark page is dark at once.
- **No page is wider than a phone's screen.** omega's own suite opens every default page at 320, 360 and 390 pixels on its three themes. A long word, such as an address written out, breaks by itself. A theme of your own keeps to three rules:
  - The gaps of a row are no wider than `gx-4` on a phone: `row gx-4 gx-md-5 gy-5`, never `g-5`.
  - A grid or flex item that holds a cut-off text (`text-truncate`) or a long word has `min-width: 0`, or the text pushes the page wide.
  - A row's second text may wrap: give `.omega-rowlist__meta` no `flex-shrink: 0`.
- **A home page that opens with a colored band of its own** marks that `<section>` with `data-omega-first-paint`. Its reveals then start as the page is read.
  - Its rules are in the first paint too when the band stands in a template folder: `_layouts`, `_sections`, `_components` or `_includes`. One written straight into a page under `src/pages/` is not read for that.

## Content-page vocabulary (default pages + blueprints)

Every classy frontend default page composes from one shared set
(`themes/classy/css/marketing/_content.scss` + the existing section/bento
vocab): `omega-page-hero` (+ `omega-display--page`) opener, `omega-prose`
long-form (blog posts, legal md, bios), `omega-timeline`, `omega-post-card`
(the ONE blog card — `_includes/frontend/components/post-card.html`, shared
by index/related/category/tag grids), `omega-person`, `omega-facts`
(hairline-divided columns; `__value--num` serif numerals, `__sub` footnote),
`omega-chip-cloud`, `omega-blog-search`, and token-driven `.pagination`.
Consumer frontmatter keys are unchanged — pages re-rendered, data contracts
kept.

**Compositional set (cp147 — pages are COMPOSED, not centered)**:
`omega-hero-split` (asymmetric opener: statement + side rail),
`omega-duo` (label/head column + body column, sticky aside; column split
overridable via `--omega-duo-cols`), `omega-statement` (editorial letter
text — big serif with italic `<em>`), `omega-numbered` (principles list
with serif italic indices), `omega-channel` (contact/support rows),
`omega-band` (one wide hairline row — enterprise, platform strips),
`omega-form-panel` (the hairline container every long form sits in), and
the `.omega-quiet` fine-print voice.

**Post media + author contracts** (post-card AND the post page honor them):
`post.image: false` → designed no-media panel (serif italic category
monogram on dotgrid), never a 404 `<img>`; `post.image: "<path>"` → that
image lazy-loaded; absent → the `.jpg`, `.jpeg` or `.png`, in small letters, that is there in the post's
[own folder](../web/template-kit.md#pictures-and-videos). An author that resolves to no team member renders a neutral
pen-nib mark + the brand name (no broken avatar rows).

**Footer pattern** (`frontend/sections/footer.html` + `css/layout/_footer.scss`,
draft-2): brand block (lockup + one-liner + social icon row) beside auto-fit
link columns; ONE hairline base row where copyright, legal links, the
language dropup pill, and the segmented appearance control all share the
same 1.75rem scale. The appearance segments are plain `data-appearance-set`
buttons — core appearance.js stamps `.active`/`aria-pressed`. The brand
lockup class (`.omega-nav__brand`) is root-scoped and shared by nav +
footer.

**Per-page theme css slot**: `themes/<theme>/css/pages/<page>/index.scss`
compiles to its own bundle and loads after main css AND core's page sheet — one
rule, every layer's sheet in layer order ([#624](https://github.com/omegajs-dev/omega/issues/624)). That's where a theme outranks core page
rules; classy's `status` and `feedback` entries repaint the JS-toggled `bg-*`
state classes (a class contract — never rename them) into the hairline
language there.

## App panels (App DNA — dashboard/admin content)

`themes/classy/css/app/_panels.scss`: `omega-statgrid` (the DIRECTION
merged stat card — ONE card, hairline column dividers, micro-label +
tabular value + delta chip per cell; it sizes off ITS OWN width, never the
viewport — `--omega-statgrid-cols` sets the column CEILING and cells reflow
below a 10rem floor, so a statgrid nested in a half-width card wraps instead
of overflowing), `omega-panel-title` (the 14/650 card-title voice), and
`omega-activity` (hairline-divided feed rows with neutral icon chips).
The backend dashboard layout and the admin dashboard/users blueprints
render on these; every JS-populated id (`stat-*`, tables, charts) is a
contract and stays.

## Categorical tones + the interactive affordance (#72)

Two shared utility sets in `core/css` — core, not classy, so every theme
inherits them:

- **Tones** (`core/css/core/_tones.scss`): `.omega-tone-1`…`.omega-tone-6` set
  `--omega-tone` to the matching `--omega-chart-*` slot, and
  `.omega-badge-tone` paints a chip with it (`color-mix` tint, no
  uppercasing — a tone label is an identifier, not a word). ONE ramp for two
  surfaces: a chart series and the badge naming the same thing are the same
  color. Which name falls in which slot is the page's business. The sheet
  loads after the theme forward, so it outranks a theme's own chip rules.
- **`.omega-interactive`** (`core/css/motion/_index.scss`): the whole-surface
  click affordance — the surface warms on hover AND `:focus-visible`, an
  accent ring on focus, an accent-subtle tint on press. `--lift` adds the
  card lift (2px up, shadow-2) that presses back down; a row takes the base
  class alone. `prefers-reduced-motion` drops the transition and the lift, and
  classy drops the lift outright (see "classy never raises on hover" below).

Charts read the same ramp: `core/js/libs/charts.js` (`chartColors()`) resolves
`--omega-chart-1…6` off `:root` and hands them to the chart definition as its
theme palette, so a chart follows the brand ramp and dark mode without knowing
either exists. A surface that means a STATUS passes the
status tokens explicitly instead (`colors: ['var(--omega-ok)', …]` — the
helper's `resolveColor` reads them off the live sheet); the admin dashboard's
plan doughnut is the reference case ([#74](https://github.com/omegajs-dev/omega/issues/74)).

Graphs read the same ramp again: `core/js/libs/graph.js` (`graphTheme()`) maps
`--omega-chart-1…6` onto mermaid's per-item slots (`cScale0…5` and `pie1…6`),
and the rest of a diagram off `--omega-ink`, `--omega-surface`/`--omega-surface-2`,
`--omega-line` and `--omega-accent` — the accent is the node outline, the one
place the brand color lands in a diagram
([#169](https://github.com/omegajs-dev/omega/issues/169)). Mermaid paints
with literal colors, so every token is resolved before it is handed over, and
the read happens at draw time: like charts, a light/dark flip lands on the next
redraw and nothing listens for it.

## One status hue site-wide

`--omega-ok` / `--omega-warn` / `--omega-danger` are the ONLY greens, ambers
and reds on a site. Each ships with an `-rgb` channel twin (`--omega-ok-rgb:
18, 146, 92`) because Bootstrap's translucency utilities paint from
`rgba(var(--bs-success-rgb), …)`, which no `var()` can feed a hex to. Every
theme's root bridge points `--bs-success`/`-warning`/`-danger` and their `-rgb`
companions at the tokens, AFTER Bootstrap compiles, so `bg-success`,
`.text-success` and a token-painted glyph are the same color in both modes —
the /status page's "all systems operational" and the uptime bars beneath it
were two different greens in dark mode until this landed
([#13](https://github.com/omegajs-dev/omega/issues/13)).

Affirmation ticks ride that same bridge: every "you get this" check (plan
features, benefit lists, hero meta, comparison "yes" cells, signup benefits)
wears Bootstrap's `.text-success` on the icon or its wrapper, and nothing else.
There is no framework class for it: the `.omega-check`/`--omega-check` seam
was deleted (Ian's ruling 2026-07-31, #44) because it computed exactly
`.text-success`: a concept Bootstrap already names is expressed through
Bootstrap's hook, and `omega-*` is only for concepts Bootstrap has no name for.
A call site NEVER paints a check its own color (#11's call-site rule stands).

**A theme that re-values a status hue MUST re-value its `-rgb` twin** (only
newsflash does today) or the two drift apart again. `test/styles/tokens.test.js` pins
both halves: the twins exist in every stamp, and the bridge is the LAST
`--bs-success` in every theme's compiled css.

## Motion library

CSS: `core/css/motion/_index.scss`. Engine: `@omega.js/client/modules/motion.js`
(`createMotion()`), started by `core/js/first-paint.js` and registered on the
omega library by `core/js/core/motion.js` — shared with desktop/extension at C4
exactly like icon-renderer.

| Surface | Use |
|---|---|
| `data-omega-reveal="up\|fade\|left\|right\|scale"` | reveal once on scroll-in. Below 576 pixels `left` and `right` come from below, like `up`: a part that waits beyond the edge makes the page wider |
| `data-omega-reveal-stagger="60"` (parent) | staggers child reveals (ms step, 60 when the value is empty): child N gets `--omega-reveal-delay: N × step`. The default and the formula live ONCE, in `applyStagger` (`@omega.js/client/modules/reveal-stagger.js`): the engine imports it, and head.html's inline starter runs the same function, printed in at build time (below) |
| `data-omega-first-paint` (band) | the band IS the first viewport: its reveals are started at PARSE time by head.html's inline starter (no fetch), and a rotator inside it opens on its first word (css) |
| `data-omega-countup` | counts to the number already in the markup |
| `data-omega-rotate="2600"` | children cycle (hero word rotator, quotes). Below 576 pixels a phrase breaks between its words |
| `data-omega-marquee` + `.omega-marquee__track/__item` | seamless loop — the set is cloned until half the track covers the container (never runs dry), constant px/s (attr value overrides); clones are `aria-hidden` with focusables detabbed (`tabindex=-1`, still mouse-clickable) so interactive sets (newsflash ticker headlines) stay accessible |
| `data-omega-scroll-watch="24"` | stamps `data-omega-scrolled` (glassy nav) |
| `data-omega-segmented` | gliding-thumb segmented control: engine injects `.omega-segmented__thumb` and tracks the checked/`.active` segment ([button groups](#sliders-and-button-groups), billing toggle, footer appearance) |
| `data-omega-dotfield="22"` | canvas dot grid (value = px spacing): slow traveling wave, dots tint along ONE drifting rainbow gradient, pointer glow (tracked window-level so the fixed nav can't blind it); the loop starts only once first paint has settled and repaints at 30fps (below), reduced motion gets ONE still grid, and static CSS dots remain for no-JS |
| `.omega-hover-lift/-raise/-dim`, `.omega-pressable`, `.omega-hover-nudge .omega-nudge` | pure-CSS hover/press effects |
| `.omega-interactive` (+ `--lift`) | whole-surface click affordance: warm on hover/focus-visible, ring on focus, tint on press |
| `.omega-float`, `.omega-caret` | ambient float, terminal caret |

Resilience rules (load-bearing):

- Reveal styles only hide content under the inline `html[data-omega-motion]`
  stamp (head.html) — **no JS means a fully visible page**.
- **A reveal never waits for the big bundle**
  ([#585](https://github.com/omegajs-dev/omega/issues/585)). The stamp lands
  before first paint, so a hidden reveal that waited on the engine's
  IntersectionObserver was blank text for the whole JS download on a cold cache
  — LCP measured on an empty band. The cause was never the animation but WHERE
  the starter lived: `core/js/main.js`, behind firebase/auth/analytics init. The
  fix is `core/js/first-paint.js` — its own asset entry, loaded from `head.html`
  as a deferred `type="module"` script, so it runs the moment the DOM is parsed:
  ahead of the main bundle's module in the foot, and independent of images,
  fonts and firebase. Same engine, same CSS transition, same feel; it just
  starts when the DOM is ready instead of when the app is.
- **The band in the FIRST viewport starts its reveals at PARSE time**
  ([#763](https://github.com/omegajs-dev/omega/issues/763), Ian's ruling
  2026-09-02). Booting the engine early made the gate cheap, not free: the
  reveal lane is a SCROLL lane, and the opening band is never scrolled to.
  Holding it at opacity 0 until the observer fires cost the playground homepage
  ~2.0s of a 2,588ms mobile LCP, measured on `p.omega-hero__sub`
  ([#749](https://github.com/omegajs-dev/omega/issues/749)). #749 answered
  that by taking the hero copy out of the lane entirely; the above-the-fold fade
  is part of the design, so the attributes came back and the ATTRIBUTE changed
  meaning instead. A band that declares `data-omega-first-paint` is run by an
  inline starter in `head.html`, right after the motion stamp: a plain script,
  no module and no fetch. A MutationObserver on `document.documentElement`
  collects the reveals in each batch of added nodes, and **the guard is per
  ELEMENT, never per band** — the parser hands a band over at its OPEN tag, when
  it holds no copy yet, so a band-level "handled" flag stamps nothing and leaves
  the work to `DOMContentLoaded`, which waits for the deferred bundles: the very
  wait this removes. Each batch coalesces TWO animation frames — the first
  paints what was collected at opacity 0, which is the transition's starting
  state, the second stamps it — then re-applies the stagger across the whole
  container (`--omega-reveal-delay` per child; parse order is document order, so
  an index never changes and re-setting a value restarts nothing) and sets
  `data-omega-inview`. **The stagger is the engine's own, never a copy**: the
  starter cannot import a module, so the web build prints `applyStagger`'s
  source into it from its one home, `@omega.js/client/modules/reveal-stagger.js`
  (the `revealStagger` global, registered in `packages/web/src/head-globals.js`
  the way web's build already requires `icon-core`). That function closes over
  nothing, because the inlined copy has no module scope, and
  `packages/web/test/styles/reveal-stagger.test.js` runs the rendered starter and
  the module side by side and holds head.html and motion.js to carrying no
  formula of their own. `DOMContentLoaded` disconnects the
  observer after one last pass, as a backstop. The engine's `observeReveal`
  returns early on a stamped element, so its later boot changes nothing inside
  the band, and the starter needs no reduced-motion guard of its own: the reveal
  lane hides only under `(prefers-reduced-motion: no-preference)`, so a visitor
  who asked for less motion gets the final state either way, JS or no JS.
  **The inline critical block has to carry the reveal lane** for any of that to
  be visible: every reveal rule is scoped `html[data-omega-motion] …`, a token
  no markup scan can see, so PurgeCSS purged the lane out of the block and a
  built page painted its copy VISIBLE, stamped it, and met the deferred sheet
  with the element already resolved — no fade at all. The critical extractor
  safelists that one lane (`src/assets.js`, ~1.1 KB), pinned by
  `test/performance/critical-css.test.js`. So the marketing
  hero's copy stack (badge, headline, sub, CTAs, meta, frame) is back on the
  lane behind its `data-omega-reveal-stagger="40"` container, and so is any
  markup the template never sees (an authored `demo_html` slot, a custom hero
  animation folder). The headline's word rotator is the one above-the-fold gate
  the starter does NOT resolve — the engine owns the cycle — so its css rule
  stays: inside a first-paint band the FIRST word paints with the document and
  yields the moment the engine stamps `data-omega-active`, which it does on that
  same child. Below-the-fold bands keep the one lane, untouched.

  **A first-paint band fades on its own, shorter token.** Chrome reports the
  largest element painted only when its fade ENDS, so the first viewport's
  transition and the stagger ahead of it land on LCP in full; the proof on the
  playground home (mobile, slow 4G) put the 550ms reveal behind a 90ms stagger
  750ms past first paint. `motion/_index.scss` therefore times
  `[data-omega-first-paint] [data-omega-reveal]` with `--omega-speed-first-paint`
  (300ms in core) and the hero's stagger is 40ms a step: the same fade, the same
  lane, 400ms past first paint. Below the fold nothing changed, because no
  metric watches a scroll-in reveal. A theme re-times the first viewport by
  setting the token, exactly as it sets `--omega-speed-slow` for the rest.

  **Every first-viewport band declares the attribute, not just the hero**
  ([#467](https://github.com/omegajs-dev/omega/issues/467) Phase 2). The
  five the #749 worker found still gated took the identical treatment:
  `about/hero` (both its layouts, photo-lead and split), the document masthead
  in `_layouts/frontend/core/minimal.html`, and the opening bands of
  `download.html`, `contact.html` and `pricing.html`. Four of them compose
  their copy through the shared `heading/masthead` component, which emits the
  reveal attributes itself, so the component takes a `first_paint: true`
  switch rather than losing them. The follow-up pass then walked the REST of
  that component's callers, and every one of them proved to be its page's
  opening band too: `status.html`, `feedback.html`, `blog/index.html` and the
  four blog taxonomy layouts, `team/index.html`, `legal/document.html` (whose
  band wears `omega-legal__head`, not a dotgrid), `alternatives/index.html`
  and `alternatives/alternative.html`, the three `collection/` layouts,
  `extension/index.html` and `updates/index.html`. The switch stays on the
  component because a MID-page caller (a consumer's own composition, the
  component gallery) still belongs on the reveal lane. Those masthead clusters
  therefore carry no reveal attributes at all, which #763 left exactly as it
  found them: the starter animates whatever a first-paint band carries, and
  these bands carry nothing. Below the fold on every one of these pages,
  nothing changed. Pinned by
  `packages/web/test/performance/first-paint-bands.test.js`.
- **The first-paint script is the one early seam, and it stays small.** Anything
  that must beat the big bundle belongs there (brand custom hero animations,
  [#441](https://github.com/omegajs-dev/omega/issues/441), ride the same
  engine and get the same early start) — weighed against that budget. It must
  never import `@omega.js/client`: the runtime import drags the whole client into
  the bundle and rebuilds the very problem it exists to solve. The motion
  module's subpath is standalone by design, and `core/js/core/motion.js` adopts
  the running instance rather than starting a second one.
- **One lane, not two** (Ian's ruling 2026-08-26). An earlier round answered
  #585 with a second, pure-CSS entrance lane (paint-time keyframes, a 120ms
  lead-in, an `:nth-child` stagger cap, a 1s auto-resolve net, `will-change`
  staging). It put the text on screen but at a different rhythm and a different
  start moment than the reveal everywhere else — a visibly worse animation. It
  is deleted: no `omega-reveal-in` keyframe, no `--omega-reveal-wait`, no
  `html[data-omega-motion-ready]` gate, no `data-omega-reveal-lead` hook. A
  band's stagger is again the engine's job alone, from the one number its author
  writes on the cluster (`data-omega-reveal-stagger="70"` → `--omega-reveal-delay`
  per child).
- **Ambient motion waits for first paint; a mutation never reads geometry
  behind itself** ([#752](https://github.com/omegajs-dev/omega/issues/752)).
  The homepage hero carries `data-omega-dotfield`, and the engine used to start
  its loop the moment it scanned: a full canvas grid repainted on every one of
  the display's frames, on the page's own thread, through the whole LCP window.
  The rules below answer it, and they are the pattern for anything ambient
  this engine grows next:
  - **The settle signal.** No measure, no style read and no paint until the
    first `requestIdleCallback` AFTER the load event (a 2s timeout, so a
    permanently busy page still gets its field), or the load event itself where
    idle callbacks do not exist. The wait for the load event has a ceiling:
    after 10 seconds it starts even if the window's load never fires. The
    `whenSettled(fn, options)` helper in `packages/client/src/modules/dom.js`
    is the one implementation, shared with the Sentry start.
  - **The handoff stamp rides the first painted grid.** classy fades its CSS
    fallback dots out on `.omega-dotgrid[data-omega-dotfield-ready]::before`,
    so `data-omega-dotfield-ready` lands with the grid that replaces them and
    never at scan: stamped early it left the hero backdrop blank for the whole
    wait. The engine keeps its own re-entry set, so a rescan before the stamp
    exists still installs exactly one field.
  - **A capped cadence.** The field then repaints at 30fps, not at whatever the
    display offers: the wave crawls (~900px crest, a 20s rainbow cycle), so 30
    reads exactly like 60 and costs half the main thread, and a 120Hz display
    pays the same 30, not double. The pointer trail still eases on every frame
    (cheap), so its feel is unchanged. Under `prefers-reduced-motion` the field
    paints ONE grid, held at the start of the wave, with no loop and no pointer
    tracking; it repaints only on a resize or a `data-bs-theme` flip, and
    re-reads `--omega-line-strong` there, because the once-a-second color poll
    lives inside the loop that path does not have.
  - **The marquee measures in a later frame.** `build()` replaces the track's
    children and reads the set width one `requestAnimationFrame` later, never
    in the tick that just mutated it: that read was a forced synchronous
    reflow on every build, and a build runs on resize, on `fonts.ready` and on
    every image load in the set. A burst of those collapses to ONE measure, so
    the second never sizes the loop from a track the first just cloned.
- `prefers-reduced-motion` renders final states: reveals resolve instantly,
  count-ups show their target, rotators hold the first word, marquees park.
  EVERY continuous loop in `core/css` and in the theme sheets this package
  authors parks with them (vendored Bootstrap keeps upstream's own behavior):
  the `.animation-*` utilities (spin, pulse, pulse-right, bounce, wiggle, flex,
  shimmer), the motion library's float, marquee, and caret blink, the lazy-load
  and binding shimmers, the exit-popup wave, the studio record pulse, the
  download/extension walkthrough pointers, and the theme loops (the typing
  dots, the org-chart flow lines, the ticker pulse, the CTA rings, the
  infinite-scroll track). The one-shot fades, slides, and popups already end on
  their final state. `test/styles/reduced-motion.test.js` derives its roster from every
  core and theme sheet that declares `infinite`, so a new unparked loop fails
  the suite.
- **Autoplaying video parks in JS, because CSS cannot pause one**
  ([#499](https://github.com/omegajs-dev/omega/issues/499)). The motion
  engine's scan is the ONE lane: under `prefers-reduced-motion` it strips
  `autoplay` from every `video[autoplay]`, pauses it, and turns its controls
  on, so the poster holds and the visitor decides. It applies to every
  autoplaying band at once (the hero's video demo, `marketing/product-demo`) —
  a section never forks its own pause. Once parked, a rescan leaves a video
  the visitor started alone.
- **The PurgeCSS safelist keeps what a script stamps at runtime** and the content scan never sees (`PURGE_SAFELIST` in `src/assets.js`): every `omega-`-namespaced selector, the share buttons' `social-share-<platform>` classes, and Bootstrap's own JS-toggled transition classes (`collapse`/`collapsing`/`show`/`showing`/`fade`).
  - **New runtime-stamped classes must live in the `omega-` namespace**, or join the safelist explicitly.
  - One selector shape is dropped whatever it names: [web/index.md](../web/index.md#key-contracts).

**Classy never raises on hover** (Ian 2026-08-29,
[#686](https://github.com/omegajs-dev/omega/issues/686)). Nothing travels
upward under the pointer in classy — not a button, not a card, not a tile.
Everything else a hover does stays: the warm, the ring, the shadow, the line,
the press, and the hero frame's tilt. The raise itself is SHARED css (core's
motion library serves every skin, and newsflash/neobrutalism import classy's
floor partials), so classy OPTS OUT in `themes/classy/css/base/_no-raise.scss`
— loaded last by its `_theme.scss` — and every other theme keeps its lifts.
Raises classy owns alone are gone from their own files instead. The legacy
`.hover-up` utility needs one specificity step (`html .hover-up:hover`) because
`core/css/core/_animations.scss` lands AFTER every theme, and a re-declared
hover transform carries its `prefers-reduced-motion` park with it, since a
media query adds no specificity. `test/styles/hover-raise.test.js` compiles both the
classy and a sibling bundle, so a new raise reaching classy fails the suite.

**Every loading state carries a visible animation** (Ian 2026-08-15). Any
surface that WAITS — a poll, a fetch, a build, a webhook that has not landed —
shows an animated waiting indicator: the Bootstrap `spinner-border` idiom
(`role="status"` plus a `visually-hidden` label; `spinner-border-lg` for a
full-panel wait) for a spinner, the binding skeleton's shimmer for
placeholder content. Bare text alone is never a waiting state: with nothing
moving, a page that is working looks broken. Under `prefers-reduced-motion`
the indicator swaps to a STATIC state that still says what is happening —
park the loop (`animation: none`) and keep visible copy naming the wait
beside it, because vendored Bootstrap only slows its own spinner, so the page
rendering one owns the park (the confirmation page's
`core/css/pages/payment/confirmation/index.scss` is the reference).

## Copy register

Product copy — every string a visitor reads: layout and section copy,
section-defaults `json5`, and the JS string literals that render into the
page — **never uses em dashes**. Use a comma, a semicolon, a period, or
parentheses instead, whichever the sentence actually wants (Ian 2026-08-15).
The rule is about COPY, not about code: comments, `docs/`, frontmatter
headers, and `logger.*` messages are not rendered and are untouched, and a
bare `—` standing in as a placeholder glyph or a range separator is
typography rather than a sentence.

## classy v2 (the flagship skin)

Warm-paper light / de-blued charcoal dark; zero gradients (the only permitted
fades are alpha masks and monotone chart fills; the one exception is the pastel `.omega-btn-ring`, see `docs/web/classy-v2/DIRECTION.md` § The gradient ring); ink primary buttons
(`.btn-adaptive` — built from `$dark`/`$light` by the shared overrides layer);
accent reserved for links, active states, focus, meters, chart series-1, and
small signals. Marketing display voice is the serif `--omega-font-marketing`
(`.omega-display`); app surfaces stay on the grotesk. The app chrome rides
`.omega-shell` with the content area drawn as one big rounded surface card
(matching margins/radii on topbar + main — the markup contract is untouched).

Structure: `_config.scss` (consumer knobs + Bootstrap's variables) → Bootstrap's rules → `css/base`
(root bridge, typography, utilities) → `css/components`
(buttons/cards/forms/badges/dropdowns) → `css/layout`
(general/nav/footer/shell) → `css/marketing` (hero/bento/sections) →
`css/pages` (auth) → shared `../bootstrap/overrides`.

Section chrome is data-driven: `_includes/frontend/sections/{nav,footer}.html`
and the shared app chrome `_includes/global/sections/{app-sidebar,app-topbar,
page-header}.html` render JSON section data (`core/_includes/**.json`,
consumer-overridable per file). The sidebar supports an optional project
selector module (`selector:`), nested collapsible groups, badges, an ad slot
(`bottom.ad.enabled`), and the auth-bound user row; the topbar carries the
drawer/rail toggles, the breadcrumb trail (from `theme.header.breadcrumbs`),
custom actions, the account dropdown and, where its data asks for one, a search box. Each
region rides its own page switch: `theme.sidebar.enabled: false` drops the rail
AND the two topbar toggles that drive it (dead buttons otherwise, naming an id
the page no longer carries,
[#740](https://github.com/omegajs-dev/omega/issues/740)), and
`theme.topbar.enabled: false` drops the topbar.

A link's `icon` carries the FULL Font Awesome class string
([#903](https://github.com/omegajs-dev/omega/issues/903)): `icon: 'fa-brands
fa-github'`, rendered exactly as authored, so the whole chrome spells one key one
way, the nav, the sidebar, the topbar (its notifications bell included), the page
header (its title's `theme.header.title.icon` included), the account dropdown,
the account section header and the footer, and any family the set carries is
reachable. The mechanism behind the markup: [icons.md](icons.md).

- **omega's own top bars have no search box.** A brand with something to search asks for one in its own top bar data, `src/_includes/backend/sections/topbar.json`: `search: { action: '/find', name: 'term', placeholder: 'Find a song' }`.
  - Each of the three is optional. With no `action` the box goes to the site's one search, `/blog`, and with no `name` the text goes as `q`.
  - The file replaces omega's own whole, so it keeps the `actions` you want, the account menu among them.
  - The script finds the box by `id="topbar-search-form"`. A brand's own copy of `app-topbar.html` without that id is sent by the browser itself.
- The account dropdown and the auth-bound rows show the signed-in person from a page's first frame. A menu of a brand's own does too, when it keeps to four things: [client/bindings.md § An account menu of your own](../client/bindings.md#an-account-menu-of-your-own).

## The app shell markup

- Theme layouts emit this markup and `core/js/core/app-shell.js` drives it; `core/css/shell/_index.scss` gives it geometry only.

```html
<div class="omega-shell" data-omega-shell>
  <aside class="omega-shell__sidebar" id="…">
    …pinned head: brand, and any popover-owning module (the selector)…
    <div class="omega-shell__sidebar-scroll">
      …nav; text that hides in the rail wears .omega-shell__label…
    </div>
  </aside>
  <header class="omega-shell__topbar">
    <!-- both toggles render only while the page has a rail -->
    <div class="omega-shell__topbar-start">
      <button data-shell-toggle="drawer" aria-expanded="false" aria-controls="…">…</button>
      <button data-shell-toggle="collapse" aria-expanded="true" aria-controls="…">…</button>
    </div>
    <div class="omega-shell__topbar-end">…</div>
  </header>
  <!-- only when the page has a rail and NO topbar -->
  <button class="omega-shell__drawer-toggle">…</button>
  <main class="omega-shell__main">…</main>
  <div class="omega-shell__scrim" data-shell-dismiss></div>
</div>
```

- `app-shell.js` is delegated and declarative: `[data-shell-toggle="collapse"]` toggles the rail, `[data-shell-toggle="drawer"]` the mobile drawer, and `[data-shell-dismiss]` (or Escape) closes it.
- It stamps two states on `.omega-shell`, which the CSS keys off:
  - `data-shell-collapsed="true"` turns the desktop sidebar into the icon rail (persisted under the `shell.collapsed` storage key);
  - `data-shell-open="true"` slides the mobile drawer in with the scrim visible.
- Its API: `isCollapsed`, `isOpen`, `setCollapsed`, `setOpen`, `toggleCollapsed`, `toggleOpen`.
- The `.omega-shell--locked` variant never scrolls main, for the calendar and studio pages that manage their own interior scroll.

## Stable-API line (don't churn once consumers exist)

Token NAMES · `_config.scss` variable names · `.omega-shell` markup contract
(which since [#319](https://github.com/omegajs-dev/omega/issues/319) includes
the `__sidebar-scroll` region — hand-rolled shell markup without it gets a rail
that no longer scrolls its nav) · `_includes` section names + their JSON data
shapes · the motion attribute contract. Everything behind that line — values, partial internals, page
markup — iterates freely with the skin arc.
