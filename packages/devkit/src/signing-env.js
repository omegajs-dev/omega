/**
 * The signing paths, found ONCE, so every reader after this reads one full path. A path typed
 * in a `.env` names the target's file, else the brand's, else its company's. CSC_LINK and
 * APPLE_API_KEY nobody typed come from the signing tree, the brand's file over its company's;
 * with none, the key stays unset and electron-builder's Keychain discovery is the default.
 *
 * A file that cannot be found or USED is a PROBLEM the caller speaks; only a path that climbs
 * out of its level throws. No provisioning profile: Developer ID distribution needs none.
 */
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
const { findBrandRoot, typedFile, shownValue } = require('@omega.js/config');

const { refusal } = require('./scaffold-guard.js');
const { signingTree } = require('./signing-tree.js');

// Tree-relative paths, the ONE home of both: the certificates walk writes them
// here and every reader asks this module for them.
const CERT_REL = join('certificates', 'DEVELOPER_ID_APPLICATION_G2.p12');
const authKeyRel = (keyId) => `AuthKey_${keyId.trim()}.p8`;

// The `.env` keys that name a signing FILE. The Windows keys name what the Windows
// machine holds, so they are never here: this machine must not look for either.
const SIGNING_FILE_KEYS = ['CSC_LINK', 'CSC_INSTALLER_LINK', 'APPLE_API_KEY'];

// A file pasted as base64, the line breaks `base64` wraps it at included. A slash is base64
// too, so it tells nothing; the dot of a file's extension is not, so no path matches.
const INLINE_BASE64 = /^[A-Za-z0-9+/=\r\n]{200,}$/;

/**
 * What the value of a signing key is, told by its text alone: nothing is read from disk.
 * @param {string} value - The value of one of SIGNING_FILE_KEYS.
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

  for (const key of SIGNING_FILE_KEYS) {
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
 * Find each typed path, then what the target's tree implies for a key nobody typed. MUTATES `values`.
 * @param {object} input
 * @param {object} input.env - The environment the levels are resolved and openssl is run in.
 * @param {object} [input.values] - The map to read and derive into (default: `env` itself); the
 *   secrets publish hands the target's composed values, which hold no `PATH`.
 * @param {string} input.targetDir - The target root; its brand names the tree.
 * @returns {{ derived: Array<{ key: string, value: string }>, problems: Array<{ key: string, reason: string }> }}
 *   `derived` the full paths found; `problems` a typed path that names no file, its value kept,
 *   and a file of the tree that cannot be used, its key left unset.
 * @throws {Error} A refusal coded 'LEVEL_PATH': a typed path climbs out of its level.
 */
function deriveSigningEnv({ env, values = env, targetDir }) {
  const brandRoot = findBrandRoot(targetDir);
  const typed = findTypedPaths({ env, values, targetDir, brandRoot });
  // Outside a brand there is no tree, so there is nothing more to derive
  const tree = brandRoot ? deriveFromTree({ env, values, brandRoot }) : { derived: [], problems: [] };

  // Last, so a caller that catches it holds what every other key derived
  if (typed.climbing.length > 0) {
    throw Object.assign(refusal(typed.climbing.join('\n')), { code: 'LEVEL_PATH' });
  }

  return { derived: [...typed.derived, ...tree.derived], problems: [...typed.problems, ...tree.problems] };
}

/**
 * The signing tree's half: CSC_LINK and APPLE_API_KEY when nobody typed them. MUTATES `values`.
 *
 * @param {object} input - deriveSigningEnv's, `brandRoot` the target's.
 * @returns {{ derived: Array<object>, problems: Array<object> }} deriveSigningEnv's rows.
 */
function deriveFromTree({ env, values, brandRoot }) {
  const derived = [];
  const problems = [];
  const tree = signingTree({ brandRoot, env });

  // CSC_LINK: the Developer ID Application certificate.
  if (!isSet(values.CSC_LINK)) {
    const found = tree.find(CERT_REL);

    if (found) {
      if (!isSet(values.CSC_KEY_PASSWORD)) {
        problems.push({ key: 'CSC_LINK', reason: `${found.path} is there but CSC_KEY_PASSWORD is unset, so it cannot be opened` });
      } else {
        const check = opensWith(found.path, values.CSC_KEY_PASSWORD, { env });

        if (check.tooling) {
          problems.push({ key: 'CSC_LINK', reason: `${check.tooling}, so ${found.path} cannot be verified` });
        } else if (!check.opens) {
          problems.push({ key: 'CSC_LINK', reason: `CSC_KEY_PASSWORD does not open ${found.path}` });
        } else {
          values.CSC_LINK = found.path;
          derived.push({ key: 'CSC_LINK', value: found.path });
        }
      }
    }
  }

  // APPLE_API_KEY: the App Store Connect key, whose FILENAME carries the id,
  // so an unset APPLE_API_KEY_ID means there is no path to look for.
  if (!isSet(values.APPLE_API_KEY) && isSet(values.APPLE_API_KEY_ID)) {
    const found = tree.find(authKeyRel(values.APPLE_API_KEY_ID));

    if (found) {
      values.APPLE_API_KEY = found.path;
      derived.push({ key: 'APPLE_API_KEY', value: found.path });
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

  const { dirs } = signingTree({ brandRoot, env });

  return [
    { key: 'CSC_LINK', rel: CERT_REL },
    { key: 'APPLE_API_KEY', rel: isSet(values.APPLE_API_KEY_ID) ? authKeyRel(values.APPLE_API_KEY_ID) : null },
  ]
    .filter((candidate) => candidate.rel)
    .map(({ key, rel }) => ({ key, paths: dirs.map((dir) => join(dir, rel)) }));
}

module.exports = { deriveSigningEnv, signingPathCandidates, signingValueKind, opensWith, authKeyRel, CERT_REL, SIGNING_FILE_KEYS };
