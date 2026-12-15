/**
 * The scaffolded CI workflow cannot exhaust the runner's disk (~14 GB on
 * ubuntu-latest): a full-history checkout, a gh-pages branch that grows by a whole
 * site per deploy and the image cache fill it, and a deploy then dies with "No
 * space left on device", unseen when a file listing has truncated the job log.
 *
 * The checkout may be shallow because NOTHING in an omega build reads git
 * history: a depth-1 clone answers `git rev-parse --short HEAD`, and
 * `omega deploy --direct` inits a FRESH repo in dist.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, before, mkTmp } = require('@omega.js/web/test');

const { scaffoldDefaults } = require('../../../dist/scaffold.js');
const { WEB } = require('../../lib/web-target.js');

const quiet = { log() {}, warn() {}, error() {} };

let workflow;

describe('workflow-disk', () => {
  before(() => {
    const dir = mkTmp('omega-workflow-');
    fs.writeFileSync(path.join(dir, '.env'), 'GH_TOKEN=ghp\n');
    scaffoldDefaults({ outputDir: dir, logger: quiet });
    workflow = fs.readFileSync(path.join(dir, '.github', 'workflows', 'build.yml'), 'utf8');
  });

  test('the checkout is shallow: nothing in the build reads history', () => {
    assert.ok(workflow.includes('fetch-depth: 1'), 'depth 1, the biggest lever (~4 GB on somiibo)');
    assert.ok(!workflow.includes('fetch-depth: 0'), 'no full-history checkout anywhere');
  });

  // CI runs the framework's OWN `deploy --direct`, not a third-party action: the
  // orphan push, the CNAME, the .nojekyll and the Pages call live there. One
  // implementation, so the branch cannot start growing again in one lane and
  // not the other.
  test('the gh-pages push is the framework verb, one orphan commit', () => {
    assert.ok(!workflow.includes('peaceiris'), 'no third-party deploy action publishes this site any more');
    assert.ok(workflow.includes('node "${{ github.workspace }}/node_modules/@omega.js/web/bin/omega" deploy --direct'), 'the framework verb does the build and the push, run by path');
    assert.ok(/name: Build and deploy to gh-pages[\s\S]{0,200}GH_TOKEN: \$\{\{ secrets\.GH_TOKEN \}\}/.test(workflow), 'with the brand cross-repo token in the step env: the website repo is not the repo this workflow lives in');

    const source = fs.readFileSync(path.join(WEB, 'dist', 'commands', 'deploy.js'), 'utf8');
    assert.match(source, /'push', '-q', '-f', plan\.pushUrl, plan\.branch/, 'and the verb force-pushes the freshly inited repo in dist: one commit, forever');
  });

  test('disk is reported before the build AND after it, even when the build dies', () => {
    const before_ = workflow.indexOf('df -h /');
    const after_ = workflow.indexOf('df -h /', before_ + 1);
    assert.ok(before_ > -1 && after_ > -1, 'two df readings');

    const buildStep = workflow.indexOf('name: Build');
    assert.ok(before_ < buildStep, 'one before the build');
    assert.ok(after_ > buildStep, 'one after it');

    // The after-step is the one that matters: it has to run when the build
    // itself is what ran out of room.
    assert.ok(/if: always\(\)[\s\S]{0,200}df -h \//.test(workflow.slice(buildStep)), 'the after reading runs with if: always()');
  });

  test('no file-listing step can truncate the job log', () => {
    // Comments may NAME the command; steps may not run it.
    const steps = workflow.split('\n').filter((line) => !/^\s*#/.test(line)).join('\n');

    assert.ok(!/ls -R/.test(steps), 'no ls -R sweep (45k lines of node_modules) in any step');
    assert.ok(steps.includes('git ls-files'), 'the listing is the tracked-file list instead');
  });
});
