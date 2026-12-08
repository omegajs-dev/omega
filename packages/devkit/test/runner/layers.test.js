/**
 * The layer registry: every framework's rows, in run order, and the default
 * row a suite with no `layer` runs on.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const { LAYERS, layersFor, defaultLayer, needsDriver } = require('../../src/test/layers.js');

const rowNames = (framework) => layersFor(framework).map((row) => row.name);

describe('layers registry', () => {
  test('case-34 layersFor names every framework row in run order', () => {
    assert.deepStrictEqual(rowNames('desktop'), ['build', 'main', 'renderer', 'boot']);
    assert.deepStrictEqual(rowNames('extension'), ['build', 'background', 'view', 'boot']);
    assert.deepStrictEqual(rowNames('web'), ['build']);
    assert.deepStrictEqual(rowNames('backend'), ['emulator']);
    assert.deepStrictEqual(rowNames('node'), ['node']);
  });

  test('case-35 layersFor throws naming an unknown framework', () => {
    assert.throws(() => layersFor('nope'), { message: /nope/ });
  });

  test('case-36 defaultLayer is each framework first row', () => {
    assert.strictEqual(defaultLayer('desktop'), 'build');
    assert.strictEqual(defaultLayer('extension'), 'build');
    assert.strictEqual(defaultLayer('web'), 'build');
    assert.strictEqual(defaultLayer('backend'), 'emulator');
    assert.strictEqual(defaultLayer('node'), 'node');
  });

  test('no framework defaults to the boot row, so a view on a suite with no layer is refused at normalize time', () => {
    for (const framework of Object.keys(LAYERS)) {
      assert.notStrictEqual(defaultLayer(framework), 'boot', framework);
    }
  });

  test('case-155 the extension boot row is an app row with the extension and page extras, and needs a driver', () => {
    const boot = LAYERS.extension.find((row) => row.name === 'boot');
    assert.strictEqual(boot.kind, 'app');
    assert.deepStrictEqual(boot.extras, ['extension', 'page']);
    assert.strictEqual(needsDriver(boot), true);
  });
});
