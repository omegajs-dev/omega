// Main-process tests for lib/storage.js: round-trip, dot-notation, persistence, broadcast.
//
// `omega` is a fully-initialized @omega.js/desktop main instance (skipWindowCreation: true).

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

describe('storage (main)', () => {
  inApp('main', ({ test, after, steps, omega }) => {
    const step = steps();
    after(async () => {
      omega.storage.clear();
    });

    test('set + get round-trip', step(() => {
      omega.storage.set('hello', 'world');
      return omega.storage.get('hello');
    }), (value) => assert.strictEqual(value, 'world'));

    test('get returns default when missing', step(() => ({
      fallback: omega.storage.get('nope', 'fallback'),
      missing: typeof omega.storage.get('nope'),
    })), ({ fallback, missing }) => {
      assert.strictEqual(fallback, 'fallback');
      assert.strictEqual(missing, 'undefined');
    });

    test('has reflects presence', step(() => {
      omega.storage.set('present', 1);
      return { present: omega.storage.has('present'), absent: omega.storage.has('absent') };
    }), ({ present, absent }) => {
      assert.strictEqual(present, true);
      assert.strictEqual(absent, false);
    });

    test('delete removes the key', step(() => {
      omega.storage.set('temp', 'x');
      omega.storage.delete('temp');
      return omega.storage.has('temp');
    }), (value) => assert.strictEqual(value, false));

    test('dot-notation nested paths', step(() => {
      omega.storage.set('window.main.bounds', { x: 10, y: 20, w: 800, h: 600 });
      return { bounds: omega.storage.get('window.main.bounds'), width: omega.storage.get('window.main.bounds.w') };
    }), ({ bounds, width }) => {
      assert.deepStrictEqual(bounds, { x: 10, y: 20, w: 800, h: 600 });
      assert.strictEqual(width, 800);
    });

    test('onChange fires for the watched key', step(async () => {
      const calls = [];
      const unsub = omega.storage.onChange('watched', (value, previous) => {
        calls.push({ value, previous });
      });
      omega.storage.set('watched', 'first');
      omega.storage.set('watched', 'second');
      unsub();
      omega.storage.set('watched', 'third'); // should NOT fire after unsub
      return { calls };
    }), ({ calls }) => {
      assert.strictEqual(calls.length, 2);
      assert.strictEqual(calls[0].value, 'first');
      assert.strictEqual(calls[1].value, 'second');
      assert.strictEqual(calls[1].previous, 'first');
    });

    test('clear empties the store', step(() => {
      omega.storage.set('a', 1);
      omega.storage.set('b', 2);
      omega.storage.clear();
      return { a: omega.storage.has('a'), b: omega.storage.has('b') };
    }), ({ a, b }) => {
      assert.strictEqual(a, false);
      assert.strictEqual(b, false);
    });

    test('getPath returns the on-disk file location', step(() => {
      const p = omega.storage.getPath();
      return { type: typeof p, p };
    }), ({ type, p }) => {
      assert.strictEqual(type, 'string');
      assert.match(p, /omega-storage\.json$/);
    });
  });
});
