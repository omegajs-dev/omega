/**
 * `createInProject(src, task)` over real modules in a scratch package: the folder,
 * the env and the module cache a run gets, and that each is handed back after it,
 * a run that throws included. The process is what it swaps, so no own copy can
 * stand in: each case reads that the process came back as it was.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { describe, test, mkTmp, ownEnv, writeTree, changedEnvNames } = require('@omega.js/devkit/test');

const { createInProject } = require('@omega.js/devkit/test/in-project');

// What a build module does: read its project as it loads, through a module of its own.
const READS = 'module.exports = { cwd: process.cwd(), lane: process.env.OMEGA_IN_PROJECT, loaded: require("./loads.js") };\n';
const SRC = writeTree({
  'loads.js': 'module.exports = { at: process.cwd() };\n',
  'task.js': READS,
  'tasks/other.js': 'module.exports = "other";\n',
}, 'devkit-in-project-src-');
const OUTSIDE = path.join(writeTree({ 'kept.js': 'module.exports = {};\n' }, 'devkit-in-project-outside-'), 'kept.js');

const inProject = createInProject(SRC, 'task.js');

describe('inProject', () => {
  test('the module and what it requires load fresh in the project, its cwd and exact env in force', async () => {
    const env = ownEnv({ OMEGA_IN_PROJECT: 'mine' });
    for (const dir of [mkTmp('devkit-in-project-'), mkTmp('devkit-in-project-')].map((made) => fs.realpathSync(made))) {
      const read = await inProject(dir, (task) => task, undefined, { env });
      assert.deepStrictEqual(read, { cwd: dir, lane: 'mine', loaded: { at: dir } });
    }
  });

  test('a named module loads from the source root, and only modules inside that root load again', async () => {
    const kept = require(OUTSIDE);
    assert.strictEqual(await inProject(SRC, (task) => task, 'tasks/other.js'), 'other');
    assert.strictEqual(require(OUTSIDE), kept);
  });

  test('the cwd, the env and the cache come back, whether the run answers or throws', async () => {
    const cwd = process.cwd();
    const before = { ...process.env };
    const dir = mkTmp('devkit-in-project-');
    const env = ownEnv({ OMEGA_IN_PROJECT: 'mine' });

    await inProject(dir, () => {}, undefined, { env });
    await assert.rejects(inProject(dir, async () => { throw new Error('the task broke'); }, undefined, { env }), { message: 'the task broke' });

    assert.strictEqual(process.cwd(), cwd);
    assert.deepStrictEqual(changedEnvNames(before), []);
    assert.deepStrictEqual(Object.keys(require.cache).filter((file) => file.startsWith(SRC)), []);
  });
});
