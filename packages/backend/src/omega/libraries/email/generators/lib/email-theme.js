/**
 * The colors of every email: the one home that works them out from the brand and the
 * config, for the buttons, the links and the newsletter's pictures alike.
 */
const { pickBy } = require('lodash');
const { composeBrandTokens } = require('@omega.js/devkit/brand-tokens');

const DEFAULT_THEME = {
  primaryColor:   '#5B5BFF',
  secondaryColor: '#1E1E2A',
  accentColor:    '#F6F7FB',
  font:           'Inter, system-ui, sans-serif',
};

/**
 * The theme one email is drawn with: the written theme over omega's defaults, its
 * main color from `brand.color` when none is written. A color that cannot be read gives
 * the shades of omega's default.
 *
 * @param {object} args
 * @param {object} args.brand - { color }
 * @param {object} [args.newsletterConfig] - marketing.newsletter.content, for the newsletter alone; an empty `theme` key counts as not written
 * @returns {object} The theme, its `primaryColor` for what is read or drawn thin, plus `fillColor`
 *   for the pictures and the filled button and `fillInk` for the words on that button
 */
function emailTheme({ brand, newsletterConfig }) {
  const written = pickBy(newsletterConfig?.theme);
  const tokens = composeBrandTokens(written.primaryColor || brand?.color)
    || composeBrandTokens(DEFAULT_THEME.primaryColor);

  return {
    ...DEFAULT_THEME,
    ...written,
    primaryColor: written.primaryColor || tokens.accent,
    fillColor: written.primaryColor || tokens.accentFill,
    fillInk: tokens.accentInk,
  };
}

module.exports = { emailTheme };
