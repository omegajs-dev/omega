/**
 * framework-deps: the ONE reader of a framework's declared dependency set
 * and the matcher every bundler hook is built from, then `bundle()`'s hook meeting
 * a package whose `browser` map turns one of those names off. Each framework pins
 * the hook in its own lane (packages/web/test/bundle/framework-deps.test.js).
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp, writeLinkedTree } = require('@omega.js/devkit/test');
const path = require('node:path');
const fs = require('node:fs');

const { frameworkDependencyNames, frameworkDepsPattern } = require('../../src/framework-deps.js');
const { bundle } = require('../../src/bundle.js');

// Builds a page importing `fetcher`, whose `browser` map turns the Node-only
// `disk` off and leaves `shared` alone. The framework declares both, and the
// consumer holds a copy of its own of each, so the output names who won.
async function buildFetcher(platform) {
  const root = writeLinkedTree({
    'framework/package.json': JSON.stringify({ name: '@omega.js/fake', dependencies: { disk: '1.0.0', shared: '1.0.0' } }),
    'framework/node_modules/disk/index.js': 'require("path"); module.exports = "FRAMEWORK_DISK";',
    'framework/node_modules/shared/index.js': 'module.exports = "FRAMEWORK_SHARED";',
    'consumer/entry.js': 'import { load } from "fetcher"; load();',
    'consumer/node_modules/disk/index.js': 'require("path"); module.exports = "CONSUMER_DISK";',
    'consumer/node_modules/shared/index.js': 'module.exports = "CONSUMER_SHARED";',
    'consumer/node_modules/fetcher/package.json': JSON.stringify({ name: 'fetcher', main: 'dist/index.mjs', browser: { disk: false } }),
    'consumer/node_modules/fetcher/dist/index.mjs': 'import shared from "shared"; export const load = async () => console.log(shared, await import("disk"));',
  }, 'omega-framework-deps-browser-', { esbuild: path.dirname(require.resolve('esbuild/package.json')) });
  const outfile = path.join(root, 'out', 'entry.js');

  await bundle({
    frameworkRoot: path.join(root, 'framework'),
    entries: [path.join(root, 'consumer', 'entry.js')],
    outfile,
    platform,
    format: platform === 'node' ? 'cjs' : 'esm',
    dev: true,
  });
  return fs.readFileSync(outfile, 'utf8');
}

// A framework package root carrying the given manifest.
function makeFramework(manifest) {
  const dir = mkTmp('omega-framework-deps-');
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: '@omega.js/fake', ...manifest }));
  return dir;
}

describe('framework-deps', () => {
  test('the declared set IS the list, the omega client with the rest: a private omega package stands under devDependencies, never counted', () => {
    const dir = makeFramework({
      dependencies: { 'chart.js': '^4.5.1', 'fs-jetpack': '^5.1.0', '@omega.js/client': '^0.1.0' },
      devDependencies: { webpack: '^5.0.0', '@omega.js/config': '*' },
    });

    const names = frameworkDependencyNames(dir);

    assert.deepStrictEqual(names, ['chart.js', 'fs-jetpack', '@omega.js/client']);
    assert.ok(frameworkDepsPattern(names).test('@omega.js/client/modules/form-manager.js'), 'a module of the client is the client');
    assert.ok(!frameworkDepsPattern(names).test('@omega.js/client-extras'), 'a longer name is another package');
  });

  test('a package declaring no dependencies yields no names', () => {
    const dir = makeFramework({});

    assert.deepStrictEqual(frameworkDependencyNames(dir), []);
  });

  test('the matcher takes the bare specifier and its subpaths, and nothing else', () => {
    const pattern = frameworkDepsPattern(['chart.js', '@popperjs/core']);

    assert.ok(pattern.test('chart.js'), 'the bare specifier');
    assert.ok(pattern.test('chart.js/auto'), 'a subpath');
    assert.ok(pattern.test('@popperjs/core/lib/popper.js'), 'a scoped subpath');
    assert.ok(!pattern.test('chart.js-extras'), 'a longer name that merely starts the same');
    // The `.` is escaped — a regex-naive matcher would take `chartxjs` here.
    assert.ok(!pattern.test('chartxjs'), 'the dot is a literal, not a wildcard');
    assert.ok(!pattern.test('lodash'), 'an undeclared name');
  });

  // esbuild builds for a browser when no platform is named, so both spellings are one rule.
  for (const platform of ['browser', undefined]) {
    test(`a browser build (platform ${platform}) keeps out what the importing package's \`browser\` map turns off, and the framework's copy wins the rest`, async () => {
      const out = await buildFetcher(platform);

      assert.doesNotMatch(out, /_DISK/, 'neither copy of the turned-off dependency is in the bundle');
      assert.match(out, /FRAMEWORK_SHARED/, "an import the map does not name takes the framework's copy");
      assert.doesNotMatch(out, /CONSUMER_SHARED/, "the consumer's copy is not used");
    });
  }

  test("a Node build ignores the `browser` map: the framework's copy wins for every declared name", async () => {
    const out = await buildFetcher('node');

    assert.match(out, /FRAMEWORK_DISK/);
    assert.match(out, /FRAMEWORK_SHARED/);
    assert.doesNotMatch(out, /CONSUMER_/);
  });
});
