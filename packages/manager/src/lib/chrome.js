/**
 * `@omega.js/manager/chrome`: the Chrome a brand's own script starts, by devkit's one
 * lookup. The manager hands it on because it is what brings puppeteer to a brand.
 *
 *   const { resolveChrome } = require('@omega.js/manager/chrome');
 */

const { resolveChrome } = require('@omega.js/devkit/chrome');

module.exports = { resolveChrome };
