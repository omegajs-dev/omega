/**
 * loadModule: a brand suite's way to run one of its page modules. The module is
 * bundled the way the asset build bundles it (web's own copies of its imports,
 * the same consumer aliases), then evaluated in-process over the browser
 * objects the test passes in: const { loadModule } = require('@omega.js/web/test');
 */
const path = require('node:path');
const { getTestContext } = require('node:test');
const { bundle } = require('@omega.js/devkit/bundle');
const { escapeRegex } = require('@omega.js/devkit/escape-regex');
const { makeTempDir } = require('@omega.js/devkit/temp-dir');
const { after } = require('@omega.js/devkit/test');
const { consumerAliasPlugin } = require('../consumer-aliases.js');
const { PATHS, resolveClientEntry } = require('../paths.js');
const { PACKAGE_ROOT } = require('../utils/package-root.js');

// The global the runtime stub reads: the `omega` the test passes in.
const RUNTIME_GLOBAL = '__omegaLoadModuleRuntime';
// Each browser key, and the global it stands in for until the case ends.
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

// Each global the running case's loads replaced, and what it held before the first of them.
const replaced = new Map();

/**
 * Bind a load to the running case, before anything is awaited: what it sets is put
 * back when the case ends, and a load that outlived its case sets nothing.
 * @param {string} modulePath - the module, for the refusal
 * @param {object} browser - the objects passed; a key not passed is never touched
 * @returns {function(): void} sets each passed key's global, or throws once the case has ended
 */
function browserGlobals(modulePath, browser) {
  const passed = Object.entries(BROWSER_GLOBALS).filter(([key]) => Object.hasOwn(browser, key));
  if (passed.length === 0) return () => {};

  // Node takes an `after` on a case that has ended and never runs it, so its signal says that one.
  let ended = getTestContext?.()?.signal.aborted === true;
  after(() => {
    ended = true;
    restoreBrowserGlobals();
  });

  return () => {
    if (ended) {
      throw new Error(`loadModule: the test case ended before ${modulePath} loaded, so its browser objects were not set: await the load inside the case`);
    }
    for (const [key, name] of passed) {
      if (!replaced.has(name)) replaced.set(name, { had: Object.hasOwn(globalThis, name), value: globalThis[name] });
      globalThis[name] = browser[key];
    }
  };
}

// Put every replaced global back, an absent one deleted again. The first hook of
// a case with several loads does it, and the rest find nothing to put back.
function restoreBrowserGlobals() {
  for (const [name, { had, value }] of replaced) {
    if (had) globalThis[name] = value;
    else delete globalThis[name];
  }
  replaced.clear();
}

/**
 * Bundle one consumer module (once per module and stubs in a process) and evaluate it afresh over
 * the passed browser objects, in place until the running case ends (in a `before`, until that hook ends).
 * @param {string} modulePath - the module, absolute or relative to process.cwd()
 * @param {object} [browser] - every key optional
 * @param {object} [browser.omega] - what `import omega from '@omega.js/web/runtime'` answers
 * @param {object} [browser.document] - `document` until the case ends
 * @param {object} [browser.window] - `window` until the case ends
 * @param {object} [options]
 * @param {Object<string, string>} [options.stubs] - exact import path to the source that import answers
 * @returns {Promise<object>} the module's exports (`default` carries its default export)
 */
async function loadModule(modulePath, browser = {}, { stubs = {} } = {}) {
  const setGlobals = browserGlobals(modulePath, browser);
  const files = await bundleOf(path.resolve(modulePath), stubs);
  const dir = makeTempDir('omega-load-module-');
  try {
    files.forEach(({ name, contents }) => dir.write(name, Buffer.from(contents)));

    // makeTempDir answers the real path, so the outfile is its own cache key.
    const outfile = dir.path(MODULE_FILE);
    setGlobals();
    try {
      return require(outfile);
    } finally {
      delete require.cache[outfile];
    }
  } finally {
    dir.remove();
  }
}

module.exports = { loadModule };
