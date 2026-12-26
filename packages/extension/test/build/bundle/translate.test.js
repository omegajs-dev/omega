// Build-layer tests for the translation glue: the engine/cache/providers live
// in @omega.js/devkit/translate (unit-tested there); these cover the
// extension-specific pieces: composing a locale's messages.json from the
// committed per-string cache (EN fallback for gaps, developer descriptions
// kept in English), the saved store description read back by its source, the
// cache-only task on a runner, and the publish workflow's secrets block.

const path = require('path');
const fs = require('fs');
const { stripVTControlCharacters } = require('util');

const { composeMessages } = require('../../../dist/gulp/tasks/translate.js');
const { scaffoldDefaults } = require('../../../dist/gulp/tasks/defaults.js');
const { stageProject, inProject } = require('../../../dist/test/utils/package-project.js');
const { hashKey, saveCache } = require('../../../dist/vendor/devkit/translate/index.js');
const { CI_FLAGS } = require('../../../dist/vendor/devkit/ci.js');
const assert = require('node:assert/strict');
const { describe, test, ownEnv, mkTmp, captureConsole, stubModule } = require('@omega.js/extension/test');

const EN_MESSAGES = {
  appName: { message: 'OMEGA', description: 'The name of the extension.' },
  appNameShort: { message: 'OMEGA', description: 'The short name of the extension.' },
  btnTooltip: { message: 'Click to open', description: 'Tooltip for the button.' },
};

// The default claude provider's SDK, as the devkit engine resolves it: stubbed so
// a provider call is counted and fails, and never reaches the real service.
const SDK_PATH = require.resolve('@anthropic-ai/claude-agent-sdk', { paths: [path.join(__dirname, '..', '..', '..', 'dist', 'vendor', 'devkit')] });
const GULP = require(require.resolve('gulp', { paths: [path.join(__dirname, '..', '..', '..', 'dist')] }));

// A staged extension that translates to es with the default provider.
function stageTranslating(files) {
  return stageProject({
    config: `{ brand: { id: 'staged', name: 'Staged' }, translation: { languages: ['es'] }, targets: { extension: { type: 'extension' } } }`,
    files,
  });
}

/**
 * Run the build's translate task in `dir` in build mode, on a runner (`ci`) or
 * a laptop, with `args` as the gulp lane's command line, and hand back its
 * outcome, its warnings (captured on the case's `t`) and the provider calls it
 * made.
 */
async function runTranslate(t, dir, { ci, args = [] }) {
  const env = { ...ownEnv([...CI_FLAGS, 'OMEGA_ENVIRONMENT']), OMEGA_BUILD_MODE: 'true', ...(ci ? { CI: 'true' } : {}) };
  // The task reads its lane flags off the process's own argv: no seam takes a copy.
  const previousArgv = process.argv;
  const warned = captureConsole(t, ['warn']);
  let sdkCalls = 0;

  process.argv = [previousArgv[0], 'gulp', ...args];
  const unstubSdk = stubModule(SDK_PATH, {
    query: () => (async function* () {
      sdkCalls++;
      yield { type: 'result', subtype: 'error_during_execution', result: 'a cache-only build must never call the provider' };
    })(),
  });
  // A failed gulp step is also emitted on the gulp instance; unheard, it throws past the callback
  const swallow = () => {};
  GULP.on('error', swallow);

  try {
    const failure = await inProject(dir, (task) => new Promise((resolve) => {
      const result = task(resolve);
      if (result && typeof result.then === 'function') result.then(() => resolve(), resolve);
    }), path.join('gulp', 'tasks', 'translate.js'), { env });
    return { failure, warnings: warned.map((line) => stripVTControlCharacters(line)), sdkCalls };
  } finally {
    GULP.removeListener('error', swallow);
    process.argv = previousArgv;
    unstubSdk();
  }
}

describe('translation glue (devkit engine consumers)', () => {
  test('composeMessages: cache hits land, gaps fall back to English, descriptions stay English', () => {
    const tmp = mkTmp('extension-translate-');

    // Cache carries a translation for the shared "OMEGA" string only
    saveCache(tmp, 'es', 'messages', { [hashKey('OMEGA')]: 'OMEGA·es' });

    const composed = composeMessages(EN_MESSAGES, 'es', tmp);

    // Shared source string → both keys get the cached translation
    assert.strictEqual(composed.appName.message, 'OMEGA·es');
    assert.strictEqual(composed.appNameShort.message, 'OMEGA·es');
    // No cache entry → English fallback (file always complete)
    assert.strictEqual(composed.btnTooltip.message, 'Click to open');
    // Developer-facing descriptions never translate
    assert.strictEqual(composed.appName.description, 'The name of the extension.');
  });

  test('source edit invalidates: a changed EN message misses the old cache entry', () => {
    const tmp = mkTmp('extension-translate-');
    saveCache(tmp, 'es', 'messages', { [hashKey('Old tooltip')]: 'Vieja' });

    const composed = composeMessages(
      { btnTooltip: { message: 'New tooltip', description: 'd' } },
      'es',
      tmp
    );

    assert.strictEqual(composed.btnTooltip.message, 'New tooltip');
  });

  test('readTranslatedDescription: the saved text for the current description, null when none is saved', async () => {
    const source = '# The Description\n\nHello.';
    const tmp = stageProject({ files: { 'config/description.md': source } });
    const translations = path.join(tmp, 'translations');
    saveCache(translations, 'es', 'description', { [hashKey(source)]: '# La Descripción\n\nHola.' }, [source]);
    // fr carries only a translation of an earlier source, which an edit made stale
    saveCache(translations, 'fr', 'description', { [hashKey('# The Old Description')]: '# L\'ancienne' }, ['# The Old Description']);

    await inProject(tmp, (task) => {
      assert.strictEqual(task.readTranslatedDescription('es', translations), '# La Descripción\n\nHola.');
      assert.strictEqual(task.readTranslatedDescription('fr', translations), null, 'a stale entry is no translation');
      assert.strictEqual(task.readTranslatedDescription('de', translations), null, 'nothing saved');
    }, path.join('gulp', 'tasks', 'translate.js'));
  });

  test('on a runner cold messages call no provider, ship their source text, and the build passes with one warning for the language naming them', async (t) => {
    const tmp = stageTranslating({
      'config/messages.json': JSON.stringify({
        appName: { message: 'Staged', description: 'The name of the extension.' },
        btnTooltip: { message: 'Click to open', description: 'Tooltip for the button.' },
        appDescription: { message: 'A staged extension.', description: 'The description of the extension.' },
      }),
    });
    saveCache(path.join(tmp, 'translations'), 'es', 'messages', { [hashKey('Staged')]: 'Staged·es' }, ['Staged']);

    const { failure, warnings, sdkCalls } = await runTranslate(t, tmp, { ci: true });

    assert.strictEqual(failure, undefined, 'the build goes on');
    assert.strictEqual(sdkCalls, 0, 'CI with no flag is cache-only');
    // One warning for the language, never one per key
    const naming = warnings.filter((line) => line.includes('btnTooltip') || line.includes('appDescription'));
    assert.strictEqual(naming.length, 1, `one warning names the cold keys: ${JSON.stringify(warnings)}`);
    assert.ok(/\bes\b/.test(naming[0]) && naming[0].includes('messages'), 'it names the language and the namespace');
    assert.ok(naming[0].includes('btnTooltip') && naming[0].includes('appDescription'), 'and every cold key');

    const locale = JSON.parse(fs.readFileSync(path.join(tmp, 'dist', '_locales', 'es', 'messages.json'), 'utf8'));
    assert.strictEqual(locale.appName.message, 'Staged·es', 'the saved translation ships');
    assert.strictEqual(locale.btnTooltip.message, 'Click to open', 'the cold message ships its source text');
  });

  test('off a runner, --cached-only on the gulp lane makes the task cache-only: no provider call, the cold message ships its source text', async (t) => {
    const tmp = stageTranslating({
      'config/messages.json': JSON.stringify({ btnTooltip: { message: 'Click to open', description: 'Tooltip for the button.' } }),
    });

    const { failure, sdkCalls } = await runTranslate(t, tmp, { ci: false, args: ['build', '--cached-only'] });

    assert.strictEqual(failure, undefined, 'the build goes on');
    assert.strictEqual(sdkCalls, 0, 'the flag alone makes the task cache-only');
    const locale = JSON.parse(fs.readFileSync(path.join(tmp, 'dist', '_locales', 'es', 'messages.json'), 'utf8'));
    assert.strictEqual(locale.btnTooltip.message, 'Click to open');
  });

  test('a config/messages.json with a typing mistake fails the build, naming the file and the place, and one that is not there is skipped', async (t) => {
    const broken = stageTranslating({ 'config/messages.json': '{\n  appName: { message: "Staged" \n' });
    const { failure } = await runTranslate(t, broken, { ci: true });
    assert.ok(failure, 'the build stops');
    assert.ok(failure.message.startsWith(`Failed to parse ${path.join(fs.realpathSync(broken), 'config', 'messages.json')}: JSON5: `), failure.message);

    const bare = stageTranslating({});
    assert.strictEqual((await runTranslate(t, bare, { ci: true })).failure, undefined, 'the build goes on');
    assert.strictEqual(fs.existsSync(path.join(bare, 'dist', '_locales')), false);
  });

  test('on a runner a cold store description calls no provider and the build passes with a warning naming it', async (t) => {
    const tmp = stageTranslating({
      'config/messages.json': JSON.stringify({ appName: { message: 'Staged', description: 'The name of the extension.' } }),
      'config/description.md': '# Staged\n\nA staged extension for the store listing.\n',
    });
    saveCache(path.join(tmp, 'translations'), 'es', 'messages', { [hashKey('Staged')]: 'Staged·es' }, ['Staged']);

    const { failure, warnings, sdkCalls } = await runTranslate(t, tmp, { ci: true });

    assert.strictEqual(failure, undefined, 'the build goes on');
    assert.strictEqual(sdkCalls, 0, 'CI with no flag is cache-only');
    assert.ok(warnings.some((line) => /\bes\b/.test(line) && line.includes('description')), `a warning names the language and the description: ${JSON.stringify(warnings)}`);
  });

  test('the scaffolded publish workflow carries no AI key, even with one in the target .env', () => {
    const tmp = mkTmp('extension-translate-workflow-');
    fs.writeFileSync(path.join(tmp, '.env'), 'OPENAI_API_KEY="sk-fixture"\nANTHROPIC_API_KEY="sk-ant-fixture"\nFIXTURE_OWN_KEY="own"\n');

    scaffoldDefaults({ outputDir: tmp });
    const workflow = fs.readFileSync(path.join(tmp, '.github', 'workflows', 'publish.yml'), 'utf8');

    // The control: the target's own .env reached the generated secrets block
    assert.ok(workflow.includes('FIXTURE_OWN_KEY: ${{ secrets.FIXTURE_OWN_KEY }}'));
    assert.strictEqual(workflow.includes('OPENAI_API_KEY'), false, 'no OpenAI key reaches the runner');
    assert.strictEqual(workflow.includes('ANTHROPIC_API_KEY'), false, 'no Anthropic key reaches the runner');
  });
});
