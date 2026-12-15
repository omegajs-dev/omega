/**
 * `fixtureScratchHome(project, own, { env })`: a framework's own run takes an empty
 * home in its verb, before its first config load, when the project is one of the
 * package's own projects, and names it on `env` too. It changes the home of the
 * process that calls it, so each case runs in a child whose HOME is a folder the
 * case made, its brand list holding one brand as a developer's does.
 *
 * Run: npm test -- test/runner/env/scratch-home.test.js
 */
const assert = require('node:assert/strict');
const { describe, test, run, describeRun, machineEnv, seededMachine } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');

const MODULE = require.resolve('@omega.js/devkit/test/scratch-home');
const CONFIG = require.resolve('@omega.js/config');

/**
 * Call fixtureScratchHome in a verb-like child on a HOME whose list holds a brand.
 * @param {(root: string) => { project: string, own: string[] }} pick - The project and the own list, from the case's folder
 * @returns {{ answer: boolean, home: ?string, claude: ?string, handed: object, list: object, root: string }} What the child saw
 */
function verbOn(pick) {
  const { root, home } = seededMachine('devkit-scratch-home-');
  const { project, own } = pick(root);
  const report = path.join(root, 'seen.json');
  const script = `
    const fs = require('node:fs');
    const { fixtureScratchHome } = require(${JSON.stringify(MODULE)});
    const handed = { OMEGA_HOME: undefined, CLAUDE_CONFIG_DIR: undefined };
    const answer = fixtureScratchHome(${JSON.stringify(project)}, ${JSON.stringify(own)}, { env: handed });
    const { readRegistry } = require(${JSON.stringify(CONFIG)});
    const seen = { answer, home: process.env.OMEGA_HOME ?? null, claude: process.env.CLAUDE_CONFIG_DIR ?? null, handed: { OMEGA_HOME: handed.OMEGA_HOME ?? null, CLAUDE_CONFIG_DIR: handed.CLAUDE_CONFIG_DIR ?? null }, list: readRegistry() };
    fs.writeFileSync(process.argv[1], JSON.stringify(seen));
  `;
  const result = run(process.execPath, ['-e', script, report], { env: machineEnv(home) });
  assert.strictEqual(result.status, 0, describeRun(result));
  return { ...JSON.parse(fs.readFileSync(report, 'utf8')), root };
}

describe('scratch-home', () => {
  test('a project that is any of the package\'s own takes an empty throwaway home for the verb, named on the env it hands on', () => {
    const seen = verbOn((root) => ({
      project: `${path.join(root, 'sandbox', 'backend')}${path.sep}`,
      own: [path.join(root, 'fixture'), path.join(root, 'sandbox', 'backend')],
    }));

    assert.strictEqual(seen.answer, true, 'an own project takes the scratch home');
    assert.ok(seen.home && !seen.home.startsWith(seen.root), `the home is a throwaway one, not under HOME: ${seen.home}`);
    assert.deepStrictEqual(seen.list, {}, 'the verb\'s list starts empty, whatever the list under HOME holds');
    assert.deepStrictEqual(seen.handed, { OMEGA_HOME: seen.home, CLAUDE_CONFIG_DIR: seen.claude }, 'the env it hands on names both folders');
    assert.strictEqual(fs.existsSync(seen.home), false, `${seen.home} is gone once the verb ended`);
  });

  test('a project that is none of the package\'s own keeps the home it found and answers false', () => {
    const seen = verbOn((root) => ({
      project: path.join(root, 'brand', 'targets', 'backend'),
      own: [path.join(root, 'fixture'), path.join(root, 'sandbox', 'backend')],
    }));

    assert.strictEqual(seen.answer, false);
    assert.strictEqual(seen.home, null, 'the process home is still unset');
    assert.deepStrictEqual(seen.handed, { OMEGA_HOME: null, CLAUDE_CONFIG_DIR: null }, 'the env it was handed is left alone');
    assert.deepStrictEqual(Object.keys(seen.list), ['kept-brand'], 'the verb reads the list under HOME');
  });
});
