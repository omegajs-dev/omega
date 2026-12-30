/**
 * The `.env` → GitHub Actions secrets publisher for every target. What differs per
 * target type is a seam in target-seams.js.
 *
 * Key set and values both come off the target's COMPOSED env: FILES only, never the
 * shell, so CI gets what the brand's files say. The repo is the one the brand's
 * CONFIG names, never an inferred git remote: a fork or a cloned starter would
 * publish this brand's `.env` to a stranger's Actions.
 *
 * Every skip prints a line. A REQUIRED key with no value, or a signing key's path with no
 * file, stops the whole publish, dry run included: half a signing set installs nowhere.
 */
const { composeTargetEnv, envSchemaEntry, sourceRepo, repoMissing, missingEnvKeys } = require('@omega.js/config');
const { deliveredName, publishSecretKeys } = require('@omega.js/config/env-delivery');
const { publishActionsSecrets } = require('./actions-secrets.js');
const { isCI } = require('./ci.js');
const { dryRunLine } = require('./dry-run.js');
const { assertOriginMatches } = require('./git-remote.js');
const { findInstallRoot } = require('./local.js');
const { targetSeams, productionConfig, SERVICE_ACCOUNT_KEY } = require('./target-seams.js');

/**
 * The target's COMPOSED env, the derivations applied to it, for the required-key
 * check and the collection both. PRODUCTION, named rather than sniffed: these values
 * fuel the runner's release build, whatever environment this shell happens to be.
 * @param {object} options
 * @param {string} options.targetDir - The target root.
 * @param {string} options.target - Target name.
 * @param {function} [options.deriveValues] - The derive seam (see collectTargetSecrets).
 * @param {object} [options.logger] - `{ log, warn, error }`; each derivation prints one line.
 * @param {object} options.env - The environment the machine's brand registry is found by: never a source of a value.
 * @returns {{ values: object, fixes: Object<string, string> }}
 */
function composeValues({ targetDir, target, deriveValues, logger, env }) {
  const { values } = composeTargetEnv({ targetDir, target, environment: 'production', env });

  const { derived = [], fixes = {} } = (deriveValues ? deriveValues(values) : null) || {};
  for (const { key, value } of derived) {
    if (logger) logger.log(`${key} derived from ${value}`);
  }

  return { values, fixes };
}

/**
 * The publishable secrets for a target: the schema's delivery set for it and the
 * consumer's own keys, valued from the composed env. An empty value claims no key.
 * @param {object} options
 * @param {string} options.targetDir - The target root (its .env is the local layer).
 * @param {string} options.target - Target name ('web', 'extension', …).
 * @param {function} [options.resolveValue] - `(value, key) => string`, on each value; a falsy return DROPS the key.
 * @param {function} [options.deriveValues] - `(values) => { derived, fixes }`, on the composed map: `derived` is
 *   `[{ key, value }]`, already written into the map; `fixes` is `key → sentence` for a key it could NOT value.
 * @param {object} [options.env] - The environment the files are resolved in (default: process.env).
 * @returns {Object<string, string>} The key's `.env` name → value, ready to publish.
 */
function collectTargetSecrets(options) {
  const { targetDir, target, logger, env = process.env } = options;
  const seams = targetSeams({ target, targetDir, env });
  const resolveValue = 'resolveValue' in options ? options.resolveValue : seams.resolveValue;
  const deriveValues = 'deriveValues' in options ? options.deriveValues : seams.deriveValues;
  const { values } = composeValues({ targetDir, target, deriveValues, logger, env });

  const secrets = {};
  // The key set and the values come from ONE composition: a
  // family member or a consumer's own key exists only in the composed map, so
  // the set has to be read off the same map it is valued from. The map holds a
  // value under the name the target's code reads; GitHub holds the `.env` name.
  for (const key of publishSecretKeys(target, { values })) {
    const composed = values[deliveredName(key)];
    if (!composed) {
      // Never silence: a key with no value in the cascade is a key CI will not
      // have. Whether that MATTERS is the schema's answer, below.
      if (logger) logger.log(`No value for ${key} in the .env cascade: not published`);
      continue;
    }
    const value = resolveValue ? resolveValue(composed, key) : composed;
    if (value) secrets[key] = value;
  }

  return secrets;
}

/**
 * The keys this target's config REQUIRES that the cascade cannot value:
 * @omega.js/config's missingEnvKeys for `deploy`, which owes only the keys
 * delivered to this target, judged on its COMPOSED env. The bind's
 * derivations run FIRST, so a key the dispersed files answer is not missing
 * and one they could not value carries that seam's fix line.
 * @param {object} options - `deriveValues`, the derive seam, and `env`, both as collectTargetSecrets takes them.
 * @param {string} options.targetDir - The target root.
 * @param {string} options.target - Target name.
 * @returns {Array<{ key, path, text, fix }>} The rows' `path` and `text`, plus the seam's fix.
 */
function missingRequiredSecrets(options) {
  const { targetDir, target, env = process.env } = options;
  const deriveValues = 'deriveValues' in options
    ? options.deriveValues
    : targetSeams({ target, targetDir, env }).deriveValues;

  const config = productionConfig({ targetDir, target, env });
  // No loadable config: there is no declaration to owe anything to
  if (!config) return [];

  const { values, fixes } = composeValues({ targetDir, target, deriveValues, env });

  return missingEnvKeys(config, values, { target, verb: 'deploy' })
    .map(({ key, path, text }) => ({ key, path, text, fix: fixes[key] || null }));
}

/**
 * Everything one send of a target holds: the collected keys, then the extras, which are valued
 * already and travel verbatim, since `resolveValue` would only mangle them.
 * @param {object} options - collectTargetSecrets's, and `extraSecrets`, the seam's already-valued keys.
 * @returns {Object<string, string>} As collectTargetSecrets answers.
 */
function composeSecrets({ extraSecrets, ...options }) {
  const valued = Object.entries(extraSecrets || {}).filter(([, value]) => value);

  return { ...collectTargetSecrets(options), ...Object.fromEntries(valued) };
}

/**
 * The names GitHub may hold for one target: the ones a send of it holds, the ones its config
 * requires and no file gives, and a backend's deploy credential, whose file may be on another
 * computer. The same functions the send asks, so the two never differ.
 * @param {object} options
 * @param {string} options.targetDir - The target root.
 * @param {string} options.target - Target name.
 * @param {object} [options.env] - As publishTargetSecrets takes it.
 * @returns {string[]} `.env` names, never a value.
 * @throws {Error} What the send throws on a key it cannot work out.
 */
function sentSecretNames({ targetDir, target, env = process.env }) {
  const { extraSecrets } = targetSeams({ target, targetDir, env });

  return [...new Set([
    ...Object.keys(composeSecrets({ targetDir, target, extraSecrets, env })),
    ...missingRequiredSecrets({ targetDir, target, env }).map(({ key }) => key),
    ...(target === 'backend' ? [SERVICE_ACCOUNT_KEY] : []),
  ])];
}

/**
 * The repo a brand's keys go to, or why they go to none. The ONE origin gate: the brand root's
 * own origin must BE the derived source repo, or this REFUSES. No `.git` AT the brand root is
 * nothing to compare (a NESTED brand's remote is the enclosing repo's).
 * @param {object} options
 * @param {string} options.dir - Any folder of the brand.
 * @param {object|null} options.config - The production config, null for one that does not load.
 * @param {object} options.env - The environment git runs in.
 * @returns {{ repo: string }|{ skipped: string, line: string }} The `owner/name`, or the skip and what to print.
 * @throws {Error} The drift line, on another repo's origin.
 */
function secretsRepo({ dir, config, env }) {
  const source = config ? sourceRepo(config) : null;
  if (!source) {
    return { skipped: 'no-declared-repo', line: `Skipping secret publication: this brand names no GitHub repo in config. ${repoMissing('source')} Then re-run \`omega deploy\`.` };
  }

  const origin = assertOriginMatches({ dir: findInstallRoot(dir), config, env });
  if (origin.reason === 'no-origin' || origin.reason === 'foreign-remote') {
    return { skipped: 'no-remote', line: `Skipping secret publication: no GitHub remote here (${origin.reason})` };
  }

  return { repo: source.slug };
}

/**
 * The `omega deploy` precheck: publish the target's `.env` values as Actions secrets.
 * @param {object} options - Beside the keys below, the tests' overrides: `resolveValue`, `deriveValues`
 *   and `extraSecrets` for the target's own seams, and `execFn` for the `gh` call.
 * @param {string} options.targetDir - The target root.
 * @param {string} options.target - Target name ('web', 'extension', …).
 * @param {object} options.logger - `{ log, warn, error }`.
 * @param {object} [options.env] - The environment `gh` and git run in and the files are resolved in (default: process.env).
 * @param {boolean} [options.dryRun] - Print the plan (key NAMES only) and send nothing.
 * @returns {{ skipped: string }|{ planned: string[] }|{ published: string[], failed: Array<object> }}
 * @throws {Error} A required key with no value (each on `missing`, as missingRequiredSecrets answers it), a signing key's path with no file or out of its level, or another repo's origin.
 */
function publishTargetSecrets(options) {
  options = options || {};
  const { targetDir, target, logger, dryRun, env = process.env } = options;

  // The target type's own shape differences, in ONE table. A caller
  // passes a seam only to stub it.
  const seams = targetSeams({ target, targetDir, env });
  const resolveValue = 'resolveValue' in options ? options.resolveValue : seams.resolveValue;
  const deriveValues = 'deriveValues' in options ? options.deriveValues : seams.deriveValues;
  const extraSecrets = 'extraSecrets' in options ? options.extraSecrets : seams.extraSecrets;

  // CI runs the generated workflow as its build/publish step — the secrets
  // already exist there and the runner token can't write them.
  if (isCI(env)) {
    logger.log('Skipping secret publication — CI already has the repo secrets');
    return { skipped: 'ci' };
  }

  // The config's OWN requirements first: a half set is never published.
  const missing = missingRequiredSecrets({ targetDir, target, deriveValues, env });
  if (missing.length > 0) {
    // ONE line shape per key, whatever answers it: `<KEY> (required by <path>): <the fix>`.
    // A key the signing tree values names the walk that makes its file; any other the .env to set.
    const lines = missing.map(({ key, text, fix }) => {
      const home = envSchemaEntry(key)?.answerLevel === 'company' ? 'the .env of the brand or its company' : `the ${target} target's .env or the brand's`;

      return `  ${text}: ${fix || `set it in ${home}, then re-run.`}`;
    });
    throw Object.assign(new Error(
      `${missing.length} secret(s) this brand's config requires are empty in the .env cascade (company/brand/target). `
      + `Nothing was published.\n${lines.join('\n')}`,
    ), { missing });
  }

  const secrets = composeSecrets({ targetDir, target, resolveValue, deriveValues, extraSecrets, logger, env });
  const keys = Object.keys(secrets);
  if (!keys.length) {
    logger.warn('Skipping secret publication — no keys composed for this target from the .env cascade (company/brand/target)');
    return { skipped: 'no-secrets' };
  }

  const { repo, skipped, line } = secretsRepo({ dir: targetDir, config: productionConfig({ targetDir, target, env }), env });
  if (skipped) {
    logger.warn(line);
    return { skipped };
  }

  // The PLAN, by key NAME. After the refusal and the two guards on purpose, all of
  // them READS: a plan naming keys the real run would skip is a promise the deploy
  // cannot keep.
  if (dryRun) {
    logger.log(dryRunLine(`publish ${keys.length} secret(s) for ${target}: ${keys.join(', ')}`));
    return { planned: keys };
  }

  logger.log(`Publishing ${keys.length} secret(s) to ${repo}: ${keys.join(', ')}`);

  const result = publishActionsSecrets({ repo, secrets, logger, execFn: options.execFn, env });
  logger.log(`Published ${result.published.length}/${keys.length} secret(s) to ${repo}`);

  return result;
}

module.exports = { collectTargetSecrets, missingRequiredSecrets, sentSecretNames, secretsRepo, publishTargetSecrets };
