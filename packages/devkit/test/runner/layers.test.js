/**
 * The layer registry: every framework's rows, in run order, and the default
 * row a suite with no `layer` runs on.
 */
const { describe, test, expect } = require('@omega.js/devkit/test');
const { LAYERS, layersFor, defaultLayer, needsDriver } = require('../../src/test/layers.js');

const rowNames = (framework) => layersFor(framework).map((row) => row.name);

describe('layers registry', () => {
  test('case-34 layersFor names every framework row in run order', () => {
    expect(rowNames('desktop')).toStrictEqual(['build', 'main', 'renderer', 'boot']);
    expect(rowNames('extension')).toStrictEqual(['build', 'background', 'view', 'boot']);
    expect(rowNames('web')).toStrictEqual(['build']);
    expect(rowNames('backend')).toStrictEqual(['emulator']);
    expect(rowNames('node')).toStrictEqual(['node']);
  });

  test('case-35 layersFor throws naming an unknown framework', () => {
    expect(() => layersFor('nope')).toThrow('nope');
  });

  test('case-36 defaultLayer is each framework first row', () => {
    expect(defaultLayer('desktop')).toBe('build');
    expect(defaultLayer('extension')).toBe('build');
    expect(defaultLayer('web')).toBe('build');
    expect(defaultLayer('backend')).toBe('emulator');
    expect(defaultLayer('node')).toBe('node');
  });

  test('no framework defaults to the boot row, so a view on a suite with no layer is refused at normalize time', () => {
    for (const framework of Object.keys(LAYERS)) {
      expect(defaultLayer(framework), framework).not.toBe('boot');
    }
  });

  test('case-155 the extension boot row is an app row with the extension and page extras, and needs a driver', () => {
    const boot = LAYERS.extension.find((row) => row.name === 'boot');
    expect(boot).toHaveProperty('kind', 'app');
    expect(boot.extras).toStrictEqual(['extension', 'page']);
    expect(needsDriver(boot)).toBe(true);
  });
});
