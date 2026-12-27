/**
 * Service-runner contract tests — the ported omega-manager semantics pinned:
 * strict { state, output, status, error } handler returns, state/output
 * accumulation across handlers, the declared switch, setup skip, stop-on-error,
 * and what each step's list of changes makes of its result.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, writeTree, captureConsole } = require('@omega.js/devkit/test');
const { onUnlessOff } = require('@omega.js/config/env-when');

const { change } = require('../../../src/lib/change.js');
const { RunSummary } = require('../../../src/lib/run-summary.js');
const { createServiceRunner, splitReturn } = require('../../../src/lib/service-runner.js');
const { CONSENT_REQUIRED } = require('../../../src/lib/google-auth.js');
const { assertRefusedAlone } = require('../../lib/changes.js');

// A handler that hits the Google consent gate headlessly: the throw is
// CODED, so the runner steps the operation aside instead of failing the walk.
// It is staged in a temp folder, so it loads the helper by its full path.
const CONSENT_THROW = `const { errorWithCode } = require(${JSON.stringify(require.resolve('@omega.js/client/modules/error-with-code.js'))});
module.exports = async () => {
  throw errorWithCode('Google consent required (scopes: webmasters): run the service once interactively to grant it', ${JSON.stringify(CONSENT_REQUIRED)});
};`;

// ─── Runner behavior over a staged service dir ───────────────────────────────

function stageService(handlers) {
  return writeTree(handlers, 'omega-manager-svc-');
}

// The real `change`, by its full path for a step staged in a temp folder
const CHANGE = path.join(__dirname, '..', '..', '..', 'src', 'lib', 'change.js');

const REFUSED = "throw new Error('Authentication error');";

/**
 * The source of a step that makes `changes`, one call of `change` each: its words, the
 * body of its write, and the text its `known` answers. `last` is the step's own ending.
 */
const stepOf = (changes, last = '') => `const { change } = require(${JSON.stringify(CHANGE)});
module.exports = async (context) => {
${changes.map(({ what, write = '', known }) => `  await change(context, {
    what: ${JSON.stringify(what)},
    write: async () => { ${write} },
    known: () => ${known ? JSON.stringify(known) : 'undefined'},
  });`).join('\n')}
  ${last}
};`;

const AFTER = 'module.exports = async () => ({ output: { ranAfter: true } });';

/** The staged service over two steps, `changes` and `after`, on a run with `options`. */
function runChanges(t, handlers, options = {}) {
  captureConsole(t, ['log', 'warn', 'error']);
  const phase = 'write/changes.js' in handlers ? 'write' : 'ensure';
  const run = createServiceRunner({ serviceDir: stageService({ 'ensure/after.js': AFTER, ...handlers }), logOperations: false });

  return run({ operations: [{ name: 'changes', [phase]: true }, { name: 'after', ensure: true }], serviceData: {}, options });
}

/**
 * A service that makes a project before its first step, and steps aside when none was made.
 * @param {import('node:test').TestContext} t - The case's context
 * @param {Function} write - The call that makes the project
 * @param {object} [options] - The run's options
 */
function runWithSetup(t, write, options = {}) {
  captureConsole(t, ['log', 'warn', 'error']);
  const run = createServiceRunner({
    serviceDir: stageService({ 'ensure/after.js': AFTER }),
    logOperations: false,
    setup: async (context) => {
      const made = await change(context, { what: 'create the project', write });
      return made ? {} : { skip: true, reason: 'there is no project yet' };
    },
  });

  return run({ operations: [{ name: 'after', ensure: true }], serviceData: {}, options });
}

const listed = (result) => result.changes.map(({ operation, status, what }) => [operation, status, what]);

describe('runner', () => {
  // ─── splitReturn contract ────────────────────────────────────────────────────
  test('splitReturn: null/undefined are no-ops', () => {
    assert.deepStrictEqual(splitReturn(null), { state: null, output: null });
    assert.deepStrictEqual(splitReturn(undefined), { state: null, output: null });
  });

  test('splitReturn: routes state and output', () => {
    const { state, output } = splitReturn({ state: { id: 1 }, output: { count: 2 } }, 'op');
    assert.deepStrictEqual(state, { id: 1 });
    assert.deepStrictEqual(output, { count: 2 });
  });

  test('splitReturn: status/error are allowed metadata', () => {
    const { state, output } = splitReturn({ status: 'warned', error: 'x', output: { a: 1 } }, 'op');
    assert.strictEqual(state, null);
    assert.deepStrictEqual(output, { a: 1 });
  });

  test('splitReturn: unknown top-level keys throw', () => {
    assert.throws(() => splitReturn({ projectId: 'leak' }, 'op'), { message: /invalid top-level key/ });
  });

  test('splitReturn: arrays and scalars throw', () => {
    assert.throws(() => splitReturn([1], 'op'), { message: /returned an array/ });
    assert.throws(() => splitReturn('nope', 'op'), { message: /returned string/ });
  });

  test('runner: accumulates state + output across ensure handlers, later handlers see earlier state', async () => {
    const serviceDir = stageService({
      'ensure/alpha.js': `module.exports = async () => ({ state: { a: 1 }, output: { ranA: true } });`,
      'ensure/beta.js': `module.exports = async ({ serviceData }) => ({ output: { sawA: serviceData.a } });`,
    });

    const run = createServiceRunner({ serviceDir, logOperations: false });
    const result = await run({
      operations: [{ name: 'alpha', ensure: true }, { name: 'beta', ensure: true }],
      serviceData: {},
    });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(result.state, { a: 1 });
    assert.deepStrictEqual(result.output, { ranA: true, sawA: 1 });
  });

  test('runner: pre-loaded serviceData is initial state (cross-service reads)', async () => {
    const serviceDir = stageService({
      'ensure/reads.js': `module.exports = async ({ serviceData }) => ({ output: { existing: serviceData.fromDisk } });`,
    });

    const run = createServiceRunner({ serviceDir, logOperations: false });
    const result = await run({
      operations: [{ name: 'reads', ensure: true }],
      serviceData: { fromDisk: 'persisted-id' },
    });

    assert.strictEqual(result.output.existing, 'persisted-id');
    // Initial serviceData rides the state accumulator (it came FROM state.json)
    assert.strictEqual(result.state.fromDisk, 'persisted-id');
  });

  test('runner: stops on first error, later operations never run', async () => {
    const serviceDir = stageService({
      'ensure/boom.js': `module.exports = async () => { throw new Error('kaput'); };`,
      'ensure/after.js': `module.exports = async () => ({ output: { ran: true } });`,
    });

    const run = createServiceRunner({ serviceDir, logOperations: false });
    const result = await run({
      operations: [{ name: 'boom', ensure: true }, { name: 'after', ensure: true }],
      serviceData: {},
    });

    assert.strictEqual(result.status, 'error');
    assert.match(result.error, /kaput/);
    assert.strictEqual(result.output, null);
  });

  test('runner: contract violation in a handler surfaces as operation error', async () => {
    const serviceDir = stageService({
      'ensure/leaky.js': `module.exports = async () => ({ projectId: 'leaked-to-top-level' });`,
    });

    const run = createServiceRunner({ serviceDir, logOperations: false });
    const result = await run({
      operations: [{ name: 'leaky', ensure: true }],
      serviceData: {},
    });

    assert.strictEqual(result.status, 'error');
    assert.match(result.error, /invalid top-level key/);
  });

  test('runner: warned status is sticky but never downgrades an error', async () => {
    const serviceDir = stageService({
      'ensure/warns.js': `module.exports = async () => ({ status: 'warned', output: { findings: ['x'] } });`,
      'ensure/fine.js': `module.exports = async () => ({ output: { ok: true } });`,
    });

    const run = createServiceRunner({ serviceDir, logOperations: false });
    const result = await run({
      operations: [{ name: 'warns', ensure: true }, { name: 'fine', ensure: true }],
      serviceData: {},
    });

    assert.strictEqual(result.status, 'warned');
    assert.deepStrictEqual(result.output, { findings: ['x'], ok: true });
  });

  // ─── A step's changes at an outside service ──────────────────────────────────
  for (const phase of ['ensure', 'write']) {
    test(`runner: a refused change fails its ${phase} step whatever the step returns; its other changes and the later steps still run, and the run may go on`, async (t) => {
      const result = await runChanges(t, {
        [`${phase}/changes.js`]: stepOf([{ what: 'set ssl', write: REFUSED }, { what: 'set http3' }], "return { status: 'success' };"),
      });

      assert.strictEqual(result.status, 'error');
      assert.deepStrictEqual(result.failed.map(({ operation }) => operation), ['changes']);
      assert.match(result.failed[0].reason, /Authentication error/);
      assert.deepStrictEqual(listed(result), [['changes', 'failed', 'set ssl'], ['changes', 'made', 'set http3']]);
      assert.strictEqual(result.output.ranAfter, true);
      assert.strictEqual(result.goOn, true);
    });
  }

  test('runner: a change that waits for someone is a warning with its reason, and no failure', async (t) => {
    const result = await runChanges(t, {
      'ensure/changes.js': stepOf([{ what: 'forward support', write: REFUSED, known: 'the inbox is not confirmed yet' }]),
    });

    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(result.failed, undefined);
    assert.deepStrictEqual(result.warned.map(({ operation }) => operation), ['changes']);
    assert.match(result.warned[0].reason, /the inbox is not confirmed yet/);
    assert.ok(!result.goOn, 'there is nothing to go on past');
  });

  test('runner: a service with a refused change in one step and a wait in another carries both to the summary, whichever came first', async (t) => {
    const refused = stepOf([{ what: 'set ssl', write: REFUSED }]);
    const waits = stepOf([{ what: 'forward support', write: REFUSED, known: 'the inbox is not confirmed yet' }]);

    for (const [first, second, failed, warned] of [[refused, waits, 'changes', 'after'], [waits, refused, 'after', 'changes']]) {
      const result = await runChanges(t, { 'ensure/changes.js': first, 'ensure/after.js': second });

      assert.strictEqual(result.status, 'error');
      assert.deepStrictEqual(result.failed.map(({ operation }) => operation), [failed]);
      assert.deepStrictEqual(result.warned.map(({ operation }) => operation), [warned]);
      assert.strictEqual(result.goOn, true);
    }
  });

  test('runner: a step that warns of something itself beside a refused change is a failure, and the summary names its own warning too, once', async (t) => {
    const result = await runChanges(t, {
      'ensure/changes.js': stepOf([{ what: 'create the list', write: REFUSED }], "return { status: 'warned', reason: 'there is no postal address yet' };"),
    });

    assertRefusedAlone(result, 'changes', /Authentication error/);

    const summary = new RunSummary();
    summary.add('brand-a', 'Brand A', 'campaigns', result);
    const lines = captureConsole(t);
    summary.printSummary();
    const printed = lines.join('\n');
    assert.ok(printed.includes('Authentication error'), printed);
    assert.strictEqual(printed.split('there is no postal address yet').length - 1, 1, printed);
  });

  test('runner: a step that fails for any other reason stops the service there, a refused change before it or not', async (t) => {
    const reads = "throw new Error('the zone could not be read');";

    for (const changes of [[], [{ what: 'set ssl', write: REFUSED }]]) {
      const result = await runChanges(t, { 'ensure/changes.js': stepOf(changes, reads) });

      assert.strictEqual(result.status, 'error');
      assert.match(JSON.stringify(result.failed), /the zone could not be read/);
      assert.strictEqual(result.output?.ranAfter, undefined, 'the later step never ran');
      assert.ok(!result.goOn, `${changes.length} refused before it`);
    }
  });

  for (const [what, permission] of [['a permission the list knows', { name: 'Zone > DNS > Edit' }], ['one the list does not know yet', null]]) {
    test(`runner: a read a service refuses for want of ${what} fails its step, and the later steps and the run go on, as after a refused change`, async (t) => {
      const refused = JSON.stringify({ key: 'CLOUDFLARE_TOKEN', permission });

      const result = await runChanges(t, { 'ensure/changes.js': stepOf([], `throw Object.assign(new Error('the token may not read the records'), { refused: ${refused} });`) });

      assert.strictEqual(result.status, 'error');
      assert.deepStrictEqual(result.failed, [{ operation: 'changes', reason: 'the token may not read the records' }]);
      assert.strictEqual(result.output?.ranAfter, true, 'the later step ran');
      assert.strictEqual(result.goOn, true);
    });
  }

  test('runner: each step has a list of its own, so one step\'s refusal is not the next one\'s', async (t) => {
    const result = await runChanges(t, {
      'ensure/changes.js': stepOf([{ what: 'set ssl', write: REFUSED }]),
      'ensure/after.js': stepOf([{ what: 'add the site' }]),
    });

    assert.deepStrictEqual(result.failed.map(({ operation }) => operation), ['changes']);
    assert.deepStrictEqual(listed(result), [['changes', 'failed', 'set ssl'], ['after', 'made', 'add the site']]);
  });

  test('runner: a dry run lists what each step would change, and ends well', async (t) => {
    const result = await runChanges(t, { 'ensure/changes.js': stepOf([{ what: 'set ssl', write: REFUSED }]) }, { dryRun: true });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(listed(result), [['changes', 'planned', 'set ssl']]);
  });

  // ─── What a service makes before its first step ──────────────────────────────
  test('runner: what a setup makes is on the list under `setup`, and the steps run', async (t) => {
    const result = await runWithSetup(t, async () => ({ projectId: 'fixture-proj' }));

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(listed(result), [['setup', 'made', 'create the project']]);
    assert.strictEqual(result.output.ranAfter, true);
  });

  test('runner: a setup that steps aside after a refused change fails the service, no step runs, and the run may go on', async (t) => {
    const result = await runWithSetup(t, async () => { throw new Error('Authentication error'); });

    assertRefusedAlone(result, 'setup', /Authentication error/);
    assert.deepStrictEqual(listed(result), [['setup', 'failed', 'create the project']]);
    assert.strictEqual(result.output?.ranAfter, undefined, 'no step ran');
  });

  test('runner: a setup that steps aside on a dry run skips the service with its reason, and what it would make is listed', async (t) => {
    const result = await runWithSetup(t, async () => { throw new Error('a dry run writes nothing'); }, { dryRun: true });

    assert.strictEqual(result.status, 'skipped');
    assert.strictEqual(result.reason, 'there is no project yet');
    assert.deepStrictEqual(listed(result), [['setup', 'planned', 'create the project']]);
    assert.strictEqual(result.output?.ranAfter, undefined, 'no step ran');
  });

  // ─── Consent gates are pending, not failures ──────────────────────────
  test('runner: a consent-required ensure throw warns with the ⚑ marker and the walk continues', async () => {
    const serviceDir = stageService({
      'ensure/consent.js': CONSENT_THROW,
      'ensure/after.js': `module.exports = async () => ({ output: { ran: true } });`,
    });

    const run = createServiceRunner({ serviceDir, logOperations: false });
    const result = await run({
      operations: [{ name: 'consent', ensure: true }, { name: 'after', ensure: true }],
      serviceData: {},
    });

    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(result.error, null);
    assert.match(result.output.consent.needsInteractive, /Google consent required/);
    assert.strictEqual(result.output.ran, true, 'the operations after a pending gate still run');
  });

  test('runner: a consent-required read throw warns, and nothing writes on top of the gate', async () => {
    const serviceDir = stageService({
      'read/list.js': CONSENT_THROW,
      'write/list.js': `module.exports = async () => ({ output: { wrote: true } });`,
    });

    const run = createServiceRunner({ serviceDir, logOperations: false });
    const result = await run({
      operations: [{ name: 'list', read: true, write: true }],
      serviceData: {},
    });

    assert.strictEqual(result.status, 'warned');
    assert.match(result.output.list.needsInteractive, /Google consent required/);
    assert.strictEqual(result.output.wrote, undefined);
  });

  test('runner: a consent-required transform throw warns instead of failing the service', async () => {
    const serviceDir = stageService({
      'read/list.js': `module.exports = async () => ({ count: 1 });`,
      'transform/list.js': CONSENT_THROW,
      'write/list.js': `module.exports = async () => ({ output: { wrote: true } });`,
    });

    const run = createServiceRunner({ serviceDir, logOperations: false });
    const result = await run({
      operations: [{ name: 'list', read: true, write: true }],
      serviceData: {},
    });

    assert.strictEqual(result.status, 'warned');
    assert.match(result.output.list.needsInteractive, /Google consent required/);
    assert.strictEqual(result.output.wrote, undefined);
  });

  test('runner: a consent-required write throw warns instead of failing the service', async () => {
    const serviceDir = stageService({
      'write/push.js': CONSENT_THROW,
    });

    const run = createServiceRunner({ serviceDir, logOperations: false });
    const result = await run({
      operations: [{ name: 'push', write: true }],
      serviceData: {},
    });

    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(result.error, null);
    assert.match(result.output.push.needsInteractive, /Google consent required/);
  });

  test('runner: setup can skip the whole service', async () => {
    const serviceDir = stageService({});

    const run = createServiceRunner({
      serviceDir,
      logOperations: false,
      setup: () => ({ skip: true, reason: 'not configured' }),
    });
    const result = await run({ operations: [{ name: 'anything', ensure: true }], serviceData: {} });

    assert.strictEqual(result.status, 'skipped');
    assert.strictEqual(result.reason, 'not configured');
  });

  test('runner: a declared switch skips before setup when a section above it is false, and runs when absent', async () => {
    const serviceDir = stageService({
      'ensure/work.js': `module.exports = async () => ({ output: { ran: true } });`,
    });
    const setups = [];

    const run = createServiceRunner({
      serviceDir,
      logOperations: false,
      enabled: onUnlessOff('inbound.chat.providers.chatsy.enabled'),
      setup: (context) => { setups.push(context.brandConfig); return {}; },
    });
    const operations = [{ name: 'work', ensure: true }];

    const off = await run({ brandConfig: { inbound: { chat: false } }, operations, serviceData: {} });
    assert.strictEqual(off.status, 'skipped');
    assert.strictEqual(off.reason, 'inbound.chat.providers.chatsy.enabled = false');
    assert.strictEqual(setups.length, 0, 'a switched-off service never reaches its setup');

    const on = await run({ brandConfig: {}, operations, serviceData: {} });
    assert.strictEqual(on.status, 'success');
    assert.deepStrictEqual(on.output, { ran: true });
    assert.strictEqual(setups.length, 1);
  });

  test('runner: a present but undefined switch (a mistyped SERVICE_SWITCHES key) throws at creation, naming the service', () => {
    assert.throws(
      () => createServiceRunner({ serviceDir: '/brand/services/chat', enabled: undefined }),
      /createServiceRunner \(chat\): `enabled` must be a config rule/,
    );
  });

  test('runner: write-only operation routes through the write handler', async () => {
    const serviceDir = stageService({
      'write/push.js': `module.exports = async () => ({ state: { pushedId: 'w-1' } });`,
    });

    const run = createServiceRunner({ serviceDir, logOperations: false });
    const result = await run({
      operations: [{ name: 'push', write: true }],
      serviceData: {},
    });

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(result.state.pushedId, 'w-1');
  });

  // ─── Warned/failed operations are named, with their reason ────────────
  test('runner: records each warned operation with the reason it returned', async () => {
    const serviceDir = stageService({
      'ensure/zone.js': `module.exports = async () => ({ status: 'warned', reason: 'no zone available' });`,
      'ensure/bare.js': `module.exports = async () => ({ status: 'warned' });`,
    });

    const run = createServiceRunner({ serviceDir, logOperations: false });
    const result = await run({
      operations: [{ name: 'zone', ensure: true }, { name: 'bare', ensure: true }],
      serviceData: {},
    });

    assert.strictEqual(result.status, 'warned');
    assert.deepStrictEqual(result.warned, [
      { operation: 'zone', reason: 'no zone available' },
      { operation: 'bare', reason: null },
    ]);
  });

  test('runner: records the failed operation with its error as the reason', async () => {
    const serviceDir = stageService({
      'ensure/boom.js': `module.exports = async () => { throw new Error('kaput'); };`,
    });

    const run = createServiceRunner({ serviceDir, logOperations: false });
    const result = await run({
      operations: [{ name: 'boom', ensure: true }],
      serviceData: {},
    });

    assert.strictEqual(result.status, 'error');
    assert.deepStrictEqual(result.failed, [{ operation: 'boom', reason: 'kaput' }]);
  });

  test('runner: a warned write operation is recorded under its operation name', async () => {
    const serviceDir = stageService({
      'write/push.js': `module.exports = async () => ({ status: 'warned', reason: 'API declined the update' });`,
    });

    const run = createServiceRunner({ serviceDir, logOperations: false });
    const result = await run({
      operations: [{ name: 'push', write: true }],
      serviceData: {},
    });

    assert.deepStrictEqual(result.warned, [{ operation: 'push', reason: 'API declined the update' }]);
  });
});
