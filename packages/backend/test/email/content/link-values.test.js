/**
 * A link in an email arrives with every value it was given, each under its own name, and with
 * the brand's `utm_` values once: a button, a link written in markdown, one in first-party
 * markup. A link that carries values of its own keeps them, and one omega must not touch is left alone.
 *
 * Each email is built in process by the real mailer or drawn by the real renderer. Nothing is sent:
 * a campaign goes out through the real send, and the weekly newsletter through the real cron over a
 * project of the case's own on the emulator, both against the harness's fake of the clouds. The AI
 * that writes the newsletter and the mail of its report are stood in for.
 */
const assert = require('node:assert/strict');
const cheerio = require('cheerio');
const { describe, test, applyEnv } = require('@omega.js/backend/test');
const { renderNewsletter } = require('../../../dist/omega/libraries/email/generators/lib/mjml-template.js');
const { buildEmail } = require('../../lib/_built-email.js');
const {
  BRAND,
  campaignCtx,
  fakeProviderApi,
  onPruneDay,
  PROVIDER_KEYS,
  recurringNewsletter,
  withCampaignCron,
  withProviderApi,
} = require('../../lib/_campaign-harness.js');
const { hrefOf, linkOf, valuesOf } = require('../../lib/_mail-links.js');
const { ownFirestore } = require('../../lib/_own-firestore.js');

applyEnv(PROVIDER_KEYS);

const CHECKOUT = 'https://acme.test/payment/checkout';

/** A welcome mail holding this content, as SendGrid would get it. */
async function mailOf(content, settings = {}) {
  const { content: [body] } = await buildEmail(
    { subject: 'Welcome', categories: ['account/welcome'], data: { content: { title: 'Welcome', message: 'Hello there', ...content } }, ...settings },
    (config) => { config.brand.id = BRAND.id; },
  );

  return body.value;
}

/** The same mail, its message markup of omega's own rather than markdown. */
const markupMailOf = (message) => mailOf({ message }, { trustedContent: true });

describe('A link with several values, in an email', () => {
  test('a button\'s link has all three under their own names, and the utm_ values once each', async () => {
    const html = await mailOf({ button: { text: 'Open the plan', url: `${CHECKOUT}?product=premium&frequency=monthly&discount=WELCOME15` } });
    const { address, values, utm: { utm_campaign: campaign, ...utm } } = linkOf(html, 'Open the plan');

    assert.strictEqual(address, CHECKOUT);
    assert.deepStrictEqual(values, { product: 'premium', frequency: 'monthly', discount: 'WELCOME15' });
    assert.deepStrictEqual(utm, { utm_source: 'acme', utm_medium: 'email', utm_content: 'transactional' });
    assert.strictEqual(typeof campaign, 'string', `one utm_campaign, got ${JSON.stringify(campaign)}`);
  });

  test('a link written in markdown has both, and the utm_ values once each', async () => {
    const html = await mailOf({ message: `See [the plans](${CHECKOUT}?product=premium&frequency=monthly) we have.` });

    assert.deepStrictEqual(linkOf(html, 'the plans'), {
      address: CHECKOUT,
      values: { product: 'premium', frequency: 'monthly' },
      utm: { utm_source: 'acme', utm_medium: 'email', utm_campaign: 'account_welcome', utm_content: 'transactional' },
    });
  });

  test('so has one in the text of a newsletter', async () => {
    const utm = { utm_source: 'acme', utm_medium: 'email', utm_campaign: 'weekly', utm_content: 'newsletter' };
    const { html } = await renderNewsletter({
      brand: BRAND,
      newsletterConfig: { template: 'clean' },
      structure: {
        subject: 'The weekly issue',
        preheader: 'What moved this week.',
        intro: 'Here is what moved this week.',
        sections: [{ title: 'Alpha story', body: `Read about [the plans](${CHECKOUT}?product=premium&frequency=monthly).`, image_prompt: '' }],
        signoff: 'Best,\nThe Acme Team',
        citations: [],
      },
      imagePaths: [],
      utm,
      sponsorships: [],
    });

    assert.deepStrictEqual(linkOf(html, 'the plans'), { address: CHECKOUT, values: { product: 'premium', frequency: 'monthly' }, utm });
  });

  test('an & written as a number is one too, as a browser reads it', async () => {
    const html = await markupMailOf(`<p><a href="${CHECKOUT}?product=premium&#38;frequency=monthly&#x26;discount=WELCOME15">the plans</a></p>`);

    assert.deepStrictEqual(linkOf(html, 'the plans').values, { product: 'premium', frequency: 'monthly', discount: 'WELCOME15' });
  });

  test('an address that has the text of a code in it keeps that text, in a button and in the text', async () => {
    const part = '#terms&lt;monthly';
    const html = await mailOf({
      message: `<p><a href="${CHECKOUT}${part.replace('&', '&amp;')}">the terms</a></p>`,
      button: { text: 'Open the plan', url: `${CHECKOUT}${part}` },
    }, { trustedContent: true });

    for (const words of ['the terms', 'Open the plan']) assert.strictEqual(new URL(hrefOf(html, words)).hash, part, words);
  });
});

describe('The utm_ values of an email, on its every link', () => {
  test('a mail\'s utm_campaign is its category, on the button and in the footer as in the text', async () => {
    const html = await mailOf({ message: `See [the plans](${CHECKOUT}) we have.`, button: { text: 'Open the plan', url: CHECKOUT } });
    const links = ['the plans', 'Open the plan', 'Terms'];

    assert.deepStrictEqual(
      Object.fromEntries(links.map((words) => [words, linkOf(html, words).utm.utm_campaign])),
      Object.fromEntries(links.map((words) => [words, 'account_welcome'])),
    );
  });

  test('a link in first-party markup has them as one in markdown does', async () => {
    const html = await markupMailOf(`<p><a href="${CHECKOUT}">the plans</a></p>`);

    assert.deepStrictEqual(linkOf(html, 'the plans').utm, { utm_source: 'acme', utm_medium: 'email', utm_campaign: 'account_welcome', utm_content: 'transactional' });
  });

  test('a link that names a utm_source keeps it, and gets the other values beside it', async () => {
    const html = await mailOf({ message: 'See [the offer](https://partner.test/offer?utm_source=partner) of a partner.' });

    assert.deepStrictEqual(linkOf(html, 'the offer').utm, { utm_source: 'partner', utm_medium: 'email', utm_campaign: 'account_welcome', utm_content: 'transactional' });
  });

  test('a value the mail\'s caller adds is on its button too', async () => {
    const html = await mailOf({ button: { text: 'Open the plan', url: CHECKOUT } }, { utm: { utm_term: 'spring' } });

    assert.strictEqual(linkOf(html, 'Open the plan').utm.utm_term, 'spring');
  });

  test('a campaign\'s own values are on its button, in place of its name and kind', async () => {
    const api = fakeProviderApi();

    const result = await withProviderApi(api, () => campaignCtx().ctx.email.sendCampaign({
      name: '[TEST] A sale for free users',
      subject: 'A sale',
      template: 'card',
      data: { content: { title: 'A sale', message: 'Hello there', button: { text: 'Open the plan', url: CHECKOUT } } },
      utm: { utm_campaign: 'summer_sale', utm_content: 'free_users' },
      providers: ['campaigns'],
      sendAt: 'now',
    }));
    const pages = api.singleSends().map(({ body }) => body.email_config.html_content);

    assert.strictEqual(pages.length, 1, `one campaign is made, the send answered ${JSON.stringify(result)}`);
    assert.deepStrictEqual(linkOf(pages[0], 'Open the plan').utm, {
      utm_source: 'acme',
      utm_medium: 'email',
      utm_campaign: 'summer_sale',
      utm_content: 'free_users',
    });
  });

  test('the weekly newsletter\'s own values are on its every link, the month and the year filled in', async () => {
    const api = fakeProviderApi();
    const utm = { utm_campaign: 'newsletter_{date.month}_{date.year}', utm_content: 'newsletter' };

    // The clock stands at noon UTC, so the month is the same one in every zone
    const { expected, logs } = await onPruneDay(async () => {
      const now = new Date();
      const month = now.toLocaleString('en-US', { month: 'long', timeZone: 'UTC' }).toLowerCase();
      const { admin } = await ownFirestore({
        docs: {
          'marketing-campaigns/_newsletter-links': {
            type: 'email',
            generator: 'newsletter',
            status: 'pending',
            sendAt: Math.round(now.getTime() / 1000) - 600,
            settings: { ...recurringNewsletter().doc.settings, utm },
          },
        },
      });

      return {
        expected: { utm_campaign: `newsletter_${month}_${now.getUTCFullYear()}`, utm_content: 'newsletter' },
        logs: await withCampaignCron(api, { admin, mail: async () => ({ status: 'sent' }) }, async (pass, written) => {
          await pass();
          return written;
        }),
      };
    });
    const posts = api.beehiivPosts();

    assert.strictEqual(posts.length, 1, `the newsletter is posted; the cron logged: ${logs.join(' | ').slice(0, 2000)}`);

    const links = cheerio.load(posts[0].body.body_content)('a[href^="http"]').toArray().map((node) => node.attribs.href);

    assert.ok(links.length > 0, 'the newsletter has links to read');
    for (const href of links) {
      const { utm_campaign, utm_content } = valuesOf(href);

      assert.deepStrictEqual({ utm_campaign, utm_content }, expected, href);
    }
  });
});

describe('A link whose values are not omega\'s to change, in an email', () => {
  test('its own utm_medium stays, as its second value too, and no other is added', async () => {
    const html = await mailOf({ message: 'See [the offer](https://partner.test/offer?id=42&utm_medium=social) of a partner.' });
    const { values, utm } = linkOf(html, 'the offer');

    assert.deepStrictEqual(values, { id: '42' });
    assert.strictEqual(utm.utm_medium, 'social');
  });

  test('the unsubscribe link, the link that confirms an address, and a face and the button of the feedback mail bring the values they were made with, beside the brand\'s own utm_ ones', async () => {
    const confirm = 'https://acme.test/__/auth/action?mode=verifyEmail&oobCode=a-One_Time.code~1&apiKey=k&continueUrl=https%3A%2F%2Facme.test%2Fdashboard%3Fa%3D1%26b%3D2&lang=en';
    const { content: [{ value: html }], headers } = await buildEmail(
      { subject: 'How are we doing?', template: 'feedback', categories: ['engagement/feedback'] },
      (config) => { config.brand.id = BRAND.id; },
    );
    const utm = { utm_source: 'acme', utm_medium: 'email', utm_campaign: 'engagement_feedback', utm_content: 'transactional' };
    const [, unsubscribeUrl] = headers['List-Unsubscribe'].match(/^<(.*)>$/);

    for (const [words, values] of [['Unsubscribe', valuesOf(unsubscribeUrl)], ['Excellent', { rating: 'love' }], ['I want to win', {}]]) {
      const link = linkOf(html, words);

      assert.deepStrictEqual({ values: link.values, utm: link.utm }, { values, utm }, words);
    }

    assert.deepStrictEqual(linkOf(await mailOf({ button: { text: 'Confirm your address', url: confirm } }), 'Confirm your address').values, valuesOf(confirm));
  });

  test('a mailto: link and one with a SendGrid tag are left alone', async () => {
    const links = {
      'write to us': 'mailto:hello@acme.test?subject=Hi&body=There',
      'your choices': '<%asm_preferences_raw_url%>',
      'the tracked page': 'https://acme.test/track?id=<%id%>&list=2',
    };
    const written = Object.entries(links).map(([words, href]) => `<p><a href="${href.replaceAll('&', '&amp;')}">${words}</a></p>`);
    const html = await markupMailOf(written.join('\n'));

    assert.deepStrictEqual(Object.fromEntries(Object.keys(links).map((words) => [words, hrefOf(html, words)])), links);
  });

  test('a quote in a link never closes it, in a button or in the text', async () => {
    const attack = '" onmouseover="steal()';
    const html = await mailOf({
      message: `<p><a href="https://acme.test/find?q=${attack.replaceAll('"', '&quot;')}">the search</a></p>`,
      button: { text: 'Find it', url: `https://acme.test/find?q=${attack}` },
    }, { trustedContent: true });

    assert.strictEqual(cheerio.load(html)('[onmouseover]').length, 0, 'no element of the mail has the handler');

    for (const words of ['the search', 'Find it']) assert.strictEqual(linkOf(html, words).address, 'https://acme.test/find');
  });
});
