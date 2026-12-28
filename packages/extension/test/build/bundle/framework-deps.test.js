// Framework-provided dependencies, extension half: a CONSUMER module requiring a library
// @omega.js/extension declares by BARE specifier resolves it from the FRAMEWORK's own
// installation, even when the consumer installed its own copy. The mechanism is the
// resolve hook devkit's bundle wrapper composes from the framework's declared
// dependency set, so these tests build a real consumer entry through the wrapper and
// read the resolved paths back out of the metafile. Both consumer layers live in a
// temp dir with npm's real layouts. Mirrors @omega.js/desktop's build/bundle/framework-deps.test.js.

const fs   = require('fs');
const path = require('path');

const FRAMEWORK_ROOT = path.resolve(__dirname, '..', '..', '..');
const { bundle } = require('../../../dist/vendor/devkit/bundle.js');
const { packageName } = require('../../../dist/vendor/devkit/load-forms.js');
const { createInProject } = require('../../../dist/vendor/devkit/test/in-project.js');
const { brandIn, clientsIn, BRAND_LAYOUTS, FORM_ENTRY } = require('../../../dist/vendor/devkit/test/brand-layouts.js');
const assert = require('node:assert/strict');
const { describe, test, steps, ownEnv, writeLinkedTree } = require('@omega.js/extension/test');

// Framework-declared deps sampled by the first test: two bare packages plus a subpath
// import, all of them real `dependencies` of @omega.js/extension and all browser-safe
// (the extension bundles target the web).
const SAMPLE = ['json5', 'lodash', 'lodash/merge'];

function write(file, contents) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, contents);
}

function writePackage(dir, name, version, extra) {
  write(path.join(dir, 'package.json'), JSON.stringify({ name, version, main: 'index.js', ...extra }));
}

// The installed COPY a specifier resolves to from `fromRoot`: the package directory,
// not the entry file: which FILE inside it a bundle lands on is chosen by the target's
// export conditions (a web build takes the browser entry where node's require takes the
// CJS one), while the contract here is about which copy.
function packageDirFor(spec, fromRoot) {
  const name   = packageName(spec);
  const marker = `${path.sep}node_modules${path.sep}${name}${path.sep}`;
  const entry  = require.resolve(spec, { paths: [fromRoot] });
  return entry.slice(0, entry.indexOf(marker) + marker.length - 1);
}

// Build `src/entry.js` the way the extension lane builds a component bundle, and
// return every input path the bundle pulled in (absolute, real).
async function compile({ projectRoot, frameworkRoot }) {
  const result = await bundle({
    frameworkRoot,
    entries: [path.join(projectRoot, 'src', 'entry.js')],
    outfile: path.join(projectRoot, 'dist', 'entry.bundle.js'),
    platform: 'browser',
    format: 'iife',
    dev: true,
  });

  return Object.keys(result.metafile.inputs).map((input) => path.resolve(input));
}

// Whether the bundle pulled a file out of exactly this package directory.
function bundledFrom(inputs, dir) {
  return inputs.some((input) => input.startsWith(dir + path.sep));
}

// A real consumer install: the framework's deps hoisted into the consumer's own
// node_modules (symlinked to the real installed copies), no nested copies anywhere.
function stageHoistedConsumer(specs) {
  // writeLinkedTree's path is real: the resolved module paths a bundler reports are real paths.
  const links = Object.fromEntries(specs.map((spec) => [packageName(spec), packageDirFor(spec, FRAMEWORK_ROOT)]));
  const root = writeLinkedTree({}, 'omega-extension-framework-deps-', links);
  writePackage(root, 'consumer-extension', '1.0.0');

  write(path.join(root, 'src', 'entry.js'), specs.map((s) => `require(${JSON.stringify(s)});`).join('\n'));
  return root;
}

// A real consumer install with a CONFLICT: the consumer declares its own version of
// `dupe-pkg`, so npm keeps that copy hoisted and nests the framework's version under
// the framework package. `shared-pkg` has no conflict: one hoisted copy for both.
function stageConflictInstall() {
  // The fixture framework must resolve esbuild the way the real one does: it
  // has no node_modules of its own, so the monorepo's hoisted copy is what a
  // walk up from a temp dir must find. Staging it under the CONSUMER's
  // node_modules is that walk.
  const root          = writeLinkedTree({}, 'omega-extension-framework-deps-dupe-', { esbuild: packageDirFor('esbuild', FRAMEWORK_ROOT) });
  const consumerNm    = path.join(root, 'node_modules');
  const frameworkRoot = path.join(consumerNm, '@omega.js', 'extension');

  writePackage(root, 'consumer-extension', '1.0.0', { dependencies: { 'dupe-pkg': '^1.0.0' } });

  writePackage(path.join(consumerNm, 'dupe-pkg'), 'dupe-pkg', '1.0.0');
  write(path.join(consumerNm, 'dupe-pkg', 'index.js'), 'module.exports = "CONSUMER_COPY";');
  write(path.join(consumerNm, 'dupe-pkg', 'sub.js'), 'module.exports = "CONSUMER_SUBPATH";');

  writePackage(path.join(consumerNm, 'shared-pkg'), 'shared-pkg', '1.0.0');
  write(path.join(consumerNm, 'shared-pkg', 'index.js'), 'module.exports = "SHARED_COPY";');

  writePackage(frameworkRoot, '@omega.js/extension', '1.0.0', {
    dependencies: { 'dupe-pkg': '^2.0.0', 'shared-pkg': '^1.0.0' },
  });
  const nested = path.join(frameworkRoot, 'node_modules', 'dupe-pkg');
  writePackage(nested, 'dupe-pkg', '2.0.0');
  write(path.join(nested, 'index.js'), 'module.exports = "FRAMEWORK_COPY";');
  write(path.join(nested, 'sub.js'), 'module.exports = "FRAMEWORK_SUBPATH";');

  write(path.join(root, 'src', 'entry.js'), [
    "require('dupe-pkg');",
    "require('dupe-pkg/sub');",
    "require('shared-pkg');",
  ].join('\n'));

  return { root, frameworkRoot };
}

// An extension outside this repo whose popup has a form.
const EXTENSION = {
  'package.json': JSON.stringify({ name: 'brand-extension', version: '1.0.0' }),
  'config/omega.json5': JSON.stringify({ brand: { id: 'brand', name: 'Brand' }, targets: { extension: { type: 'extension' } } }),
  'src/assets/js/components/popup/index.js': FORM_ENTRY,
};

// Run the framework's own bundle task over the extension, as a development build has it run.
async function bundleExtension({ root, framework }) {
  const env = ownEnv({ OMEGA_ENVIRONMENT: 'development', OMEGA_BUILD_MODE: undefined, OMEGA_AUDIT_FORCE: undefined });
  const failure = await createInProject(path.join(framework, 'dist'))(root, (task) => new Promise((resolve) => task.bundleTask(resolve)), 'gulp/tasks/bundle.js', { env });
  if (failure) throw failure;
}

describe('framework-deps: a popup of a brand imports the form manager, and the build takes the framework\'s own client', () => {
  for (const [layout, named] of Object.entries(BRAND_LAYOUTS)) {
    test(`a brand ${named}`, async () => {
      const extension = brandIn(layout, { framework: FRAMEWORK_ROOT, files: EXTENSION, prefix: 'omega-extension-brand-' });

      await bundleExtension(extension);

      assert.deepStrictEqual(clientsIn([path.join(extension.root, 'dist', 'assets', 'js', 'components', 'popup.bundle.js')]), [extension.client]);
    });
  }
});

describe('framework-deps: a consumer bundle resolves framework-declared deps from the framework', () => {
  const step = steps();

  test('bare specifiers (and subpaths) of framework-declared deps resolve from the framework installation', step(async () => {
    const projectRoot = stageHoistedConsumer(SAMPLE);
    const inputs = await compile({ projectRoot, frameworkRoot: FRAMEWORK_ROOT });
    SAMPLE.forEach((spec) => {
      assert.strictEqual(bundledFrom(inputs, packageDirFor(spec, FRAMEWORK_ROOT)), true);
    });
  }));

  test("the framework's copy wins over a consumer-declared duplicate, subpaths included", step(async () => {
    const { root, frameworkRoot } = stageConflictInstall();
    const inputs = await compile({ projectRoot: root, frameworkRoot });
    const built = fs.readFileSync(path.join(root, 'dist', 'entry.bundle.js'), 'utf8');

    // Both the bare specifier and the subpath land on the framework's nested copy…
    assert.ok(built.includes('FRAMEWORK_COPY'), `expected ${JSON.stringify(built)} to include ${JSON.stringify('FRAMEWORK_COPY')}`);
    assert.ok(built.includes('FRAMEWORK_SUBPATH'), `expected ${JSON.stringify(built)} to include ${JSON.stringify('FRAMEWORK_SUBPATH')}`);
    assert.strictEqual(built.includes('CONSUMER_COPY'), false);
    assert.strictEqual(built.includes('CONSUMER_SUBPATH'), false);
    assert.strictEqual(bundledFrom(inputs, path.join(frameworkRoot, 'node_modules', 'dupe-pkg')), true);

    // …while a dep with no conflict keeps resolving to the single hoisted copy,
    // shared by the framework and the consumer alike.
    assert.strictEqual(bundledFrom(inputs, path.join(root, 'node_modules', 'shared-pkg')), true);
  }));
});
