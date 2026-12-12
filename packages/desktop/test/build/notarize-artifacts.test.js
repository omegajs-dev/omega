// The DMG hook: artifactBuildCompleted notarizes, staples and PROVES each disk
// image BEFORE electron-builder uploads it. The ticket stapled to the .app rides
// INSIDE the image, so a downloaded .dmg is assessed on its own, and an unstapled
// one is refused on an offline Mac. The hook runs per artifact because
// `afterAllArtifactBuild` fires after every upload is queued. Offline by
// construction: `xcrun` and `spctl` are a fake runner injected through the
// hook's own option, never a global.

const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const { describe, test, steps, mkTmp, withEnv } = require('@omega.js/desktop/test');

const notarizeArtifacts = require(path.join(__dirname, '..', '..', 'dist', 'hooks', 'notarize-artifacts.js'));

const ACCEPTED = {
  'notarytool submit': '  status: Accepted\n  message: Successfully received submission info',
  'stapler staple': 'The staple and validate action worked!',
  'stapler validate': 'The validate action worked!',
  'spctl --assess': '/tmp/App.dmg: accepted\nsource=Notarized Developer ID',
};

function fakeTools(overrides = {}) {
  const commands = [];
  const answers = { ...ACCEPTED, ...overrides };

  const run = async (command) => {
    commands.push(command);
    const key = Object.keys(answers).find((needle) => command.includes(needle));
    const answer = key ? answers[key] : '';
    if (answer instanceof Error) throw answer;
    return answer;
  };

  return { run, commands };
}

// The credentials the hook needs, restored after each case.
function withCredentials(body) {
  const keyFile = path.join(mkTmp('desktop-notarize-artifacts-'), 'AuthKey_ARTIFACTS_TEST.p8');
  fs.writeFileSync(keyFile, 'fixture-key');
  return withEnv({ APPLE_API_KEY: keyFile, APPLE_API_KEY_ID: 'TESTKEYID1', APPLE_API_ISSUER: 'issuer-uuid' }, () => body(keyFile));
}

describe('notarize-artifacts: every DMG is notarized, stapled and proved before its upload (#891)', () => {
  const step = steps();

  test('a .dmg artifact is submitted, stapled, validated and assessed; other artifacts are ignored', step(() => withCredentials(async (keyFile) => {
    const { run, commands } = fakeTools();

    // electron-builder calls the hook once per artifact, with that
    // artifact's `file`, before it queues the upload.
    for (const file of ['/tmp/App-1.0.0.dmg', '/tmp/App-1.0.0-mac.zip', '/tmp/latest-mac.yml']) {
      await notarizeArtifacts({ file }, { run });
    }

    assert.strictEqual(commands.length, 4);
    assert.ok(commands[0].includes('xcrun notarytool submit "/tmp/App-1.0.0.dmg"'), `expected ${JSON.stringify(commands[0])} to include ${JSON.stringify('xcrun notarytool submit "/tmp/App-1.0.0.dmg"')}`);
    const keyArgs = `--key "${keyFile}" --key-id "TESTKEYID1" --issuer "issuer-uuid" --wait`;
    assert.ok(commands[0].includes(keyArgs), `expected ${JSON.stringify(commands[0])} to include ${JSON.stringify(keyArgs)}`);
    assert.ok(commands[1].includes('xcrun stapler staple "/tmp/App-1.0.0.dmg"'), `expected ${JSON.stringify(commands[1])} to include ${JSON.stringify('xcrun stapler staple "/tmp/App-1.0.0.dmg"')}`);
    assert.ok(commands[2].includes('xcrun stapler validate "/tmp/App-1.0.0.dmg"'), `expected ${JSON.stringify(commands[2])} to include ${JSON.stringify('xcrun stapler validate "/tmp/App-1.0.0.dmg"')}`);
    assert.ok(commands[3].includes('spctl --assess --type open --context context:primary-signature -vv "/tmp/App-1.0.0.dmg"'), `expected ${JSON.stringify(commands[3])} to include ${JSON.stringify('spctl --assess --type open --context context:primary-signature -vv "/tmp/App-1.0.0.dmg"')}`);
    // The .zip and the update feed are never submitted
    assert.strictEqual(commands.some((command) => command.includes('.zip') || command.includes('.yml')), false);
  })));

  test('a non-DMG artifact is a no-op: the linux and windows legs never reach a tool', step(async () => {
    const { run, commands } = fakeTools();

    await notarizeArtifacts({ file: '/tmp/App.AppImage' }, { run });
    await notarizeArtifacts({ file: '/tmp/App.exe' }, { run });
    assert.deepStrictEqual(commands, []);
  }));

  test('a rejected submission throws, so the artifact is never uploaded', step(() => withCredentials(async () => {
    const invalid = fakeTools({ 'notarytool submit': '  status: Invalid\n  message: Package Invalid' });
    await assert.rejects(async () => notarizeArtifacts({ file: '/tmp/App.dmg' }, { run: invalid.run }), { message: /notarization of \/tmp\/App\.dmg was not accepted/ });
    // Nothing was stapled onto an artifact Apple refused
    assert.strictEqual(invalid.commands.length, 1);

    const refused = fakeTools({ 'spctl --assess': new Error('/tmp/App.dmg: rejected') });
    await assert.rejects(async () => notarizeArtifacts({ file: '/tmp/App.dmg' }, { run: refused.run }), { message: /Gatekeeper refused/ });
  })));

  test('a DMG with no APPLE_* credentials throws instead of shipping unnotarized', step(() => withEnv(['APPLE_API_KEY', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER'], async () => {
    const { run } = fakeTools();
    await assert.rejects(async () => notarizeArtifacts({ file: '/tmp/App.dmg' }, { run }), { message: /APPLE_API_KEY/ });
  })));
});
