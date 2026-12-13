// The `%%%key%%%` substitution, extension bundle lane: consumer and framework
// browser code writes build-time tokens (`%%%version%%%`, `%%%brand.name%%%`) and
// the bundle task fills the emitted files with the project's own facts. What that
// has to survive is MINIFICATION: a production bundle is minified first, and a
// mangled token would be an unreplaced marker shipped to a store.

const fs = require('fs');
const path = require('path');

const FRAMEWORK_ROOT = path.join(__dirname, '..', '..', '..');
const { bundle } = require('../../../dist/vendor/devkit/bundle.js');
const task = require(path.join(FRAMEWORK_ROOT, 'dist', 'gulp', 'tasks', 'bundle.js'));
const assert = require('node:assert/strict');
const { describe, test, steps, mkTmp } = require('@omega.js/extension/test');

const FIXTURE = [
  "export const stamp = 'v%%%version%%% of %%%brand.name%%%';",
  "export const spaced = '%%% environment %%%';",
  'globalThis.probe = { stamp, spaced };',
  '',
].join('\n');

// Bundle the fixture the way the extension lane bundles a component entry: a
// PRODUCTION build, so the tokens go through esbuild's minifier before the
// substitution runs.
async function buildFixture() {
  const dir = mkTmp('omega-extension-template-');
  fs.writeFileSync(path.join(dir, 'entry.js'), FIXTURE);
  const outfile = path.join(dir, 'dist', 'entry.bundle.js');

  await bundle({
    frameworkRoot: FRAMEWORK_ROOT,
    entries: [path.join(dir, 'entry.js')],
    outfile,
    platform: 'browser',
    format: 'iife',
    dev: false,
  });

  return { dir, outfile };
}

describe('template-replace: the bundle lane fills %%%key%%% tokens in the emitted bundles', () => {
  const step = steps();

  test('tokens survive minification and are filled with the project facts', step(async () => {
    const { dir, outfile } = await buildFixture();

    try {
      const minified = fs.readFileSync(outfile, 'utf8');
      assert.ok(minified.includes('%%%version%%%'), `expected ${JSON.stringify(minified)} to include ${JSON.stringify('%%%version%%%')}`);

      task.substituteTemplates([outfile], {
        version: '9.9.9',
        brand: { name: 'Fixture Brand' },
        environment: 'production',
      });

      const after = fs.readFileSync(outfile, 'utf8');
      assert.ok(after.includes('v9.9.9 of Fixture Brand'), `expected ${JSON.stringify(after)} to include ${JSON.stringify('v9.9.9 of Fixture Brand')}`);
      assert.ok(after.includes('production'), `expected ${JSON.stringify(after)} to include ${JSON.stringify('production')}`);
      assert.strictEqual(after.includes('%%%'), false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }));

  test('a token nothing answers is left intact rather than emptied', step(async () => {
    const dir = mkTmp('omega-extension-template-miss-');
    const file = path.join(dir, 'entry.bundle.js');
    fs.writeFileSync(file, "var a = '%%%version%%%';\nvar b = '%%%nothingAnswersThis%%%';\n");

    try {
      task.substituteTemplates([file], { version: '1.0.0' });

      const after = fs.readFileSync(file, 'utf8');
      assert.ok(after.includes("var a = '1.0.0';"), `expected ${JSON.stringify(after)} to include ${JSON.stringify("var a = '1.0.0';")}`);
      assert.ok(after.includes('%%%nothingAnswersThis%%%'), `expected ${JSON.stringify(after)} to include ${JSON.stringify('%%%nothingAnswersThis%%%')}`);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }));

  // The keys the build promises consumer code (docs/extension/build-system.md);
  // no `webManagerConfiguration`, a second copy of the client runtime blob:
  // the snapshot the contexts read is the one bundle.js bakes.
  test('the replacement set carries the keys the build promises', step(() => {
    const options = task.getTemplateReplaceOptions();

    assert.ok(options != null && 'environment' in Object(options));
    assert.ok(options != null && 'version' in Object(options));
    assert.strictEqual(typeof options.liveReloadPort, 'number');
    assert.strictEqual(typeof options.firebaseVersion, 'string');
    assert.strictEqual(options.webManagerConfiguration, undefined);
  }));
});
