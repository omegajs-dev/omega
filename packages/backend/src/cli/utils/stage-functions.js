/**
 * The backend consumer build step: `dist/` is GENERATED, staged fresh from the
 * authored target tree. What lands there: docs/backend/build-system.md.
 *
 * Config and .env are composed HERE, because the deployed runtime cannot walk up
 * past the upload boundary to the brand root. Every call is a full re-stage: all
 * but node_modules/ and *.log is wiped first, so a file deleted from src/ goes from
 * the stage and a stale config never shadows a brand edit. node_modules is never
 * staged: a local run resolves up to the target root's install, and a deploy adds
 * the devkit pack step on top.
 */
const path = require('path');
const jetpack = require('fs-jetpack');
const { composeTargetConfig, composeTargetEnv, artifactEnvValues, missingEnvKeys, serializeEnv, envLevelFiles, findBrandRoot, resolveCompanyRoot, heldFolder, envLayerFiles, ENV_ENVIRONMENTS, nodeVersions } = require('@omega.js/config');
const { ENV_FILE } = require('@omega.js/devkit/env-file');
const { derivePushKeys } = require('@omega.js/devkit/push-keys');
const { refusal } = require('@omega.js/devkit/scaffold-guard');
const { writeJson, formatJson } = require('@omega.js/devkit/write-json');
const { isInside, shownPath } = require('@omega.js/devkit/typed-path');
const { watchFiles } = require('@omega.js/devkit/watch');
const { resolveServiceAccountPath, SERVICE_ACCOUNT_FILE } = require('@omega.js/devkit/service-account');
const { compileFirestoreRules, COMPILED_RULES_FILE, BRAND_RULES_FILE } = require('./compile-rules');
const { isCustomProject } = require('./project-type');
const { PACKAGE_JSON, TEMPLATES_DIR } = require('../../utils/package-root.js');

// The staged tree, under the target root: what firebase.json deploys functions from
const STAGED_DIR = 'dist';

// dist/ entries that survive a re-stage (runtime artifacts, never authored)
const PRESERVE = [/^node_modules$/, /\.log$/];

const CONFIG_BANNER = '// Staged by `omega build` (brand+local config layers flattened for the runtime\n'
  + '// and the deploy upload boundary). GENERATED — edit the brand/local omega.json5.\n';

const PUBLIC_TEMPLATE_DIR = path.join(TEMPLATES_DIR, 'public');

// Firebase's own .env reader decodes \n \r \t \v \\ \' \" inside double quotes where
// dotenv decodes only \n and \r, so a value with a backslash before one of those (or
// before a real line break, which serializeEnv writes as \n) reads back changed there.
const FIREBASE_ENV_UNSAFE = /\\[nrtv\\'"\n\r]/;

/**
 * Throw when a dist/.env value would read back changed through Firebase's .env
 * reader (the deploy runtime and the emulator). The error names the keys, never
 * a value.
 *
 * @param {Object<string, string>} values - The values dist/.env will carry.
 */
function assertFirebaseEnvSafe(values) {
  const unsafe = Object.keys(values).filter((key) => FIREBASE_ENV_UNSAFE.test(String(values[key])));
  if (unsafe.length === 0) return;

  throw new Error(`dist/.env: the value of ${unsafe.join(', ')} holds a backslash before n, r, t, v, a backslash, a quote or a line break, which Firebase's .env reader would decode differently from how it is written. Change the value in its .env layer so it holds no such backslash (a path can use forward slashes).`);
}

/**
 * The staged dependency map: the target's runtime deps as dist/package.json
 * carries them. dist/ sits one level below the target root, so a relative
 * `file:` spec gains a `../`; every other spec rides as is.
 *
 * @param {Object<string, string>} [dependencies] - The target manifest's dependencies.
 * @returns {Object<string, string>} The dependencies the staged manifest carries.
 */
function stageDependencies(dependencies) {
  const staged = {};
  for (const [dep, spec] of Object.entries(dependencies || {})) {
    staged[dep] = /^file:(?!\/)/.test(spec) ? `file:../${spec.slice('file:'.length)}` : spec;
  }
  return staged;
}

/**
 * Put the push keys this backend sends with into its composed env, by the derivation a deploy's
 * secrets run too. MUTATES `composed`. A key that is not there, or a typed value that is none, is
 * said, and stops a deploy: the live backend could not send.
 * @param {{ values: object, sources: object }} composed - composeTargetEnv's answer.
 * @param {object} context - `config`, `projectDir`, `env` and `log` of the stage, and its `options`.
 * @throws {Error} On a deploy, when this backend sends with a key nobody holds, or one nobody can read.
 */
function stagePushKeys(composed, { config, projectDir, options, env, log }) {
  const { derived, fixes, problems } = derivePushKeys({ values: composed.values, config, targetDir: projectDir, environment: options.environment, env });
  for (const { key, value } of derived) composed.sources[key] = value;

  const missing = missingEnvKeys(config, composed.values, { target: 'backend', verb: 'deploy' }).filter(({ key }) => fixes[key]);
  const lines = [
    ...problems.map(({ key, reason }) => `${key}: ${reason}.`),
    ...missing.map(({ key, text }) => `${text}: ${fixes[key]}`),
  ];
  if (lines.length > 0 && options.licenseStatus) throw refusal(lines.join('\n'));

  lines.forEach((line) => log(line));
}

/**
 * Stage the authored target tree into dist/.
 * @param {object} options
 * @param {string} options.projectDir - The target root (firebaseProjectPath).
 * @param {string} [options.environment] - The environment the artifact is FOR, its
 *   .env and omega.json5 overlays alike, pinned by each lane. Omitted, .env takes
 *   the running environment and the config no overlay.
 * @param {'licensed'|'keyless'} [options.licenseStatus] - DEPLOY ONLY: dist/.env's OMEGA_LICENSE_STATUS.
 * @param {function} [options.log] - Line logger (silent by default).
 * @param {object} [options.env] - The environment the layers are resolved in (default: process.env).
 * @returns {{ distDir: string, staged: string[] }} staged = relative paths written.
 */
function stageFunctions(options) {
  const { projectDir, env = process.env } = options;
  const log = options.log || (() => {});
  const srcDir = path.join(projectDir, 'src');
  const distDir = path.join(projectDir, STAGED_DIR);
  const staged = [];

  const targetPackage = jetpack.read(path.join(projectDir, 'package.json'), 'json');
  if (!targetPackage) {
    throw new Error(`No package.json at ${projectDir} — a backend target's manifest lives at the TARGET ROOT (src/dist pillar); run an OMEGA verb from a backend target root first`);
  }
  if (!jetpack.exists(srcDir)) {
    throw new Error(`No src/ under ${projectDir} — backend targets are src-first: authored code lives in src/ and dist/ is staged output (any verb scaffolds one, or move your functions code into src/)`);
  }

  // The FRAMEWORK package passes both checks above (a package.json beside a src/),
  // and a stray verb run inside it would wipe its own dist/, the very CLI it runs
  // from. Refuse BEFORE the wipe.
  if (targetPackage.name === PACKAGE_JSON.name) {
    throw new Error(`Refusing to stage ${projectDir}: that is the ${PACKAGE_JSON.name} framework package itself, not a backend target. Its dist/ is build output of \`npm run prepare\`, never a stage target. Run omega commands from a backend TARGET root (the directory with src/ and config/omega.json5).`);
  }

  // ─── Wipe previous stage (preserve runtime artifacts) ─────────────────────
  for (const entry of jetpack.list(distDir) || []) {
    if (PRESERVE.some((pattern) => pattern.test(entry))) continue;
    jetpack.remove(path.join(distDir, entry));
  }

  // ─── Composed config: ONE compose feeds the staged file and the public
  //     boilerplate's brand url. It reads only the AUTHORED layers, so a stale
  //     stage never feeds back in, and it names the same environment as the
  //     .env overlay below. ────────────────────────────────────────────────
  const { config } = composeTargetConfig(projectDir, 'backend', { environment: options.environment, env });

  // ─── src/** → dist/** (excluding src/public — handled separately) ─────────
  jetpack.copy(srcDir, distDir, {
    overwrite: true,
    matching: ['**/*', '!public', '!public/**'],
  });
  staged.push('src/** → dist/**');

  // ─── public/ — consumer src/public/* overrides win, defaults fill gaps ────
  const powertools = require('node-powertools');
  const publicDir = path.join(distDir, 'public');
  jetpack.dir(publicDir);
  for (const file of jetpack.list(PUBLIC_TEMPLATE_DIR) || []) {
    const consumerOverride = path.join(srcDir, 'public', file);
    const dest = path.join(publicDir, file);
    if (jetpack.exists(consumerOverride)) {
      jetpack.copy(consumerOverride, dest, { overwrite: true });
    } else {
      const template = jetpack.read(path.join(PUBLIC_TEMPLATE_DIR, file));
      jetpack.write(dest, powertools.template(template, { url: config.brand?.url || '' }));
    }
  }
  staged.push('public/ (defaults + consumer overrides)');

  // ─── Derived manifest (name/engines/runtime deps only) ────────────────────
  const dependencies = stageDependencies(targetPackage.dependencies);

  const name = String(targetPackage.name || path.basename(projectDir));
  const manifest = {
    name: name.endsWith('-functions') ? name : `${name}-functions`,
    version: targetPackage.version || '0.0.1',
    description: `Staged Cloud Functions for ${name} — GENERATED by omega build, do not edit`,
    private: true,
    // The target's own license rides into the artifact: the uploaded
    // package states what the target states, and ensure-target seeds
    // UNLICENSED when a manifest states none.
    license: targetPackage.license || 'UNLICENSED',
    main: 'index.js',
    // From config, never the target's manifest. A bare major: firebase-tools builds
    // the runtime name from it (`nodejs24`) and refuses a range.
    engines: { node: String(nodeVersions(projectDir, 'backend', { env }).runtime) },
    dependencies,
  };
  writeJson(path.join(distDir, 'package.json'), manifest);
  staged.push('package.json (derived)');

  // ─── Composed config → the runtime's own view ────────────────────────────
  jetpack.write(
    path.join(distDir, 'config', 'omega.json5'),
    `${CONFIG_BANNER}${formatJson(config)}`,
  );
  staged.push('config/omega.json5 (composed)');

  // ─── Composed .env: the artifact's own env ───────────────────────────────
  //     Humans and the manager edit the brand root's .env and its company's;
  //     the target's own .env is an optional per-key override.
  const composed = composeTargetEnv({ targetDir: projectDir, target: 'backend', environment: options.environment, env });
  //     The composer also resolves the runner-only keys, which the secrets
  //     publisher needs. They are dropped here, so the license key the deploy
  //     checks with never rides the upload.
  composed.values = artifactEnvValues('backend', composed.values);
  //     The push keys this backend sends with, worked out from the kept files.
  //     A runner has none of those: its .env holds the value, which stays.
  stagePushKeys(composed, { config, projectDir, options, env, log });
  //     The one COMPUTED key in the file: the deploy's license verdict,
  //     which no cascade layer can supply and no human writes. Deploy-only, so
  //     a local stage composes without it.
  if (options.licenseStatus) composed.values.OMEGA_LICENSE_STATUS = options.licenseStatus;
  assertFirebaseEnvSafe(composed.values);
  jetpack.write(path.join(distDir, ENV_FILE), serializeEnv(composed.values));

  // Key NAMES and the layer each came from — never a value (the .env is all
  // secrets)
  const delivered = Object.keys(composed.values).map((key) => `${key} (${composed.sources[key]})`);
  staged.push(`.env (composed from the cascade${options.environment ? ` for ${options.environment}` : ''})`);
  log(`Composed ${shownPath(`dist/${ENV_FILE}`, { env })} with ${delivered.length} keys: ${delivered.join(', ') || 'none'}`);

  // ─── Firestore rules: the brand's source + the framework half, compiled ───
  //     Rebuilt on every stage: the wipe above took the last artifact, and
  //     firebase.json points the emulator and the deploy at it. A custom
  //     server reads no rules.
  if (!isCustomProject(projectDir, { env })) {
    compileFirestoreRules({ projectDir });
    staged.push(`${COMPILED_RULES_FILE.replace('dist/', '')} (compiled)`);
  }

  // ─── Service account: the authored chain (see resolveServiceAccountPath) ──
  const saSource = resolveServiceAccountPath(projectDir);
  if (saSource) {
    jetpack.copy(saSource, path.join(distDir, SERVICE_ACCOUNT_FILE), { overwrite: true });
    staged.push(SERVICE_ACCOUNT_FILE);
  }

  log(`Staged ${shownPath('dist', { env })}/ from ${shownPath('src', { env })}/ (${staged.length} steps)`);
  return { distDir, staged };
}

/**
 * The .env files of the levels ABOVE the target that feed the composed dist/.env,
 * weakest first, from the list the fold reads (@omega.js/config envLevelFiles):
 * each level's base and the lane's own overlay. The target's own files are watched
 * by name with the other target-root inputs; a standalone target has none above it.
 * @param {string} projectDir - The target root.
 * @param {object} [options]
 * @param {string} [options.environment] - The lane's, whose overlays its stage composes; absent = bases only.
 * @param {object} [options.env] - The environment the chain is resolved in (default: process.env).
 * @returns {Array<{ level: string, file: string }>} Absolute .env paths.
 */
function envWatchInputs(projectDir, { environment, env = process.env } = {}) {
  return envLevelFiles(projectDir, { environment, env }).filter(({ level }) => level !== 'target');
}

/**
 * Watch every STAGE INPUT and re-stage on change: the Firebase emulator watches
 * dist/ natively, so a re-stage IS the hot reload.
 * @param {object} options - `log` (silent when omitted) beside:
 * @param {string} options.projectDir
 * @param {string} [options.environment] - The boot's own, so a reload never swaps the overlay under a running lane.
 * @param {number} [options.since] - When the stage in dist/ began, in ms: a file saved from then on is staged (default: the call).
 * @param {object} [options.env] - As stageFunctions takes it.
 * @returns {{ close: function }}
 */
function watchAndStage({ projectDir, environment, since, log = () => {}, env = process.env }) {
  const brandRoot = findBrandRoot(projectDir);
  // A standalone project names its company in its own config, as the loader reads it
  const companyRoot = resolveCompanyRoot(brandRoot || projectDir, { env });

  // Each input, with the name a re-stage's line gives it
  const inputs = [
    [path.join(projectDir, 'src'), 'src'],
    // Target-root inputs by NAME (never react to dist/ or log churn). All three `.env.<environment>`
    // overlays are in, since one watch serves every lane and a re-stage is idempotent.
    ...['package.json', SERVICE_ACCOUNT_FILE, BRAND_RULES_FILE, ...ENV_ENVIRONMENTS.flatMap((lane) => envLayerFiles(ENV_FILE, lane))]
      .map((name) => [path.join(projectDir, name), name]),
    // The composed .env's upper levels, with the lane's OWN overlay alone: another
    // environment's file is not in this artifact and must not re-stage it.
    ...envWatchInputs(projectDir, { environment, env }).map(({ level, file }) => [file, `${level} ${path.basename(file)}`]),
    // Config layers: each level's own config/ folder, and the brand's secrets
    [path.join(projectDir, 'config'), 'local config'],
    ...(brandRoot ? [
      [path.join(brandRoot, 'config'), 'brand config'],
      [path.join(brandRoot, heldFolder('OMEGA_SERVICE_ACCOUNT_JSON')), 'brand secrets'],
    ] : []),
    ...(companyRoot ? [[path.join(companyRoot, 'config'), 'company config']] : []),
  ];

  return watchFiles({
    paths: inputs.map(([input]) => input),
    since,
    onChange: (changes) => {
      const reasons = new Set(changes.map(({ file }) => inputs.find(([input]) => isInside(input, file))[1]));
      try {
        stageFunctions({ projectDir, environment, env });
        log(`Re-staged ${shownPath('dist', { env })}/ (${[...reasons].join(', ')} changed)`);
      } catch (error) {
        log(`Re-stage failed: ${error.message}`);
      }
    },
  });
}

module.exports = { stageFunctions, stageDependencies, watchAndStage, envWatchInputs, assertFirebaseEnvSafe, resolveServiceAccountPath, PRESERVE, STAGED_DIR };
