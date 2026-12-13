/**
 * Test: `config.resolved.*`, the config-DERIVED values @omega.js/backend hands
 * consumer code, which cannot require @omega.js/config (private, vendored).
 *
 * Two things are pinned: `config.resolved.github` is the SOURCE repo the one `repo`
 * block derives (`<brand.id>-omega` under `repo.owner`, loaded by the real loader),
 * and it IS @omega.js/config's own derivation rather than a second implementation.
 */
const { resolvedConfigValues } = require('../../dist/omega/helpers/resolved-config.js');
const { loadConfig, sourceRepo } = require('../lib/_shared-config.js');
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
