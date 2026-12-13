// Unit tests for src/logger.js — timestamped, tag-scoped console logger.

const assert = require('node:assert/strict');
const { describe, test, withEnv, captureConsole } = require('@omega.js/devkit/test');
require('../lib/_sweep-temp.js');
const path = require('node:path');
const chalk = require('chalk').default;
const jetpack = require('fs-jetpack');
const Logger = require('../../src/logger');
const { stripAnsi } = require('../../src/attach-log-file');

// The line the console[method] call fn makes printed, colors stripped; the case <t> captures it.
function printed(t, method, fn) {
  const lines = captureConsole(t, [method]);
  fn();
  return stripAnsi(lines.at(-1));
}

describe('logger', () => {
  test('exposes log/error/warn/info methods and chalk as .format', () => {
    const logger = new Logger('unit');
    ['log', 'error', 'warn', 'info'].forEach((method) => {
      assert.strictEqual(typeof logger[method], 'function');
    });
    assert.strictEqual(logger.format, chalk);
  });

  test('log() prints [HH:MM:SS] [@omega.js/<package>:name] message via console.log', (t) => {
    const logger = new Logger('my-scope');
    const line = printed(t, 'log', () => logger.log('hello there'));
    // Constructed from this file, so the package segment is devkit's own name.
    assert.match(line, /^\[\d{2}:\d{2}:\d{2}\] \[@omega\.js\/devkit:my-scope\] /);
    assert.match(line, /hello there/);
  });

  test('the package segment comes from the CONSTRUCTING file\'s nearest package.json', (t) => {
    const root = path.join(__dirname, '..', '..', '.temp', `logger-${process.pid}`);
    const dir = jetpack.dir(path.join(root, 'nested', 'deep')).cwd();
    jetpack.write(path.join(root, 'package.json'), { name: '@omega.js/pretend' });
    jetpack.write(path.join(dir, 'construct.js'), [
      `const Logger = require(${JSON.stringify(require.resolve('../../src/logger'))});`,
      "module.exports = () => new Logger('watcher');",
    ].join('\n'));

    const logger = require(path.join(dir, 'construct.js'))();
    const line = printed(t, 'log', () => logger.log('from a pretend package'));
    assert.match(line, /^\[\d{2}:\d{2}:\d{2}\] \[@omega\.js\/pretend:watcher\] /);

    jetpack.remove(root);
  });

  test('derivation failure falls back to the devkit package segment', (t) => {
    // No usable stack → no constructing file to walk up from.
    const originalLimit = Error.stackTraceLimit;
    Error.stackTraceLimit = 0;
    const capture = t.mock.method(Error, 'captureStackTrace', () => {});
    let logger;
    try {
      logger = new Logger('orphan');
    } finally {
      capture.mock.restore();
      Error.stackTraceLimit = originalLimit;
    }
    const line = printed(t, 'log', () => logger.log('still logs'));
    assert.match(line, /^\[\d{2}:\d{2}:\d{2}\] \[@omega\.js\/devkit:orphan\] /);
    assert.match(line, /still logs/);
  });

  test('error() renders Error instances as their stack', (t) => {
    const logger = new Logger('boom-scope');
    const line = printed(t, 'error', () => logger.error(new Error('boom')));
    assert.match(line, /Error: boom/);
    assert.match(line, /at /); // stack frames present
  });

  test('non-string, non-Error args pass through untouched', (t) => {
    const logger = new Logger('obj-scope');
    const payload = { a: 1 };
    const log = t.mock.method(console, 'log', () => {});
    logger.log(payload, 42);
    const captured = log.mock.calls[0].arguments;
    assert.strictEqual(captured[1], payload);
    assert.strictEqual(captured[2], 42);
  });

  test('debug() prints only while OMEGA_DEBUG is set, read live per line', (t) => {
    const logger = new Logger('debug-scope');

    const lines = captureConsole(t, ['debug']);
    withEnv({ OMEGA_DEBUG: undefined }, () => logger.debug('hidden'));
    withEnv({ OMEGA_DEBUG: '0' }, () => logger.debug('shown'));

    assert.strictEqual(lines.length, 1);
    assert.match(stripAnsi(lines[0]), /^\[\d{2}:\d{2}:\d{2}\] \[@omega\.js\/devkit:debug-scope\] shown$/);
  });
});
