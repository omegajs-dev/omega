/**
 * Test: `omega dev` (the target's `start` script) dispatches the backend's dev
 * loop, the full emulator suite, on `dev`, `start` and `--dev`; `serve` stays the
 * backend's own verb; and it runs the target checks before any boot.
 * Run (from packages/backend): npm test -- test/commands/dev.test.js
 */
const fs = require('fs');
const path = require('path');

const { COMMANDS, matchCommand } = require('../../dist/cli/command-table.js');
const EmulatorCommand = require('../../dist/cli/commands/emulator.js');
const DevCommand = require('../../dist/cli/commands/dev.js');
const attachLogFile = require('../../dist/cli/utils/attach-log-file.js');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv } = require('@omega.js/backend/test');
const package = require('../../package.json');

/** The command a token dispatches to: the table's first match, the dispatcher's own rule. */
const dispatched = (token) => COMMANDS.find((command) => matchCommand(command, { [token]: true }));

/**
 * Run `omega dev` on a bare target root (a manifest, no firebase.json) and say
 * how far it got. A run that reaches the boot line stops there, so a red run
 * never spawns an emulator.
 */
async function runDev(t, config, main = {}) {
  const tempDir = mkTmp('omega-dev-checks-');
  fs.writeFileSync(path.join(tempDir, 'package.json'), JSON.stringify({ name: 'dev-checks-backend', version: '0.0.1', dependencies: { '@omega.js/backend': '*', ...package.peerDependencies } }));
  fs.mkdirSync(path.join(tempDir, 'config'));
  fs.writeFileSync(path.join(tempDir, 'config', 'omega.json5'), `${config}\n`);
  const env = ownEnv({ OMEGA_HOME: mkTmp('omega-dev-checks-home-') });
  const command = new DevCommand({ firebaseProjectPath: tempDir, default: {}, argv: { _: [] }, options: {}, env, ...main });

  const output = [];
  const restoreTee = attachLogFile.mark();
  t.mock.method(console, 'log', (...args) => {
    const line = args.join(' ');
    output.push(line);
    if (line.includes('Starting Firebase emulator')) throw new Error('reached the emulator boot');
  });

  let error = null;
  try {
    await command.execute();
  } catch (e) {
    error = e;
  } finally {
    t.mock.restoreAll();
    restoreTee();
  }

  return { error, scaffolded: fs.existsSync(path.join(tempDir, 'firebase.json')), text: output.join('\n') };
}

describe('The dev verb runs the emulator suite, and serve stays its own verb', () => {
  test('dev-and-its-aliases-dispatch-to-dev', async () => {
    for (const token of ['dev', 'start', '--dev']) {
      assert.strictEqual(dispatched(token)?.name, 'dev', `\`omega ${token}\` resolves to dev`);
    }
    assert.strictEqual(dispatched('serve')?.name, 'serve', '`omega serve` is the backend\'s own verb, never dev');
    assert.strictEqual(dispatched('emulator')?.name, 'emulator', '`emulator` stays a verb');
  });

  test('dev-is-the-emulator-command', async () => {
    assert.strictEqual(DevCommand.prototype instanceof EmulatorCommand, true, 'dev boots what `omega emulator` boots');
  });

  test('dev-scaffolds-then-refuses-a-secret-shaped-config-before-any-boot', async (t) => {
    const { error, scaffolded, text } = await runDev(t, '{ payment: { secretKey: "sk_test_x" } }');

    assert.match(error?.message, /Secret-shaped keys/, 'the config load refuses the secret-shaped key');
    assert.strictEqual(scaffolded, true, 'the scaffold wrote firebase.json before the refusal');
    assert.strictEqual(text.includes('Starting Firebase emulator'), false, 'no emulator boot line');
  });

  test('dev-runs-the-target-checks-before-any-boot', async (t) => {
    // Every check reports through `main.test`, so the first one to report ends the run
    const { error, text } = await runDev(t, '{ brand: { id: "dev-checks" } }', {
      test: async () => { throw new Error('reached the target checks'); },
    });

    assert.strictEqual(error?.message, 'reached the target checks', 'the checks run');
    assert.strictEqual(text.includes('Starting Firebase emulator'), false, 'no emulator boot line');
  });
});
