/**
 * The shape hook (PreToolUse Write|Edit): the mirrored-suite-shape guard.
 * Run: npm test -- scripts/agent-plugins-shape.test.js
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp, run, describeRun } = require('@omega.js/devkit/test');
const path = require('path');

const { ROOT, readJson, project } = require('./agent-plugins-fixtures');

const SHAPE_HOOK = path.join(ROOT, 'agent-plugins', 'claude', 'hooks', 'shape', 'run.sh');

const shape = (filePath, options) => run(SHAPE_HOOK, [], { input: JSON.stringify({ tool_input: { file_path: filePath } }), ...options });

describe('agent-plugins-shape', () => {
  test('shape: the three always-wrong test shapes bounce in an omega project', () => {
    const dir = project({ name: 'a-brand', dependencies: { '@omega.js/web': '^1.0.0' } });
    for (const bad of ['__tests__/x.test.js', 'foo.spec.js', 'test/tests/x.test.js']) {
      const result = shape(path.join(dir, bad));
      assert.strictEqual(result.status, 2, `${bad} did not bounce`);
      assert.match(result.stderr, /omega:shape/, `${bad} bounce lacks the hook name`);
      assert.match(result.stderr, /test\/<subject>\/<name>\.test\.js/, `${bad} bounce lacks the fix`);
    }
  });

  test('shape: the sanctioned shape passes untouched', () => {
    const dir = project({ name: 'a-brand', dependencies: { '@omega.js/desktop': '^1.0.0' } });
    for (const good of ['test/build/x.test.js', 'test/main/windows/x.test.js', 'src/lib/helper.js']) {
      const result = shape(path.join(dir, good));
      assert.strictEqual(result.status, 0, `${good} was bounced: ${describeRun(result)}`);
    }
  });

  test('shape: projects without @omega.js deps, and a relative path, are never policed', () => {
    const dir = project({ name: 'somebody-else', dependencies: { react: '^19.0.0' } });
    assert.strictEqual(shape(path.join(dir, '__tests__/x.test.js')).status, 0);

    // No manifest and no .git where it runs: a walk up from a relative path ends nowhere
    const relative = shape('__tests__/x.test.js', { cwd: mkTmp('omega-shape-bare-') });
    assert.strictEqual(relative.status, 0, `a relative path did not fail open: ${describeRun(relative)}`);
  });

  test('shape: hooks.json wires the guard as PreToolUse on Write|Edit', () => {
    const hooks = readJson(path.join(ROOT, 'agent-plugins', 'claude', 'hooks', 'hooks.json')).hooks;
    const entry = hooks.PreToolUse.find((h) => h.matcher === 'Write|Edit');
    assert.ok(entry, 'no PreToolUse Write|Edit entry');
    assert.match(entry.hooks[0].command, /hooks\/shape\/run\.sh/);
  });
});
