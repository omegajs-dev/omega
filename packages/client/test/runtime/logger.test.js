/**
 * The client's logger is the one runtime factory bound to the client's own name.
 * The tag's shape and the five methods are the factory's own suite, in config.
 */
const assert = require('node:assert/strict');
const { describe, test, captureConsole } = require('../lib/door.js');

describe('logger', () => {
  test('Logger Module > a module of the client logs under [@omega.js/client:<module>]', async (t) => {
    const { createLogger } = await import('../../src/modules/logger.js');
    const { log } = captureConsole(t, ['log'], { raw: true });
    createLogger('push').log('Subscribed');

    assert.deepStrictEqual(log, [['[@omega.js/client:push]', 'Subscribed']]);
  });
});
