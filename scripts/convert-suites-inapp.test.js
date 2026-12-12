// scripts/convert-suites.js on the in-app forms: a desktop or extension suite naming a layer
// in, its `inApp(layer, [options], fn)` frame out. Each converted case is read back off the
// file's tree, what its run returns and what its Node check asserts, compared token by token.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const acorn = require('acorn');
const { describe, test, before, run, writeTree, escapeRegex } = require('@omega.js/devkit/test');

const CONVERTER = path.join(__dirname, 'convert-suites.js');
const HEAD = "const defineCases = require('@omega.js/devkit/test/define-cases');\n";
const DESKTOP = 'packages/desktop/src/test/suites';
const EXTENSION = 'packages/extension/src/test/suites';

// A one-case group whose spec carries the <keys> lines ahead of its description.
const build = (keys) => `${HEAD}
module.exports = defineCases({
  type: 'group',
${keys}  description: 'sums',
  tests: [
    { name: 'adds two numbers', run: (ctx) => { ctx.expect(1 + 2, 'the sum').toBe(3); } },
  ],
});
`;

const MAIN = `${HEAD}
module.exports = defineCases({
  type: 'group',
  layer: 'main',
  description: 'storage (main)',
  tests: [
    {
      name: 'set and get round-trip',
      run: (ctx) => {
        ctx.omega.storage.set('hello', 'world');
        ctx.expect(ctx.omega.storage.get('hello')).toBe('world');
      },
    },
    {
      name: 'onChange fires for the watched key',
      run: (ctx) => {
        const calls = [];
        const unsub = ctx.omega.storage.onChange('watched', (value, previous) => calls.push({ value, previous }));
        ctx.omega.storage.set('watched', 'first');
        ctx.omega.storage.set('watched', 'second');
        unsub();
        ctx.omega.storage.set('watched', 'third');
        ctx.expect(calls.length).toBe(2);
        ctx.expect(calls[1].previous).toBe('first');
      },
    },
    {
      name: 'keys lists what was set',
      run: (ctx) => {
        const keys = ctx.omega.storage.keys();
        const size = keys.length;
        ctx.expect(size).toBe(2);
        ctx.expect(keys[0]).toBe('hello');
      },
    },
  ],
});
`;

// A chained suite with hooks, state one case writes and the next reads, and a skip.
const SESSION = `${HEAD}
module.exports = defineCases({
  type: 'suite',
  layer: 'main',
  description: 'a session',
  setup: (ctx) => { ctx.omega.storage.set('session', 'open'); },
  cleanup: (ctx) => { ctx.omega.storage.clear(); },
  tests: [
    { name: 'writes the token', run: (ctx) => { ctx.state.token = ctx.omega.storage.get('session'); } },
    { name: 'reads the token', run: (ctx) => { ctx.expect(ctx.state.token).toBe('open'); } },
    { name: 'needs the network', run: (ctx) => { ctx.skip('no network in this run'); } },
  ],
});
`;

// The first case checks between two actions, so only a hand can place its return.
const HAND = `${HEAD}
module.exports = defineCases({
  type: 'group',
  layer: 'main',
  description: 'temporary keys',
  tests: [
    {
      name: 'delete after a read',
      run: (ctx) => {
        ctx.omega.storage.set('temp', 'x');
        ctx.expect(ctx.omega.storage.get('temp')).toBe('x');
        ctx.omega.storage.delete('temp');
      },
    },
    {
      name: 'has after a set',
      run: (ctx) => {
        ctx.omega.storage.set('present', 1);
        ctx.expect(ctx.omega.storage.has('present')).toBe(true);
      },
    },
    { name: 'reads in one expression', run: (ctx) => ctx.expect(ctx.omega.storage.get('k')).toBe('v') },
  ],
});
`;

// One case per refusal of the two lift rules, each kept as a hand line with its reason.
const REFUSALS = `${HEAD}
module.exports = defineCases({
  type: 'group',
  layer: 'main',
  description: 'refused lifts',
  setup: (ctx) => {
    ctx.omega.storage.clear();
    ctx.expect(ctx.omega.ready).toBe(true);
  },
  tests: [
    {
      name: 'returns early',
      run: (ctx) => {
        const stored = ctx.omega.storage.get('maybe');
        if (!stored) return;
        ctx.expect(stored).toBe('set');
      },
    },
    { name: 'reads a missing key', run: (ctx) => { ctx.expect(ctx.omega.storage.get('gone')).toBeUndefined(); } },
    {
      name: 'compares two reads',
      run: (ctx) => {
        const want = ctx.omega.storage.get('a');
        ctx.expect(ctx.omega.storage.get('b')).toBe(want);
      },
    },
    {
      name: 'compares a list to a read',
      run: (ctx) => {
        const want = ctx.omega.storage.get('a');
        const got = ctx.omega.storage.keys();
        ctx.expect(got.length).toBe(1);
        ctx.expect(got).toEqual(want);
      },
    },
    { name: 'refuses a missing key', run: (ctx) => { ctx.expect(() => ctx.omega.storage.set()).toThrow('a key'); } },
    {
      name: 'opens one window',
      run: (ctx) => {
        const first = ctx.omega.windows.main();
        const again = ctx.omega.windows.main();
        ctx.expect(again).toBe(first);
        ctx.expect(first.id).toBe(1);
      },
    },
    {
      name: 'opens a second window',
      run: (ctx) => {
        const first = ctx.omega.windows.main();
        const other = ctx.omega.windows.open();
        ctx.expect(first.id).toBe(1);
        ctx.expect(other).not.toBe(first);
      },
    },
  ],
});
`;

// A run calling assert itself: the conversion leaves it in the run with no hand line.
const RAW = `const assert = require('node:assert');
${HEAD}
module.exports = defineCases({
  type: 'group',
  layer: 'main',
  description: 'raw',
  tests: [{ name: 'raw assert', run: (ctx) => { assert.ok(ctx.omega.storage.get('k')); } }],
});
`;

// The reasons a hand line names, as the converter prints them.
const BETWEEN = 'a check between two actions: make its actual a const at that spot and return it';
const INSIDE = 'a check that is no statement of its run (inside a block, a callback, a try or an arrow body): return its facts and check them in Node by hand';
const EARLY = 'a case that returns early, where a lifted check gets no value';
const OUTSIDE = 'a check outside a case run (a hook or a helper), which runs in the app with no Node check';
const BESIDE = 'kept in place beside its case\'s hand line';
const IDENTITY = 'an identity check (toBe) between two app values, which their JSON copies never keep: return the identity as a named boolean';
const SPREAD = 'a waitFor handed a spread, which has no place in its { timeout, interval }: write those by hand';
const inApp = (name) => `a check whose wanted value reads ${name}, which lives in the app: return it beside the actual`;

const RENDERER = `${HEAD}
module.exports = defineCases({
  type: 'group',
  layer: 'renderer',
  description: 'renderer page',
  tests: [{ name: 'the body exists', run: (ctx) => { ctx.expect(Boolean(ctx.page.document.body)).toBe(true); } }],
});
`;

const BOOT_VIEW = `${HEAD}
module.exports = defineCases({
  type: 'group',
  layer: 'boot',
  view: 'popup',
  description: 'the built popup',
  tests: [{ name: 'the popup title', run: (ctx) => { ctx.expect(ctx.page.document.title).toBe('Popup'); } }],
});
`;

const WORKER = `${HEAD}
module.exports = defineCases({
  type: 'group',
  layer: 'boot',
  description: 'the live worker',
  tests: [{ name: 'the worker answers', run: async (ctx) => { const worker = await ctx.extension.worker(); ctx.expect(Boolean(worker)).toBe(true); } }],
});
`;

const RELAUNCH = `${HEAD}
module.exports = defineCases({
  type: 'group',
  layer: 'boot',
  secondLaunch: { afterLine: 'ready', env: {} },
  description: 'a second launch',
  tests: [{ name: 'the second launch quits', run: (ctx) => { ctx.expect(ctx.exits.length).toBe(1); } }],
});
`;

// The context's waitFor with a limit and a pause, with a limit, and handed a spread.
const WAITS = `${HEAD}
module.exports = defineCases({
  type: 'group',
  layer: 'main',
  description: 'waits',
  tests: [
    { name: 'waits with a limit and a pause', run: async (ctx) => { await ctx.waitFor(() => ctx.omega.ready, 2000, 50); } },
    { name: 'waits with a limit', run: async (ctx) => { await ctx.waitFor(() => ctx.omega.ready, 2000); } },
    {
      name: 'waits on a spread',
      run: async (ctx) => {
        const limits = [2000, 50];
        await ctx.waitFor(() => ctx.omega.ready, ...limits);
      },
    },
  ],
});
`;

// A run reading Node's require bare, as the old context's bodies did: on a boot frame and on a main one.
const requires = (layer, actual) => `${HEAD}
module.exports = defineCases({
  type: 'group',
  layer: '${layer}',
  description: 'reads a file',
  tests: [{ name: 'the folder exists', run: (ctx) => { const fs = require('node:fs'); ctx.expect(fs.existsSync(${actual})).toBe(true); } }],
});
`;

const FILES = {
  desktopBuild: `${DESKTOP}/build/sums.test.js`,
  desktopPlain: `${DESKTOP}/build/sums-plain.test.js`,
  extensionBuild: `${EXTENSION}/build/sums.test.js`,
  extensionPlain: `${EXTENSION}/build/sums-plain.test.js`,
  main: `${DESKTOP}/main/storage.test.js`,
  session: `${DESKTOP}/main/session.test.js`,
  hand: `${DESKTOP}/main/temporary.test.js`,
  refusals: `${DESKTOP}/main/refused.test.js`,
  raw: `${DESKTOP}/main/raw.test.js`,
  renderer: `${DESKTOP}/renderer/body.test.js`,
  bootView: `${EXTENSION}/boot/popup-view.test.js`,
  worker: `${EXTENSION}/boot/worker.test.js`,
  relaunch: `${DESKTOP}/boot/second-launch.test.js`,
  waits: `${DESKTOP}/main/waits.test.js`,
  bootRequire: `${DESKTOP}/boot/reads-file.test.js`,
  mainRequire: `${DESKTOP}/main/reads-file.test.js`,
};

const inputs = {
  [FILES.desktopBuild]: build("  layer: 'build',\n"),
  [FILES.desktopPlain]: build(''),
  [FILES.extensionBuild]: build("  layer: 'build',\n"),
  [FILES.extensionPlain]: build(''),
  [FILES.main]: MAIN,
  [FILES.session]: SESSION,
  [FILES.hand]: HAND,
  [FILES.refusals]: REFUSALS,
  [FILES.renderer]: RENDERER,
  [FILES.bootView]: BOOT_VIEW,
  [FILES.worker]: WORKER,
  [FILES.relaunch]: RELAUNCH,
  [FILES.waits]: WAITS,
  [FILES.bootRequire]: requires('boot', 'ctx.appRoot'),
  [FILES.mainRequire]: requires('main', 'ctx.omega.root'),
};

/** The converter over <dir>: its whole output. */
function convert(dir) {
  return run(process.execPath, [CONVERTER, dir]).output;
}

/** Each input file's text as it now stands under <dir>. */
function read(dir) {
  return Object.fromEntries(Object.keys(inputs).map((name) => [name, fs.readFileSync(path.join(dir, name), 'utf8')]));
}

const parse = (text) => acorn.parse(text, { ecmaVersion: 'latest', sourceType: 'script' });

/** Every node under <node> that <keep> answers true for, in source order. */
function nodesIn(node, keep, out = []) {
  if (keep(node)) out.push(node);
  for (const [key, value] of Object.entries(node)) {
    if (key === 'loc') continue;
    for (const child of [].concat(value)) {
      if (child && typeof child.type === 'string') nodesIn(child, keep, out);
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

/** <code>'s tokens, one `type:value` word each: the same for any spacing, line break or quote style. */
function tokens(code) {
  return [...acorn.tokenizer(code, { ecmaVersion: 'latest' })].map((t) => `${t.type.label}:${t.value === undefined ? '' : String(t.value)}`).join(' ');
}

/** Holds when each of <actual> is the code of the matching <expected>, read token by token. */
function sameCode(actual, expected) {
  assert.deepStrictEqual(actual.map(tokens), expected.map(tokens), `wrote:\n${actual.join('\n')}\nexpected:\n${expected.join('\n')}`);
}

/**
 * The one `@omega.js/*` require of a converted file.
 * @param {string} text - the converted file
 * @returns {{ spec: string, names: string[] }} its specifier, and the names its destructure binds
 */
function doorOf(text) {
  const found = nodesIn(parse(text), (n) => n.type === 'VariableDeclarator' && n.init && n.init.type === 'CallExpression'
    && n.init.callee.name === 'require' && /^@omega\.js\//.test(n.init.arguments[0].value));
  assert.strictEqual(found.length, 1, `one @omega.js require in\n${text}`);
  const names = found[0].id.type === 'ObjectPattern' ? found[0].id.properties.map((p) => p.key.name) : [];
  return { spec: found[0].init.arguments[0].value, names };
}

/**
 * The one `inApp(...)` call of a converted file, read off its tree.
 * @param {string} text - the converted file
 * @returns {{ layer: string, options: string|null, fn: object, handed: string[], body: object[], cases: object[] }} its layer,
 *   its options' text, its function, the names that function destructures (sorted), its statements, and each `test(...)`
 *   in it as `{ call, name, run, check, arity, stepped }`, a run handed through the steps() chain unwrapped
 */
function frameOf(text) {
  const calls = nodesIn(parse(text), (n) => n.type === 'CallExpression' && n.callee.name === 'inApp');
  assert.strictEqual(calls.length, 1, `one inApp frame in\n${text}`);
  const args = calls[0].arguments;
  const fn = args[args.length - 1];
  const body = fn.body.body;
  const chain = nodesIn(fn.body, (n) => n.type === 'VariableDeclarator' && n.init && n.init.type === 'CallExpression' && n.init.callee.name === 'steps');
  const step = chain.length === 1 ? chain[0].id.name : null;
  const cases = nodesIn(fn.body, (n) => n.type === 'CallExpression' && n.callee.name === 'test').map((call) => {
    const [name, runArg, check] = call.arguments;
    const stepped = runArg.type === 'CallExpression' && runArg.callee.name === step;
    return { call, name: name.value, run: stepped ? runArg.arguments[0] : runArg, check, arity: call.arguments.length, stepped };
  });
  return {
    layer: args[0].value,
    options: args.length === 3 ? text.slice(args[1].start, args[1].end) : null,
    fn,
    handed: fn.params[0].properties.map((p) => p.key.name).sort(),
    body,
    cases,
  };
}

/** The frame's case named <name>. */
function caseOf(frame, name) {
  const found = frame.cases.find((c) => c.name === name);
  assert.ok(found, `a case named ${name} among ${frame.cases.map((c) => c.name).join(', ')}`);
  return found;
}

/**
 * What a run does and hands back, as text.
 * @returns {{ actions: string[], returned: string }} its statements ahead of its return, and the returned expression
 */
function liftOf(text, fn) {
  const slice = (n) => text.slice(n.start, n.end);
  if (fn.body.type !== 'BlockStatement') return { actions: [], returned: slice(fn.body) };
  const statements = fn.body.body;
  const last = statements[statements.length - 1];
  assert.strictEqual(last && last.type, 'ReturnStatement', `a run ending on its return:\n${slice(fn)}`);
  return { actions: statements.slice(0, -1).map(slice), returned: slice(last.argument) };
}

/** The `assert.*(...)` calls under <node>, as text, in order. */
function assertsOf(text, node) {
  return nodesIn(node, (n) => n.type === 'CallExpression' && n.callee.type === 'MemberExpression' && n.callee.object.name === 'assert')
    .map((n) => text.slice(n.start, n.end));
}

/** The names a returned object or a destructured parameter lists, sorted. */
const keysOf = (node) => node.properties.map((p) => p.key.name).sort();

/** The message a run's first statement throws when that statement is `throw new Error('<message>')`, else null. */
function firstThrow(fn) {
  const lead = fn.body.type === 'BlockStatement' ? fn.body.body[0] : null;
  return lead && lead.type === 'ThrowStatement' ? lead.argument.arguments[0].value : null;
}

describe('the converter on in-app suites', () => {
  let first;
  let afterFirst;
  let afterSecond;

  before(() => {
    const dir = writeTree(inputs, 'convert-inapp-');
    first = convert(dir);
    afterFirst = read(dir);
    convert(dir);
    afterSecond = read(dir);
  });

  // The output lines naming <name>, joined.
  const said = (name) => first.split('\n').filter((line) => line.includes(name)).join('\n');

  // The hand lines the first run listed for <name>, each `{ line, why, text }`: the written line it names, trimmed.
  const handsOf = (name) => first.split('\n')
    .map((line) => line.match(new RegExp(`^hand \\S*${escapeRegex(name)}:(\\d+) (.+)$`)))
    .filter(Boolean)
    .map(([, line, why]) => ({ line: Number(line), why, text: afterFirst[name].split('\n')[Number(line) - 1].trim() }));

  // Holds when the case <caseName> of <name> lists exactly the <expected> `[why, check]` hand lines, each line holding its
  // check, and its run throws first naming every reason but BESIDE, in order.
  function sameHands(name, caseName, expected) {
    const text = afterFirst[name];
    const found = caseOf(frameOf(text), caseName);
    const lineOf = (pos) => text.slice(0, pos).split('\n').length;
    const hands = handsOf(name).filter(({ line }) => line >= lineOf(found.call.start) && line <= lineOf(found.call.end));
    assert.deepStrictEqual(hands.map(({ why }) => why), expected.map(([why]) => why), first);
    hands.forEach(({ text: written }, i) => assert.ok(written.includes(expected[i][1]), `hand line ${i} of ${caseName} holds ${expected[i][1]}:\n${text}`));
    const reasons = [...new Set(expected.map(([why]) => why).filter((why) => why !== BESIDE))].join('; ');
    assert.strictEqual(firstThrow(found.run), `hand line: ${reasons}`, text);
  }

  test('a build-layer suite converts as the same suite with no layer would, onto its framework door', () => {
    for (const [built, plain, door] of [
      [FILES.desktopBuild, FILES.desktopPlain, '@omega.js/desktop/test'],
      [FILES.extensionBuild, FILES.extensionPlain, '@omega.js/extension/test'],
    ]) {
      assert.notStrictEqual(afterFirst[plain], inputs[plain], first);
      assert.strictEqual(afterFirst[built], afterFirst[plain], `${built} in\n${first}`);
      assert.strictEqual(doorOf(afterFirst[built]).spec, door);
    }
  });

  test('a desktop main suite becomes a sync inApp main frame handing test and omega, from the desktop door', () => {
    const text = afterFirst[FILES.main];
    const frame = frameOf(text);
    assert.strictEqual(frame.layer, 'main');
    assert.strictEqual(frame.options, null);
    assert.strictEqual(frame.fn.async, false);
    assert.deepStrictEqual(frame.handed, ['omega', 'test']);
    assert.deepStrictEqual(frame.cases.map((c) => c.name), ['set and get round-trip', 'onChange fires for the watched key', 'keys lists what was set']);
    assert.strictEqual(doorOf(text).spec, '@omega.js/desktop/test');
    assert.ok(doorOf(text).names.includes('inApp'), text);
    assert.doesNotMatch(text, /\bctx\b/, text);
  });

  test('a desktop renderer suite becomes an inApp renderer frame handing test and page', () => {
    const frame = frameOf(afterFirst[FILES.renderer]);
    assert.strictEqual(frame.layer, 'renderer');
    assert.strictEqual(frame.options, null);
    assert.deepStrictEqual(frame.handed, ['page', 'test']);
    assert.deepStrictEqual(frame.cases.map((c) => c.name), ['the body exists']);
  });

  test('a boot suite naming a view passes that view as the frame options, handing test and page', () => {
    const text = afterFirst[FILES.bootView];
    const frame = frameOf(text);
    assert.strictEqual(frame.layer, 'boot');
    sameCode([frame.options || ''], ["{ view: 'popup' }"]);
    assert.deepStrictEqual(frame.handed, ['page', 'test']);
    assert.strictEqual(doorOf(text).spec, '@omega.js/extension/test');
  });

  test('one check lifts to a run returning its actual and a check asserting on the value', () => {
    const text = afterFirst[FILES.main];
    const one = caseOf(frameOf(text), 'set and get round-trip');
    assert.strictEqual(one.run.params.length, 0, text);
    const { actions, returned } = liftOf(text, one.run);
    sameCode(actions, ["omega.storage.set('hello', 'world');"]);
    sameCode([returned], ["omega.storage.get('hello')"]);
    assert.ok(one.check, text);
    sameCode(one.check.params.map((p) => text.slice(p.start, p.end)), ['value']);
    sameCode(assertsOf(text, one.check), ["assert.strictEqual(value, 'world')"]);
  });

  test('several checks on one local name return it in an object, the check destructuring it and keeping each assert in order', () => {
    const text = afterFirst[FILES.main];
    const calls = caseOf(frameOf(text), 'onChange fires for the watched key');
    const { actions, returned } = liftOf(text, calls.run);
    sameCode(actions, [
      'const calls = [];',
      "const unsub = omega.storage.onChange('watched', (value, previous) => calls.push({ value, previous }));",
      "omega.storage.set('watched', 'first');",
      "omega.storage.set('watched', 'second');",
      'unsub();',
      "omega.storage.set('watched', 'third');",
    ]);
    sameCode([returned], ['{ calls }']);
    sameCode(calls.check.params.map((p) => text.slice(p.start, p.end)), ['{ calls }']);
    sameCode(assertsOf(text, calls.check), ['assert.strictEqual(calls.length, 2)', "assert.strictEqual(calls[1].previous, 'first')"]);
  });

  test('checks on two local names return both and destructure both, each assert in its old order', () => {
    const text = afterFirst[FILES.main];
    const keys = caseOf(frameOf(text), 'keys lists what was set');
    const last = keys.run.body.body[keys.run.body.body.length - 1];
    assert.strictEqual(last.type, 'ReturnStatement', text);
    assert.deepStrictEqual(keysOf(last.argument), ['keys', 'size'], text);
    assert.deepStrictEqual(keysOf(keys.check.params[0]), ['keys', 'size'], text);
    sameCode(assertsOf(text, keys.check), ['assert.strictEqual(size, 2)', "assert.strictEqual(keys[0], 'hello')"]);
  });

  test('a check between two actions is listed as a hand line with its reason, and its file still gets its frame', () => {
    const text = afterFirst[FILES.hand];
    const frame = frameOf(text);
    assert.strictEqual(frame.layer, 'main');
    assert.deepStrictEqual(frame.cases.map((c) => c.name), ['delete after a read', 'has after a set', 'reads in one expression']);
    sameCode([liftOf(text, caseOf(frame, 'has after a set').run).returned], ["omega.storage.has('present')"]);
    assert.match(said(FILES.hand), new RegExp(`^converted \\S*${escapeRegex(FILES.hand)} `, 'm'), first);
    sameHands(FILES.hand, 'delete after a read', [[BETWEEN, "assert.strictEqual(omega.storage.get('temp'), 'x');"]]);
    sameHands(FILES.hand, 'reads in one expression', [[INSIDE, "assert.strictEqual(omega.storage.get('k'), 'v')"]]);
  });

  test('a hand case throws first naming its reason, so it fails even in a realm where its kept assert passes', async () => {
    const text = afterFirst[FILES.hand];
    for (const [caseName, why] of [['delete after a read', BETWEEN], ['reads in one expression', INSIDE]]) {
      const { run: fn } = caseOf(frameOf(text), caseName);
      const store = new Map([['k', 'v']]);
      const omega = { storage: { set: (key, value) => store.set(key, value), get: (key) => store.get(key), delete: (key) => store.delete(key) } };
      const runCase = vm.runInNewContext(`(${text.slice(fn.start, fn.end)})`, { assert, omega });
      await assert.rejects(async () => runCase(), { message: `hand line: ${why}` }, `${caseName}:\n${text}`);
    }
  });

  test('a case that returns early keeps its check as a hand line naming the early return', () => {
    sameHands(FILES.refusals, 'returns early', [[EARLY, "assert.strictEqual(stored, 'set');"]]);
  });

  test('one check that passes on undefined is a hand line, since no returned value carries undefined', () => {
    sameHands(FILES.refusals, 'reads a missing key', [['a check that passes on undefined, which no returned value carries', "assert.strictEqual(omega.storage.get('gone'), undefined);"]]);
  });

  test('one check whose wanted value is an app name is a hand line naming that name', () => {
    sameHands(FILES.refusals, 'compares two reads', [[inApp('want'), "assert.strictEqual(omega.storage.get('b'), want);"]]);
  });

  test('of several checks, one whose wanted value is an app name no actual returns is a hand line naming it, the rest kept beside', () => {
    sameHands(FILES.refusals, 'compares a list to a read', [
      [BESIDE, 'assert.strictEqual(got.length, 1);'],
      [inApp('want'), 'assert.deepStrictEqual(got, want);'],
    ]);
  });

  test('a toThrow is a hand line, its message read in the app by the handed thrownBy', () => {
    sameHands(FILES.refusals, 'refuses a missing key', [[
      'a toThrow: return thrownBy(fn) from the app, the message or null, and assert.match it in Node',
      "assert.throws(() => omega.storage.set(), { message: /a key/ });",
    ]]);
  });

  test('a toBe or not.toBe between two app values is a hand line, since two JSON copies are never one object', () => {
    sameHands(FILES.refusals, 'opens one window', [[IDENTITY, 'assert.strictEqual(again, first);'], [BESIDE, 'assert.strictEqual(first.id, 1);']]);
    sameHands(FILES.refusals, 'opens a second window', [[BESIDE, 'assert.strictEqual(first.id, 1);'], [IDENTITY, 'assert.notStrictEqual(other, first);']]);
  });

  test('a check in a hook is a hand line, the hook throwing first naming it', () => {
    const text = afterFirst[FILES.refusals];
    const hook = frameOf(text).body.find((s) => s.type === 'ExpressionStatement' && s.expression.callee.name === 'before');
    assert.ok(hook, text);
    assert.strictEqual(firstThrow(hook.expression.arguments[0]), `hand line: ${OUTSIDE}`, text);
    const hands = handsOf(FILES.refusals).filter(({ why }) => why === OUTSIDE);
    assert.deepStrictEqual(hands.map(({ text: written }) => written), ['assert.strictEqual(omega.ready, true);'], first);
  });

  test('a check the conversion would leave in a case run with no hand line stops the converter, its file left as it was', () => {
    const dir = writeTree({ [FILES.raw]: RAW }, 'convert-inapp-raw-');
    const { status, output } = run(process.execPath, [CONVERTER, dir]);
    assert.strictEqual(status, 1, output);
    assert.ok(output.includes('Error: convert-suites-inapp: line 6 checks inside a case run with no hand line'), output);
    assert.strictEqual(fs.readFileSync(path.join(dir, FILES.raw), 'utf8'), RAW);
  });

  test('state a case writes becomes a let at the top of the frame, read and written by its own name', () => {
    const text = afterFirst[FILES.session];
    const frame = frameOf(text);
    const firstCase = frame.body.findIndex((s) => nodesIn(s, (n) => n.type === 'CallExpression' && n.callee.name === 'test').length > 0);
    const lets = frame.body.slice(0, firstCase).filter((s) => s.type === 'VariableDeclaration' && s.kind === 'let');
    assert.deepStrictEqual(lets.flatMap((s) => s.declarations.map((d) => [d.id.name, d.init])), [['token', null]], text);
    assert.doesNotMatch(text, /\bstate\b/, text);
    const writes = caseOf(frame, 'writes the token');
    assert.strictEqual(writes.arity, 2, text);
    sameCode([text.slice(writes.run.body.start, writes.run.body.end)], ["{ token = omega.storage.get('session'); }"]);
    sameCode([liftOf(text, caseOf(frame, 'reads the token').run).returned], ['token']);
  });

  test('a case calling ctx.skip(reason) returns t.skip(reason) from its own t', () => {
    const text = afterFirst[FILES.session];
    const skips = caseOf(frameOf(text), 'needs the network');
    sameCode(skips.run.params.map((p) => text.slice(p.start, p.end)), ['t']);
    const returns = nodesIn(skips.run.body, (n) => n.type === 'ReturnStatement').map((n) => text.slice(n.start, n.end));
    sameCode(returns, ["return t.skip('no network in this run');"]);
  });

  test('the context waitFor\'s limit and pause become the handed waitFor\'s { timeout, interval }', () => {
    const text = afterFirst[FILES.waits];
    const frame = frameOf(text);
    const body = (name) => text.slice(caseOf(frame, name).run.body.start, caseOf(frame, name).run.body.end);
    assert.deepStrictEqual(frame.handed, ['omega', 'test', 'waitFor']);
    sameCode([body('waits with a limit and a pause')], ['{ await waitFor(() => omega.ready, { timeout: 2000, interval: 50 }); }']);
    sameCode([body('waits with a limit')], ['{ await waitFor(() => omega.ready, { timeout: 2000 }); }']);
  });

  test('a waitFor handed a spread is a hand line, its run throwing first, since a spread has no place in its options', () => {
    sameHands(FILES.waits, 'waits on a spread', [[SPREAD, 'await waitFor(() => omega.ready, ...limits);']]);
  });

  test('a bare require in a boot run is handed by the frame, and a main file, loaded whole in the app, keeps its own', () => {
    assert.deepStrictEqual(frameOf(afterFirst[FILES.bootRequire]).handed, ['appRoot', 'require', 'test']);
    assert.deepStrictEqual(frameOf(afterFirst[FILES.mainRequire]).handed, ['omega', 'test']);
  });

  test('a suite of type suite chains every case through steps() from the frame', () => {
    const frame = frameOf(afterFirst[FILES.session]);
    assert.ok(frame.handed.includes('steps'), frame.handed.join(', '));
    assert.deepStrictEqual(frame.cases.map((c) => [c.name, c.stepped]), [
      ['writes the token', true], ['reads the token', true], ['needs the network', true],
    ]);
  });

  test('setup and cleanup become the frame before and after, their context reads now omega', () => {
    const text = afterFirst[FILES.session];
    const frame = frameOf(text);
    assert.deepStrictEqual(frame.handed, ['after', 'before', 'omega', 'steps', 'test']);
    const hook = (word) => {
      const found = frame.body.filter((s) => s.type === 'ExpressionStatement' && s.expression.type === 'CallExpression' && s.expression.callee.name === word);
      assert.strictEqual(found.length, 1, `one ${word} in\n${text}`);
      const fn = found[0].expression.arguments[0];
      return text.slice(fn.body.start, fn.body.end);
    };
    sameCode([hook('before')], ["{ omega.storage.set('session', 'open'); }"]);
    sameCode([hook('after')], ['{ omega.storage.clear(); }']);
  });

  test('an extension boot suite with no view and a desktop secondLaunch suite are refused naming their form, and left byte for byte', () => {
    for (const [name, form] of [[FILES.worker, /\bview\b/], [FILES.relaunch, /\bsecondLaunch\b/]]) {
      assert.strictEqual(afterFirst[name], inputs[name], name);
      const left = said(name).match(new RegExp(`^left \\S*${escapeRegex(name)}:\\d+ (.+)$`, 'm'));
      assert.ok(left, `a left line for ${name} in\n${first}`);
      assert.match(left[1], form, first);
    }
  });

  test('a second run changes nothing', () => {
    assert.notStrictEqual(afterFirst[FILES.main], MAIN, first);
    assert.deepStrictEqual(afterSecond, afterFirst);
  });

  test('no assert or expect is left inside the run of a fully converted case', () => {
    for (const name of [FILES.main, FILES.session, FILES.renderer, FILES.bootView]) {
      for (const { name: caseName, run: fn } of frameOf(afterFirst[name]).cases) {
        const named = nodesIn(fn, (n) => n.type === 'Identifier' && (n.name === 'assert' || n.name === 'expect'));
        assert.deepStrictEqual(named.map((n) => n.name), [], `${caseName} in ${name}:\n${afterFirst[name]}`);
      }
    }
  });
});

describe('the names a desktop frame hands', () => {
  // A main suite reading page, a name the desktop main driver does not list.
  const READS_PAGE = `${HEAD}
module.exports = defineCases({
  type: 'group',
  layer: 'main',
  description: 'reads the page',
  tests: [
    { name: 'reads the page title', run: (ctx) => { ctx.expect(ctx.page.document.title).toBe('harness'); } },
  ],
});
`;

  test('are the desktop driver\'s helpers list: a name it does not list is refused, and the same name once listed is handed', () => {
    const { convertText } = require('./convert-suites.js');
    const drivers = require('../packages/desktop/src/test/drivers.js');
    const file = path.join(DESKTOP, 'main', 'reads-page.test.js');

    assert.throws(() => convertText(READS_PAGE, file), { message: 'reads page, which the main layer does not hand' });
    // The list is this file process's own module object, so the added name reaches no other run.
    drivers.main.helpers.push('page');
    assert.deepStrictEqual(frameOf(convertText(READS_PAGE, file).text).handed, ['page', 'test']);
  });

  test('on boot with a view are the driver\'s viewHelpers list in place of its helpers', () => {
    const { convertText } = require('./convert-suites.js');
    const drivers = require('../packages/desktop/src/test/drivers.js');
    const file = path.join(DESKTOP, 'boot', 'view-root.test.js');
    const readsInView = (actual) => `${HEAD}
module.exports = defineCases({
  type: 'group',
  layer: 'boot',
  view: 'main',
  description: 'the main view',
  tests: [{ name: 'reads it', run: (ctx) => { ctx.expect(Boolean(${actual})).toBe(true); } }],
});
`;

    assert.deepStrictEqual(frameOf(convertText(readsInView('ctx.page.document'), file).text).handed, ['page', 'test']);
    assert.throws(() => convertText(readsInView('ctx.appRoot'), file), { message: 'reads appRoot, which the boot layer does not hand' });
    // The list is this file process's own module object, so the added name reaches no other run.
    drivers.boot.viewHelpers.push('appRoot');
    assert.deepStrictEqual(frameOf(convertText(readsInView('ctx.appRoot'), file).text).handed, ['appRoot', 'test']);
  });
});

describe('the layer rows', () => {
  test('a door naming a framework with no layer rows throws, naming it and every framework that has them', () => {
    const { inAppOf } = require('./convert-suites-inapp.js');
    const spec = { type: 'ObjectExpression', properties: [] };

    assert.throws(() => inAppOf({ spec, door: '@omega.js/client/test' }), { message: 'Unknown test framework "client" (known: desktop, extension, web, backend, node)' });
  });
});
