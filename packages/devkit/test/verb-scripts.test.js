/**
 * The target scripts a framework scaffolds, derived from the one verb table:
 * every fan-out verb the framework owns is `"<verb>": "omega <verb>"`, and
 * the framework's declared projectScripts merge over that set.
 */
const { describe, test, expect } = require('@omega.js/devkit/test');

const { VERBS } = require('../src/verbs.js');
const { verbScripts, projectScripts } = require('../src/verb-scripts.js');
const { TARGET_TYPE_ROWS } = require('@omega.js/config/target-types');

const TARGET_FRAMEWORK_NAMES = TARGET_TYPE_ROWS.filter((row) => row.framework).map((row) => row.framework);

describe('verb-scripts', () => {
  test('verbScripts: every fan-out (`each`) row a framework owns, as its bare `omega <verb>`', () => {
    for (const framework of TARGET_FRAMEWORK_NAMES) {
      const expected = VERBS
        .filter((row) => row.owners.includes(framework) && row.fanout === 'each')
        .map((row) => row.name);
      const { start, ...scripts } = verbScripts(framework);

      expect(Object.keys(scripts), framework).toStrictEqual(expected);
      for (const [verb, command] of Object.entries(scripts)) expect(command).toBe(`omega ${verb}`);
    }
  });

  test('verbScripts: the `dev` row derives npm\'s own `start` script on every framework', () => {
    for (const framework of TARGET_FRAMEWORK_NAMES) {
      const scripts = verbScripts(framework);
      expect(scripts.start, framework).toBe('omega dev');
      expect(scripts.dev, `${framework}: dev lands as start, never as its own key`).toBe(undefined);
    }
  });

  test('verbScripts: a brand-wide or root-run verb is never a target script', () => {
    const web = verbScripts('@omega.js/web');
    for (const verb of ['install', 'manage', 'migrate', 'dev', 'help', 'version']) {
      expect(web[verb], verb).toBe(undefined);
    }
    expect(['build', 'clean', 'deploy', 'test', 'translate'].map((verb) => web[verb])).toStrictEqual(['omega build', 'omega clean', 'omega deploy', 'omega test', 'omega translate']);
    expect(verbScripts('@omega.js/extension').package, 'a verb another framework owns never lands').toBe(undefined);
  });

  test('verbScripts: a single-target command (`fanout: none`) is never a target script', () => {
    const desktop = verbScripts('@omega.js/desktop');
    const backend = verbScripts('@omega.js/backend');
    for (const verb of ['runner', 'sign-windows', 'logs', 'launch', 'publish']) expect(desktop[verb], verb).toBe(undefined);
    for (const verb of ['cwd', 'logs', 'emulator', 'serve', 'firestore:get']) expect(backend[verb], verb).toBe(undefined);
  });

  test('projectScripts: the framework\'s declared scripts merge over the derived set', () => {
    const scripts = projectScripts({ name: '@omega.js/web', projectScripts: { gulp: 'gulp', test: 'node --test' } });

    expect(scripts.gulp, 'a declared non-verb script lands').toBe('gulp');
    expect(scripts.test, 'a declared script wins over the derived one').toBe('node --test');
    expect(scripts.build, 'the derived set fills the rest').toBe('omega build');
    expect(projectScripts({ name: '@omega.js/web' }), 'no declarations, the derived set alone').toStrictEqual(verbScripts('@omega.js/web'));
  });
});
