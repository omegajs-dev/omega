/**
 * readTestArgs, the one reader of `omega test`'s flags on every verb, and the
 * no-match signals a brand-root run and its targets share.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const { parseArgv } = require('@omega.js/devkit/argv');

const { readTestArgs, noMatchMessage, noMatchExitCode, NO_MATCH_EXIT_CODE, FANOUT_ENV } = require('../../../src/test/scope.js');

// Every prefix word the reader refuses, naming --scope.
const PREFIX_WORDS = ['brand', 'project', 'framework', 'mgr', 'omega', 'full', 'desktop', 'extension', 'web', 'backend'];

// Runner flags no run takes, each with a value a script may still hand it.
const GONE = [['layer', 'build'], ['reporter', 'json'], ['isolation', 'process'], ['root', 'test'], ['log', 'out.log']];

// The new flag set every refusal shows.
const NEW_FLAGS = ['--target', '--scope', '--filter', '--pool'];

/** What one typed line asks for in a target, through the parse a verb reads it by. */
const readLine = (args, line = {}, place = 'target') => readTestArgs(parseArgv(['test', ...args]), place, [], { args: ['test', ...args], ...line });

describe('readTestArgs', () => {
  test('a bare run reads every target, the brand scope, no path, no filter and no width, in each place', () => {
    for (const place of ['root', 'target', 'package']) {
      assert.deepStrictEqual(readTestArgs({ _: ['test'] }, place, []), { targets: null, scope: 'brand', paths: [], filter: null, pool: null, refused: null }, place);
    }
  });

  test('--target, --scope, --filter, --pool and the paths after them are read as typed at a brand root', () => {
    const read = readLine(['--target=web,backend', '--scope=all', '--filter=auth', '--pool=2', 'test/build', 'test/pages/x.test.js'], {}, 'root');

    assert.deepStrictEqual(read.targets, ['web', 'backend']);
    assert.strictEqual(read.scope, 'all');
    assert.deepStrictEqual(read.paths, ['test/build', 'test/pages/x.test.js']);
    assert.strictEqual(read.filter, 'auth');
    assert.strictEqual(read.pool, 2);
    assert.strictEqual(read.refused, null);

    assert.strictEqual(readTestArgs({ _: ['test'], scope: 'framework' }, 'target', []).scope, 'framework');
    assert.strictEqual(readTestArgs({ _: ['test'], scope: 'brand' }, 'target', []).scope, 'brand');
  });

  test('a path with no --scope is looked for in every scope, and a --scope typed beside it holds', () => {
    for (const place of ['root', 'target']) {
      assert.strictEqual(readTestArgs({ _: ['test', 'test/build'] }, place, []).scope, 'all', place);
      assert.strictEqual(readTestArgs({ _: ['test', 'test/build'], scope: 'brand' }, place, []).scope, 'brand', place);
    }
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

  test('a runner flag no run takes is refused by name with the flags a run does take', () => {
    for (const [flag, value] of GONE) {
      const { refused } = readLine([`--${flag}=${value}`, 'test/x.test.js']);
      assert.ok(refused !== null && refused.includes(`--${flag}`), `--${flag} is refused by name: ${refused}`);
      for (const each of NEW_FLAGS) assert.ok(refused.includes(each), `the --${flag} refusal names ${each}: ${refused}`);
    }
  });

  test('an unknown --scope is refused naming brand, framework and all', () => {
    const { refused } = readTestArgs({ _: ['test'], scope: 'other' }, 'target', []);

    assert.ok(refused !== null && refused.includes('--scope'), refused);
    for (const scope of ['brand', 'framework', 'all']) assert.ok(refused.includes(scope), `the refusal names ${scope}: ${refused}`);
  });

  test('a --scope refusal names the flag as typed, with or without a value, and a --lane with no name says so', () => {
    for (const [args, named] of [[['--scope'], '--scope'], [['--no-scope'], '--no-scope'], [['--scope='], '--scope='], [['--scope=other'], '--scope=other'], [['--scope', 'other'], '--scope=other']]) {
      assert.strictEqual(readLine(args).refused, `omega test refuses ${named}: the scope is brand, framework or all`, args.join(' '));
    }
    assert.strictEqual(readLine(['--lane']).refused, '--lane needs a name (lanes: none declared)');
  });

  test('a --filter with its text after a space, bare, empty or given twice is refused with the kit\'s reason, never read as a filter', () => {
    const misused = [
      [['--filter', 'alpha'], '--filter needs a text'],
      [['--filter'], '--filter needs a text'],
      [['--filter='], '--filter needs a text'],
      [['--no-filter'], '--filter needs a text'],
      [['--filter=alpha', '--filter=beta'], '--filter is given once'],
      [['--filter=alpha', '--filter', 'beta'], '--filter is given once'],
    ];
    for (const [args, reason] of misused) {
      const { refused, filter } = readLine(args);
      assert.ok(refused !== null && refused.includes(reason), `${args.join(' ')}: ${refused}`);
      assert.ok(refused.includes('--filter=<text>'), `${args.join(' ')}: the refusal shows the form to type: ${refused}`);
      assert.strictEqual(filter, null, args.join(' '));
    }
  });

  test('a flag no run takes is refused by name, long, kebab or short, in each place', () => {
    for (const place of ['root', 'target', 'package']) {
      for (const [args, named] of [[['--fliter=x'], '--fliter'], [['--dry-run'], '--dry-run'], [['-z'], '-z']]) {
        const { refused } = readLine(args, {}, place);
        assert.ok(refused !== null && refused.includes(`refuses ${named}:`), `${place} ${args}: ${refused}`);
      }
    }
  });

  test('a kebab flag with a digit is refused by the name typed, never by its camel twin', () => {
    // `--1-2` lands as `1-2` plus its twin `12`, an integer key that object order lists first.
    for (const [args, named] of [[['--1-2'], '--1-2'], [['--foo-2x'], '--foo-2x']]) {
      assert.strictEqual(readLine(args).refused.split(':')[0], `omega test refuses ${named}`, args.join(' '));
    }
  });

  test('--extended, --continue, --yes, --key and --webhook-key are flags a run takes', () => {
    assert.strictEqual(readLine(['--extended', '--continue', '--yes', '--key=a', '--webhook-key=b']).refused, null);
  });

  test('a --pool that is no whole number of 1 or more, has no value or is given twice is refused with the kit\'s reason', () => {
    const misused = [
      [['--pool'], '--pool needs a number'],
      [['--pool='], '--pool needs a number'],
      [['--pool', '2'], '--pool needs a number'],
      [['--pool=1', '--pool=2'], '--pool is given once'],
      [['--pool=0'], '--pool must be a whole number, 1 or more, got 0'],
      [['--pool=two'], '--pool must be a whole number, 1 or more, got two'],
      [['--pool=1.5'], '--pool must be a whole number, 1 or more, got 1.5'],
    ];
    for (const [args, reason] of misused) {
      const { refused } = readLine(args);
      assert.ok(refused !== null && refused.includes(reason), `${args.join(' ')}: ${refused}`);
    }
  });

  test('a verb with one width runs at it whether --pool is left off or names it, and refuses any other naming it', () => {
    for (const args of [[], ['--pool=1']]) {
      const { pool, refused } = readLine(args, { pool: 1 });
      assert.strictEqual(pool, 1, args.join(' '));
      assert.strictEqual(refused, null, args.join(' '));
    }

    const { refused } = readLine(['--pool=2'], { pool: 1 });
    assert.ok(refused !== null && refused.includes('--pool=2') && refused.includes('--pool=1'), refused);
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
    for (const lane of [true, false, '']) assert.strictEqual(readTestArgs({ _: ['test'], lane }, 'root', null).refused, '--lane needs a name', JSON.stringify(lane));
    assert.strictEqual(readTestArgs({ _: ['test'], lane: '' }, 'target', ['stripe-live']).refused, '--lane needs a name (lanes: stripe-live)');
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
  test('the no-match line names the text as typed, and the right path when one is known', () => {
    assert.strictEqual(noMatchMessage('test/does-not-exist'), 'No test file matches "test/does-not-exist".');
    assert.strictEqual(noMatchMessage('build/x.test.js', 'test/build/x.test.js'), 'No test file matches "build/x.test.js". Did you mean "test/build/x.test.js"?');
  });

  test('a no-match exits 1 alone and with a distinct code inside a brand-root fan-out', () => {
    // A brand root hands one filter to every target, where a target with no such
    // case is a no-op rather than a typo. The code is how the fan-out tells a
    // miss from a failure.
    assert.strictEqual(NO_MATCH_EXIT_CODE, 3);
    assert.strictEqual(FANOUT_ENV, 'OMEGA_TEST_FANOUT');

    assert.strictEqual(noMatchExitCode({ env: {} }), 1);
    assert.strictEqual(noMatchExitCode({ env: { OMEGA_TEST_FANOUT: '' } }), 1);
    assert.strictEqual(noMatchExitCode({ env: { OMEGA_TEST_FANOUT: '1' } }), 3);
  });
});
