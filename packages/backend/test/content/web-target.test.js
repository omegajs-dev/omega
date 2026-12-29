/**
 * Test: how a CMS request reaches the brand's repo (helpers/web-target.js).
 *
 * `resolveWebTarget()` is the one-or-many rule: the website's name is optional when
 * the brand has one, REQUIRED when it has several, and never guessed. `sitePath()` keeps
 * a file inside that website. `cmsContext()` and `cmsWriteContext()` are the two doors
 * every CMS route opens a website's files through, here on a deployed backend.
 *
 * The configs are written to disk and read back through the backend loader, so the
 * target map is the one a deployed backend reads.
 */
const { resolveWebTarget, sitePath, cmsContext, cmsWriteContext } = require('../../dist/omega/helpers/web-target.js');
const {
  ADMIN_USER,
  BLOGGER_USER,
  ONE_WEBSITE,
  TWO_WEBSITES,
  brandConfig,
  cmsOmega,
  githubDouble,
  routeContext,
  withGithub,
} = require('../lib/_cms-target-harness.js');
const { repoOf } = require('../lib/_github-repo.js');
const assert = require('node:assert/strict');
const { describe, test, withEnv } = require('@omega.js/backend/test');

// The brand's own repo and its one website, as both doors open them
const SOURCE = 'Acme-Org/acme-omega';
const TARGET = { name: 'web', path: 'targets/web' };

/** Request data that names another repo, as if a schema had let it through. */
const otherRepo = () => ({ githubUser: 'attacker-org', githubRepo: 'attacker-repo' });

/** A brand that declares no `repo` block. */
const NO_REPO = { id: 'acme' };

/** The ctx of a request to a deployed backend of this brand. */
const requestTo = async (targets, brand) => routeContext(await cmsOmega(targets, brand)).ctx;

/** The repo behind the files a door answered: the one their list is asked of. */
async function repoBehind(files) {
  const github = githubDouble();
  await withGithub(github, () => files.list('targets/web/src/_posts', { nested: true }));

  return repoOf(github.calls[0]);
}

// What a route does with the throw: the message is the response body.
function refusal(config, requested) {
  try {
    resolveWebTarget(config, requested);
  } catch (e) {
    return e;
  }

  return null;
}

describe('resolveWebTarget: which website a CMS request writes into', () => {
  test('one-web-target-needs-no-parameter', async () => {
    const config = brandConfig(ONE_WEBSITE);

    assert.deepStrictEqual(resolveWebTarget(config, undefined), { name: 'web', path: 'targets/web' }, 'the brand\'s only website is the default');
    assert.deepStrictEqual(resolveWebTarget(config, ''), { name: 'web', path: 'targets/web' }, 'an empty parameter is the same as none');
  });

  test('naming-the-only-web-target-is-allowed', async () => {
    assert.deepStrictEqual(resolveWebTarget(brandConfig(ONE_WEBSITE), 'web'), { name: 'web', path: 'targets/web' });
  });

  test('several-web-targets-require-the-name', async () => {
    const error = refusal(brandConfig(TWO_WEBSITES), undefined);

    assert.ok(error, 'two websites and no name must never resolve to a guess');
    assert.strictEqual(error.code, 400, 'the refusal is the caller\'s fault, so it answers 400');
    assert.match(error.message, /Missing required parameter: target/);
    assert.match(error.message, /\[web, community\]/, 'the message lists every declared web target');
  });

  test('the-named-target-wins-when-several-exist', async () => {
    assert.deepStrictEqual(resolveWebTarget(brandConfig(TWO_WEBSITES), 'community'), { name: 'community', path: 'targets/community' });
  });

  test('an-unknown-name-fails-with-the-list', async () => {
    const error = refusal(brandConfig(TWO_WEBSITES), 'blog');

    assert.ok(error, 'a name nobody declared must not resolve');
    assert.strictEqual(error.code, 400);
    assert.match(error.message, /Unknown target "blog"/);
    assert.match(error.message, /\[web, community\]/);
  });

  test('a-non-web-target-is-never-a-candidate', async () => {
    // The backend is a target too, and it is not a place content lands.
    const error = refusal(brandConfig(ONE_WEBSITE), 'backend');

    assert.ok(error, 'only web targets are addressable here');
    assert.match(error.message, /Unknown target "backend"/);
  });

  test('no-web-target-at-all-fails-loudly', async () => {
    const error = refusal(brandConfig({ backend: { type: 'backend' } }), undefined);

    assert.ok(error, 'content cannot land in a brand that runs no website');
    assert.strictEqual(error.code, 400);
    assert.match(error.message, /declares no web target/);
  });
});

describe('sitePath: a file of a website, from the root of the repo', () => {
  test('a-path-inside-the-website-lands-in-its-folder-dots-in-a-name-included', () => {
    for (const path of ['package.json', 'src/assets/data/authors.json', '.github/workflows/build.yml', 'src/a.b/.c/d.']) {
      assert.strictEqual(sitePath(TARGET, path), `targets/web/${path}`);
    }
  });

  test('a-path-that-leaves-the-website-or-has-a-part-that-names-no-folder-is-a-400-however-it-is-spelled', () => {
    for (const path of ['', '..', '../backend/package.json', 'src/../../backend/package.json', 'src/..', '/', '/src/x.json', 'src//x.json', '.', './src/x.json', 'src/./x.json', 'src/.']) {
      assert.throws(() => sitePath(TARGET, path), { code: 400, message: 'Invalid path: it must stay inside targets/web' }, `${path}`);
    }
  });
});

describe('cmsContext: the brand\'s repo, whatever repo the request names', () => {
  test('answers-the-files-of-the-source-repo-and-the-target-and-names-the-target-on-the-data', async () => {
    const data = otherRepo();
    const { files, target } = await cmsContext(await requestTo(ONE_WEBSITE), data);

    assert.strictEqual(await repoBehind(files), SOURCE, 'the content repo is <brand.id>-omega under repo.owner');
    assert.deepStrictEqual(target, TARGET);
    assert.strictEqual(data.target, 'web', 'the answer names the website from here');
  });

  test('no-github-token-is-a-500-naming-the-missing-key', async () => {
    // The token is read from the process, so the case takes it from there and puts it back
    await withEnv({ GH_TOKEN: undefined }, async () => {
      const ctx = await requestTo(ONE_WEBSITE);

      await assert.rejects(async () => cmsContext(ctx, {}), { code: 500, message: 'GitHub API key not configured.' });
    });
  });

  test('no-repo-block-is-a-500-naming-the-key-to-set', async () => {
    const ctx = await requestTo(ONE_WEBSITE, NO_REPO);

    // The BACKEND is misconfigured, not the caller, so it is none of the 400s a bad `target` earns
    await assert.rejects(async () => cmsContext(ctx, {}), {
      code: 500,
      message: /GitHub repo not configured.*Set repo\.owner and brand\.id in config\/omega\.json5: the source repo is <brand\.id>-omega under that owner\./s,
    });
  });

  test('several-websites-and-no-target-is-a-400', async () => {
    const ctx = await requestTo(TWO_WEBSITES);

    await assert.rejects(async () => cmsContext(ctx, {}), { code: 400, message: /Missing required parameter: target/ });
  });
});

describe('cmsWriteContext: the caller is checked first', () => {
  test('a-signed-out-caller-is-a-401-before-anything-else-is-read', async () => {
    const user = { authenticated: false, roles: { admin: false, blogger: false } };
    const ctx = await requestTo(ONE_WEBSITE, NO_REPO);

    await assert.rejects(async () => cmsWriteContext(ctx, { user, data: {} }), { code: 401, message: 'Authentication required' });
  });

  test('a-caller-with-neither-role-is-a-403-and-the-data-stays-as-it-was', async () => {
    const user = { authenticated: true, roles: { admin: false, blogger: false } };
    const data = otherRepo();
    const ctx = await requestTo(ONE_WEBSITE);

    await assert.rejects(async () => cmsWriteContext(ctx, { user, data }), { code: 403, message: 'Admin required.' });
    assert.deepStrictEqual(data, otherRepo());
  });

  for (const [role, user] of [['an-admin', ADMIN_USER], ['a-blogger', BLOGGER_USER]]) {
    test(`${role}-gets-the-brand-repo-and-the-target`, async () => {
      const data = otherRepo();
      const { files, target } = await cmsWriteContext(await requestTo(ONE_WEBSITE), { user, data });

      assert.strictEqual(await repoBehind(files), SOURCE);
      assert.deepStrictEqual(target, TARGET);
      assert.strictEqual(data.target, 'web');
    });
  }
});
