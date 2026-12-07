/**
 * `withEnv` against the real process: the named vars hold inside `fn`, for a
 * sync, async or throwing body, and each is back as it was afterwards.
 */
const { describe, test, expect } = require('@omega.js/devkit/test');
const { spawnSync } = require('node:child_process');

const { withEnv } = require('../src/test/with-env.js');

// The two vars this file sets, as the live process holds them.
function seen() {
  return [process.env.OMEGA_WITH_SET, process.env.OMEGA_WITH_CLEAR];
}

describe('withEnv', () => {
  test('sets and deletes the named vars inside fn, and puts each back after', () => {
    delete process.env.OMEGA_WITH_SET;
    process.env.OMEGA_WITH_CLEAR = 'before';
    try {
      const inside = withEnv({ OMEGA_WITH_SET: 'set', OMEGA_WITH_CLEAR: undefined }, () => {
        expect('OMEGA_WITH_CLEAR' in process.env).toBe(false);
        return seen();
      });

      expect(inside).toEqual(['set', undefined]);
      expect(seen()).toEqual([undefined, 'before']);
      expect('OMEGA_WITH_SET' in process.env).toBe(false);
    } finally {
      delete process.env.OMEGA_WITH_CLEAR;
    }
  });

  test('an async fn keeps the vars until its promise settles', async () => {
    delete process.env.OMEGA_WITH_SET;
    const pending = withEnv({ OMEGA_WITH_SET: 'async' }, async () => {
      await new Promise((resolve) => setImmediate(resolve));
      return process.env.OMEGA_WITH_SET;
    });

    expect(process.env.OMEGA_WITH_SET).toBe('async');
    expect(await pending).toBe('async');
    expect('OMEGA_WITH_SET' in process.env).toBe(false);
  });

  test('a throwing fn puts the vars back and the error reaches the caller', () => {
    process.env.OMEGA_WITH_SET = 'kept';
    try {
      expect(() => withEnv({ OMEGA_WITH_SET: 'thrown' }, () => { throw new Error('boom'); })).toThrow('boom');
      expect(process.env.OMEGA_WITH_SET).toBe('kept');
    } finally {
      delete process.env.OMEGA_WITH_SET;
    }
  });

  test('a child spawned inside fn sees the set value', () => {
    const script = 'process.stdout.write(String(process.env.OMEGA_WITH_SET))';
    const child = withEnv({ OMEGA_WITH_SET: 'child' }, () => spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' }).stdout);

    expect(child).toBe('child');
  });
});
