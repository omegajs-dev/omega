// Build-layer tests for build.getBuildErrorNotificationArgs(): the notifly
// argv the build-error reporter spawns. Build messages carry apostrophes and
// parentheses, so the contract is an ARGV ARRAY handed to a shell-free spawn:
// every character of the message reaches notifly verbatim.

const path = require('path');
const { spawnSync } = require('child_process');

const build = require(path.join(__dirname, '..', '..', '..', 'dist', 'build.js'));
const assert = require('node:assert/strict');
const { describe, test, steps, captureConsole } = require('@omega.js/extension/test');

// The live message from the versionless-manifest package test: apostrophe,
// parentheses, quotes and a colon in one string.
const NASTY = `Cannot build the manifest: the extension app's package.json has no "version" (Chrome refuses to load a manifest without one)`;

describe('build module: build-error notification argv is shell-free', () => {
  const step = steps();

  test('returns an argv array, never a shell string', step(() => {
    const args = build.getBuildErrorNotificationArgs('Package', NASTY);
    assert.strictEqual(Array.isArray(args), true);
    assert.strictEqual(args.every((a) => typeof a === 'string'), true);
  }));

  test('an apostrophe-bearing message is ONE verbatim arg (no quoting, no escapes)', step(() => {
    const args = build.getBuildErrorNotificationArgs('Package', NASTY);
    const message = args[args.indexOf('--message') + 1];
    assert.strictEqual(message, NASTY);
    assert.strictEqual(message.includes('\\'), false);
  }));

  test('title carries the plugin name and the flags notifly expects', step(() => {
    const args = build.getBuildErrorNotificationArgs('Bundle', 'boom');
    assert.strictEqual(args[args.indexOf('--title') + 1], 'Build Error: Bundle');
    // No --appIcon: a machine-specific absolute path never rides the argv.
    assert.strictEqual(args.includes('--appIcon'), false);
    assert.strictEqual(args.includes('--timeout'), true);
    assert.strictEqual(args.includes('--sound'), true);
  }));

  // The end-to-end proof, run against a REAL child process (no shell, no mock):
  // every arg arrives at the child byte-identical, apostrophes and all.
  test('the argv survives a real shell-free spawn byte-identical', step(() => {
    const args = build.getBuildErrorNotificationArgs('Package', NASTY);
    const printer = 'process.stdout.write(JSON.stringify(process.argv.slice(1)))';
    const result = spawnSync(process.execPath, ['-e', printer, '--', ...args], { encoding: 'utf8' });

    assert.strictEqual(result.status, 0);
    assert.strictEqual(result.stderr, '');
    assert.deepStrictEqual(JSON.parse(result.stdout), args);
  }));

  // notifly is an optional local nicety: a machine without it gets one note,
  // never a raw `spawn notifly ENOENT` dump. The ENOENT comes from a REAL spawn.
  test('a real missing-binary ENOENT prints ONE friendly note, no error dump', step((t) => {
    const result = spawnSync('omega-notifly-does-not-exist-xyz', ['--title', 'x'], { shell: false });
    assert.strictEqual(result.error.code, 'ENOENT');

    const calls = captureConsole(t, ['warn', 'error'], { raw: true });
    build.reportNotificationFailure(result.error);
    const warns = calls.warn.map((args) => args.join(' '));
    const errors = calls.error.map((args) => args.join(' '));

    assert.strictEqual(warns.length, 1);
    assert.ok(warns[0].includes('notifly not installed, skipping desktop notification'), `expected ${JSON.stringify(warns[0])} to include ${JSON.stringify('notifly not installed, skipping desktop notification')}`);
    assert.strictEqual(warns[0].includes('ENOENT'), false);
    assert.strictEqual(warns[0].includes('spawnSync'), false);
    assert.strictEqual(errors.length, 0);
  }));

  test('every other spawn failure keeps the logged-not-thrown error', step((t) => {
    const failure = Object.assign(new Error('permission denied'), { code: 'EACCES' });

    const calls = captureConsole(t, ['warn', 'error'], { raw: true });
    build.reportNotificationFailure(failure);
    const warns = calls.warn.map((args) => args.join(' '));
    const errors = calls.error.map((args) => args.join(' '));

    assert.strictEqual(errors.length, 1);
    assert.ok(errors[0].includes('Failed to send notification'), `expected ${JSON.stringify(errors[0])} to include ${JSON.stringify('Failed to send notification')}`);
    assert.strictEqual(warns.length, 0);
  }));
});
