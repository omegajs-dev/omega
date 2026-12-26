/**
 * builtApp(options): the bundled fixture app in a scratch folder of its own, built by the two real
 * tasks that write an app's bundles and its pages, as a development run or a production build has
 * them run. bootBuiltApp(root) has the file's `inApp('boot')` cases launch that app: the launch is
 * a test run, whatever the app was built for.
 */

const fs = require('node:fs');
const path = require('node:path');
const { applyEnv, ownEnv, writeTree } = require('@omega.js/desktop/test');
const { portsToEnv } = require('../../dist/vendor/config/index.js');
const { linkFixtureDeps } = require('../../dist/vendor/devkit/test/fixture-links.js');
const { RUN_FACTS_ENV, writeRunFacts } = require('../../dist/vendor/devkit/test/run-facts.js');
const { FIXTURE_PROJECT } = require('../../dist/test/runners/boot-app.js');
const { NO_ELECTRON_REASON, resolveElectron } = require('../../dist/test/runners/app-child.js');
const { SRC, inProject, endOf } = require('./_in-project.js');

const FRAMEWORK_ROOT = path.join(__dirname, '..', '..');

// A brand's one-line start. The fixture's own also plays link steps, which load a file of the
// framework's dist by where the fixture stands in it.
const MAIN = `
const omega = require('@omega.js/desktop/main');

omega.initialize().then(() => { omega.windows.create('main', { show: false }); });
`;

// A port the shell holds would be baked over the case's own.
const PORT_NAME = /^OMEGA_[A-Z0-9]+_PORT$/;

/**
 * Stage the app and build it.
 * @param {object} [options] - What `buildApp` takes, and:
 * @param {Object<string, string>} [options.files] - Files of the app by relative path, over the fixture's own.
 * @returns {Promise<string>} The app's folder, its build in `dist/`.
 */
async function builtApp({ files = {}, ...options } = {}) {
  const root = writeTree({
    'package.json': JSON.stringify({ name: 'built-app', version: '1.0.0', main: 'dist/main.bundle.js' }),
    'src/main.js': MAIN,
    ...files,
  }, 'desktop-built-app-');
  for (const folder of ['src', 'config']) {
    fs.cpSync(path.join(FIXTURE_PROJECT, folder), path.join(root, folder), { recursive: true, force: false });
  }
  linkFixtureDeps({
    project: root,
    framework: { name: '@omega.js/desktop', root: FRAMEWORK_ROOT },
    deps: ['@omega.js/client'],
    warn: (line) => { throw new Error(line); },
  });

  await buildApp(root, options);
  return root;
}

/**
 * Build a staged app, over what an earlier build left in its `dist/`.
 * @param {string} root - Its folder.
 * @param {object} [options]
 * @param {'development'|'testing'|'production'} [options.environment] - What the build is for.
 * @param {Object<string, number>} [options.ports] - The local stack's ports it bakes, over the classic ones.
 * @param {Object<string, string>} [options.vars] - More of the build's environment.
 * @param {string[]} [options.tasks] - The tasks to run, by their file's name.
 * @returns {Promise<void>}
 */
async function buildApp(root, { environment = 'development', ports = {}, vars = {}, tasks = ['bundle', 'html'] } = {}) {
  const held = Object.keys(process.env).filter((name) => PORT_NAME.test(name));
  const env = ownEnv({
    ...Object.fromEntries(held.map((name) => [name, undefined])),
    ...portsToEnv(ports),
    OMEGA_ENVIRONMENT: environment,
    OMEGA_BUILD_MODE: environment === 'production' ? 'true' : undefined,
    OMEGA_BUILD_OUTPUT: undefined,
    OMEGA_IS_PUBLISH: undefined,
    // With no key a production build asks no license server
    OMEGA_LICENSE_KEY: undefined,
    ...vars,
  });
  for (const task of tasks) {
    const failure = await inProject(root, endOf, `gulp/tasks/${task}.js`, { env });
    if (failure) throw failure;
  }
}

/**
 * Have every `inApp('boot')` case of this file launch the app `builtApp` made, in place of the run's own.
 * @param {string} root - Its folder.
 * @returns {void}
 */
function bootBuiltApp(root) {
  const bin = resolveElectron(FRAMEWORK_ROOT);
  const boot = bin
    ? { projectRoot: root, appRoot: root, frameworkDistRoot: SRC, distSnapshotBefore: '', bin }
    : { skip: NO_ELECTRON_REASON };
  applyEnv({ [RUN_FACTS_ENV]: writeRunFacts(root, { projectRoot: root, boot }) });
}

module.exports = { builtApp, buildApp, bootBuiltApp };
