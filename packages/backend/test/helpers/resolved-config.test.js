/**
 * Test: `config.resolved.*` — the config-DERIVED values @omega.js/backend hands
 * consumer code ([#290](https://github.com/Omega-JS-Stack/omega/issues/290)).
 *
 * A brand target cannot require @omega.js/config (private, vendored), so a brand
 * that needed the GitHub repo slug at runtime re-implemented the derivation and
 * the copy drifted from the real merge rules. The framework runs the recipe at
 * boot and publishes the finished value at `config.resolved.github`.
 *
 * Two things are pinned: the exposed value is the SOURCE repo the one `repo`
 * block derives ([#883](https://github.com/Omega-JS-Stack/omega/issues/883):
 * `<brand.id>-omega` under `repo.owner`, loaded by the real loader), and it IS
 * @omega.js/config's own derivation rather than a second implementation living
 * here. The booted Omega instance carries the group, which is the surface consumer
 * code actually reads.
 */
const { resolvedConfigValues } = require('../../dist/omega/helpers/resolved-config.js');
const { loadConfig, sourceRepo } = require('./_shared-config.js');
const assert = require('node:assert/strict');
const { describe, test, emulator, writeTree } = require('@omega.js/backend/test');

// A real brand config on disk, composed through the real backend loader — the
// target overlay is the half of the rule no hand-built object proves.
function composeBrandConfig(targetsBackend, repo) {
  const root = writeTree({
    'config/omega.json5': `{
    brand: { id: 'acme' },
    ${repo === null ? '' : `repo: ${JSON.stringify(repo || { provider: 'github', owner: 'Acme-Org' })},`}
    targets: { backend: ${JSON.stringify({ type: 'backend', ...targetsBackend })} },
  }`,
  }, 'resolved-config-');

  return loadConfig(root, 'backend', { record: false }).config;
}

describe('config.resolved — derived values the framework hands consumer code', () => {
  test('the-source-repo-derives-from-the-one-repo-block', async () => {
    const config = composeBrandConfig({});

    assert.deepStrictEqual(resolvedConfigValues(config).github, {
      owner: 'Acme-Org',
      name: 'acme-omega',
      slug: 'Acme-Org/acme-omega',
    });
  });

  test('no-repo-block-is-null-never-half-an-address', async () => {
    // A brand that declares no owner has no content repo, and the CMS
    // routes answer "GitHub repo not configured" off exactly this value.
    assert.strictEqual(resolvedConfigValues(composeBrandConfig({}, null)).github, null);
  });

  test('the-exposed-value-is-config-packages-own-derivation', async () => {
    // The rule has ONE implementation, in @omega.js/config. If
    // this ever diverges, a second copy of the rule has grown here.
    for (const repo of [undefined, { provider: 'github', owner: 'Other-Org' }]) {
      const config = composeBrandConfig({}, repo);

      assert.deepStrictEqual(resolvedConfigValues(config).github, sourceRepo(config), `resolved.github must equal @omega.js/config's sourceRepo() (repo: ${JSON.stringify(repo)})`);
    }
  });

  test('booted-manager-publishes-the-group', async () => {
    const { omega } = await emulator();
    // The surface consumer code reads: `omega.config.resolved.github.slug`
    // on the config object every route/hook/cron already receives.
    assert.deepStrictEqual(omega.config.resolved.github, sourceRepo(omega.config), 'the booted value must be the config package derivation');
  });
});
