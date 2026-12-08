/**
 * fnSource: a case body's text, the form a page or worker rebuilds it from.
 * Each subject's body text is rebuilt as an async function of `ctx` and must
 * give the result written beside it; a function with no readable source throws.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const expect = require('../../src/test/expect.js');
const { fnSource } = require('../../src/test/fn-source.js');

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
const CTX = { a: 2, b: 5 };

// An async rebuild takes a body that awaits and a plain one alike.
const rebuild = (fn) => new AsyncFunction('ctx', fnSource(fn));

const SUBJECTS = [
  {
    form: 'async arrow with a block body',
    fn: async (ctx) => {
      const value = await Promise.resolve(ctx.a);
      return value + ctx.b;
    },
    expected: 7,
  },
  {
    form: 'expression-bodied arrow',
    fn: (ctx) => ctx.a * ctx.b,
    expected: 10,
  },
  {
    form: 'plain function',
    fn: function plain(ctx) {
      return [ctx.a, ctx.b].join('-');
    },
    expected: '2-5',
  },
  {
    form: 'async method shorthand',
    fn: ({
      async run(ctx) {
        await null;
        return { sum: ctx.a + ctx.b };
      },
    }).run,
    expected: { sum: 7 },
  },
  {
    form: 'function holding a nested arrow with braces',
    fn: function nested(ctx) {
      const add = (x) => { return x + ctx.b; };
      return [ctx.a, 10].map((n) => { return add(n); });
    },
    expected: [7, 15],
  },
];

describe('fn-source: a function body as rebuildable text', () => {
  test('case-156 each function form gives body text that rebuilds to the same result', async () => {
    for (const { form, fn, expected } of SUBJECTS) {
      assert.strictEqual(typeof fnSource(fn), 'string', form);
      assert.deepStrictEqual(await fn({ ...CTX }), expected, form);
      assert.deepStrictEqual(await rebuild(fn)({ ...CTX }), expected, form);
    }
  });

  test('case-156 a bound or a native function throws naming the function', () => {
    function boundSubject(input) {
      return input.a;
    }
    assert.throws(() => fnSource(boundSubject.bind(null)), { message: /boundSubject/ });
    assert.throws(() => fnSource(Math.max), { message: /max/ });
  });

  test('case-156 a function whose parameter is not ctx throws naming the parameter', () => {
    assert.throws(() => fnSource(({ a }) => a), { message: /\(\{ a \}\)/ });
    assert.throws(() => fnSource(async (c) => c.a), { message: /\(c\)/ });
    assert.throws(() => fnSource((ctx, extra) => ctx.a + extra), { message: /\(ctx, extra\)/ });
    assert.strictEqual(fnSource(() => 1), 'return (\n1\n);');
    assert.strictEqual(fnSource(async ctx => ctx.a), 'return (\nctx.a\n);');
  });

  test('an expression-bodied arrow whose body starts after a comment rebuilds to a body that runs it', async () => {
    const afterLineComment = (ctx) => // the comment ends the line
      ctx.expect(ctx.a).toBe(3);
    const afterBlockComment = (ctx) => /* a comment
      over two lines */ ctx.expect(ctx.a).toBe(3);

    for (const fn of [afterLineComment, afterBlockComment]) {
      assert.throws(() => fn({ ...CTX, expect }), { message: /3/ });
      await assert.rejects(rebuild(fn)({ ...CTX, expect }), { message: /3/ });
    }
  });
});
