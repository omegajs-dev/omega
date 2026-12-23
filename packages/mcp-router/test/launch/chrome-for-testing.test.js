/**
 * launch-cft tests: the arguments the chrome-devtools-extension upstream's
 * server starts with, and what happens when no Chrome is found. Which Chrome
 * that is belongs to devkit's `resolveChrome` and its own suite. The spawn is an
 * injected seam: no Chrome is ever started here.
 */

const assert = require('node:assert/strict');
const { describe, test, mkTmp, writeTree, captureWrites } = require('@omega.js/devkit/test');
const path = require('node:path');

const { buildArgs, main } = require('../../src/launch-cft.js');
const { resolveBin } = require('../../src/lib/env.js');

describe('launch-cft', () => {
  test('the base argv drives an isolated throwaway Chrome at the found executable', () => {
    assert.deepStrictEqual(buildArgs('/cft/chrome', {}), [
      '-y',
      'chrome-devtools-mcp@1.4.0',
      '--isolated',
      '--acceptInsecureCerts',
      '--usage-statistics=false',
      '--executablePath=/cft/chrome',
      '--categoryExtensions',
    ]);
  });

  test('OMEGA_EXTENSION_PATH adds the load-extension pair', () => {
    const args = buildArgs('/cft/chrome', { OMEGA_EXTENSION_PATH: '/brand/targets/extension/dist' });
    assert.deepStrictEqual(args.slice(-3), [
      '--chromeArg=--load-extension=/brand/targets/extension/dist',
      '--ignoreDefaultChromeArg=--disable-extensions',
      '--categoryExtensions',
    ]);
  });

  test('main starts the server on the Chrome CHROME_PATH names, through the resolved npx, and forwards its exit code', () => {
    const chrome = path.join(writeTree({ 'my-chrome': '' }, 'mcp-router-chrome-'), 'my-chrome');
    const env = { CHROME_PATH: chrome, OMEGA_EXTENSION_PATH: '/ext' };
    const calls = [];
    const exits = [];
    main({
      env,
      exit: (code) => exits.push(code),
      spawn: (command, args, options) => {
        calls.push({ command, args, options });
        return { on: (event, handler) => { if (event === 'exit') handler(3, null); } };
      },
    });
    assert.strictEqual(calls.length, 1);
    // win32 spawns through a shell, where the absolute path needs its quotes.
    assert.strictEqual(calls[0].command, process.platform === 'win32' ? `"${resolveBin('npx')}"` : resolveBin('npx'));
    assert.strictEqual(calls[0].options.stdio, 'inherit');
    assert.ok(calls[0].args.includes(`--executablePath=${chrome}`), calls[0].args.join(' '));
    assert.deepStrictEqual(calls[0].args, buildArgs(chrome, env));
    assert.deepStrictEqual(exits, [3]);
  });

  test('no Chrome fails loudly with the install hint and never spawns', (t) => {
    // The launcher looks for puppeteer from the working folder, and this repo's has one
    const cwd = process.cwd();
    process.chdir(mkTmp('mcp-router-no-puppeteer-'));
    t.after(() => process.chdir(cwd));
    const exits = [];
    const writes = captureWrites(t);
    main({
      env: { PUPPETEER_CACHE_DIR: mkTmp('mcp-router-no-chrome-') },
      exit: (code) => exits.push(code),
      spawn: () => assert.fail('must not spawn without an executable'),
    });
    assert.deepStrictEqual(exits, [1]);
    assert.match(writes.stderr.join(''), /npx puppeteer browsers install chrome/);
  });
});
