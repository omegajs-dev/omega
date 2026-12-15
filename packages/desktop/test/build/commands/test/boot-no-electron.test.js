// Boot files on a target with no Electron, run by the real verb: a `secondLaunch`
// file and an `inApp('boot')` file each report every case skipped, naming the
// missing Electron, and the run passes.

const path = require('node:path');
const assert = require('node:assert/strict');
const {
  describe, test, before, writeLinkedTree, verbEnv, runTestVerb, fileBlock, VERB_TIMEOUT, VERB_CASE_TIMEOUT,
} = require('@omega.js/desktop/test');

const PKG = path.join(__dirname, '..', '..', '..', '..');
const CLI = path.join(PKG, 'dist', 'cli-run.js');
const NO_ELECTRON = 'Electron is not installed in this project';

const SECOND_LAUNCH_SUITE = `const { test, before, secondLaunch } = require('@omega.js/desktop/test');

let exits;
before(async () => { exits = await secondLaunch({ afterLine: 'ready' }); });

test('two launches first case', () => { if (!exits) throw new Error('no exits'); });
test('two launches second case', () => { if (!exits) throw new Error('no exits'); });
`;
const IN_APP_SUITE = `const { inApp } = require('@omega.js/desktop/test');

inApp('boot', ({ test }) => {
  test('in-app boot case', () => true);
});
`;

/**
 * A scratch desktop target outside the monorepo, so no Electron resolves from it:
 * the framework linked in as a brand installs it, every peer declared.
 * @returns {string} The target's folder.
 */
function noElectronTarget() {
  const { peerDependencies } = require(path.join(PKG, 'package.json'));
  return writeLinkedTree({
    'package.json': JSON.stringify({
      name: 'scratch-desktop-target',
      private: true,
      devDependencies: { '@omega.js/desktop': `file:${PKG}`, ...peerDependencies },
    }),
    'test/boot/second-launch.test.js': SECOND_LAUNCH_SUITE,
    'test/boot/in-app.test.js': IN_APP_SUITE,
  }, 'omega-desktop-no-electron-', { '@omega.js/desktop': PKG });
}

describe('boot files on a target with no Electron', () => {
  let run = null;

  before(async () => {
    run = await runTestVerb(CLI, noElectronTarget(), ['test/boot'], { env: verbEnv({ CI: 'true', NO_COLOR: '1' }), timeout: VERB_TIMEOUT });
  }, { timeout: VERB_CASE_TIMEOUT });

  // The skip line of <name> in <file>'s block, or undefined.
  const skipLine = (file, name) => fileBlock(run.output, file).split('\n').find((each) => each.trim().startsWith(`⊘ ${name}:`));

  test('a secondLaunch file skips every case, naming the missing Electron', () => {
    for (const name of ['two launches first case', 'two launches second case']) {
      const line = skipLine('test/boot/second-launch.test.js', name);
      assert.ok(line && line.includes(NO_ELECTRON), run.output);
    }
  });

  test('an inApp(\'boot\') file skips its case, naming the missing Electron', () => {
    const line = skipLine('test/boot/in-app.test.js', 'in-app boot case');
    assert.ok(line && line.includes(NO_ELECTRON), run.output);
  });

  test('the run passes', () => {
    assert.strictEqual(run.timedOut, false, run.output);
    assert.strictEqual(run.status, 0, run.output);
  });
});
