// The harness's service worker on a normal run reaches no host but this
// machine, as every Chrome of the run does; an extended run's reaches out, so
// the case skips there.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/extension/test');

describe('background SW: no outside host on a normal run', { skip: process.env.TEST_EXTENDED_MODE ? 'extended mode reaches real hosts' : false }, () => {
  inApp('background', ({ test }) => {
    test('a fetch of an outside host rejects as a network error', async () => {
      try {
        const response = await fetch('https://example.com', { cache: 'no-store' });
        return { resolved: response.status };
      } catch (error) {
        return { rejected: error.name };
      }
    }, (value) => assert.deepStrictEqual(value, { rejected: 'TypeError' }));
  });
});
