// The harness hand-off: the helpers one in-app call is handed, in the process its
// payload runs in and as text for a page, each refusing by name a helper the
// harness cannot hand there.

const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const { handedValues, handedText } = require('@omega.js/devkit/test/handed');

describe('the harness hand-off', () => {
  test('hands the helpers a spec names, and refuses one the harness cannot hand there by name', () => {
    const values = { omega: { booted: true }, appRoot: '/app' };

    assert.deepEqual(handedValues(values, ['appRoot']), { appRoot: '/app' });
    assert.equal(handedText(['page']), '{ page: window }');
    assert.throws(() => handedValues(values, ['page']), { message: 'the harness hands no "page" in the main process: it hands omega, appRoot there' });
    assert.throws(() => handedText(['omega']), { message: 'the harness hands no "omega" in a page: it hands page there' });
  });
});
