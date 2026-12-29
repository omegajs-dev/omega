/**
 * Test: admin/posts schemas carry the deploy flag
 *
 * Unknown keys are stripped at validation (the pipeline's includeUnknown
 * defaults false), so a schema that does not declare `deploy` keeps
 * `deploy: false` from ever reaching the build's dispatch, and the documented
 * opt-out does nothing. These validate against the REAL schema
 * modules' declarations through helpers/schema.js and pin the contract:
 * absent → true, explicit false → false.
 */
const { validate } = require('../../../../dist/omega/helpers/schema.js');
const { loadHandler } = require('../../../../dist/omega/libraries/load-handler.js');
const createSchema = loadHandler(require.resolve('../../../../dist/omega/schemas/admin/posts/post.js'));
const editSchema = loadHandler(require.resolve('../../../../dist/omega/schemas/admin/posts/put.js'));
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { ONE_WEBSITE, POST_SETTINGS, answeredAs, githubDouble, runAgainst } = require('../../../lib/_cms-target-harness.js');
const { isBuild } = require('../../../lib/_github-repo.js');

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

describe('admin/posts schemas: the deploy flag survives validation', () => {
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
    const deleteSchema = loadHandler(require.resolve('../../../../dist/omega/schemas/admin/posts/delete.js'));
    const path = 'targets/web/src/_posts/2026/guest/2026-01-14-a-post.md';

    assert.strictEqual(resolve(deleteSchema(), { path }).deploy, true);
    assert.strictEqual(resolve(deleteSchema(), { path, deploy: false }).deploy, false);
  });

  // Which workflow a website dispatches is pinned in target-paths.test.js
  test('dispatch: what GitHub says of a refusal is in the log, an address it quotes is not', async () => {
    const github = answeredAs(githubDouble(), isBuild, () => new Response('dev@test.dev may not run this workflow', { status: 403 }));
    const { sent, logs } = await runAgainst('admin/posts/post.js', ONE_WEBSITE, POST_SETTINGS, { github });

    assert.strictEqual(sent.body.deployDispatched, false, JSON.stringify(sent.body));
    assert.ok(logs.some((line) => line.includes('*** may not run this workflow')), logs.join('\n'));
  });
});
