/**
 * The target scripts a framework scaffolds, derived from the one verb table:
 * every fan-out verb the framework owns is `"<verb>": "omega <verb>"`, and
 * the framework's declared projectScripts merge over that set.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { VERBS } = require('../../src/verbs.js');
const { verbScripts, projectScripts } = require('../../src/verb-scripts.js');
const { TARGET_TYPE_ROWS } = require('@omega.js/config/target-types');

const TARGET_FRAMEWORK_NAMES = TARGET_TYPE_ROWS.filter((row) => row.framework).map((row) => row.framework);

describe('verb-scripts', () => {
  test('verbScripts: every fan-out (`each`) row a framework owns, as its bare `omega <verb>`', () => {
    for (const framework of TARGET_FRAMEWORK_NAMES) {
      const expected = VERBS
        .filter((row) => row.owners.includes(framework) && row.fanout === 'each')
        .map((row) => row.name);
      const { start, ...scripts } = verbScripts(framework);

      assert.deepStrictEqual(Object.keys(scripts), expected, framework);
      for (const [verb, command] of Object.entries(scripts)) assert.strictEqual(command, `omega ${verb}`);
    }
  });

  test('verbScripts: the `dev` row derives npm\'s own `start` script on every framework', () => {
    for (const framework of TARGET_FRAMEWORK_NAMES) {
      const scripts = verbScripts(framework);
      assert.strictEqual(scripts.start, 'omega dev', framework);
      assert.strictEqual(scripts.dev, undefined, `${framework}: dev lands as start, never as its own key`);
    }
  });

  test('verbScripts: a brand-wide or root-run verb is never a target script', () => {
    const web = verbScripts('@omega.js/web');
    for (const verb of ['install', 'manage', 'migrate', 'dev', 'help', 'version']) {
      assert.strictEqual(web[verb], undefined, verb);
    }
    assert.deepStrictEqual(['build', 'clean', 'deploy', 'test', 'translate'].map((verb) => web[verb]), ['omega build', 'omega clean', 'omega deploy', 'omega test', 'omega translate']);
    assert.strictEqual(verbScripts('@omega.js/extension').package, undefined, 'a verb another framework owns never lands');
  });

  test('verbScripts: a single-target command (`fanout: none`) is never a target script', () => {
    const desktop = verbScripts('@omega.js/desktop');
    const backend = verbScripts('@omega.js/backend');
    for (const verb of ['runner', 'sign-windows', 'logs', 'launch', 'publish']) assert.strictEqual(desktop[verb], undefined, verb);
    for (const verb of ['cwd', 'logs', 'emulator', 'serve', 'firestore:get']) assert.strictEqual(backend[verb], undefined, verb);
  });

  test('projectScripts: the framework\'s declared scripts merge over the derived set', () => {
    const scripts = projectScripts({ name: '@omega.js/web', projectScripts: { gulp: 'gulp', test: 'node --test' } });

    assert.strictEqual(scripts.gulp, 'gulp', 'a declared non-verb script lands');
    assert.strictEqual(scripts.test, 'node --test', 'a declared script wins over the derived one');
    assert.strictEqual(scripts.build, 'omega build', 'the derived set fills the rest');
    assert.deepStrictEqual(projectScripts({ name: '@omega.js/web' }), verbScripts('@omega.js/web'), 'no declarations, the derived set alone');
  });
});
