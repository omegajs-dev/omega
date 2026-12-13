// The door keeps a spawned child's stdout off a suite's result pipe, through the
// kit's own guard: in a test child, an inheriting child's stdout lands on stderr.
// Each case starts a scratch script that loads the door, as Node's runner starts
// a suite, and reads both of its streams apart.

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, run } = require('@omega.js/devkit/test');

const DOOR = require.resolve('@omega.js/devkit/test');

// A case that spawns a child with an inherited stdout, the child writing <marker>.
const spawnsInheriting = (marker) => `
const { test } = require(${JSON.stringify(DOOR)});
const { spawnSync } = require('node:child_process');
test('spawns an inheriting child', () => {
  const child = spawnSync(process.execPath, ['-e', ${JSON.stringify(`process.stdout.write('${marker}\\n')`)}], { stdio: 'inherit' });
  if (child.status !== 0) throw new Error('the inheriting child exited ' + child.status);
});
`;

/**
 * Run a scratch script that loads the door, started as Node's runner starts a suite file.
 * @param {string} body - the script
 * @returns {{status: number, stdout: string, stderr: string, output: string}} the run
 */
function runScript(body) {
  const file = path.join(mkTmp('door-guard-'), 'suite.test.js');
  fs.writeFileSync(file, body);
  return run(process.execPath, [file], { env: { ...process.env, NODE_TEST_CONTEXT: 'child-v8' } });
}

describe('the kit\'s stdout guard, reached through the door', () => {
  test('in a test child, a spawned child\'s inherited stdout reaches stderr, never the result pipe', () => {
    const { status, stdout, stderr, output } = runScript(spawnsInheriting('door-guard inherited marker'));

    assert.strictEqual(status, 0, output);
    assert.ok(!stdout.includes('door-guard inherited marker'), output);
    assert.ok(stderr.includes('door-guard inherited marker'), output);
  });
});
