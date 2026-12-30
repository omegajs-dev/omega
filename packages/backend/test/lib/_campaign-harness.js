/**
 * The campaign send path, run for real on a real instance, against a fake of the
 * clouds it calls: SendGrid, Beehiiv, the parent's newsletter sources and GitHub.
 *
 * The fake stands at `globalThis.fetch`, which every provider's request and Octokit
 * reach per call. It answers only the endpoints a send reaches and throws on anything
 * else, so no call leaves the machine but to the GitHub a live case hands it. The two that
 * speak over no fetch, the AI and the report's mail, are replaced on the ctx.
 * `_`-prefixed: a helper, never a suite.
 */
const assert = require('node:assert/strict');
const sharp = require('sharp');
// The process's ONE instance: a provider reads the brand's config off it, so it is the one booted here
const instance = require('../../dist/omega/index.js');
const { loadHandler } = require('../../dist/omega/libraries/load-handler.js');
const campaignCron = loadHandler(require.resolve('../../dist/omega/events/cron/frequent/marketing-campaigns.js'));
const { SENDERS, senderFrom } = require('../../dist/omega/libraries/email/constants.js');
const { PROVIDER_MODULES } = require('../../dist/omega/libraries/email/providers/index.js');
const { recurringCampaigns } = require('../../dist/omega/libraries/email/recurring-campaigns.js');
const newsletterGenerator = require('../../dist/omega/libraries/email/generators/newsletter.js');
const { readCodes } = require('../../dist/vendor/devkit/read-codes.js');
const { ownOmega, ownContext } = require('./_own-omega.js');
const { ownFirestore } = require('./_own-firestore.js');
const { githubDouble } = require('./_cms-target-harness.js');

const BRAND = {
  id: 'acme',
  name: 'Acme',
  url: 'https://acme.test',
  contact: { email: 'support@acme.test' },
  images: {},
};

const GROUPS = { orders: 1, hello: 2, account: 3, marketing: 4, security: 5, newsletter: 6, internal: 7 };
const PUBLICATION_ID = 'pub_acme';

// One page of a publication's subscriptions
const SUBSCRIPTIONS = /api\.beehiiv\.com\/v2\/publications\/[^/]+\/subscriptions\?/;

// One page of the account's campaigns whose name holds a word
const SINGLE_SEND_SEARCH = /api\.sendgrid\.com\/v3\/marketing\/singlesends\/search(?:\?|$)/;

// The address contacts are handed to SendGrid at
const CONTACTS = /api\.sendgrid\.com\/v3\/marketing\/contacts$/;

/**
 * The brand config every case starts from: both roles on, each provider configured, and omega's own campaigns on in both.
 * @param {object} [own] - What another brand has of its own, each key replacing BRAND's whole
 */
function brandConfig(own) {
  const brand = { ...structuredClone(BRAND), ...own };

  return {
    brand,
    // Its own parent, as a brand naming no company resolves
    company: { id: null, name: brand.name, url: brand.url, images: {} },
    marketing: {
      campaigns: { enabled: true, recurring: { enabled: true }, providers: { sendgrid: { listId: 'lst_acme', groups: { ...GROUPS } } } },
      newsletter: { enabled: true, recurring: { enabled: true }, providers: { beehiiv: { publicationId: PUBLICATION_ID } }, content: { template: 'clean', categories: ['platforms'], tone: 'direct' } },
      prune: { enabled: true },
    },
  };
}

/**
 * A brand's verified senders in the account: one per SENDERS row, at the contact-email
 * domain, built by the backend's own `senderFrom`.
 */
function rowSenders({ name, contact } = BRAND) {
  const domain = contact.email.split('@')[1];

  return Object.keys(SENDERS).map((key, index) => ({
    id: 9 + index,
    from_email: senderFrom(key, { brandName: name, domain }).email,
    verified: true,
  }));
}

/** The recurring newsletter campaign, `{ id, doc, enforced }`, from the email library's one definition. */
function recurringNewsletter() {
  return recurringCampaigns().find((campaign) => campaign.id === '_recurring-newsletter');
}

// The free users' sale, one of omega's own campaigns, `{ id, doc, enforced }`, and the two groups of the
// account it names, as fakeProviderApi() lists them
const SALE = recurringCampaigns().find(({ id }) => id === '_recurring-sale-free');
const SALE_SEGMENTS = Object.fromEntries([...SALE.doc.settings.segments, ...SALE.doc.settings.excludeSegments].map((name) => [
  name,
  { id: `sg_${name}`, query: `SELECT c.contact_id, c.updated_at FROM contact_data as c WHERE "group" = '${name}'` },
]));

// The one source the parent has for a newsletter, as its server answers it.
const PARENT_SOURCE = {
  id: 'src_1',
  title: 'Platforms tighten identity checks',
  subject: 'Platforms tighten identity checks',
  url: 'https://news.test/identity',
  content: 'Three platforms now verify business identity.',
  ai: { headline: 'Platforms tighten identity checks', summary: 'Three platforms now verify business identity.', takeaways: ['Document attribution'] },
};

const PARENT_SOURCES = /^https:\/\/api\.acme\.test\/newsletter-sources\?/;

const listed = (...names) => Object.fromEntries(names.map((name) => [name, null]));

// The fields of a post, as https://developers.beehiiv.com/api-reference/posts/create lists them.
// Read that page to change one, never the code that sends it; null is a field whose inside is not checked.
const POST_AUDIENCE = listed('tier_ids', 'include_segment_ids', 'exclude_segment_ids');
const POST_FIELDS = {
  ...listed(
    'title', 'subtitle', 'blocks', 'body_content', 'post_template_id', 'thumbnail_image_url', 'content_tags', 'custom_fields',
    'status', 'scheduled_at', 'override_scheduled_at', 'newsletter_list_id', 'guest_author_ids', 'team_author_ids',
    'custom_link_tracking_enabled', 'email_capture_type_override', 'social_share', 'headers', 'header_custom_css',
    'reusable_header_block_id', 'reusable_footer_block_id', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_params_enabled',
  ),
  recipients: { web: POST_AUDIENCE, email: POST_AUDIENCE },
  email_settings: listed(
    'from_address', 'reply_to_address', 'sender_name', 'custom_live_url', 'email_subject_line', 'email_preview_text',
    'display_title_in_email', 'display_byline_in_email', 'display_subtitle_in_email', 'email_header_engagement_buttons', 'email_header_social_share',
  ),
  web_settings: listed('slug', 'hide_from_feed', 'display_title_on_web', 'display_subtitle_on_web', 'display_thumbnail_on_web', 'paywall_id', 'paywall_break_price_id'),
  seo_settings: listed('default_title', 'default_description', 'og_title', 'og_description', 'twitter_title', 'twitter_description'),
};

/** The path of each field in `post` that Beehiiv's page does not list. */
function unlistedFields(post, fields = POST_FIELDS, parent = '') {
  return Object.entries(post).flatMap(([name, value]) => {
    if (!Object.hasOwn(fields, name)) return [`${parent}${name}`];

    return fields[name] && value ? unlistedFields(value, fields[name], `${parent}${name}.`) : [];
  });
}

/**
 * A fake of the clouds a campaign reaches. `sendgridSegments` is the account's
 * segment list, `{ key: { id, query } }` (a null query is a segment with no
 * query_dsl), `singleSends` its campaigns, `{ name: id }`, and `beehiivSegments`
 * the publication's, `{ key: id }`. A null list is a listing outage, a 503, and a
 * deleted entry is listed no more. `verifiedSenders` is the account's sender list, the row-built one
 * unless given, and `contactRefusal` its words, a 400, to a contact it is handed, taken without them.
 * `subscriptionPage(n)` answers the nth page of the publication's subscriptions. A post with a field
 * Beehiiv's page does not list is refused, a 400, and has no `response` in `beehiivPosts()`. Each
 * listing of the parent's sources has a new url, so a newsletter run twice has one to write from both
 * times. `github` is a githubDouble() unless given: a live case hands in inPlaceOf()'s (_live-repo.js).
 */
function fakeProviderApi({
  sendgridSegments = {},
  singleSends = {},
  beehiivSegments = {},
  verifiedSenders = rowSenders(),
  contactRefusal,
  subscriptionPage = () => { throw new Error('fake provider API: this publication lists no subscriptions'); },
  github = githubDouble(),
} = {}) {
  const calls = [];
  let nextId = 0;

  // What each listing of the account still holds
  let segments = sendgridSegments;
  let campaigns = singleSends;
  const without = (list, id) => Object.fromEntries(Object.entries(list).filter(([, entry]) => (entry.id ?? entry) !== id));

  const sendgridById = Object.fromEntries(Object.entries(sendgridSegments || {}).map(([name, segment]) => [segment.id, { name, ...segment }]));

  const listing = (list, url, answer) => (list
    ? answer(Object.entries(list))
    : new Response(`503 Service Unavailable: ${url}`, { status: 503 }));

  const routes = [
    ['GET', /api\.sendgrid\.com\/v3\/marketing\/segments\/2\.0$/, (url) => listing(segments, url, (entries) => ({
      results: entries.map(([name, segment]) => ({ id: segment.id, name })),
    }))],
    ['GET', /api\.sendgrid\.com\/v3\/marketing\/segments\/2\.0\/([^/?]+)$/, (url, match) => {
      const segment = sendgridById[match[1]];

      if (!segment) {
        return new Response(`404 Not Found: ${url}`, { status: 404 });
      }

      return { id: segment.id, name: segment.name, ...(segment.query ? { query_dsl: segment.query } : {}) };
    }],
    ['POST', /api\.sendgrid\.com\/v3\/marketing\/segments\/2\.0$/, () => ({ id: `seg_temp_${++nextId}` })],
    ['DELETE', /api\.sendgrid\.com\/v3\/marketing\/segments\/2\.0\/([^/?]+)$/, (url, match) => { segments = without(segments, match[1]); return {}; }],
    ['PUT', CONTACTS, () => (contactRefusal
      ? Response.json({ errors: [{ message: contactRefusal }] }, { status: 400 })
      : { job_id: `job_${++nextId}` })],
    ['GET', /api\.sendgrid\.com\/v3\/verified_senders/, () => ({ results: structuredClone(verifiedSenders) })],
    ['POST', /api\.sendgrid\.com\/v3\/marketing\/singlesends$/, () => ({ id: `ss_${++nextId}` })],
    ['PUT', /api\.sendgrid\.com\/v3\/marketing\/singlesends\/[^/]+\/schedule$/, () => ({ send_at: 'now', status: 'scheduled' })],
    // Any campaign with the word in its name, one to a page, so a caller that reads the first page alone misses the rest
    ['POST', SINGLE_SEND_SEARCH, (url, match, { body }) => listing(campaigns, url, (entries) => {
      const found = entries.filter(([name]) => name.includes(body.name));
      const page = Number(new URL(url).searchParams.get('page_token'));

      return {
        result: found.slice(page, page + 1).map(([name, id]) => ({ id, name })),
        _metadata: page + 1 < found.length ? { next: `https://api.sendgrid.com/v3/marketing/singlesends/search?page_token=${page + 1}` } : {},
      };
    })],
    ['DELETE', /api\.sendgrid\.com\/v3\/marketing\/singlesends\/([^/?]+)$/, (url, match) => { campaigns = without(campaigns, match[1]); return {}; }],
    ['GET', /api\.beehiiv\.com\/v2\/publications\/[^/]+\/segments/, (url) => listing(beehiivSegments, url, (entries) => ({
      data: entries.map(([name, id]) => ({ id, name })),
    }))],
    ['GET', SUBSCRIPTIONS, () => subscriptionPage(to('GET', SUBSCRIPTIONS).length)],
    ['POST', /api\.beehiiv\.com\/v2\/publications\/[^/]+\/posts$/, (url, match, { body }) => {
      const unlisted = unlistedFields(body);

      if (unlisted.length === 0) return { data: { id: `post_${++nextId}` } };

      return Response.json({ status: 400, statusText: 'Bad Request', errors: [{ message: `Beehiiv lists no such field: ${unlisted.join(', ')}`, code: 'UNLISTED_FIELD' }] }, { status: 400 });
    }],
    ['GET', PARENT_SOURCES, () => ({ sources: [{ ...PARENT_SOURCE, url: `${PARENT_SOURCE.url}?listing=${++nextId}` }] })],
  ];

  const fetch = async (address, init = {}) => {
    const target = new URL(address);

    if (target.hostname === 'api.github.com') return github.fetch(address, init);

    // wonderful-fetch's own cache breaker
    target.searchParams.delete('cb');

    const url = target.toString();
    const method = String(init.method || 'GET').toUpperCase();
    const call = { method, url, body: init.body ? JSON.parse(init.body) : undefined };

    calls.push(call);

    for (const [routeMethod, pattern, answer] of routes) {
      const match = method === routeMethod && url.match(pattern);

      if (match) {
        const answered = answer(url, match, call);

        if (answered instanceof Response) return answered;

        call.response = answered;
        return Response.json(answered);
      }
    }

    throw new Error(`fake provider API: unexpected ${method} ${url}`);
  };

  const to = (method, pattern) => calls.filter((call) => call.method === method && pattern.test(call.url));

  return {
    fetch,
    calls,
    aiCalls: [],
    segmentListings: () => [
      ...to('GET', /api\.sendgrid\.com\/v3\/marketing\/segments\/2\.0$/),
      ...to('GET', /api\.beehiiv\.com\/v2\/publications\/[^/]+\/segments/),
    ],
    singleSends: () => to('POST', /api\.sendgrid\.com\/v3\/marketing\/singlesends$/),
    tempSegments: () => to('POST', /api\.sendgrid\.com\/v3\/marketing\/segments\/2\.0$/),
    contacts: () => to('PUT', CONTACTS),
    subscriptionListings: () => to('GET', SUBSCRIPTIONS),
    beehiivPosts: () => to('POST', /api\.beehiiv\.com\/v2\/publications\/[^/]+\/posts$/),
    githubCalls: () => github.calls,
  };
}

// The keys a send needs. A suite that sends puts them in its process once, at its top.
const PROVIDER_KEYS = {
  SENDGRID_API_KEY: 'sg-test-key',
  BEEHIIV_API_KEY: 'bh-test-key',
  UNSUBSCRIBE_HMAC_KEY: 'test-hmac-key',
  GH_TOKEN: 'gh-test-token',
};

/** A provider's module as a new process loads it: none of the account's ids it keeps for life looked up yet. */
function freshProvider(id) {
  const file = require.resolve(`../../dist/omega/libraries/email/providers/${id}.js`);
  const loaded = require.cache[file];

  delete require.cache[file];

  try {
    return require(file);
  } finally {
    require.cache[file] = loaded;
  }
}

/**
 * Run `fn()` with the fake standing at the network, in a suite whose process holds
 * PROVIDER_KEYS. The providers are fresh for the call, since each fake is another account.
 */
async function withProviderApi(api, fn) {
  const realFetch = globalThis.fetch;
  const realProviders = { ...PROVIDER_MODULES };

  globalThis.fetch = api.fetch;
  Object.keys(PROVIDER_MODULES).forEach((id) => { PROVIDER_MODULES[id] = freshProvider(id); });

  try {
    return await fn();
  } finally {
    globalThis.fetch = realFetch;
    Object.assign(PROVIDER_MODULES, realProviders);
  }
}

// A run whose sends go out: neither a testing one, which captures them, nor production
const SENDING = { OMEGA_ENVIRONMENT: 'development', GCLOUD_PROJECT: undefined };

/**
 * The real ctx a send runs on: the process's instance booted on the brand config and the
 * case's own `admin` (_own-firestore.js; a send alone reads none).
 * @param {object} [options]
 * @param {object} [options.admin] - The case's own firebase-admin
 * @param {object} [options.config] - Replaces the brand config
 * @param {object} [options.env] - Vars on the instance's own env (default: a run whose sends go out)
 * @param {function(object): Promise<object>} [options.mail] - Answers the transactional mail, SendGrid's own client
 * @returns {{ ctx: object, calls: object[], logs: string[] }} ownContext's three
 */
function campaignCtx({ admin, config = brandConfig(), env = SENDING, mail } = {}) {
  const context = ownContext(ownOmega({ instance, admin, config, env }));

  if (mail) context.ctx.email.send = mail;

  return context;
}

/** A plain campaign that goes out now, `extra` over its settings. */
function campaign(extra) {
  return {
    name: '[TEST] Audience',
    subject: 'Audience',
    template: 'card',
    data: { content: { title: 'Audience', message: 'A body for the audience.' } },
    sendAt: 'now',
    ...extra,
  };
}

/** Send once, on a run whose sends go out unless `env` says another; answer the throw, or the per-role result. */
async function attempt(api, settings, { config = brandConfig(), env } = {}) {
  return withProviderApi(api, async () => {
    const { ctx } = campaignCtx({ config, env });

    try {
      return { result: await ctx.email.sendCampaign(settings) };
    } catch (error) {
      return { thrown: error };
    }
  });
}

/**
 * The campaign failed: a throw, or every requested role (every answered one
 * when `roles` is null) answered a failure. Answers the failures to read.
 */
function failures({ thrown, result }, roles) {
  if (thrown) {
    return [{ error: thrown.message, code: thrown.code }];
  }

  const answered = (roles || Object.keys(result || {})).map((role) => result?.[role]);

  assert.ok(answered.length > 0 && answered.every((entry) => entry && entry.success === false), `every requested role must fail, got ${JSON.stringify(result)}`);

  return answered;
}

/** That the campaign failed as failures() says, each failure a coded 400 that names `key`. */
function expectFailureNames(outcome, roles, key) {
  for (const failure of failures(outcome, roles)) {
    assert.ok(String(failure.error).includes(key), `the failure names the key ${key}, got ${failure.error}`);
    assert.strictEqual(failure.code, 400, `a permanent fault is a coded 400, got ${failure.code}`);
  }
}

const NEWSLETTER_FIXTURE = require('../fixtures/email/clean.json');

/**
 * Stand in for the paid AI on `ctx`: a fit score for the source, the newsletter's structure and a png for each image.
 * @param {object} ctx - The run's ctx
 * @param {{ structure?: object, color?: string, refusal?: Error, harmful?: string }} [answers] - The structure, the clean fixture unless given, what each image is filled with, what every request but an image's ends in, and the word that makes a text harmful, no text being harmful without one
 * @param {string[]} [asked] - Takes the name of each request
 */
function standInAi(ctx, { structure = NEWSLETTER_FIXTURE, color = '#ffffff', refusal, harmful } = {}, asked = []) {
  ctx.ai.isHarmful = async (text) => Boolean(harmful) && text.includes(harmful);
  ctx.ai.request = async (request) => {
    asked.push('ai.request');

    if (refusal) throw refusal;

    return {
      content: (request.schema?.required || []).includes('scores')
        ? { scores: [{ id: PARENT_SOURCE.id, fit: 9, reason: 'on brand' }] }
        : structuredClone(structure),
    };
  };
  ctx.ai.image = async () => {
    asked.push('ai.image');

    return { png: await sharp({ create: { width: 1, height: 1, channels: 3, background: color } }).png().toBuffer() };
  };
}

// The campaign a run of runNewsletter() is, which names the folder its files are uploaded to
const NEWSLETTER_CAMPAIGN_ID = 'campaign_1';

/**
 * One run of the real newsletter generator on the recurring newsletter's settings, over a Firestore of
 * the case's own, then the cron's send of what it made when `sendAt` says when.
 * @param {object} api - A fakeProviderApi()
 * @param {object} [options]
 * @param {object} [options.config] - Replaces the brand config; `options.settings` goes over the recurring newsletter's own
 * @param {object} [options.on] - The instance's own env (default: a run whose sends go out)
 * @param {object} [options.env] - The generator's `env` option; `options.publishArticle` is its own of that name
 * @param {string|number} [options.sendAt] - When the campaign sends; nothing is sent without it
 * @param {object} [options.answers] - standInAi's
 * @returns {Promise<object|null>} What the generator returned
 */
async function runNewsletter(api, { config, settings, on, env, publishArticle, sendAt, answers } = {}) {
  const { admin } = await ownFirestore();

  return withProviderApi(api, async () => {
    const { ctx } = campaignCtx({ admin, config, env: on });

    standInAi(ctx, answers);

    const generated = await newsletterGenerator.generate(ctx.omega, ctx, { ...structuredClone(recurringNewsletter().doc.settings), ...settings }, { campaignId: NEWSLETTER_CAMPAIGN_ID, publishArticle, env });

    if (generated && sendAt) await ctx.email.sendCampaign({ ...generated, sendAt });

    return generated;
  });
}

/**
 * Run `fn(pass, logs)`, where `pass()` is one run of the real frequent campaigns
 * cron on a campaignCtx of `options`, the AI alone stood in for: it gives `options.answers`, its calls named in `api.aiCalls`.
 */
function withCampaignCron(api, options, fn) {
  return withProviderApi(api, () => {
    const { ctx, logs } = campaignCtx(options);

    standInAi(ctx, options.answers, api.aiCalls);

    return fn(() => campaignCron({ ctx, omega: ctx.omega }), logs);
  });
}

/**
 * Run with the clock pinned to the UTC 1st of the CURRENT month: the prune cron
 * acts on that day alone, so a case on any other day would return before
 * reaching what it asserts. The current month keeps relative ages honest.
 */
async function onPruneDay(run) {
  const RealDate = Date;
  const today = new RealDate();
  const frozen = RealDate.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1, 12, 0, 0);

  class FrozenDate extends RealDate {
    constructor(...args) {
      super(...(args.length ? args : [frozen]));
    }

    static now() {
      return frozen;
    }
  }

  global.Date = FrozenDate;

  try {
    return await run();
  } finally {
    global.Date = RealDate;
  }
}

/** A send's visible text: tags dropped, entities decoded, whitespace collapsed. */
function visibleText(html) {
  const shown = String(html)
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ');

  return readCodes(shown).replace(/\s+/g, ' ');
}

module.exports = {
  BRAND,
  brandConfig,
  rowSenders,
  recurringNewsletter,
  SALE,
  SALE_SEGMENTS,
  fakeProviderApi,
  PROVIDER_KEYS,
  withProviderApi,
  SENDING,
  campaignCtx,
  campaign,
  attempt,
  failures,
  expectFailureNames,
  NEWSLETTER_FIXTURE,
  NEWSLETTER_CAMPAIGN_ID,
  runNewsletter,
  withCampaignCron,
  onPruneDay,
  visibleText,
};
