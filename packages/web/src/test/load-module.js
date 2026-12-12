/**
 * loadModule: a brand suite's way to run one of its page modules. The module is
 * bundled the way the asset build bundles it (web's own copies of its imports,
 * the same consumer aliases), then evaluated in-process over the browser
 * objects the test passes in: const { loadModule } = require('@omega.js/web/test');
 */
const path = require('node:path');
const { bundle } = require('@omega.js/devkit/bundle');
const { escapeRegex } = require('@omega.js/devkit/escape-regex');
const { makeTempDir } = require('@omega.js/devkit/temp-dir');
const { consumerAliasPlugin } = require('../consumer-aliases.js');
const { PATHS, resolveClientEntry } = require('../paths.js');
const { PACKAGE_ROOT } = require('../utils/package-root.js');

// The global the runtime stub reads: the `omega` the test passes in.
const RUNTIME_GLOBAL = '__omegaLoadModuleRuntime';
// Each browser key, and the global it stands in for while the bundle evaluates.
const BROWSER_GLOBALS = { omega: RUNTIME_GLOBAL, document: 'document', window: 'window' };
// The stub every bundle carries: the runtime import answers the `omega` passed in.
const RUNTIME_STUB = { '@omega.js/web/runtime': `export default globalThis.${RUNTIME_GLOBAL};` };

// One bundle per module and stubs in a process, each a promise of its output:
// a suite loading one module many times bundles it once.
const bundles = new Map();
// The bundle's file name, written into each call's own temp dir.
const MODULE_FILE = 'module.js';

/**
 * The plugin answering each stubbed import path with its source. It runs first,
 * so a path the caller names wins over every alias.
 * @param {Object<string, string>} stubs - exact import path to the source it answers
 * @returns {object} the esbuild plugin
 */
function stubsPlugin(stubs) {
  const paths = Object.keys(stubs);

  return {
    name: 'omega-load-module-stubs',
    setup(build) {
      build.onResolve({ filter: new RegExp(`^(${paths.map(escapeRegex).join('|')})$`) }, (args) => ({
        path: args.path,
        namespace: 'omega-load-module-stub',
      }));
      build.onLoad({ filter: /.*/, namespace: 'omega-load-module-stub' }, (args) => ({
        contents: stubs[args.path],
        loader: 'js',
      }));
    },
  };
}

/**
 * The bundle of one module with one set of stubs, built in memory on its first ask.
 * @param {string} entry - the module's absolute path
 * @param {Object<string, string>} stubs - exact import path to the source it answers
 * @returns {Promise<object[]>} the output files (the module and its map), each `{ name, contents }`
 */
function bundleOf(entry, stubs) {
  const key = JSON.stringify([entry, stubs]);

  if (!bundles.has(key)) {
    bundles.set(key, bundle({
      frameworkRoot: PACKAGE_ROOT,
      entries: [entry],
      outfile: MODULE_FILE,
      write: false,
      format: 'cjs',
      platform: 'browser',
      dev: true,
      plugins: [
        stubsPlugin({ ...RUNTIME_STUB, ...stubs }),
        consumerAliasPlugin({ coreDir: PATHS.core, themesDir: PATHS.themes, clientEntry: resolveClientEntry() }),
      ],
    }).then(({ outputFiles }) => outputFiles.map((file) => ({ name: path.basename(file.path), contents: file.contents }))));
  }

  return bundles.get(key);
}

// Set each passed key's global and answer the function putting them back:
// a key not passed is never touched, an absent global is deleted again.
function setBrowserGlobals(browser) {
  const saved = Object.entries(BROWSER_GLOBALS)
    .filter(([key]) => Object.hasOwn(browser, key))
    .map(([key, name]) => {
      const entry = { name, had: Object.hasOwn(globalThis, name), value: globalThis[name] };
      globalThis[name] = browser[key];
      return entry;
    });

  return () => saved.forEach(({ name, had, value }) => {
    if (had) globalThis[name] = value;
    else delete globalThis[name];
  });
}

/**
 * Bundle one consumer module (once per module and stubs in a process) and
 * evaluate it afresh over the passed browser objects.
 * @param {string} modulePath - the module, absolute or relative to process.cwd()
 * @param {object} [browser] - every key optional
 * @param {object} [browser.omega] - what `import omega from '@omega.js/web/runtime'` answers
 * @param {object} [browser.document] - `document` while the module evaluates
 * @param {object} [browser.window] - `window` while the module evaluates
 * @param {object} [options]
 * @param {Object<string, string>} [options.stubs] - exact import path to the source that import answers
 * @returns {Promise<object>} the module's exports (`default` carries its default export)
 */
async function loadModule(modulePath, browser = {}, { stubs = {} } = {}) {
  const files = await bundleOf(path.resolve(modulePath), stubs);
  const dir = makeTempDir('omega-load-module-');
  try {
    files.forEach(({ name, contents }) => dir.write(name, Buffer.from(contents)));

    // makeTempDir answers the real path, so the outfile is its own cache key.
    const outfile = dir.path(MODULE_FILE);
    const restore = setBrowserGlobals(browser);
    try {
      return require(outfile);
    } finally {
      delete require.cache[outfile];
      restore();
    }
  } finally {
    dir.remove();
  }
}

module.exports = { loadModule };
