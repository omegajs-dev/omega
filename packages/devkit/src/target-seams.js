/**
 * The per-target shape differences on the ONE secrets transport
 * (`publishTargetSecrets`):
 *
 *   resolveValue   applied to each collected value before it travels
 *   deriveValues   applied to the COMPOSED map before anything reads it, so a
 *                  key the brand never typed can still be valued (and a key it
 *                  could NOT value names its own fix line)
 *   extraSecrets   already-valued keys with no `.env` home at all
 *
 * Nothing here imports desktop or backend: devkit never requires a framework.
 */
const fs = require('node:fs');
const jetpack = require('fs-jetpack');
const { loadConfig, typedFileKeys } = require('@omega.js/config');

const { CERTIFICATES_WALK, derivePushKeys } = require('./push-keys.js');
const { deriveSigningEnv, signingPathCandidates, signingValueKind } = require('./signing-env.js');
const { resolveServiceAccountPath } = require('./service-account.js');

// The env schema's name for the backend deploy credential
// (`delivery: { backend: 'ci' }`): the service-account JSON itself, which the
// workflow writes back to disk.
const SERVICE_ACCOUNT_KEY = 'OMEGA_SERVICE_ACCOUNT_JSON';

/**
 * The target's resolved PRODUCTION config, the one every read of a publish makes: the rules, the
 * values and the repo come off ONE config, or a developer machine's
 * `config/omega.development.json5` decides whether a release publish refuses.
 * @param {object} options
 * @param {string} options.targetDir - The target root.
 * @param {string} options.target - Target type ('web', 'extension', …).
 * @param {object} options.env - The environment the machine's brand registry is found by.
 * @returns {object|null} Null when it does not load.
 */
function productionConfig({ targetDir, target, env }) {
  try {
    return loadConfig(targetDir, target, { environment: 'production', env }).config || null;
  } catch {
    return null;
  }
}

/**
 * Desktop's value seam: the base64 of the FILE a signing key names, every other value as it
 * is written. The deriver below ran first, so a signing key's path is a full one to a file.
 *
 * @param {string} value - The composed value.
 * @param {string} key - Its key.
 * @returns {string}
 */
function resolveSigningFile(value, key) {
  return typedFileKeys('desktop').includes(key) && signingValueKind(value) === 'path'
    ? fs.readFileSync(value).toString('base64')
    : value;
}

/**
 * Stop a publish on the values somebody typed that cannot be used: sent as they are, the runner
 * would hold a key that is none.
 * @param {Array<{ key: string, reason: string }>} problems - By name, never the value.
 * @throws {Error} When there is one.
 */
function refuseTyped(problems) {
  if (problems.length === 0) return;

  throw new Error(`${problems.map(({ key, reason }) => `${key}: ${reason}.`).join('\n')} Nothing was published.`);
}

/**
 * Desktop's COMPOSED-map seam: the signing files, by the SAME derivation the
 * desktop env load runs, plus the fix line each key the tree could not answer
 * should carry.
 *
 * @param {object} options
 * @param {string} options.targetDir - The target root.
 * @param {object} [options.env] - The environment the levels are resolved in (default: process.env).
 * @returns {function} `(values) => { derived, fixes }`; it throws on a typed path that names no file.
 */
function signingValueDeriver({ targetDir, env = process.env }) {
  return (values) => {
    const { derived, problems } = deriveSigningEnv({ env, values, targetDir });

    // A key with a problem and still a value was TYPED: its path would be sent as the certificate
    refuseTyped(problems.filter(({ key }) => values[key]?.trim()));

    const problemFor = new Map(problems.map(({ key, reason }) => [key, reason]));

    const fixes = {};
    for (const { key, paths } of signingPathCandidates({ env, values, targetDir })) {
      if (values[key]) continue;

      fixes[key] = problemFor.has(key)
        ? `${problemFor.get(key)}. Fix it, then re-run.`
        : `no signing file at ${paths.join(' or ')}. Run \`${CERTIFICATES_WALK}\` to produce it, then re-run.`;
    }

    return { derived, fixes };
  };
}

/**
 * The backend's COMPOSED-map seam: the push keys it sends with, by the SAME derivation its build
 * runs, plus the fix line of each one that is not there.
 * @param {object} options
 * @param {string} options.targetDir - The target root.
 * @param {object} options.env - The environment the levels are resolved in.
 * @returns {function} `(values) => { derived, fixes }`; it throws on a typed value that is no key.
 */
function pushKeyDeriver({ targetDir, env }) {
  return (values) => {
    const config = productionConfig({ targetDir, target: 'backend', env });
    const { derived, fixes, problems } = derivePushKeys({ values, config, targetDir, environment: 'production', env });
    refuseTyped(problems);

    return { derived, fixes };
  };
}

/**
 * The backend's service-account secret, valued from the authored key chain. An
 * absent key publishes nothing: a brand that has not minted one yet deploys
 * from a runner that cannot authenticate, and the missing secret is what says
 * so.
 *
 * @param {string} targetDir - The target root.
 * @returns {Object<string, string>} The one-key map, or an empty one.
 */
function serviceAccountSecret(targetDir) {
  const keyPath = resolveServiceAccountPath(targetDir);
  const contents = keyPath ? jetpack.read(keyPath) : null;

  return contents ? { [SERVICE_ACCOUNT_KEY]: contents } : {};
}

// Target type to its seams. A type with no entry has none, which is web and the
// extension: plain string secrets, nothing to reshape.
const SEAMS = {
  desktop: ({ targetDir, env }) => ({
    resolveValue: resolveSigningFile,
    deriveValues: signingValueDeriver({ targetDir, env }),
  }),
  backend: ({ targetDir, env }) => ({
    deriveValues: pushKeyDeriver({ targetDir, env }),
    extraSecrets: serviceAccountSecret(targetDir),
  }),
};

/**
 * The seams this target type brings to the publish.
 *
 * @param {object} input
 * @param {string} input.target - Target type ('desktop', 'backend', 'web', 'extension').
 * @param {string} input.targetDir - The target root.
 * @param {object} [input.env] - The environment a derivation runs in (default: process.env).
 * @returns {{ resolveValue?: function, deriveValues?: function, extraSecrets?: object }}
 */
function targetSeams({ target, targetDir, env = process.env }) {
  const build = SEAMS[target];
  return build ? build({ targetDir, env }) : {};
}

module.exports = { targetSeams, productionConfig, signingValueDeriver, serviceAccountSecret, SERVICE_ACCOUNT_KEY };
