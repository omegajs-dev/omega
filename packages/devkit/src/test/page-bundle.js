/**
 * page-bundle: the modules a case's page loads, as one script. `pageBundle`
 * binds a framework's root, aliases and the modules every page of it holds; its
 * answer bundles those with a case's own, once per set of modules and stubs in
 * a process, and reads the script's frames back to the files they came from.
 * `stubsPlugin` is the one way a test answers an import with a source of its own.
 */
const path = require('node:path');
const { SourceMap } = require('node:module');
const { bundle } = require('../bundle.js');
const { escapeRegex } = require('../escape-regex.js');

// The page global the modules are left under, by name.
const LOADED = '__omegaPageModules';
// The script's name in a page's stack.
const SCRIPT = 'omega-page-bundle.js';
const ENTRY = 'omega-page-entry';

/**
 * The plugin answering each stubbed import path with its source. It runs first,
 * so a path the caller names wins over every alias.
 * @param {Object<string, string>} stubs - exact import path to the source it answers
 * @returns {object} the esbuild plugin
 */
function stubsPlugin(stubs) {
  const paths = Object.keys(stubs);

  return {
    name: 'omega-test-stubs',
    setup(build) {
      if (paths.length === 0) return;
      build.onResolve({ filter: new RegExp(`^(${paths.map(escapeRegex).join('|')})$`) }, (args) => ({
        path: args.path,
        namespace: 'omega-test-stub',
      }));
      build.onLoad({ filter: /.*/, namespace: 'omega-test-stub' }, (args) => ({
        contents: stubs[args.path],
        loader: 'js',
      }));
    },
  };
}

// The generated entry: what runs first, then each module under its name.
function entryPlugin({ first, always, modules, resolveDir }) {
  const importing = (specifier, binding = '') => `import ${binding}${JSON.stringify(specifier)};`;
  const defaults = Object.entries(always).map(([name, specifier], index) => [name, specifier, `always${index}`]);
  const namespaces = Object.entries(modules).map(([name, file], index) => [name, path.resolve(file), `module${index}`]);
  const contents = [
    ...first.map((specifier) => importing(specifier)),
    ...defaults.map(([, specifier, local]) => importing(specifier, `${local} from `)),
    ...namespaces.map(([, file, local]) => importing(file, `* as ${local} from `)),
    `globalThis.${LOADED} = { ${[...defaults, ...namespaces].map(([name, , local]) => `${JSON.stringify(name)}: ${local}`).join(', ')} };`,
  ].join('\n');

  return {
    name: ENTRY,
    setup(build) {
      build.onResolve({ filter: new RegExp(`^${ENTRY}$`) }, () => ({ path: ENTRY, namespace: ENTRY }));
      build.onLoad({ filter: /.*/, namespace: ENTRY }, () => ({ contents, resolveDir, loader: 'js' }));
    },
  };
}

/**
 * Bind the bundler to one framework.
 * @param {object} options
 * @param {string} options.frameworkRoot - The framework package's root, whose esbuild and dependencies it builds with.
 * @param {object[]} [options.plugins] - The framework's own esbuild plugins (its aliases).
 * @param {string[]} [options.first] - Modules a real page of the framework runs ahead of everything else.
 * @param {Object<string, string>} [options.always] - Name to the module whose default export every page is handed.
 * @returns {(modules: Object<string, string>, stubs: Object<string, string>) => Promise<{code: string, sourced: Function}>}
 *   Name to file, each handed as its whole namespace. `code` is the script, and `sourced(stack)` a page's stack in real files.
 */
function pageBundle({ frameworkRoot, plugins = [], first = [], always = {} }) {
  const built = new Map();

  async function build(modules, stubs) {
    const taken = Object.keys(modules).find((name) => Object.hasOwn(always, name));
    if (taken) throw new Error(`load() hands every page its "${taken}" already: give the module another name`);
    const from = process.cwd();
    const { outputFiles } = await bundle({
      frameworkRoot,
      entries: [ENTRY],
      outfile: SCRIPT,
      write: false,
      format: 'iife',
      platform: 'browser',
      dev: true,
      // Every page is sent the whole script, and half of it is layout; the map still reads its frames.
      minifyWhitespace: true,
      legalComments: 'none',
      plugins: [stubsPlugin(stubs), entryPlugin({ first, always, modules, resolveDir: frameworkRoot }), ...plugins],
    });
    const textOf = (extension) => outputFiles.find((file) => file.path.endsWith(extension)).text;

    let map = null;
    const sourced = (stack) => stack.replace(new RegExp(`${escapeRegex(SCRIPT)}:(\\d+):(\\d+)`, 'g'), (frame, line, column) => {
      map ??= new SourceMap(JSON.parse(textOf('.map')));
      const { originalSource, originalLine, originalColumn } = map.findEntry(line - 2, column - 1);
      return originalSource ? `${path.resolve(from, originalSource)}:${originalLine + 1}:${originalColumn + 1}` : frame;
    });
    // A line of its own ahead of it, so what a page wraps it in moves no column.
    return { code: `\n${textOf('.js')}`, sourced };
  }

  return (modules, stubs) => {
    const key = JSON.stringify([modules, stubs]);
    if (!built.has(key)) built.set(key, build(modules, stubs));
    return built.get(key);
  };
}

module.exports = { pageBundle, stubsPlugin, LOADED, SCRIPT };
