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
const {
  fakeProviderApi,
  PROVIDER_KEYS,
  NEWSLETTER_FIXTURE: FIXTURE,
  NEWSLETTER_CAMPAIGN_ID,
  runNewsletter,
} = require('../../lib/_campaign-harness.js');

applyEnv(PROVIDER_KEYS);

// The extended lane: the one where a testing run generates and sends.
const EXTENDED = { TEST_EXTENDED_MODE: '1' };

/**
 * One run, sent, on a fake of the clouds of its own.
 * @param {object} [options] - runNewsletter's, sent now unless `sendAt` says when
 * @returns {Promise<{ api: object, generated: object|null }>}
 */
async function sentNewsletter({ sendAt = 'now', ...options } = {}) {
  const api = fakeProviderApi();

  return { api, generated: await runNewsletter(api, { sendAt, ...options }) };
}

const titles = (api) => JSON.stringify(api.beehiivPosts().map((call) => call.body.title));

describe('One newsletter run creates exactly one Beehiiv post', () => {
  test('the generator then the cron send create one post between them', async () => {
    const { api, generated } = await sentNewsletter();

    assert.ok(generated, 'the generator produced a newsletter');
    assert.strictEqual(api.beehiivPosts().length, 1, `one run, one Beehiiv post, got ${titles(api)}`);
  });

  test('the one post is titled with the subject, carries the content tags and holds the rendered newsletter', async () => {
    const { api } = await sentNewsletter();
    const posts = api.beehiivPosts();

    assert.strictEqual(posts.length, 1, `one post to read, got ${titles(api)}`);
    assert.strictEqual(posts[0].body.title, FIXTURE.subject, 'the post title is the campaign subject');
    assert.deepStrictEqual(posts[0].body.content_tags, FIXTURE.tags, 'the post carries the generator\'s content tags');
    assert.ok(String(posts[0].body.body_content).includes(FIXTURE.sections[0].title), 'the post holds the rendered newsletter');
    assert.ok(String(posts[0].body.body_content).includes(`/acme/content/${NEWSLETTER_CAMPAIGN_ID}/section-1.png`), 'and its first section\'s image, where the upload put it');
  });

  test('Beehiiv takes the one post, with its subject line and preview text and no readers named', async () => {
    const { api } = await sentNewsletter();
    const [post] = api.beehiivPosts();

    assert.ok(post.response, `Beehiiv lists every field of the post: ${Object.keys(post.body).join(', ')}`);
    assert.deepStrictEqual(post.body.email_settings, { email_subject_line: FIXTURE.subject, email_preview_text: FIXTURE.preheader });
    assert.strictEqual('recipients' in post.body, false, 'so it goes where Beehiiv sends one that names none: the free tier, on the web and by email');
  });

  test('a testing run\'s one post is a draft, whatever sendAt says', async () => {
    const tomorrow = Math.round(Date.now() / 1000) + 86400;

    for (const sendAt of ['now', tomorrow]) {
      const { api } = await sentNewsletter({ on: EXTENDED, sendAt });
      const posts = api.beehiivPosts();

      assert.strictEqual(posts.length, 1, `sendAt ${sendAt}: one post, got ${titles(api)}`);
      assert.strictEqual(posts[0].body.status, 'draft', `sendAt ${sendAt}: a testing run never publishes`);
    }
  });

  test('an extended testing run writes and sends its newsletter as a draft, and asks nothing of GitHub', async () => {
    const { api, generated } = await sentNewsletter({ on: EXTENDED });
    const { folderUrl, htmlUrl, previewUrl, markdownUrl, summaryUrl } = generated.assets;

    assert.deepStrictEqual(api.githubCalls(), [], 'no file leaves for the public repo');
    assert.deepStrictEqual({ folderUrl, htmlUrl, previewUrl, markdownUrl, summaryUrl }, { folderUrl: null, htmlUrl: null, previewUrl: null, markdownUrl: null, summaryUrl: null }, 'the newsletter names no address its files would be at');
    assert.ok(generated.contentHtml.includes(FIXTURE.sections[0].title), 'the newsletter is written');
    assert.deepStrictEqual(api.beehiivPosts().map((call) => call.body.status), ['draft'], 'and its one post is a draft');
  });

  test('a testing run handed an env that names no extended lane generates nothing and posts nothing', async () => {
    const { api, generated } = await sentNewsletter({ on: EXTENDED, env: ownEnv(['TEST_EXTENDED_MODE']) });

    assert.strictEqual(Boolean(generated), false, 'the generator yields nothing');
    assert.strictEqual(api.beehiivPosts().length, 0, `no post goes out, got ${titles(api)}`);
  });
});
