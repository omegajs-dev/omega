// Framework-provided dependencies, desktop half: a CONSUMER module requires any library
// @omega.js/desktop declares by BARE specifier and it resolves from the FRAMEWORK's own
// installation, the framework's copy winning even over the consumer's own. These build a
// real consumer entry through devkit's bundle wrapper and read the resolved paths back.
//
// Both consumer layers live in a temp dir OUTSIDE this monorepo with their own
// node_modules, in the layouts npm produces for a real brand: hoisted copies, and a
// framework-private nested copy exactly when the consumer declares a conflicting version.

const fs   = require('fs');
const path = require('path');

const FRAMEWORK_ROOT = path.resolve(__dirname, '..', '..', '..');
const { bundle } = require('../../../dist/vendor/devkit/bundle.js');
const { packageName } = require('../../../dist/vendor/devkit/load-forms.js');
const { createInProject } = require('../../../dist/vendor/devkit/test/in-project.js');
const { brandIn, clientsIn, BRAND_LAYOUTS, FORM_ENTRY } = require('../../../dist/vendor/devkit/test/brand-layouts.js');
const { endOf } = require('../../lib/_in-project.js');
const assert = require('node:assert/strict');
const { describe, test, steps, ownEnv, writeLinkedTree } = require('@omega.js/desktop/test');

// Framework-declared deps sampled by the first test: two bare CJS packages plus a
// subpath import, all of them real `dependencies` of @omega.js/desktop.
const SAMPLE = ['fs-jetpack', 'js-yaml', 'lodash/merge'];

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

// Build `src/entry.js` the way the desktop lane builds its main bundle, and return
// every input path the bundle pulled in (absolute, real).
async function compile({ projectRoot, frameworkRoot }) {
  const result = await bundle({
    frameworkRoot,
    entries: [path.join(projectRoot, 'src', 'entry.js')],
    outfile: path.join(projectRoot, 'dist', 'entry.bundle.js'),
    platform: 'node',
    format: 'cjs',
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
  // A real path (writeLinkedTree's), since the resolved module paths a bundler reports are real paths.
  const links = Object.fromEntries(specs.map((spec) => [packageName(spec), packageDirFor(spec, FRAMEWORK_ROOT)]));
  const root = writeLinkedTree({}, 'omega-desktop-framework-deps-', links);
  writePackage(root, 'consumer-app', '1.0.0');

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
  const root      = writeLinkedTree({}, 'omega-desktop-framework-deps-dupe-', { esbuild: packageDirFor('esbuild', FRAMEWORK_ROOT) });
  const consumerNm = path.join(root, 'node_modules');
  const frameworkRoot = path.join(consumerNm, '@omega.js', 'desktop');

  writePackage(root, 'consumer-app', '1.0.0', { dependencies: { 'dupe-pkg': '^1.0.0' } });

  writePackage(path.join(consumerNm, 'dupe-pkg'), 'dupe-pkg', '1.0.0');
  write(path.join(consumerNm, 'dupe-pkg', 'index.js'), 'module.exports = "CONSUMER_COPY";');
  write(path.join(consumerNm, 'dupe-pkg', 'sub.js'), 'module.exports = "CONSUMER_SUBPATH";');

  writePackage(path.join(consumerNm, 'shared-pkg'), 'shared-pkg', '1.0.0');
  write(path.join(consumerNm, 'shared-pkg', 'index.js'), 'module.exports = "SHARED_COPY";');

  writePackage(frameworkRoot, '@omega.js/desktop', '1.0.0', {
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

// An app outside this repo whose window has a form.
const APP = {
  'package.json': JSON.stringify({ name: 'brand-app', version: '1.0.0' }),
  'config/omega.json5': JSON.stringify({ brand: { id: 'brand', name: 'Brand' }, targets: { desktop: { type: 'desktop' } } }),
  'src/assets/js/components/main/index.js': FORM_ENTRY,
};
const NODE_ENTRY = "import { slugify } from '@omega.js/client/modules/slugify.js';\nconsole.log(slugify('A brand'));\n";

const appIn = (layout, files = {}) => brandIn(layout, { framework: FRAMEWORK_ROOT, files: { ...APP, ...files }, prefix: 'omega-desktop-brand-' });

// Run the framework's own bundle task over the app, as a development build has it run.
async function bundleApp({ root, framework }) {
  const env = ownEnv({ OMEGA_ENVIRONMENT: 'development', OMEGA_BUILD_MODE: undefined, OMEGA_BUILD_OUTPUT: undefined, OMEGA_IS_PUBLISH: undefined });
  const failure = await createInProject(path.join(framework, 'dist'))(root, endOf, 'gulp/tasks/bundle.js', { env });
  if (failure) throw failure;
}

describe('framework-deps: a window of a brand imports the form manager, and the build takes the framework\'s own client', () => {
  for (const [layout, named] of Object.entries(BRAND_LAYOUTS)) {
    test(`a brand ${named}`, async () => {
      const app = appIn(layout);

      await bundleApp(app);

      assert.deepStrictEqual(clientsIn([path.join(app.root, 'dist', 'assets', 'js', 'components', 'main.bundle.js')]), [app.client]);
    });
  }

  test('a linked brand\'s main and preload import a module of the client as well', async () => {
    const app = appIn('linked', { 'src/main.js': NODE_ENTRY, 'src/preload.js': NODE_ENTRY });

    await bundleApp(app);

    for (const name of ['main', 'preload']) {
      assert.deepStrictEqual(clientsIn([path.join(app.root, 'dist', `${name}.bundle.js`)]), [app.client], name);
    }
  });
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
    assert.ok(!built.includes('CONSUMER_COPY'), `expected ${JSON.stringify(built)} not to include ${JSON.stringify('CONSUMER_COPY')}`);
    assert.ok(!built.includes('CONSUMER_SUBPATH'), `expected ${JSON.stringify(built)} not to include ${JSON.stringify('CONSUMER_SUBPATH')}`);
    assert.strictEqual(bundledFrom(inputs, path.join(frameworkRoot, 'node_modules', 'dupe-pkg')), true);

    // …while a dep with no conflict keeps resolving to the single hoisted copy,
    // shared by the framework and the consumer alike.
    assert.strictEqual(bundledFrom(inputs, path.join(root, 'node_modules', 'shared-pkg')), true);
  }));
});
