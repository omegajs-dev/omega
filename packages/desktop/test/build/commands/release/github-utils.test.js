// Build-layer tests for src/utils/github.js: the octokit factory, and nothing
// else. Repo DISCOVERY is not this module's job: the source repo and the releases
// repo come from @omega.js/config, never a package.json or a git remote. Repo
// CREATION is not either: devkit's github-repo ensureRepo is the one home.

const path    = require('path');
const assert = require('node:assert/strict');
const { describe, test, steps, withEnv } = require('@omega.js/desktop/test');

const GITHUB = path.join(__dirname, '..', '..', '..', '..', 'dist', 'utils', 'github.js');

describe('utils/github: the octokit factory, and only that', () => {
  const step = steps();

  test('github utils exports the octokit surface, no discovery and no ensure', step(() => {
    const mod = require(GITHUB);
    assert.strictEqual(typeof mod.getOctokit, 'function');
    // The git-remote fallback is gone: in a brand monorepo it answered the
    // ENCLOSING repo, so every release verb targeted the wrong owner.
    assert.strictEqual(mod.discoverRepo, undefined);
    // And the second ensureRepo is gone with it: one implementation, in
    // devkit, so a repo this framework creates matches every other.
    assert.strictEqual(mod.ensureRepo, undefined);
    assert.strictEqual(typeof require('../../../../dist/vendor/devkit/github-repo.js').ensureRepo, 'function');
  }));

  test('getOctokit returns null when GH_TOKEN missing', step(() => {
    const { getOctokit } = require(GITHUB);
    withEnv(['GH_TOKEN'], () => {
      assert.strictEqual(getOctokit(), null);
    });
  }));

  test('getOctokit returns a client when GH_TOKEN set', step(() => {
    const { getOctokit } = require(GITHUB);
    withEnv({ GH_TOKEN: 'ghp_test_fake_token_for_unit_test' }, () => {
      const client = getOctokit();
      assert.notStrictEqual(client, undefined);
      assert.strictEqual(typeof client.rest, 'object');
    });
  }));
});
