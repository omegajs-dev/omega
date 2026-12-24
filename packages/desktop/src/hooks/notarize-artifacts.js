// The DMG's own notarization, stapling and proof. The .app's ticket rides INSIDE
// the disk image, not on it: Gatekeeper assesses the IMAGE first, and an
// unstapled one is refused on a Mac that is offline.
//
// This is electron-builder's `artifactBuildCompleted`, which it awaits before it
// uploads; `afterAllArtifactBuild` runs after every upload is already queued. It
// reads the artifact's extension, so a leg with no .dmg is a no-op.

const fs = require('fs');
const path = require('path');
const Logger = require('@omega.js/devkit/logger');
const { shownValue } = require('@omega.js/config');
const { submit, stapleAndProve, toolRunner } = require('./lib/notarize-tools.js');

const logger = new Logger('notarize-artifacts');

/**
 * @param {object} event - electron-builder's artifactBuildCompleted event
 *   (`{ file, target, arch, packager, ... }`).
 * @param {object} [options]
 * @param {object} [options.env] - What holds the API key triple, and every command runs in (default: process.env).
 * @param {function} [options.run] - Command runner (test seam for xcrun/spctl).
 * @returns {Promise<void>}
 */
module.exports = async function notarizeArtifacts(event, { env = process.env, run = toolRunner({ env }) } = {}) {
  const dmg = event.file;

  if (path.extname(dmg).toLowerCase() !== '.dmg') {
    return;
  }

  const apiKey    = env.APPLE_API_KEY;
  const apiKeyId  = env.APPLE_API_KEY_ID;
  const apiIssuer = env.APPLE_API_ISSUER;

  if (!apiKey || !apiKeyId || !apiIssuer) {
    throw new Error('[notarize] APPLE_API_KEY, APPLE_API_KEY_ID and APPLE_API_ISSUER are required to notarize the DMG. Run `omega deploy` (its precheck pushes them for CI) or set them in the .env of the brand or its company.');
  }

  // The env load made the path of a file it found a full one, so nothing is looked for here
  if (!fs.existsSync(apiKey)) {
    throw new Error(`[notarize] APPLE_API_KEY file not found: ${shownValue(apiKey)}`);
  }

  logger.log(`Notarizing ${path.basename(dmg)} via App Store Connect API key (${apiKeyId})...`);
  await submit({ filePath: dmg, credentials: { apiKeyPath: apiKey, apiKeyId, apiIssuer }, run });

  await stapleAndProve({ filePath: dmg, kind: 'dmg', run });
  logger.log(`Stapled and verified: stapler validate + spctl --assess both accept ${path.basename(dmg)}.`);
};
