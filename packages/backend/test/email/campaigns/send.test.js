/**
 * A real campaign, sent through SendGrid to the made-up address of a testing run, which is
 * nobody's, and the clear that leaves nothing of it there.
 *
 * The clear runs here on the harness's fake of the clouds. The live cases run it on the real
 * account, on the extended lane alone: the run's brand sends under the live brand's id, so its
 * campaign and its helper segment carry a mark no brand's own ever does.
 */
const assert = require('node:assert/strict');
const { describe, test, emulator, ownEnv, CASE_TIMEOUT, SUITE_TIMEOUT } = require('@omega.js/backend/test');
const { providerModule } = require('../../../dist/omega/libraries/email/providers/index.js');
const { fakeProviderApi, PROVIDER_KEYS, withProviderApi } = require('../../lib/_campaign-harness.js');
const { clearLiveCampaigns, LIVE_CAMPAIGN } = require('../../lib/_live-campaign.js');
const { LIVE_BRAND_ID } = require('../../lib/_live-repo.js');
const { ownContext } = require('../../lib/_own-omega.js');
const { stagedOmegaWith } = require('../../lib/_staged-omega.js');

// The process keeps its own SendGrid key, the live cases' one
const KEYED = ownEnv(PROVIDER_KEYS);

describe('The clear of what a live campaign leaves', () => {
  const segment = (id) => ({ id, query: null });

  test('it deletes the marked campaign, then the marked segment, and nothing else', async (t) => {
    const api = fakeProviderApi({
      singleSends: { [`Notes on ${LIVE_BRAND_ID}`]: 'ss_real', '[TEST] Summer Sale': 'ss_person', [LIVE_CAMPAIGN]: 'ss_live' },
      sendgridSegments: { '__temp_acme_123': segment('sg_brand'), [`__temp_${LIVE_BRAND_ID}_123`]: segment('sg_live') },
    });

    await withProviderApi(api, () => clearLiveCampaigns(t, { env: KEYED }));

    assert.deepStrictEqual(api.calls.filter(({ method }) => method === 'DELETE').map(({ url }) => url), [
      'https://api.sendgrid.com/v3/marketing/singlesends/ss_live',
      'https://api.sendgrid.com/v3/marketing/segments/2.0/sg_live',
    ]);
  });

  test('a listing SendGrid refuses throws and names the call, never reads as nothing left', async (t) => {
    for (const [account, call] of [
      [{ singleSends: null }, 'POST /marketing/singlesends/search'],
      [{ sendgridSegments: null }, 'GET /marketing/segments/2.0'],
    ]) {
      await assert.rejects(withProviderApi(fakeProviderApi(account), () => clearLiveCampaigns(t, { env: KEYED })), { message: `SendGrid answered 503 to ${call}` });
    }
  });

  test('with no key it throws, and asks nothing', async (t) => {
    const api = fakeProviderApi();

    await assert.rejects(withProviderApi(api, () => clearLiveCampaigns(t, { env: ownEnv(['SENDGRID_API_KEY']) })), { message: 'The live email cases need SENDGRID_API_KEY' });

    assert.deepStrictEqual(api.calls, []);
  });
});

describe('A live campaign', { skip: process.env.TEST_EXTENDED_MODE ? false : 'TEST_EXTENDED_MODE not set (sends one real campaign through SendGrid, to nobody)' }, () => {
  const sendgrid = providerModule('sendgrid');

  test('one a cut-off run never sent is gone after the clear', async (t) => {
    // Its boot loads the brand's own keys
    await emulator();

    const left = await sendgrid.createSingleSend({ name: LIVE_CAMPAIGN, subject: 'Left by a cut-off run', htmlContent: '<p>Never sent.</p>' });

    assert.strictEqual(left.success, true, left.error);
    assert.strictEqual((await sendgrid.getSingleSend(left.id))?.name, LIVE_CAMPAIGN, 'SendGrid holds it');

    await clearLiveCampaigns(t);

    assert.strictEqual(await sendgrid.getSingleSend(left.id), null);
  });

  test('one sent now is triggered with nobody in its group, and nothing of it stays', { timeout: SUITE_TIMEOUT }, async (t) => {
    const { config } = await emulator();
    const { ctx } = ownContext(stagedOmegaWith(config, (staged) => { staged.brand.id = LIVE_BRAND_ID; }));

    await clearLiveCampaigns(t);
    // Whatever a check below says. It answers once SendGrid lists neither the campaign nor a segment
    t.after(() => clearLiveCampaigns(t));

    const { campaigns } = await ctx.email.sendCampaign({
      name: LIVE_BRAND_ID,
      subject: 'Summer Sale: {discount.percent}% Off Your First Month!',
      preheader: 'Limited time offer: upgrade to Premium today',
      template: 'card',
      data: {
        content: {
          title: 'Summer Sale!',
          message: [
            'You\'ve been using **{brand.name}** on our free plan, and we think you\'ll love what\'s on the other side.',
            '',
            'For a limited time, upgrade to Premium and get **{discount.percent}% off** your first month.',
            '',
            'Use code **{discount.code}** at checkout.',
          ].join('\n'),
          button: { text: 'Upgrade Now →', url: '{brand.url}/pricing' },
          discountCode: 'UPGRADE15',
        },
      },
      providers: ['campaigns'],
      // The library holds a testing run to the made-up address by itself: this is the second lock
      test: true,
      sendAt: 'now',
    });

    assert.strictEqual(campaigns?.success, true, campaigns?.error);
    await t.waitFor(async () => assert.strictEqual((await sendgrid.getSingleSend(campaigns.id))?.status, 'triggered'), { timeout: CASE_TIMEOUT, interval: 2000 });
  });
});
