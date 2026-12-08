// Contract cases for src/test/expect.js, the one assertion every suite gets as ctx.expect.
//
// A check that must FAIL is caught with a plain try/catch, never with the matcher under
// test, so a broken expect cannot pass its own test: a check that passes when it must
// fail throws a plain Error from failure() below.

const jetpack = require('fs-jetpack');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const expect = require('../../src/test/expect.js');
const { normalizeSpec, runSuite } = require('../../src/test/run-case.js');

const SOURCE_DIR = path.join(__dirname, '..', '..', 'src', 'test');

// Run a check that must fail synchronously; return what it threw.
function failure(check) {
  try {
    check();
  } catch (error) {
    return error;
  }
  throw new Error('expected the check to fail, and it passed');
}

// Run a check that must fail synchronously with an AssertionError; return the error.
function fails(t, check) {
  const error = failure(check);
  assert.strictEqual(error.name, 'AssertionError');
  return error;
}

// Await a check that must reject with an AssertionError; return the reason.
async function rejects(t, pending) {
  try {
    await pending;
  } catch (error) {
    assert.strictEqual(error.name, 'AssertionError');
    return error;
  }
  throw new Error('expected the check to reject, and it resolved');
}

// An array of length 2 whose index 0 is a hole and index 1 holds 1.
function withHole() {
  const array = new Array(2);
  array[1] = 1;
  return array;
}

class Point {
  constructor() {
    this.x = 1;
  }
}

function throwing(error) {
  return () => {
    throw error;
  };
}

describe('expect: the one assertion', () => {
  test('case-01 toBe passes on equal and throws an AssertionError on unequal', (t) => {
    expect(1).toBe(1);
    fails(t, () => expect(1).toBe(2));
  });

  test('case-02 toBe compares by Object.is (NaN equals NaN, 0 is not -0)', (t) => {
    expect(NaN).toBe(NaN);
    fails(t, () => expect(0).toBe(-0));
  });

  test('case-03 a message prefixes the failure text', (t) => {
    const error = fails(t, () => expect(1, 'count').toBe(2));
    assert.strictEqual(error.message.startsWith('count: '), true);
  });

  test('case-04 toEqual compares Dates by time', (t) => {
    expect(new Date(1000)).toEqual(new Date(1000));
    fails(t, () => expect(new Date(1000)).toEqual(new Date(2000)));
  });

  test('case-05 toEqual compares Map, Set, RegExp and typed arrays by content', (t) => {
    expect(new Map([['a', 1]])).toEqual(new Map([['a', 1]]));
    expect(new Set([1, 2])).toEqual(new Set([1, 2]));
    expect(/a+/g).toEqual(/a+/g);
    expect(new Uint8Array([1, 2])).toEqual(new Uint8Array([1, 2]));

    fails(t, () => expect(new Map([['a', 1]])).toEqual(new Map([['a', 2]])));
    fails(t, () => expect(new Set([1, 2])).toEqual(new Set([1, 3])));
    fails(t, () => expect(/a+/g).toEqual(/b+/g));
    fails(t, () => expect(/a+/g).toEqual(/a+/i));
    fails(t, () => expect(new Uint8Array([1, 2])).toEqual(new Uint8Array([1, 3])));
  });

  test('case-06 toEqual counts an undefined value as a key', (t) => {
    fails(t, () => expect({ a: undefined }).toEqual({}));
    fails(t, () => expect({}).toEqual({ a: undefined }));
  });

  test('case-07 toEqual compares prototypes (object versus class instance)', (t) => {
    fails(t, () => expect({ x: 1 }).toEqual(new Point()));
    fails(t, () => expect(new Point()).toEqual({ x: 1 }));
  });

  test('case-08 toEqual returns on two equal cyclic structures', () => {
    const left = { name: 'node' };
    left.self = left;
    const right = { name: 'node' };
    right.self = right;
    expect(left).toEqual(right);
  });

  test('case-09 toHaveProperty follows a dot path', (t) => {
    expect({ a: { b: 1 } }).toHaveProperty('a.b');
    fails(t, () => expect({ a: { b: 1 } }).toHaveProperty('a.c'));
  });

  test('case-10 toHaveProperty compares a value, and an array path names a dotted key', (t) => {
    expect({ a: { b: 1 } }).toHaveProperty('a.b', 1);
    fails(t, () => expect({ a: { b: 1 } }).toHaveProperty('a.b', 2));

    expect({ 'a.b': 1 }).toHaveProperty(['a.b']);
    fails(t, () => expect({ 'a.b': 1 }).toHaveProperty('a.b'));
  });

  test('case-11 OrEqual comparisons pass at the boundary and throw one past it', (t) => {
    expect(5).toBeGreaterThanOrEqual(5);
    expect(5).toBeLessThanOrEqual(5);
    fails(t, () => expect(4).toBeGreaterThanOrEqual(5));
    fails(t, () => expect(6).toBeLessThanOrEqual(5));
  });

  test('case-12 toBeTypeOf checks typeof, plus array', (t) => {
    expect('text').toBeTypeOf('string');
    expect([1]).toBeTypeOf('array');
    fails(t, () => expect('text').toBeTypeOf('object'));
  });

  test('case-13 sync toThrow needs no await and returns undefined', () => {
    const result = expect(throwing(new Error('boom'))).toThrow();
    assert.strictEqual(result, undefined);
  });

  test('case-14 sync toThrow on a function that does not throw fails synchronously', (t) => {
    fails(t, () => expect(() => 1).toThrow());
  });

  test('case-15 toThrow on an async function returns a promise to await', async (t) => {
    await expect(async () => {
      throw new Error('boom');
    }).toThrow();
    await rejects(t, expect(async () => 1).toThrow());
  });

  test('case-16 toThrow with a string matcher checks a substring of the message', (t) => {
    expect(throwing(new Error('a boom here'))).toThrow('boom');
    fails(t, () => expect(throwing(new Error('a boom here'))).toThrow('nope'));
  });

  test('case-16 toThrow with a RegExp matcher tests the message', (t) => {
    expect(throwing(new Error('a boom here'))).toThrow(/bo+m/);
    fails(t, () => expect(throwing(new Error('a boom here'))).toThrow(/zzz/));
  });

  test('case-16 toThrow with a class matcher checks instanceof', (t) => {
    expect(throwing(new TypeError('bad type'))).toThrow(TypeError);
    fails(t, () => expect(throwing(new TypeError('bad type'))).toThrow(RangeError));
  });

  test('case-16 toThrow with a validator passes when it returns true, called with the error', () => {
    const thrown = new Error('a boom here');
    let received = null;
    expect(throwing(thrown)).toThrow((error) => {
      received = error;
      return true;
    });
    assert.strictEqual(received, thrown);
  });

  test('case-16 toThrow with a validator throws an AssertionError when it returns false', (t) => {
    fails(t, () => expect(throwing(new Error('a boom here'))).toThrow(() => false));
  });

  test('case-16 toThrow with a validator lets the validator throw through unchanged', () => {
    const own = new RangeError('validator broke');
    const error = failure(() => expect(throwing(new Error('a boom here'))).toThrow(() => {
      throw own;
    }));
    assert.strictEqual(error, own);
  });

  test('case-16 toThrow with an object matcher checks each key', (t) => {
    const make = () => Object.assign(new Error('a boom here'), { code: 'E_X', details: { a: 1 } });

    expect(throwing(make())).toThrow({ code: 'E_X', message: /boom/, details: { a: 1 } });
    fails(t, () => expect(throwing(make())).toThrow({ code: 'E_Y' }));
    fails(t, () => expect(throwing(make())).toThrow({ message: /zzz/ }));
    fails(t, () => expect(throwing(make())).toThrow({ details: { a: 2 } }));
  });

  test('case-17 rejects.toThrow passes on a rejecting promise and rejects on a fulfilling one', async (t) => {
    await expect(Promise.reject(new Error('x marks'))).rejects.toThrow(/x/);
    await rejects(t, expect(Promise.resolve('fine')).rejects.toThrow(/x/));
  });

  test('case-18 not inverts toBe, toEqual, toContain and toThrow', (t) => {
    expect(1).not.toBe(2);
    fails(t, () => expect(1).not.toBe(1));

    expect({ a: 1 }).not.toEqual({ a: 2 });
    fails(t, () => expect({ a: 1 }).not.toEqual({ a: 1 }));

    expect([1, 2]).not.toContain(3);
    fails(t, () => expect([1, 2]).not.toContain(2));
    expect('abc').not.toContain('z');
    fails(t, () => expect('abc').not.toContain('b'));

    expect(() => 1).not.toThrow();
    fails(t, () => expect(throwing(new Error('boom'))).not.toThrow());
  });

  test('case-19 expect.fail throws with the given message', () => {
    const error = failure(() => expect.fail('why'));
    assert.strictEqual(error.message, 'why');
  });

  test('case-20 toBeSuccess passes on success: true, toBeError throws there', (t) => {
    expect({ success: true }).toBeSuccess();
    fails(t, () => expect({ success: true }).toBeError());
  });

  test('case-21 toBeError checks the status when given one', (t) => {
    expect({ success: false, status: 401 }).toBeError(401);
    fails(t, () => expect({ success: false, status: 401 }).toBeError(403));
  });

  test('case-22 expect.js and run-case.js contain no require call', () => {
    for (const name of ['expect.js', 'run-case.js']) {
      const source = jetpack.read(path.join(SOURCE_DIR, name));
      assert.strictEqual(typeof source, 'string', `${name} exists`);
      assert.strictEqual(/\brequire\s*\(/.test(source), false, `${name} has a require call`);
    }
  });

  test('case-69 toEqual tells a hole from a value and from undefined', (t) => {
    fails(t, () => expect(withHole()).toEqual([2, 1]));
    fails(t, () => expect(withHole()).toEqual([undefined, 1]));
    fails(t, () => expect([undefined, 1]).toEqual(withHole()));
    expect(withHole()).toEqual(withHole());
  });

  test('case-70 toEqual pairs Set members and Map keys one to one', (t) => {
    fails(t, () => expect(new Set([{ x: 1 }, { x: 1 }])).toEqual(new Set([{ x: 1 }, { x: 2 }])));
    fails(t, () => expect(new Map([[{ x: 1 }, 'v'], [{ x: 1 }, 'v']]))
      .toEqual(new Map([[{ x: 1 }, 'v'], [{ x: 2 }, 'v']])));
    expect(new Set([{ x: 1 }, { x: 2 }])).toEqual(new Set([{ x: 2 }, { x: 1 }]));
  });

  test('case-71 toEqual keeps no trace of a failed trial pairing', (t) => {
    const o = { v: 1 };
    const p = { v: 2 };
    const q = { v: 1 };
    const r = { v: 2 };
    fails(t, () => expect([new Set([o, r]), o]).toEqual([new Set([p, q]), p]));
  });

  test('case-72 toEqual compares boxed primitives by their value', (t) => {
    fails(t, () => expect(new Number(1)).toEqual(new Number(2)));
    fails(t, () => expect(new Boolean(true)).toEqual(new Boolean(false)));
    expect(new Number(1)).toEqual(new Number(1));
  });

  test('case-73 toEqual compares symbol keys', (t) => {
    const key = Symbol('key');
    fails(t, () => expect({ [key]: 1 }).toEqual({ [key]: 2 }));
    expect({ [key]: 1 }).toEqual({ [key]: 1 });
  });

  test('case-74 toEqual treats a NaN value as equal to NaN', () => {
    expect({ a: NaN }).toEqual({ a: NaN });
  });

  test('case-75 toEqual tells an own key from an inherited one', (t) => {
    const proto = { a: 1 };
    const own = Object.create(proto);
    own.a = 1;
    const inherits = Object.create(proto);
    fails(t, () => expect(own).toEqual(inherits));
    fails(t, () => expect(inherits).toEqual(own));
  });

  test('case-76 toThrow with a number, null or boolean matcher is a usage error, never a pass', () => {
    for (const matcher of [404, null, true]) {
      const error = failure(() => expect(throwing(new Error('boom'))).toThrow(matcher));
      assert.ok(error.message.includes('toThrow'), String(matcher));
    }
  });

  test('case-77 toThrow with a validator that returns a truthy non-true value throws', (t) => {
    fails(t, () => expect(throwing(new Error('boom'))).toThrow(() => 1));
  });

  test('case-78 toMatch with a RegExp and with a string', (t) => {
    expect('hello world').toMatch(/wor/);
    fails(t, () => expect('hello world').toMatch(/xyz/));
    expect('hello world').toMatch('lo w');
    fails(t, () => expect('hello world').toMatch('nope'));
  });

  test('case-90 a global or sticky regex matches the same way on every call', (t) => {
    const global = /wor/g;
    expect('hello world').toMatch(global);
    expect('hello world').toMatch(global);
    const boom = /boom/g;
    const thrower = () => { throw new Error('boom'); };
    expect(thrower).toThrow(boom);
    expect(thrower).toThrow(boom);
    expect(thrower).toThrow({ message: boom });
    expect(thrower).toThrow({ message: boom });
    const sticky = /wor/y;
    fails(t, () => expect('hello world').toMatch(sticky));
    fails(t, () => expect('hello world').toMatch(sticky));
  });

  test('case-78 toBeInstanceOf', (t) => {
    expect(new Point()).toBeInstanceOf(Point);
    fails(t, () => expect({ x: 1 }).toBeInstanceOf(Point));
  });

  test('case-78 toBeTruthy and toBeFalsy', (t) => {
    expect(1).toBeTruthy();
    fails(t, () => expect(0).toBeTruthy());
    expect('').toBeFalsy();
    fails(t, () => expect('x').toBeFalsy());
  });

  test('case-78 toBeDefined, toBeUndefined and toBeNull', (t) => {
    expect(0).toBeDefined();
    fails(t, () => expect(undefined).toBeDefined());
    expect(undefined).toBeUndefined();
    fails(t, () => expect(null).toBeUndefined());
    expect(null).toBeNull();
    fails(t, () => expect(undefined).toBeNull());
  });

  test('case-78 toContain on an array and on a string', (t) => {
    expect([1, 2]).toContain(2);
    fails(t, () => expect([1, 2]).toContain(3));
    expect('abc').toContain('b');
    fails(t, () => expect('abc').toContain('z'));
  });

  test('case-78 toBeGreaterThan and toBeLessThan throw at the boundary', (t) => {
    expect(6).toBeGreaterThan(5);
    fails(t, () => expect(5).toBeGreaterThan(5));
    expect(4).toBeLessThan(5);
    fails(t, () => expect(5).toBeLessThan(5));
  });

  test('case-78 toHaveProperty on an inherited key', (t) => {
    const inherits = Object.create({ a: 1 });
    expect(inherits).toHaveProperty('a');
    expect(inherits).toHaveProperty('a', 1);
    fails(t, () => expect(inherits).toHaveProperty('a', 2));
    fails(t, () => expect(inherits).toHaveProperty('b'));
  });

  test('case-78 rejects.toBe checks the rejection reason', async (t) => {
    await expect(Promise.reject('reason')).rejects.toBe('reason');
    await rejects(t, expect(Promise.reject('reason')).rejects.toBe('other'));
  });

  test('case-114 a case that calls ctx.expect.fail fails with an AssertionError carrying the message', async () => {
    const events = [];
    const suite = normalizeSpec([{ name: 'fails on purpose', run: (inner) => inner.expect.fail('m-114') }], { file: __filename });
    await runSuite(suite, { expect, extras: {}, defaultTimeout: 5000, report: (event) => events.push(event) });

    assert.strictEqual(events.length, 1);
    assert.strictEqual(events[0].status, 'fail');
    assert.strictEqual(events[0].error.name, 'AssertionError');
    assert.ok(events[0].error.message.includes('m-114'));
  });
});
