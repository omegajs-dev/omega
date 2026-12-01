// The door keeps a suite's stdout off its result pipe: in a test child, console
// strings and an inheriting child's stdout land on stderr. Each case starts a
// scratch script that loads the door, as Node's runner starts a suite, and reads
// both of its streams apart.

const fs = require('node:fs');
const path = require('node:path');
const { describe, test, expect, mkTmp, run } = require('@omega.js/devkit/test');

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
 * Run a scratch script that loads the door, its env marking it a test child or not.
 * @param {string} body - the script
 * @param {boolean} child - whether it starts as Node's runner starts a suite file
 * @returns {{status: number, stdout: string, stderr: string, output: string}} the run
 */
function runScript(body, child) {
  const file = path.join(mkTmp('door-guard-'), 'suite.test.js');
  fs.writeFileSync(file, body);
  const env = { ...process.env };
  if (child) env.NODE_TEST_CONTEXT = 'child-v8';
  else delete env.NODE_TEST_CONTEXT;
  return run(process.execPath, [file], { env });
}

describe('the door\'s stdout guard', () => {
  test('in a test child, a spawned child\'s inherited stdout reaches stderr, never the result pipe', () => {
    const { status, stdout, stderr, output } = runScript(spawnsInheriting('door-guard inherited marker'), true);

    expect(status, output).toBe(0);
    expect(stdout, output).not.toContain('door-guard inherited marker');
    expect(stderr, output).toContain('door-guard inherited marker');
  });

  test('in a test child, a console.log string reaches stderr, never the result pipe', () => {
    const body = `${spawnsInheriting('door-guard inherited marker')}
test('logs', () => { console.log('door-guard console marker'); });
`;
    const { status, stdout, stderr, output } = runScript(body, true);

    expect(status, output).toBe(0);
    expect(stdout, output).not.toContain('door-guard console marker');
    expect(stderr, output).toContain('door-guard console marker');
  });

  test('in a plain process, a console.log string still reaches stdout', () => {
    const body = `require(${JSON.stringify(DOOR)});
console.log('door-guard plain marker');
`;
    const { status, stdout, stderr, output } = runScript(body, false);

    expect(status, output).toBe(0);
    expect(stdout, output).toContain('door-guard plain marker');
    expect(stderr, output).not.toContain('door-guard plain marker');
  });
});
