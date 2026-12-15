/** `brandPage({ config, modules, stubs, ...casePage options })`: a web suite's page of the brand, opened, loaded and booted in one word. */
const { casePage } = require('@omega.js/web/test');
const { createBootedPage } = require('../../dist/vendor/devkit/test/case-page.js');

module.exports = { brandPage: createBootedPage(casePage) };
