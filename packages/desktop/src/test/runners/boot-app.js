/**
 * The boot app: the once-per-run work `omega test` does before the runner when
 * a selected suite boots the built app. It stages `<project>/.omega/test-app`
 * (never the project's own dist/, which a running watcher writes), records the
 * project's dist/ fingerprint, builds into the staged root, and links the deps
 * the project's require climb cannot reach; the verb removes those links after
 * the run. `bootFacts` answers the `boot` entry of the run's facts.
 */

const path = require('path');
const fs = require('fs');
const chalk = require('chalk').default;
const { startProgram } = require('@omega.js/devkit/start-program');
const { linkFixtureDeps, LINK_TYPE } = require('@omega.js/devkit/test/fixture-links');
const distSnapshot = require('../utils/dist-snapshot.js');
const { NO_ELECTRON_REASON, resolveElectron } = require('./app-child.js');
const { PACKAGE_ROOT } = require('../../utils/package-root.js');

// The framework's dist/: the harness, the build's gulpfile and the fixture links resolve from it.
const FRAMEWORK_DIST_ROOT = path.resolve(__dirname, '..', '..');

// The bundled fixture app: the package's own run boots it.
const FIXTURE_PROJECT = path.join(FRAMEWORK_DIST_ROOT, 'test', 'fixtures', 'consumer-app');

// The framework's gulp pipeline as a project resolves it, the way the consumer gulpfile does.
const GULPFILE = '@omega.js/desktop/gulp';

/**
 * Stage, fingerprint and build the app of `projectRoot`. A throw on the way
 * removes the links it made before it passes on.
 * @param {string} projectRoot - The project the boot suites boot.
 * @param {object} [stop] - The run's hearStop.
 * @returns {Promise<{boot: {projectRoot: string, appRoot: string, frameworkDistRoot: string, distSnapshotBefore: string}|{error: string}, unlink: () => void}>}
 *   The built app (`error` says why none can boot) and the undo that removes its links after the run.
 */
async function prepareBootApp(projectRoot, stop) {
  // The bundled fixture ships as source only; a real consumer gets no link.
  const unlink = ensureFixtureDeps(projectRoot, PACKAGE_ROOT);
  try {
    const testApp = stageTestApp(projectRoot);
    const distSnapshotBefore = distSnapshot(path.join(projectRoot, 'dist'));
    const error = await buildTestApp(projectRoot, testApp, stop);
    const boot = error ? { error } : { projectRoot, appRoot: testApp.appRoot, frameworkDistRoot: FRAMEWORK_DIST_ROOT, distSnapshotBefore };
    return { boot, unlink };
  } catch (thrown) {
    unlink();
    throw thrown;
  }
}

/**
 * The built app of one run, as the run's facts carry it: the staged app and the
 * Electron that boots it, or why the boot layer skips (`skip`) or fails (`error`).
 * `done` removes the links the build made, once the run ends.
 * @param {string} projectRoot - The project the boot suites boot.
 * @param {{stop?: object}} [run] - The run's hearStop.
 * @returns {Promise<{boot: {projectRoot: string, appRoot: string, frameworkDistRoot: string, distSnapshotBefore: string, bin: string}|{skip: string}|{error: string}, done?: () => void}>}
 */
async function bootFacts(projectRoot, { stop } = {}) {
  const bin = resolveElectron(projectRoot);
  if (!bin) return { boot: { skip: NO_ELECTRON_REASON } };
  const { boot, unlink } = await prepareBootApp(projectRoot, stop);
  return { boot: boot.error ? boot : { ...boot, bin }, done: unlink };
}

/**
 * Build the staged app, unless OMEGA_TEST_SKIP_BUILD=1 says a build already ran.
 * @param {string} projectRoot - The project being booted.
 * @param {{distRoot: string, bundlePath: string}} testApp - From stageTestApp.
 * @param {object} [stop] - The run's hearStop.
 * @returns {Promise<string|null>} Why the boot cannot run, or null when the bundle is ready.
 */
async function buildTestApp(projectRoot, testApp, stop) {
  // Always rebuild: a staleness heuristic (mtimes) is defeated by backdating, restores
  // and copies, and a silently stale bundle is worse than a slow run.
  if (process.env.OMEGA_TEST_SKIP_BUILD !== '1') {
    console.log(chalk.gray('      Building bundle for boot tests...'));
    // A fresh build gets a fresh output: a prior run's leftovers would keep existence checks green.
    fs.rmSync(testApp.distRoot, { recursive: true, force: true });
    const code = await runGulpBuild(projectRoot, testApp.distRoot, stop);
    return code === 0 ? null : `boot tests aborted: the gulp build failed (exit ${code})`;
  }
  // Loud, not skipped: an absent test build means the build the operator promised never ran.
  if (!fs.existsSync(testApp.bundlePath)) {
    return `boot tests aborted: OMEGA_TEST_SKIP_BUILD=1 but no test build at ${testApp.bundlePath}. Run the boot tests once without it (or build with OMEGA_BUILD_OUTPUT=${testApp.distRoot}).`;
  }
  return null;
}

// Shell out to the same gulp pipeline `npm run build` uses, with OMEGA_BUILD_OUTPUT
// (utils/dist-root.js, the one seam) redirecting every output path into the staged
// test app. Its output streams inline, so the build's ~10s show progress. Answers its exit code.
async function runGulpBuild(projectRoot, outputRoot, stop) {
  const gulpfile = require.resolve(GULPFILE, { paths: [projectRoot] });
  const { code } = await startProgram('npx', ['gulp', '--cwd', projectRoot, '--gulpfile', gulpfile, 'build'], {
    cwd:   projectRoot,
    env:   { ...process.env, OMEGA_BUILD_MODE: 'true', OMEGA_BUILD_OUTPUT: outputRoot },
    stdio: ['ignore', 'inherit', 'inherit'],
    ownGroup: true,
    stop,
  }).closed;
  return code;
}

/**
 * Stage the target root the boot tests build into and boot from, `<project>/.omega/test-app`
 * (gitignored): a real Electron target dir. Its package.json is the project's with `main`
 * pinned at the test bundle, so the app name and userData path resolve as the project's;
 * src/ and config/ link back to the project's; dist/ is the isolated build output.
 * @param {string} projectRoot - The project.
 * @returns {{appRoot: string, distRoot: string, bundlePath: string}}
 */
function stageTestApp(projectRoot) {
  const appRoot  = path.join(projectRoot, '.omega', 'test-app');
  const distRoot = path.join(appRoot, 'dist');

  fs.mkdirSync(appRoot, { recursive: true });

  let pkg = {};
  try {
    pkg = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'));
  } catch (e) {
    // A project without a readable package.json can't be built either: the gulp build
    // below surfaces a far clearer error than anything we'd throw here.
  }
  pkg.main = 'dist/main.bundle.js';
  fs.writeFileSync(path.join(appRoot, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);

  for (const name of ['src', 'config']) {
    const target   = path.join(projectRoot, name);
    const linkPath = path.join(appRoot, name);

    try { fs.unlinkSync(linkPath); } catch (e) { /* absent, or a Windows junction (rmdir below) */ }
    try { fs.rmdirSync(linkPath); } catch (e) { /* already gone */ }

    if (!fs.existsSync(target)) continue;

    try {
      fs.symlinkSync(target, linkPath, LINK_TYPE);
    } catch (e) {
      console.log(chalk.gray(`      [boot] could not link ${name}: ${e.message}`));
    }
  }

  return { appRoot, distRoot, bundlePath: path.join(distRoot, 'main.bundle.js') };
}

// Link the framework and electron (the gulpfile, esbuild's `require('@omega.js/desktop/main')`,
// the electron binary) where the project's require climb cannot reach them. A failed link
// is told, not thrown: the gulp build or the electron lookup surfaces a clearer error.
function ensureFixtureDeps(projectRoot, desktopRoot) {
  return linkFixtureDeps({
    project:   projectRoot,
    framework: { name: '@omega.js/desktop', root: desktopRoot },
    deps:      ['electron'],
    warn:      (line) => console.log(chalk.gray(`      [boot] ${line}`)),
  });
}

module.exports = { prepareBootApp, bootFacts, FRAMEWORK_DIST_ROOT, FIXTURE_PROJECT };
