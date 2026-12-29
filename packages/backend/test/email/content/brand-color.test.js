/**
 * Every email omega draws for a brand is in that brand's color: its button and the words on it,
 * its links, the brand's name at the top. Money off or money back stays green.
 *
 * Each mail is drawn in process by the real renderer. The last two cases go through the real mailer
 * and the real campaign send, against the harness's fake of the clouds.
 */
const cheerio = require('cheerio');
const assert = require('node:assert/strict');
const { describe, test, applyEnv } = require('@omega.js/backend/test');
const { renderEmail } = require('../../../dist/omega/libraries/email/generators/lib/mjml-template.js');
const { contrast, parseHex } = require('../../../dist/vendor/devkit/brand-tokens.js');
const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
const newSubscription = loadHandler(require.resolve('../../../dist/omega/events/firestore/payments-webhooks/transitions/subscription/new-subscription.js'));
const paymentRefunded = loadHandler(require.resolve('../../../dist/omega/events/firestore/payments-webhooks/transitions/subscription/payment-refunded.js'));
const { buildEmail } = require('../../lib/_built-email.js');
const { ownMailer } = require('../../lib/_own-omega.js');
const { brandConfig, campaignCtx, fakeProviderApi, PROVIDER_KEYS, withProviderApi } = require('../../lib/_campaign-harness.js');
const { buttonsOf, colorOf } = require('../../lib/_mail-colors.js');

applyEnv(PROVIDER_KEYS);

const GREEN = '#166534';
const YELLOW = '#FFD600';

// omega's own color, the one a brand that writes none has
const OMEGA = '#5b5bff';

// The color of money off and money back
const MONEY = '#16a34a';

// It has no logo picture, so a mail writes its name at the top
const BRAND = {
  id: 'testco',
  name: 'TestCo',
  url: 'https://testco.example',
  contact: { email: 'hello@testco.example' },
  images: {},
};

const PERSON = { type: 'personal', name: 'Jane Doe', url: 'https://jane.example', urlText: '@janedoe' };

const RECEIPT = {
  event: 'confirmation',
  id: 'ORD-12345',
  type: 'subscription',
  unified: { product: { id: 'premium', name: 'Premium' }, payment: { unitAmount: 999, currency: 'USD', frequency: 'monthly' } },
};

const MESSAGE = '<p>See <a href="https://testco.example/rows">the rows</a> it holds.</p>';
const OPEN_IT = { url: 'https://testco.example/exports', text: 'Open it' };
const CARD = { title: 'Your export is ready', message: MESSAGE, button: OPEN_IT };

// The three mails with a button: the template of each, its content, and the links in its text
const MAILS = [
  ['order', RECEIPT, ['account', 'Contact our support team']],
  ['card', CARD, ['the rows']],
  ['feedback', {}, ['Contact our support team']],
];

const ORDER_EVENTS = [
  'confirmation',
  'payment-failed',
  'payment-recovered',
  'cancellation-requested',
  'cancelled',
  'plan-changed',
  'trial-ending',
  'refunded',
  'abandoned-cart',
];

/** A mail of a brand of this color, signed by a person, parsed. */
async function draw(template, content, color) {
  const brand = { ...BRAND, color };
  const { html } = await renderEmail({
    brand,
    template,
    data: {
      brand,
      company: { name: BRAND.name, images: {} },
      content,
      email: { subject: 'Hi', preview: 'Hi', unsubscribeUrl: 'https://testco.example/unsubscribe' },
      signoff: PERSON,
    },
  });

  return cheerio.load(html);
}

/** What a payment's transition hands the order mail of RECEIPT's order, `fields` of the event beside it. */
async function contentOf(transition, { unified, discount = null, ...fields }) {
  const { ctx, sent } = ownMailer();
  const userDoc = { auth: { uid: '_test-brand-color', email: 'buyer@test.dev' } };

  await transition({ ctx, before: null, after: unified, order: { id: RECEIPT.id, type: RECEIPT.type, unified, discount }, uid: userDoc.auth.uid, userDoc, ...fields });

  return sent[0].data.content;
}

/** The fill of each of the mail's buttons, and the color of the words on it. */
const looksOf = ($) => buttonsOf($).map(({ fill, ink }) => ({ fill, ink }));

/** The color of each of these words, by the words, looked for `among` some elements alone when given. */
const colorsOf = ($, words, among) => Object.fromEntries(words.map((some) => [some, colorOf($, some, among)]));

/** The same value for each of these names. */
const allAre = (value, names) => Object.fromEntries(names.map((name) => [name, value]));

/** In each of the three mails the button is filled with `drawn`, under white words, and the links in the text are in it. */
async function assertDrawnIn(drawn, color) {
  for (const [template, content, links] of MAILS) {
    const $ = await draw(template, content, color);

    assert.deepStrictEqual(
      { template, buttons: looksOf($), links: colorsOf($, links) },
      { template, buttons: [{ fill: drawn, ink: '#ffffff' }], links: allAre(drawn, links) },
    );
  }
}

/** Each of these words has 3 to 1 on the white card and on the mail's page. */
function assertReadable($, words) {
  for (const [some, color] of Object.entries(colorsOf($, words))) {
    for (const ground of ['#ffffff', $('body').css('background-color')]) {
      const ratio = contrast(parseHex(color), parseHex(ground));

      assert.ok(ratio >= 3, `"${some}" in ${color} on ${ground} is ${ratio.toFixed(2)} to 1`);
    }
  }
}

describe('An email of a brand that states its color', () => {
  test('a receipt, a card mail and the feedback request have their button and links in it', async () => {
    await assertDrawnIn(GREEN, GREEN);
  });

  test('a pale color fills the button, under dark words, and the links are a shade of it that can be read', async () => {
    for (const [template, content, links] of MAILS) {
      const $ = await draw(template, content, YELLOW);

      assert.deepStrictEqual({ template, buttons: looksOf($) }, { template, buttons: [{ fill: '#ffd600', ink: '#111213' }] });
      assertReadable($, links);
    }
  });

  test('each of the nine order mails has its button in it, the failed payment\'s too', async () => {
    const buttons = {};

    for (const event of ORDER_EVENTS) buttons[event] = looksOf(await draw('order', { ...RECEIPT, event }, GREEN));

    assert.deepStrictEqual(buttons, allAre([{ fill: GREEN, ink: '#ffffff' }], ORDER_EVENTS));
  });

  test('the brand\'s name, where it has no logo picture, and the link under a person\'s signature are in it, a pale one in its readable shade', async () => {
    const words = [BRAND.name, PERSON.urlText];

    assert.deepStrictEqual(colorsOf(await draw('card', CARD, GREEN), words), allAre(GREEN, words));
    assertReadable(await draw('card', CARD, YELLOW), words);
  });

  test('a plain mail has its own link and the one in its text in it, and the links at its foot stay gray', async () => {
    const $ = await draw('plain', { message: MESSAGE, link: OPEN_IT }, GREEN);
    const links = ['the rows', OPEN_IT.text];

    assert.deepStrictEqual(colorsOf($, links), allAre(GREEN, links));

    for (const [words, color] of Object.entries(colorsOf($, ['Unsubscribe', 'Manage account']))) {
      const { r, g, b } = parseHex(color);

      assert.ok(r === g && g === b, `"${words}" is gray, got ${color}`);
    }
  });
});

describe('The amounts of money off and money back in an order mail', () => {
  test('a refund, a promo code and a free trial are green, whatever the brand\'s color', async () => {
    const onTrial = { ...RECEIPT.unified, trial: { claimed: true, expires: { timestamp: '2027-01-07T00:00:00.000Z' } } };
    const discounted = await contentOf(newSubscription, { unified: onTrial, discount: { valid: true, code: 'WELCOME15', percent: 15, duration: 'once' } });
    const refunded = await contentOf(paymentRefunded, { unified: RECEIPT.unified, refundDetails: { unitAmount: 425, currency: 'USD', reason: null } });

    // In the summary an amount fills a cell. The refund's stands again in the text under it, in the text's own gray
    const inSummary = 'td, td > *';

    for (const color of [GREEN, YELLOW, undefined]) {
      const amounts = {
        ...colorsOf(await draw('order', discounted, color), ['−$9.99', '−$1.50'], inSummary),
        ...colorsOf(await draw('order', refunded, color), ['$4.25'], inSummary),
      };

      assert.deepStrictEqual({ color, amounts }, { color, amounts: allAre(MONEY, ['−$9.99', '−$1.50', '$4.25']) });
    }
  });
});

describe('An email of a brand with no color of its own', () => {
  test('its button and links are in omega\'s, the color its newsletter has', async () => {
    await assertDrawnIn(OMEGA, undefined);
  });
});

describe('The color a mail is sent in', () => {
  test('the mailer builds a receipt in the brand\'s color, never the newsletter theme\'s or one its caller names', async () => {
    const settings = { subject: 'Your order', template: 'order', data: { content: RECEIPT, brand: { color: '#b91c1c' } } };
    const { content } = await buildEmail(settings, (config) => {
      config.brand.color = GREEN;
      config.marketing.newsletter = { content: { theme: { primaryColor: '#7e22ce' } } };
    });
    const $ = cheerio.load(content[0].value);

    assert.deepStrictEqual(looksOf($), [{ fill: GREEN, ink: '#ffffff' }]);
    assert.strictEqual(colorOf($, 'Contact our support team'), GREEN);
  });

  test('a campaign reaches SendGrid with its button in the brand\'s color', async () => {
    const api = fakeProviderApi();
    const config = brandConfig();
    config.brand.color = GREEN;

    const result = await withProviderApi(api, () => campaignCtx({ config }).ctx.email.sendCampaign({
      name: '[TEST] Brand color',
      subject: 'Brand color',
      template: 'card',
      data: { content: CARD },
      providers: ['campaigns'],
      sendAt: 'now',
    }));
    const pages = api.singleSends().map(({ body }) => body.email_config.html_content);

    assert.strictEqual(pages.length, 1, `one campaign is made, the send answered ${JSON.stringify(result)}`);
    assert.deepStrictEqual(looksOf(cheerio.load(pages[0])), [{ fill: GREEN, ink: '#ffffff' }]);
  });
});
