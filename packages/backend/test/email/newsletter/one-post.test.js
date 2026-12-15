/**
 * One newsletter run creates one Beehiiv post.
 *
 * A run is the generator, then the frequent cron's `sendCampaign` with what
 * the generator returned. `sendCampaign` owns the publish, so the post is
 * counted at the provider: a second one is the same issue twice in every
 * subscriber's inbox.
 *
 * The real generator, source resolver and Marketing library on a real instance, over
 * a project of the case's own on the emulator and the harness's fake of the clouds.
 * The one stand-in on the ctx is the paid AI, its words and its images.
 */
const assert = require('node:assert/strict');
const { describe, test, applyEnv, ownEnv } = require('@omega.js/backend/test');
const generator = require('../../../dist/omega/libraries/email/generators/newsletter.js');
const {
  fakeProviderApi,
  PROVIDER_KEYS,
  withProviderApi,
  campaignCtx,
  NEWSLETTER_FIXTURE: FIXTURE,
  standInAi,
  recurringNewsletter,
} = require('../../lib/_campaign-harness.js');
const { ownFirestore } = require('../../lib/_own-firestore.js');

applyEnv(PROVIDER_KEYS);

// The recurring newsletter campaign's settings.
const SEED_SETTINGS = recurringNewsletter().doc.settings;

// The extended lane: the one where a testing run generates and sends.
const EXTENDED = { TEST_EXTENDED_MODE: '1' };

/**
 * One run: the generator, then the cron's send of what it made.
 * @param {object} [options]
 * @param {object} [options.on] - The instance's own env (default: a run whose sends go out)
 * @param {string|number} [options.sendAt] - When the campaign sends
 * @param {object} [options.env] - The generator's `env` option
 * @returns {Promise<{ api: object, generated: object|null }>}
 */
async function runNewsletter({ on, sendAt = 'now', env } = {}) {
  const api = fakeProviderApi();
  const { admin } = await ownFirestore();
  let generated = null;

  await withProviderApi(api, async () => {
    const { ctx } = campaignCtx({ admin, env: on });

    standInAi(ctx);
    generated = await generator.generate(ctx.omega, ctx, structuredClone(SEED_SETTINGS), {
      campaignId: 'campaign_1',
      env,
    });

    if (generated) {
      await ctx.email.sendCampaign({ ...generated, sendAt });
    }
  });

  return { api, generated };
}

const titles = (api) => JSON.stringify(api.beehiivPosts().map((call) => call.body.title));

describe('One newsletter run creates exactly one Beehiiv post', () => {
  test('the generator then the cron send create one post between them', async () => {
    const { api, generated } = await runNewsletter();

    assert.ok(generated, 'the generator produced a newsletter');
    assert.strictEqual(api.beehiivPosts().length, 1, `one run, one Beehiiv post, got ${titles(api)}`);
  });

  test('the one post is titled with the subject, carries the content tags and holds the rendered newsletter', async () => {
    const { api } = await runNewsletter();
    const posts = api.beehiivPosts();

    assert.strictEqual(posts.length, 1, `one post to read, got ${titles(api)}`);
    assert.strictEqual(posts[0].body.title, FIXTURE.subject, 'the post title is the campaign subject');
    assert.deepStrictEqual(posts[0].body.content_tags, FIXTURE.tags, 'the post carries the generator\'s content tags');
    assert.ok(String(posts[0].body.body_content).includes(FIXTURE.sections[0].title), 'the post holds the rendered newsletter');
    assert.ok(String(posts[0].body.body_content).includes('/acme/content/campaign_1/section-1.png'), 'and its first section\'s image, where the upload put it');
  });

  test('a testing run\'s one post is a draft, whatever sendAt says', async () => {
    const tomorrow = Math.round(Date.now() / 1000) + 86400;

    for (const sendAt of ['now', tomorrow]) {
      const { api } = await runNewsletter({ on: EXTENDED, sendAt });
      const posts = api.beehiivPosts();

      assert.strictEqual(posts.length, 1, `sendAt ${sendAt}: one post, got ${titles(api)}`);
      assert.strictEqual(posts[0].body.status, 'draft', `sendAt ${sendAt}: a testing run never publishes`);
    }
  });

  test('a testing run handed an env that names no extended lane generates nothing and posts nothing', async () => {
    const { api, generated } = await runNewsletter({ on: EXTENDED, env: ownEnv(['TEST_EXTENDED_MODE']) });

    assert.strictEqual(Boolean(generated), false, 'the generator yields nothing');
    assert.strictEqual(api.beehiivPosts().length, 0, `no post goes out, got ${titles(api)}`);
  });
});
