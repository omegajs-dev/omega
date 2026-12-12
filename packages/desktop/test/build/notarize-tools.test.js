// The notarization tools' command runner. notarytool, stapler and spctl write
// their verdict to the console and exit non-zero when they refuse, so the runner
// hands back what they SAID however they exited, never only
// `Command failed with exit code 3`.

const path = require('path');
const assert = require('node:assert/strict');
const { describe, test, steps } = require('@omega.js/desktop/test');

const { report, toolRunner } = require(path.join(__dirname, '..', '..', 'dist', 'hooks', 'lib', 'notarize-tools.js'));

describe('notarize-tools: the runner reports a refusing tool\'s own words (#891)', () => {
  const step = steps();

  test('a command that exits non-zero still reports its stdout and stderr', step(async () => {
    const output = await report(toolRunner(), 'echo "App.dmg: rejected"; echo "source=Insufficient Context" 1>&2; exit 3');

    assert.ok(output.includes('App.dmg: rejected'), `expected ${JSON.stringify(output)} to include ${JSON.stringify('App.dmg: rejected')}`);
    assert.ok(output.includes('source=Insufficient Context'), `expected ${JSON.stringify(output)} to include ${JSON.stringify('source=Insufficient Context')}`);
  }));

  test('a command that exits zero reports its output the same way', step(async () => {
    const output = await report(toolRunner(), 'echo "App.dmg: accepted"; echo "source=Notarized Developer ID" 1>&2');

    assert.ok(output.includes('App.dmg: accepted'), `expected ${JSON.stringify(output)} to include ${JSON.stringify('App.dmg: accepted')}`);
    assert.ok(output.includes('source=Notarized Developer ID'), `expected ${JSON.stringify(output)} to include ${JSON.stringify('source=Notarized Developer ID')}`);
  }));
});
