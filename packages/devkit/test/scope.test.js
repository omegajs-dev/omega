/**
 * readTestArgs, the one reader of `omega test`'s flags on every verb, and the
 * no-match signals a brand-root run and its targets share.
 */
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/devkit/test');
const { parseArgv } = require('@omega.js/devkit/argv');
const { GONE_SWITCHES } = require('@omega.js/devkit/test/gone-flags');

const { readTestArgs, noMatchMessage, noMatchExitCode, NO_MATCH_EXIT_CODE, FANOUT_ENV, UNMATCHED_ENV, reportUnmatched, unmatchedIn } = require('../src/test/scope.js');

// Every prefix word the old grammar answered to: each is refused now.
const PREFIX_WORDS = ['brand', 'project', 'framework', 'mgr', 'omega', 'full', 'desktop', 'extension', 'web', 'backend'];

// The gone runner flags, each as a verb's parse reads it.
const GONE = [['layer', 'build'], ['reporter', 'json'], ['isolation', 'process'], ['root', 'test'], ['log', 'out.log'], ['offline', true], ['seed-campaigns', true]];

// The new flag set every refusal shows.
const NEW_FLAGS = ['--target', '--scope', '--filter'];

describe('readTestArgs', () => {
  test('a bare run reads every target, the brand scope, no path and no filter, in each place', () => {
    for (const place of ['root', 'target', 'package']) {
      assert.deepStrictEqual(readTestArgs({ _: ['test'] }, place, []), { targets: null, scope: 'brand', paths: [], filter: null, refused: null }, place);
    }
  });

  test('--target, --scope, --filter and the paths after them are read as typed at a brand root', () => {
    const argv = parseArgv(['test', '--target=web,backend', '--scope=all', '--filter=auth', 'test/build', 'test/pages/x.test.js'], { booleans: GONE_SWITCHES });
    const read = readTestArgs(argv, 'root', null);

    assert.deepStrictEqual(read.targets, ['web', 'backend']);
    assert.strictEqual(read.scope, 'all');
    assert.deepStrictEqual(read.paths, ['test/build', 'test/pages/x.test.js']);
    assert.strictEqual(read.filter, 'auth');
    assert.strictEqual(read.refused, null);

    assert.strictEqual(readTestArgs({ _: ['test'], scope: 'framework' }, 'target', []).scope, 'framework');
    assert.strictEqual(readTestArgs({ _: ['test'], scope: 'brand' }, 'target', []).scope, 'brand');
  });

  test('every prefix word, bare or with a path, is refused by name, naming --scope', () => {
    for (const word of PREFIX_WORDS) {
      for (const token of [`${word}:`, `${word}:routes/general`]) {
        const { refused } = readTestArgs({ _: ['test', token] }, 'target', []);
        assert.ok(refused !== null && refused.includes(`${word}:`), `${token} is refused by name: ${refused}`);
        assert.ok(refused.includes('--scope'), `${token}: the refusal names --scope: ${refused}`);
      }
    }
  });

  test('every gone runner flag is refused by name with the new flag set', () => {
    for (const [flag, value] of GONE) {
      const argv = parseArgv(['test', value === true ? `--${flag}` : `--${flag}=${value}`, 'test/x.test.js'], { booleans: GONE_SWITCHES });
      assert.deepStrictEqual(argv._, ['test', 'test/x.test.js'], `--${flag} took no path as its value`);

      const { refused } = readTestArgs(argv, 'target', []);
      assert.ok(refused !== null && refused.includes(`--${flag}`), `--${flag} is refused by name: ${refused}`);
      for (const each of NEW_FLAGS) assert.ok(refused.includes(each), `the --${flag} refusal names ${each}: ${refused}`);
    }
  });

  test('an unknown --scope is refused naming brand, framework and all', () => {
    const { refused } = readTestArgs({ _: ['test'], scope: 'other' }, 'target', []);

    assert.ok(refused !== null && refused.includes('--scope'), refused);
    for (const scope of ['brand', 'framework', 'all']) assert.ok(refused.includes(scope), `the refusal names ${scope}: ${refused}`);
  });

  test('a bare --filter, or one with no text, is refused by name rather than read as a filter', () => {
    for (const filter of [true, '']) {
      const { refused, filter: read } = readTestArgs({ _: ['test'], filter }, 'target', []);
      assert.ok(refused !== null && refused.includes('--filter'), refused);
      assert.strictEqual(read, null);
    }
  });

  test('at a brand root, a bare --target, or one naming no target, is refused by name like an empty --filter', () => {
    for (const target of [true, '', ' , ']) {
      const { refused } = readTestArgs({ _: ['test'], target }, 'root', null);
      assert.ok(refused !== null && refused.includes('--target with no names'), `${JSON.stringify(target)}: ${refused}`);
    }
  });

  test('--target in a target or a package\'s own run is refused by name, saying it picks targets at the brand root', () => {
    for (const place of ['target', 'package']) {
      const { refused } = readTestArgs({ _: ['test'], target: 'web' }, place, []);
      assert.ok(refused !== null && refused.includes('--target'), `${place}: ${refused}`);
      assert.ok(refused.includes('brand root'), `${place}: the refusal says where --target picks: ${refused}`);
    }
  });

  test('--scope in a framework package\'s own run is refused by name, whatever its value, and read in a target', () => {
    for (const scope of ['brand', 'framework', 'all', 'other']) {
      const { refused } = readTestArgs({ _: ['test'], scope }, 'package', []);
      assert.ok(refused !== null && refused.includes('--scope') && refused.includes('own test/'), `${scope}: ${refused}`);
    }
    assert.strictEqual(readTestArgs({ _: ['test'], scope: 'all' }, 'target', []).refused, null);
  });

  test('a --lane the verb does not declare is refused naming the declared lanes, a declared one is read, and a brand root hands every lane on', () => {
    assert.strictEqual(readTestArgs({ _: ['test'], lane: 'stripe-lvie' }, 'target', ['stripe-live']).refused, 'Unknown lane "stripe-lvie" (lanes: stripe-live)');
    assert.strictEqual(readTestArgs({ _: ['test'], lane: 'stripe-live' }, 'package', []).refused, 'Unknown lane "stripe-live" (lanes: none declared)');
    assert.strictEqual(readTestArgs({ _: ['test'], lane: 'stripe-live' }, 'target', ['stripe-live']).refused, null);
    assert.strictEqual(readTestArgs({ _: ['test'], lane: 'nonexistent' }, 'root', null).refused, null);
  });

  test('lanes that are neither a list nor null are a caller\'s bug, thrown', () => {
    assert.throws(() => readTestArgs({ _: ['test'] }, 'target'), /lanes/);
    assert.throws(() => readTestArgs({ _: ['test'] }, 'target', 'stripe-live'), /lanes/);
  });

  test('a place that is no root, target or package is a caller\'s bug, thrown', () => {
    assert.throws(() => readTestArgs({ _: ['test'] }), /place/);
    assert.throws(() => readTestArgs({ _: ['test'] }, 'brand'), /place/);
  });
});

describe('scope', () => {
  test('the no-match line is one sentence naming the target (#814)', () => {
    assert.strictEqual(noMatchMessage('renderer/does-not-exist'), 'No test file matches "renderer/does-not-exist".');
  });

  test('a no-match exits 1 alone and with a distinct code inside a brand-root fan-out (#814)', () => {
    // The brand root forwards ONE target to every target, where a target that
    // does not carry it is a no-op rather than a typo. The code is how the
    // fan-out tells a miss from a failure.
    assert.strictEqual(NO_MATCH_EXIT_CODE, 3);
    assert.strictEqual(FANOUT_ENV, 'OMEGA_TEST_FANOUT');

    assert.strictEqual(noMatchExitCode({}), 1);
    assert.strictEqual(noMatchExitCode({ OMEGA_TEST_FANOUT: '' }), 1);
    assert.strictEqual(noMatchExitCode({ OMEGA_TEST_FANOUT: '1' }), 3);
  });

  test('reportUnmatched names each path in the fan-out\'s file, read back whole by unmatchedIn, and writes nothing with no file handed', () => {
    const file = path.join(mkTmp('omega-scope-unmatched-'), 'unmatched');
    assert.deepStrictEqual(unmatchedIn(file), []);

    reportUnmatched(['routes/x', 'a "quoted" path'], { [UNMATCHED_ENV]: file });
    reportUnmatched(['test/nope.test.js'], { [UNMATCHED_ENV]: file });
    reportUnmatched(['ignored'], {});

    assert.deepStrictEqual(unmatchedIn(file), ['routes/x', 'a "quoted" path', 'test/nope.test.js']);
  });
});
