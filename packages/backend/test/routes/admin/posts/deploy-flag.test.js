/**
 * Test: admin/post schemas carry the deploy flag
 *
 * Unknown keys are stripped at validation (the pipeline's includeUnknown
 * defaults false), so a schema that does not declare `deploy` keeps
 * `deploy: false` from ever reaching dispatch-deploy, and the documented
 * opt-out does nothing. These validate against the REAL schema
 * modules' declarations through helpers/schema.js and pin the contract:
 * absent → true, explicit false → false.
 */
const { validate } = require('../../../../dist/omega/helpers/schema.js');
const { loadHandler } = require('../../../../dist/omega/libraries/load-handler.js');
const createSchema = loadHandler(require.resolve('../../../../dist/omega/schemas/admin/post/post.js'));
const editSchema = loadHandler(require.resolve('../../../../dist/omega/schemas/admin/post/put.js'));
const assert = require('node:assert/strict');
const { describe, test, applyEnv } = require('@omega.js/backend/test');
const { ownOmega, ownContext } = require('../../../lib/_own-omega.js');

applyEnv({ GH_TOKEN: 'fixture-dispatch-token' });

// The validated data, or the refusal thrown so a case fails naming it
const resolve = (declaration, input) => {
  const { data, error } = validate(declaration, input);

  if (error) {
    throw new Error(error);
  }

  return data;
};

const CREATE_INPUT = {
  title: 'Post',
  url: 'post',
  description: 'A post',
  headerImageURL: 'https://example.com/image.jpg',
  body: 'Body',
};

const EDIT_INPUT = {
  url: 'https://example.com/blog/post',
  body: 'Body',
};

describe('admin/post schemas: the deploy flag survives validation', () => {
  test('create: deploy defaults true when absent', async () => {
    const settings = resolve(createSchema(), { ...CREATE_INPUT });
    assert.strictEqual(settings.deploy, true, `deploy should default true, got ${settings.deploy}`);
  });

  test('create: deploy false survives to the route', async () => {
    const settings = resolve(createSchema(), { ...CREATE_INPUT, deploy: false });
    assert.strictEqual(settings.deploy, false, `deploy: false should survive validation, got ${settings.deploy}`);
  });

  test('edit: deploy defaults true when absent', async () => {
    const settings = resolve(editSchema(), { ...EDIT_INPUT });
    assert.strictEqual(settings.deploy, true, `deploy should default true, got ${settings.deploy}`);
  });

  test('edit: deploy false survives to the route', async () => {
    const settings = resolve(editSchema(), { ...EDIT_INPUT, deploy: false });
    assert.strictEqual(settings.deploy, false, `deploy: false should survive validation, got ${settings.deploy}`);
  });

  test('delete: deploy is true when absent, and false survives to the route', async () => {
    const deleteSchema = loadHandler(require.resolve('../../../../dist/omega/schemas/admin/post/delete.js'));
    const path = 'targets/web/src/_posts/2026/guest/2026-01-14-a-post.md';

    assert.strictEqual(resolve(deleteSchema(), { path }).deploy, true);
    assert.strictEqual(resolve(deleteSchema(), { path, deploy: false }).deploy, false);
  });

  // The backend holds a target NAME, so the dispatch asks devkit's name-taking
  // form of the workflow rule, never the path-taking one with a fake root.
  test('dispatch: the composed workflow is <target>-build.yml, named by devkit', async () => {
    const dispatchDeploy = require('../../../../dist/omega/routes/admin/post/dispatch-deploy.js');

    const requests = [];
    const savedFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      requests.push(url);
      return { status: 204, text: async () => '' };
    };

    const { ctx, logs: said } = ownContext(ownOmega());
    // The dispatch asks for the DEPLOY branch, never the repo's default one,
    // through the publish lib's one branch-exists read: the ref and its
    // refusal are pinned in routes/admin/posts/deploy-branch-publish.test.js.
    const octokit = { rest: { git: { getRef: async ({ ref }) => ({ data: { ref: `refs/${ref}`, object: { sha: 'head-deploy' } } }) } } };

    try {
      const settings = await dispatchDeploy(ctx, octokit, {
        deploy: true,
        target: 'admin',
        githubUser: 'acme',
        githubRepo: 'acme-omega',
      });

      assert.strictEqual(settings.deployDispatched, true, `the dispatch should have been sent: ${said.join(' | ')}`);
      assert.strictEqual(requests.length, 1, 'exactly one dispatch');
      assert.ok(requests[0].endsWith('/repos/acme/acme-omega/actions/workflows/admin-build.yml/dispatches'), `the second web target dispatches its OWN workflow, got ${requests[0]}`);
    } finally {
      globalThis.fetch = savedFetch;
    }
  });

  test('dispatch: what GitHub says of a refusal is in the log, an address it quotes is not', async (t) => {
    const dispatchDeploy = require('../../../../dist/omega/routes/admin/post/dispatch-deploy.js');
    t.mock.method(globalThis, 'fetch', async () => new Response('dev@test.dev may not run this workflow', { status: 403 }));

    const { ctx, logs } = ownContext(ownOmega());
    const octokit = { rest: { git: { getRef: async ({ ref }) => ({ data: { ref: `refs/${ref}`, object: { sha: 'head-deploy' } } }) } } };
    const { deployDispatched } = await dispatchDeploy(ctx, octokit, { deploy: true, target: 'admin', githubUser: 'acme', githubRepo: 'acme-omega' });

    assert.strictEqual(deployDispatched, false);
    assert.ok(logs.some((line) => line.includes('*** may not run this workflow')), logs.join('\n'));
  });
});
