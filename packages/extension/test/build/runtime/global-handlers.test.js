// setupGlobalHandlers() is called BARE at top level (before the instance exists)
// so MV3 registers the SW listeners before any async work; in an ES module `this`
// is undefined there, so NOTHING inside its body may touch `this`. background.js
// cannot be imported by node, so this pins the SOURCE, like cache-warming.test.js.

const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const { describe, test, steps } = require('@omega.js/extension/test');

const SOURCE = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'dist', 'background.js'), 'utf8');

// The body of `function setupGlobalHandlers() { … }`, by brace matching.
function globalHandlersBody() {
  const start = SOURCE.indexOf('function setupGlobalHandlers() {');
  if (start === -1) { return null; }
  let depth = 0;
  for (let i = SOURCE.indexOf('{', start); i < SOURCE.length; i++) {
    if (SOURCE[i] === '{') { depth++; }
    if (SOURCE[i] === '}') {
      depth--;
      if (depth === 0) { return SOURCE.slice(start, i + 1); }
    }
  }
  return null;
}

describe('background.js setupGlobalHandlers: no `this` in a bare-called function', () => {
  const step = steps();

  test('it is called bare at top level, before the Omega class and its instance', step(() => {
    assert.match(SOURCE, /^setupGlobalHandlers\(\);$/m);
    assert.ok(SOURCE.indexOf('class Omega extends BaseOmega') > (-1));
    assert.ok(SOURCE.indexOf('setupGlobalHandlers();') < SOURCE.indexOf('class Omega extends BaseOmega'));
    assert.ok(SOURCE.indexOf('setupGlobalHandlers();') < SOURCE.indexOf('const omega = new Omega();'));
  }));

  test('its body never references `this`: every listener there would throw', step(() => {
    const body = globalHandlersBody();
    assert.strictEqual(typeof body, 'string');
    const offenders = (body.match(/\bthis\s*[.[]/g) || []);
    assert.strictEqual(offenders.length, 0);
  }));

  test('the install listener logs through the module-level installLogger', step(() => {
    // Module scope, not an instance property
    assert.match(SOURCE, /^const installLogger = new LoggerLite\('install'\);$/m);
    assert.strictEqual(/this\.installLogger/.test(SOURCE), false);

    const body = globalHandlersBody();
    // Both fresh-install lines, and the tab open they guard
    assert.match(body, /installLogger\.log\('No website configured, skipping install page'\)/);
    assert.match(body, /installLogger\.log\('Opening install page:', installedUrl\)/);
    assert.match(body, /extension\.tabs\.create\(\{ url: installedUrl \}\)/);
  }));
});
