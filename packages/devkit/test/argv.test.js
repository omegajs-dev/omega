/**
 * parseArgv: the one argv parse behind every framework CLI. Real parsing, no
 * mocks: each case is the exact argv line a bin receives, pinned against the
 * shape the CLIs read (the four yargs conveniences node:util.parseArgs does
 * not ship, [#920](https://github.com/Omega-JS-Stack/omega/issues/920)).
 */
const { describe, test, expect } = require('@omega.js/devkit/test');

const { parseArgv } = require('../src/argv.js');

describe('argv', () => {
  test('a kebab flag arrives under BOTH spellings (dozens of reads say options.dryRun)', () => {
    const argv = parseArgv(['--dry-run'], { booleans: ['dry-run'] });
    expect(argv['dry-run']).toBe(true);
    expect(argv.dryRun).toBe(true);
  });

  test('a kebab VALUE flag arrives under both spellings too', () => {
    const argv = parseArgv(['--signed-dir', 'release/signed'], {});
    expect(argv['signed-dir']).toBe('release/signed');
    expect(argv.signedDir).toBe('release/signed');
  });

  test('--no-<x> is the flag set false, never a flag of its own', () => {
    // The live negations: --no-secrets, --no-seed, --no-merge, --no-https, each
    // read as `<x> !== false` by its consumer.
    const argv = parseArgv(['--no-secrets'], { booleans: ['secrets'] });
    expect(argv.secrets).toBe(false);
    expect('no-secrets' in argv, 'the negation spelling never survives as a key').toBe(false);
    expect('noSecrets' in argv, 'and it never mints a camelCase twin of itself').toBe(false);
  });

  test('--no-<x> negates an UNDECLARED flag too, and mints the camel twin', () => {
    const argv = parseArgv(['--no-dry-run'], {});
    expect(argv['dry-run']).toBe(false);
    expect(argv.dryRun).toBe(false);
    expect('no-dry-run' in argv).toBe(false);
  });

  test('--no-<x> NEVER takes a value, so the token after it is a positional', () => {
    // The live line: the brand root forwards a false boolean as `--no-extended`
    // BEFORE the positionals, so a swallowed token loses the test path itself.
    const declared = parseArgv(['--no-extended', 'build/config'], { booleans: ['extended'] });
    expect(declared._, 'the path survives the negation').toStrictEqual(['build/config']);
    expect(declared.extended).toBe(false);

    const undeclared = parseArgv(['--no-foo', 'bar'], {});
    expect(undeclared._).toStrictEqual(['bar']);
    expect(undeclared.foo).toBe(false);
  });

  test('--target=a,b stays one string (the picker splits it, not the parse)', () => {
    const argv = parseArgv(['--target=a,b'], {});
    expect(argv.target).toBe('a,b');
  });

  test('an UNDECLARED flag takes the next token as its value, never a positional', () => {
    const argv = parseArgv(['deploy', '--only', 'hosting'], {});
    expect(argv.only, 'nothing has to be declared for a value to survive').toBe('hosting');
    expect(argv._).toStrictEqual(['deploy']);
  });

  test('a forwarded flag the receiving CLI never heard of keeps its value', () => {
    // The brand root forwards whatever it does not consume, so the target's own
    // parse is the one that must not drop `--filter foo`.
    const argv = parseArgv(['test', '--filter', 'foo'], {});
    expect(argv.filter).toBe('foo');
    expect(argv._).toStrictEqual(['test']);
  });

  test('a flag followed by another FLAG is true, and the next flag is its own', () => {
    const argv = parseArgv(['test', '--filter', '--extended'], { booleans: ['extended'] });
    expect(argv.filter, 'a dash-led token is never eaten as a value').toBe(true);
    expect(argv.extended).toBe(true);
    expect(argv._).toStrictEqual(['test']);
  });

  test('a flag at the END of the line is true', () => {
    expect(parseArgv(['test', '--filter'], {}).filter).toBe(true);
  });

  test('a declared boolean never swallows the next token', () => {
    const argv = parseArgv(['test', '--extended', 'project:foo'], { booleans: ['extended'] });
    expect(argv.extended).toBe(true);
    expect(argv._, 'the scope stays a positional').toStrictEqual(['test', 'project:foo']);
  });

  test('--flag=value always wins, even for a declared boolean-looking name', () => {
    expect(parseArgv(['--filter=foo bar'], {}).filter).toBe('foo bar');
    expect(parseArgv(['--signed-dir=release/signed'], {}).signedDir).toBe('release/signed');
  });

  test('a multiple accumulates into an array; ONE occurrence stays a string', () => {
    const many = parseArgv(['--where', 'a', '--where', 'b'], { multiples: ['where'] });
    expect(many.where).toStrictEqual(['a', 'b']);

    const one = parseArgv(['--where', 'a'], { multiples: ['where'] });
    expect(one.where, 'a single clause reads as a string, exactly as the firestore command expects').toBe('a');
  });

  test('short flags stay short (-v and -h are the router\'s own surface)', () => {
    expect(parseArgv(['-v'], {}).v).toBe(true);
    expect(parseArgv(['-h'], {}).h).toBe(true);
  });

  test('positionals land at _, in order, after a -- terminator too', () => {
    expect(parseArgv(['test', 'mgr:build/foo'], {})._).toStrictEqual(['test', 'mgr:build/foo']);
    expect(parseArgv(['--', '--raw', 'x'], {})._).toStrictEqual(['--raw', 'x']);
  });

  test('a numeric value stays a STRING (the builtin never coerces; every consumer Number()s it)', () => {
    const argv = parseArgv(['--min-age', '0'], {});
    expect(argv['min-age']).toBe('0');
    expect(argv.minAge).toBe('0');
  });

  test('the value rule is per OCCURRENCE, so one line carries both shapes', () => {
    const argv = parseArgv(
      ['sign-windows', '--in', 'release', '--out', 'release/signed', '--verify-only', '--smoke'],
      { booleans: ['smoke'] },
    );
    expect(argv.in).toBe('release');
    expect(argv.out).toBe('release/signed');
    expect(argv.verifyOnly, 'a flag followed by another flag is true').toBe(true);
    expect(argv.smoke).toBe(true);
    expect(argv._).toStrictEqual(['sign-windows']);
  });
});
