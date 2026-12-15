// scripts/convert-suites.js: defineCases files in, suites in the new shape out.
// Each world is a scratch folder of input files; a converted world is then run
// under the kit's runner, reaching the door through a link to devkit.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {
  describe, test, before, writeTree, writeLinkedTree, run, fileBlock, marksOf, failureOf, runKitFixture,
} = require('@omega.js/devkit/test');
const { convertFolder } = require('./convert-suites');

const CONVERTER = path.join(__dirname, 'convert-suites.js');
const DEVKIT = path.join(__dirname, '..', 'packages', 'devkit');
const KIT = path.join(path.dirname(require.resolve('workkit-core/test')), '..');
const ASSERT_LINE = "const assert = require('node:assert/strict');";
// devkit's whole-process scratch home, by package name or by a framework's vendored path.
const TEMP_HOME = /devkit\/test\/temp-home(\.js)?$/;

const HEAD = "const defineCases = require('@omega.js/devkit/test/define-cases');\n";

// A file appending each step it reaches to a log beside it.
const NOTE = `${HEAD}const fs = require('node:fs');
const path = require('node:path');
const note = (log, line) => fs.appendFileSync(path.join(__dirname, log), line + '\\n');
`;

const GROUP = `${HEAD}
module.exports = defineCases({
  type: 'group',
  description: 'sums',
  tests: [
    {
      name: 'zeta adds two numbers',
      run: ({ expect }) => {
        expect(1 + 2, 'the sum').toBe(3);
      },
    },
    {
      name: 'alpha compares lists',
      run: (ctx) => {
        ctx.expect(['a', 'b']).toEqual(['a', 'b']);
      },
    },
    {
      name: 'mid reads a string',
      run: async ({ expect }) => {
        expect('omega').toMatch(/meg/);
      },
    },
  ],
});
`;

const FLOW = `${HEAD}
module.exports = defineCases({
  type: 'suite',
  description: 'a signup',
  tests: [
    { name: 'open the form', run: () => {} },
    { name: 'send the form', run: ({ expect }) => { expect('sent').toBe('sent'); } },
    { name: 'close the form', run: () => {} },
  ],
});
`;

// A three-step checkout whose second step fails, as a suite or as a group.
const checkout = (type) => `${HEAD}
module.exports = defineCases({
  type: '${type}',
  description: 'a checkout',
  tests: [
    { name: 'open the cart', run: () => {} },
    { name: 'pay', run: ({ expect }) => { expect('declined', 'the payment').toBe('paid'); } },
    { name: 'send the receipt', run: () => {} },
  ],
});
`;

const HOOKS = `${NOTE}
module.exports = defineCases({
  type: 'group',
  description: 'hooks',
  setup: () => { note('hooks.log', 'setup'); },
  cleanup: () => { note('hooks.log', 'cleanup'); },
  tests: [
    { name: 'first case', run: () => { note('hooks.log', 'first case'); } },
    { name: 'second case', run: () => { note('hooks.log', 'second case'); } },
  ],
});
`;

const SKIP = `${HEAD}
module.exports = defineCases({
  type: 'group',
  description: 'skips',
  tests: [
    { name: 'needs the network', run: (ctx) => { ctx.skip('no network in this run'); } },
    { name: 'runs offline', run: () => {} },
  ],
});
`;

const AFTER = `${NOTE}
module.exports = defineCases({
  type: 'group',
  description: 'afters',
  tests: [
    {
      name: 'opens a handle',
      run: (ctx) => {
        ctx.after(() => { note('after.log', 'after'); });
        note('after.log', 'body');
      },
    },
  ],
});
`;

const STATE = `${HEAD}
module.exports = defineCases({
  type: 'group',
  description: 'state',
  tests: [
    { name: 'writes the total', run: (ctx) => { ctx.state.total = 3; } },
    { name: 'reads the total', run: ({ expect, state }) => { expect(state.total).toBe(3); } },
  ],
});
`;

// Each check in a pair that passes and one that fails, as devkit's expect read them.
const CHECKS = `${HEAD}
const declined = () => { const error = new Error('declined'); error.code = 'card'; throw error; };

module.exports = defineCases({
  type: 'group',
  description: 'checks',
  tests: [
    { name: 'equal values are equal', run: ({ expect }) => { expect({ a: 1, b: [2] }).toEqual({ a: 1, b: [2] }); } },
    { name: 'an undefined key is not a missing one', run: ({ expect }) => { expect({ a: undefined }).toEqual({}); } },
    { name: 'a validator answering true', run: ({ expect }) => { expect(declined).toThrow((error) => error.code === 'card'); } },
    { name: 'a validator answering false', run: ({ expect }) => { expect(declined).toThrow((error) => error.code === 'bank'); } },
    { name: 'an object the error matches', run: ({ expect }) => { expect(declined).toThrow({ code: 'card', message: /decl/ }); } },
    { name: 'an object the error does not match', run: ({ expect }) => { expect(declined).toThrow({ message: 'declined', code: 'bank' }); } },
    { name: 'an async function that rejects', run: async ({ expect }) => { await expect(async () => declined()).toThrow(/declined/); } },
    { name: 'an async function that resolves', run: async ({ expect }) => { await expect(async () => 'paid').toThrow(/declined/); } },
    { name: 'a list holding the value', run: ({ expect }) => { expect(['a', 'b']).toContain('b'); } },
    { name: 'a list without the value', run: ({ expect }) => { expect(['a', 'b']).toContain('c'); } },
  ],
});
`;

const WAITS = `${HEAD}
module.exports = defineCases({
  type: 'group',
  description: 'waits',
  tests: [
    {
      name: 'a condition true on a later poll',
      run: async (ctx) => {
        let polls = 0;
        await ctx.waitFor(() => { polls += 1; return polls >= 3; });
      },
    },
    { name: 'a condition never true', run: async ({ waitFor }) => { await waitFor(() => false, 300); } },
  ],
});
`;

const OPTIONS = `${HEAD}
module.exports = defineCases({
  type: 'group',
  description: 'options',
  timeout: 100,
  setup: async () => { await new Promise((resolve) => setTimeout(resolve, 300)); },
  tests: [
    { name: 'reads a card', skip: 'needs a card reader', run: () => {} },
    { name: 'outlasts the limit it stated', timeout: 100, run: async () => { await new Promise((resolve) => setTimeout(resolve, 300)); } },
    { name: 'runs after them', run: () => {} },
  ],
});
`;

// The case list the inventory's IIFE spread builds, in an order no sort gives.
const LOOP = `${HEAD}
module.exports = defineCases({
  type: 'group',
  description: 'words',
  tests: [
    { name: 'starts', run: () => {} },
    ...(() => {
      const cases = [];
      for (const word of ['gamma', 'alpha', 'beta']) {
        cases.push({ name: 'reads ' + word, run: ({ expect }) => { expect(typeof word).toBe('string'); } });
      }
      return cases;
    })(),
    { name: 'ends', run: () => {} },
  ],
});
`;

// Two pushes per key of a two-key record: four cases from a loop body holding two.
const PAIRS = `${HEAD}
const ACTIONS = { connect: { method: 'POST' }, disconnect: { method: 'DELETE' } };

module.exports = defineCases({
  type: 'group',
  description: 'payouts page',
  tests: [
    ...(() => {
      const cases = [];
      for (const [name, { method }] of Object.entries(ACTIONS)) {
        cases.push({ name: \`a \${name} disables every control\`, run: () => { if (!method) throw new Error('no method'); } });
        cases.push({ name: \`a refused \${name} enables every control again\`, run: () => { if (!method) throw new Error('no method'); } });
      }
      return cases;
    })(),
  ],
});
`;

// An IIFE case list of two pushes with no loop around them: a count the converter knows.
const PUSHED = `${HEAD}
module.exports = defineCases({
  type: 'group',
  description: 'pushed',
  tests: [
    ...(() => {
      const cases = [];
      cases.push({ name: 'pushes the first', run: () => {} });
      cases.push({ name: 'pushes the second', run: () => {} });
      return cases;
    })(),
  ],
});
`;

const HELPER = `${HEAD}
const checkTotal = (ctx, total) => { ctx.expect(total, 'the total').toBe(3); };

module.exports = defineCases({
  type: 'group',
  description: 'helpers',
  tests: [
    { name: 'a helper check that holds', run: (ctx) => { checkTotal(ctx, 3); } },
    { name: 'a helper check that fails', run: (ctx) => { checkTotal(ctx, 4); } },
  ],
});
`;

const ALIAS = `${HEAD}
module.exports = defineCases({
  type: 'group',
  description: 'alias',
  tests: [{ name: 'checks through a name', run: (ctx) => { const e = ctx.expect; e(1).toBe(1); } }],
});
`;

const HANDED = `${HEAD}const { checkSum } = require('./sum-helper');

module.exports = defineCases({
  type: 'group',
  description: 'handed',
  tests: [{ name: 'checks in another file', run: (ctx) => { checkSum(ctx.expect, 3); } }],
});
`;

const CLASH = `${HEAD}
module.exports = defineCases({
  type: 'group',
  description: 'clash',
  tests: [
    ...(() => {
      const cases = [];
      for (const state of ['open', 'closed']) {
        cases.push({ name: 'marks ' + state, run: (ctx) => { ctx.state[state] = true; } });
      }
      return cases;
    })(),
  ],
});
`;

// A top-level helper beside an IIFE case list declaring a function <inner>, each answering its own value.
const hidden = (inner) => `${HEAD}
function helper() { return 'outer'; }

module.exports = defineCases({
  type: 'group',
  description: 'hidden',
  tests: [
    { name: 'the top-level function answers outer', run: ({ expect }) => { expect(helper()).toBe('outer'); } },
    ...(() => {
      const cases = [];
      function ${inner}() { return 'inner'; }
      for (const word of ['gamma', 'alpha']) {
        cases.push({ name: 'reads ' + word, run: ({ expect }) => { expect(${inner}()).toBe('inner'); } });
      }
      return cases;
    })(),
  ],
});
`;

const TWINS = `${HEAD}
module.exports = defineCases({
  type: 'group',
  description: 'twins',
  tests: [
    ...(() => {
      const cases = [];
      function helper() { return 'first'; }
      cases.push({ name: 'reads the first', run: ({ expect }) => { expect(helper()).toBe('first'); } });
      return cases;
    })(),
    ...(() => {
      const cases = [];
      function helper() { return 'second'; }
      cases.push({ name: 'reads the second', run: ({ expect }) => { expect(helper()).toBe('second'); } });
      return cases;
    })(),
  ],
});
`;

const HOISTED = `${HEAD}
const helper = () => 'outer';

module.exports = defineCases({
  type: 'group',
  description: 'hoisted',
  tests: [
    { name: 'the top-level binding answers outer', run: ({ expect }) => { expect(helper()).toBe('outer'); } },
    ...(() => {
      const cases = [];
      var helper = () => 'inner';
      cases.push({ name: 'reads the inner one', run: ({ expect }) => { expect(helper()).toBe('inner'); } });
      return cases;
    })(),
  ],
});
`;

// A brand-target file, its door the framework's.
const NOTES = `const { defineCases } = require('@omega.js/backend/test');

module.exports = defineCases({
  type: 'group',
  description: 'notes',
  tests: [{ name: 'counts', run: ({ expect }) => { expect(1 + 1).toBe(2); } }],
});
`;

const MOVED = `const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

describe('already moved', () => {
  test('adds', () => {
    assert.strictEqual(1 + 1, 2);
  });
});
`;

// A pair per row of the expect-to-assert mapping: one that holds and one that breaks.
const NODE_CHECKS = `${HEAD}
const declined = () => { throw new Error('declined: $5 (net)'); };

module.exports = defineCases({
  type: 'group',
  description: 'node checks',
  tests: [
    { name: 'toBe on equal values', run: ({ expect }) => { expect(1 + 2, 'the sum').toBe(3); } },
    { name: 'toBe on unequal values', run: ({ expect }) => { expect(1 + 2, 'the sum').toBe(4); } },
    { name: 'not.toBe on unequal values', run: ({ expect }) => { expect('paid').not.toBe('declined'); } },
    { name: 'not.toBe on equal values', run: ({ expect }) => { expect('paid').not.toBe('paid'); } },
    { name: 'toEqual on equal records', run: ({ expect }) => { expect({ a: [1, 2] }).toEqual({ a: [1, 2] }); } },
    { name: 'toEqual on a number and its text', run: ({ expect }) => { expect({ n: 1 }).toEqual({ n: '1' }); } },
    { name: 'toBeTruthy on text', run: ({ expect }) => { expect('x').toBeTruthy(); } },
    { name: 'toBeTruthy on empty text', run: ({ expect }) => { expect('').toBeTruthy(); } },
    { name: 'toBeFalsy on zero', run: ({ expect }) => { expect(0).toBeFalsy(); } },
    { name: 'toBeFalsy on text', run: ({ expect }) => { expect('x').toBeFalsy(); } },
    { name: 'toBeTruthy on an equality that holds', run: ({ expect }) => { expect(1 + 2 === 3, 'the sum').toBeTruthy(); } },
    { name: 'toBeTruthy on an equality that does not', run: ({ expect }) => { expect(1 + 2 === 4, 'the sum').toBeTruthy(); } },
    { name: 'toBeFalsy on an inequality of equal values', run: ({ expect }) => { expect('a' !== 'a').toBeFalsy(); } },
    { name: 'toBeFalsy on an inequality of unequal values', run: ({ expect }) => { expect('a' !== 'b').toBeFalsy(); } },
    { name: 'toBeTruthy on a typeof that holds', run: ({ expect }) => { expect(typeof 'x' === 'string').toBeTruthy(); } },
    { name: 'toBeTruthy on a typeof that does not', run: ({ expect }) => { expect(typeof 'x' === 'number').toBeTruthy(); } },
    { name: 'toMatch a regex that matches', run: ({ expect }) => { expect('omega').toMatch(/^om/); } },
    { name: 'toMatch a regex that does not', run: ({ expect }) => { expect('omega').toMatch(/^meg/); } },
    { name: 'toMatch text it holds', run: ({ expect }) => { expect('a.c').toMatch('a.c'); } },
    { name: 'toMatch text only a pattern would find', run: ({ expect }) => { expect('abc').toMatch('a.c'); } },
    { name: 'toContain an item of a list', run: ({ expect }) => { expect(['a', 'b']).toContain('b'); } },
    { name: 'toContain text of a string', run: ({ expect }) => { expect('omega').toContain('meg'); } },
    { name: 'toContain an item the list lacks', run: ({ expect }) => { expect(['a', 'b']).toContain('c'); } },
    { name: 'toContain with its message, on an item the list lacks', run: ({ expect }) => { expect(['a', 'b'], 'the letters').toContain('c'); } },
    { name: 'toContain on a list a call builds', run: ({ expect }) => { expect(['a', 'b'].slice()).toContain('c'); } },
    { name: 'toThrow text the error holds', run: ({ expect }) => { expect(declined).toThrow('$5 (net)'); } },
    { name: 'toThrow text the error lacks', run: ({ expect }) => { expect(declined).toThrow('approved'); } },
    { name: 'rejects.toThrow on a rejection', run: async ({ expect }) => { await expect(Promise.reject(new Error('declined'))).rejects.toThrow('declined'); } },
    { name: 'rejects.toThrow on a resolve', run: async ({ expect }) => { await expect(Promise.resolve('paid')).rejects.toThrow('declined'); } },
    { name: 'toBeSuccess on a success', run: ({ expect }) => { expect({ success: true, status: 200 }).toBeSuccess(); } },
    { name: 'toBeSuccess on a failure', run: ({ expect }) => { expect({ success: false, status: 403 }).toBeSuccess(); } },
    { name: 'toBeError with its status', run: ({ expect }) => { expect({ success: false, status: 403 }).toBeError(403); } },
    { name: 'toBeError with another status', run: ({ expect }) => { expect({ success: false, status: 500 }).toBeError(403); } },
  ],
});
`;

// More rows, each a pair that holds and breaks: thrown errors whose name holds the text, the
// class form of toThrow, the property, relation, type and nullish matchers,
// and the .not forms.
const MORE_CHECKS = `${HEAD}
const boom = () => { throw new TypeError('boom'); };

module.exports = defineCases({
  type: 'group',
  description: 'more checks',
  tests: [
    { name: 'toThrow text of the message', run: ({ expect }) => { expect(boom).toThrow('boo'); } },
    { name: 'toThrow text of the name alone', run: ({ expect }) => { expect(boom).toThrow('Type'); } },
    { name: 'toThrow a regex of the message', run: ({ expect }) => { expect(boom).toThrow(/BOOM/i); } },
    { name: 'toThrow a regex of the name alone', run: ({ expect }) => { expect(boom).toThrow(/type/i); } },
    { name: 'rejects.toThrow text of the message', run: async ({ expect }) => { await expect(Promise.reject(new TypeError('boom'))).rejects.toThrow('boom'); } },
    { name: 'rejects.toThrow text of the name alone', run: async ({ expect }) => { await expect(Promise.reject(new TypeError('boom'))).rejects.toThrow('Type'); } },
    { name: 'toThrow the class thrown', run: ({ expect }) => { expect(boom).toThrow(TypeError); } },
    { name: 'toThrow another class', run: ({ expect }) => { expect(boom).toThrow(RangeError); } },
    { name: 'toHaveProperty on a record holding the key', run: ({ expect }) => { expect({ k: 1 }).toHaveProperty('k'); } },
    { name: 'toHaveProperty on a record without the key', run: ({ expect }) => { expect({ j: 1 }).toHaveProperty('k'); } },
    { name: 'toBeGreaterThan a smaller number', run: ({ expect }) => { expect(3).toBeGreaterThan(2); } },
    { name: 'toBeGreaterThan an equal number', run: ({ expect }) => { expect(2).toBeGreaterThan(2); } },
    { name: 'toBeInstanceOf its class', run: ({ expect }) => { expect(new Map()).toBeInstanceOf(Map); } },
    { name: 'toBeInstanceOf another class', run: ({ expect }) => { expect({}).toBeInstanceOf(Map); } },
    { name: 'toBeDefined on zero', run: ({ expect }) => { expect(0).toBeDefined(); } },
    { name: 'toBeDefined on undefined', run: ({ expect }) => { expect(undefined).toBeDefined(); } },
    { name: 'toBeUndefined on undefined', run: ({ expect }) => { expect(undefined).toBeUndefined(); } },
    { name: 'toBeUndefined on null', run: ({ expect }) => { expect(null).toBeUndefined(); } },
    { name: 'toBeNull on null', run: ({ expect }) => { expect(null).toBeNull(); } },
    { name: 'toBeNull on undefined', run: ({ expect }) => { expect(undefined).toBeNull(); } },
    { name: 'not.toContain an item the list lacks', run: ({ expect }) => { expect(['a']).not.toContain('b'); } },
    { name: 'not.toContain an item of the list', run: ({ expect }) => { expect(['a']).not.toContain('a'); } },
    { name: 'not.toMatch a regex that misses', run: ({ expect }) => { expect('omega').not.toMatch(/^x/); } },
    { name: 'not.toMatch a regex that matches', run: ({ expect }) => { expect('omega').not.toMatch(/^om/); } },
    { name: 'not.toThrow on a return', run: ({ expect }) => { expect(() => 'fine').not.toThrow(); } },
    { name: 'not.toThrow on a throw', run: ({ expect }) => { expect(boom).not.toThrow(); } },
  ],
});
`;

// A sync toThrow no await holds: in a forEach callback, and in a callback a same-file helper calls.
const UNAWAITED = `${HEAD}
const withVar = (value, fn) => fn(value);
const thrower = () => { throw new Error('x marks the spot'); };
const returner = () => 'fine';

module.exports = defineCases({
  type: 'group',
  description: 'unawaited',
  tests: [
    { name: 'a forEach toThrow on a throw', run: ({ expect }) => { const items = [thrower]; items.forEach((i) => expect(() => i()).toThrow(/x/)); } },
    { name: 'a forEach toThrow on a return', run: ({ expect }) => { const items = [returner]; items.forEach((i) => expect(() => i()).toThrow(/x/)); } },
    { name: 'a withVar toThrow on a throw', run: ({ expect }) => { withVar('', () => expect(() => thrower()).toThrow(/x/)); } },
    { name: 'a withVar toThrow on a return', run: ({ expect }) => { withVar('', () => expect(() => returner()).toThrow(/x/)); } },
  ],
});
`;

// Same-file helpers handed the case's expect: one beside another parameter, one taking it alone, unparenthesized.
const EXPECT_HELPER = `${HEAD}
const checkTotal = (expect, total) => { expect(total, 'the total').toBe(3); };
const checkPair = expect => { expect([1, 2], 'the pair').toHaveLength(2); };

module.exports = defineCases({
  type: 'group',
  description: 'expect helper',
  tests: [
    { name: 'a helper given expect, on the total', run: ({ expect }) => { checkTotal(expect, 3); } },
    { name: 'a helper given expect, on another total', run: ({ expect }) => { checkTotal(expect, 4); } },
    { name: 'a helper given expect alone', run: ({ expect }) => { checkPair(expect); } },
  ],
});
`;

// A same-file helper handed expect by one case and another check by the next.
const STRAY = `${HEAD}
const checkTotal = (expect, total) => { expect(total).toBe(3); };
const lenient = () => ({ toBe: () => {} });

module.exports = defineCases({
  type: 'group',
  description: 'stray',
  tests: [
    { name: 'hands expect', run: ({ expect }) => { checkTotal(expect, 3); } },
    { name: 'hands another check', run: () => { checkTotal(lenient, 4); } },
  ],
});
`;

// A new-shape file already taking Node's loose assert beside the door's expect.
const LOOSE = `const assert = require('node:assert');
const { describe, test, expect } = require('@omega.js/devkit/test');

describe('loose assert', () => {
  test('the file takes the strict assert', () => { assert.strictEqual(assert.strict, assert); });
  test('toEqual on a number and its text', () => { expect({ n: 1 }).toEqual({ n: '1' }); });
});
`;

// A case reading the old waitFor's answer, a value Node's t.waitFor does not give back the same way.
const WAIT_ANSWER = `${HEAD}
module.exports = defineCases({
  type: 'group',
  description: 'wait answer',
  tests: [{ name: 'reads the answer', run: async ({ expect, waitFor }) => { expect(await waitFor(() => true)).toBe(true); } }],
});
`;

// Waits on the old context's waitFor, each bound set against Node's default of 1000 ms.
const NODE_WAITS = `${HEAD}
module.exports = defineCases({
  type: 'group',
  description: 'node waits',
  tests: [
    {
      name: 'a condition true on the third look',
      run: async (ctx) => {
        let looks = 0;
        await ctx.waitFor(() => { looks += 1; return looks >= 3; }, 2000);
        ctx.expect(looks, 'the looks').toBe(3);
      },
    },
    { name: 'a condition never true', run: async ({ waitFor }) => { await waitFor(() => false, 200); } },
    {
      name: 'a condition true past Node default, inside its bound',
      run: async ({ waitFor }) => {
        const start = Date.now();
        await waitFor(() => Date.now() - start >= 1200, 5000);
      },
    },
    {
      name: 'a condition true past Node default, with no bound',
      run: async ({ waitFor }) => {
        const start = Date.now();
        await waitFor(() => Date.now() - start >= 1200);
      },
    },
    {
      name: 'a condition true past its bound, inside Node default',
      run: async ({ waitFor }) => {
        let ready = false;
        setTimeout(() => { ready = true; }, 600).unref();
        await waitFor(() => ready, 150);
      },
    },
  ],
});
`;

// New-shape files taking the door's expect, one under a renamed binding.
const MOVED_DEVKIT = `const { describe, test, expect } = require('@omega.js/devkit/test');

describe('moved onto devkit', () => {
  test('toStrictEqual on equal records', () => { expect({ a: [1] }).toStrictEqual({ a: [1] }); });
  test('toStrictEqual on unequal records', () => { expect({ a: 1 }, 'the record').toStrictEqual({ a: 2 }); });
});
`;

const MOVED_KIT = `const { describe, test, expect: check } = require('workkit-core/test');

describe('moved onto the kit', () => {
  test('a renamed check that holds', () => { check(2 + 2, 'the total').toBe(4); });
  test('a renamed check that breaks', () => { check(2 + 2, 'the total').toBe(5); });
});
`;

// A new-shape file whose loop body calls test once, for three cases.
const LOOPED_MOVED = `const { describe, test, expect } = require('@omega.js/devkit/test');

describe('looped moved', () => {
  for (const word of ['gamma', 'alpha', 'beta']) {
    test('reads ' + word, () => { expect(typeof word).toBe('string'); });
  }
});
`;

// New-shape files whose one test call sits in a forEach callback, and in a helper the file calls twice.
const CALLBACK_MOVED = `const { describe, test, expect } = require('@omega.js/devkit/test');

describe('callback moved', () => {
  ['gamma', 'alpha', 'beta'].forEach((word) => test('reads ' + word, () => { expect(typeof word).toBe('string'); }));
});
`;

const HELPER_MOVED = `const { describe, test, expect } = require('@omega.js/devkit/test');

function readsWord(word) {
  test('reads ' + word, () => { expect(typeof word).toBe('string'); });
}

describe('helper moved', () => {
  readsWord('gamma');
  readsWord('alpha');
});
`;

// A toThrow string holding a slash, a bracket and a line end, against an error that holds it and one that does not.
const THROWN_TEXT = `const { describe, test, expect } = require('@omega.js/devkit/test');
const refuse = (text) => () => { throw new Error(text); };

describe('thrown text', () => {
  test('an error holding the text', () => { expect(refuse('read a/b [x\\ny] twice')).toThrow('a/b [x\\ny]'); });
  test('an error lacking its line end', () => { expect(refuse('read a/b [x y] twice')).toThrow('a/b [x\\ny]'); });
});
`;

// A check the mapping marks a hand line, in each shape.
const PARTIAL = `${HEAD}
module.exports = defineCases({
  type: 'group',
  description: 'partial',
  tests: [
    { name: 'a plain check', run: ({ expect }) => { expect(1).toBe(1); } },
    { name: 'a partial record', run: ({ expect }) => { expect({ a: 1, b: 2 }).toMatchObject({ a: 1 }); } },
  ],
});
`;

const PARTIAL_MOVED = `const { describe, test, expect } = require('@omega.js/devkit/test');

describe('partial moved', () => {
  test('a plain check', () => { expect(1).toBe(1); });
  test('a partial record', () => { expect({ a: 1, b: 2 }).toMatchObject({ a: 1 }); });
});
`;

// A throw check with no matcher, in each form, then the not.toThrow that needs none.
const BARE_THROWS = `const { describe, test, expect } = require('@omega.js/devkit/test');
const boom = () => { throw new TypeError('boom'); };

describe('bare throws', () => {
  test('a bare toThrow', () => { expect(boom).toThrow(); });
  test('a bare toThrow with a message', () => { expect(boom, 'the charge').toThrow(); });
  test('a bare rejects.toThrow', async () => { await expect(Promise.reject(new TypeError('boom'))).rejects.toThrow(); });
  test('an awaited bare toThrow', async () => { await expect(async () => boom()).toThrow(); });
  test('a not.toThrow', () => { expect(() => 'fine').not.toThrow(); });
});
`;

const BARE_THROW_CASES = `${HEAD}
module.exports = defineCases({
  type: 'group',
  description: 'bare throw',
  tests: [{ name: 'a bare toThrow', run: ({ expect }) => { expect(() => { throw new Error('x'); }).toThrow(); } }],
});
`;

// One file per layer key on a door with no app layer (devkit's), each holding that key alone.
const LAYER_KEYS = {
  'in-app.test.js': "{ type: 'group', description: 'in app', layer: 'renderer', tests: [{ name: 'paints', run: () => {} }] }",
  'window.test.js': "{ type: 'group', description: 'window', view: 'main', tests: [{ name: 'shows', run: () => {} }] }",
  'page.test.js': "{ type: 'group', description: 'page', context: 'options', tests: [{ name: 'opens', run: () => {} }] }",
  'relaunch.test.js': "{ type: 'group', description: 'relaunch', secondLaunch: { afterLine: 'ready', env: {} }, tests: [{ name: 'quits', run: () => {} }] }",
};

// A persona on a file whose door is devkit's, which has no emulator to sign it in.
const OFF_DOOR = `${HEAD}
module.exports = defineCases({ type: 'group', description: 'persona', tests: [{ name: 'signs in', auth: 'admin', run: () => {} }] });
`;

const BACKEND_HEAD = "const { defineCases } = require('@omega.js/backend/test');\n";

// A backend target's suite reading the emulator helpers from its context, in an order no sort gives.
const READS = `${BACKEND_HEAD}
module.exports = defineCases({
  type: 'group',
  description: 'notes',
  tests: [
    { name: 'zeta reads a note', run: async ({ firestore, expect }) => { expect(await firestore.get('notes/one')).toEqual({ text: 'hi' }); } },
    { name: 'alpha posts a note', run: async ({ http, expect }) => { expect((await http.post('notes', { text: 'hi' })).status).toBe(200); } },
  ],
});
`;

const PERSONAS = `${BACKEND_HEAD}
module.exports = defineCases({
  type: 'group',
  description: 'personas',
  tests: [
    { name: 'reads the stats as admin', auth: 'admin', run: async ({ http }) => { await http.get('omega/admin/stats'); } },
    { name: 'posts a webhook signed out', auth: 'none', run: async ({ http }) => { await http.post('omega/marketing/webhook', {}); } },
  ],
});
`;

const BASICS = `${BACKEND_HEAD}
module.exports = defineCases({
  type: 'group',
  description: 'basics',
  auth: 'basic',
  tests: [{ name: 'reads the account', run: async ({ http }) => { await http.get('omega/user'); } }],
});
`;

const DYNAMIC = `${BACKEND_HEAD}const persona = 'admin';

module.exports = defineCases({
  type: 'group',
  description: 'dynamic',
  tests: [{ name: 'reads as a persona named elsewhere', auth: persona, run: async ({ http }) => { await http.get('omega/user'); } }],
});
`;

const USER = `${BACKEND_HEAD}
module.exports = defineCases({
  type: 'group',
  description: 'users',
  tests: [{ name: 'reads as a user', auth: 'user', run: async ({ http }) => { await http.get('omega/user'); } }],
});
`;

// A backend framework suite on the vendored defineCases, its spec wrapped in the suite-long scratch home.
const SCRATCH = `const { withScratchHome } = require('../helpers/_scratch-home.js');
const defineCases = require('../../dist/vendor/devkit/test/define-cases.js');

module.exports = defineCases(withScratchHome({
  type: 'group',
  description: 'home',
  tests: [{ name: 'reads the home', run: async ({ http }) => { await http.get('omega/home'); } }],
}));
`;

// A backend framework suite taking defineCases and expect from the vendored relative door: one check holds, one breaks.
const VENDORED = `const defineCases = require('../../dist/vendor/devkit/test/define-cases.js');
const expect = require('../../dist/vendor/devkit/test/expect.js');

module.exports = defineCases({
  type: 'group',
  description: 'vendored',
  tests: [
    { name: 'a status that holds', run: async ({ http }) => { const response = await http.get('omega/user'); expect(response.status, 'the status').toBe(200); } },
    { name: 'a status that breaks', run: async ({ http }) => { const response = await http.get('omega/user'); expect(response.status, 'the status').toBe(404); } },
  ],
});
`;

// Suite hooks written as methods; note() is the line log runBackend hands the file.
const HOOKED = `${BACKEND_HEAD}
module.exports = defineCases({
  type: 'group',
  description: 'hooked',
  async setup() { note('setup'); },
  cleanup() { note('cleanup'); },
  tests: [
    { name: 'first case', run: () => { note('first case'); } },
    { name: 'second case', run: () => { note('second case'); } },
  ],
});
`;

const SEEDED = `${BACKEND_HEAD}
module.exports = defineCases({
  type: 'group',
  description: 'seeded',
  auth: 'basic',
  async setup({ http }) { await http.post('omega/seed', {}); },
  tests: [{ name: 'reads the seed', run: async ({ http }) => { await http.get('omega/seed'); } }],
});
`;

const PLAIN_METHOD = `${BACKEND_HEAD}
module.exports = defineCases({
  type: 'group',
  description: 'plain method',
  tests: [{ name: 'reads in a plain method', run({ http }) { http.get('omega/user'); } }],
});
`;

// A desktop target's suite reading the app helper <helper> from its context.
const desktopReading = (helper) => `const { defineCases } = require('@omega.js/desktop/test');

module.exports = defineCases({
  type: 'group',
  description: 'reads ${helper}',
  tests: [{ name: 'uses ${helper}', run: ({ ${helper} }) => { if (!${helper}) throw new Error('no ${helper}'); } }],
});
`;

// The scratch folders' name prefix.
const WORLD = 'convert-suites-';

/** Every file under <dir> but node_modules, keyed by its path inside it, with its text. */
function snapshot(dir, prefix = '', files = {}) {
  for (const entry of fs.readdirSync(path.join(dir, prefix), { withFileTypes: true })) {
    const name = `${prefix}${entry.name}`;
    if (entry.isDirectory() && entry.name !== 'node_modules') snapshot(dir, `${name}/`, files);
    if (entry.isFile()) files[name] = fs.readFileSync(path.join(dir, name), 'utf8');
  }
  return files;
}

/** The converter over <dir>: its whole output. */
function convert(dir) {
  return run(process.execPath, [CONVERTER, dir]).output;
}

// Devkit's door and the kit's, linked into a scratch folder so a converted file there loads either.
const DOORS = { '@omega.js/devkit': DEVKIT, 'workkit-core': KIT };

/** The kit's runner over <dir>: its whole output, uncolored. */
const runKit = (dir) => runKitFixture(dir).output;

/** The `@omega.js/*` modules <text> requires: a converted file's door. */
function doorsOf(text) {
  return [...text.matchAll(/require\(['"](@omega\.js\/[^'"]+)['"]\)/g)].map((match) => match[1]);
}

/** The lines of <output> that name <file>. */
function linesNaming(output, file) {
  return output.split('\n').filter((line) => line.includes(file));
}

/** A listed line with its scratch folder cut from the path. */
const unrooted = (line) => line.replace(/^(\w+) \S*\//, '$1 ');

/** The marks of <suite> whose case is one of <names>, in run order. */
function marksNamed(output, suite, names) {
  return marksOf(output, suite).filter((mark) => names.includes(mark.slice(2)));
}

/** The lines the kit's runner printed under the failed case <name> of <suite>, trimmed. */
const failureIn = (output, suite, name) => failureOf(fileBlock(output, suite), name);

/** The first line of <text>: a failure's message, above the frame the runner adds. */
const firstLine = (text) => text.split('\n')[0];

/** The names a file's door destructure binds, an `expect: check` read as `expect`. */
function doorNamesOf(text) {
  const destructure = text.match(/const \{([^}]*)\} = require\('(?:@omega\.js\/[a-z]+|workkit-core)\/test'\)/);
  return destructure ? destructure[1].split(',').map((name) => name.split(':')[0].trim()) : [];
}

/**
 * Runs a converted backend suite in this process on a stand-in of its door, since the real one boots an emulator:
 * its cases run in order between its before and after hooks, and the http and firestore emulator() answers, and the
 * `note(line)` the file is handed, log each call under the case or hook (`before`, `after`) making it.
 * @param {string} text - the converted suite
 * @returns {Promise<{ names: string[], calls: string[] }>} the case names in run order, and each call as `<case>: <signer> <request>`
 */
async function runBackend(text) {
  const cases = [];
  const befores = [];
  const afters = [];
  const calls = [];
  let current = null;
  const client = (signer) => {
    const send = (method) => async (route) => {
      calls.push(`${current}: ${signer} ${method} ${route}`);
      return { status: 200, success: true };
    };
    return { get: send('GET'), post: send('POST') };
  };
  // The real http.as('none') is unsigned too (docs/backend/test-framework.md § Auth Levels).
  const helpers = {
    http: { ...client('unsigned'), as: (persona) => client(persona === 'none' ? 'unsigned' : `as('${persona}')`) },
    firestore: { get: async (doc) => { calls.push(`${current}: firestore.get ${doc}`); return { text: 'hi' }; } },
  };
  const last = (args) => args[args.length - 1];
  const door = {
    describe: (...args) => { last(args)(); },
    test: (name, ...rest) => { cases.push({ name, fn: last(rest) }); },
    before: (fn) => { befores.push(fn); },
    after: (fn) => { afters.push(fn); },
    steps: () => (fn) => fn,
    emulator: async () => helpers,
  };
  const modules = { '@omega.js/backend/test': door, 'node:assert/strict': assert };
  const load = (id) => {
    if (TEMP_HOME.test(id)) return {};
    if (!(id in modules)) throw new Error(`the converted suite requires ${id}, outside its door`);
    return modules[id];
  };
  const note = (line) => { calls.push(`${current}: note ${line}`); };
  vm.compileFunction(text, ['require', 'module', 'exports', 'note'])(load, { exports: {} }, {}, note);
  current = 'before';
  for (const fn of befores) await fn();
  for (const { name, fn } of cases) {
    current = name;
    await fn({ name, skip: () => {}, after: () => {} });
  }
  current = 'after';
  for (const fn of afters) await fn();
  return { names: cases.map(({ name }) => name), calls };
}

describe('a converted folder under the kit runner', () => {
  const inputs = {
    'group.test.js': GROUP,
    'flow.test.js': FLOW,
    'checkout-suite.test.js': checkout('suite'),
    'checkout-group.test.js': checkout('group'),
    'hooks.test.js': HOOKS,
    'skip.test.js': SKIP,
    'after.test.js': AFTER,
    'state.test.js': STATE,
    'checks.test.js': CHECKS,
    'waits.test.js': WAITS,
    'options.test.js': OPTIONS,
    'loop.test.js': LOOP,
    'pairs.test.js': PAIRS,
    'pushed.test.js': PUSHED,
    'helper.test.js': HELPER,
    'inner.test.js': hidden('label'),
  };
  let dir;
  let said;
  let output;

  before(() => {
    dir = writeLinkedTree(inputs, WORLD, DOORS);
    said = convert(dir);
    output = `${said}\n${runKit(dir)}`;
  });

  test('each converted file keeps its case names in their order, and passes', () => {
    assert.deepStrictEqual(marksOf(output, 'group.test.js'), [
      '✓ zeta adds two numbers', '✓ alpha compares lists', '✓ mid reads a string',
    ], output);
    assert.deepStrictEqual(marksOf(output, 'flow.test.js'), [
      '✓ open the form', '✓ send the form', '✓ close the form',
    ], output);
  });

  test('a suite file runs as steps: a failed second step skips the third', () => {
    assert.deepStrictEqual(marksOf(output, 'checkout-suite.test.js'), [
      '✓ open the cart', '✗ pay', '⊘ send the receipt: an earlier step failed',
    ], output);
  });

  test('a group file does not: a failed case leaves the later ones running', () => {
    assert.deepStrictEqual(marksOf(output, 'checkout-group.test.js'), [
      '✓ open the cart', '✗ pay', '✓ send the receipt',
    ], output);
  });

  test('setup runs once before the cases and cleanup once after them', () => {
    assert.deepStrictEqual(marksOf(output, 'hooks.test.js'), ['✓ first case', '✓ second case'], output);
    assert.strictEqual(fs.readFileSync(path.join(dir, 'hooks.log'), 'utf8'), 'setup\nfirst case\nsecond case\ncleanup\n');
  });

  test('a case that calls ctx.skip(reason) is skipped with that reason', () => {
    assert.deepStrictEqual(marksOf(output, 'skip.test.js'), [
      '⊘ needs the network: no network in this run', '✓ runs offline',
    ], output);
  });

  test('a function a case hands ctx.after runs after the case body', () => {
    assert.deepStrictEqual(marksOf(output, 'after.test.js'), ['✓ opens a handle'], output);
    assert.strictEqual(fs.readFileSync(path.join(dir, 'after.log'), 'utf8'), 'body\nafter\n');
  });

  test('ctx.state one case writes is the state the next case reads', () => {
    assert.deepStrictEqual(marksOf(output, 'state.test.js'), ['✓ writes the total', '✓ reads the total'], output);
  });

  test('toEqual stays strict: an undefined key still differs from a missing one', () => {
    const marks = marksOf(output, 'checks.test.js');
    assert.ok(marks.includes('✓ equal values are equal'), output);
    assert.ok(marks.includes('✗ an undefined key is not a missing one'), output);
  });

  test('toThrow(validator) passes only when the validator answers true', () => {
    const marks = marksOf(output, 'checks.test.js');
    assert.ok(marks.includes('✓ a validator answering true'), output);
    assert.ok(marks.includes('✗ a validator answering false'), output);
  });

  test('toThrow({ ... }) passes only when each listed property matches the thrown error', () => {
    const marks = marksOf(output, 'checks.test.js');
    assert.ok(marks.includes('✓ an object the error matches'), output);
    assert.ok(marks.includes('✗ an object the error does not match'), output);
  });

  test('an awaited toThrow on an async function passes on a rejection and fails on a resolve', () => {
    const marks = marksOf(output, 'checks.test.js');
    assert.ok(marks.includes('✓ an async function that rejects'), output);
    assert.ok(marks.includes('✗ an async function that resolves'), output);
  });

  test('a check outside the three rewritten forms behaves as it did', () => {
    const marks = marksOf(output, 'checks.test.js');
    assert.ok(marks.includes('✓ a list holding the value'), output);
    assert.ok(marks.includes('✗ a list without the value'), output);
  });

  test('ctx.waitFor still waits: a condition true on a later poll passes, one never true fails', () => {
    assert.deepStrictEqual(marksOf(output, 'waits.test.js'), [
      '✓ a condition true on a later poll', '✗ a condition never true',
    ], output);
  });

  test('a case skip option skips with its reason, and a stated timeout is dropped for the kit\'s own case timeout', () => {
    assert.doesNotMatch(fs.readFileSync(path.join(dir, 'options.test.js'), 'utf8'), /timeout:/, said);
    assert.deepStrictEqual(marksOf(output, 'options.test.js'), [
      '⊘ reads a card: needs a card reader', '✓ outlasts the limit it stated', '✓ runs after them',
    ], output);
  });

  test('a case list built in a loop converts with every name in order and passing', () => {
    assert.notStrictEqual(fs.readFileSync(path.join(dir, 'loop.test.js'), 'utf8'), LOOP, said);
    assert.deepStrictEqual(marksOf(output, 'loop.test.js'), [
      '✓ starts', '✓ reads gamma', '✓ reads alpha', '✓ reads beta', '✓ ends',
    ], output);
  });

  test('a case list built in a loop prints no count, where a plain list prints its own', () => {
    const convertedLine = (name) => linesNaming(said, `/${name}`).filter((line) => line.startsWith('converted ')).map(unrooted);
    assert.deepStrictEqual(convertedLine('loop.test.js'), ['converted loop.test.js (cases built in code)'], said);
    assert.deepStrictEqual(convertedLine('pairs.test.js'), ['converted pairs.test.js (cases built in code)'], said);
    assert.strictEqual(marksOf(output, 'pairs.test.js').length, 4, output);
    assert.deepStrictEqual(convertedLine('group.test.js'), ['converted group.test.js (3 cases)'], said);
  });

  test('an IIFE case list pushing with no loop prints its exact count, and runs every case', () => {
    assert.deepStrictEqual(linesNaming(said, '/pushed.test.js').map(unrooted), ['converted pushed.test.js (2 cases)'], said);
    assert.deepStrictEqual(marksOf(output, 'pushed.test.js'), ['✓ pushes the first', '✓ pushes the second'], output);
  });

  test('a case handing its context to a same-file helper keeps the helper checks', () => {
    assert.deepStrictEqual(marksOf(output, 'helper.test.js'), [
      '✓ a helper check that holds', '✗ a helper check that fails',
    ], output);
  });

  test('an IIFE case list declaring a function the file binds nowhere else converts, in order and passing', () => {
    assert.notStrictEqual(fs.readFileSync(path.join(dir, 'inner.test.js'), 'utf8'), hidden('label'), said);
    assert.deepStrictEqual(marksOf(output, 'inner.test.js'), [
      '✓ the top-level function answers outer', '✓ reads gamma', '✓ reads alpha',
    ], output);
  });
});

describe('the door a converted file names', () => {
  const inputs = {
    'package.json': JSON.stringify({ name: 'a-brand', private: true, workspaces: ['targets/*'] }),
    'targets/api/package.json': JSON.stringify({ name: 'api', dependencies: { '@omega.js/backend': '*' } }),
    'targets/api/test/notes.test.js': NOTES,
    'targets/app/package.json': JSON.stringify({ name: 'app', dependencies: { '@omega.js/backend': '*', '@omega.js/web': '*' } }),
    'targets/app/test/sums.test.js': GROUP,
    'test/e2e/flow.test.js': FLOW,
  };
  let first;
  let second;
  let afterFirst;
  let afterSecond;

  before(() => {
    const dir = writeTree(inputs, WORLD);
    first = convert(dir);
    afterFirst = snapshot(dir);
    second = convert(dir);
    afterSecond = snapshot(dir);
  });

  test('a suite under a target depending on one framework names that framework door', () => {
    assert.notStrictEqual(afterFirst['targets/api/test/notes.test.js'], NOTES, first);
    assert.deepStrictEqual(doorsOf(afterFirst['targets/api/test/notes.test.js']), ['@omega.js/backend/test']);
  });

  test('any other suite, with no manager above it, names devkit door', () => {
    assert.deepStrictEqual(doorsOf(afterFirst['targets/app/test/sums.test.js']), ['@omega.js/devkit/test'], first);
    assert.deepStrictEqual(doorsOf(afterFirst['test/e2e/flow.test.js']), ['@omega.js/devkit/test'], first);
  });

  test('in a brand on the manager, its test/e2e and a custom target name the manager door, and a framework target its own', () => {
    const dir = writeTree({
      ...inputs,
      'package.json': JSON.stringify({ name: 'a-brand', private: true, workspaces: ['targets/*'], devDependencies: { '@omega.js/manager': '*' } }),
      'targets/worker/package.json': JSON.stringify({ name: 'worker' }),
      'targets/worker/test/sums.test.js': GROUP,
    }, WORLD);
    const output = convert(dir);
    const after = snapshot(dir);

    assert.deepStrictEqual(doorsOf(after['test/e2e/flow.test.js']), ['@omega.js/manager/test'], output);
    assert.deepStrictEqual(doorsOf(after['targets/worker/test/sums.test.js']), ['@omega.js/manager/test'], output);
    assert.deepStrictEqual(doorsOf(after['targets/api/test/notes.test.js']), ['@omega.js/backend/test'], output);
  });

  test('a file already on a framework door is left unchanged and not listed', () => {
    assert.strictEqual(afterSecond['targets/api/test/notes.test.js'], afterFirst['targets/api/test/notes.test.js']);
    assert.deepStrictEqual(linesNaming(second, 'notes.test.js'), [], second);
  });
});

describe('what the converter leaves', () => {
  const inputs = {
    'group.test.js': GROUP,
    'flow.test.js': FLOW,
    'moved.test.js': MOVED,
    '_draft.test.js': GROUP,
    '_shared/kept.test.js': FLOW,
    'alias.test.js': ALIAS,
    'handed.test.js': HANDED,
    'sum-helper.js': "exports.checkSum = (expect, total) => { expect(total).toBe(3); };\n",
    'clash.test.js': CLASH,
    'hidden.test.js': hidden('helper'),
    'twins.test.js': TWINS,
    'hoisted.test.js': HOISTED,
    'stray.test.js': STRAY,
    'persona.test.js': OFF_DOOR,
    ...Object.fromEntries(Object.entries(LAYER_KEYS).map(([name, spec]) => [name, `${HEAD}\nmodule.exports = defineCases(${spec});\n`])),
  };
  let first;
  let afterFirst;
  let afterSecond;

  before(() => {
    const dir = writeTree(inputs, WORLD);
    first = convert(dir);
    afterFirst = snapshot(dir);
    convert(dir);
    afterSecond = snapshot(dir);
  });

  test('a file it cannot convert, a loop variable named state beside ctx.state, is listed and left byte for byte', () => {
    assert.notStrictEqual(afterFirst['group.test.js'], GROUP, first);
    assert.strictEqual(afterFirst['clash.test.js'], CLASH);
    assert.notStrictEqual(linesNaming(first, 'clash.test.js').length, 0, first);
  });

  test('an IIFE case list declaring a function the file also binds above it is listed naming the function, and left byte for byte', () => {
    assert.strictEqual(afterFirst['hidden.test.js'], inputs['hidden.test.js']);
    assert.match(linesNaming(first, 'hidden.test.js').join('\n'), /\bhelper\b/, first);
  });

  test('two IIFE case lists each declaring a function of one name are listed and left byte for byte', () => {
    assert.strictEqual(afterFirst['twins.test.js'], TWINS);
    assert.notStrictEqual(linesNaming(first, 'twins.test.js').length, 0, first);
  });

  test('an IIFE case list declaring a var the file also binds above it is listed and left byte for byte', () => {
    assert.strictEqual(afterFirst['hoisted.test.js'], HOISTED);
    assert.notStrictEqual(linesNaming(first, 'hoisted.test.js').length, 0, first);
  });

  test('a file passing the door expect beyond a same-file helper is listed and left byte for byte', () => {
    assert.strictEqual(afterFirst['alias.test.js'], ALIAS);
    assert.notStrictEqual(linesNaming(first, 'alias.test.js').length, 0, first);
    assert.strictEqual(afterFirst['handed.test.js'], HANDED);
    assert.notStrictEqual(linesNaming(first, 'handed.test.js').length, 0, first);
  });

  test('a file calling a helper that takes expect without handing it expect is listed naming the helper, and left byte for byte', () => {
    assert.strictEqual(afterFirst['stray.test.js'], STRAY);
    assert.match(linesNaming(first, 'stray.test.js').join('\n'), /^left \S*stray\.test\.js\S* .*\bcheckTotal\b/m, first);
  });

  test('a layer its framework has no row for, or a view on a suite not on boot, is listed naming its key and left byte for byte', () => {
    for (const [name, key] of [['in-app.test.js', /\blayer\b/], ['window.test.js', /\bview\b.*\bboot\b/]]) {
      assert.strictEqual(afterFirst[name], inputs[name], name);
      assert.match(linesNaming(first, name).join('\n'), new RegExp(`^left \\S*${name.replace('.', '\\.')}:\\d+ .*${key.source}`, 'm'), `${name} in\n${first}`);
    }
  });

  test('a context or secondLaunch its layer never reads is dropped with a note naming it, and the suite converts', () => {
    for (const [name, key] of [['page.test.js', 'context'], ['relaunch.test.js', 'secondLaunch']]) {
      assert.notStrictEqual(afterFirst[name], inputs[name], `${name} in\n${first}`);
      assert.doesNotMatch(afterFirst[name], new RegExp(`\\b${key}\\b`), afterFirst[name]);
      assert.match(linesNaming(first, name).join('\n'), new RegExp(`^note \\S*${name.replace('.', '\\.')}:\\d+ .*\\b${key}\\b`, 'm'), `${name} in\n${first}`);
    }
  });

  test('a file using auth off the backend door is listed, its reason naming that door, and left byte for byte', () => {
    assert.strictEqual(afterFirst['persona.test.js'], OFF_DOOR);
    const said = linesNaming(first, 'persona.test.js').join('\n');
    assert.match(said, /^left \S*persona\.test\.js:\d+ .*@omega\.js\/backend\/test/m, first);
    assert.doesNotMatch(said, /later stage/i, first);
  });

  test('a second run changes nothing', () => {
    assert.notStrictEqual(afterFirst['flow.test.js'], FLOW, first);
    assert.deepStrictEqual(afterSecond, afterFirst);
  });

  test('a file or folder whose name starts with _ is not touched', () => {
    assert.strictEqual(afterFirst['_draft.test.js'], GROUP);
    assert.strictEqual(afterFirst['_shared/kept.test.js'], FLOW);
    assert.deepStrictEqual(linesNaming(first, '_draft'), [], first);
    assert.deepStrictEqual(linesNaming(first, '_shared'), [], first);
  });

  test('a file already in the new shape is left unchanged and not listed', () => {
    assert.strictEqual(afterFirst['moved.test.js'], MOVED);
    assert.deepStrictEqual(linesNaming(first, 'moved.test.js'), [], first);
  });
});

describe('checks moved onto node:assert/strict, run under the kit runner', () => {
  const inputs = {
    'checks.test.js': NODE_CHECKS,
    'waits.test.js': NODE_WAITS,
    'moved-devkit.test.js': MOVED_DEVKIT,
    'moved-kit.test.js': MOVED_KIT,
    'looped-moved.test.js': LOOPED_MOVED,
    'callback-moved.test.js': CALLBACK_MOVED,
    'helper-moved.test.js': HELPER_MOVED,
    'thrown-text.test.js': THROWN_TEXT,
    'partial.test.js': PARTIAL,
    'partial-moved.test.js': PARTIAL_MOVED,
    'more-checks.test.js': MORE_CHECKS,
    'loose.test.js': LOOSE,
    'wait-answer.test.js': WAIT_ANSWER,
    'unawaited.test.js': UNAWAITED,
    'expect-helper.test.js': EXPECT_HELPER,
  };
  let first;
  let afterFirst;
  let afterSecond;
  let output;

  before(() => {
    const dir = writeLinkedTree(inputs, WORLD, DOORS);
    first = convert(dir);
    afterFirst = snapshot(dir);
    convert(dir);
    afterSecond = snapshot(dir);
    output = `${first}\n${runKit(dir)}`;
  });

  test('a converted file takes assert from Node once, above its door, and its door names neither expect nor until', () => {
    for (const name of ['checks.test.js', 'more-checks.test.js', 'waits.test.js', 'moved-devkit.test.js', 'moved-kit.test.js', 'loose.test.js']) {
      const lines = afterFirst[name].split('\n');
      const door = lines.findIndex((line) => /require\('(@omega\.js\/devkit|workkit-core)\/test'\)/.test(line));
      assert.strictEqual(lines.filter((line) => line === ASSERT_LINE).length, 1, `${name}:\n${afterFirst[name]}`);
      assert.ok(lines.indexOf(ASSERT_LINE) < door, `${name}:\n${afterFirst[name]}`);
      assert.ok(!doorNamesOf(afterFirst[name]).includes('expect'), `${name}:\n${afterFirst[name]}`);
      assert.ok(!doorNamesOf(afterFirst[name]).includes('until'), `${name}:\n${afterFirst[name]}`);
    }
  });

  test('a new-shape file taking expect from a door, under its own name or another, converts with its converted line', () => {
    for (const name of ['moved-devkit.test.js', 'moved-kit.test.js']) {
      const said = linesNaming(first, name);
      assert.notStrictEqual(afterFirst[name], inputs[name], first);
      assert.strictEqual(said.length, 1, first);
      assert.ok(said[0].startsWith('converted ') && said[0].endsWith(`${name} (2 cases)`), first);
    }
  });

  test('a new-shape file calling test in a loop prints no count, and runs every case', () => {
    assert.deepStrictEqual(linesNaming(first, 'looped-moved.test.js').map(unrooted), ['converted looped-moved.test.js (cases built in code)'], first);
    assert.deepStrictEqual(marksOf(output, 'looped-moved.test.js'), ['✓ reads gamma', '✓ reads alpha', '✓ reads beta'], output);
  });

  /** <name> converts with its one line, which states no exact case count. */
  const convertsUncounted = (name) => {
    const said = linesNaming(first, name).map(unrooted);
    assert.strictEqual(said.length, 1, first);
    assert.ok(said[0].startsWith(`converted ${name}`), first);
    assert.doesNotMatch(said[0], /\d+ cases?\b/, first);
  };

  test('a new-shape file calling test in a forEach callback prints no exact count, and runs every case', () => {
    convertsUncounted('callback-moved.test.js');
    assert.deepStrictEqual(marksOf(output, 'callback-moved.test.js'), ['✓ reads gamma', '✓ reads alpha', '✓ reads beta'], output);
  });

  test('a new-shape file calling test in a helper it calls twice prints no exact count, and runs every case', () => {
    convertsUncounted('helper-moved.test.js');
    assert.deepStrictEqual(marksOf(output, 'helper-moved.test.js'), ['✓ reads gamma', '✓ reads alpha'], output);
  });

  test('toBe holds on equal values and breaks on unequal ones with its message and Node comparison', () => {
    assert.deepStrictEqual(marksNamed(output, 'checks.test.js', ['toBe on equal values', 'toBe on unequal values']), [
      '✓ toBe on equal values', '✗ toBe on unequal values',
    ], output);
    const failure = failureIn(output, 'checks.test.js', 'toBe on unequal values');
    assert.ok(failure.includes('the sum'), output);
    assert.ok(failure.includes('3 !== 4'), output);
  });

  test('not.toBe holds on unequal values and breaks on equal ones', () => {
    assert.deepStrictEqual(marksNamed(output, 'checks.test.js', ['not.toBe on unequal values', 'not.toBe on equal values']), [
      '✓ not.toBe on unequal values', '✗ not.toBe on equal values',
    ], output);
  });

  test('toEqual compares strictly: equal records hold, a number and its text differ', () => {
    assert.deepStrictEqual(marksNamed(output, 'checks.test.js', ['toEqual on equal records', 'toEqual on a number and its text']), [
      '✓ toEqual on equal records', '✗ toEqual on a number and its text',
    ], output);
  });

  test('toStrictEqual holds on equal records and breaks on unequal ones with Node diff', () => {
    assert.deepStrictEqual(marksOf(output, 'moved-devkit.test.js'), [
      '✓ toStrictEqual on equal records', '✗ toStrictEqual on unequal records',
    ], output);
    const failure = failureIn(output, 'moved-devkit.test.js', 'toStrictEqual on unequal records');
    assert.ok(failure.includes('the record'), output);
    assert.ok(failure.includes('+ actual - expected'), output);
  });

  test('toBeTruthy and toBeFalsy read a value as true or false', () => {
    const names = ['toBeTruthy on text', 'toBeTruthy on empty text', 'toBeFalsy on zero', 'toBeFalsy on text'];
    assert.deepStrictEqual(marksNamed(output, 'checks.test.js', names), [
      '✓ toBeTruthy on text', '✗ toBeTruthy on empty text', '✓ toBeFalsy on zero', '✗ toBeFalsy on text',
    ], output);
  });

  test('toBeTruthy and toBeFalsy on an equality compare its two sides, breaking with Node comparison', () => {
    const names = [
      'toBeTruthy on an equality that holds', 'toBeTruthy on an equality that does not',
      'toBeFalsy on an inequality of equal values', 'toBeFalsy on an inequality of unequal values',
      'toBeTruthy on a typeof that holds', 'toBeTruthy on a typeof that does not',
    ];
    assert.deepStrictEqual(marksNamed(output, 'checks.test.js', names), [
      `✓ ${names[0]}`, `✗ ${names[1]}`, `✓ ${names[2]}`, `✗ ${names[3]}`, `✓ ${names[4]}`, `✗ ${names[5]}`,
    ], output);
    const sum = failureIn(output, 'checks.test.js', names[1]);
    assert.ok(sum.includes('the sum') && sum.includes('3 !== 4'), output);
    assert.ok(failureIn(output, 'checks.test.js', names[3]).includes("'a' !== 'b'"), output);
    assert.ok(failureIn(output, 'checks.test.js', names[5]).includes("'string' !== 'number'"), output);
  });

  test('a sync toThrow outside an await, in a callback or a helper callback, holds on a throw and breaks on a return inside its case', () => {
    const names = ['a forEach toThrow on a throw', 'a forEach toThrow on a return', 'a withVar toThrow on a throw', 'a withVar toThrow on a return'];
    assert.deepStrictEqual(marksOf(output, 'unawaited.test.js'), [
      `✓ ${names[0]}`, `✗ ${names[1]}`, `✓ ${names[2]}`, `✗ ${names[3]}`,
    ], output);
    assert.ok(failureIn(output, 'unawaited.test.js', names[1]).includes('Missing expected exception'), output);
    assert.ok(failureIn(output, 'unawaited.test.js', names[3]).includes('Missing expected exception'), output);
  });

  test('a same-file helper handed expect loses that parameter and argument, and its checks hold and break', () => {
    const text = afterFirst['expect-helper.test.js'];
    assert.doesNotMatch(text, /[(,]\s*(assert|expect)\s*[,)]|\b(assert|expect)\s*=>/, text);
    assert.deepStrictEqual(marksOf(output, 'expect-helper.test.js'), [
      '✓ a helper given expect, on the total', '✗ a helper given expect, on another total', '✓ a helper given expect alone',
    ], output);
    assert.ok(failureIn(output, 'expect-helper.test.js', 'a helper given expect, on another total').includes('4 !== 3'), output);
  });

  test('toMatch with a regex holds where the pattern matches and breaks where it does not', () => {
    assert.deepStrictEqual(marksNamed(output, 'checks.test.js', ['toMatch a regex that matches', 'toMatch a regex that does not']), [
      '✓ toMatch a regex that matches', '✗ toMatch a regex that does not',
    ], output);
  });

  test('toMatch with a string matches it as text, never as a pattern', () => {
    assert.deepStrictEqual(marksNamed(output, 'checks.test.js', ['toMatch text it holds', 'toMatch text only a pattern would find']), [
      '✓ toMatch text it holds', '✗ toMatch text only a pattern would find',
    ], output);
    assert.strictEqual(firstLine(failureIn(output, 'checks.test.js', 'toMatch text only a pattern would find')), 'expected "abc" to include "a.c"', output);
  });

  test('toContain finds an item of a list and text of a string, and breaks on a missing item naming the value it read', () => {
    const names = ['toContain an item of a list', 'toContain text of a string', 'toContain an item the list lacks'];
    assert.deepStrictEqual(marksNamed(output, 'checks.test.js', names), [
      '✓ toContain an item of a list', '✓ toContain text of a string', '✗ toContain an item the list lacks',
    ], output);
    assert.strictEqual(firstLine(failureIn(output, 'checks.test.js', names[2])), 'expected ["a","b"] to include "c"', output);
  });

  test('a toContain with its own message keeps it ahead of the value it read', () => {
    const failure = failureIn(output, 'checks.test.js', 'toContain with its message, on an item the list lacks');
    assert.strictEqual(firstLine(failure), 'the letters: expected ["a","b"] to include "c"', output);
  });

  test('a toContain on a value read with side effects reads it once, and is listed as a note', () => {
    assert.ok(afterFirst['checks.test.js'].includes("assert.ok(['a', 'b'].slice().includes('c'));"), afterFirst['checks.test.js']);
    assert.match(linesNaming(first, 'checks.test.js').join('\n'), /^note \S*checks\.test\.js:\d+ a toContain on a value read with side effects/m, first);
  });

  test('toThrow with a string holds only when the thrown message holds that text, regex characters and all', () => {
    assert.deepStrictEqual(marksNamed(output, 'checks.test.js', ['toThrow text the error holds', 'toThrow text the error lacks']), [
      '✓ toThrow text the error holds', '✗ toThrow text the error lacks',
    ], output);
  });

  test('toThrow with a string holding a slash, a bracket and a line end converts to a file that loads, its pattern matching that text alone', () => {
    assert.notStrictEqual(afterFirst['thrown-text.test.js'], THROWN_TEXT, first);
    assert.deepStrictEqual(marksOf(output, 'thrown-text.test.js'), [
      '✓ an error holding the text', '✗ an error lacking its line end',
    ], output);
  });

  test('an awaited rejects.toThrow holds on a rejection and breaks on a resolve', () => {
    assert.deepStrictEqual(marksNamed(output, 'checks.test.js', ['rejects.toThrow on a rejection', 'rejects.toThrow on a resolve']), [
      '✓ rejects.toThrow on a rejection', '✗ rejects.toThrow on a resolve',
    ], output);
  });

  test('toBeSuccess and toBeError check the response, toBeError its status too', () => {
    const names = ['toBeSuccess on a success', 'toBeSuccess on a failure', 'toBeError with its status', 'toBeError with another status'];
    assert.deepStrictEqual(marksNamed(output, 'checks.test.js', names), [
      '✓ toBeSuccess on a success', '✗ toBeSuccess on a failure', '✓ toBeError with its status', '✗ toBeError with another status',
    ], output);
  });

  test('a check under a renamed binding holds and breaks as its expect did, with its message and Node comparison', () => {
    assert.deepStrictEqual(marksOf(output, 'moved-kit.test.js'), [
      '✓ a renamed check that holds', '✗ a renamed check that breaks',
    ], output);
    const failure = failureIn(output, 'moved-kit.test.js', 'a renamed check that breaks');
    assert.ok(failure.includes('the total'), output);
    assert.ok(failure.includes('4 !== 5'), output);
  });

  test('a converted wait looks again until its condition turns true', () => {
    assert.deepStrictEqual(marksNamed(output, 'waits.test.js', ['a condition true on the third look']), [
      '✓ a condition true on the third look',
    ], output);
  });

  test('a converted wait whose condition never turns true fails as Node waitFor timing out', () => {
    assert.deepStrictEqual(marksNamed(output, 'waits.test.js', ['a condition never true']), ['✗ a condition never true'], output);
    assert.ok(failureIn(output, 'waits.test.js', 'a condition never true').includes('waitFor() timed out'), output);
  });

  test('a converted wait keeps its own bound, above Node default and below it', () => {
    const names = ['a condition true past Node default, inside its bound', 'a condition true past its bound, inside Node default'];
    assert.deepStrictEqual(marksNamed(output, 'waits.test.js', names), [
      '✓ a condition true past Node default, inside its bound', '✗ a condition true past its bound, inside Node default',
    ], output);
  });

  test('a converted wait with no bound still waits past Node default of 1000 ms', () => {
    assert.deepStrictEqual(marksNamed(output, 'waits.test.js', ['a condition true past Node default, with no bound']), [
      '✓ a condition true past Node default, with no bound',
    ], output);
  });

  test('a case reading the old waitFor answer is listed as left, and its file left byte for byte', () => {
    assert.strictEqual(afterFirst['wait-answer.test.js'], WAIT_ANSWER);
    assert.match(linesNaming(first, 'wait-answer.test.js').join('\n'), /^left \S*wait-answer\.test\.js\S* \S/m, first);
  });

  /** The marks of <held> and <broken> in more-checks.test.js are a pass then a failure. */
  const holdsThenBreaks = (held, broken) => {
    assert.deepStrictEqual(marksNamed(output, 'more-checks.test.js', [held, broken]), [`✓ ${held}`, `✗ ${broken}`], output);
  };

  test('toThrow with text or a regex reads the thrown message alone, never the error name', () => {
    holdsThenBreaks('toThrow text of the message', 'toThrow text of the name alone');
    holdsThenBreaks('toThrow a regex of the message', 'toThrow a regex of the name alone');
  });

  test('an awaited rejects.toThrow with text reads the rejection message alone, never the error name', () => {
    holdsThenBreaks('rejects.toThrow text of the message', 'rejects.toThrow text of the name alone');
  });

  test('toThrow with a class holds on that class and breaks on another', () => {
    holdsThenBreaks('toThrow the class thrown', 'toThrow another class');
  });

  test('toHaveProperty with one key holds on a record holding it and breaks on one without', () => {
    holdsThenBreaks('toHaveProperty on a record holding the key', 'toHaveProperty on a record without the key');
  });

  test('toBeGreaterThan holds above the bound and breaks at it', () => {
    holdsThenBreaks('toBeGreaterThan a smaller number', 'toBeGreaterThan an equal number');
  });

  test('toBeInstanceOf holds on its class and breaks on another', () => {
    holdsThenBreaks('toBeInstanceOf its class', 'toBeInstanceOf another class');
  });

  test('toBeDefined, toBeUndefined and toBeNull tell zero, undefined and null apart', () => {
    holdsThenBreaks('toBeDefined on zero', 'toBeDefined on undefined');
    holdsThenBreaks('toBeUndefined on undefined', 'toBeUndefined on null');
    holdsThenBreaks('toBeNull on null', 'toBeNull on undefined');
  });

  test('the .not forms of toContain, toMatch and toThrow hold and break the other way round', () => {
    holdsThenBreaks('not.toContain an item the list lacks', 'not.toContain an item of the list');
    assert.strictEqual(firstLine(failureIn(output, 'more-checks.test.js', 'not.toContain an item of the list')), 'expected ["a"] not to include "a"', output);
    holdsThenBreaks('not.toMatch a regex that misses', 'not.toMatch a regex that matches');
    holdsThenBreaks('not.toThrow on a return', 'not.toThrow on a throw');
  });

  test('a file taking the loose node:assert converts onto the strict one, so a loose-only pass breaks', () => {
    assert.ok(!afterFirst['loose.test.js'].includes("require('node:assert')"), afterFirst['loose.test.js']);
    assert.deepStrictEqual(marksOf(output, 'loose.test.js'), [
      '✓ the file takes the strict assert', '✗ toEqual on a number and its text',
    ], output);
  });

  test('a defineCases file holding a check the converter cannot rewrite is listed as left with its reason, and left byte for byte', () => {
    assert.strictEqual(afterFirst['partial.test.js'], PARTIAL);
    assert.match(linesNaming(first, 'partial.test.js').join('\n'), /^left \S*partial\.test\.js\S* \S/m, first);
  });

  test('a new-shape file holding a check the converter cannot rewrite is listed as a note with its reason', () => {
    assert.match(linesNaming(first, 'partial-moved.test.js').join('\n'), /^note \S*partial-moved\.test\.js\S* \S/m, first);
  });

  test('a second run over the converter output changes nothing', () => {
    assert.notStrictEqual(afterFirst['checks.test.js'], NODE_CHECKS, first);
    assert.deepStrictEqual(afterSecond, afterFirst);
  });
});

describe('a throw check with no matcher', () => {
  const NO_MATCHER = 'a toThrow with no matcher: name the error it expects';
  let first;
  let afterFirst;

  before(() => {
    const dir = writeTree({ 'bare-throws.test.js': BARE_THROWS, 'bare-throw-cases.test.js': BARE_THROW_CASES }, WORLD);
    first = convert(dir);
    afterFirst = snapshot(dir);
  });

  test('a bare toThrow, with a message, under rejects or awaited, is each listed naming the error to write', () => {
    const notes = linesNaming(first, 'bare-throws.test.js').filter((line) => line.startsWith('note ')).map(unrooted);
    // Lines of the converted file, which gains the assert require above its door.
    assert.deepStrictEqual(notes, [6, 7, 8, 9].map((line) => `note bare-throws.test.js:${line} ${NO_MATCHER}`), first);
  });

  test('a not.toThrow beside them still converts to doesNotThrow', () => {
    assert.match(afterFirst['bare-throws.test.js'], /^ {2}test\('a not\.toThrow', \(\) => \{ assert\.doesNotThrow\(\(\) => 'fine'\); \}\);$/m, afterFirst['bare-throws.test.js']);
  });

  test('a defineCases file holding a bare toThrow is listed as left with that reason, and left byte for byte', () => {
    assert.strictEqual(afterFirst['bare-throw-cases.test.js'], BARE_THROW_CASES);
    assert.deepStrictEqual(linesNaming(first, 'bare-throw-cases.test.js').map(unrooted), [`left bare-throw-cases.test.js:6 ${NO_MATCHER}`], first);
  });
});

describe('a backend suite converted onto emulator()', () => {
  const inputs = {
    'package.json': JSON.stringify({ name: 'a-brand', private: true, workspaces: ['targets/*'] }),
    'targets/api/package.json': JSON.stringify({ name: 'api', dependencies: { '@omega.js/backend': '*' } }),
    'targets/api/test/notes.test.js': READS,
    'targets/api/test/personas.test.js': PERSONAS,
    'targets/api/test/basics.test.js': BASICS,
    'targets/api/test/dynamic.test.js': DYNAMIC,
    'targets/api/test/users.test.js': USER,
    'targets/api/test/hooked.test.js': HOOKED,
    'targets/api/test/seeded.test.js': SEEDED,
    'targets/api/test/plain-method.test.js': PLAIN_METHOD,
    'packages/backend/test/boot/home.test.js': SCRATCH,
    'packages/backend/test/routes/vendored.test.js': VENDORED,
    'packages/backend/test/helpers/_scratch-home.js': 'exports.withScratchHome = (suite) => suite;\n',
    'targets/app/package.json': JSON.stringify({ name: 'app', dependencies: { '@omega.js/desktop': '*' } }),
    'targets/app/test/page.test.js': desktopReading('page'),
    'targets/app/test/exits.test.js': desktopReading('exits'),
  };
  let first;
  let afterFirst;
  let afterSecond;

  before(() => {
    const dir = writeTree(inputs, WORLD);
    first = convertFolder(dir, { cwd: dir }).join('\n');
    afterFirst = snapshot(dir);
    convertFolder(dir, { cwd: dir });
    afterSecond = snapshot(dir);
  });

  test('a case reading http and firestore from its context takes them from emulator() on the backend door, keeping its name and order', async () => {
    const text = afterFirst['targets/api/test/notes.test.js'];
    assert.notStrictEqual(text, READS, first);
    assert.deepStrictEqual(doorsOf(text), ['@omega.js/backend/test'], text);
    const { names, calls } = await runBackend(text);
    assert.deepStrictEqual(names, ['zeta reads a note', 'alpha posts a note'], text);
    assert.deepStrictEqual(calls, ['zeta reads a note: firestore.get notes/one', 'alpha posts a note: unsigned POST notes'], text);
  });

  test('a case auth persona signs its http through http.as, and auth none keeps it unsigned', async () => {
    const text = afterFirst['targets/api/test/personas.test.js'];
    assert.notStrictEqual(text, PERSONAS, first);
    assert.deepStrictEqual((await runBackend(text)).calls, [
      "reads the stats as admin: as('admin') GET omega/admin/stats",
      'posts a webhook signed out: unsigned POST omega/marketing/webhook',
    ], text);
  });

  test('a spec-level auth signs the http of a case naming none', async () => {
    const text = afterFirst['targets/api/test/basics.test.js'];
    assert.notStrictEqual(text, BASICS, first);
    assert.deepStrictEqual((await runBackend(text)).calls, ["reads the account: as('basic') GET omega/user"], text);
  });

  test('auth user signs its http as the user persona itself', async () => {
    const text = afterFirst['targets/api/test/users.test.js'];
    assert.notStrictEqual(text, USER, first);
    assert.deepStrictEqual((await runBackend(text)).calls, ["reads as a user: as('user') GET omega/user"], text);
  });

  test('a spec wrapped in withScratchHome is unwrapped onto devkit whole-process scratch home, and its cases still run', async () => {
    const text = afterFirst['packages/backend/test/boot/home.test.js'];
    assert.notStrictEqual(text, SCRATCH, first);
    assert.doesNotMatch(text, /_scratch-home|withScratchHome/, text);
    const required = [...text.matchAll(/require\(['"]([^'"]+)['"]\)/g)].map((match) => match[1]);
    assert.ok(required.some((id) => TEMP_HOME.test(id)), text);
    assert.deepStrictEqual((await runBackend(text)).calls, ['reads the home: unsigned GET omega/home'], text);
  });

  test('a suite on the vendored relative door converts fully: its expect calls become Node checks that hold and break', async () => {
    const text = afterFirst['packages/backend/test/routes/vendored.test.js'];
    assert.notStrictEqual(text, VENDORED, first);
    assert.doesNotMatch(text, /expect\.js|define-cases/, text);
    assert.ok(text.includes(ASSERT_LINE), text);
    // The first case holds, so the run stops on the second, with Node's assertion on the status.
    await assert.rejects(runBackend(text), (error) => error instanceof assert.AssertionError
      && error.message.includes('the status') && error.actual === 200 && error.expected === 404);
  });

  test('a suite setup and cleanup written as methods run as before and after, around the cases', async () => {
    const text = afterFirst['targets/api/test/hooked.test.js'];
    assert.notStrictEqual(text, HOOKED, first);
    assert.deepStrictEqual((await runBackend(text)).calls, [
      'before: note setup', 'first case: note first case', 'second case: note second case', 'after: note cleanup',
    ], text);
  });

  test('a suite hook reading http is signed in as the spec-level persona', async () => {
    const text = afterFirst['targets/api/test/seeded.test.js'];
    assert.notStrictEqual(text, SEEDED, first);
    assert.deepStrictEqual((await runBackend(text)).calls, [
      "before: as('basic') POST omega/seed", "reads the seed: as('basic') GET omega/seed",
    ], text);
  });

  test('a run method that is not async and reads a helper still runs', async () => {
    const text = afterFirst['targets/api/test/plain-method.test.js'];
    assert.notStrictEqual(text, PLAIN_METHOD, first);
    assert.deepStrictEqual((await runBackend(text)).calls, ['reads in a plain method: unsigned GET omega/user'], text);
  });

  test('a persona that is not a literal is listed for a hand with its own reason, never a later stage, and left byte for byte', () => {
    assert.strictEqual(afterFirst['targets/api/test/dynamic.test.js'], DYNAMIC);
    const said = linesNaming(first, 'dynamic.test.js').join('\n');
    assert.match(said, /^left \S*dynamic\.test\.js:\d+ \S/m, first);
    assert.match(said, /auth|persona/i, first);
    assert.doesNotMatch(said, /later stage/i, first);
  });

  test('a desktop helper read in a build-layer file is listed naming the layer that does not hand it, and left byte for byte', () => {
    for (const name of ['page.test.js', 'exits.test.js']) {
      assert.strictEqual(afterFirst[`targets/app/test/${name}`], inputs[`targets/app/test/${name}`], name);
      assert.match(linesNaming(first, name).join('\n'), /^left \S*\.test\.js:\d+ .*\bbuild layer does not hand\b/m, `${name} in\n${first}`);
    }
  });

  test('a second run over a converted backend file changes nothing', () => {
    assert.notStrictEqual(afterFirst['targets/api/test/notes.test.js'], READS, first);
    assert.deepStrictEqual(afterSecond, afterFirst);
  });
});
