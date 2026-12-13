/**
 * `assertStubsLoaded` against real files: a stub patched onto a module the verb
 * requires itself passes, and one on a second copy of that module, or on an
 * object no file loaded, fails naming where it sits, before any verb runs.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/devkit/test');

const { assertStubsLoaded } = require('../../../src/test/stubs-loaded.js');

/**
 * A verb file requiring `./step.js`, and a second copy of that step it never loads.
 * @returns {{ verb: string, step: string, copy: string }} The three absolute paths.
 */
function stageVerb() {
  const root = mkTmp('omega-stubs-loaded-');
  const verb = path.join(root, 'verb.js');
  const step = path.join(root, 'step.js');
  const copy = path.join(root, 'copy', 'step.js');

  fs.mkdirSync(path.dirname(copy));
  fs.writeFileSync(step, 'module.exports = { run: () => "real" };\n');
  fs.writeFileSync(copy, 'module.exports = { run: () => "real" };\n');
  fs.writeFileSync(verb, "const { run } = require('./step.js');\nmodule.exports = () => run();\n");

  return { verb, step, copy };
}

describe('assertStubsLoaded', () => {
  test('a stub on a module the verb requires passes, and the verb is not loaded by the check', () => {
    const { verb, step } = stageVerb();

    assertStubsLoaded(verb, [require(step)]);
    assert.strictEqual(require.cache[verb], undefined, 'the check reads the verb file and never runs it');
  });

  test('a stub on a second copy of the module fails, naming the copy and the verb', () => {
    const { verb, copy } = stageVerb();
    const second = require(copy);

    assert.throws(() => assertStubsLoaded(verb, [second]), (error) => {
      assert.ok(error.message.includes(copy), `expected ${JSON.stringify(error.message)} to include ${JSON.stringify(copy)}`);
      assert.ok(error.message.includes(verb), `expected ${JSON.stringify(error.message)} to include ${JSON.stringify(verb)}`);
      return true;
    });
  });

  test('a stub on an object no file loaded fails by name', () => {
    const { verb } = stageVerb();

    assert.throws(() => assertStubsLoaded(verb, [{ run: () => 'loose' }]), { message: /an object no file loaded/ });
  });
});
