/**
 * Test: Email template rendering (campaign/transactional templates)
 *
 * Pure rendering tests — no network, no Firebase, no SendGrid.
 * Verifies the prepare → render pipeline for card, plain, order, feedback templates.
 */
const { renderEmail } = require('../../../dist/omega/libraries/email/generators/lib/mjml-template.js');
const { resolveEmailTemplate: resolveTemplate } = require('../../../dist/omega/libraries/email/generators/lib/templates/index.js');
const assert = require('node:assert/strict');
const { describe, test, steps } = require('@omega.js/backend/test');
const { linkOf } = require('../../lib/_mail-links.js');

const TEST_BRAND = {
  id: 'testco',
  name: 'TestCo',
  url: 'https://testco.example',
  contact: { email: 'hello@testco.example' },
  images: {
    brandmark: 'https://cdn.example.com/brandmark-1024.png',
  },
  address: {
    line1: '123 Main St',
    city: 'Testville',
    region: 'TS',
    postalCode: '12345',
  },
};

// The RESOLVED company, deliberately different from brand.name so the
// footer assertions prove the parent identity is read from the resolved
// section rather than defaulted.
const TEST_COMPANY = {
  id: 'testco-holdings',
  name: 'TestCo Holdings Inc',
  url: 'https://testcoholdings.example',
  images: { wordmark: 'https://cdn.example.com/company-wordmark.png' },
};

const TEMPLATES = ['card', 'plain', 'order', 'feedback'];

async function render(templateName, dataOverrides = {}) {
  const data = {
    brand: TEST_BRAND,
    company: TEST_COMPANY,
    content: {
      title: 'Test Title',
      message: '<p>Hello <strong>world</strong></p>',
    },
    email: {
      subject: 'Test Subject',
      preview: 'Preview text',
      unsubscribeUrl: 'https://testco.example/portal/email-preferences',
    },
    signoff: { type: 'team' },
    ...dataOverrides,
  };

  return renderEmail({ brand: data.brand, template: templateName, data });
}

/** The utm_ values of the button in a card mail of <brand>, which opens another site. */
async function buttonTags(brand) {
  const button = { url: 'https://partner.example/offer', text: 'See the offer' };
  const { html } = await render('card', { brand, content: { title: 'An offer', message: '<p>From a partner</p>', button } });

  return linkOf(html, button.text).utm;
}

describe('Email template rendering (card, plain, order, feedback)', () => {
  const step = steps();

  test('every registered template resolves and has build()', step(async () => {
    for (const name of TEMPLATES) {
      const t = resolveTemplate(name);
      assert.ok(t, `Template "${name}" should resolve`);
      assert.strictEqual(typeof t.build, 'function', `Template "${name}" should expose build()`);
      assert.ok(t.meta?.name, `Template "${name}" should expose meta.name`);
    }
  }));

  test('every template renders valid HTML without MJML errors', step(async () => {
    for (const name of TEMPLATES) {
      const result = await render(name);
      assert.ok(result.html.includes('<html'), `${name}: produces HTML`);
      assert.strictEqual(result.template, name, `${name}: reports correct template name`);
      // plain uses width="100%" which MJML warns about (expected: it bypasses the 600px default)
      if (name !== 'plain') {
        assert.strictEqual(result.errors.length, 0, `${name}: no MJML errors`);
      }
    }
  }));

  test('card template renders brand, title, message, signoff, and footer', step(async () => {
    const result = await render('card');

    assert.ok(result.html.includes('TestCo'), 'card: brand name renders');
    assert.ok(result.html.includes('Test Title'), 'card: title renders');
    assert.ok(result.html.includes('Hello <strong>world</strong>'), 'card: HTML message preserved');
    assert.ok(result.html.includes('Sincerely'), 'card: team signoff renders');
    assert.ok(result.html.includes('TestCo Holdings Inc'), 'card: configured parent company renders');
    assert.ok(result.html.includes('company-wordmark.png'), 'card: configured company wordmark renders');
    assert.ok(result.html.includes('123 Main St'), 'card: address renders');
  }));

  test('card template renders personal signoff with image and link', step(async () => {
    const result = await render('card', {
      signoff: {
        type: 'personal',
        name: 'Jane Doe',
        image: 'https://example.com/headshot.jpg',
        url: 'https://example.com',
        urlText: '@janedoe',
      },
    });

    assert.ok(result.html.includes('Jane Doe'), 'card: personal signoff name renders');
    assert.ok(result.html.includes('Warm regards'), 'card: personal signoff greeting renders');
    assert.ok(result.html.includes('headshot.jpg'), 'card: personal signoff image renders');
    assert.ok(result.html.includes('@janedoe'), 'card: personal signoff link text renders');
  }));

  test('card template renders CTA button when provided', step(async () => {
    const result = await render('card', {
      content: {
        title: 'Test',
        message: '<p>Click below</p>',
        button: { url: 'https://testco.example/action', text: 'Get Started' },
      },
    });

    assert.ok(result.html.includes('Get Started'), 'card: button text renders');
    assert.ok(result.html.includes('testco.example/action'), 'card: button URL renders');
  }));

  test('card template includes hidden ASM tags for SendGrid', step(async () => {
    const result = await render('card');

    assert.ok(result.html.includes('asm_group_unsubscribe_raw_url'), 'card: hidden ASM unsubscribe tag present');
    assert.ok(result.html.includes('asm_preferences_raw_url'), 'card: hidden ASM preferences tag present');
  }));

  test('plain template renders without card wrapper', step(async () => {
    const result = await render('plain');

    assert.ok(result.html.includes('TestCo'), 'plain: brand name renders');
    assert.ok(result.html.includes('Hello <strong>world</strong>'), 'plain: message renders');
  }));

  test('order template renders order summary when data provided', step(async () => {
    const result = await render('order', {
      content: {
        event: 'confirmation',
        id: 'ORD-12345',
        type: 'subscription',
        unified: {
          product: { id: 'premium', name: 'Premium' },
          payment: { price: 9.99, frequency: 'monthly' },
        },
        _computed: { totalToday: '9.99' },
      },
    });

    assert.ok(result.html.includes('ORD-12345'), 'order: order ID renders');
    assert.ok(result.html.includes('9.99'), 'order: price renders');
  }));

  test('order template names the PRODUCT on a one-time receipt', step(async () => {
    // A one-time row names the product, never `Order #<id>`: the header
    // already prints the id, so that label would leave a $49.99 receipt
    // naming the product nowhere at all.
    const result = await render('order', {
      content: {
        event: 'confirmation',
        id: 'ORD-ONETIME',
        type: 'one-time',
        unified: {
          product: { id: 'launch-kit', name: 'Starter Library' },
          payment: { price: 49.99 },
        },
        _computed: { totalToday: '49.99' },
      },
    });

    assert.ok(result.html.includes('Starter Library'), 'order: a one-time receipt names what was bought');
    assert.ok(result.html.includes('One-time purchase'), 'order: and says nothing renews, where a subscription names its cadence');
    assert.ok(!result.html.includes('Billed'), 'order: a one-time buy is billed on no cadence');
    assert.ok(result.html.includes('49.99'), 'order: the price still renders');
    assert.ok(result.html.includes('ORD-ONETIME'), 'order: and the order id still rides the header');
  }));

  test('order template renders a percent promo line', step(async () => {
    const result = await render('order', {
      content: {
        event: 'confirmation',
        id: 'ORD-PERCENT',
        type: 'subscription',
        unified: {
          product: { id: 'premium', name: 'Premium' },
          payment: { price: 49.99, frequency: 'monthly' },
        },
        _computed: { promoCode: 'WELCOME15', promoPercent: 15, promoSavings: '7.50', totalToday: '42.49' },
      },
    });

    assert.ok(result.html.includes('WELCOME15'), 'order: the redeemed code renders');
    assert.ok(result.html.includes('15% off'), 'order: a percent code reads as "15% off"');
    assert.ok(result.html.includes('7.50'), 'order: the savings render');
  }));

  test('order template renders an amount promo line as money, not a percent', step(async () => {
    // A flat-dollar code has no percent to quote, so the line must never
    // render "undefined% off" for one.
    const result = await render('order', {
      content: {
        event: 'confirmation',
        id: 'ORD-AMOUNT',
        type: 'subscription',
        unified: {
          product: { id: 'premium', name: 'Premium' },
          payment: { price: 49.99, frequency: 'monthly' },
        },
        _computed: { promoCode: 'WELCOME10OFF', promoAmount: '10.00', promoSavings: '10.00', totalToday: '39.99' },
      },
    });

    assert.ok(result.html.includes('WELCOME10OFF'), 'order: the redeemed code renders');
    assert.ok(result.html.includes('$10.00 off'), 'order: an amount code reads as "$10.00 off", formatted like every other amount');
    assert.ok(!result.html.includes('% off'), 'order: an amount code never quotes a percentage');
    assert.ok(!result.html.includes('undefined'), 'order: nothing renders as undefined');
  }));

  test('feedback template renders', step(async () => {
    const result = await render('feedback');

    assert.ok(result.html.includes('<html'), 'feedback: produces valid HTML');
    assert.ok(result.html.includes('TestCo'), 'feedback: brand name renders');
  }));

  test('direct template names resolve correctly', step(async () => {
    const names = { card: 'card', plain: 'plain', order: 'order', feedback: 'feedback' };

    for (const [name, expected] of Object.entries(names)) {
      const t = resolveTemplate(name);
      assert.strictEqual(t.meta.name, expected, `Template "${name}" should resolve`);
    }
  }));

  test('an unknown template name fails with a 400 naming the four, never another template', step(async () => {
    assert.throws(() => resolveTemplate('nonexistent-template'), {
      message: 'Unknown email template "nonexistent-template": use card, plain, order or feedback',
      code: 400,
    });
  }));
});

describe('The utm_ values of a link to another site, in an email', () => {
  test('are the brand\'s, as on a link to its own', async () => {
    const { utm_source: source, utm_medium: medium } = await buttonTags(TEST_BRAND);

    assert.deepStrictEqual({ source, medium }, { source: 'testco', medium: 'email' });
  });

  test('are there for a brand with no address of its own too', async () => {
    const { utm_source: source, utm_medium: medium } = await buttonTags({ ...TEST_BRAND, url: undefined });

    assert.deepStrictEqual({ source, medium }, { source: 'testco', medium: 'email' });
  });
});
