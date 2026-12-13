// Build-layer test for lib/logger-lite.js: verifies the runtime identity tag
// [@omega.js/extension:name] (no timestamp: devtools stamps runtime lines)
// and the five method surface (log/error/warn/info/debug).

const path = require('path');

const Logger = require(path.join(__dirname, '..', '..', '..', 'dist', 'lib', 'logger-lite.js'));
const assert = require('node:assert/strict');
const { describe, test, steps, captureConsole } = require('@omega.js/extension/test');

describe('lib/logger-lite: identity tag prefix + five-method surface', () => {
  const step = steps();

  test('constructor stores name', step(() => {
    const log = new Logger('my-component');
    assert.strictEqual(log.name, 'my-component');
  }));

  test('log() prefixes with [@omega.js/extension:name] and no timestamp', step((t) => {
    const log = new Logger('feature-x');
    const captured = captureConsole(t, ['log'], { raw: true }).log;
    log.log('hello', 'world');
    assert.strictEqual(captured.length, 1);
    const [prefix, ...rest] = captured[0];
    assert.strictEqual(prefix, '[@omega.js/extension:feature-x]');
    assert.deepStrictEqual(rest, ['hello', 'world']);
  }));

  test('exposes log/error/warn/info/debug', step(() => {
    const log = new Logger('s');
    for (const m of ['log', 'error', 'warn', 'info', 'debug']) {
      assert.strictEqual(typeof log[m], 'function');
    }
  }));

  test('error() routes through console.error', step((t) => {
    const log = new Logger('err-comp');
    const captured = captureConsole(t, ['error'], { raw: true }).error;
    log.error('boom');
    assert.strictEqual(captured.length, 1);
    assert.strictEqual(captured[0][0], '[@omega.js/extension:err-comp]');
    assert.strictEqual(captured[0][1], 'boom');
  }));
});
