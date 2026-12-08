// Contract cases for src/test/run-case.js: spec normalization, the one ctx, and the
// case and suite run loop every layer shares.
//
// Each case builds its own small spec, normalizes it against this file's path, and runs
// it with the real expect, collecting the reported events.

const jetpack = require('fs-jetpack');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const expect = require('../../src/test/expect.js');
const { normalizeSpec, createContext, runSuite, waitFor, SkipError } = require('../../src/test/run-case.js');
const { createCaseSession } = require('../../src/test/register-suite.js');

const FILE = __filename;
const SOURCE_DIR = path.join(__dirname, '..', '..', 'src', 'test');

// Normalize a spec as this file, run it, and resolve to the reported events.
async function runSpec(spec) {
  const events = [];
  await runSuite(normalizeSpec(spec, { file: FILE }), {
    expect,
    extras: {},
    defaultTimeout: 5000,
    report: (event) => events.push(event),
  });
  return events;
}

function fail() {
  throw new Error('this case fails');
}

describe('run-case: normalize, context and the run loop', () => {
  test('case-23 normalizeSpec gives the four spec forms the same case fields', () => {
    const first = () => {};
    const second = () => {};
    const tests = [{ name: 'first', run: first }, { name: 'second', run: second }];
    const forms = {
      suite: { type: 'suite', description: 'a suite', tests },
      group: { type: 'group', description: 'a group', tests },
      array: tests,
    };

    for (const [form, spec] of Object.entries(forms)) {
      const normalized = normalizeSpec(spec, { file: FILE });
      assert.strictEqual(normalized.file, FILE, form);
      assert.strictEqual(normalized.layer, undefined, form);
      assert.deepStrictEqual(normalized.cases.map((c) => c.id), [`${FILE}#0`, `${FILE}#1`], form);
      assert.deepStrictEqual(normalized.cases.map((c) => c.index), [0, 1], form);
      assert.deepStrictEqual(normalized.cases.map((c) => c.name), ['first', 'second'], form);
      assert.strictEqual(normalized.cases[0].run, first, form);
      assert.strictEqual(normalized.cases[1].run, second, form);
    }

    const standalone = normalizeSpec({ description: 'standalone', run: first }, { file: FILE });
    assert.strictEqual(standalone.file, FILE);
    assert.strictEqual(standalone.layer, undefined);
    assert.strictEqual(standalone.cases.length, 1);
    assert.strictEqual(standalone.cases[0].id, `${FILE}#0`);
    assert.strictEqual(standalone.cases[0].index, 0);
    assert.strictEqual(standalone.cases[0].name, 'standalone');
    assert.strictEqual(standalone.cases[0].run, first);
  });

  test('case-23 normalizeSpec names an unnamed case step-<index + 1>', () => {
    const normalized = normalizeSpec([{ run: () => {} }, { run: () => {} }], { file: FILE });
    assert.deepStrictEqual(normalized.cases.map((c) => c.name), ['step-1', 'step-2']);
  });

  test('case-24 a suite reports every case after the first failure as skipped', async () => {
    const events = await runSpec({
      type: 'suite',
      description: 'stops',
      tests: [{ name: 'a', run: () => {} }, { name: 'b', run: fail }, { name: 'c', run: () => {} }],
    });
    assert.deepStrictEqual(events.map((e) => e.status), ['pass', 'fail', 'skip']);
    assert.strictEqual(events[2].reason, 'suite stopped');
  });

  test('case-25 a group runs and reports every case past a failure', async () => {
    const ran = [];
    const events = await runSpec({
      type: 'group',
      description: 'keeps going',
      tests: [
        { name: 'a', run: () => ran.push('a') },
        { name: 'b', run: () => { ran.push('b'); fail(); } },
        { name: 'c', run: () => ran.push('c') },
      ],
    });
    assert.deepStrictEqual(ran, ['a', 'b', 'c']);
    assert.deepStrictEqual(events.map((e) => e.status), ['pass', 'fail', 'pass']);
  });

  test('case-26 ctx.state carries from one case to the next', async () => {
    let seen;
    const events = await runSpec({
      type: 'suite',
      description: 'shared state',
      tests: [
        { name: 'write', run: (inner) => { inner.state.x = 42; } },
        { name: 'read', run: (inner) => { seen = inner.state.x; } },
      ],
    });
    assert.deepStrictEqual(events.map((e) => e.status), ['pass', 'pass']);
    assert.strictEqual(seen, 42);
  });

  test('case-27 ctx.skip reports the case skipped with its reason', async () => {
    const events = await runSpec([{ name: 'skips', run: (inner) => inner.skip('why') }]);
    assert.strictEqual(events.length, 1);
    assert.strictEqual(events[0].status, 'skip');
    assert.strictEqual(events[0].reason, 'why');
  });

  test('case-27 a ctx.skip in a suite skips every later case with its reason; a group runs on', async () => {
    const ran = [];
    const tests = () => [
      { name: 'a', run: (inner) => inner.skip('no paid product') },
      { name: 'b', run: () => ran.push('b') },
      { name: 'c', run: () => ran.push('c') },
    ];

    const suiteEvents = await runSpec({ type: 'suite', description: 'stops on skip', tests: tests() });
    assert.deepStrictEqual(suiteEvents.map((e) => e.status), ['skip', 'skip', 'skip']);
    assert.deepStrictEqual(suiteEvents.map((e) => e.reason), ['no paid product', 'no paid product', 'no paid product']);
    assert.deepStrictEqual(ran, []);

    const groupEvents = await runSpec({ type: 'group', description: 'keeps going', tests: tests() });
    assert.deepStrictEqual(groupEvents.map((e) => e.status), ['skip', 'pass', 'pass']);
    assert.deepStrictEqual(ran, ['b', 'c']);
  });

  test('a failed prerequisite in a stopOnFailure: false suite skips the cases that consult its flag; the rest run on', async () => {
    const ran = [];
    const needsBoot = (name) => ({
      name,
      run: (inner) => {
        if (inner.state.bootFailed) inner.skip(`the stack did not boot: ${inner.state.bootFailed}`);
        ran.push(name);
      },
    });
    const events = await runSpec({
      type: 'suite',
      description: 'prerequisite then matrix',
      stopOnFailure: false,
      tests: [
        { name: 'boot', run: (inner) => { inner.state.bootFailed = 'port taken'; fail(); } },
        needsBoot('row 1'),
        needsBoot('row 2'),
        { name: 'unflagged', run: () => ran.push('unflagged') },
      ],
    });
    assert.deepStrictEqual(events.map((e) => e.status), ['fail', 'skip', 'skip', 'pass']);
    assert.strictEqual(events[0].error.message, 'this case fails');
    assert.strictEqual(events[1].reason, 'the stack did not boot: port taken');
    assert.strictEqual(events[2].reason, 'the stack did not boot: port taken');
    assert.deepStrictEqual(ran, ['unflagged']);
  });

  test('case-28 a case with skip never runs its body', async () => {
    let ran = false;
    const events = await runSpec([{ name: 'later', skip: 'later', run: () => { ran = true; } }]);
    assert.strictEqual(ran, false);
    assert.strictEqual(events.length, 1);
    assert.strictEqual(events[0].status, 'skip');
  });

  test('case-29 a case slower than its timeout fails with Test timeout', async () => {
    const events = await runSpec([{
      name: 'slow',
      timeout: 30,
      run: () => new Promise((resolve) => setTimeout(resolve, 300)),
    }]);
    assert.strictEqual(events[0].status, 'fail');
    assert.ok(events[0].error.message.includes('Test timeout'));
  });

  test('case-30 a failing case event carries a stack naming the suite file', async () => {
    const events = await runSpec([{ name: 'fails', run: fail }]);
    assert.strictEqual(events[0].status, 'fail');
    assert.ok(events[0].error.stack.includes(FILE));
  });

  test('case-31 a throwing case cleanup leaves the case passing', async () => {
    const events = await runSpec([{
      name: 'messy',
      run: () => {},
      cleanup: () => {
        throw new Error('cleanup broke');
      },
    }]);
    assert.strictEqual(events.length, 1);
    assert.strictEqual(events[0].status, 'pass');
  });

  test('case-32 waitFor resolves with the first truthy value', async () => {
    let calls = 0;
    const value = await waitFor(() => {
      calls += 1;
      return calls === 3 ? 'ready' : false;
    }, 1000, 5);
    assert.strictEqual(value, 'ready');
    assert.strictEqual(calls, 3);
  });

  test('case-32 waitFor rejects with the timeout message', async () => {
    let reason = null;
    try {
      await waitFor(() => false, 50, 5);
    } catch (error) {
      reason = error;
    }
    if (!reason) throw new Error('expected waitFor to reject, and it resolved');
    assert.strictEqual(reason.message, 'waitFor timed out after 50ms');
  });

  test('case-33 createContext builds the one ctx with every extra', () => {
    const state = {};
    const page = { kind: 'page' };
    const built = createContext({ expect, state, layer: 'view', extras: { page, http: 'h' } });

    assert.strictEqual(built.expect, expect);
    assert.strictEqual(typeof built.waitFor, 'function');
    assert.strictEqual(built.state, state);
    assert.strictEqual(built.layer, 'view');
    assert.strictEqual(typeof built.skip, 'function');
    assert.strictEqual(built.page, page);
    assert.strictEqual(built.http, 'h');

    let thrown = null;
    try {
      built.skip('why');
    } catch (error) {
      thrown = error;
    }
    assert.ok(thrown instanceof SkipError);
  });

  test('case-79 expect.js and run-case.js run inlined in a context with no module system', async () => {
    const source = ['expect.js', 'run-case.js']
      .map((name) => jetpack.read(path.join(SOURCE_DIR, name)))
      .join('\n');
    const context = vm.createContext({ setTimeout, clearTimeout, setInterval, clearInterval, console });
    vm.runInContext(source, context);
    const inlined = vm.runInContext('({ expect, runSuite, normalizeSpec, waitFor })', context);

    for (const [name, value] of Object.entries(inlined)) {
      assert.strictEqual(typeof value, 'function', name);
    }

    const events = [];
    const suite = inlined.normalizeSpec([{ name: 'inlined', run: (inner) => inner.expect(1).toBe(1) }], { file: FILE });
    await inlined.runSuite(suite, {
      expect: inlined.expect,
      extras: {},
      defaultTimeout: 5000,
      report: (event) => events.push(event),
    });
    assert.strictEqual(events.length, 1);
    assert.strictEqual(events[0].status, 'pass');
  });

  test('case-80 skip: true reports the reason skipped, on a suite and on a case', async () => {
    let ran = false;
    const body = () => { ran = true; };

    const suiteEvents = await runSpec({
      type: 'suite',
      description: 'skipped suite',
      skip: true,
      tests: [{ name: 'a', run: body }, { name: 'b', run: body }],
    });
    assert.deepStrictEqual(suiteEvents.map((e) => e.status), ['skip', 'skip']);
    assert.deepStrictEqual(suiteEvents.map((e) => e.reason), ['skipped', 'skipped']);

    const caseEvents = await runSpec([{ name: 'a', skip: true, run: body }]);
    assert.strictEqual(caseEvents.length, 1);
    assert.strictEqual(caseEvents[0].status, 'skip');
    assert.strictEqual(caseEvents[0].reason, 'skipped');
    assert.strictEqual(ran, false);
  });

  test('case-81 waitFor takes the default timeout for 0 or null', async () => {
    for (const timeoutMs of [0, null]) {
      let calls = 0;
      const value = await waitFor(() => {
        calls += 1;
        return calls === 2 ? 'ready' : false;
      }, timeoutMs);
      assert.strictEqual(value, 'ready', String(timeoutMs));
    }
  });

  test('case-85 normalizeSpec throws naming the file on a standalone with no run', () => {
    let thrown = null;
    try {
      normalizeSpec({ notASpec: true }, { file: FILE });
    } catch (error) {
      thrown = error;
    }
    if (!thrown) throw new Error('expected normalizeSpec to throw, and it returned');
    assert.ok(thrown.message.includes(FILE));

    const standalone = normalizeSpec({ description: 'has a run', run: () => {} }, { file: FILE });
    assert.strictEqual(standalone.cases.length, 1);
  });

  test('case-85 normalizeSpec throws naming the file and the case on a listed case with no run', () => {
    const spec = { type: 'group', tests: [{ name: 'fine', run: () => {} }, { name: 'old inspect form', inspect: () => {} }] };
    assert.throws(() => normalizeSpec(spec, { file: FILE }), { message: new RegExp(`${FILE}: case 1 (old inspect form) has no \`run\` function`.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) });
  });

  test('normalizeSpec refuses a view on any layer but boot, naming the file, and keeps it on boot', () => {
    const rule = `${FILE}: \`view\` applies only to \`layer: 'boot'\``;
    const run = () => {};
    const stale = {
      'a suite on the view layer': { layer: 'view', view: 'popup', tests: [{ name: 'a', run }] },
      'a standalone on the renderer layer': { layer: 'renderer', view: 'main', description: 'standalone', run },
      'a suite with no layer': { view: 'main', tests: [{ name: 'a', run }] },
    };
    for (const [form, spec] of Object.entries(stale)) {
      assert.throws(() => normalizeSpec(spec, { file: FILE }), { message: new RegExp(rule.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) }, form);
    }

    assert.strictEqual(normalizeSpec({ layer: 'boot', view: 'main', tests: [{ name: 'a', run }] }, { file: FILE }).view, 'main');
    assert.strictEqual(normalizeSpec({ layer: 'boot', view: 'main', description: 'standalone', run }, { file: FILE }).cases[0].view, 'main');
  });

  test('case-116 a suite keeps its own keys, and an extras function sees them on info.suite', async () => {
    const spec = { type: 'suite', description: 'admin suite', auth: 'admin', tests: [{ name: 'only', run: () => {} }] };
    const normalized = normalizeSpec(spec, { file: FILE });
    assert.strictEqual(normalized.auth, 'admin');

    const seen = [];
    const events = [];
    await runSuite(normalized, {
      expect,
      extras: (info) => {
        if (info.name) seen.push(info.suite.auth);
        return {};
      },
      defaultTimeout: 5000,
      report: (event) => events.push(event),
    });
    assert.deepStrictEqual(events.map((e) => e.status), ['pass']);
    assert.deepStrictEqual(seen, ['admin']);
  });

  test('case-157 a driver reporting one case twice throws naming the case id, and the other events stand as sent', async () => {
    const first = { id: 'app.test.js#0', name: 'first', status: 'pass', durationMs: 3 };
    const second = { id: 'app.test.js#1', name: 'second', status: 'skip', durationMs: 0, reason: 'driver skip' };
    let twice = null;

    const session = createCaseSession({
      cases: [{ id: first.id, name: first.name }, { id: second.id, name: second.name }],
      endedMessage: 'the boot layer ended before this case reported',
      start: async (report) => {
        report({ ...first });
        try {
          report({ id: first.id, name: first.name, status: 'fail', durationMs: 1, error: { name: 'Error', message: 'late' } });
        } catch (e) {
          twice = e;
        }
        report({ ...second });
      },
    });

    assert.deepStrictEqual(await session.wait(first.id), { id: 'app.test.js#0', name: 'first', status: 'pass', durationMs: 3 });
    assert.deepStrictEqual(await session.wait(second.id), { id: 'app.test.js#1', name: 'second', status: 'skip', durationMs: 0, reason: 'driver skip' });
    await session.finished();
    assert.ok(twice instanceof Error, 'the second report threw');
    assert.ok(twice.message.includes('Case app.test.js#0 reported twice'));
  });

  test('case-157 with a fail sink, a duplicate reported after every case settled lands as its own failing entry', async () => {
    const first = { id: 'app.test.js#0', name: 'first', status: 'pass', durationMs: 3 };
    const second = { id: 'app.test.js#1', name: 'second', status: 'pass', durationMs: 2 };
    const failures = [];

    const session = createCaseSession({
      cases: [{ id: first.id, name: first.name }, { id: second.id, name: second.name }],
      endedMessage: 'the boot layer ended before this case reported',
      fail: (fields) => failures.push(fields),
      start: async (report) => {
        report({ ...first });
        report({ ...second });
        report({ ...first });
      },
    });

    assert.deepStrictEqual(await session.wait(first.id), first);
    assert.deepStrictEqual(await session.wait(second.id), second);
    await session.finished();
    assert.strictEqual(failures.length, 1);
    assert.strictEqual(failures[0].id, 'app.test.js#0#twice');
    assert.strictEqual(failures[0].name, 'first');
    assert.strictEqual(failures[0].error.message, 'Case app.test.js#0 reported twice');
  });
});
