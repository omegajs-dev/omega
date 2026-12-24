/**
 * Where a newsletter's files go: a picture per section, the HTML, the markdown and the summary.
 *
 * A production run uploads them to the public assets repo, whose name is fixed in shipped code,
 * and a testing run uploads nothing. So the upload itself runs for real on the extended lane, in
 * the private live repo (_live-repo.js), which the test's own fetch puts in place of the public one.
 * Each case is one run of the real generator (_campaign-harness.js), the paid AI alone stood in for.
 */
const assert = require('node:assert/strict');
const { describe, test, applyEnv, ownEnv, SPAWN_TIMEOUT } = require('@omega.js/backend/test');
const { BRAND, fakeProviderApi, PROVIDER_KEYS, NEWSLETTER_FIXTURE, NEWSLETTER_CAMPAIGN_ID, runNewsletter } = require('../../lib/_campaign-harness.js');
const { githubDouble } = require('../../lib/_cms-target-harness.js');
const { seedLiveRepo, inPlaceOf } = require('../../lib/_live-repo.js');

// The GitHub token stays the run's own: the live case signs in with it
const { GH_TOKEN: _standIn, ...OTHER_KEYS } = PROVIDER_KEYS;
applyEnv(OTHER_KEYS);

/** The public repo, and its address at GitHub's API. */
const ASSETS_REPO = 'itw-creative-works/newsletter-assets';
const ASSETS_API = `https://api.github.com/repos/${ASSETS_REPO}`;

const FOLDER = `content/${NEWSLETTER_CAMPAIGN_ID}`;

const PRODUCTION = { OMEGA_ENVIRONMENT: 'production', GCLOUD_PROJECT: undefined };

describe('Where a newsletter\'s files are uploaded', () => {
  test('a production run puts them in the brand\'s branch of the public repo, in the campaign\'s folder', async () => {
    const api = fakeProviderApi();
    await runNewsletter(api, { on: PRODUCTION });

    const calls = api.githubCalls();
    const files = calls.filter(({ method, url }) => method === 'POST' && url.endsWith('/git/trees')).flatMap(({ body }) => body.tree.map(({ path }) => path));
    const branches = calls.filter(({ method }) => method === 'PATCH').map(({ url }) => decodeURIComponent(url));

    assert.deepStrictEqual(files.sort(), [
      `${FOLDER}/newsletter.html`,
      `${FOLDER}/newsletter.md`,
      ...NEWSLETTER_FIXTURE.sections.map((_, index) => `${FOLDER}/section-${index + 1}.png`),
      `${FOLDER}/summary.md`,
    ]);
    assert.deepStrictEqual(branches, [`${ASSETS_API}/git/refs/heads/${BRAND.id}`], 'the brand\'s own branch moves, and no other');
    assert.deepStrictEqual(calls.map(({ url }) => url).filter((url) => !`${url}/`.startsWith(`${ASSETS_API}/`)), [], 'no other repo is asked for anything');
  });

  test('a testing run off the extended lane uploads nothing, whatever lane the generator is told', async () => {
    const api = fakeProviderApi();
    const generated = await runNewsletter(api, { on: { TEST_EXTENDED_MODE: undefined }, env: ownEnv({ TEST_EXTENDED_MODE: '1' }) });

    assert.ok(generated, 'the newsletter is written, so there were files to upload');
    assert.deepStrictEqual(api.githubCalls(), [], 'no request leaves');
    assert.strictEqual(generated.assets.folderUrl, null, 'and there is no folder');
  });
});

describe('The live repo in place of the public one', () => {
  test('a request for the public repo goes to the live one, and one for any other is stopped before it leaves', async () => {
    const live = { brand: { owner: 'someone' }, repo: 'live-repo', github: githubDouble() };
    const { fetch, calls } = inPlaceOf(live, ASSETS_REPO);
    const another = `${ASSETS_API}-two/git/blobs`;

    await fetch(`${ASSETS_API}/git/blobs`, { method: 'POST' });
    await assert.rejects(fetch(another, { method: 'POST' }), { message: `A live case may reach someone/live-repo alone, got ${another}` });

    assert.deepStrictEqual(calls.map(({ url }) => url), ['https://api.github.com/repos/someone/live-repo/git/blobs']);
  });

  test('a second upload of one campaign takes the place of the first, byte for byte', { skip: process.env.TEST_EXTENDED_MODE ? false : 'TEST_EXTENDED_MODE env var not set (skipping the upload to the live GitHub repo)' }, async (t) => {
    const live = await seedLiveRepo();
    const github = inPlaceOf(live, ASSETS_REPO);
    const upload = (answers) => runNewsletter(fakeProviderApi({ github }), { on: PRODUCTION, answers });
    const [lead, ...others] = NEWSLETTER_FIXTURE.sections;

    await upload();
    const second = await upload({ color: '#000000', structure: { ...NEWSLETTER_FIXTURE, summary: 'What the second issue says.', sections: [{ ...lead, title: 'The second lead' }, ...others] } });

    const holds = (name, check) => t.waitFor(async () => {
      const file = await live.read(`${FOLDER}/${name}`, BRAND.id);

      assert.ok(file && check(file), `${name} on the brand's branch is not the second upload's`);
    }, { timeout: SPAWN_TIMEOUT, interval: 1000 });

    for (const [index, { png }] of second.images.entries()) {
      await holds(`section-${index + 1}.png`, (file) => file.equals(png));
    }
    await holds('newsletter.html', (file) => String(file) === second.contentHtml);
    await holds('newsletter.md', (file) => String(file) === second.contentMarkdown);
    await holds('summary.md', (file) => String(file).trim() === second.summary);
  });
});
