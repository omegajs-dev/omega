/**
 * The firewall step is rendered wherever a workflow is WRITTEN
 * ([#872](https://github.com/Omega-JS-Stack/omega/issues/872)).
 *
 * The templates carry `{{ installFirewall }}` instead of a hand-copied
 * `SocketDev/action@vX.Y.Z` step, so the action and its pin live in ONE place
 * (`@omega.js/devkit/ci-workflows`). A brand monorepo's copy is rendered on the
 * way through composeWorkflow; a STANDALONE target's copy is written by the
 * scaffold engine, which is the path this pins: an unrendered token there is
 * not a missing step, it is a workflow file GitHub refuses to parse.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, before, mkTmp } = require('@omega.js/web/test');
const yaml = require('js-yaml');

const { scaffoldDefaults } = require('../dist/scaffold.js');

const quiet = { log() {}, warn() {}, error() {} };

let workflow;

describe('workflow-firewall', () => {
  before(() => {
    const dir = mkTmp('omega-workflow-firewall-');
    scaffoldDefaults({ outputDir: dir, logger: quiet });
    workflow = fs.readFileSync(path.join(dir, '.github', 'workflows', 'build.yml'), 'utf8');
  });

  test('#872: a standalone scaffold renders the firewall token, leaving no raw token behind', () => {
    assert.ok(!workflow.includes('{{ installFirewall }}'), 'the token was left unrendered');
    assert.match(workflow, /uses: SocketDev\/action@v\d+\.\d+\.\d+/, 'the pinned action step is rendered');
    assert.match(workflow, /mode: firewall-free/);
  });

  test('#872: the rendered workflow is valid YAML, and the firewall precedes the install it wraps', () => {
    const steps = yaml.load(workflow).jobs.build.steps;
    const firewall = steps.findIndex((step) => String(step.uses || '').startsWith('SocketDev/action@'));
    const install = steps.findIndex((step) => /\bsfw npm (ci|install)\b/.test(String(step.run || '')));

    assert.notStrictEqual(firewall, -1, 'the rendered step parses as a `uses:` step');
    assert.ok(firewall < install, 'the firewall installs before the install it wraps');
  });
});
