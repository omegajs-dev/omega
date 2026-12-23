/**
 * The brand template keeps its own copy of the Node version omega needs, since
 * its check runs before anything is installed. `templateDrift` names what a copy
 * of it has to change, and the journey's clone stage reads the real repo through
 * it; the template's own check is run here for real, through npm.
 *
 * Run: npm test -- test/brand/template-drift.test.js
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { describe, test, mkTmp, ownEnv, run, describeRun } = require('@omega.js/devkit/test');
const { schemaDefaults } = require('@omega.js/config');

const { stageTemplate, templateDrift } = require('../lib/brand-template.js');

const { toolchain } = schemaDefaults().node;
const RUNNING = Number(process.versions.node.split('.')[0]);

/**
 * A template copy of the case's own, its package.json changed by `change`.
 * @param {(manifest: object) => void} [change]
 * @returns {string} The folder
 */
function template(change = () => {}) {
  const dir = stageTemplate(mkTmp('omega-template-drift-'));
  const file = path.join(dir, 'package.json');
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  change(manifest);
  fs.writeFileSync(file, JSON.stringify(manifest, null, 2));
  return dir;
}

/** The template's own check, run by npm on this Node, in a copy asking for Node `major`. */
function prestart(major) {
  const dir = template((manifest) => { manifest.engines.node = `^${major}`; });
  return run('npm', ['run', 'prestart'], {
    cwd: dir,
    // The script's bare `node` is the Node this suite runs on
    env: ownEnv({ PATH: [path.dirname(process.execPath), process.env.PATH].join(path.delimiter) }),
  });
}

describe('the brand template against omega', () => {
  test('a template as the test copy writes it has nothing to change', () => {
    assert.deepStrictEqual(templateDrift(template()), []);
  });

  test('a template on another Node is told what each file should say', () => {
    const dir = template((manifest) => { manifest.engines.node = '>=22'; });
    fs.writeFileSync(path.join(dir, 'README.md'), '<!-- omega:template -->\n# OMEGA brand template\n\nYou need Node 22 or newer and a GitHub account.\n');

    assert.deepStrictEqual(templateDrift(dir), [
      `package.json: engines.node is ">=22", omega needs "^${toolchain}"`,
      `README.md: no line says "You need Node ${toolchain} and a GitHub account."`,
    ]);
  });

  test('a template whose start script differs is told which key', () => {
    assert.deepStrictEqual(templateDrift(template((manifest) => { manifest.scripts.start = 'npm install'; })), ['package.json: scripts differs from TEMPLATE_PACKAGE']);
  });

  test('the template\'s check passes on the Node it names', () => {
    const result = prestart(RUNNING);
    assert.strictEqual(result.status, 0, describeRun(result));
  });

  for (const [where, major] of [['below', RUNNING - 1], ['above', RUNNING + 1]]) {
    test(`the template's check refuses a Node when it names the version ${where} it, naming both`, () => {
      const result = prestart(major);
      assert.strictEqual(result.status, 1, describeRun(result));
      assert.ok(result.stderr.includes(`OMEGA needs Node ${major}. You have ${process.version}.`), describeRun(result));
    });
  }
});
