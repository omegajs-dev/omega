/**
 * A stop signal to a verb in each step of runScopes: while it prepares, in the
 * setups, while a suite runs, and in the teardown. Each case is a verb of its own
 * in its own process group, over a scratch target whose one suite holds, and
 * reads the pids its steps wrote and the code the verb answered.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, start, alive, pidIn, writeTree, verbEnv, askUntilEnded, SPAWN_TIMEOUT } = require('@omega.js/devkit/test');

const RUN_KIT = require.resolve('@omega.js/devkit/test/run-kit');
const KIT_DOOR = require.resolve('workkit-core/test');

// Two children outside their starter's process group, `deaf` shrugging off SIGTERM, each naming its pid in `root` once it can be signalled.
const STARTS = `const startBoth = (root) => {
  const { spawn } = require('node:child_process');
  for (const name of ['deaf', 'polite']) {
    const source = \`\${name === 'deaf' ? "process.on('SIGTERM', () => {});" : ''}
      require('node:fs').writeFileSync(process.argv[1], String(process.pid)); setInterval(() => {}, 1000);\`;
    spawn(process.execPath, ['-e', source, require('node:path').join(root, name + '.pid')], { detached: true, stdio: 'ignore' }).unref();
  }
};`;

const HOLD = 'await new Promise((resolve) => setTimeout(resolve, 100000));';

// A teardown that takes 10 ms, then says it ran.
const DONE = "done: async () => { await new Promise((resolve) => setTimeout(resolve, 10)); fs.writeFileSync(root + '/done', 'done'); }";

// One that says it began and never ends, so only a second ask can end the run that has it.
const ENDLESS = `done: async () => { await new Promise((resolve) => setTimeout(resolve, 10)); fs.writeFileSync(root + '/tearing', ''); ${HOLD} }`;

/**
 * A verb running runScopes over one suite.
 * @param {object} t - The case; its end ends whatever of the run is left
 * @param {{prepare: string, suite?: string}} steps - The body of the verb's prepare (`root`, `fs` and `startBoth` in reach) and of the suite's one case
 * @returns {{verb: object, root: string, children: function(): number[], started: function(): Promise<void>}} The verb, its target, and the two children's pids once `started`
 */
function startRun(t, { prepare, suite = '' }) {
  const root = writeTree({
    'test/one.test.js': `const { test } = require(${JSON.stringify(KIT_DOOR)});\n${STARTS}\ntest('one', async () => { ${suite} });\n`,
  }, 'omega-run-stop-');
  const source = `const fs = require('node:fs');
${STARTS}
const root = ${JSON.stringify(root)};
require(${JSON.stringify(RUN_KIT)}).runScopes({
  scope: 'brand', targetRoot: root, frameworkRoot: root, log: (line) => console.log(line), error: (line) => console.error(line), prepare: async () => { ${prepare} },
}).then((code) => process.exit(code));`;
  const verb = start(process.execPath, ['-e', source], { env: verbEnv({ RUN_ROOT: root }), detached: true, timeout: SPAWN_TIMEOUT });
  const children = () => ['deaf', 'polite'].map((name) => pidIn(path.join(root, `${name}.pid`)));
  t.after(() => children().filter((pid) => pid > 0 && alive(pid)).forEach((pid) => process.kill(pid, 'SIGKILL')));
  const started = () => t.waitFor(() => assert.ok(children().every((pid) => pid > 0), verb.output()), { timeout: SPAWN_TIMEOUT, interval: 50 });
  return { verb, root, children, started };
}

/** Whether the run's teardown ran to its end. */
const tornDown = (root) => fs.existsSync(path.join(root, 'done'));

/** Wait until none of `pids` runs: an orphan's exit is collected by init, a moment later. */
const allGone = (t, pids) => t.waitFor(() => assert.deepStrictEqual(pids.filter(alive), []), { timeout: SPAWN_TIMEOUT });

// The steps a stop can land in: where the two children start, and where the run then holds.
const STEPS = [
  ['while the verb prepares', { prepare: `startBoth(root); ${HOLD}` }, false],
  ['in the setups', { prepare: `return { setup: async () => { startBoth(root); ${HOLD} }, ${DONE} };` }, true],
  ['while a suite runs', { prepare: `return { ${DONE} };`, suite: `startBoth(process.env.RUN_ROOT); ${HOLD}` }, true],
];

describe('a stop signal to a verb', { skip: process.platform === 'win32' && 'no process groups on Windows' }, () => {
  for (const [where, steps, tearsDown] of STEPS) {
    test(`${where} leaves nothing it started, a child that shrugs off SIGTERM included, and answers the signal's code`, { timeout: SPAWN_TIMEOUT * 2 }, async (t) => {
      const { verb, root, children, started } = startRun(t, steps);
      await started();

      verb.child.kill('SIGTERM');
      const { status } = await verb.done;

      assert.strictEqual(status, 143, verb.output());
      assert.strictEqual(tornDown(root), tearsDown, verb.output());
      await allGone(t, children());
    });

    test(`${where}, then exactly one more, ends the run at once with nothing left running`, { timeout: SPAWN_TIMEOUT * 2 }, async (t) => {
      const endless = { ...steps, prepare: steps.prepare.replace(DONE, ENDLESS) };
      const { verb, root, children, started } = startRun(t, endless);
      await started();

      verb.child.kill('SIGTERM');
      // The first ask's work: the run's teardown, or with none the child that goes when it is asked
      const [, polite] = children();
      const { status } = await askUntilEnded(t, verb, () => assert.ok(tearsDown ? fs.existsSync(path.join(root, 'tearing')) : !alive(polite), verb.output()));

      // The first ask's own ending answers 143, so 130 is the second one's
      assert.strictEqual(status, 130, verb.output());
      await allGone(t, children());
    });
  }

  test('what the prepare starts after the stop, before it hears of it, goes too', { timeout: SPAWN_TIMEOUT * 2 }, async (t) => {
    const { verb, root, children } = startRun(t, { prepare: "fs.writeFileSync(root + '/preparing', ''); await new Promise((resolve) => setTimeout(resolve, 1000)); startBoth(root); return {};" });
    await t.waitFor(() => assert.ok(fs.existsSync(path.join(root, 'preparing')), verb.output()), { timeout: SPAWN_TIMEOUT });

    verb.child.kill('SIGTERM');
    const { status } = await verb.done;

    assert.strictEqual(status, 143, verb.output());
    // A child ended before it wrote its pid is gone already
    await allGone(t, children().filter((pid) => pid > 0));
  });

  test('a stop in the teardown of a run that had ended waits the teardown out and answers the signal\'s code', { timeout: SPAWN_TIMEOUT * 2 }, async (t) => {
    const slow = "done: async () => { fs.writeFileSync(root + '/tearing', ''); await new Promise((resolve) => setTimeout(resolve, 1000)); fs.writeFileSync(root + '/done', ''); }";
    const { verb, root } = startRun(t, { prepare: `return { ${slow} };` });
    await t.waitFor(() => assert.ok(fs.existsSync(path.join(root, 'tearing')), verb.output()), { timeout: SPAWN_TIMEOUT });

    verb.child.kill('SIGTERM');
    const { status } = await verb.done;

    assert.strictEqual(status, 143, verb.output());
    assert.ok(tornDown(root), verb.output());
  });

  test('a teardown that fails says so and changes no code, a green run\'s or a stopped one\'s', { timeout: SPAWN_TIMEOUT * 2 }, async (t) => {
    const broken = "done: async () => { throw new Error('the stack would not go'); }";
    const green = startRun(t, { prepare: `return { ${broken} };` });
    assert.strictEqual((await green.verb.done).status, 0, green.verb.output());
    assert.match(green.verb.stderr(), /teardown failed: the stack would not go/);

    const stopped = startRun(t, { prepare: `return { ${broken} };`, suite: `startBoth(process.env.RUN_ROOT); ${HOLD}` });
    await stopped.started();
    stopped.verb.child.kill('SIGTERM');
    assert.strictEqual((await stopped.verb.done).status, 143, stopped.verb.output());
    assert.match(stopped.verb.stderr(), /teardown failed: the stack would not go/);
  });
});
