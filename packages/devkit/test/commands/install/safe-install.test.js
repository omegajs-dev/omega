/**
 * Unit tests for src/safe-install.js: the one way every install omega runs goes, npu
 * where the PATH has it, else Socket Firewall, else plain npm with a warning. Any other
 * command runs as it is. Each case has a PATH of its own, whose npu, sfw and npm are
 * stand-ins that note how they were run, so no install starts.
 */

const assert = require('node:assert/strict');
const { describe, test, captureConsole } = require('@omega.js/devkit/test');
const { recordTools, plainNpmPath, INSTALL_TOOLS, NO_RECORDED_TOOLS } = require('@omega.js/devkit/test/recorded-tools');
const { safeInstall } = require('../../../src/safe-install');

const { sfw, npm } = INSTALL_TOOLS;

describe('safe-install', () => {
  test('exports safeInstall as a function', () => {
    assert.strictEqual(typeof safeInstall, 'function');
  });

  test('non-install commands pass through and execute for real', async () => {
    const output = await safeInstall('node -e "console.log(\'safe-install-ok\')"', { log: false });
    assert.match(String(output), /safe-install-ok/);
  });

  test('failing commands reject', async () => {
    await assert.rejects((() => safeInstall('node -e "process.exit(3)"', { log: false }))());
  });

  test('with npu and Socket Firewall both there, an install in either spelling is npu\'s', { skip: NO_RECORDED_TOOLS }, async () => {
    const { env, ran } = recordTools(INSTALL_TOOLS);

    await safeInstall('npm install a@1 --save-dev', { log: false, env });
    await safeInstall('npm i b@2', { log: false, env });

    assert.deepStrictEqual(ran(), ['npu install a@1 --save-dev', 'npu install b@2']);
  });

  test('with Socket Firewall alone, an install runs behind it', { skip: NO_RECORDED_TOOLS }, async () => {
    const { env, ran } = recordTools({ sfw, npm }, { behind: plainNpmPath() });

    await safeInstall('npm install a@1 --save-dev', { log: false, env });

    assert.deepStrictEqual(ran(), ['sfw npm install a@1 --save-dev']);
  });

  test('with neither, an install is plain npm\'s, and two of them give one warning', { skip: NO_RECORDED_TOOLS }, async (t) => {
    const { env, ran } = recordTools({ npm }, { behind: plainNpmPath() });
    const lines = captureConsole(t, ['log', 'warn', 'error']);

    await safeInstall('npm install a@1', { log: false, env });
    await safeInstall('npm install b@2', { log: false, env });

    assert.deepStrictEqual(ran(), ['npm install a@1', 'npm install b@2']);
    const warnings = lines.filter((line) => line.includes('Neither npu nor Socket Firewall (sfw) is on this computer'));
    assert.strictEqual(warnings.length, 1, lines.join('\n'));
  });

  // Its words open as `npm i` does
  test('with npu, a command that is no install still runs as it is', { skip: NO_RECORDED_TOOLS }, async () => {
    const { env, ran } = recordTools(INSTALL_TOOLS);

    await safeInstall('npm init --yes', { log: false, env });

    assert.deepStrictEqual(ran(), ['npm init --yes']);
  });
});
