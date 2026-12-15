/**
 * The page half of every suite that reads the token sheet: the tokens a case
 * names, set on `:root` as a theme's sheet sets them.
 */

/** @param {Object<string, string>} tokens - custom property to value; one left out is unset, as on a page with no sheet */
export function setTokens(tokens) {
  Object.entries(tokens).forEach(([name, value]) => document.documentElement.style.setProperty(name, value));
}
