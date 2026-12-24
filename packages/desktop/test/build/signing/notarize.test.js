// The notarize hook's Developer ID gate. electron-builder SKIPS mac code signing
// when it finds no identity and ships the linker's ad-hoc signature; notarizing
// that anyway ends in notarytool's "Failed to codesign your application with
// code: 1". The seam is codesign's OWN report: a pure predicate over its text,
// plus an injectable exec for reading it. Both fixtures below are verbatim
// codesign output, of an unsigned build and of a signed one.

const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const { describe, test, steps, mkTmp, ownEnv, captureConsole, PASTED_SECRETS, shownPieces } = require('@omega.js/desktop/test');

const notarizeHook = require(path.join(__dirname, '..', '..', '..', 'dist', 'hooks', 'notarize.js'));
const { isDeveloperIdSigned, readCodesign } = notarizeHook;
const { stapleAndProve } = require(path.join(__dirname, '..', '..', '..', 'dist', 'hooks', 'lib', 'notarize-tools.js'));

// What the real tools print when they are happy. A fake `run` answers by
// command, so the SEQUENCE and the refusal are both provable offline.
const TOOL_OUTPUT = {
  'stapler staple': 'Processing: /tmp/App.app\nThe staple and validate action worked!',
  'stapler validate': 'Processing: /tmp/App.app\nThe validate action worked!',
  'spctl --assess': '/tmp/App.app: accepted\nsource=Notarized Developer ID',
  'notarytool submit': '  status: Accepted\n  message: Successfully received submission info',
};

function fakeTools(overrides = {}) {
  const commands = [];
  const answers = { ...TOOL_OUTPUT, ...overrides };

  const run = async (command) => {
    commands.push(command);
    const key = Object.keys(answers).find((needle) => command.includes(needle));
    const answer = key ? answers[key] : '';
    if (answer instanceof Error) throw answer;
    return answer;
  };

  return { run, commands };
}

// What the runner's own `codesign -dv --verbose=2` printed for the unsigned app.
const ADHOC = `Executable=/Users/runner/work/playground-omega/targets/desktop/release/mac-universal/OMEGA Playground.app/Contents/MacOS/OMEGA Playground
Identifier=Electron
Format=app bundle with Mach-O universal (x86_64 arm64)
CodeDirectory v=20400 size=392 flags=0x20002(adhoc,linker-signed) hashes=9+0 location=embedded
Signature=adhoc
Info.plist=not bound
TeamIdentifier=not set
Sealed Resources=none`;

// The same report for a build that DID find the identity.
const SIGNED = `Executable=/Users/runner/work/app/release/mac-universal/App.app/Contents/MacOS/App
Identifier=dev.omegajs.app
Format=app bundle with Mach-O universal (x86_64 arm64)
CodeDirectory v=20500 size=1234 flags=0x10000(runtime) hashes=30+7 location=embedded
Signature size=9000
Authority=Developer ID Application: ITW Creative Works (ABCDE12345)
Authority=Developer ID Certification Authority
Authority=Apple Root CA
TeamIdentifier=ABCDE12345
Sealed Resources version=2 rules=13 files=40`;

// An app with no signature at all: codesign exits NON-ZERO and says so.
const UNSIGNED_ERROR = 'OMEGA Playground.app: code object is not signed at all';

describe('notarize: only a Developer ID signed app is submitted, and the staple is PROVED', () => {
  const step = steps();

  test('an ad-hoc signature is not a Developer ID signature', step(() => {
    assert.strictEqual(isDeveloperIdSigned(ADHOC), false);
    assert.strictEqual(isDeveloperIdSigned(UNSIGNED_ERROR), false);
    assert.strictEqual(isDeveloperIdSigned(''), false);
    assert.strictEqual(isDeveloperIdSigned(undefined), false);
  }));

  test('a Developer ID Application authority is', step(() => {
    assert.strictEqual(isDeveloperIdSigned(SIGNED), true);

    // A signature from some OTHER authority cannot be notarized either.
    assert.strictEqual(isDeveloperIdSigned(SIGNED.replace('Authority=Developer ID Application:', 'Authority=Apple Development:')), false);
  }));

  test('the report is read with stderr folded in, and a failing codesign is the answer', step(async () => {
    const commands = [];
    const report = await readCodesign('/tmp/App.app', (cmd) => {
      commands.push(cmd);
      return Promise.resolve(SIGNED);
    });

    // codesign writes its report to STDERR and exits 0, so a plain stdout
    // read comes back EMPTY and every app would look unsigned.
    assert.ok(commands[0].includes('2>&1'), `expected ${JSON.stringify(commands[0])} to include ${JSON.stringify('2>&1')}`);
    assert.ok(commands[0].includes('/tmp/App.app'), `expected ${JSON.stringify(commands[0])} to include ${JSON.stringify('/tmp/App.app')}`);
    assert.strictEqual(isDeveloperIdSigned(report), true);

    // An unsigned app exits non-zero; the report rides in the rejection.
    const failed = await readCodesign('/tmp/App.app', () => Promise.reject(new Error(UNSIGNED_ERROR)));
    assert.ok(failed.includes('not signed at all'), `expected ${JSON.stringify(failed)} to include ${JSON.stringify('not signed at all')}`);
    assert.strictEqual(isDeveloperIdSigned(failed), false);
  }));

  // ── The staple and its PROOF ────────────────────────────────────────────
  // Notarizing is half the job: the ticket has to be stapled, and the staple
  // has to be read back, or an offline Mac refuses the app.
  test('stapling runs staple → validate → spctl, in that order, on the .app', step(async () => {
    const { run, commands } = fakeTools();

    await stapleAndProve({ filePath: '/tmp/App.app', kind: 'app', run });

    assert.strictEqual(commands.length, 3);
    assert.ok(commands[0].includes('xcrun stapler staple "/tmp/App.app"'), `expected ${JSON.stringify(commands[0])} to include ${JSON.stringify('xcrun stapler staple "/tmp/App.app"')}`);
    assert.ok(commands[1].includes('xcrun stapler validate "/tmp/App.app"'), `expected ${JSON.stringify(commands[1])} to include ${JSON.stringify('xcrun stapler validate "/tmp/App.app"')}`);
    assert.ok(commands[2].includes('spctl --assess --type execute -vv "/tmp/App.app"'), `expected ${JSON.stringify(commands[2])} to include ${JSON.stringify('spctl --assess --type execute -vv "/tmp/App.app"')}`);
    // The verdict these tools write to stderr is the RUNNER's to capture
    // (notarize-tools.test.js), never a shell fold on the command.
  }));

  test('a DMG is assessed as an OPENED image against its own signature', step(async () => {
    const { run, commands } = fakeTools({ 'spctl --assess': '/tmp/App.dmg: accepted\nsource=Notarized Developer ID' });

    await stapleAndProve({ filePath: '/tmp/App.dmg', kind: 'dmg', run });

    assert.ok(commands[2].includes('spctl --assess --type open --context context:primary-signature -vv "/tmp/App.dmg"'), `expected ${JSON.stringify(commands[2])} to include ${JSON.stringify('spctl --assess --type open --context context:primary-signature -vv "/tmp/App.dmg"')}`);
  }));

  test('a REJECTED assessment throws: the release step never runs', step(async () => {
    // spctl exits non-zero and says so on stderr
    const rejected = fakeTools({ 'spctl --assess': new Error('/tmp/App.app: rejected\nsource=no usable signature') });
    await assert.rejects(async () => stapleAndProve({ filePath: '/tmp/App.app', kind: 'app', run: rejected.run }), { message: /Gatekeeper refused/ });

    // ...and so does a staple that never took, or a ticket that does not read back
    const unstapled = fakeTools({ 'stapler staple': new Error('The staple and validate action failed! Error 65.') });
    await assert.rejects(async () => stapleAndProve({ filePath: '/tmp/App.app', kind: 'app', run: unstapled.run }), { message: /could not staple/ });

    const unreadable = fakeTools({ 'stapler validate': new Error('The validate action failed! Error 65.') });
    await assert.rejects(async () => stapleAndProve({ filePath: '/tmp/App.app', kind: 'app', run: unreadable.run }), { message: /carries no valid notarization ticket/ });
  }));

  // ── The hook's own refusals ─────────────────────────────────────────────
  // Each one THROWS: a warn-and-return here ships an unsigned app.
  test('a mac build with no APPLE_* credentials THROWS instead of skipping', step(async () => {
    const env = ownEnv(['APPLE_API_KEY', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER']);
    await assert.rejects(async () => notarizeHook({ electronPlatformName: 'darwin', appOutDir: '/tmp' }, { env }), { message: /APPLE_API_KEY/ });
    // A non-mac leg is still the ONE legitimate skip
    assert.strictEqual(await notarizeHook({ electronPlatformName: 'win32', appOutDir: '/tmp' }, { env }), undefined);
  }));

  test('a key\'s own text pasted in APPLE_API_KEY THROWS, and no line or error shows any part of it', step(async (t) => {
    const [pasted] = PASTED_SECRETS;
    const printed = captureConsole(t, ['log', 'warn', 'error']);
    const env = ownEnv({ APPLE_API_KEY: pasted, APPLE_API_KEY_ID: 'TESTKEYID1', APPLE_API_ISSUER: 'issuer-uuid' });

    await assert.rejects(async () => notarizeHook(
      { electronPlatformName: 'darwin', appOutDir: '/tmp', packager: { appInfo: { productFilename: 'App' } } },
      { run: fakeTools().run, env },
    ), (error) => {
      assert.ok(error.message.includes(`a value of ${pasted.length} characters`), error.message);
      assert.deepStrictEqual(shownPieces([...printed, error.message].join('\n'), pasted), []);
      return true;
    });
  }));

  test('an ad-hoc signed .app THROWS instead of publishing unnotarized', step(async () => {
    const keyFile = path.join(mkTmp('desktop-notarize-'), 'AuthKey_NOTARIZE_TEST.p8');
    fs.writeFileSync(keyFile, 'fixture-key');

    const env = ownEnv({ APPLE_API_KEY: keyFile, APPLE_API_KEY_ID: 'TESTKEYID1', APPLE_API_ISSUER: 'issuer-uuid' });
    const { run } = fakeTools({ 'codesign -dv': ADHOC });
    await assert.rejects(async () => notarizeHook(
      { electronPlatformName: 'darwin', appOutDir: '/tmp', packager: { appInfo: { productFilename: 'App' } } },
      { run, env },
    ), { message: /is NOT Developer ID signed/ });
  }));
});
