/**
 * The quality hook (PostToolUse Write|Edit): an edited web surface names the
 * quality skills that own it, once per session, and no reply is held back.
 * Run: npm test -- scripts/agent-plugins-quality.test.js
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp, runOk, escapeRegex } = require('@omega.js/devkit/test');
const path = require('path');

const { ROOT, readJson, project } = require('./agent-plugins-fixtures');

const QUALITY_HOOK = path.join(ROOT, 'agent-plugins', 'claude', 'hooks', 'quality', 'run.sh');

// The hook exits 0 on every event, so a call answers its stdout.
const quality = (payload, options) => runOk(QUALITY_HOOK, [], { input: JSON.stringify(payload), ...options });

const edited = (dir, relative, session) => quality({
  hook_event_name: 'PostToolUse',
  session_id: session,
  tool_input: { file_path: path.join(dir, relative) },
});

const stopped = (session) => quality({
  hook_event_name: 'Stop',
  session_id: session,
});

const context = (stdout) => {
  if (!stdout) return '';
  return JSON.parse(stdout).hookSpecificOutput.additionalContext;
};

let qualitySessions = 0;
const qualitySession = () => `quality-${process.pid}-${Date.now()}-${++qualitySessions}`;

describe('agent-plugins-quality', () => {
  test('quality: each web surface asks for the skills that own it', () => {
    const dir = project({ name: 'a-brand', dependencies: { '@omega.js/web': '^1.0.0' } });
    const table = [
      ['src/pages/index.html', ['omega:seo', 'omega:accessibility']],
      ['src/pages/blog/post.md', ['omega:seo', 'omega:accessibility']],
      ['core/_layouts/blueprint/index.html', ['omega:seo', 'omega:accessibility']],
      ['core/_includes/core/head.html', ['omega:seo', 'omega:accessibility']],
      ['themes/classy/_includes/frontend/sections/nav.html', ['omega:accessibility']],
      ['src/assets/css/main.scss', ['omega:accessibility', 'omega:brandcheck']],
      ['config/omega.json5', ['omega:brandcheck']],
    ];

    for (const [file, skills] of table) {
      const context2 = context(edited(dir, file, qualitySession()));
      for (const skill of skills) {
        assert.match(context2, new RegExp(escapeRegex(skill)), `${file} did not ask for ${skill}`);
      }
      assert.match(context2, new RegExp(escapeRegex(file)), `${file} is not named in the reminder`);
    }
  });

  test('quality: a non-web file is silent', () => {
    const dir = project({ name: 'a-brand', dependencies: { '@omega.js/web': '^1.0.0' } });
    for (const quiet of ['src/lib/helper.js', 'README.md', 'test/build/x.test.js']) {
      assert.strictEqual(edited(dir, quiet, qualitySession()), '', `${quiet} was not silent`);
    }
  });

  test('quality: projects without @omega.js deps, and a relative path, are never policed', () => {
    const dir = project({ name: 'somebody-else', dependencies: { react: '^19.0.0' } });
    assert.strictEqual(edited(dir, 'src/pages/index.html', qualitySession()), '');

    // No manifest and no .git where it runs: a walk up from a relative path ends nowhere
    const relative = { hook_event_name: 'PostToolUse', session_id: qualitySession(), tool_input: { file_path: 'src/pages/index.html' } };
    assert.strictEqual(quality(relative, { cwd: mkTmp('omega-quality-bare-') }), '');
  });

  test('quality: a skill is named once per session', () => {
    const dir = project({ name: 'a-brand', dependencies: { '@omega.js/web': '^1.0.0' } });
    const session = qualitySession();
    assert.match(context(edited(dir, 'src/pages/index.html', session)), /omega:seo/);
    assert.strictEqual(edited(dir, 'src/pages/about.html', session), '', 'the second page re-asked');
  });

  // An open session still calls the script on Stop: it reads hooks.json at its start alone.
  test('quality: a reply that ends after an edit is let through in silence', () => {
    const dir = project({ name: 'a-brand', dependencies: { '@omega.js/web': '^1.0.0' } });
    const session = qualitySession();
    edited(dir, 'src/assets/css/main.scss', session);
    assert.strictEqual(stopped(session), '');
  });

  test('quality: hooks.json wires the script on PostToolUse Write|Edit, and nothing on Stop', () => {
    const hooks = readJson(path.join(ROOT, 'agent-plugins', 'claude', 'hooks', 'hooks.json')).hooks;
    const post = hooks.PostToolUse.find((h) => h.matcher === 'Write|Edit');
    assert.ok(post, 'no PostToolUse Write|Edit entry');
    assert.match(post.hooks[0].command, /hooks\/quality\/run\.sh/);
    assert.strictEqual(hooks.Stop, undefined);
  });
});
