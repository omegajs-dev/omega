/**
 * The signing paths, found ONCE, so every reader after this reads one full path. A path typed
 * in a `.env` names the target's file, else the brand's, else its company's. CSC_LINK and
 * APPLE_API_KEY nobody typed come from the kept file their env schema row names, the brand's
 * over its company's; with none, the key stays unset and electron-builder's Keychain discovery
 * is the default. No provisioning profile: Developer ID distribution needs none.
 *
 * A file that cannot be found or USED is a PROBLEM the caller speaks; only a path that climbs
 * out of its level throws.
 */
const { execFileSync } = require('node:child_process');
const { findBrandRoot, resolveCompanyRoot, envSchemaEntry, typedFileKeys, typedFile, heldFile, shownValue } = require('@omega.js/config');

const { refusal } = require('./scaffold-guard.js');

// The certificate a direct download is signed with
const SIGNING_TYPE = 'DEVELOPER_ID_APPLICATION_G2';

// A file pasted as base64, the line breaks `base64` wraps it at included. A slash is base64
// too, so it tells nothing; the dot of a file's extension is not, so no path matches.
const INLINE_BASE64 = /^[A-Za-z0-9+/=\r\n]{200,}$/;

/**
 * What the value of a signing key is, told by its text alone: nothing is read from disk.
 * @param {string} value - The value of a key whose line holds the path of a file (typedFileKeys).
 * @returns {'url'|'inline'|'path'} A web address, the file itself, or the path of the file.
 */
function signingValueKind(value) {
  if (/^https?:\/\//i.test(value)) return 'url';
  if (value.startsWith('data:') || INLINE_BASE64.test(value)) return 'inline';

  return 'path';
}

/**
 * Does this password actually open the container? OpenSSL 3 needs `-legacy` for the
 * containers the manager exports; stock macOS openssl is LibreSSL, which rejects the
 * FLAG but reads them natively, so a rejected flag is retried without it.
 *
 * @param {string} p12Path - Path to the .p12.
 * @param {string} password - Candidate password.
 * @param {object} [options]
 * @param {object} [options.env] - The environment openssl runs in and is found on (default: process.env).
 * @returns {{ opens: boolean, tooling?: string }} - tooling set when openssl itself was
 *   unavailable, so the caller can say so instead of blaming the password.
 */
function opensWith(p12Path, password, { env = process.env } = {}) {
  // Password rides an env var, never argv, never a shell string.
  const run = (args) => execFileSync(
    'openssl',
    ['pkcs12', ...args, '-in', p12Path, '-nokeys', '-noout', '-passin', 'env:OMEGA_P12_PASSWORD'],
    { stdio: 'pipe', env: { ...env, OMEGA_P12_PASSWORD: password } },
  );

  try {
    run(['-legacy']);
    return { opens: true };
  } catch (error) {
    if (error.code === 'ENOENT') {
      return { opens: false, tooling: 'openssl is not available' };
    }

    if (String(error.stderr || '').includes('unknown option')) {
      try {
        run([]);
        return { opens: true };
      } catch (retryError) {
        if (retryError.code === 'ENOENT') {
          return { opens: false, tooling: 'openssl is not available' };
        }
        return { opens: false };
      }
    }

    return { opens: false };
  }
}

/** An env value that is really set (an empty placeholder reads as unset). */
function isSet(value) {
  return typeof value === 'string' && value.trim() !== '';
}

/**
 * Turn each path typed under a signing key into the full path of its file. MUTATES `values`.
 * A web address, or the file itself as base64, is left alone. A path that names no file stays
 * as typed, so the step that signs still refuses it.
 *
 * @param {object} input - deriveSigningEnv's, `brandRoot` the target's (null for a project used alone).
 * @returns {{ derived: Array<object>, problems: Array<object>, climbing: string[] }} deriveSigningEnv's
 *   rows, and a line for each path that climbs out of its level.
 */
function findTypedPaths({ env, values, targetDir, brandRoot }) {
  // A project used alone stands at the brand's level, its company under it
  const roots = brandRoot ? { targetRoot: targetDir, brandRoot, env } : { brandRoot: targetDir, env };
  const derived = [];
  const problems = [];
  const climbing = [];

  // A Windows signing key names what the Windows machine holds, so its row is no typed file
  for (const key of typedFileKeys('desktop')) {
    const typed = values[key];
    if (!isSet(typed) || signingValueKind(typed) !== 'path') continue;

    // Both the places and levelFile's own error spell the value, and a secret may be pasted here
    const shown = shownValue(typed);
    try {
      const { path, places } = typedFile(typed, roots);
      if (path) {
        values[key] = path;
        derived.push({ key, value: path });
      } else {
        problems.push({ key, reason: shown === typed ? `no file at ${places.join(' or ')}` : `no file for ${shown}` });
      }
    } catch (error) {
      if (error.code !== 'LEVEL_PATH') throw error;
      climbing.push(`${key}: ${shown === typed ? error.message : `a path must be relative and stay inside its level, and this is ${shown}`}`);
    }
  }

  return { derived, problems, climbing };
}

/**
 * Find each typed path, then the kept file of a key nobody typed. MUTATES `values`.
 * @param {object} input
 * @param {object} input.env - The environment the levels are resolved and openssl is run in.
 * @param {object} [input.values] - The map to read and derive into (default: `env` itself); the
 *   secrets publish hands the target's composed values, which hold no `PATH`.
 * @param {string} input.targetDir - The target root; its brand holds the kept files.
 * @returns {{ derived: Array<{ key: string, value: string }>, problems: Array<{ key: string, reason: string }> }}
 *   `derived` the full paths found; `problems` a typed path that names no file, its value kept,
 *   and a kept file that cannot be used, its key left unset.
 * @throws {Error} A refusal coded 'LEVEL_PATH': a typed path climbs out of its level.
 */
function deriveSigningEnv({ env, values = env, targetDir }) {
  const brandRoot = findBrandRoot(targetDir);
  const typed = findTypedPaths({ env, values, targetDir, brandRoot });
  // Outside a brand nothing is kept, so there is nothing more to derive
  const kept = brandRoot ? deriveKeptFiles({ env, values, brandRoot }) : { derived: [], problems: [] };

  // Last, so a caller that catches it holds what every other key derived
  if (typed.climbing.length > 0) {
    throw Object.assign(refusal(typed.climbing.join('\n')), { code: 'LEVEL_PATH' });
  }

  return { derived: [...typed.derived, ...kept.derived], problems: [...typed.problems, ...kept.problems] };
}

/**
 * A lookup of the kept file a signing key names, the brand's company found once for every key.
 * @param {object} input - deriveSigningEnv's, `brandRoot` the target's.
 * @returns {function(string): object|null} heldFile's answer for a key; null for APPLE_API_KEY
 *   with no APPLE_API_KEY_ID, since the file's name carries the id.
 */
function keptFiles({ env, values, brandRoot }) {
  const roots = { brandRoot, companyRoot: resolveCompanyRoot(brandRoot, { env }) };
  const parts = { type: SIGNING_TYPE, keyId: values.APPLE_API_KEY_ID };

  return (key) => (key === 'APPLE_API_KEY' && !isSet(values.APPLE_API_KEY_ID) ? null : heldFile(key, { ...roots, parts }));
}

/**
 * The kept files' half: CSC_LINK and APPLE_API_KEY when nobody typed them. MUTATES `values`.
 *
 * @param {object} input - deriveSigningEnv's, `brandRoot` the target's.
 * @returns {{ derived: Array<object>, problems: Array<object> }} deriveSigningEnv's rows.
 */
function deriveKeptFiles({ env, values, brandRoot }) {
  const derived = [];
  const problems = [];
  const keptFile = keptFiles({ env, values, brandRoot });

  // CSC_LINK: the Developer ID Application certificate.
  if (!isSet(values.CSC_LINK)) {
    const { path } = keptFile('CSC_LINK');

    if (path) {
      if (!isSet(values.CSC_KEY_PASSWORD)) {
        problems.push({ key: 'CSC_LINK', reason: `${path} is there but CSC_KEY_PASSWORD is unset, so it cannot be opened` });
      } else {
        const check = opensWith(path, values.CSC_KEY_PASSWORD, { env });

        if (check.tooling) {
          problems.push({ key: 'CSC_LINK', reason: `${check.tooling}, so ${path} cannot be verified` });
        } else if (!check.opens) {
          problems.push({ key: 'CSC_LINK', reason: `CSC_KEY_PASSWORD does not open ${path}` });
        } else {
          values.CSC_LINK = path;
          derived.push({ key: 'CSC_LINK', value: path });
        }
      }
    }
  }

  // APPLE_API_KEY: the App Store Connect key
  if (!isSet(values.APPLE_API_KEY)) {
    const path = keptFile('APPLE_API_KEY')?.path;

    if (path) {
      values.APPLE_API_KEY = path;
      derived.push({ key: 'APPLE_API_KEY', value: path });
    }
  }

  return { derived, problems };
}

/**
 * Where each derivable key WOULD read from, whether or not the file is there:
 * the line a refusal names instead of asking an operator to paste a path.
 *
 * @param {object} input
 * @param {object} input.env - The environment, as deriveSigningEnv takes it.
 * @param {object} [input.values] - The map whose APPLE_API_KEY_ID names the AuthKey file (default: `env` itself).
 * @param {string} input.targetDir - The target root.
 * @returns {Array<{ key: string, paths: string[] }>} Absolute candidate paths,
 *   the brand's first. Empty outside a brand.
 */
function signingPathCandidates({ env, values = env, targetDir }) {
  const brandRoot = findBrandRoot(targetDir);
  if (!brandRoot) {
    return [];
  }

  const keptFile = keptFiles({ env, values, brandRoot });

  return typedFileKeys('desktop')
    // CSC_INSTALLER_LINK is only ever typed
    .filter((key) => envSchemaEntry(key).heldAt.brand)
    .map((key) => ({ key, held: keptFile(key) }))
    .filter(({ held }) => held)
    .map(({ key, held }) => ({ key, paths: held.places }));
}

module.exports = { deriveSigningEnv, signingPathCandidates, signingValueKind, opensWith };
