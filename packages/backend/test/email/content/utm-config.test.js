/**
 * A brand's config says which `utm_` values the links of its mails carry: for every mail, and
 * for each of the three kinds (what goes to one person, what goes out through SendGrid as a
 * campaign, and the newsletter). A value on the link itself wins, then the campaign's or the
 * call's, then the config for that kind, then the one for every mail, then omega's default.
 *
 * Every mail is the finished one: built by the real mailer, or sent by the real campaign and
 * newsletter code against the harness's fake of the clouds. The AI that writes the newsletter is
 * stood in for, and the clock stands in December.
 */
const assert = require('node:assert/strict');
const MarkdownIt = require('markdown-it');
const { mock } = require('node:test');
const { describe, test, applyEnv } = require('@omega.js/backend/test');
const { recurringCampaigns } = require('../../../dist/omega/libraries/email/recurring-campaigns.js');
const {
  brandConfig,
  campaignCtx,
  fakeProviderApi,
  PROVIDER_KEYS,
  recurringNewsletter,
  runNewsletter,
  SALE,
  SALE_SEGMENTS,
  withCampaignCron,
  withProviderApi,
} = require('../../lib/_campaign-harness.js');
const { hrefOf, linkOf, webLinksOf } = require('../../lib/_mail-links.js');
const { ownFirestore } = require('../../lib/_own-firestore.js');
const { deepMerge, schemaDefaults } = require('../../lib/_shared-config.js');

applyEnv(PROVIDER_KEYS);

// The whole file runs in December: a suite has a process of its own, so nothing goes back
const NOW = Date.parse('2026-12-09T12:00:00.000Z');
mock.timers.enable({ apis: ['Date'], now: NOW });
const PLANS = 'https://acme.test/plans';
const MESSAGE = `See [the plans](${PLANS}?product=premium&frequency=monthly) we have.`;
const PAGE = `<!DOCTYPE html><html><body><p>See <a href="${PLANS}">the plans</a> we have.</p></body></html>`;
const RECEIPT = {
  event: 'confirmation',
  id: 'ORD-12345',
  type: 'subscription',
  unified: { product: { id: 'premium', name: 'Premium' }, payment: { price: 9.99, frequency: 'monthly' } },
  _computed: { totalToday: '9.99' },
};

// A short issue as the AI writes one, but for its intro
const STRUCTURE = {
  subject: 'The weekly issue',
  preheader: 'What moved this week.',
  summary: 'A recap.',
  tags: [],
  sections: [{ title: 'Alpha story', body: 'Alpha body text.', image_prompt: 'Two boxes.' }],
  signoff: 'Best,\nThe Acme Team',
  citations: [],
};

/** The config of a brand that wrote this in its marketing section, over the harness's lists and omega's defaults. */
function configOf(written = {}) {
  const config = brandConfig();

  return { ...config, marketing: deepMerge(schemaDefaults('backend').marketing, config.marketing, written) };
}

/** A mail to one person, as SendGrid would get it: a welcome mail unless the settings say otherwise. */
async function mailOf(config, settings = {}) {
  const { content: [body] } = await campaignCtx({ config }).ctx.email.build({
    to: 'reader@acme.test',
    subject: 'Welcome',
    categories: ['account/welcome'],
    data: { content: { title: 'Welcome', message: MESSAGE, button: { text: 'Open the plan', url: PLANS } } },
    ...settings,
  });

  return body.value;
}

/** A campaign a person wrote, sent: the page SendGrid was given, and the post Beehiiv was. */
async function sent(config, settings = {}) {
  const api = fakeProviderApi();
  const result = await withProviderApi(api, () => campaignCtx({ config }).ctx.email.sendCampaign({
    name: 'Winter offer',
    subject: 'An offer',
    template: 'card',
    data: { content: { title: 'An offer', message: MESSAGE } },
    providers: ['campaigns', 'newsletter'],
    sendAt: 'now',
    ...settings,
  }));

  for (const [role, { success, error }] of Object.entries(result)) assert.ok(success, `${role} sends: ${error}`);

  return { page: api.singleSends()[0]?.body.email_config.html_content, post: api.beehiivPosts()[0]?.body };
}

/** One issue of omega's own weekly newsletter, sent: the post Beehiiv was given, and the markdown copy, read as HTML. */
async function issue(config, options = {}) {
  const api = fakeProviderApi();
  const { contentMarkdown } = await runNewsletter(api, { config, sendAt: 'now', ...options });

  return { post: api.beehiivPosts()[0].body, markdown: contentMarkdown, copy: new MarkdownIt().render(contentMarkdown) };
}

/** The mail to the team about an issue of that newsletter. */
async function report(config) {
  const { doc } = recurringNewsletter();
  const { admin } = await ownFirestore({ docs: { 'marketing-campaigns/_utm-report': { ...doc, sendAt: NOW / 1000 - 600 } } });
  const reports = [];
  const mail = async (settings) => { reports.push(settings); return { status: 'sent' }; };

  await withCampaignCron(fakeProviderApi(), { admin, config, mail }, (pass) => pass());

  return mailOf(config, reports[0]);
}

// One of each kind of mail omega makes, and the last two of the utm_ values its links have by default
const MAILS = {
  'an account mail': [(config) => mailOf(config), 'account_welcome', 'transactional'],
  'a receipt': [(config) => mailOf(config, { template: 'order', sender: 'orders', categories: ['order/confirmation'], data: { content: RECEIPT } }), 'order_confirmation', 'transactional'],
  'a plain mail with a sender and no category': [(config) => mailOf(config, { template: 'plain', sender: 'hello', categories: undefined }), 'hello', 'transactional'],
  'a card mail with neither': [(config) => mailOf(config, { categories: undefined }), 'card', 'transactional'],
  'the feedback mail': [(config) => mailOf(config, { template: 'feedback', sender: 'hello', categories: ['engagement/feedback'] }), 'engagement_feedback', 'transactional'],
  'a complete page the brand\'s code hands over': [(config) => mailOf(config, { html: PAGE }), 'account_welcome', 'transactional'],
  'the report to the team': [report, 'marketing_newsletter_report', 'transactional'],
  'a campaign through SendGrid': [async (config) => (await sent(config)).page, 'winter_offer', 'marketing'],
  'a newsletter written by hand': [async (config) => (await sent(config)).post.body_content, 'winter_offer', 'newsletter'],
  'a finished body handed over for Beehiiv': [async (config) => (await sent(config, { contentHtml: PAGE, providers: ['newsletter'] })).post.body_content, 'winter_offer', 'newsletter'],
  'omega\'s weekly newsletter': [async (config) => (await issue(config)).post.body_content, 'acme_newsletter_december_2026', 'newsletter'],
  'the markdown copy of that newsletter': [async (config) => (await issue(config)).copy, 'acme_newsletter_december_2026', 'newsletter'],
};

// A mail of each kind the config names, with these words and the campaign's or the call's own utm_ values
const KINDS = {
  transactional: (config, { message = MESSAGE, ...settings } = {}) => mailOf(config, { ...settings, data: { content: { title: 'Welcome', message } } }),
  campaigns: async (config, { message = MESSAGE, ...settings } = {}) => (await sent(config, { ...settings, data: { content: { title: 'An offer', message } }, providers: ['campaigns'] })).page,
  newsletter: async (config, { message = MESSAGE, ...settings } = {}) => (await sent(config, { ...settings, data: { content: { title: 'An offer', message } }, providers: ['newsletter'] })).post.body_content,
};

/** The utm_ values omega gives by itself, the last two as a mail of that kind has them. */
const defaults = (campaign, content) => ({ utm_source: 'acme', utm_medium: 'email', utm_campaign: campaign, utm_content: content });
const DEFAULTS = {
  transactional: defaults('account_welcome', 'transactional'),
  campaigns: defaults('winter_offer', 'marketing'),
  newsletter: defaults('winter_offer', 'newsletter'),
};

/** The mail's every link to a website has these utm_ values, each once, and no other. */
function assertTagged(html, expected) {
  const links = webLinksOf(html);

  assert.ok(links.length > 0, 'the mail has a link to read');
  for (const { address, utm } of links) assert.deepStrictEqual(utm, expected, address);
}

describe('The utm_ values of every kind of mail', () => {
  for (const [what, [make, campaign, content]] of Object.entries(MAILS)) {
    test(`${what} has the four of omega's own while the brand writes nothing`, async () => {
      assertTagged(await make(configOf()), defaults(campaign, content));
    });

    test(`${what} has the brand's utm_source once the config names one for every mail, and keeps the others`, async () => {
      assertTagged(await make(configOf({ utm: { utm_source: 'Acme Mail' } })), { ...defaults(campaign, content), utm_source: 'acme_mail' });
    });

    test(`${what} has none once the config turns them off for every mail`, async () => {
      assertTagged(await make(configOf({ utm: false })), {});
    });
  }
});

describe('Whose utm_ value a link gets', () => {
  // The first four of the five places a value may come from, in their order. The fifth is omega's own
  const PLACES = ['link', 'call', 'kind', 'all'];

  for (const [kind, make] of Object.entries(KINDS)) {
    test(`the first of the five places that has one wins (${kind})`, async () => {
      for (let first = 0; first <= PLACES.length; first += 1) {
        const [link, call, own, all] = PLACES.map((place, index) => (index >= first ? { utm_source: place } : {}));
        const address = `https://partner.test/offer${link.utm_source ? `?utm_source=${link.utm_source}` : ''}`;
        const html = await make(configOf({ utm: all, [kind]: { utm: own } }), { message: `See [the offer](${address}).`, utm: call });

        assert.deepStrictEqual(linkOf(html, 'the offer').utm, { ...DEFAULTS[kind], utm_source: PLACES[first] || 'acme' });
      }
    });
  }

  test('a value for the newsletter alone is on omega\'s weekly one, its month filled in, and on no receipt', async () => {
    const config = configOf({ newsletter: { utm: { utm_campaign: 'digest_{date.month}' } } });

    assertTagged((await issue(config)).post.body_content, defaults('digest_december', 'newsletter'));
    assertTagged(await MAILS['a receipt'][0](config), defaults('order_confirmation', 'transactional'));
  });

  test('one campaign through both services gets each one\'s own value there', async () => {
    const { page, post } = await sent(configOf({ campaigns: { utm: { utm_source: 'acme_sales' } }, newsletter: { utm: { utm_source: 'acme_news' } } }));

    assertTagged(page, { ...DEFAULTS.campaigns, utm_source: 'acme_sales' });
    assertTagged(post.body_content, { ...DEFAULTS.newsletter, utm_source: 'acme_news' });
  });

  test('a null for one kind leaves it to what every mail has', async () => {
    assertTagged(await KINDS.newsletter(configOf({ utm: { utm_source: 'acme_mail' }, newsletter: { utm: null } })), { ...DEFAULTS.newsletter, utm_source: 'acme_mail' });
  });

  test('a null at one key leaves that value off every link, and the other three on', async () => {
    const { utm_content: _off, ...others } = DEFAULTS.campaigns;

    assertTagged(await KINDS.campaigns(configOf({ utm: { utm_content: null } })), others);
  });

  test('each name in braces a value may hold is filled in, with no brace left and never empty', async () => {
    const filled = {
      'mail.name': 'account_welcome',
      'mail.type': 'transactional',
      'brand.id': 'acme',
      'brand.name': 'acme_tools',
      'date.month': 'december',
      'date.year': '2026',
      'season.name': 'winter',
      'holiday.name': 'christmas',
    };

    for (const [name, value] of Object.entries(filled)) {
      const config = configOf({ utm: { utm_term: `{${name}}` } });
      config.brand.name = 'Acme Tools';

      assertTagged(await mailOf(config), { ...DEFAULTS.transactional, utm_term: value });
    }

    const { UTM_NAMES } = require('../../../dist/vendor/config/utm.js');
    assert.deepStrictEqual(Object.keys(filled).sort(), [...UTM_NAMES].sort(), 'the case knows every name');
  });
});

describe('The utm_ values turned off', () => {
  test('for every mail, a value that stands on a link stays there', async () => {
    for (const [kind, make] of Object.entries(KINDS)) {
      const html = await make(configOf({ utm: false }), { message: 'See [the offer](https://partner.test/offer?id=42&utm_source=partner).' });

      assert.strictEqual(hrefOf(html, 'the offer'), 'https://partner.test/offer?id=42&utm_source=partner', kind);
    }
  });

  for (const off of Object.keys(KINDS)) {
    test(`for ${off} alone, the other two kinds keep theirs`, async () => {
      for (const [kind, make] of Object.entries(KINDS)) {
        assertTagged(await make(configOf({ [off]: { utm: false } })), kind === off ? {} : DEFAULTS[kind]);
      }
    });
  }

  test('for every mail and on again for campaigns, a campaign has omega\'s own and a receipt has none', async () => {
    const config = configOf({ utm: false, campaigns: { utm: { enabled: true } } });

    assertTagged(await KINDS.campaigns(config), DEFAULTS.campaigns);
    assertTagged(await MAILS['a receipt'][0](config), {});
  });

  test('by one call, each address in that mail is the one it was given, a signed one too', async () => {
    const signed = 'https://files.test/report.pdf?Expires=1800000000&Signature=a%2Bb%2Fc%3D~d&Key-Pair-Id=K1';
    const page = `<html><body><a href="${signed.replaceAll('&', '&amp;')}">the report</a></body></html>`;
    const drawn = await mailOf(configOf(), { utm: false, data: { content: { title: 'Your report', message: `Read [the report](${signed}).`, button: { text: 'Open it', url: signed } } } });

    for (const words of ['the report', 'Open it']) assert.strictEqual(hrefOf(drawn, words), signed, words);
    assertTagged(drawn, {});
    assert.strictEqual(await mailOf(configOf(), { utm: false, html: page }), page);
    assert.strictEqual(hrefOf(await KINDS.campaigns(configOf(), { utm: false, message: `Read [the report](${signed}).` }), 'the report'), signed);
  });
});

describe('A post at Beehiiv, which can add utm_ values of its own', () => {
  test('is told not to while omega\'s are on its links, and nothing about it while they are off', async () => {
    for (const [written, said] of [[{}, false], [{ newsletter: { utm: false } }, undefined], [{ utm: false }, undefined]]) {
      const config = configOf(written);
      const posts = {
        'one written by hand': (await sent(config)).post,
        'a finished body': (await sent(config, { contentHtml: PAGE, providers: ['newsletter'] })).post,
        'omega\'s weekly one': (await issue(config)).post,
      };

      for (const [what, post] of Object.entries(posts)) {
        assert.strictEqual(post.utm_params_enabled, said, `${what}: ${JSON.stringify(written)}`);
        assert.strictEqual('utm_params_enabled' in post, said !== undefined, `${what}: ${JSON.stringify(written)}`);
      }
    }
  });
});

describe('The markdown copy of a newsletter', () => {
  test('has the values on its every link, an address with brackets in it whole, and no picture\'s address is touched', async () => {
    const banner = 'https://partner.test/banner_(wide).png?size=600&crop=1';
    const { markdown, copy } = await issue(configOf(), {
      settings: { sponsorships: [{ headline: 'Partner ships faster', body: 'Tools busy teams trust.', image: banner, url: 'https://partner.test/offer_(spring)?id=42&lang=en', ctaLabel: 'Try it', position: 'top' }] },
      answers: { structure: { ...STRUCTURE, intro: `Two plans moved: [monthly](${PLANS}_(new)?frequency=monthly&seats=2) and [yearly](${PLANS}#yearly).` } },
    });
    const pictures = [...copy.matchAll(/<img src="([^"]*)"/g)].map(([, src]) => src.replaceAll('&amp;', '&'));

    assertTagged(copy, defaults('acme_newsletter_december_2026', 'newsletter'));
    assert.deepStrictEqual(webLinksOf(copy).map(({ address, values }) => ({ address, values })), [
      { address: `${PLANS}_(new)`, values: { frequency: 'monthly', seats: '2' } },
      { address: PLANS, values: {} },
      // The sponsor's picture and its label, both to the sponsor
      { address: 'https://partner.test/offer_(spring)', values: { id: '42', lang: 'en' } },
      { address: 'https://partner.test/offer_(spring)', values: { id: '42', lang: 'en' } },
      { address: 'https://acme.test/', values: {} },
    ], markdown);
    assert.strictEqual(new URL(hrefOf(copy, 'yearly')).hash, '#yearly');
    assert.strictEqual(pictures.length, 2, markdown);
    assert.strictEqual(pictures[0], banner);
    for (const picture of pictures) assert.ok(!picture.includes('utm_'), picture);
  });
});

describe('A link that holds a mark Beehiiv fills in for each reader', () => {
  const POLL = 'https://acme.test/poll?reader={{subscriber_id}}';

  test('arrives as it was given in a finished body', async () => {
    const { post } = await sent(configOf(), { contentHtml: `<p>Answer <a href="${POLL}">the poll</a>.</p>`, providers: ['newsletter'] });

    assert.strictEqual(hrefOf(post.body_content, 'the poll'), POLL);
  });

  test('arrives as it was given in the markdown copy of a newsletter', async () => {
    const { markdown } = await issue(configOf(), { answers: { structure: { ...STRUCTURE, intro: `Answer [the poll](${POLL}).` } } });

    assert.ok(markdown.includes(`[the poll](${POLL})`), markdown);
  });
});

describe('The utm_ values of omega\'s built-in campaigns', () => {
  /** One run of the campaign job over the free users' sale, due, its stored settings under `extra`; the campaigns stored after it, and the page SendGrid was given. */
  async function saleRun(extra) {
    const api = fakeProviderApi({ sendgridSegments: SALE_SEGMENTS });
    const { utm: _utm, ...settings } = SALE.doc.settings;
    const own = await ownFirestore({ docs: { [`marketing-campaigns/${SALE.id}`]: { ...SALE.doc, settings: { ...settings, ...extra }, sendAt: NOW / 1000 - 600 } } });

    await withCampaignCron(api, { admin: own.admin, config: configOf() }, (pass) => pass());

    const campaigns = Object.fromEntries([...await own.all()].map(([docPath, doc]) => [docPath.replace('marketing-campaigns/', ''), doc]));

    return { campaigns, page: api.singleSends()[0].body.email_config.html_content };
  }

  test('a newly made one stores none, so the config reaches its links', async () => {
    const { campaigns, page } = await saleRun();
    const made = recurringCampaigns().map(({ id }) => id).filter((id) => id !== SALE.id);

    for (const id of made) assert.strictEqual('utm' in campaigns[id].settings, false, id);
    assertTagged(page, defaults('christmas_sale_free_users', 'marketing'));
  });

  test('one that is stored with values keeps them, and they are on its links', async () => {
    const utm = { utm_campaign: '{holiday.name}_sale', utm_content: 'free_users' };
    const { campaigns, page } = await saleRun({ utm });

    assert.deepStrictEqual(campaigns[SALE.id].settings.utm, utm);
    assertTagged(page, defaults('christmas_sale', 'free_users'));
  });
});
