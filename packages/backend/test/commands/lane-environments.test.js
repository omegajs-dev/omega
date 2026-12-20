/**
 * Test: every local lane NAMES the environment it stages for. dist/.env is
 * composed for ONE environment, and only the lane knows which: an
 * emulator/serve/mcp boot is `development`, `omega test`'s auto-start `testing`,
 * a build or a deploy `production`. Left to the SHELL's incidental signal, a CI
 * shell could stage production credentials into a local run. Each lane is driven
 * for real up to its staging call and stopped there: nothing boots.
 *
 * Run (from packages/backend): npm test -- test/commands/lane-environments.test.js
 */
const fs = require('fs');
const path = require('path');
const jetpack = require('fs-jetpack');

const BuildCommand = require('../../dist/cli/commands/build.js');
const EmulatorCommand = require('../../dist/cli/commands/emulator.js');
const ServeCommand = require('../../dist/cli/commands/serve.js');
const McpCommand = require('../../dist/cli/commands/mcp.js');
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/backend/test');
const { signalEnv } = require('../lib/_signal-env.js');

// Thrown from the LAST staging seam a lane calls: the boot stops there, so no
// port is bound, no child spawns, and no server listens.
class StagedHere extends Error {}

/** A throwaway backend target root whose emulator ports are nowhere near the classic map. */
function makeProject() {
  const projectDir = fs.realpathSync(mkTmp('omega-lane-env-'));
  const base = 49000 + Math.floor(Math.random() * 8000);
  const names = ['auth', 'functions', 'firestore', 'database', 'hosting', 'storage', 'pubsub', 'ui'];
  const emulators = Object.fromEntries(names.map((name, index) => [name, { port: base + index }]));

  jetpack.write(path.join(projectDir, 'firebase.json'), JSON.stringify({ emulators }, null, 2));

  return { projectDir, cleanup: () => jetpack.remove(projectDir) };
}

/**
 * A custom-mode backend target whose brand root states one key per environment. The brand
 * has no url, so a persona seeding ends once it has read its env and config.
 */
function makeBrandTarget() {
  const root = fs.realpathSync(mkTmp('omega-lane-brand-'));
  const projectDir = path.join(root, 'targets', 'backend');

  jetpack.write(path.join(root, 'config', 'omega.json5'), JSON.stringify({
    brand: { id: 'fixture', name: 'Fixture Brand' },
    targets: { backend: { type: 'backend', projectType: 'custom' } },
  }));
  for (const environment of ['development', 'testing', 'production']) {
    jetpack.write(path.join(root, `.env.${environment}`), `BRAND_PROBE="${environment}"\n`);
  }
  jetpack.write(path.join(projectDir, 'package.json'), JSON.stringify({ name: 'fixture-backend', version: '0.0.0' }));
  jetpack.write(path.join(projectDir, 'src', 'index.js'), '// fixture backend entry\n');

  return projectDir;
}

/** Run a lane until its sentinel; anything else propagates. */
async function untilStaged(run) {
  try {
    await run();
  } catch (error) {
    if (!(error instanceof StagedHere)) throw error;
  }
}

/**
 * Record the environment a command's two staging seams are handed; the watch seam stops the lane.
 * That key alone: the options may carry `env`, and a failed compare would print the shell's values.
 */
function captureStaging(command) {
  const staged = [];

  command.log = () => {};
  command.logWarning = () => {};
  command.ensureStaged = ({ environment }) => { staged.push({ call: 'ensureStaged', environment }); };
  command.startStageWatch = ({ environment }) => { staged.push({ call: 'startStageWatch', environment }); throw new StagedHere(); };

  return staged;
}

describe('Every local lane stages for the environment it pins', () => {
  test('the-emulator-lane-stages-development-unless-a-caller-names-one', async () => {
    const { projectDir, cleanup } = makeProject();

    try {
      const command = new EmulatorCommand({ firebaseProjectPath: projectDir, argv: { https: false, seed: false }, options: {} });
      const staged = captureStaging(command);
      // The boot's machine-wide sweep runs before its watch seam, and signals every real orphan
      command.reapMachineOrphans = async () => {};

      await untilStaged(() => command.startEmulators());

      assert.deepStrictEqual(staged, [
        { call: 'ensureStaged', environment: 'development' },
        { call: 'startStageWatch', environment: 'development' },
      ], 'a plain emulator boot stages development: the stage never asks the shell');

      // `omega test`'s auto-start passes its own: the pin is a DEFAULT, not a lock
      staged.length = 0;
      await untilStaged(() => command.startEmulators({ environment: 'testing' }));

      assert.deepStrictEqual(staged, [
        { call: 'ensureStaged', environment: 'testing' },
        { call: 'startStageWatch', environment: 'testing' },
      ], "an explicit environment still wins (`omega test` names testing)");
    } finally {
      cleanup();
    }
  });

  test('the-serve-lane-stages-development', async () => {
    const { projectDir, cleanup } = makeProject();

    try {
      const command = new ServeCommand({ firebaseProjectPath: projectDir, argv: { https: false }, options: {} });
      const staged = captureStaging(command);
      command.attachVerbLog = () => '';
      command.sweepStaleLogs = () => {};

      await untilStaged(() => command.execute());

      assert.deepStrictEqual(staged, [
        { call: 'ensureStaged', environment: 'development' },
        { call: 'startStageWatch', environment: 'development' },
      ], 'serve is the same local lane as the emulator: same overlay');
    } finally {
      cleanup();
    }
  });

  test('the-mcp-lane-stages-development-and-reads-the-same-overlay', async () => {
    const { projectDir, cleanup } = makeProject();
    const config = require('../../dist/vendor/config/index.js');
    const realLoadEnv = config.loadEnv;
    const staged = [];

    try {
      const command = new McpCommand({ firebaseProjectPath: projectDir, argv: {}, options: {} });
      command.log = () => {};
      command.ensureStaged = ({ environment }) => { staged.push({ call: 'ensureStaged', environment }); };
      // The MCP server re-stages dist/ and then READS it: both halves must
      // name the same environment or the process would read an overlay its
      // own stage did not compose.
      config.loadEnv = (startDir, { environment }) => { staged.push({ call: 'loadEnv', environment }); throw new StagedHere(); };

      await untilStaged(() => command.execute());

      assert.deepStrictEqual(staged, [
        { call: 'ensureStaged', environment: 'development' },
        { call: 'loadEnv', environment: 'development' },
      ], 'the mcp lane stages development and reads the env it just staged');
    } finally {
      config.loadEnv = realLoadEnv;
      cleanup();
    }
  });

  test('the-emulator-s-seeding-reads-the-development-overlay-in-any-terminal', async () => {
    const projectDir = makeBrandTarget();
    const env = signalEnv({ TERM_PROGRAM: 'iTerm.app' });
    const command = new EmulatorCommand({ firebaseProjectPath: projectDir, argv: {}, options: {}, env });
    command.log = () => {};
    command.logWarning = () => {};

    await command.seedPersonas({});

    assert.strictEqual(env.BRAND_PROBE, 'development');
  });

  test('omega-build-stages-the-production-overlay-in-any-terminal', async () => {
    const projectDir = makeBrandTarget();
    const command = new BuildCommand({ firebaseProjectPath: projectDir, argv: {}, options: {}, env: signalEnv({ TERM_PROGRAM: 'vscode' }) });
    command.log = () => {};
    command.attachVerbLog = () => '';
    command.runEnsureTarget = async () => {};

    await command.execute();

    assert.match(jetpack.read(path.join(projectDir, 'dist', '.env')), /^BRAND_PROBE="production"$/m);
  });
});
