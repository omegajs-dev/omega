// The desktop door's inApp in Node: each layer's frame is listed here with a stand-in
// for every helper the layer hands, so code at the top of `fn` that reaches the app
// fails in Node naming the helper, before any app starts.

const assert = require('node:assert/strict');
const { describe, test, inApp } = require('@omega.js/desktop/test');

// Each helper the Contract names per layer, with the options that pick the frame.
const HANDED = [
  ['main', {}, 'omega'],
  ['main', {}, 'scratchDir'],
  ['renderer', {}, 'page'],
  ['boot', {}, 'omega'],
  ['boot', {}, 'projectRoot'],
  ['boot', {}, 'appRoot'],
  ['boot', {}, 'frameworkDistRoot'],
  ['boot', {}, 'distSnapshotBefore'],
  ['boot', {}, 'require'],
  ['boot', { view: 'main' }, 'page'],
];

describe('desktop inApp listing', () => {
  for (const [layer, options, helper] of HANDED) {
    const frame = options.view ? `${layer} with view` : layer;
    test(`on ${frame}, a read of ${helper} at the top of fn fails in Node naming it`, () => {
      // A call reads the helper, any other use a property of it.
      const touch = (handed) => (helper === 'require' ? handed.require('electron') : handed[helper].anything);
      assert.throws(() => inApp(layer, options, (handed) => { touch(handed); }), {
        message: `${helper} is reachable only inside a case`,
      });
    });
  }

  test('boot hands page only with a view, and with a view none of its main-process helpers', () => {
    const handedTo = (options) => {
      let names = null;
      // fn throws once it has looked, so no app starts.
      assert.throws(() => inApp('boot', options, (handed) => {
        names = ['page', 'omega', 'require'].filter((name) => handed[name] !== undefined);
        throw new Error('listed');
      }), { message: 'listed' });
      return names;
    };

    assert.deepEqual(handedTo({ view: 'main' }), ['page']);
    assert.deepEqual(handedTo({}), ['omega', 'require']);
  });
});
