/**
 * The LOCAL, idempotent scaffold every verb runs, through `ensureStaged()` or
 * directly. What it writes: docs/backend/index.md § For Consuming Projects. Config
 * goes first, since the derived artifacts read it.
 *
 * Copy-if-missing or merge-in-place, but for the standard package.json scripts,
 * which the framework owns and rewrites. A run that changes nothing writes nothing
 * and says nothing. Only the peer step may reach the network, and only when a peer
 * is out of range.
 */
const path = require('path');
const jetpack = require('fs-jetpack');
const JSON5 = require('json5');
const omegaConfig = require('@omega.js/config');

const { assertScaffoldable } = require('@omega.js/devkit/scaffold-guard');
const { writeJson } = require('@omega.js/devkit/write-json');
const { nudgeBareRequires } = require('@omega.js/devkit/bare-requires');
const { shownPath } = require('@omega.js/devkit/typed-path');
// Called through the module object, read at call time, so a suite can swap
// the installer for one run.
const targetDependencies = require('@omega.js/devkit/target-dependencies');

const { scaffoldDefaults } = require('../../utils/scaffold-defaults.js');
const { isCustomProject, frameworkOwnedScripts, FIREBASE_ONLY_SCAFFOLD, CUSTOM_OWNED_SCRIPTS } = require('./project-type');
const { safeInstall } = require('./safe-install');
// The framework's own manifest: its `omega.functionsRuntime` is the pinned
// Cloud Functions runtime every consumer app inherits, decoupled from
// `engines.node`, the DEV floor (`>=22.22`): Firebase provides the cloud
// runtime, the laptop only has to meet the floor.
const { PACKAGE_ROOT, PACKAGE_JSON, TEMPLATES_DIR } = require('../../utils/package-root.js');

/** Read a JSON5 file, `{}` when it is missing or empty. */
function loadJSON(filePath) {
  const contents = jetpack.read(filePath);
  return contents ? JSON5.parse(contents) : {};
}

function hasContent(object) {
  return Object.keys(object).length > 0;
}

/**
 * The project id `.firebaserc` derives from.
 *
 * The config is the source of truth: a wizard-seeded brand carries
 * cloud.config.projectId (the demo-<id> convention) before any artifact
 * exists — .firebaserc derives from it, never the reverse.
 *
 * @param {string} projectDir - The target root.
 * @param {object} [options]
 * @param {object} [options.env] - The environment the config is resolved in, and the last resort's (default: process.env).
 * @returns {string} The project id.
 */
function resolveProjectId(projectDir, { env = process.env } = {}) {
  if (omegaConfig.hasOmegaConfig(projectDir) || omegaConfig.findBrandRoot(projectDir)) {
    try {
      const configured = omegaConfig.loadConfig(projectDir, 'backend', { env }).config.cloud?.config?.projectId;
      if (configured) {
        return configured;
      }
    } catch (e) {
      // Unloadable config — the omega-config target check reports it
    }
  }

  const saPath = path.join(projectDir, 'service-account.json');
  if (jetpack.exists(saPath)) {
    try {
      const sa = JSON.parse(jetpack.read(saPath));
      if (sa.project_id) {
        return sa.project_id;
      }
    } catch (e) {
      // Fall through
    }
  }

  return env.GCLOUD_PROJECT || 'demo-project';
}

/**
 * Scaffold the config artifacts a backend target cannot run without.
 *
 * @param {string} projectDir - The target root.
 * @param {{ written: string[], changed: string[] }} result - Collector.
 * @param {{ env: object }} options - As ensureTarget takes it.
 */
function scaffoldConfigs(projectDir, result, { env }) {
  // Custom mode has no Functions deploy and no emulator, so the Firebase-only
  // artifacts below are scaffolded away entirely (#614). The list lives with
  // the mode table, next to the verbs the same mode refuses.
  const custom = isCustomProject(projectDir, { env });
  const skipsFirebaseFile = (file) => custom && FIREBASE_ONLY_SCAFFOLD.includes(file);

  // Config FIRST: .firebaserc below reads cloud.config.projectId from it. A target
  // inside a brand carries NO omega.json5 (the brand's `targets.*` is its home), so
  // only a standalone target gets the template.
  if (!omegaConfig.hasOmegaConfig(projectDir) && !omegaConfig.findBrandRoot(projectDir)) {
    jetpack.copy(path.join(TEMPLATES_DIR, 'config', 'omega.json5'), path.join(projectDir, 'config', 'omega.json5'));
    result.written.push('config/omega.json5');
  }

  // .firebaserc — DERIVED from the resolved config (else service account / env)
  if (!hasContent(loadJSON(path.join(projectDir, '.firebaserc')))) {
    const projectId = resolveProjectId(projectDir, { env });
    writeJson(path.join(projectDir, '.firebaserc'), { projects: { default: projectId } });
    result.written.push('.firebaserc');
  }

  // firebase.json — scaffold or migrate
  const firebaseJsonPath = path.join(projectDir, 'firebase.json');
  const firebaseJSON = loadJSON(firebaseJsonPath);
  if (skipsFirebaseFile('firebase.json')) {
    // Nothing: not even the dist/ migration below, which would rewrite a
    // file this mode never asked for.
  } else if (!hasContent(firebaseJSON)) {
    // An empty file reads as no content, so the template replaces it.
    jetpack.copy(path.join(TEMPLATES_DIR, 'firebase.json'), firebaseJsonPath, { overwrite: true });
    result.written.push('firebase.json');
  } else {
    // Migrate legacy `functions` → `dist` (src/dist pillar): the functions
    // source and hosting public dir must point at the staged output tree.
    let dirty = false;
    const fnBlock = Array.isArray(firebaseJSON.functions) ? firebaseJSON.functions[0] : firebaseJSON.functions;
    if (fnBlock && fnBlock.source === 'functions') {
      fnBlock.source = 'dist';
      dirty = true;
    }
    if (firebaseJSON.hosting && firebaseJSON.hosting.public === 'public') {
      firebaseJSON.hosting.public = 'dist/public';
      dirty = true;
    }
    if (dirty) {
      writeJson(firebaseJsonPath, firebaseJSON);
      result.changed.push('firebase.json (functions source + hosting public → dist/)');
    }
  }

  // src/index.js — the AUTHORED Cloud Functions entry (src/dist pillar);
  // the stage step mirrors it into dist/index.js
  const indexPath = path.join(projectDir, 'src', 'index.js');
  if (!jetpack.exists(indexPath)) {
    jetpack.copy(path.join(TEMPLATES_DIR, 'index.js'), indexPath);
    result.written.push('src/index.js');
  }

  // firestore.rules — the brand's SOURCE half (#255). Seeded HERE, before the
  // stage compiles it, so a virgin target's first stage already has a real
  // source to splice the framework half into. Migration off a legacy marker
  // block + the hook lint belong to the firestore-rules-file check.
  const firestoreRulesPath = path.join(projectDir, 'firestore.rules');
  if (!skipsFirebaseFile('firestore.rules') && !jetpack.exists(firestoreRulesPath)) {
    jetpack.copy(path.join(TEMPLATES_DIR, 'firestore.rules'), firestoreRulesPath);
    result.written.push('firestore.rules');
  }

  // database.rules.json — firebase.json references it and the emulator dies
  // ENOENT without it (friction #9). The template ships the v0.0.0-stamped
  // marker block; the rules checks stamp the live version.
  const databaseRulesPath = path.join(projectDir, 'database.rules.json');
  if (!skipsFirebaseFile('database.rules.json') && !jetpack.exists(databaseRulesPath)) {
    jetpack.copy(path.join(TEMPLATES_DIR, 'database.rules.json'), databaseRulesPath);
    result.written.push('database.rules.json');
  }
}

/**
 * Sync the TARGET manifest; identical content is not a write.
 * - engines.node: the FRAMEWORK's pinned runtime when none is authored, never the
 *   ambient node, which would stamp a version the boot then refuses.
 * - scripts: every key the framework declares is rewritten to its default, any
 *   other key is the consumer's (frameworkOwnedScripts).
 * - license: UNLICENSED, npm's word for closed-source code, when none is stated.
 * @param {string} projectDir - The target root.
 * @param {{ written: string[], changed: string[] }} result - Collector.
 * @param {{ env: object }} options - As ensureTarget takes it.
 */
function scaffoldPackageJson(projectDir, result, { env }) {
  const manifestPath = path.join(projectDir, 'package.json');
  const manifest = loadJSON(manifestPath);
  const changes = [];

  if (!(manifest.engines && manifest.engines.node)) {
    const nodeVersion = String(parseInt(PACKAGE_JSON.omega.functionsRuntime, 10));
    manifest.engines = manifest.engines || {};
    manifest.engines.node = nodeVersion;
    changes.push(`engines.node = ${nodeVersion}`);
  }

  if (!manifest.license) {
    manifest.license = 'UNLICENSED';
    changes.push('license = UNLICENSED');
  }

  const owned = frameworkOwnedScripts(projectDir, { env });
  manifest.scripts = manifest.scripts || {};
  for (const [key, command] of Object.entries(owned)) {
    if (manifest.scripts[key] === command) continue;
    manifest.scripts[key] = command;
    changes.push(`scripts.${key}`);
  }

  if (changes.length === 0) return;

  writeJson(manifestPath, manifest);
  result.changed.push(`package.json (${changes.join(', ')})`);
}

/**
 * Apply the framework's defaults tree (src/defaults/**) to the target root via
 * the shared devkit engine. The file map lives in src/utils/scaffold-defaults.js:
 * copy-if-missing for everything, marker-section merge (Default =
 * framework-owned, Custom = consumer-owned) for .gitignore, and devkit's
 * AGENTS.md builder for a standalone project root.
 *
 * @param {string} projectDir - The target root.
 * @param {{ written: string[], merged: string[] }} result - Collector.
 * @param {{ warn: function, env: object }} options - The caller's warning logger (the engine's own), and ensureTarget's `env`.
 */
function copyDefaults(projectDir, result, { warn, env }) {
  const defaultsDir = path.resolve(__dirname, '../../defaults');

  // Optional — older @omega.js/backend versions shipped no defaults tree
  if (!jetpack.exists(defaultsDir)) return;

  const applied = scaffoldDefaults({
    outputDir: projectDir,
    logger: { log: () => {}, warn, error: warn },
    env,
  });

  result.written.push(...applied.written);
  result.merged.push(...applied.merged);
}

/**
 * Sweep the transient artifacts older runs left in the tree — today just the
 * reload trigger `npx omega watch` writes. Log sweeping belongs to the boot
 * lanes (base-command's sweepStaleLogs), which run it per boot.
 *
 * @param {string} projectDir - The target root.
 */
function cleanupGeneratedArtifacts(projectDir) {
  const triggerFile = path.join(projectDir, 'functions', 'omega-reload-trigger.js');
  if (jetpack.exists(triggerFile)) {
    jetpack.remove(triggerFile);
  }
}

/**
 * The framework's own tree is not a consumer target: running the framework's
 * suite from packages/backend puts the framework at the cwd, and neither the
 * scaffold nor the peer install may land in the package itself.
 *
 * @param {string} projectDir - The target root.
 * @returns {boolean}
 */
function isFrameworkTree(projectDir) {
  return loadJSON(path.join(projectDir, 'package.json')).name === PACKAGE_JSON.name;
}

/**
 * Make the target whole: idempotent, and quiet when there is nothing to do.
 *
 * @param {object} options
 * @param {string} options.projectDir - The target root.
 * @param {function} [options.log] - Line logger (silent by default).
 * @param {function} [options.warn] - Warning logger (silent by default).
 * @param {object} [options.env] - The environment the layers are resolved in and npm runs in (default: process.env).
 * @returns {Promise<{ written: string[], merged: string[], changed: string[] }>}
 *   Target-relative paths per outcome, empty on a no-op run.
 */
async function ensureTarget(options) {
  const { projectDir, env = process.env } = options;
  const log = options.log || (() => {});
  const warn = options.warn || (() => {});
  const result = { written: [], merged: [], changed: [] };

  // Refuse the framework's own tree quietly: a normal state, not a broken one.
  // (Sibling of the same guard in @omega.js/desktop's ensure-target.)
  if (isFrameworkTree(projectDir)) {
    return result;
  }

  // A workspace ROOT is not a target either — and unlike the case above, landing
  // there is an accident (a verb run from the wrong cwd), so it fails LOUD (#699).
  assertScaffoldable(projectDir);

  scaffoldConfigs(projectDir, result, { env });
  scaffoldPackageJson(projectDir, result, { env });
  copyDefaults(projectDir, result, { warn, env });
  cleanupGeneratedArtifacts(projectDir);

  await targetDependencies.ensurePeerDependencies({ projectDir, package: PACKAGE_JSON, log, warn, safeInstall, env });

  // Functions run under plain node, so a framework dependency the target never
  // declared resolves only by hoisting: name both fixes, never fail the verb.
  nudgeBareRequires({
    root: projectDir,
    srcDir: 'src',
    frameworkRoot: PACKAGE_ROOT,
    door: (name) => `omega.require('${name}') inside the handler body`,
    warn,
  });

  for (const [label, files] of [['Created', result.written], ['Merged', result.merged], ['Synced', result.changed]]) {
    if (files.length > 0) log(`${label} ${files.map((file) => shownPath(file, { env })).join(', ')}`);
  }

  return result;
}

// The brand-owned scripts ride the entry the manager already loads, so its
// workspace walk reads them without a second home
module.exports = { ensureTarget, resolveProjectId, CUSTOM_OWNED_SCRIPTS };
