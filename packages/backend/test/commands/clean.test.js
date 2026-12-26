/**
 * Test: `omega clean` of a backend empties `dist/`, its build output, and touches nothing
 * else: what the target installed, its lock, its code, its keys and what a running emulator
 * wrote about itself are a person's to remove. The real CLI runs over a scratch target, its
 * npu, sfw and npm stand-ins that note how they were run.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, run, writeTree, describeRun } = require('@omega.js/backend/test');
const { childEnv } = require('../lib/_backend-target.js');
const { peerDependencies } = require('../../package.json');
const { recordTools, INSTALL_TOOLS, NO_RECORDED_TOOLS } = require('../../dist/vendor/devkit/test/recorded-tools.js');

const CLI_RUN = require.resolve('../../dist/cli/run.js');

// All a target holds beside its build output
const KEPT = {
  'package.json': JSON.stringify({ name: 'fixture-backend', version: '0.0.0', private: true, dependencies: { '@omega.js/backend': '*', ...peerDependencies } }),
  'package-lock.json': '{ "name": "fixture-backend", "lockfileVersion": 3, "packages": {} }\n',
  'node_modules/left-pad/index.js': 'module.exports = 1;\n',
  'src/index.js': '// the backend\n',
  '.temp/emulator.json': '{ "pid": 1 }\n',
  '.env': 'MADE_UP="value"\n',
};
const BUILT = { 'dist/index.js': '// the backend\n', 'dist/config/omega.json5': '{}\n' };

/**
 * A target holding `files`, and `omega clean` typed in it.
 * @param {object} files
 * @returns {{ dir: string, clean: function(): object, installs: function(): string[] }} The target; `clean()`, the finished run;
 *   and every call of npu, sfw and npm so far
 */
function targetWith(files) {
  const dir = writeTree(files, 'omega-backend-clean-');
  const { env: { PATH }, ran } = recordTools(INSTALL_TOOLS);
  return { dir, clean: () => run(process.execPath, [CLI_RUN, 'clean'], { cwd: dir, env: childEnv({ PATH }) }), installs: ran };
}

describe('omega clean of a backend', { skip: NO_RECORDED_TOOLS }, () => {
  test('empties dist, leaves everything else byte for byte as it was, and starts no npm', () => {
    const { dir, clean, installs } = targetWith({ ...KEPT, ...BUILT });

    const result = clean();

    assert.strictEqual(result.status, 0, describeRun(result));
    assert.deepStrictEqual(fs.readdirSync(path.join(dir, 'dist')), []);
    const now = Object.fromEntries(Object.keys(KEPT).map((file) => [file, fs.existsSync(path.join(dir, file)) ? fs.readFileSync(path.join(dir, file), 'utf8') : 'gone']));
    assert.deepStrictEqual(now, KEPT);
    assert.deepStrictEqual(installs(), []);
  });

  for (const [what, files, runs] of [['a second run', { ...KEPT, ...BUILT }, 2], ['a backend that was never built', KEPT, 1]]) {
    test(`${what} ends with exit code 0 and starts no npm`, () => {
      const { clean, installs } = targetWith(files);

      const results = Array.from({ length: runs }, clean);

      for (const result of results) assert.strictEqual(result.status, 0, describeRun(result));
      assert.deepStrictEqual(installs(), []);
    });
  }
});
