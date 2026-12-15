/**
 * ensure-target: the LOCAL, idempotent scaffold every verb runs first, so each
 * verb heals the tree on the way past. Every write is copy-if-missing,
 * marker-merge or write-if-changed.
 *
 * The manifest edits go first, so they land before anything that can throw.
 * .nvmrc is only SEEDED here: the postinstall sync-nvmrc script keeps it current.
 *
 * What needs the remote side is NOT here: certs, repos, secrets and the
 * framework freshness check are `omega deploy` prechecks (deploy-precheck.js).
 */
const path = require('path');
const jetpack = require('fs-jetpack');
const version = require('wonderful-version');
const build = require('../../build.js');
const { ensurePeerDependencies, readProject } = require('./dependencies.js');
const { renderSecretsBlock } = require('@omega.js/config/env-delivery');
const { composeTargetWorkflows, renderInstallFirewall, renderInstallWorkspace } = require('@omega.js/devkit/ci-workflows');
const { assertScaffoldable } = require('@omega.js/devkit/scaffold-guard');
const { nudgeBareRequires } = require('@omega.js/devkit/bare-requires');
const { scaffoldAgentsMd } = require('@omega.js/devkit/agents-md');
const { projectScripts } = require('@omega.js/devkit/verb-scripts');
const { writeJson, formatJson } = require('@omega.js/devkit/write-json');

const logger = build.logger('ensure-target');
const package = build.getPackage('main');

/**
 * Sync the consumer manifest: the omega verb scripts, the npm-private latch,
 * the license (#884, seeded only when the manifest states none), and the
 * electron main entry (the gulp `bundle` task's output bundle).
 * Identical content is not a write (#590).
 */
function setupScripts(projectDir, result) {
  projectDir = projectDir || build.getRootPath('project');
  result = result || { changed: [] };

  const project = readProject(projectDir);

  // The verb table's scripts for this framework, the manifest's declarations over them
  project.scripts = { ...project.scripts, ...projectScripts(package) };

  // Electron consumer projects should not be published to npm
  project.private = true;

  // The license every OMEGA target states when it states none of its own
  // ([#884](https://github.com/Omega-JS-Stack/omega/issues/884)): UNLICENSED is
  // npm's word for closed-source commercial code, and electron-builder reads
  // the field for the packaged app's metadata. A brand's own license is kept.
  project.license = project.license || 'UNLICENSED';

  // Point electron at the built main bundle.
  // The gulp `bundle` task emits dist/main.bundle.js; the consumer's src/main.js is the *source* entry.
  project.main = 'dist/main.bundle.js';

  // Save the project, and only when its bytes differ
  const projectPath = path.join(projectDir, 'package.json');

  if (jetpack.read(projectPath) === formatJson(project)) {
    return;
  }

  writeJson(projectPath, project);
  result.changed.push('package.json (scripts + main + private + license)');
}

/**
 * Seed .nvmrc from the framework's pinned Electron runtime when it is missing.
 * An existing pin is left alone: `scripts/sync-nvmrc.js` (the consumer's
 * postinstall) is the ONE reader of the Electron releases feed and owns keeping
 * it current, so this offline seed can never fight it.
 */
function ensureNvmrc(projectDir, requiredMajor, result) {
  const nvmrcPath = path.join(projectDir, '.nvmrc');

  if (jetpack.exists(nvmrcPath)) {
    return;
  }

  jetpack.write(nvmrcPath, `v${requiredMajor}/*\n`);
  result.written.push('.nvmrc');
}

/**
 * Warn when the running Node major is not the target's pin. Never fatal (#15):
 * the pin is written, the remaining steps complete, and manage runs spawn
 * verbs under the app's own Node anyway.
 */
function checkNodeVersion(projectDir, requiredMajor, warn) {
  const installedMajor = version.clean(process.version).split('.')[0];

  if (String(installedMajor) === String(requiredMajor)) {
    return;
  }

  warn(
    `Node version mismatch: running v${installedMajor} but Electron requires v${requiredMajor} (matches Electron's bundled Node). `
    + `Standalone shells: run \`nvm use\` (the .nvmrc is pinned to v${requiredMajor}/*) before the next build.`,
  );
}

/**
 * Apply the framework's defaults tree (src/defaults/**) to the target root via
 * the shared devkit engine.
 *
 * @param {string} projectDir - The target root.
 * @param {object} log - `{ log, warn, error }` handed to the engine.
 * @param {object} [options] - `env`, the environment the target's keys are composed in (default: process.env).
 */
async function copyDefaults(projectDir, engineLogger, { env } = {}) {
  projectDir = projectDir || build.getRootPath('project');
  engineLogger = engineLogger || logger;

  const defaultsDir = path.resolve(__dirname, '..', '..', 'defaults');

  if (!jetpack.exists(defaultsDir)) {
    engineLogger.warn(`Defaults directory not found at ${defaultsDir}`);
    return;
  }

  // `versions.node` is the pinned `omega.nodeRuntime`, never `engines.node`,
  // which is a dev floor (`>=24`) and not a renderable version. `githubSecrets`
  // is generated from the env schema plus the keys the brand's own PRODUCTION
  // env names: only NAMES reach the workflow file, no value is rendered.
  const { composeTargetEnv } = require('@omega.js/config');
  const { values: composed } = composeTargetEnv({ targetDir: projectDir, target: 'desktop', environment: 'production', env });

  const templateContext = {
    versions: { ...(package.engines || {}), node: package.omega.nodeRuntime },
    githubSecrets: renderSecretsBlock('desktop', { indent: '  ', values: composed }),
  };

  // The shared devkit engine renames `_.` files (`_.gitignore` → `.gitignore`)
  // and skips archive dirs: the `_mas/` reference plists ship in the package,
  // never to consumers. `_`-prefixed FILENAMES like `test/_init.js` still copy.
  const { applyDefaults } = require('@omega.js/devkit/defaults-engine');
  const { renderTokens } = require('@omega.js/devkit/tokens');

  // A brand target carries NO local omega.json5: the brand file's `targets.*` is
  // its home, and the local file is for a STANDALONE project only. So inside a
  // brand monorepo the template's config must not scaffold at all, or a deleted
  // local file comes back on every run.
  const { resolveSeedMode } = require('@omega.js/config');
  const seed = resolveSeedMode(projectDir);
  const isBrandTarget = !seed.standalone;

  const applied = applyDefaults({
    defaultsDir,
    outputDir: projectDir,
    fileMap: {
      // Consumers own their files — never overwrite what exists.
      '**/*': { overwrite: false },
      ...(isBrandTarget ? { 'config/omega.json5': { skip: true } } : {}),
      // Marker-section merge: the framework owns the Default section, the
      // consumer everything below the Custom marker. The target-root .env is NOT
      // scaffolded: it is an optional per-key override a HUMAN writes, and no
      // machine ever writes one.
      '_.gitignore': { mergeLines: true, template: templateContext },
      // The one TRACKED file under config/certs/ ([#913](https://github.com/Omega-JS-Stack/omega/issues/913)),
      // and framework-owned like the workflow YAMLs: it explains where signing
      // material really lives, so a target keeps the explanation that matches
      // the ignore rules the scaffold just wrote, never an older one.
      'config/certs/README.md': { overwrite: true },
      // Scaffolded docs are generated output: the framework rewrites the Default
      // section from this source on every verb, the project's notes live under Custom.
      'test/README.md': { mergeLines: true },
      // In a brand the BRAND ROOT is the one doc home: per-target CHANGELOG.md
      // and docs/ never scaffold, and framework-owned copies are swept (consumer
      // content is kept). Last-match-wins over the rules above.
      ...(isBrandTarget ? {
        'CHANGELOG.md': { retire: true },
        'docs/**/*': { retire: true },
      } : {}),
      // Workflow YAMLs are framework-owned: always re-rendered so they track changes in
      // @omega.js/desktop's defaults (e.g. engines.node bumping when Electron updates). The
      // renderer is tolerant — GitHub Actions' `${{ secrets.X }}` survives — and
      // the engine skips the write when the rendered content is byte-identical.
      '**/*.{yml,yaml}': { overwrite: true, template: templateContext },
      // GitHub runs workflows from the REPO ROOT only, so a per-target
      // .github/workflows/ in a brand monorepo can never fire: it is composed
      // into the brand root below instead. A STANDALONE target (its own git
      // root) keeps its own copy. Last-match-wins over the yml rule above.
      ...(isBrandTarget ? { '.github/**/*': { skip: true } } : {}),
    },
    // The firewall step and the workspace flag are devkit's, rendered wherever a
    // workflow is WRITTEN: a brand target gets both in composeTargetWorkflows
    // below, a STANDALONE one here, where the flag renders to nothing (it is its
    // own repo root and declares no workspaces).
    transform: (contents) => renderInstallWorkspace(renderInstallFirewall(contents)),
    logger: engineLogger,
  });

  // The project-root AGENTS.md, through devkit's one builder.
  scaffoldAgentsMd({ outputDir: projectDir, standalone: seed.standalone, result: applied, logger: engineLogger });

  if (isBrandTarget) {
    // The same templateContext the yml rule uses, so the composed copy carries
    // the generated `githubSecrets` block — a composed workflow with the raw
    // token in it would be the only file CI actually runs, and broken.
    composeTargetWorkflows({
      sourceDir: path.join(defaultsDir, '.github', 'workflows'),
      targetDir: projectDir,
      brandRoot: seed.brandRoot,
      transform: (contents) => renderTokens(contents, templateContext),
      logger: engineLogger,
    });
  }

  removeRetiredCertsIgnore(projectDir, engineLogger);

  return applied;
}

/**
 * Remove the retired `config/certs/.gitignore`: a nested ignore file beats the
 * parent's, so it keeps hiding the directory's tracked README. Only the exact
 * shape the framework wrote is removed; anything a consumer wrote stays.
 *
 * @param {string} projectDir - The target root.
 * @param {object} engineLogger - `{ log, warn }`.
 */
function removeRetiredCertsIgnore(projectDir, engineLogger) {
  const siblingPath = path.join(projectDir, 'config', 'certs', '.gitignore');
  const sibling = jetpack.read(siblingPath);

  if (sibling && sibling.replace(/\r\n/g, '\n').trim() === '*\n!.gitignore') {
    jetpack.remove(siblingPath);
    engineLogger.log('Healed → config/certs/.gitignore (retired: the target .gitignore owns this directory)');
  }
}

/**
 * The framework must BE a dependency of the target: everything below it reads
 * the installed version. A `file:` spec is no finding of its own
 * ([#891](https://github.com/Omega-JS-Stack/omega/issues/891)): the deploy
 * snapshot packs every locally linked package into the mirror it pushes, so a
 * local install is exactly what the deploy is built for.
 */
function checkLocality(projectDir) {
  const project = readProject(projectDir);
  const installedVersion = project.devDependencies[package.name] || project.dependencies[package.name];

  if (!installedVersion) {
    throw new Error(`No installed version of ${package.name} found in dependencies or devDependencies.`);
  }
}

/**
 * Make the target whole — idempotent, offline, and quiet when there is
 * nothing to do.
 *
 * @param {object} [options]
 * @param {string} [options.projectDir] - The target root (default: cwd).
 * @param {function} [options.log] - Line logger (silent by default).
 * @param {function} [options.warn] - Warning logger (silent by default).
 * @param {object} [options.env] - The environment the installs run in (default: process.env).
 * @returns {Promise<{ written: string[], merged: string[], changed: string[] }>}
 *   Target-relative paths per outcome — empty on a no-op run.
 */
async function ensureTarget(options) {
  options = options || {};
  const projectDir = options.projectDir || build.getRootPath('project');
  const log = options.log || (() => {});
  const warn = options.warn || (() => {});
  const { env = process.env } = options;
  const result = { written: [], merged: [], changed: [] };

  // The framework's own tree is not a consumer target: scaffolding it would
  // install its peer deps into itself and scatter the consumer defaults through
  // the package. Refused quietly, because the framework's own suite runs from
  // packages/desktop and that is a normal state.
  if (readProject(projectDir).name === package.name) {
    return result;
  }

  // A workspace ROOT is not a target either — and unlike the case above, landing
  // there is an accident (a verb run from the wrong cwd), so it fails LOUD (#699).
  assertScaffoldable(projectDir);

  // The Electron-bundled Node major, offline: the framework's pinned runtime.
  // `engines.node` is the honest dev FLOOR (`>=24`), never a version.
  const requiredMajor = version.clean(package.omega.nodeRuntime).split('.')[0];

  // Manifest edits FIRST — they don't depend on the Node version or the peer
  // deps being right, and the consumer needs the postinstall script wired up
  // regardless of what the steps below find.
  setupScripts(projectDir, result);
  ensureNvmrc(projectDir, requiredMajor, result);
  checkNodeVersion(projectDir, requiredMajor, warn);

  await ensurePeerDependencies({ projectDir, package, log, warn, env });

  const applied = await copyDefaults(projectDir, { log: () => {}, warn, error: warn }, { env });
  if (applied) {
    result.written.push(...applied.written);
    result.merged.push(...applied.merged);
  }

  checkLocality(projectDir);

  // Consumer hooks run under plain node outside the bundle, so a framework
  // dependency they never declared resolves only by hoisting: name both fixes.
  nudgeBareRequires({
    root: projectDir,
    srcDir: 'hooks',
    frameworkRoot: build.getRootPath('main'),
    door: (name) => `desktop.require('${name}') after import desktop from '@omega.js/desktop'`,
    warn,
  });

  for (const [label, files] of [['Created', result.written], ['Merged', result.merged], ['Synced', result.changed]]) {
    if (files.length > 0) log(`${label} ${files.join(', ')}`);
  }

  return result;
}

module.exports = { ensureTarget, setupScripts, copyDefaults };
