/**
 * The emulator ready deadline ([#332](https://github.com/Omega-JS-Stack/omega/issues/332)):
 * a real boot can take past 60s when the port sweep stalls (lsof against a
 * network mount), so the cap is env-tunable with a default that absorbs a slow
 * boot. A junk value fails loudly instead of silently racing an unknown
 * deadline (the #211 junk-multiplier precedent).
 */

const EmulatorCommand = require('../../dist/cli/commands/emulator.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

describe('Emulator ready deadline — env-tunable, junk fails loudly (#332)', () => {
  test('ready-timeout-defaults-high-enough-to-absorb-a-slow-port-sweep', async () => {
    assert.strictEqual(EmulatorCommand.resolveReadyTimeout(undefined), 180000, 'no override reads the default');
    assert.strictEqual(EmulatorCommand.resolveReadyTimeout(''), 180000, 'an empty override reads the default');
  });

  test('ready-timeout-env-override-is-respected-in-ms', async () => {
    assert.strictEqual(EmulatorCommand.resolveReadyTimeout('240000'), 240000, 'a numeric override wins');
  });

  test('a-junk-override-fails-loudly-instead-of-racing-an-unknown-deadline', async () => {
    for (const junk of ['soon', '-5', '0', 'NaN']) {
      let threw = null;
      try {
        EmulatorCommand.resolveReadyTimeout(junk);
      } catch (error) {
        threw = error;
      }
      assert.ok(threw, `"${junk}" must throw instead of racing an unknown deadline`);
      assert.match(threw.message, /OMEGA_EMULATOR_READY_TIMEOUT/, 'the error names the knob');
    }
  });
});
