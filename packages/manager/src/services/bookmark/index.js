/**
 * Bookmark service: pushes the brand's console and dashboard links to the OMEGA
 * Companion extension, which files them under Ω / {Brand} / {Category}.
 *
 * It needs a running Chrome with the extension connected, so a headless run
 * skips cleanly. Where to install the extension: docs/manager/bookmark.md.
 */
const { createServiceRunner } = require('../../lib/service-runner.js');

module.exports.run = createServiceRunner({
  serviceDir: __dirname,
});
