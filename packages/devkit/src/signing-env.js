/**
 * The signing paths, derived ONCE: CSC_LINK and APPLE_API_KEY name FILES in the
 * signing tree, so nobody types them into a `.env`. An explicit env value always
 * wins, then the COMPANY tree, then the BRAND's own; with none, the key stays unset
 * and electron-builder's Keychain discovery is the default.
 *
 * A file that exists and cannot be USED (a `.p12` the password does not open) is a
 * PROBLEM, never a silent skip. Nothing here logs or throws; the caller speaks. No
 * provisioning profile is derived: Developer ID distribution needs none.
 */
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
const { findBrandRoot } = require('@omega.js/config');

const { signingTree } = require('./signing-tree.js');

// Tree-relative paths, the ONE home of both: the certificates walk writes them
// here and every reader asks this module for them.
const CERT_REL = join('certificates', 'DEVELOPER_ID_APPLICATION_G2.p12');
const authKeyRel = (keyId) => `AuthKey_${keyId}.p8`;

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
 * Derive the signing paths this target's tree implies. MUTATES `values`.
 *
 * @param {object} input
 * @param {object} input.env - The environment the tree is resolved and openssl is run in.
 * @param {object} [input.values] - The map to read and derive into (default: `env` itself); the
 *   secrets publish hands the target's composed values, which hold no `PATH`.
 * @param {string} input.targetDir - The target root; its brand names the tree.
 * @returns {{ derived: Array<{ key: string, value: string }>, problems: Array<{ key: string, reason: string }> }}
 *   `derived` is what was written (absolute tree paths); `problems` are files
 *   that exist and cannot be used. Both empty outside a brand.
 */
function deriveSigningEnv({ env, values = env, targetDir }) {
  const derived = [];
  const problems = [];

  // Outside a brand there is no tree, so there is nothing to derive.
  const brandRoot = findBrandRoot(targetDir);
  if (!brandRoot) {
    return { derived, problems };
  }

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
    const found = tree.find(authKeyRel(values.APPLE_API_KEY_ID.trim()));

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
 *   company tier first. Empty outside a brand.
 */
function signingPathCandidates({ env, values = env, targetDir }) {
  const brandRoot = findBrandRoot(targetDir);
  if (!brandRoot) {
    return [];
  }

  const { readDirs } = signingTree({ brandRoot, env });

  return [
    { key: 'CSC_LINK', rel: CERT_REL },
    { key: 'APPLE_API_KEY', rel: isSet(values.APPLE_API_KEY_ID) ? authKeyRel(values.APPLE_API_KEY_ID.trim()) : null },
  ]
    .filter((candidate) => candidate.rel)
    .map(({ key, rel }) => ({ key, paths: readDirs.map((dir) => join(dir, rel)) }));
}

module.exports = { deriveSigningEnv, signingPathCandidates, opensWith, CERT_REL };
