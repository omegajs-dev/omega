// src/runtime-logger.js is the one factory behind every browser-side log line:
// `[<package>:<module>]`, then the arguments, with no timestamp of its own.

const assert = require('node:assert/strict');
const { describe, test, captureConsole } = require('@omega.js/devkit/test');

const { runtimeLogger } = require('@omega.js/config/runtime-logger');

const METHODS = ['log', 'info', 'warn', 'error', 'debug'];

describe('runtime-logger', () => {
  test('a line is the tag and then the arguments as they were passed, with no timestamp', (t) => {
    const { log } = captureConsole(t, ['log'], { raw: true });
    runtimeLogger('@omega.js/x')('push').log('a', { b: 1 });

    assert.deepStrictEqual(log, [['[@omega.js/x:push]', 'a', { b: 1 }]]);
  });

  test('a module of two segments rides the tag as written', (t) => {
    const { log } = captureConsole(t, ['log'], { raw: true });
    runtimeLogger('@omega.js/x')('push:sync').log('a');

    assert.deepStrictEqual(log, [['[@omega.js/x:push:sync]', 'a']]);
  });

  test('each of the five methods reaches its own console method', (t) => {
    const calls = captureConsole(t, METHODS, { raw: true });
    const logger = runtimeLogger('@omega.js/x')('push');
    for (const method of METHODS) logger[method](`by ${method}`);

    assert.deepStrictEqual(calls, {
      log: [['[@omega.js/x:push]', 'by log']],
      info: [['[@omega.js/x:push]', 'by info']],
      warn: [['[@omega.js/x:push]', 'by warn']],
      error: [['[@omega.js/x:push]', 'by error']],
      debug: [['[@omega.js/x:push]', 'by debug']],
    });
  });

  test('a logger already made calls the console method swapped in after it', (t) => {
    const logger = runtimeLogger('@omega.js/x')('push');
    const { warn } = captureConsole(t, ['warn'], { raw: true });
    logger.warn('late');

    assert.deepStrictEqual(warn, [['[@omega.js/x:push]', 'late']]);
  });

  test('a logger carries its tag as text', () => {
    assert.strictEqual(runtimeLogger('@omega.js/x')('push').tag, '[@omega.js/x:push]');
  });
});
