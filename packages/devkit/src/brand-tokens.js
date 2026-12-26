/**
 * Brand accent ramp: derives the accent token family from ONE brand color
 * (`brand.color`): the accent, a shade that can be seen on the page, and the
 * accent fill, the brand's own color, for a shape that carries words. Every
 * output value is regenerated from parsed numbers, so nothing from config
 * reaches the emitted <style> block verbatim.
 *
 * One home, same hex in, same ramp out: @omega.js/web inlines the ramp into
 * <head> after its bundles, @omega.js/desktop and @omega.js/extension write
 * `renderBrandScss()` below to a generated `_brand.scss` their sass tasks
 * compile, and @omega.js/backend's emails read the light half.
 */

const INK_DARK = '#111213';
const INK_LIGHT = '#ffffff';

// Accents darker than this lightness brighten on hover instead of darkening
const HOVER_LIGHTEN_THRESHOLD = 0.25;

// Dark-mode variant: accents at/above this lightness are already legible on
// charcoal and pass through; darker ones lift into the floor..ceil band.
const DARK_KEEP_THRESHOLD = 0.66;
const DARK_LIGHTNESS_FLOOR = 0.55;
const DARK_LIGHTNESS_CEIL = 0.78;

// WCAG 1.4.11: the contrast a shape needs against its background to be seen
const VISIBLE_CONTRAST = 3;

// WCAG 1.4.3: the contrast words need against the shape behind them to be read
const READABLE_CONTRAST = 4.5;

// How far the lightness of a shade that cannot be seen moves per try
const LIGHTNESS_STEP = 0.005;

// Per mode: the token sheet's page, card and well (`--omega-ground`, `-surface` and
// `-surface-2`), which way a shade moves off them, and the alpha of the subtle wash
const LIGHT_MODE = { grounds: ['#f5f5f4', '#ffffff', '#ececeb'].map(parseHex), direction: -1, subtleAlpha: 0.12 };
const DARK_MODE = { grounds: ['#0d0d0e', '#151516', '#1d1d1f'].map(parseHex), direction: 1, subtleAlpha: 0.16 };

/**
 * Parse a 3- or 6-digit hex color.
 * @param {*} value - candidate color
 * @returns {{ r: number, g: number, b: number }|null} channels 0-255, or null
 */
function parseHex(value) {
  if (typeof value !== 'string') {
    return null;
  }

  const match = value.trim().match(/^#?([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!match) {
    return null;
  }

  let hex = match[1].toLowerCase();
  if (hex.length === 3) {
    hex = hex.split('').map((c) => c + c).join('');
  }

  return {
    r: parseInt(hex.slice(0, 2), 16),
    g: parseInt(hex.slice(2, 4), 16),
    b: parseInt(hex.slice(4, 6), 16),
  };
}

/**
 * WCAG 2.x relative luminance.
 * @param {{ r: number, g: number, b: number }} rgb - channels 0-255
 * @returns {number} 0 (black) to 1 (white)
 */
function relativeLuminance({ r, g, b }) {
  const linearize = (channel) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : (((c + 0.055) / 1.055) ** 2.4);
  };
  return (0.2126 * linearize(r)) + (0.7152 * linearize(g)) + (0.0722 * linearize(b));
}

/**
 * WCAG 2.x contrast ratio of two colors, in either order.
 * @param {{ r: number, g: number, b: number }} one - channels 0-255
 * @param {{ r: number, g: number, b: number }} other - channels 0-255
 * @returns {number} 1 (the same color) to 21 (black and white)
 */
function contrast(one, other) {
  const [dark, light] = [one, other].map(relativeLuminance).sort((a, b) => a - b);
  return (light + 0.05) / (dark + 0.05);
}

/**
 * Whether a color can be seen on every one of these backgrounds.
 * @param {{ r: number, g: number, b: number }} rgb - the color drawn
 * @param {Array<{ r: number, g: number, b: number }>} grounds - the backgrounds behind it
 * @returns {boolean} true when it reaches VISIBLE_CONTRAST on all of them
 */
function isVisible(rgb, grounds) {
  return grounds.every((ground) => contrast(rgb, ground) >= VISIBLE_CONTRAST);
}

/**
 * The ink that reads better on a color.
 * @param {{ r: number, g: number, b: number }} rgb - the fill behind the words
 * @returns {string} INK_DARK or INK_LIGHT
 */
function pickInk(rgb) {
  const [dark, light] = [INK_DARK, INK_LIGHT].map((ink) => contrast(parseHex(ink), rgb));
  return dark > light ? INK_DARK : INK_LIGHT;
}

/**
 * RGB (0-255) → HSL (h 0-360, s/l 0-1).
 */
function rgbToHsl({ r, g, b }) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;

  if (max === min) {
    return { h: 0, s: 0, l };
  }

  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h;
  if (max === rn) {
    h = ((gn - bn) / d) + (gn < bn ? 6 : 0);
  } else if (max === gn) {
    h = ((bn - rn) / d) + 2;
  } else {
    h = ((rn - gn) / d) + 4;
  }

  return { h: h * 60, s, l };
}

/**
 * HSL (h 0-360, s/l 0-1) → RGB (0-255).
 */
function hslToRgb({ h, s, l }) {
  if (s === 0) {
    const v = Math.round(l * 255);
    return { r: v, g: v, b: v };
  }

  const hueToChannel = (p, q, t) => {
    let tn = t;
    if (tn < 0) tn += 1;
    if (tn > 1) tn -= 1;
    if (tn < 1 / 6) return p + ((q - p) * 6 * tn);
    if (tn < 1 / 2) return q;
    if (tn < 2 / 3) return p + ((q - p) * ((2 / 3) - tn) * 6);
    return p;
  };

  const q = l < 0.5 ? l * (1 + s) : l + s - (l * s);
  const p = (2 * l) - q;
  const hn = h / 360;

  return {
    r: Math.round(hueToChannel(p, q, hn + (1 / 3)) * 255),
    g: Math.round(hueToChannel(p, q, hn) * 255),
    b: Math.round(hueToChannel(p, q, hn - (1 / 3)) * 255),
  };
}

/**
 * RGB → #rrggbb.
 */
function toHex({ r, g, b }) {
  const pair = (v) => v.toString(16).padStart(2, '0');
  return `#${pair(r)}${pair(g)}${pair(b)}`;
}

/**
 * Shift a color's lightness for its hover and active states, clamped to [0, 1].
 * @param {{ h: number, s: number, l: number }} hsl - base color
 * @param {number} amount - lightness delta, signed
 * @returns {string} #rrggbb
 */
function shiftLightness(hsl, amount) {
  const l = Math.min(1, Math.max(0, hsl.l + amount));
  return toHex(hslToRgb({ ...hsl, l }));
}

/**
 * Which way a color's own states go.
 * @param {{ h: number, s: number, l: number }} hsl - base color
 * @returns {number} 1 for a darker color, which brightens, and -1 for every other one, which deepens
 */
function stateDirection(hsl) {
  return hsl.l < HOVER_LIGHTEN_THRESHOLD ? 1 : -1;
}

/**
 * One color with its channels and its states.
 * @param {{ r: number, g: number, b: number }} rgb - the color's channels
 * @param {{ h: number, s: number, l: number }} hsl - same color in HSL
 * @param {number} [direction] - 1 brightens the states, -1 deepens them; the color's own way by default
 * @returns {object} { color, channels, hover, active }
 */
function composeStates(rgb, hsl, direction = stateDirection(hsl)) {
  return {
    color: toHex(rgb),
    channels: `${rgb.r}, ${rgb.g}, ${rgb.b}`,
    hover: shiftLightness(hsl, direction * 0.07),
    active: shiftLightness(hsl, direction * 0.11),
  };
}

/**
 * One color with each of its states checked on its own: one that passes stays, and one that
 * does not gives way to the same state of the other.
 * @param {object} own - composeStates() of the color
 * @param {object} other - composeStates() that went another way
 * @param {function({ r: number, g: number, b: number }): boolean} passes - the check of one state
 * @returns {object} { color, channels, hover, active }
 */
function checkStates(own, other, passes) {
  const checked = (state) => (passes(parseHex(own[state])) ? own[state] : other[state]);

  return { ...own, hover: checked('hover'), active: checked('active') };
}

/**
 * The fill: the brand's own color, for a shape that carries words. A state its words cannot be
 * read on goes the other way by the same step, so a shape with dark words gets lighter.
 * @param {{ r: number, g: number, b: number }} rgb - the fill's channels
 * @param {{ h: number, s: number, l: number }} hsl - same color in HSL
 * @param {string} ink - the color of the words on it
 * @returns {object} { color, channels, hover, active }
 */
function composeFill(rgb, hsl, ink) {
  const turned = composeStates(rgb, hsl, -stateDirection(hsl));

  return checkStates(composeStates(rgb, hsl), turned, (state) => contrast(state, parseHex(ink)) >= READABLE_CONTRAST);
}

/**
 * The shade that is drawn: the color itself when it shows on the page and on a card, else
 * its lightness moved until the well shows it too, with states that go further the same way.
 * A state of the color itself that all three do not show takes that further one in its place.
 * @param {{ r: number, g: number, b: number }} rgb - the fill's channels
 * @param {{ h: number, s: number, l: number }} hsl - same color in HSL
 * @param {object} mode - LIGHT_MODE or DARK_MODE
 * @returns {object} { color, channels, hover, active }
 */
function composeDrawn(rgb, hsl, { grounds, direction }) {
  // Always ends: black shows on every light ground, white on every dark one
  let movedHsl = hsl;
  let movedRgb = rgb;
  for (let step = 1; !isVisible(movedRgb, grounds); step += 1) {
    movedHsl = { ...hsl, l: hsl.l + (direction * LIGHTNESS_STEP * step) };
    movedRgb = hslToRgb(movedHsl);
  }
  const moved = composeStates(movedRgb, movedHsl, direction);

  if (!isVisible(rgb, grounds.slice(0, 2))) {
    return moved;
  }

  return checkStates(composeStates(rgb, hsl), moved, (state) => isVisible(state, grounds));
}

/**
 * Compose one accent ramp from resolved channels.
 * @param {{ r: number, g: number, b: number }} rgb - the fill's channels
 * @param {{ h: number, s: number, l: number }} hsl - same color in HSL
 * @param {object} mode - LIGHT_MODE or DARK_MODE
 * @returns {object} { accent, accentRgb, accentHover, accentActive, accentSubtle, accentInk, accentRing,
 *   accentFill, accentFillRgb, accentFillHover, accentFillActive }
 */
function composeRamp(rgb, hsl, mode) {
  const ink = pickInk(rgb);
  const fill = composeFill(rgb, hsl, ink);
  const drawn = composeDrawn(rgb, hsl, mode);

  return {
    accent: drawn.color,
    accentRgb: drawn.channels,
    accentHover: drawn.hover,
    accentActive: drawn.active,
    accentSubtle: `rgba(${fill.channels}, ${mode.subtleAlpha})`,
    accentInk: ink,
    accentRing: `rgba(${drawn.channels}, 0.35)`,
    accentFill: fill.color,
    accentFillRgb: fill.channels,
    accentFillHover: fill.hover,
    accentFillActive: fill.active,
  };
}

/**
 * Compose the accent token families from a brand color: the light ramp plus
 * a dark-mode variant (darker brand colors lift so they stay legible on the
 * charcoal ground — the classy v2 per-mode accent).
 * @param {string} color - brand color (#rgb or #rrggbb)
 * @returns {object|null} ramps for the head emitter, or null when unusable:
 *   { accent, accentRgb, accentHover, accentActive, accentSubtle, accentInk, accentRing,
 *     accentFill, accentFillRgb, accentFillHover, accentFillActive, dark: { …same shape… } }
 */
function composeBrandTokens(color) {
  const rgb = parseHex(color);
  if (!rgb) {
    return null;
  }

  const hsl = rgbToHsl(rgb);
  const darkHsl = hsl.l >= DARK_KEEP_THRESHOLD
    ? hsl
    : { ...hsl, l: Math.min(Math.max(hsl.l + 0.1, DARK_LIGHTNESS_FLOOR), DARK_LIGHTNESS_CEIL) };
  const darkRgb = hslToRgb(darkHsl);

  return {
    ...composeRamp(rgb, hsl, LIGHT_MODE),
    dark: composeRamp(darkRgb, darkHsl, DARK_MODE),
  };
}

/**
 * The ONE accent default. `brand.color` unset (or unusable) lands here, and the
 * classy theme's `$primary: … !default` carries the same hex purely as the Sass
 * mechanism that lets this partial win: the VALUE is decided here.
 */
const DEFAULT_BRAND_COLOR = '#2563EB';

/** The ramp's properties, the one list every surface prints them from, in this order. */
const RAMP_PROPERTIES = [
  ['--omega-accent', 'accent'],
  ['--omega-accent-rgb', 'accentRgb'],
  ['--omega-accent-hover', 'accentHover'],
  ['--omega-accent-active', 'accentActive'],
  ['--omega-accent-subtle', 'accentSubtle'],
  ['--omega-accent-ink', 'accentInk'],
  ['--omega-accent-ring', 'accentRing'],
  ['--omega-accent-fill', 'accentFill'],
  ['--omega-accent-fill-rgb', 'accentFillRgb'],
  ['--omega-accent-fill-hover', 'accentFillHover'],
  ['--omega-accent-fill-active', 'accentFillActive'],
];

/**
 * One ramp as css declarations: web's <head> and the generated partial both print these.
 * @param {object} ramp - one ramp (the light half, or `.dark`)
 * @returns {Array<[string, string]>} each property with its value, in RAMP_PROPERTIES' order
 */
function rampDeclarations(ramp) {
  return RAMP_PROPERTIES.map(([property, key]) => [property, ramp[key]]);
}

/**
 * One `selector { … }` block of the ramp, indented for the mixin body.
 * @param {string} selector - the rule's selector
 * @param {object} ramp - one ramp (the light half, or `.dark`)
 * @param {number} depth - indent depth in 2-space steps
 * @returns {string} the rule text
 */
function renderRampBlock(selector, ramp, depth) {
  const pad = '  '.repeat(depth);
  const declarations = rampDeclarations(ramp).map(([property, value]) => `${pad}  ${property}: ${value};`);

  return [`${pad}${selector} {`, ...declarations, `${pad}}`].join('\n');
}

/**
 * Render the generated `_brand.scss` a target's sass task writes: `$primary`,
 * plus a `ramp` mixin with the runtime `--omega-accent` family under the same
 * three stamps the token sheet uses.
 *
 * A MIXIN on purpose: a used module's css is emitted at its LOAD position,
 * ahead of the token sheet, so a root-level rule here would lose the cascade to
 * the placeholders it replaces. The consumer includes it after both.
 *
 * @param {object|null} tokens - composeBrandTokens() output, or null for the default
 * @returns {string} the partial's full text
 */
function renderBrandScss(tokens) {
  const ramp = tokens || composeBrandTokens(DEFAULT_BRAND_COLOR);

  return `// AUTO-GENERATED by the sass task from \`brand.color\` in omega.json5: edit the config, not this
// file. \`$primary\` is the brand's own color, which Bootstrap's color ramp compiles from, and
// \`ramp\` the runtime --omega-accent family @omega.js/web inlines into <head>. Include the mixin
// AFTER the framework module, so it beats the token sheet's placeholders.

$primary: ${ramp.accentFill};

@mixin ramp {
${renderRampBlock(':root', ramp, 1)}

  // The OS preference carries when no explicit choice is stamped...
  @media (prefers-color-scheme: dark) {
${renderRampBlock(':root', ramp.dark, 2)}
  }

  // ...and the appearance stamp beats the OS in BOTH directions.
${renderRampBlock(":root[data-bs-theme='dark']", ramp.dark, 1)}

${renderRampBlock(":root[data-bs-theme='light']", ramp, 1)}
}
`;
}

module.exports = { composeBrandTokens, contrast, parseHex, rampDeclarations, relativeLuminance, renderBrandScss, DEFAULT_BRAND_COLOR };
