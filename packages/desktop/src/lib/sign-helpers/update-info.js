// Generate the Windows auto-updater feed (`latest.yml`) + a `.blockmap` per signed
// installer. Windows is signed in a later job, after electron-builder wrote its own feed,
// so that one's sha512 would not match the signed exe and electron-updater would reject it.
//
// The schema is electron-updater's: node_modules/builder-util-runtime/out/updateInfo.d.ts
// (UpdateInfo + UpdateFileInfo). A blockmap only enables delta updates, so without
// app-builder-bin it is a warning and a full download.

const path    = require('path');
const fs      = require('fs');
const crypto  = require('crypto');
const jetpack = require('fs-jetpack');
const yaml    = require('js-yaml');
const { execute } = require('node-powertools');

// SHA-512 of a file → base64 (raw bytes encoded), matching electron-builder's wire format.
// electron-updater verifies updates by recomputing this and comparing — must be base64
// of the raw 64-byte digest, NOT hex, NOT base64 of the hex string.
function sha512Base64(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha512');
    const stream = fs.createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('base64')));
  });
}

// Resolve the app-builder binary path via app-builder-bin. Returns null if the
// dep isn't installed (consumer hasn't run electron-builder build → its node_modules
// won't contain app-builder-bin). Caller should warn-and-skip rather than throw.
function resolveAppBuilderPath() {
  try {
    const { appBuilderPath } = require('app-builder-bin');
    if (jetpack.exists(appBuilderPath)) return appBuilderPath;
  } catch (e) {
    // app-builder-bin not installed — likely no electron-builder in this consumer.
  }
  return null;
}

// Generate <exe>.blockmap next to the signed exe via `app-builder blockmap`.
// Returns the blockmap path on success, null if app-builder-bin isn't available
// or generation failed (the latter is surfaced as a warning by the caller).
async function generateBlockmap({ exePath, logger, env }) {
  const builder = resolveAppBuilderPath();
  if (!builder) {
    if (logger) logger.warn('  app-builder-bin not resolvable — skipping blockmap (auto-updater will still work, just no delta updates).');
    return null;
  }

  const blockmapPath = `${exePath}.blockmap`;
  try {
    // gzip is electron-updater's expected format. -i input -o output.
    await execute(`"${builder}" blockmap --input "${exePath}" --output "${blockmapPath}" --compression gzip`, { log: false, config: { env } });
    return blockmapPath;
  } catch (e) {
    if (logger) logger.warn(`  Blockmap generation failed (skipping, non-fatal): ${e.message}`);
    return null;
  }
}

// Build the `latest.yml` content, in the shape and field order electron-builder emits for
// nsis. `files` is the canonical list; `path` and the top-level `sha512` are deprecated but
// kept for old electron-updater clients.
function buildUpdateInfo({ version, releaseDate, files }) {
  if (!files.length) {
    throw new Error('writeUpdateInfo: no files supplied — nothing to describe.');
  }

  const primary = files[0];

  return {
    version,
    files: files.map((f) => {
      const entry = {
        url: f.url,
        sha512: f.sha512,
        size: f.size,
      };
      if (f.blockMapSize !== undefined) entry.blockMapSize = f.blockMapSize;
      return entry;
    }),
    path: primary.url,
    sha512: primary.sha512,
    releaseDate,
  };
}

// Write the blockmaps and one `latest.yml` for every signed installer; returns its path.
// `signedExes` is [{ filePath, urlName }], urlName being the file's name on the GH release.
// `outDir` is the folder finalize-release uploads whole. `version` has no leading 'v', and
// `releaseDate` (ISO 8601) defaults to now. `env` is what app-builder runs in.
async function writeUpdateInfo({ signedExes, outDir, version, releaseDate, logger, env }) {
  if (!signedExes || signedExes.length === 0) {
    throw new Error('writeUpdateInfo: signedExes is empty.');
  }
  if (!version) {
    throw new Error('writeUpdateInfo: version is required.');
  }

  jetpack.dir(outDir);
  const finalReleaseDate = releaseDate || new Date().toISOString();

  const files = [];
  for (const { filePath, urlName } of signedExes) {
    const stat   = fs.statSync(filePath);
    const sha512 = await sha512Base64(filePath);
    const blockmapPath = await generateBlockmap({ exePath: filePath, logger, env });

    let blockMapSize;
    if (blockmapPath && jetpack.exists(blockmapPath)) {
      blockMapSize = fs.statSync(blockmapPath).size;
    }

    files.push({
      url:  urlName || path.basename(filePath),
      sha512,
      size: stat.size,
      ...(blockMapSize !== undefined ? { blockMapSize } : {}),
    });
  }

  const updateInfo = buildUpdateInfo({ version, releaseDate: finalReleaseDate, files });
  const ymlPath = path.join(outDir, 'latest.yml');

  // Use single-quoted strings for date (matches electron-builder output style).
  const ymlContent = yaml.dump(updateInfo, {
    lineWidth: -1,        // never wrap (auto-updater clients parse line-by-line)
    quotingType: "'",
    forceQuotes: false,
  });

  fs.writeFileSync(ymlPath, ymlContent, 'utf8');

  if (logger) {
    logger.log(`  ✓ Wrote latest.yml (${files.length} file${files.length === 1 ? '' : 's'}, ${blockmapBlurb(files)})`);
  }

  return ymlPath;
}

function blockmapBlurb(files) {
  const withBlockmap = files.filter((f) => f.blockMapSize !== undefined).length;
  if (withBlockmap === files.length) return 'all with blockmap';
  if (withBlockmap === 0)            return 'no blockmaps — delta updates disabled';
  return `${withBlockmap}/${files.length} with blockmap`;
}

module.exports = {
  writeUpdateInfo,
  // Exported for unit tests.
  _internals: {
    sha512Base64,
    buildUpdateInfo,
    generateBlockmap,
    resolveAppBuilderPath,
  },
};
