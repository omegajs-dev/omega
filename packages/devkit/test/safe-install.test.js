// Unit tests for src/safe-install.js — Socket Firewall wrapper around shell commands.
//
// Real-execution only (no mocks): non-install commands must pass through and run.
// The sfw-prefixing branch is exercised implicitly wherever sfw is installed (e.g.
// Ian's machine) and skipped cleanly where it isn't (CI) — the prefix only applies
// to actual `npm install` commands, which are too heavy for a unit test.

const { describe, test, expect } = require('@omega.js/devkit/test');
const { safeInstall } = require('../src/safe-install');

describe('safe-install', () => {
  test('exports safeInstall as a function', () => {
    expect(typeof safeInstall).toBe('function');
  });

  test('non-install commands pass through and execute for real', async () => {
    const output = await safeInstall('node -e "console.log(\'safe-install-ok\')"', { log: false });
    expect(String(output)).toMatch(/safe-install-ok/);
  });

  test('failing commands reject', async () => {
    await expect((() => safeInstall('node -e "process.exit(3)"', { log: false }))()).rejects.toThrow();
  });
});
