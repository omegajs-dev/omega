/**
 * `omega dev` when targets drop out before any leg boots. A brand that declares
 * no targets says so, names the command that adds one, and exits clean. A target
 * missing a machine tool is skipped with the tool's line, and a boot left with
 * no target exits 1. The manage cycle, the freshness sweep and every spawn are
 * stubbed before dev.js loads, so nothing real can boot.
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp, captureConsole, stubModule } = require('@omega.js/devkit/test');
const { setTimeout: delay } = require('node:timers/promises');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const childProcess = require('node:child_process');

// Installed first, so every binding taken after this one (the seams' too) records here
const spawned = [];
childProcess.spawn = (command, args) => {
  spawned.push([command, ...(args || [])].join(' '));
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = () => true;
  return child;
};

// The seam answers every `npm run start` leg itself and records it in `calls`
const { CONSOLE_METHODS, calls } = require('../../lib/onboard-seams.js');

/** The target folders a leg was started in, since `from`. */
const legsSince = (from) => calls.slice(from).filter((call) => call.kind === 'dev').map((call) => path.basename(call.cwd));

stubModule(require.resolve('../../../src/manage.js'), { runManage: async () => ({ hasErrors: false, results: {}, brand: {} }) });
// A registry-shaped brand with every dist fresh: no sweep heal, no monorepo watch
stubModule(require.resolve('@omega.js/devkit/local'), {
  ...require('@omega.js/devkit/local'),
  freshnessSweep: () => ({ checked: [], healed: [], staleLinked: [], healFailed: [], failed: [] }),
  resolveLinkedMonorepo: () => null,
});

const devCommand = require('../../../src/commands/dev.js');
const { missingMachineTools, machineToolLine } = require('@omega.js/devkit/machine-tools');
const { toolProbe } = require('../../lib/tool-probe.js');

const ZERO_TARGET_LINE = 'Nothing to run: this brand has no targets. Add one: npx omega onboard --targets=web';

/** The one line the helper writes for `tool` missing on the backend target named `target`. */
const missingToolLine = (target, tool) => machineToolLine(
  missingMachineTools([{ name: target, type: 'backend' }], { platform: process.platform, execFn: toolProbe(tool) })[0],
);

/** A brand with these targets, by name to config entry, in order, each with its framework and a `start` script. */
function stageTargets(targets) {
  const root = mkTmp('omega-dev-zero-');
  fs.mkdirSync(path.join(root, 'config'));
  fs.writeFileSync(path.join(root, 'config', 'omega.json5'), JSON.stringify({
    brand: { id: 'empty-brand', name: 'Empty Brand', url: 'https://empty-brand.test' },
    targets,
  }));
  for (const [name, { type }] of Object.entries(targets)) {
    fs.mkdirSync(path.join(root, 'targets', name), { recursive: true });
    fs.writeFileSync(path.join(root, 'targets', name, 'package.json'), JSON.stringify({
      name: `fixture-${name}`,
      private: true,
      dependencies: { [`@omega.js/${type}`]: '*' },
      scripts: { start: 'omega dev' },
    }));
  }
  return root;
}

/** A brand whose targets are `types`, each named for its type. */
const stageBrand = (types = []) => stageTargets(Object.fromEntries(types.map((type) => [type, { type }])));

/**
 * Run the dev command in `root` with the console captured and process.exit
 * recorded. A boot that holds the terminal reads as 'running' after `settleMs`.
 */
async function runDev(t, root, options, settleMs) {
  const cwd = process.cwd();
  const exits = [];
  const lines = captureConsole(t, CONSOLE_METHODS);
  // An exit is the run's end, so it stops here instead of ending the test process
  t.mock.method(process, 'exit', (code) => {
    exits.push(code ?? 0);
    throw Object.assign(new Error('process.exit'), { exited: true });
  });
  // The command finds its brand from process.cwd() and takes no root, so the case moves there and back
  t.after(() => process.chdir(cwd));

  process.chdir(root);
  let failure = null;
  let exitCode;
  const outcome = await Promise.race([
    devCommand(options).then((returned) => {
      exitCode = returned;
      return 'returned';
    }, (error) => {
      failure = error;
      return error.exited ? 'exited' : 'threw';
    }),
    delay(settleMs, 'running'),
  ]);

  // A thrown error is exit 1 through the CLI router; an explicit exit wins
  const code = exits.length ? exits[exits.length - 1] : (outcome === 'threw' ? 1 : exitCode);
  const output = [lines.join('\n'), outcome === 'threw' ? failure.message : ''].join('\n');
  return { outcome, exits, exitCode, code, failure, output };
}

describe('dev-zero-targets', () => {
  test('omega dev on a brand with zero targets prints the zero-target line and exits 0', async (t) => {
    spawned.length = 0;
    const from = calls.length;
    const run = await runDev(t, stageBrand(), {}, 5000);

    assert.notStrictEqual(run.outcome, 'running', 'dev ends instead of holding the terminal');
    assert.notStrictEqual(run.outcome, 'threw', run.failure && run.failure.stack);
    assert.ok(run.output.includes(ZERO_TARGET_LINE), `the zero-target line: ${run.output}`);
    assert.ok(run.exits.every((code) => code === 0), `exits clean: ${JSON.stringify(run.exits)}`);
    assert.ok(run.exitCode === undefined || run.exitCode === 0, `exit code ${run.exitCode}`);
    assert.deepStrictEqual(spawned, [], 'nothing spawned');
    assert.deepStrictEqual(legsSince(from), [], 'no leg started');
  });

  test('on a web and backend brand with Java missing, the backend is skipped with the line and the web leg still starts', async (t) => {
    const from = calls.length;
    const run = await runDev(t, stageBrand(['web', 'backend']), { execFn: toolProbe('java') }, 500);

    assert.strictEqual(run.outcome, 'running', `the web leg holds the terminal: ${run.output}`);
    assert.deepStrictEqual(legsSince(from), ['web'], 'only the web leg started');
    assert.ok(run.output.includes(missingToolLine('backend', 'java')), `the skip names the tool, the target and the install command: ${run.output}`);
    assert.notStrictEqual(run.code, 1, `the exit code is not 1: ${JSON.stringify(run.exits)} / ${run.exitCode}`);
  });

  for (const order of [['api', 'server'], ['server', 'api']]) {
    test(`with one backend of each kind, ${order[0]} declared first, and Java missing, the server starts and the Firebase one is skipped with the line`, async (t) => {
      const entries = { api: { type: 'backend' }, server: { type: 'backend', projectType: 'custom' } };
      const root = stageTargets(Object.fromEntries(order.map((name) => [name, entries[name]])));
      const from = calls.length;

      const run = await runDev(t, root, { target: 'api,server', execFn: toolProbe('java') }, 500);

      assert.strictEqual(run.outcome, 'running', `the server holds the terminal: ${run.output}`);
      assert.deepStrictEqual(legsSince(from), ['server']);
      assert.strictEqual(run.output.split(missingToolLine('api', 'java')).length - 1, 1, `one line, for the Firebase one: ${run.output}`);
    });
  }

  test('when the only picked target misses a tool, dev prints the line and exits 1', async (t) => {
    const from = calls.length;
    const run = await runDev(t, stageBrand(['backend']), { execFn: toolProbe('java') }, 5000);

    assert.notStrictEqual(run.outcome, 'running', 'nothing is left to boot, so dev ends');
    assert.ok(run.output.includes(missingToolLine('backend', 'java')), `the line: ${run.output}`);
    assert.strictEqual(run.code, 1, `exits 1: ${JSON.stringify(run.exits)} / ${run.exitCode}`);
    assert.deepStrictEqual(legsSince(from), [], 'no leg started');
  });
});
