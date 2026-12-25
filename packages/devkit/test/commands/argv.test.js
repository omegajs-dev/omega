/**
 * parseArgv: the one argv parse behind every framework CLI. Real parsing, no
 * mocks: each case is the exact argv line a bin receives, pinned against the
 * shape the CLIs read (the four yargs conveniences node:util.parseArgs does
 * not ship).
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { parseArgv } = require('../../src/argv.js');
const { camelCase } = require('@omega.js/client/modules/text-case.js');

describe('argv', () => {
  test('a kebab flag arrives under BOTH spellings (dozens of reads say options.dryRun)', () => {
    const argv = parseArgv(['--dry-run'], { booleans: ['dry-run'] });
    assert.strictEqual(argv['dry-run'], true);
    assert.strictEqual(argv.dryRun, true);
  });

  test('the camel twin of a kebab flag is the key the client\'s camelCase rule answers', () => {
    // The parse keeps a stdlib copy of the rule (the dispatcher loads no client
    // module), so this pin fails the moment the two copies disagree.
    for (const name of ['max-lcp', 'signed-dir', 'min-best-practices', 'foo-2x', 'fill']) {
      assert.strictEqual(parseArgv([`--${name}=1`], {})[camelCase(name)], '1', name);
    }
  });

  test('a kebab VALUE flag arrives under both spellings too', () => {
    const argv = parseArgv(['--signed-dir', 'release/signed'], {});
    assert.strictEqual(argv['signed-dir'], 'release/signed');
    assert.strictEqual(argv.signedDir, 'release/signed');
  });

  test('--no-<x> is the flag set false, never a flag of its own', () => {
    // The live negations: --no-secrets, --no-seed, --no-merge, --no-https, each
    // read as `<x> !== false` by its consumer.
    const argv = parseArgv(['--no-secrets'], { booleans: ['secrets'] });
    assert.strictEqual(argv.secrets, false);
    assert.strictEqual('no-secrets' in argv, false, 'the negation spelling never survives as a key');
    assert.strictEqual('noSecrets' in argv, false, 'and it never mints a camelCase twin of itself');
  });

  test('--no-<x> negates an UNDECLARED flag too, and mints the camel twin', () => {
    const argv = parseArgv(['--no-foo-bar'], {});
    assert.strictEqual(argv['foo-bar'], false);
    assert.strictEqual(argv.fooBar, false);
    assert.strictEqual('no-foo-bar' in argv, false);
  });

  test('--no-<x> NEVER takes a value, so the token after it is a positional', () => {
    // The live line: the brand root forwards a false boolean as `--no-extended`
    // BEFORE the positionals, so a swallowed token loses the test path itself.
    const declared = parseArgv(['--no-extended', 'build/config'], { booleans: ['extended'] });
    assert.deepStrictEqual(declared._, ['build/config'], 'the path survives the negation');
    assert.strictEqual(declared.extended, false);

    const undeclared = parseArgv(['--no-foo', 'bar'], {});
    assert.deepStrictEqual(undeclared._, ['bar']);
    assert.strictEqual(undeclared.foo, false);
  });

  test('--target=a,b stays one string (the picker splits it, not the parse)', () => {
    const argv = parseArgv(['--target=a,b'], {});
    assert.strictEqual(argv.target, 'a,b');
  });

  test('an UNDECLARED flag takes the next token as its value, never a positional', () => {
    const argv = parseArgv(['deploy', '--only', 'hosting'], {});
    assert.strictEqual(argv.only, 'hosting', 'nothing has to be declared for a value to survive');
    assert.deepStrictEqual(argv._, ['deploy']);
  });

  test('a path after a test flag that takes no value stays a path, with no flag declared', () => {
    for (const flag of ['-t', '--test', '--continue', '--extended']) {
      assert.deepStrictEqual(parseArgv(['test', flag, 'test/x.test.js'])._, ['test', 'test/x.test.js'], flag);
    }
  });

  test('--yes takes no value before the verb or after it, with no flag declared', () => {
    for (const [line, positionals] of [[['--yes', 'deploy'], ['deploy']], [['deploy', '--yes', 'x'], ['deploy', 'x']]]) {
      const argv = parseArgv(line);
      assert.deepStrictEqual(argv._, positionals, line.join(' '));
      assert.strictEqual(argv.yes, true, line.join(' '));
    }
  });

  test('a flag more than one CLI reads takes no value, with no flag declared: the word after it stays a word', () => {
    for (const flag of ['dry-run', 'major', 'force-fresh', 'direct', 'secrets', 'local', 'https', 'strict']) {
      const argv = parseArgv(['deploy', `--${flag}`, 'x']);
      assert.strictEqual(argv[flag], true, flag);
      assert.deepStrictEqual(argv._, ['deploy', 'x'], flag);
    }
  });

  test('--direct=x is refused by name with no flag declared', () => {
    assert.throws(() => parseArgv(['deploy', '--direct=x']), (error) => error.refusal === true && error.message.includes('--direct takes no value'));
  });

  test('a line opening with the test verb\'s flag spelling reads as that verb, its path kept', () => {
    for (const flag of ['-t', '--test']) {
      assert.deepStrictEqual(parseArgv([flag, 'test/x.test.js'])._, ['test', 'test/x.test.js'], flag);
    }
  });

  test('a flag followed by another FLAG is true, and the next flag is its own', () => {
    const argv = parseArgv(['test', '--filter', '--extended'], { booleans: ['extended'] });
    assert.strictEqual(argv.filter, true, 'a dash-led token is never eaten as a value');
    assert.strictEqual(argv.extended, true);
    assert.deepStrictEqual(argv._, ['test']);
  });

  test('a flag at the END of the line is true', () => {
    assert.strictEqual(parseArgv(['test', '--filter'], {}).filter, true);
  });

  test('a declared boolean never swallows the next token', () => {
    const argv = parseArgv(['test', '--extended', 'test/foo'], { booleans: ['extended'] });
    assert.strictEqual(argv.extended, true);
    assert.deepStrictEqual(argv._, ['test', 'test/foo'], 'the path stays a positional');
  });

  test('--flag=value always wins, even for a declared boolean-looking name', () => {
    assert.strictEqual(parseArgv(['--filter=foo bar'], {}).filter, 'foo bar');
    assert.strictEqual(parseArgv(['--signed-dir=release/signed'], {}).signedDir, 'release/signed');
  });

  test('a flag that takes no value reads =true as given', () => {
    const argv = parseArgv(['test', '--yes=true', '--dry-run=true', '--extended=true', '--no-secrets=true'], { booleans: ['dry-run', 'secrets'] });
    assert.deepStrictEqual(argv, { _: ['test'], yes: true, 'dry-run': true, dryRun: true, extended: true, secrets: false });
  });

  test('a flag that takes no value is refused by name with any other, typed again alone or not', () => {
    for (const [line, named] of [[['--yes=1'], '--yes'], [['--yes=1', '--yes'], '--yes'], [['--dry-run=false'], '--dry-run'], [['--dry-run='], '--dry-run'], [['test', '--extended=no'], '--extended'], [['--no-secrets=1'], '--no-secrets']]) {
      assert.throws(() => parseArgv(line, { booleans: ['dry-run', 'secrets'] }), (error) => error.refusal === true && error.message.includes(`${named} takes no value`), line.join(' '));
    }
    assert.deepStrictEqual(parseArgv(['deploy', '--', '--yes=1'])._, ['deploy', '--yes=1'], 'one after a bare -- is a word of its own');
  });

  test('a multiple accumulates into an array; ONE occurrence stays a string', () => {
    const many = parseArgv(['--where', 'a', '--where', 'b'], { multiples: ['where'] });
    assert.deepStrictEqual(many.where, ['a', 'b']);

    const one = parseArgv(['--where', 'a'], { multiples: ['where'] });
    assert.strictEqual(one.where, 'a', 'a single clause reads as a string, exactly as the firestore command expects');
  });

  test('short flags stay short (-v and -h are the router\'s own surface)', () => {
    assert.strictEqual(parseArgv(['-v'], {}).v, true);
    assert.strictEqual(parseArgv(['-h'], {}).h, true);
  });

  test('positionals land at _, in order, after a -- terminator too', () => {
    assert.deepStrictEqual(parseArgv(['test', 'test/build/foo'], {})._, ['test', 'test/build/foo']);
    assert.deepStrictEqual(parseArgv(['--', '--raw', 'x'], {})._, ['--raw', 'x']);
  });

  test('a typed --env is refused by name in every spelling, and one after a bare -- is a word of its own', () => {
    for (const line of [['deploy', '--env=x'], ['deploy', '--env', 'x'], ['deploy', '--env'], ['deploy', '--no-env']]) {
      assert.throws(() => parseArgv(line, {}), { message: /--(no-)?env\b/ }, line.join(' '));
    }
    assert.deepStrictEqual(parseArgv(['deploy', '--', '--env=x'], {})._, ['deploy', '--env=x']);
    assert.strictEqual(parseArgv(['--environment=testing'], {}).environment, 'testing', 'a longer name is another flag');
  });

  test('a numeric value stays a STRING (the builtin never coerces; every consumer Number()s it)', () => {
    const argv = parseArgv(['--max-lcp', '0'], {});
    assert.strictEqual(argv['max-lcp'], '0');
    assert.strictEqual(argv.maxLcp, '0');
  });

  test('the value rule is per OCCURRENCE, so one line carries both shapes', () => {
    const argv = parseArgv(
      ['sign-windows', '--in', 'release', '--out', 'release/signed', '--verify-only', '--smoke'],
      { booleans: ['smoke'] },
    );
    assert.strictEqual(argv.in, 'release');
    assert.strictEqual(argv.out, 'release/signed');
    assert.strictEqual(argv.verifyOnly, true, 'a flag followed by another flag is true');
    assert.strictEqual(argv.smoke, true);
    assert.deepStrictEqual(argv._, ['sign-windows']);
  });
});
