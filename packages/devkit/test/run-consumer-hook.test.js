/**
 * run-consumer-hook: the one hook runner desktop and extension share. A hook
 * file is an ES module whose default export runs with the payload; a
 * `module.exports` hook is refused by name, and a missing one is skipped.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { defaultExport, runConsumerHook } = require('../src/run-consumer-hook.js');

const REFUSAL = 'must be an ES module with one default export (export default async (...) => {})';

/** An ES module hook that writes the payload it was handed, less `build`, beside the project. */
const RECORDING_HOOK = `import fs from 'node:fs';
import path from 'node:path';

export default async ({ build, ...rest }) => {
  fs.writeFileSync(path.join(rest.projectRoot, 'hook-ran.json'), JSON.stringify({ ...rest, hasBuild: typeof build.getConfig === 'function' }));
};
`;

/**
 * A consumer project in a temp dir holding the given files, with cwd moved
 * into it until the case ends.
 */
function project(t, files) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'devkit-hook-')));
  const cwd = process.cwd();

  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"devkit-hook-consumer"}');
  for (const [rel, contents] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), contents);
  }

  process.chdir(dir);
  t.after(() => {
    process.chdir(cwd);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

/** The payload every OMEGA hook receives: `{ build, projectRoot, mode }`. */
function payload(projectRoot) {
  return { build: { getConfig: () => ({}) }, projectRoot, mode: 'production' };
}

/** The error a call raises, sync or async, else null. */
async function caught(fn) {
  try {
    await fn();
    return null;
  } catch (error) {
    return error;
  }
}

describe('run-consumer-hook: an ES module hook runs, the old form is refused', () => {
  test('an ES module hook with imports runs its default export with the payload', async (t) => {
    const root = project(t, { 'hooks/build/pre.js': RECORDING_HOOK });

    await runConsumerHook('build/pre', payload(root));

    const ran = JSON.parse(fs.readFileSync(path.join(root, 'hook-ran.json'), 'utf8'));
    assert.deepStrictEqual(ran, { projectRoot: root, mode: 'production', hasBuild: true });
  });

  test('a module.exports hook is refused, naming the file and the form it must take', async (t) => {
    const root = project(t, {
      'hooks/deploy/pre.js': "module.exports = async () => { require('node:fs').writeFileSync('hook-ran.json', '{}'); };\n",
    });

    const error = await caught(() => runConsumerHook('deploy/pre', payload(root)));

    assert.notStrictEqual(error, null, 'the old form never runs');
    assert.ok(error.message.includes(`${path.join('hooks', 'deploy', 'pre.js')} ${REFUSAL}`));
    assert.strictEqual(fs.existsSync(path.join(root, 'hook-ran.json')), false, 'its function was never called');
  });

  test('a project with no hook file runs nothing and does not throw', async (t) => {
    const root = project(t, {});

    assert.strictEqual(await caught(() => runConsumerHook('build/post', payload(root))), null);
  });

  test('an error the hook throws reaches the caller', async (t) => {
    const root = project(t, { 'hooks/release/pre.js': "export default async () => { throw new Error('hook bug'); };\n" });

    const error = await caught(() => runConsumerHook('release/pre', payload(root)));

    assert.strictEqual(error && error.message, 'hook bug');
  });

  test('a hook file that does not parse fails the call', async (t) => {
    const root = project(t, { 'hooks/build/pre.js': 'export default async () => { this is not valid javascript\n' });

    assert.notStrictEqual(await caught(() => runConsumerHook('build/pre', payload(root))), null);
  });

  test('the array kind answers an ES module array and refuses a module.exports one with the array form', async (t) => {
    const root = project(t, {
      'esm/mcp.js': "export default [{ name: 'list_notes' }];\n",
      'cjs/mcp.js': "module.exports = [{ name: 'list_notes' }];\n",
    });
    const esm = path.join(root, 'esm', 'mcp.js');
    const cjs = path.join(root, 'cjs', 'mcp.js');

    assert.deepStrictEqual(defaultExport(esm, require(esm), 'array'), [{ name: 'list_notes' }]);

    const error = await caught(() => defaultExport(cjs, require(cjs), 'array'));

    assert.strictEqual(error && error.message, `${cjs} must be an ES module with one default export (export default [ ... ])`);
  });

  test('the object kind answers an ES module object and refuses a module.exports one by name', async (t) => {
    const root = project(t, {
      'esm/provider.js': "export default { provider: 'fixture', urls: { token: 'https://provider.test/t' } };\n",
      'cjs/provider.js': "module.exports = { provider: 'fixture' };\n",
    });
    const esm = path.join(root, 'esm', 'provider.js');
    const cjs = path.join(root, 'cjs', 'provider.js');

    assert.deepStrictEqual(defaultExport(esm, require(esm), 'object'), { provider: 'fixture', urls: { token: 'https://provider.test/t' } });

    const error = await caught(() => defaultExport(cjs, require(cjs), 'object'));

    assert.ok((error && error.message).includes(`${cjs} must be an ES module with one default export (`));
  });

  test('the factory kind answers an ES module function and refuses a module.exports one with the synchronous factory form', async (t) => {
    const root = project(t, {
      'esm/_init.js': 'export default ({ projectRoot }) => ({ projectRoot });\n',
      'cjs/_init.js': 'module.exports = ({ projectRoot }) => ({ projectRoot });\n',
    });
    const esm = path.join(root, 'esm', '_init.js');
    const cjs = path.join(root, 'cjs', '_init.js');

    assert.deepStrictEqual(defaultExport(esm, require(esm), 'factory')({ projectRoot: '/p' }), { projectRoot: '/p' });

    const error = await caught(() => defaultExport(cjs, require(cjs), 'factory'));

    assert.strictEqual(error && error.message, `${cjs} must be an ES module with one default export (export default (...) => ({ ... }))`);
  });
});
