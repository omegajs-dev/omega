/**
 * icon-core: the ONE place Font Awesome icon semantics live
 * (docs/shared/icons.md).
 *
 * Pure functions: no DOM, no fs, no transport, so web's build-time inlining
 * pass and desktop's main-process icon server both run THIS module and never
 * drift. Each consumer reads the files; this module decides everything ABOUT
 * them. The Node consumers require() this ESM file through the dist exports.
 */

// Icon asset packages, best-first: Pro when the brand supplies it, over the free
// set every install has. Pro is NEVER a dependency of any omega package:
// redistributing it is a license violation, so each brand brings its own copy.
const PACKAGES = ['@fortawesome/fontawesome-pro', '@fortawesome/fontawesome-free'];

// The ONE emitted directory name, on every surface: the build side re-exports it
// and every browser transport derives its base from it. `icons`, not `fa`,
// because flags ride the same tree. The extension manifest's
// web_accessible_resources repeats it as a literal, since that file is JSON.
const ICONS_DIR = 'icons';

// The free set's svgs/ directories. Pro supplies more (light, thin,
// duotone, sharp-*, …) — validation is by shape, not this list, so new
// Pro families work without this module tracking Font Awesome's catalog.
const STYLES = ['solid', 'regular', 'brands'];

// Style dirs are path segments too — same traversal rule as names, so an
// unknown style can only ever be a file-not-found, never an escape.
const STYLE_REGEX = /^[a-z][a-z-]*$/;

// Lowercase slug names only — lookups build file paths, so this whitelist
// is also what keeps callers (like desktop's IPC channel) from ever reading
// outside the icon directories.
const NAME_REGEX = /^[a-z0-9-]+$/;

// Attributes injected on the <svg> root at serve time: icons size to the
// surrounding font and inherit its color. overflow="visible" because a Font
// Awesome 7 glyph may draw OUTSIDE its viewBox (fa-lock's shackle), and the SVG
// default clips it.
const SVG_ATTRIBUTES = [
  ['width', 'width="1em"'],
  ['height', 'height="1em"'],
  ['fill', 'fill="currentColor"'],
  ['aria-hidden', 'aria-hidden="true"'],
  ['focusable', 'focusable="false"'],
  ['overflow', 'overflow="visible"'],
];

/**
 * Whether a value is a valid icon slug ('magnifying-glass').
 *
 * @param {*} name - Candidate icon name.
 * @returns {boolean} True for lowercase slug strings.
 */
function isValidIconName(name) {
  return typeof name === 'string' && NAME_REGEX.test(name);
}

/**
 * Whether a value is a plausible icon style ('solid', 'duotone',
 * 'sharp-light'). Shape-validated (path-safe slug), not whitelist-validated:
 * whether the style actually exists in the supplied icon set is decided by
 * the file lookup — a bogus style is a missing icon, never a crash or an
 * escape from the icon directories.
 *
 * @param {*} style - Candidate style.
 * @returns {boolean} True for lowercase path-safe style slugs.
 */
function isValidStyle(style) {
  return typeof style === 'string' && STYLE_REGEX.test(style);
}

/**
 * Inject the shared root attributes into a raw icon SVG string — each one
 * only when the root doesn't already carry it, so hand-authored SVGs keep
 * their own sizing/fill.
 *
 * @param {string} svg - Raw SVG source.
 * @returns {string} SVG with the inline-icon root attributes.
 */
function injectSvgAttributes(svg) {
  if (typeof svg !== 'string' || !svg.includes('<svg')) return svg;

  // No comment survives into the injected markup: Font Awesome ships a license
  // comment inside every glyph, and its `-->` TERMINATES any HTML comment the
  // icon sits inside, so a commented-out block would render. The emitted
  // /assets/icons/ files keep the comment, and the attribution with it.
  return svg.replace(/<!--[\s\S]*?-->/g, '').replace(/<svg([^>]*)>/, (match, existingAttrs) => {
    const toAdd = SVG_ATTRIBUTES
      .filter(([attr]) => !existingAttrs.includes(`${attr}=`))
      .map(([, pair]) => pair);

    return toAdd.length ? `<svg${existingAttrs} ${toAdd.join(' ')}>` : match;
  }).trim();
}

/**
 * Relative candidate paths for an icon, in lookup order: the requested
 * style first, then the brands fallback — so logos like 'apple' resolve
 * without callers knowing which side of the set they live on.
 *
 * @param {string} name - Icon slug.
 * @param {string} style - Requested style.
 * @returns {string[]} Relative paths to try against each icon root.
 */
function candidateRelPaths(name, style) {
  const candidates = [`${style}/${name}.svg`];
  if (style !== 'brands') {
    candidates.push(`brands/${name}.svg`);
  }
  return candidates;
}

// Font Awesome's class model: a base WEIGHT class, an optional FAMILY
// prefix class, and everything else is a modifier or the icon name.
const BASE_STYLE_CLASSES = {
  'fa-solid': 'solid', fas: 'solid',
  'fa-regular': 'regular', far: 'regular',
  'fa-light': 'light', fal: 'light',
  'fa-thin': 'thin', fat: 'thin',
  'fa-brands': 'brands', fab: 'brands',
};
const FAMILY_CLASSES = { 'fa-sharp': 'sharp', 'fa-duotone': 'duotone', fad: 'duotone', 'fa-sharp-duotone': 'sharp-duotone' };

// fa-* classes that are modifiers (style/size/animation/layout), not icon names.
// The size roster is the sheet's $fa-sizes map, all 12 of it (@omega.js/web
// core/css/core/_custom-font-awesome.scss). A shipped size class this list
// misses reads as an icon NAME and the renderer hunts for a glyph called '4xl'.
const MODIFIER_REGEX = /^fa-(?:solid|brands|regular|light|thin|duotone|sharp-duotone|sharp|fw|2xs|xs|sm|base|md|lg|xl|2xl|3xl|4xl|5xl|6xl|[0-9]+x|spin|spin-pulse|spin-reverse|pulse|beat|fade|beat-fade|bounce|shake|flip(?:-horizontal|-vertical|-both)?|rotate-(?:90|180|270|by)|inverse|border|pull-left|pull-right|stack(?:-1x|-2x)?|li|ul|sr-only)$/;

// Country flags are the SECOND namespace on this pipeline (#619) — not Font
// Awesome, but the same markup shape, the same lookup, the same emitted tree:
// `<i class="omega-flag omega-flag-us">` is `flags/us.svg`.
const FLAG_CLASS_REGEX = /^omega-flag-([a-z0-9-]+)$/;

/**
 * Parse an element's class list the way Font Awesome does:
 * `fa-sharp fa-light fa-play me-2` → { name: 'play', style: 'sharp-light' }.
 * Weight defaults to solid; a family class prefixes it (duotone-solid lives
 * in the bare `duotone` dir). A flag class (`omega-flag-us`) is the one
 * non-FA namespace and resolves to the `flags` style. Null when no icon name
 * is present.
 *
 * @param {Iterable<string>} classList - Element class names.
 * @returns {{ name: string, style: string }|null} Parsed lookup, or null.
 */
function parseIconClasses(classList) {
  let base = 'solid';
  let family = '';
  let name = null;

  for (const cls of classList) {
    const flag = FLAG_CLASS_REGEX.exec(cls);
    if (flag) {
      return { name: flag[1], style: 'flags' };
    }
    if (BASE_STYLE_CLASSES[cls]) {
      base = BASE_STYLE_CLASSES[cls];
    } else if (FAMILY_CLASSES[cls]) {
      family = FAMILY_CLASSES[cls];
    } else if (!name && cls.startsWith('fa-') && !MODIFIER_REGEX.test(cls)) {
      name = cls.slice(3);
    }
  }
  if (!name) {
    return null;
  }

  const style = (base === 'brands' || !family) ? base
    : (family === 'duotone' && base === 'solid') ? 'duotone'
      : `${family}-${base}`;
  return { name, style };
}

/**
 * Build the alias → canonical name map from fontawesome-free's
 * metadata/icon-families.json ('search' → 'magnifying-glass').
 *
 * @param {object} iconFamilies - Parsed icon-families.json content.
 * @returns {Map<string, string>} Alias slug → canonical slug.
 */
function buildAliasMap(iconFamilies) {
  const map = new Map();
  for (const [canonical, entry] of Object.entries(iconFamilies || {})) {
    for (const alias of entry?.aliases?.names || []) {
      map.set(alias, canonical);
    }
  }
  return map;
}

export {
  PACKAGES,
  ICONS_DIR,
  STYLES,
  STYLE_REGEX,
  NAME_REGEX,
  SVG_ATTRIBUTES,
  isValidIconName,
  isValidStyle,
  injectSvgAttributes,
  candidateRelPaths,
  parseIconClasses,
  buildAliasMap,
};
