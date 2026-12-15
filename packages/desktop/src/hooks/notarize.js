// macOS notarization of the .app, with Apple's notarytool and the App Store Connect
// API key (APPLE_API_KEY, _ID, _ISSUER: docs/desktop/signing.md). The consumer's
// hooks/notarize/post.js runs after it. The DMG has its own hook (notarize-artifacts.js).
//
// Skipped ONLY for a non-darwin build. Missing keys THROW, and so does an app with no
// Developer ID signature: electron-builder SKIPS signing when it finds no identity
// and leaves an ad-hoc signature behind, which notarytool rejects. It returns only
// when the stapled .app is PROVED.

const path = require('path');
const fs   = require('fs');
const Logger = require('@omega.js/devkit/logger');
const { stapleAndProve, toolRunner } = require('./lib/notarize-tools.js');

const logger = new Logger('notarize');

module.exports = async function notarize(context, { env = process.env, run = toolRunner({ env }) } = {}) {
  const { electronPlatformName, appOutDir } = context;

  if (electronPlatformName !== 'darwin') {
    return;
  }

  const appleApiKey    = env.APPLE_API_KEY;
  const appleApiKeyId  = env.APPLE_API_KEY_ID;
  const appleApiIssuer = env.APPLE_API_ISSUER;

  if (!appleApiKey || !appleApiKeyId || !appleApiIssuer) {
    throw new Error('[notarize] APPLE_API_KEY, APPLE_API_KEY_ID and APPLE_API_ISSUER are required to notarize a mac build. Run `omega deploy` (its precheck pushes them for CI) or set them in the target .env.');
  }

  const apiKeyPath = path.isAbsolute(appleApiKey)
    ? appleApiKey
    : path.resolve(process.cwd(), appleApiKey);

  if (!fs.existsSync(apiKeyPath)) {
    throw new Error(`[notarize] APPLE_API_KEY file not found at ${apiKeyPath}`);
  }

  const appName = context.packager.appInfo.productFilename;
  const appPath = path.join(appOutDir, `${appName}.app`);

  // Notarization verifies a Developer ID signature; an ad-hoc one (what
  // electron-builder leaves when it finds no identity) fails the submission
  // instead ([#872](https://github.com/Omega-JS-Stack/omega/issues/872)).
  if (!isDeveloperIdSigned(await readCodesign(appPath, run))) {
    throw new Error(`[notarize] ${appName}.app is NOT Developer ID signed, so it cannot be notarized and every other Mac would refuse it. Set CSC_LINK + CSC_KEY_PASSWORD (or install a Developer ID Application identity) and build again.`);
  }

  const { notarize } = require('@electron/notarize');

  logger.log(`Notarizing ${appName} via App Store Connect API key (${appleApiKeyId})...`);
  const start = Date.now();

  await notarize({
    tool:          'notarytool',
    appPath,
    appleApiKey:   apiKeyPath,
    appleApiKeyId,
    appleApiIssuer,
  });

  const duration = Math.round((Date.now() - start) / 1000);
  logger.log(`Notarized in ${duration}s.`);

  // The ticket, stapled and PROVED: a notarized app whose ticket never landed
  // still fails on a Mac that is offline when the user opens it (#891).
  await stapleAndProve({ filePath: appPath, kind: 'app', run });
  logger.log(`Stapled and verified: stapler validate + spctl --assess both accept ${appName}.app.`);

  // After @omega.js/desktop's real notarization, optionally invoke the consumer's hooks/notarize/post.js as
  // an extension point. The consumer hook can do post-notarize work (custom stapling,
  // archiving, notifications, etc.). It is purely additive — @omega.js/desktop's real notarize always runs
  // first.
  const { runConsumerHook } = require('@omega.js/devkit/run-consumer-hook');
  await runConsumerHook('notarize/post', context);
};

// Pure: does codesign's own report describe a REAL Developer ID signature? An
// unsigned app has no report at all and an ad-hoc one ("Signature=adhoc",
// "TeamIdentifier=not set") carries no Authority line, so the one line
// notarization actually depends on is the one that is read.
function isDeveloperIdSigned(codesignOutput) {
  return /^Authority=Developer ID Application/m.test(String(codesignOutput || ''));
}

// codesign writes its report to STDERR and exits non-zero for an unsigned app,
// so the report is folded into stdout and a failure is read as the answer it is.
async function readCodesign(appPath, run) {
  try {
    return String(await run(`codesign -dv --verbose=2 "${appPath}" 2>&1`) || '');
  } catch (e) {
    return String(e.message || '');
  }
}

// Exported for tests.
module.exports.isDeveloperIdSigned = isDeveloperIdSigned;
module.exports.readCodesign = readCodesign;
