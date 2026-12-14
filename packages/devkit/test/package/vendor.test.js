// Unit tests for tools/vendor.js — vendoring @omega.js packages (devkit, account, ...)
// into a host framework's dist, for both CommonJS requires and ESM imports.
//
// Fixtures are built under packages/devkit/.temp/ (gitignored) rather than os.tmpdir()
// ON PURPOSE: the runtime-load assertion requires that vendored modules can resolve
// their deps (chalk, node-powertools) by walking up to the monorepo root node_modules —
// which only works for paths inside the repo tree.

const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
require('../lib/_sweep-temp.js');
const fs = require('node:fs');
const path = require('node:path');
const jetpack = require('fs-jetpack');
const { pathToFileURL } = require('node:url');
const vendorDevkit = require('../../tools/vendor');

const TEMP_ROOT = path.join(__dirname, '..', '..', '.temp');

// Build a minimal host-framework fixture and return its root.
function makeFixture(name, { packageJSON, files }) {
  const root = path.join(TEMP_ROOT, `${name}-${process.pid}`);
  fs.rmSync(root, { recursive: true, force: true });
  for (const [relative, contents] of Object.entries(files)) {
    jetpack.write(path.join(root, relative), contents);
  }
  jetpack.write(path.join(root, 'package.json'), JSON.stringify(packageJSON, null, 2));
  return root;
}

// Every file under dir as relative path → contents, for identity assertions.
function snapshot(dir) {
  const files = {};
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const abs = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(abs);
        continue;
      }
      files[path.relative(dir, abs)] = fs.readFileSync(abs, 'utf8');
    }
  };
  walk(dir);
  return files;
}

const HOST_DEPS = { chalk: '*', 'node-powertools': '*' };

// The self-containment gate's shape, read from the tool: a package NAME in prose
// or in a log tag (every vendored logger.js carries its own) is not a reference.
const RAW_PRIVATE_REF = vendorDevkit.PRIVATE_REFERENCE;

describe('vendor', () => {
  test('copies devkit into dist/vendor, rewrites requires, and the result loads + runs', (t) => {
    const root = makeFixture('vendor-ok', {
      packageJSON: { name: 'fixture-host', version: '1.0.0', dependencies: HOST_DEPS },
      files: {
        'dist/lib/thing.js': [
          `const Logger = require('@omega.js/devkit/logger');`,
          `const { safeInstall } = require('@omega.js/devkit/safe-install');`,
          `const devkit = require("@omega.js/devkit");`,
          `module.exports = { Logger, safeInstall, devkit };`,
        ].join('\n'),
        'dist/untouched.js': `module.exports = 42;`,
      },
    });
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));

    const result = vendorDevkit({ cwd: root });

    // Vendored modules exist — index.js pulls the other three via its relative requires
    for (const file of ['index.js', 'logger.js', 'safe-install.js', 'attach-log-file.js']) {
      assert.ok(fs.existsSync(path.join(root, 'dist', 'vendor', 'devkit', file)), `missing vendored ${file}`);
    }
    // Selective: unused modules (e.g. the test runner) are NOT vendored
    assert.ok(!fs.existsSync(path.join(root, 'dist', 'vendor', 'devkit', 'test')), 'test/ should not be vendored');

    // Requires rewritten to relative paths, both quote styles, no @omega.js refs left
    const rewritten = fs.readFileSync(path.join(root, 'dist', 'lib', 'thing.js'), 'utf8');
    assert.match(rewritten, /require\('\.\.\/vendor\/devkit\/logger\.js'\)/);
    assert.match(rewritten, /require\("\.\.\/vendor\/devkit\/index\.js"\)/);
    assert.ok(!rewritten.includes('@omega.js'));
    assert.strictEqual(result.rewritten, 1); // untouched.js stays untouched

    // The rewritten file actually loads and works (deps resolve up the monorepo tree)
    const thing = require(path.join(root, 'dist', 'lib', 'thing.js'));
    const logger = new thing.Logger('fixture');
    assert.strictEqual(typeof logger.log, 'function');
    assert.strictEqual(typeof thing.safeInstall, 'function');
    assert.strictEqual(thing.devkit.Logger, thing.Logger);
  });

  test('dist/defaults is consumer-template content: never scanned, rewritten, or vendored', (t) => {
    const root = makeFixture('vendor-defaults', {
      packageJSON: { name: '@omega.js/fixture-fw', version: '2.0.0', dependencies: HOST_DEPS },
      files: {
        'dist/lib/thing.js': `const Logger = require('@omega.js/devkit/logger');\nmodule.exports = Logger;`,
        // A framework's defaults reference the framework itself — scanning them
        // would try to vendor the host into itself (unresolvable and wrong)
        'dist/defaults/src/component.js': `import Manager from '@omega.js/fixture-fw/background';\nexport default Manager;`,
      },
    });
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));

    const result = vendorDevkit({ cwd: root }); // must NOT throw about @omega.js/fixture-fw

    // The consumer template keeps its package specifier verbatim
    const template = fs.readFileSync(path.join(root, 'dist', 'defaults', 'src', 'component.js'), 'utf8');
    assert.ok(template.includes(`'@omega.js/fixture-fw/background'`));
    assert.ok(!fs.existsSync(path.join(root, 'dist', 'vendor', 'fixture-fw')));

    // Host code is still vendored + rewritten as usual
    assert.strictEqual(result.rewritten, 1);
    assert.ok(fs.existsSync(path.join(root, 'dist', 'vendor', 'devkit', 'logger.js')));
  });

  test("the host's own name is never vendored or rewritten (boot harnesses + fixtures reference it at consumer runtime)", (t) => {
    // The real case: @omega.js/desktop's boot harness requires
    // '@omega.js/desktop/renderer' and its bundled consumer fixture requires
    // '@omega.js/desktop/main' — both resolve via the CONSUMER's node_modules
    // (the boot runner symlinks them). Collecting the host's own name would
    // fold the host into itself; rewriting would break the consumer-side walk.
    const root = makeFixture('vendor-self', {
      packageJSON: { name: '@omega.js/fixture-self', version: '2.0.0', dependencies: HOST_DEPS },
      files: {
        'dist/test/harness/preload.js': `const R = require('@omega.js/fixture-self/renderer');\nconst L = require('@omega.js/devkit/logger');\nmodule.exports = { R, L };`,
      },
    });
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));

    const result = vendorDevkit({ cwd: root }); // must NOT throw about @omega.js/fixture-self

    // Self-reference survives verbatim; the sibling ref is still rewritten
    const harness = fs.readFileSync(path.join(root, 'dist', 'test', 'harness', 'preload.js'), 'utf8');
    assert.ok(harness.includes(`'@omega.js/fixture-self/renderer'`));
    assert.ok(!harness.includes(`'@omega.js/devkit/logger'`));
    assert.ok(!fs.existsSync(path.join(root, 'dist', 'vendor', 'fixture-self')));
    assert.ok(fs.existsSync(path.join(root, 'dist', 'vendor', 'devkit', 'logger.js')));
    assert.strictEqual(result.rewritten, 1);
  });

  test('dep-guard ignores comment prose that reads like an ESM from-clause', (t) => {
    // The real case: @omega.js/config's edit.js has JSDoc prose "('brand' from
    // brand, 'a b' from 'a b')" — the guard reported a phantom host dep 'a b'.
    const root = makeFixture('vendor-prose', {
      packageJSON: { name: 'fixture-prose', version: '1.0.0', dependencies: { json5: '*', dotenv: '*', chalk: '*', 'fs-jetpack': '*' } }, // dotenv: config's env.js rides along; chalk: its company.js logs through the devkit logger; fs-jetpack: its writes go through devkit's writeJson
      files: {
        'dist/lib/uses-config.js': `const config = require('@omega.js/config');\nmodule.exports = config;`,
      },
    });
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));

    vendorDevkit({ cwd: root }); // must NOT throw about a phantom 'a b' dep

    assert.ok(fs.existsSync(path.join(root, 'dist', 'vendor', 'config', 'edit.js')));
  });

  test('the closure walk ignores relative requires inside comments', (t) => {
    // The real case: a JSDoc @example in packages/devkit/src/local.js quoted
    // require('../dist/…'); the walk chased it as a real module and killed
    // @omega.js/backend's prepare mid-session. The vendorable package is a
    // stand-in resolved from the host's own node_modules, so the fixture owns
    // exactly what the walk reads.
    const root = makeFixture('vendor-comment-walk', {
      packageJSON: { name: 'fixture-comment-walk', version: '1.0.0', dependencies: HOST_DEPS },
      files: {
        'dist/a.js': `module.exports = require('@omega.js/account');`,
        'node_modules/@omega.js/account/package.json': JSON.stringify({ name: '@omega.js/account', version: '0.0.1', main: './src/index.js' }),
        'node_modules/@omega.js/account/src/index.js': [
          `// require('./line-comment-only.js')`,
          `/**`,
          ` * @example`,
          ` *   const dist = require('../dist/block-comment-only.js');`,
          ` */`,
          `module.exports = require('./real.js'); // require('./trailing-comment-only.js')`,
        ].join('\n'),
        'node_modules/@omega.js/account/src/real.js': `module.exports = 'real';`,
      },
    });
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));

    const result = vendorDevkit({ cwd: root });

    // Only the real require walks: a commented path is never a dependency or an error.
    assert.deepStrictEqual(result.vendored, { account: ['index.js', 'real.js'] });
    assert.strictEqual(require(path.join(root, 'dist', 'a.js')), 'real');
  });

  test('the comment strip is string-literal aware: // and /* inside strings hide nothing', (t) => {
    const root = makeFixture('vendor-comment-strings', {
      packageJSON: { name: 'fixture-comment-strings', version: '1.0.0', dependencies: HOST_DEPS },
      files: {
        'dist/a.js': `module.exports = require('@omega.js/account');`,
        'node_modules/@omega.js/account/package.json': JSON.stringify({ name: '@omega.js/account', version: '0.0.1', main: './src/index.js' }),
        'node_modules/@omega.js/account/src/index.js': [
          `const sep = '//';`,
          `const marker = 'a // b'; const inline = require('./inline.js');`,
          `const tmpl = \`x // y\`; const templated = require('./templated.js');`,
          // A naive block strip runs from this '/*' to the '*/' two lines down,
          // swallowing the requires in between
          `const open = '/*'; const opener = require('./opener.js');`,
          `const close = '*/'; const closer = require('./closer.js');`,
          `module.exports = { sep, marker, tmpl, open, close, inline, templated, opener, closer };`,
        ].join('\n'),
        'node_modules/@omega.js/account/src/inline.js': `module.exports = 'inline';`,
        'node_modules/@omega.js/account/src/templated.js': `module.exports = 'templated';`,
        'node_modules/@omega.js/account/src/opener.js': `module.exports = 'opener';`,
        'node_modules/@omega.js/account/src/closer.js': `module.exports = 'closer';`,
      },
    });
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));

    const result = vendorDevkit({ cwd: root });

    assert.deepStrictEqual(result.vendored, { account: ['closer.js', 'index.js', 'inline.js', 'opener.js', 'templated.js'] });
    const loaded = require(path.join(root, 'dist', 'a.js'));
    assert.strictEqual(loaded.sep, '//');
    assert.strictEqual(loaded.inline, 'inline');
    assert.strictEqual(loaded.closer, 'closer');
  });

  test('a .json subpath vendors that file, and the rewritten require loads it', (t) => {
    // A fixture's package.json is data, not a module: mapping it to `package.json.js`
    // walked into the file as if it were a folder and killed prepare with ENOTDIR.
    const root = makeFixture('vendor-json-subpath', {
      packageJSON: { name: 'fixture-json-subpath', version: '1.0.0', dependencies: HOST_DEPS },
      files: {
        'dist/a.js': `module.exports = require('@omega.js/account/fixtures/package.json');`,
        'node_modules/@omega.js/account/package.json': JSON.stringify({ name: '@omega.js/account', version: '0.0.1', main: './src/index.js' }),
        'node_modules/@omega.js/account/src/index.js': `module.exports = 'index';`,
        'node_modules/@omega.js/account/src/fixtures/package.json': JSON.stringify({ name: 'stand-in', version: '9.9.9' }),
      },
    });
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));

    vendorDevkit({ cwd: root });

    assert.deepStrictEqual(require(path.join(root, 'dist', 'a.js')), { name: 'stand-in', version: '9.9.9' });
  });

  test("a vendored module's relative .json require vendors that file, and the host loads it", (t) => {
    const root = makeFixture('vendor-json-relative', {
      packageJSON: { name: 'fixture-json-relative', version: '1.0.0', dependencies: HOST_DEPS },
      files: {
        'dist/a.js': `module.exports = require('@omega.js/account');`,
        'node_modules/@omega.js/account/package.json': JSON.stringify({ name: '@omega.js/account', version: '0.0.1', main: './src/index.js' }),
        'node_modules/@omega.js/account/src/index.js': `module.exports = require('./data.json');`,
        'node_modules/@omega.js/account/src/data.json': JSON.stringify({ name: 'stand-in', version: '9.9.9' }),
      },
    });
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));

    vendorDevkit({ cwd: root });

    assert.deepStrictEqual(require(path.join(root, 'dist', 'a.js')), { name: 'stand-in', version: '9.9.9' });
  });

  // A vendorable package whose directory module `door` is an ES file importing <dependency>.
  const withEsDoor = (dependency) => ({
    'node_modules/@omega.js/account/package.json': JSON.stringify({ name: '@omega.js/account', version: '0.0.1', main: './src/index.js' }),
    'node_modules/@omega.js/account/src/index.js': `module.exports = 'index';`,
    'node_modules/@omega.js/account/src/door/index.mjs': `import '${dependency}';\nexport { word } from './word.js';`,
    'node_modules/@omega.js/account/src/door/word.js': `exports.word = 'from the door';`,
  });

  test('a directory module whose index is .mjs vendors that file, and the rewritten require loads it', (t) => {
    const root = makeFixture('vendor-es-door', {
      packageJSON: { name: 'fixture-es-door', version: '1.0.0' },
      files: { 'dist/a.js': `module.exports = require('@omega.js/account/door');`, ...withEsDoor('node:fs') },
    });
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));

    vendorDevkit({ cwd: root });

    assert.deepStrictEqual(fs.readdirSync(path.join(root, 'dist', 'vendor', 'account', 'door')).sort(), ['index.mjs', 'word.js']);
    fs.rmSync(path.join(root, 'node_modules'), { recursive: true });
    assert.strictEqual(require(path.join(root, 'dist', 'a.js')).word, 'from the door');
  });

  test('a raw specifier in a host .mjs is rewritten, so the file loads with the package gone', async (t) => {
    const root = makeFixture('vendor-es-host', {
      packageJSON: { name: 'fixture-es-host', version: '1.0.0' },
      files: { 'dist/test/index.mjs': `export * from '@omega.js/account/door';`, ...withEsDoor('node:fs') },
    });
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));

    const result = vendorDevkit({ cwd: root });

    assert.strictEqual(result.rewritten, 1);
    fs.rmSync(path.join(root, 'node_modules'), { recursive: true });
    const loaded = await import(pathToFileURL(path.join(root, 'dist', 'test', 'index.mjs')).href);
    assert.strictEqual(loaded.word, 'from the door');
  });

  test("a host's declaration file is rewritten onto the vendored module, whose own declaration file comes with it", (t) => {
    const root = makeFixture('vendor-es-types', {
      packageJSON: { name: 'fixture-es-types', version: '1.0.0' },
      files: {
        'dist/test/index.mjs': `export * from '@omega.js/account/door';`,
        'dist/test/index.d.mts': `export * from '@omega.js/account/door';`,
        ...withEsDoor('node:fs'),
        'node_modules/@omega.js/account/src/door/index.d.mts': `export declare const word: string;`,
      },
    });
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));

    vendorDevkit({ cwd: root });

    const dist = snapshot(path.join(root, 'dist'));
    assert.strictEqual(dist[path.join('test', 'index.d.mts')], `export * from '../vendor/account/door/index.mjs';`);
    assert.strictEqual(dist[path.join('vendor', 'account', 'door', 'index.d.mts')], `export declare const word: string;`);
  });

  test('throws when a vendored .mjs needs a runtime dep the host is missing', (t) => {
    const root = makeFixture('vendor-es-missing-dep', {
      packageJSON: { name: 'fixture-es-missing', version: '1.0.0' },
      files: { 'dist/a.js': `module.exports = require('@omega.js/account/door');`, ...withEsDoor('undeclared-package') },
    });
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));

    assert.throws(() => vendorDevkit({ cwd: root }), { message: /undeclared-package/ });
  });

  test("a shipped test/ folder's dist/vendor requires seed the vendoring nothing in dist reaches", (t) => {
    const root = makeFixture('vendor-test-seeds', {
      packageJSON: { name: 'fixture-test-seeds', version: '1.0.0', files: ['dist/', 'test/'], dependencies: HOST_DEPS },
      files: {
        'dist/untouched.js': `module.exports = 42;`,
        'test/build/x.test.js': `module.exports = require('../../dist/vendor/devkit/test/with-env.js');`,
        'test/a/b/y.test.js': `module.exports = require('../../../dist/vendor/devkit/test/dashed-files');`,
      },
    });
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));

    vendorDevkit({ cwd: root });

    assert.strictEqual(typeof require(path.join(root, 'test', 'build', 'x.test.js')).withEnv, 'function');
    assert.strictEqual(fs.existsSync(path.join(root, 'dist', 'vendor', 'devkit', 'test', 'after-settle.js')), true);
    assert.strictEqual(typeof require(path.join(root, 'test', 'a', 'b', 'y.test.js')), 'object');
  });

  test('a suite requiring a vendor folder whose name starts with two dots is read as a seed, and refused by name', (t) => {
    const root = makeFixture('vendor-test-dotted', {
      packageJSON: { name: 'fixture-test-dotted', version: '1.0.0', files: ['dist/', 'test/'], dependencies: HOST_DEPS },
      files: {
        'dist/untouched.js': `module.exports = 42;`,
        'test/x.test.js': `module.exports = require('../dist/vendor/..kit/thing.js');`,
      },
    });
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));

    assert.throws(() => vendorDevkit({ cwd: root }), { message: /references '@omega\.js\/\.\.kit' \(test\/x\.test\.js\)/ });
  });

  test('a test/ folder the package does not ship seeds nothing', (t) => {
    const root = makeFixture('vendor-test-unshipped', {
      packageJSON: { name: 'fixture-test-unshipped', version: '1.0.0', files: ['dist/'], dependencies: HOST_DEPS },
      files: {
        'dist/untouched.js': `module.exports = 42;`,
        'test/x.test.js': `module.exports = require('../dist/vendor/devkit/test/with-env.js');`,
      },
    });
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));

    vendorDevkit({ cwd: root });

    assert.strictEqual(fs.existsSync(path.join(root, 'dist', 'vendor')), false);
  });

  test('is idempotent: running twice leaves dist identical, dist/vendor included', (t) => {
    // The real case: the after-hook run standalone (node -e
    // "require('@omega.js/devkit/vendor')()") against an ALREADY-prepared dist.
    // The scan finds zero raw @omega.js specifiers, all rewritten by the first
    // run, and dist/vendor must stay: every rewritten dist file imports from it.
    const root = makeFixture('vendor-idem', {
      packageJSON: { name: 'fixture-idem', version: '1.0.0', dependencies: HOST_DEPS, preparePackage: { output: './dist' } },
      files: { 'dist/a.js': `module.exports = require('@omega.js/devkit/logger');` },
    });
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));

    vendorDevkit({ cwd: root });
    const first = snapshot(path.join(root, 'dist'));
    const second = vendorDevkit({ cwd: root });

    assert.deepStrictEqual(snapshot(path.join(root, 'dist')), first, 'the whole dist, vendored modules included, survives byte-identical');
    assert.strictEqual(second.rewritten, 0);
    // And it still loads: the rewritten require resolves to a vendored file
    assert.strictEqual(typeof require(path.join(root, 'dist', 'a.js')), 'function');
  });

  test('a MIXED dist (one watch-mode raw specifier beside rewritten files) keeps the already-vendored modules', (t) => {
    // Watch mode's single-file copies skip hooks, so a freshly-saved file lands in
    // an already-rewritten dist carrying a RAW @omega.js specifier. The standalone
    // hook then sees one seed, and must keep the modules every rewritten file imports.
    const root = makeFixture('vendor-mixed', {
      packageJSON: { name: 'fixture-mixed', version: '1.0.0', dependencies: HOST_DEPS, preparePackage: { output: './dist' } },
      files: { 'dist/a.js': `module.exports = require('@omega.js/devkit/logger');` },
    });
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));

    vendorDevkit({ cwd: root });

    // The watch-mode copy: raw specifier, no hook run for it
    fs.writeFileSync(path.join(root, 'dist', 'b.js'), `module.exports = require('@omega.js/devkit/safe-install');`);
    vendorDevkit({ cwd: root });

    // Both the pre-existing vendored module and the new seed survive
    assert.ok(fs.existsSync(path.join(root, 'dist', 'vendor', 'devkit', 'logger.js')), 'the already-vendored logger was wiped');
    assert.ok(fs.existsSync(path.join(root, 'dist', 'vendor', 'devkit', 'safe-install.js')), 'the new seed was not vendored');

    // And both dist files load: neither require dangles
    assert.strictEqual(typeof require(path.join(root, 'dist', 'a.js')), 'function');
    assert.strictEqual(typeof require(path.join(root, 'dist', 'b.js')).safeInstall, 'function');
  });

  test('throws when the host is missing a runtime dep the vendored modules need', (t) => {
    const root = makeFixture('vendor-missing-dep', {
      packageJSON: { name: 'fixture-missing', version: '1.0.0', dependencies: { chalk: '*' } }, // no node-powertools
      files: { 'dist/a.js': `module.exports = require('@omega.js/devkit/safe-install');` },
    });
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));

    assert.throws(() => vendorDevkit({ cwd: root }), { message: /node-powertools/ });

    // Transactional: the after-hook runner can't block prepare, so a guard
    // failure must leave ZERO half-state — dist JS unrewritten, vendor dir gone
    assert.strictEqual(fs.readFileSync(path.join(root, 'dist', 'a.js'), 'utf8'), `module.exports = require('@omega.js/devkit/safe-install');`, 'dist stays exactly as prepare wrote it');
    assert.ok(!fs.existsSync(path.join(root, 'dist', 'vendor')), 'no orphaned vendor dir');
  });

  test('throws on a require of a devkit module that does not exist', (t) => {
    const root = makeFixture('vendor-bad-subpath', {
      packageJSON: { name: 'fixture-bad', version: '1.0.0', dependencies: HOST_DEPS },
      files: { 'dist/a.js': `module.exports = require('@omega.js/devkit/nope');` },
    });
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));

    assert.throws(() => vendorDevkit({ cwd: root }), { message: /has no module/ });
  });

  test('rewrites require.resolve() forms too', (t) => {
    const root = makeFixture('vendor-resolve', {
      packageJSON: { name: 'fixture-resolve', version: '1.0.0', dependencies: HOST_DEPS },
      files: { 'dist/deep/reader.js': `module.exports = require.resolve('@omega.js/devkit/logger');` },
    });
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));

    vendorDevkit({ cwd: root });
    const rewritten = fs.readFileSync(path.join(root, 'dist', 'deep', 'reader.js'), 'utf8');
    assert.match(rewritten, /require\.resolve\('\.\.\/vendor\/devkit\/logger\.js'\)/);
    // And the resolved path actually points at a real vendored file
    const resolved = require(path.join(root, 'dist', 'deep', 'reader.js'));
    assert.ok(fs.existsSync(resolved));
  });

  test('vendors selectively: a safe-install-only host ships its own chain, the helper started by path too, and needs only its deps', (t) => {
    const root = makeFixture('vendor-selective', {
      packageJSON: { name: 'fixture-selective', version: '1.0.0', dependencies: { 'node-powertools': '*' } }, // no chalk!
      files: { 'dist/a.js': `module.exports = require('@omega.js/devkit/safe-install');` },
    });
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));

    const result = vendorDevkit({ cwd: root }); // must NOT throw about chalk/glob/fs-jetpack
    assert.deepStrictEqual(result.vendored, {
      devkit: ['guard-process.js', 'guard.js', 'process-tree.js', 'safe-install.js', 'settles-within.js', 'start-program.js', 'stop-signals.js'],
    });
    assert.ok(!fs.existsSync(path.join(root, 'dist', 'vendor', 'devkit', 'logger.js')));
  });

  test('rewrites ESM import forms and vendors multiple packages (devkit + account)', async (t) => {
    const root = makeFixture('vendor-esm', {
      packageJSON: { name: 'fixture-esm', version: '1.0.0', dependencies: HOST_DEPS },
      files: {
        'dist/module.js': [
          `import { resolveAccount, resolveSubscription } from '@omega.js/account';`,
          `import Logger from '@omega.js/devkit/logger';`,
          `export { default as engineExports } from '@omega.js/account/engine';`,
          `import '@omega.js/account/subscription';`,
          `const schema = await import('@omega.js/account/schema');`,
          `export const account = resolveAccount({});`,
          `export const resolved = resolveSubscription(account);`,
          `export const hasAuthBranch = !!schema.default.auth;`,
          `export const logger = new Logger('esm-fixture');`,
        ].join('\n'),
      },
    });
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));

    const result = vendorDevkit({ cwd: root });

    // Every ESM reference form rewritten, nothing @omega.js left behind
    const rewritten = fs.readFileSync(path.join(root, 'dist', 'module.js'), 'utf8');
    assert.match(rewritten, /from '\.\/vendor\/account\/index\.js'/);
    assert.match(rewritten, /from '\.\/vendor\/devkit\/logger\.js'/);
    assert.match(rewritten, /from '\.\/vendor\/account\/engine\.js'/);
    assert.match(rewritten, /import '\.\/vendor\/account\/subscription\.js'/);
    assert.match(rewritten, /import\('\.\/vendor\/account\/schema\.js'\)/);
    assert.ok(!rewritten.includes('@omega.js'));
    assert.deepStrictEqual(Object.keys(result.vendored).sort(), ['account', 'devkit']);

    // The rewritten ESM file actually loads — named imports from the vendored
    // CommonJS account modules must work through Node's CJS/ESM interop
    const mod = await import(pathToFileURL(path.join(root, 'dist', 'module.js')));
    assert.strictEqual(mod.account.subscription.product.id, 'basic');
    assert.strictEqual(mod.resolved.everPaid, false);
    assert.strictEqual(mod.hasAuthBranch, true);
    assert.strictEqual(typeof mod.logger.log, 'function');
  });

  test('host scan skips node_modules and never follows symlinks (@omega.js/backend fixture tree)', (t) => {
    const root = makeFixture('vendor-symlink', {
      packageJSON: { name: 'fixture-symlink', version: '1.0.0', dependencies: HOST_DEPS },
      files: {
        'dist/lib/uses.js': `module.exports = require('@omega.js/devkit/logger');`,
        // A consumer-fixture dependency inside dist — its @omega.js reference is
        // NOT host code and must be neither vendored-for nor rewritten
        'dist/test/fixtures/project/node_modules/dep/index.js': `module.exports = require('@omega.js/devkit/safe-install');`,
      },
    });
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));

    // @omega.js/backend's self-test fixture ships a circular self-symlink (@omega.js/backend -> package root)
    fs.symlinkSync(root, path.join(root, 'dist', 'test', 'fixtures', 'project', 'node_modules', 'circular'));

    const result = vendorDevkit({ cwd: root });

    assert.deepStrictEqual(result.vendored, { devkit: ['logger.js'] }); // fixture dep's safe-install ref NOT honored
    assert.strictEqual(result.rewritten, 1);
    const untouched = fs.readFileSync(path.join(root, 'dist', 'test', 'fixtures', 'project', 'node_modules', 'dep', 'index.js'), 'utf8');
    assert.ok(untouched.includes(`require('@omega.js/devkit/safe-install')`), 'node_modules content must not be rewritten');
  });

  test('throws when dist does not exist yet', (t) => {
    const root = makeFixture('vendor-no-dist', {
      packageJSON: { name: 'fixture-no-dist', version: '1.0.0', dependencies: HOST_DEPS },
      files: {},
    });
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));

    assert.throws(() => vendorDevkit({ cwd: root }), { message: /run prepare first/ });
  });

  test('omega.vendorAssets copies declared cross-package assets into dist (with or without JS refs)', (t) => {
    const root = makeFixture('vendor-assets', {
      packageJSON: {
        name: 'fixture-assets-host',
        version: '1.0.0',
        dependencies: HOST_DEPS,
        omega: {
          vendorAssets: [
            { package: '@omega.js/fakeweb', from: 'core/css/tokens/_index.scss', to: 'assets/css/tokens/_index.scss' },
          ],
        },
      },
      files: {
        // No dist JS references @omega.js at all — assets must still copy
        'dist/untouched.js': `module.exports = 1;`,
        // The source package, resolvable from the host via its own node_modules
        'node_modules/@omega.js/fakeweb/package.json': JSON.stringify({ name: '@omega.js/fakeweb', version: '0.0.1', main: './src/index.js' }),
        'node_modules/@omega.js/fakeweb/src/index.js': `module.exports = {};`,
        'node_modules/@omega.js/fakeweb/core/css/tokens/_index.scss': `:root { --omega-fixture: 1; }`,
      },
    });
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));

    const result = vendorDevkit({ cwd: root });

    const copied = path.join(root, 'dist', 'assets', 'css', 'tokens', '_index.scss');
    assert.ok(fs.existsSync(copied), 'declared asset copied into dist');
    assert.strictEqual(fs.readFileSync(copied, 'utf8'), `:root { --omega-fixture: 1; }`, 'byte-identical to the source');
    assert.strictEqual(result.assets.length, 1);
    assert.strictEqual(result.rewritten, 0);
  });

  test('omega.vendorAssets resolves a source package whose own dist is not built yet', (t) => {
    // A fresh tree prepares packages in whatever order npm picks, so desktop's
    // prepare can run before web has written dist/index.js. The assets come from
    // web's sources, so a missing entry must not stop the copy.
    const root = makeFixture('vendor-assets-unbuilt', {
      packageJSON: {
        name: 'fixture-assets-unbuilt-host',
        version: '1.0.0',
        dependencies: HOST_DEPS,
        omega: {
          vendorAssets: [
            { package: '@omega.js/fakeweb', from: 'core/css/tokens/_index.scss', to: 'assets/css/tokens/_index.scss' },
          ],
        },
      },
      files: {
        'dist/untouched.js': `module.exports = 1;`,
        // `main` names a file that does not exist: the package has not been prepared
        'node_modules/@omega.js/fakeweb/package.json': JSON.stringify({ name: '@omega.js/fakeweb', version: '0.0.1', main: './dist/index.js' }),
        'node_modules/@omega.js/fakeweb/core/css/tokens/_index.scss': `:root { --omega-unbuilt: 1; }`,
      },
    });
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));

    const result = vendorDevkit({ cwd: root });

    const copied = path.join(root, 'dist', 'assets', 'css', 'tokens', '_index.scss');
    assert.strictEqual(fs.readFileSync(copied, 'utf8'), `:root { --omega-unbuilt: 1; }`, 'copied from the unbuilt package');
    assert.strictEqual(result.assets.length, 1);
  });

  test('omega.vendorAssets fails loud on a missing source and on dist-escaping targets', (t) => {
    const host = (vendorAssets) => makeFixture('vendor-assets-bad', {
      packageJSON: { name: 'fixture-assets-bad', version: '1.0.0', dependencies: HOST_DEPS, omega: { vendorAssets } },
      files: {
        'dist/untouched.js': `module.exports = 1;`,
        'node_modules/@omega.js/fakeweb/package.json': JSON.stringify({ name: '@omega.js/fakeweb', version: '0.0.1', main: './src/index.js' }),
        'node_modules/@omega.js/fakeweb/src/index.js': `module.exports = {};`,
      },
    });

    const missing = host([{ package: '@omega.js/fakeweb', from: 'core/css/nope.scss', to: 'assets/x.scss' }]);
    t.after(() => fs.rmSync(missing, { recursive: true, force: true }));
    assert.throws(() => vendorDevkit({ cwd: missing }), { message: /Asset source not found/ });

    const escaping = host([{ package: '@omega.js/fakeweb', from: 'src/index.js', to: '../outside.js' }]);
    t.after(() => fs.rmSync(escaping, { recursive: true, force: true }));
    assert.throws(() => vendorDevkit({ cwd: escaping }), { message: /must stay inside the output dir/ });

    const whole = host([{ package: '@omega.js/fakeweb', from: 'src', to: '.' }]);
    t.after(() => fs.rmSync(whole, { recursive: true, force: true }));
    assert.throws(() => vendorDevkit({ cwd: whole }), { message: /must stay inside the output dir/ });
  });

  test('a dist reference to a publishable @omega.js package (not a runtime dep) fails loud', (t) => {
    const root = makeFixture('vendor-publishable', {
      packageJSON: { name: 'fixture-publishable', version: '1.0.0', dependencies: HOST_DEPS },
      files: {
        'dist/lib/uses.js': `module.exports = require.resolve('@omega.js/web');`,
      },
    });
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));

    assert.throws(() => vendorDevkit({ cwd: root }), { message: /not a vendorable private utility.*declare it as a runtime dependency/ });
  });

  test('template-kit vendors private-clean', (t) => {
    const root = makeFixture('vendor-template-kit', {
      packageJSON: {
        name: 'fixture-web-host',
        version: '1.0.0',
        dependencies: { ...HOST_DEPS, '@omega.js/client': '^0.1.0' },
      },
      files: {
        'dist/lib/render.js': [
          `const { registerLiquid } = require('@omega.js/template-kit/register-liquid');`,
          `const filters = require('@omega.js/template-kit/filters');`,
          `const tags = require('@omega.js/template-kit/tags');`,
          `module.exports = { registerLiquid, filters, tags };`,
        ].join('\n'),
      },
    });
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));

    vendorDevkit({ cwd: root });

    // Requires rewritten to the vendored copies (tags is a directory module —
    // exports "./tags" → src/tags/index.js, the subpath→file mapping's job)
    const rewritten = fs.readFileSync(path.join(root, 'dist', 'lib', 'render.js'), 'utf8');
    assert.match(rewritten, /require\('\.\.\/vendor\/template-kit\/register-liquid\.js'\)/);
    assert.match(rewritten, /require\('\.\.\/vendor\/template-kit\/filters\.js'\)/);
    assert.ok(!rewritten.includes('@omega.js/template-kit'));

    // The vendored closure carries no raw reference to a private package. (Nor to
    // @omega.js/client, a published runtime dep of every host that would survive
    // as a PACKAGE require: template-kit makes none.)
    const vendorRoot = path.join(root, 'dist', 'vendor', 'template-kit');
    assert.ok(fs.existsSync(vendorRoot), 'missing vendored template-kit tree');
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(abs);
          continue;
        }
        const contents = fs.readFileSync(abs, 'utf8');
        assert.ok(!RAW_PRIVATE_REF.test(contents), `raw private ref left in ${abs}`);
      }
    };
    walk(vendorRoot);
  });

  test('the self-containment scan covers EVERY vendorable: a planted analytics require is detected', (t) => {
    // analytics and monitoring joined VENDORABLE_PACKAGES after the scan's
    // alternation was written, so a raw require of either could have ridden a
    // published dist out undetected and broken the install on `npm i`.
    for (const name of vendorDevkit.VENDORABLE_PACKAGES) {
      assert.match(`const x = require('@omega.js/${name}');`, RAW_PRIVATE_REF, `${name} is invisible to the scan`);
    }

    // And the real lane: a dist that references analytics vendors private-clean.
    const root = makeFixture('vendor-analytics', {
      packageJSON: {
        name: 'fixture-analytics-host',
        version: '1.0.0',
        // The vendored closures' own runtime deps — the host-dependency guard
        // demands them declared before it will fold these trees in.
        dependencies: { ...HOST_DEPS, uuid: '*', '@sentry/node': '*' },
      },
      files: {
        'dist/lib/track.js': [
          `const analytics = require('@omega.js/analytics');`,
          `const monitoring = require('@omega.js/monitoring/node');`,
          `module.exports = { analytics, monitoring };`,
        ].join('\n'),
      },
    });
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));

    const planted = fs.readFileSync(path.join(root, 'dist', 'lib', 'track.js'), 'utf8');
    assert.match(planted, RAW_PRIVATE_REF, 'the planted raw reference is what the gate must catch');

    vendorDevkit({ cwd: root });

    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(abs);
          continue;
        }
        assert.ok(!RAW_PRIVATE_REF.test(fs.readFileSync(abs, 'utf8')), `raw private ref left in ${abs}`);
      }
    };
    walk(path.join(root, 'dist'));

    // The shipped copy loads on what was vendored beside it, one adapter per provider row
    const { ANALYTICS_PROVIDERS } = require('@omega.js/config');
    const vendored = require(path.join(root, 'dist', 'vendor', 'analytics', 'index.js'));
    assert.deepStrictEqual(Object.keys(vendored.adapters).sort(), Object.values(ANALYTICS_PROVIDERS).map((row) => row.id).sort());
  });

  test('cross-vendor requires INSIDE dist/vendor are rewritten, and a vendorable only a vendored file needs is vendored too', (t) => {
    // The real case: every framework vendored devkit's target-secrets.js and
    // license.js verbatim, so the copies kept requiring '@omega.js/config',
    // '@omega.js/config/env-delivery' and '@omega.js/account'. Those resolved in
    // the monorepo through the workspace symlinks and threw MODULE_NOT_FOUND in a
    // published tarball, the private packages never shipping. The host here
    // references devkit ALONE — config and account arrive purely through the
    // vendored files' own requires.
    const root = makeFixture('vendor-cross', {
      packageJSON: {
        name: 'fixture-cross-host',
        version: '1.0.0',
        // The vendored closures' runtime deps — the host-dependency guard demands
        // them declared before it will fold these trees in.
        dependencies: {
          ...HOST_DEPS,
          json5: '*',
          dotenv: '*',
          'fs-jetpack': '*',
        },
      },
      files: {
        'dist/lib/secrets.js': [
          `const { publishTargetSecrets } = require('@omega.js/devkit/target-secrets');`,
          `const { resolveLicenseVerdict } = require('@omega.js/devkit/license');`,
          `module.exports = { publishTargetSecrets, resolveLicenseVerdict };`,
        ].join('\n'),
      },
    });
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));

    const result = vendorDevkit({ cwd: root });

    // Closure: neither package is referenced by the host, both ship anyway
    assert.ok(result.vendored.config, 'config was never vendored');
    assert.ok(result.vendored.account, 'account was never vendored');

    // The vendored devkit copies point at their siblings, subpath preserved
    const vendorDevkitDir = path.join(root, 'dist', 'vendor', 'devkit');
    const secrets = fs.readFileSync(path.join(vendorDevkitDir, 'target-secrets.js'), 'utf8');
    assert.match(secrets, /require\('\.\.\/config\/index\.js'\)/);
    assert.match(secrets, /require\('\.\.\/config\/env-delivery\.js'\)/);
    const license = fs.readFileSync(path.join(vendorDevkitDir, 'license.js'), 'utf8');
    assert.match(license, /require\('\.\.\/config\/index\.js'\)/);
    assert.match(license, /require\('\.\.\/account\/index\.js'\)/);

    // Those relative paths resolve from the vendored file's own directory
    for (const specifier of ['../config/index.js', '../config/env-delivery.js', '../account/index.js']) {
      assert.ok(require.resolve(specifier, { paths: [vendorDevkitDir] }), `${specifier} does not resolve`);
    }

    // And the vendored module actually loads through them
    const loaded = require(path.join(vendorDevkitDir, 'license.js'));
    assert.strictEqual(typeof loaded.resolveLicenseVerdict, 'function');

    // Nothing raw survives anywhere in the shipped tree
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(abs);
          continue;
        }
        assert.ok(!RAW_PRIVATE_REF.test(fs.readFileSync(abs, 'utf8')), `raw private ref left in ${abs}`);
      }
    };
    walk(path.join(root, 'dist'));
  });
});
