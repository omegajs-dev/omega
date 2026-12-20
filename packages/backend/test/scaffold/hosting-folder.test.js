/**
 * Test: the two hosting checks over firebase.json, each through the real driver
 * against a temp target root. One hosting object and one lone `functions` entry
 * are healed; a list of either is the brand's own and is only ever judged, right
 * when one entry is the backend's.
 *
 * Run (from packages/backend): npm test -- test/scaffold/hosting-folder.test.js
 */
const path = require('path');
const jetpack = require('fs-jetpack');
const HostingFolderTest = require('../../dist/cli/commands/setup-tests/hosting-folder.js');
const HostingRewritesTest = require('../../dist/cli/commands/setup-tests/hosting-rewrites.js');
const { driveChecks } = require('../lib/_target-checks.js');
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/backend/test');

// The one rewrite the backend needs: its routes and the MCP paths Claude asks at the root
const API_REWRITE = {
  source: '{/omega,/omega/**,/mcp,/mcp/**,/.well-known/oauth-protected-resource,/.well-known/oauth-authorization-server,/authorize,/token,/register}',
  function: 'omega_api',
};

/**
 * Run a check over a target root holding this firebase.json.
 * @param {object} t - The test context.
 * @param {object} firebaseJSON - Written compact on purpose: any rewrite through the JSON writer changes its bytes.
 * @param {Function} [Check] - The check's class.
 * @returns {Promise<{ answer: boolean|Error, exitCode: ?number, output: string, after: object, untouched: boolean }>}
 */
async function check(t, firebaseJSON, Check = HostingFolderTest) {
  const targetPath = mkTmp('omega-hosting-folder-');
  const filePath = path.join(targetPath, 'firebase.json');
  const contents = JSON.stringify(firebaseJSON);
  jetpack.write(filePath, contents);

  const { answers, exitCode, output } = await driveChecks(t, [Check], targetPath);

  return { answer: answers[0], exitCode, output, after: jetpack.read(filePath, 'json'), untouched: jetpack.read(filePath) === contents };
}

describe('hosting check: firebase.json serves and deploys from dist/', () => {
  test('other values for the two keys are rewritten to dist/public and dist', async (t) => {
    const { answer, exitCode, after } = await check(t, {
      hosting: { public: 'site', rewrites: [] },
      functions: [{ source: 'lib', codebase: 'default' }],
    });

    assert.strictEqual(answer, false, 'the check fails on values that are not today\'s');
    assert.strictEqual(exitCode, null, 'and its fix heals it without stopping the run');
    assert.deepStrictEqual(after, {
      hosting: { public: 'dist/public', rewrites: [] },
      functions: [{ source: 'dist', codebase: 'default' }],
    }, 'the two keys read today\'s values and the rest of the file is kept');
  });

  test('today\'s values pass and nothing is written', async (t) => {
    const { answer, untouched } = await check(t, { hosting: { public: 'dist/public' }, functions: [{ source: 'dist' }] });

    assert.strictEqual(answer, true, 'the check passes on today\'s values');
    assert.strictEqual(untouched, true, 'firebase.json is byte for byte as before');
  });

  test('a list of hosting sites passes when one of them is on dist/public, whichever it is', async (t) => {
    const { answer, untouched } = await check(t, {
      hosting: [{ target: 'docs', public: 'site' }, { target: 'app', public: 'dist/public' }],
      functions: [{ source: 'dist' }],
    });

    assert.strictEqual(answer, true);
    assert.strictEqual(untouched, true, 'the other site keeps its own folder');
  });

  test('a list of hosting sites with none on dist/public stops the run naming dist/public, and nothing is written', async (t) => {
    const { exitCode, output, untouched } = await check(t, {
      hosting: [{ target: 'app', public: 'app' }, { target: 'docs', public: 'site' }],
      functions: [{ source: 'lib' }],
    });

    assert.strictEqual(exitCode, 1, `the run must stop with exit 1, got ${exitCode}: ${output}`);
    assert.ok(output.includes('firebase.json names 2 hosting sites (from "app", "site")') && output.includes('"dist/public"'), `the stop must name the folders and the one to write, got: ${output}`);
    assert.strictEqual(untouched, true, 'the list stays a list, byte for byte');
  });

  test('a list of hosting sites is kept when a lone functions entry is healed', async (t) => {
    const hosting = [{ target: 'app', public: 'dist/public' }, { target: 'docs', public: 'site' }];
    const { exitCode, after } = await check(t, { hosting, functions: { source: 'lib' } });

    assert.strictEqual(exitCode, null);
    assert.deepStrictEqual(after, { hosting, functions: { source: 'dist' } });
  });

  test('several functions codebases pass when one of them is on dist, whichever it is', async (t) => {
    const { answer, untouched } = await check(t, {
      hosting: { public: 'dist/public' },
      functions: [{ source: 'other', codebase: 'other' }, { source: 'dist', codebase: 'default' }],
    });

    assert.strictEqual(answer, true);
    assert.strictEqual(untouched, true, 'the other codebase keeps its own source');
  });

  test('several functions codebases with none on dist stop the run naming dist, and nothing is written', async (t) => {
    const { exitCode, output, untouched } = await check(t, {
      hosting: { public: 'site' },
      functions: [{ source: 'other', codebase: 'other' }, { source: 'lib', codebase: 'default' }],
    });

    assert.strictEqual(exitCode, 1, `the run must stop with exit 1, got ${exitCode}: ${output}`);
    assert.ok(output.includes('firebase.json names 2 functions codebases (from "other", "lib")') && output.includes('"dist"'), `the stop must name the sources and the folder to write, got: ${output}`);
    assert.strictEqual(untouched, true, 'no codebase is rewritten');
  });
});

describe('hosting check: the omega_api rewrite is first, and there once', () => {
  const own = { source: '/old', destination: '/new' };

  test('one hosting object with a stale rewrite is healed: today\'s once and first, the brand\'s own kept', async (t) => {
    const { exitCode, after } = await check(t, {
      hosting: { public: 'dist/public', rewrites: [own, { source: '/omega/**', function: 'omega_api' }] },
    }, HostingRewritesTest);

    assert.strictEqual(exitCode, null);
    assert.deepStrictEqual(after.hosting, { public: 'dist/public', rewrites: [API_REWRITE, own] });
  });

  test('a list of hosting sites passes when one of them carries it first and once, whichever it is', async (t) => {
    const { answer, untouched } = await check(t, {
      hosting: [{ target: 'docs', public: 'site' }, { target: 'app', public: 'dist/public', rewrites: [API_REWRITE, own] }],
    }, HostingRewritesTest);

    assert.strictEqual(answer, true);
    assert.strictEqual(untouched, true);
  });

  test('a list of hosting sites where none carries it first and once stops the run naming the rewrite, and nothing is written', async (t) => {
    const { exitCode, output, untouched } = await check(t, {
      hosting: [{ target: 'docs', public: 'site' }, { target: 'app', public: 'dist/public', rewrites: [own, API_REWRITE] }],
    }, HostingRewritesTest);

    assert.strictEqual(exitCode, 1, `the run must stop with exit 1, got ${exitCode}: ${output}`);
    assert.ok(output.includes(JSON.stringify(API_REWRITE)), `the stop must name the rewrite to write, got: ${output}`);
    assert.strictEqual(untouched, true, 'the list stays a list, byte for byte');
  });
});
