/**
 * `omega deploy` takes ONE lane, and a LINKED brand takes the same one.
 *
 * A `file:` @omega.js spec in the brand tree never switches a verb to its local
 * artifact lane. The lane is the executor's: a linked or nested brand PACKS its local
 * frameworks and pushes a snapshot, and CI builds from that. `--direct` is how a
 * human asks for the local lane instead.
 *
 * Offline by construction: a dry run builds the plan and sends nothing, so no
 * lane step runs at all (the temp brand's repo has no remote to push to either),
 * and the look for a newer omega finds no registry and stand-ins for npu and npm.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {
  describe, test, mkTmp, ownEnv, captureConsole,
} = require('@omega.js/web/test');
const { execFileSync } = require('node:child_process');

const { NO_REGISTRY } = require('../../../dist/vendor/devkit/test/loopback-registry.js');
const { recordTools, INSTALL_TOOLS } = require('../../../dist/vendor/devkit/test/recorded-tools.js');
const deploy = require('../../../dist/commands/deploy.js');

/**
 * A brand root with a web target whose framework dep is LINKED, or REGISTRY
 * clean (`linked: false`), which takes the very same lane.
 *
 * @param {object} [options] - `{ version }` for the brand root; the target
 *   stays at 1.0.0, so a different number here is a DRIFTED brand.
 * @returns {{ brandRoot: string, target: string }} The staged tree.
 */
function linkedBrand({ version = '1.0.0', linked = true } = {}) {
  const brandRoot = mkTmp('omega-deploy-lane-');
  const target = path.join(brandRoot, 'targets', 'web');

  fs.mkdirSync(path.join(brandRoot, 'config'), { recursive: true });
  fs.writeFileSync(path.join(brandRoot, 'config', 'omega.json5'), JSON.stringify({
    brand: { id: 'fixture', name: 'Fixture Brand', url: 'https://fixture.test' },
    repo: { provider: 'github', owner: 'Fixture-Org' },
    targets: { web: { type: 'web' } },
  }));
  // The brand root's version is the one every target follows: a deploy
  // reads it before anything else, so the fixture carries one like a real brand.
  fs.writeFileSync(path.join(brandRoot, 'package.json'), JSON.stringify({
    name: 'fixture-brand',
    version,
    private: true,
    workspaces: ['targets/*'],
  }, null, 2));

  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(path.join(target, 'package.json'), JSON.stringify({
    name: 'fixture-web',
    version: '1.0.0',
    private: true,
    devDependencies: { '@omega.js/web': linked ? 'file:../../../../packages/web' : '^1.0.0' },
  }, null, 2));

  // A registry brand ships its OWN lockfile, and the lane refuses one that is
  // missing or disagrees with the manifests before anything is pushed,
  // so the plain fixture carries a registry entry satisfying its spec.
  if (!linked) {
    fs.writeFileSync(path.join(brandRoot, 'package-lock.json'), JSON.stringify({
      lockfileVersion: 3,
      packages: {
        '': {},
        'node_modules/@omega.js/web': { version: '1.0.0', resolved: 'https://registry.npmjs.org/@omega.js/web/-/web-1.0.0.tgz' },
      },
    }));
  }

  // A real (empty) repo: a linked brand SNAPSHOTS, and a snapshot is built out
  // of a git index, so the lane refuses a tree with no repo by name.
  // Nothing here
  // ever pushes: a dry run resolves the lane and stops.
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: brandRoot });

  return { brandRoot, target };
}

/** Run the verb in a target dir with the case's console output captured. */
async function runDeploy(t, dir, options) {
  const lines = captureConsole(t, ['log']);
  const env = ownEnv({ ...NO_REGISTRY, PATH: recordTools(INSTALL_TOOLS).env.PATH });
  const previous = process.cwd();
  process.chdir(dir);

  try {
    await deploy({ ...options, env });
    return lines.join('\n');
  } finally {
    process.chdir(previous);
  }
}

describe('deploy-lane', () => {
  test('a LINKED brand dispatches CI, and never switches itself to the direct lane', async (t) => {
    const { target } = linkedBrand();
    const output = await runDeploy(t, target, { dryRun: true });

    assert.match(output, /⊘ Dry run: would send POST /, 'the plan is a workflow_dispatch, not a local build');
    assert.match(output, /\(snapshot lane, ref omega-deploy\)/, 'a linked brand that owns its repo snapshots to its own branch');
    assert.match(output, /actions\/workflows\/web-build\.yml\/dispatches/, 'the composed workflow name is what a brand dispatches');
    assert.ok(!output.includes('would build, then push'), 'a linked tree never switches itself to the direct lane');
    assert.ok(!output.includes('Linked local packages detected'), 'and announces no switch');
  });

  test('a PLAIN brand takes the SAME lane, on the same branch: there is no push lane', async (t) => {
    const { target } = linkedBrand({ linked: false });
    const output = await runDeploy(t, target, { dryRun: true });

    // CI only ever builds omega-deploy, whoever started the deploy: no lane
    // commits the developer's branch with `git add -A` and dispatches it, and
    // main receives the composed workflow files alone.
    assert.match(output, /⊘ Dry run: would send POST \S+ \(snapshot lane, ref omega-deploy\)/, 'the one lane, named in the line every verb prints');
    assert.match(output, /"ref":"omega-deploy"/, 'and the dispatch body names that branch');
    assert.match(output, /⊘ Dry run: would compare .*web-build\.yml.* with the default branch of Fixture-Org\/fixture-omega, and push the ones missing or changed there/, 'the workflow half of the plan says where those files would go');
    assert.ok(!output.includes('push lane'), 'nothing still calls it a push lane');
  });

  test('--direct is how a human asks for the local lane', async (t) => {
    const { target } = linkedBrand();
    const output = await runDeploy(t, target, { dryRun: true, direct: true });

    assert.match(output, /⊘ Dry run: would build, then push \S+ to \S*Fixture-Org\/fixture-web\S* \(gh-pages\), CNAME fixture\.test/, 'the direct plan is printed on request: the gh-pages push, built here');
  });

  test('a target whose version drifted from the brand root is refused before the precheck', async (t) => {
    const { target } = linkedBrand({ version: '1.0.1' });

    // Every lane is refused, the dry run included: the check is a READ, and a
    // drifted target must not push its secrets or dispatch the wrong number.
    await assert.rejects(runDeploy(t, target, { dryRun: true }), (error) => {
      assert.strictEqual(error.refusal, true, 'a refusal prints its message alone');
      assert.match(error.message, /targets\/web is 1\.0\.0 but the brand is 1\.0\.1/, 'names the target and both numbers');
      assert.match(error.message, /omega bump/, 'and the fix');
      return true;
    });
  });
});
