// Contract cases for src/test/run-case.js: spec normalization, the one ctx, and the
// case and suite run loop every layer shares.
//
// Each case builds its own small spec, normalizes it against this file's path, and runs
// it with the real expect, collecting the reported events.

const jetpack = require('fs-jetpack');
const path = require('node:path');
const vm = require('node:vm');
const { describe, test, expect: check } = require('@omega.js/devkit/test');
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
      check(normalized.file, form).toBe(FILE);
      check(normalized.layer, form).toBeUndefined();
      check(normalized.cases.map((c) => c.id), form).toStrictEqual([`${FILE}#0`, `${FILE}#1`]);
      check(normalized.cases.map((c) => c.index), form).toStrictEqual([0, 1]);
      check(normalized.cases.map((c) => c.name), form).toStrictEqual(['first', 'second']);
      check(normalized.cases[0].run, form).toBe(first);
      check(normalized.cases[1].run, form).toBe(second);
    }

    const standalone = normalizeSpec({ description: 'standalone', run: first }, { file: FILE });
    check(standalone.file).toBe(FILE);
    check(standalone.layer).toBeUndefined();
    check(standalone.cases.length).toBe(1);
    check(standalone.cases[0].id).toBe(`${FILE}#0`);
    check(standalone.cases[0].index).toBe(0);
    check(standalone.cases[0].name).toBe('standalone');
    check(standalone.cases[0].run).toBe(first);
  });

  test('case-23 normalizeSpec names an unnamed case step-<index + 1>', () => {
    const normalized = normalizeSpec([{ run: () => {} }, { run: () => {} }], { file: FILE });
    check(normalized.cases.map((c) => c.name)).toStrictEqual(['step-1', 'step-2']);
  });

  test('case-24 a suite reports every case after the first failure as skipped', async () => {
    const events = await runSpec({
      type: 'suite',
      description: 'stops',
      tests: [{ name: 'a', run: () => {} }, { name: 'b', run: fail }, { name: 'c', run: () => {} }],
    });
    check(events.map((e) => e.status)).toStrictEqual(['pass', 'fail', 'skip']);
    check(events[2].reason).toBe('suite stopped');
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
    check(ran).toStrictEqual(['a', 'b', 'c']);
    check(events.map((e) => e.status)).toStrictEqual(['pass', 'fail', 'pass']);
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
    check(events.map((e) => e.status)).toStrictEqual(['pass', 'pass']);
    check(seen).toBe(42);
  });

  test('case-27 ctx.skip reports the case skipped with its reason', async () => {
    const events = await runSpec([{ name: 'skips', run: (inner) => inner.skip('why') }]);
    check(events.length).toBe(1);
    check(events[0].status).toBe('skip');
    check(events[0].reason).toBe('why');
  });

  test('case-27 a ctx.skip in a suite skips every later case with its reason; a group runs on', async () => {
    const ran = [];
    const tests = () => [
      { name: 'a', run: (inner) => inner.skip('no paid product') },
      { name: 'b', run: () => ran.push('b') },
      { name: 'c', run: () => ran.push('c') },
    ];

    const suiteEvents = await runSpec({ type: 'suite', description: 'stops on skip', tests: tests() });
    check(suiteEvents.map((e) => e.status)).toStrictEqual(['skip', 'skip', 'skip']);
    check(suiteEvents.map((e) => e.reason)).toStrictEqual(['no paid product', 'no paid product', 'no paid product']);
    check(ran).toStrictEqual([]);

    const groupEvents = await runSpec({ type: 'group', description: 'keeps going', tests: tests() });
    check(groupEvents.map((e) => e.status)).toStrictEqual(['skip', 'pass', 'pass']);
    check(ran).toStrictEqual(['b', 'c']);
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
    check(events.map((e) => e.status)).toStrictEqual(['fail', 'skip', 'skip', 'pass']);
    check(events[0].error.message).toBe('this case fails');
    check(events[1].reason).toBe('the stack did not boot: port taken');
    check(events[2].reason).toBe('the stack did not boot: port taken');
    check(ran).toStrictEqual(['unflagged']);
  });

  test('case-28 a case with skip never runs its body', async () => {
    let ran = false;
    const events = await runSpec([{ name: 'later', skip: 'later', run: () => { ran = true; } }]);
    check(ran).toBe(false);
    check(events.length).toBe(1);
    check(events[0].status).toBe('skip');
  });

  test('case-29 a case slower than its timeout fails with Test timeout', async () => {
    const events = await runSpec([{
      name: 'slow',
      timeout: 30,
      run: () => new Promise((resolve) => setTimeout(resolve, 300)),
    }]);
    check(events[0].status).toBe('fail');
    check(events[0].error.message).toContain('Test timeout');
  });

  test('case-30 a failing case event carries a stack naming the suite file', async () => {
    const events = await runSpec([{ name: 'fails', run: fail }]);
    check(events[0].status).toBe('fail');
    check(events[0].error.stack).toContain(FILE);
  });

  test('case-31 a throwing case cleanup leaves the case passing', async () => {
    const events = await runSpec([{
      name: 'messy',
      run: () => {},
      cleanup: () => {
        throw new Error('cleanup broke');
      },
    }]);
    check(events.length).toBe(1);
    check(events[0].status).toBe('pass');
  });

  test('case-32 waitFor resolves with the first truthy value', async () => {
    let calls = 0;
    const value = await waitFor(() => {
      calls += 1;
      return calls === 3 ? 'ready' : false;
    }, 1000, 5);
    check(value).toBe('ready');
    check(calls).toBe(3);
  });

  test('case-32 waitFor rejects with the timeout message', async () => {
    let reason = null;
    try {
      await waitFor(() => false, 50, 5);
    } catch (error) {
      reason = error;
    }
    if (!reason) throw new Error('expected waitFor to reject, and it resolved');
    check(reason.message).toBe('waitFor timed out after 50ms');
  });

  test('case-33 createContext builds the one ctx with every extra', () => {
    const state = {};
    const page = { kind: 'page' };
    const built = createContext({ expect, state, layer: 'view', extras: { page, http: 'h' } });

    check(built.expect).toBe(expect);
    check(built.waitFor).toBeTypeOf('function');
    check(built.state).toBe(state);
    check(built.layer).toBe('view');
    check(built.skip).toBeTypeOf('function');
    check(built.page).toBe(page);
    check(built.http).toBe('h');

    let thrown = null;
    try {
      built.skip('why');
    } catch (error) {
      thrown = error;
    }
    check(thrown).toBeInstanceOf(SkipError);
  });

  test('case-79 expect.js and run-case.js run inlined in a context with no module system', async () => {
    const source = ['expect.js', 'run-case.js']
      .map((name) => jetpack.read(path.join(SOURCE_DIR, name)))
      .join('\n');
    const context = vm.createContext({ setTimeout, clearTimeout, setInterval, clearInterval, console });
    vm.runInContext(source, context);
    const inlined = vm.runInContext('({ expect, runSuite, normalizeSpec, waitFor })', context);

    for (const [name, value] of Object.entries(inlined)) {
      check(typeof value, name).toBe('function');
    }

    const events = [];
    const suite = inlined.normalizeSpec([{ name: 'inlined', run: (inner) => inner.expect(1).toBe(1) }], { file: FILE });
    await inlined.runSuite(suite, {
      expect: inlined.expect,
      extras: {},
      defaultTimeout: 5000,
      report: (event) => events.push(event),
    });
    check(events.length).toBe(1);
    check(events[0].status).toBe('pass');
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
    check(suiteEvents.map((e) => e.status)).toStrictEqual(['skip', 'skip']);
    check(suiteEvents.map((e) => e.reason)).toStrictEqual(['skipped', 'skipped']);

    const caseEvents = await runSpec([{ name: 'a', skip: true, run: body }]);
    check(caseEvents.length).toBe(1);
    check(caseEvents[0].status).toBe('skip');
    check(caseEvents[0].reason).toBe('skipped');
    check(ran).toBe(false);
  });

  test('case-81 waitFor takes the default timeout for 0 or null', async () => {
    for (const timeoutMs of [0, null]) {
      let calls = 0;
      const value = await waitFor(() => {
        calls += 1;
        return calls === 2 ? 'ready' : false;
      }, timeoutMs);
      check(value, String(timeoutMs)).toBe('ready');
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
    check(thrown.message).toContain(FILE);

    const standalone = normalizeSpec({ description: 'has a run', run: () => {} }, { file: FILE });
    check(standalone.cases.length).toBe(1);
  });

  test('case-85 normalizeSpec throws naming the file and the case on a listed case with no run', () => {
    const spec = { type: 'group', tests: [{ name: 'fine', run: () => {} }, { name: 'old inspect form', inspect: () => {} }] };
    check(() => normalizeSpec(spec, { file: FILE })).toThrow(`${FILE}: case 1 (old inspect form) has no \`run\` function`);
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
      check(() => normalizeSpec(spec, { file: FILE }), form).toThrow(rule);
    }

    check(normalizeSpec({ layer: 'boot', view: 'main', tests: [{ name: 'a', run }] }, { file: FILE }).view).toBe('main');
    check(normalizeSpec({ layer: 'boot', view: 'main', description: 'standalone', run }, { file: FILE }).cases[0].view).toBe('main');
  });

  test('case-116 a suite keeps its own keys, and an extras function sees them on info.suite', async () => {
    const spec = { type: 'suite', description: 'admin suite', auth: 'admin', tests: [{ name: 'only', run: () => {} }] };
    const normalized = normalizeSpec(spec, { file: FILE });
    check(normalized.auth).toBe('admin');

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
    check(events.map((e) => e.status)).toStrictEqual(['pass']);
    check(seen).toStrictEqual(['admin']);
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

    check(await session.wait(first.id)).toStrictEqual({ id: 'app.test.js#0', name: 'first', status: 'pass', durationMs: 3 });
    check(await session.wait(second.id)).toStrictEqual({ id: 'app.test.js#1', name: 'second', status: 'skip', durationMs: 0, reason: 'driver skip' });
    await session.finished();
    check(twice, 'the second report threw').toBeInstanceOf(Error);
    check(twice.message).toContain('Case app.test.js#0 reported twice');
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

    check(await session.wait(first.id)).toStrictEqual(first);
    check(await session.wait(second.id)).toStrictEqual(second);
    await session.finished();
    check(failures.length).toBe(1);
    check(failures[0].id).toBe('app.test.js#0#twice');
    check(failures[0].name).toBe('first');
    check(failures[0].error.message).toBe('Case app.test.js#0 reported twice');
  });
});
