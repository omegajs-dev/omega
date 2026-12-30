/**
 * head-globals: the values head.html needs from a JS home that Liquid cannot
 * reach, registered as Eleventy globals or set on `site`, so the template prints
 * the one home's answer instead of keeping a copy of its own.
 */
const { composeBrandTokens, rampDeclarations } = require('@omega.js/devkit/brand-tokens');
const { ogLocale } = require('@omega.js/devkit/translate');
const { applyStagger } = require('@omega.js/client/modules/reveal-stagger.js');
const { paintIdentity } = require('@omega.js/client/modules/identity-paint.js');
const { APPEARANCES, pickAppearance, followAppearance } = require('@omega.js/client/modules/appearance.js');
const { scriptJson } = require('@omega.js/client/modules/script-json.js');
const { installEarlyErrorBuffer } = require('@omega.js/monitoring/browser');

/**
 * Register the head's computed globals.
 * @param {object} eleventyConfig - the Eleventy config API
 * @param {object} options
 * @param {string} options.language - the site's default language code
 */
function registerHeadGlobals(eleventyConfig, { language }) {
  // og:locale wants Open Graph's language_TERRITORY form (en → en_US), and the
  // code → locale map is the devkit language SSOT.
  eleventyConfig.addGlobalData('ogLocale', ogLocale(language));
  // The inline first-paint starter cannot import the motion engine, so it runs
  // the engine's own applyStagger, printed from its source.
  eleventyConfig.addGlobalData('revealStagger', String(applyStagger));
  // The early script that draws the signed-in person, printed from its source for
  // the same reason.
  eleventyConfig.addGlobalData('identityPaint', String(paintIdentity));
  // The rule for the look of a page, printed whole: the list of modes, then the two
  // functions that read it.
  eleventyConfig.addGlobalData('appearanceRule', [
    `const APPEARANCES = ${scriptJson(APPEARANCES)};`,
    String(pickAppearance),
    String(followAppearance),
  ].join('\n'));
  // The early-error buffer the head inlines when Sentry is on, printed from its
  // one home in the monitoring package, so it catches errors from before the
  // main script runs.
  eleventyConfig.addGlobalData('earlyErrorBuffer', String(installEarlyErrorBuffer));
}

/**
 * `site.brandTokens`: the brand's accent ramps, and each mode's as the css the head inlines.
 * @param {string} [color] - `brand.color`
 * @returns {object|null} composeBrandTokens()'s answer plus `css: { light, dark }`, or null with no usable color
 */
function headBrandTokens(color) {
  const ramp = composeBrandTokens(color);
  if (!ramp) return null;

  const inlined = (half) => rampDeclarations(half).map((declaration) => declaration.join(':')).join(';');

  return { ...ramp, css: { light: inlined(ramp), dark: inlined(ramp.dark) } };
}

module.exports = { registerHeadGlobals, headBrandTokens };
