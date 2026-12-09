/**
 * Email identity test: every company identity in outbound email comes from
 * config, a missing one fails LOUDLY, and a signoff names no one the caller did not.
 *
 * The framework used to ship its author's name, headshot, personal links and the
 * parent company's wordmark/BCC addresses as hardcoded fallbacks, so any brand that
 * had not configured its own identity silently mailed its users as someone else.
 * These checks pin the replacement: config-driven, or a thrown error — never a
 * substituted identity.
 *
 * Plain-node unit test (no emulator, no network).
 */
const prepare = require('../../dist/omega/libraries/email/prepare.js');

const { resolveSignoff } = prepare;
const { footer } = require('../../dist/omega/libraries/email/generators/lib/templates/base.js');
const feedbackTemplate = require('../../dist/omega/libraries/email/generators/lib/templates/feedback.js');
const assert = require('node:assert/strict');
const { describe, test, applyEnv } = require('@omega.js/backend/test');

// A transactional build signs its unsubscribe link, so the file needs a key.
applyEnv({ UNSUBSCRIBE_HMAC_KEY: process.env.UNSUBSCRIBE_HMAC_KEY || 'test-key' });

// The identity the framework used to hardcode. Nothing may ever emit these again.
const FRAMEWORK_IDENTITY = /Ian Wiedenman|ianwiedenman|ianwieds|ITW Creative Works|itwcreativeworks/i;

const BRAND = {
  name: 'Acme',
  url: 'https://acme.example',
  contact: { email: 'support@acme.example' },
  images: {},
};

// The RESOLVED company (#677): the loader fills it from `company: { id }`, and
// a brand with no company resolves to its own name, so the footer never
// carries a fallback of its own.
const COMPANY = { id: 'acme-holdings', name: 'Acme Holdings Inc', url: 'https://acmeholdings.example', images: { wordmark: 'https://acme.example/holdings-wordmark.png' } };

// The audit-BCC checks go through the REAL transactional build — a resolver-only test
// would still pass if build() stopped reading the config. Each build runs once and is
// shared by its assertions.
function buildWith(brand, settings) {

  const Transactional = require('../../dist/omega/libraries/email/transactional/index.js');
  const omega = {
    config: {
      brand: { id: 'acme', url: 'https://acme.example', images: {}, ...brand },
      company: structuredClone(COMPANY),
      // The account's unsubscribe group ids (#649) — every send resolves one from config
      marketing: { campaigns: { providers: { sendgrid: { groups: { orders: 900001, hello: 900002, account: 900003, marketing: 900004, security: 900005, newsletter: 900006, internal: 900007 } } } } },
    },
    project: { websiteUrl: 'https://acme.example' },
    firebase: { admin: {} },
  };
  const ctx = { omega, log: () => {}, error: () => {} };

  return new Transactional(ctx).build({
    to: 'user@acme.example',
    subject: 'Hi',
    template: 'card',
    copy: true,
    ...settings,
  });
}

let configuredBuild;
const buildConfigured = () => (configuredBuild = configuredBuild || buildWith({
  ...BRAND,
  contact: {
    ...BRAND.contact,
    carbonCopy: [
      { email: 'audit@acme.example', name: 'Acme Audit' },
      { email: 'archive@acme.example' },
    ],
  },
}));

let unconfiguredBuild;
const buildUnconfigured = () => (unconfiguredBuild = unconfiguredBuild || buildWith(BRAND));

let malformedBuild;
const buildMalformed = () => (malformedBuild = malformedBuild || buildWith({
  ...BRAND,
  contact: { ...BRAND.contact, carbonCopy: [{ name: 'No Address' }] },
}).catch((error) => error));

describe('Email identity (signoff, company, audit BCCs come from config)', () => {
  // ---------- Signoff: the caller's, or the team ----------
  test('an explicit caller signoff passes through as given', () => {
    const out = resolveSignoff({ type: 'personal', name: 'Sam Smith, CTO' });

    assert.strictEqual(out.type, 'personal');
    assert.strictEqual(out.name, 'Sam Smith, CTO');
    // Nothing the caller left out is filled in from anywhere
    assert.ok([out.image, out.url, out.urlText].every((value) => value == null), `filled a field the caller left out: ${JSON.stringify(out)}`);
  });

  test('no signoff is the team default', () => {
    for (const out of [resolveSignoff(), resolveSignoff({})]) {
      assert.strictEqual(out.type, 'team');
      assert.strictEqual(out.name, undefined);
    }
  });

  test('the team default never carries the framework identity', () => {
    const out = resolveSignoff();

    assert.ok(!FRAMEWORK_IDENTITY.test(JSON.stringify(out)), `team signoff leaked an identity: ${JSON.stringify(out)}`);
  });

  test('resolvePerson is not exported: no person is resolved from config', () => {
    assert.strictEqual('resolvePerson' in prepare, false, 'prepare.js still exports resolvePerson');
  });

  // ---------- Footer: company identity ----------
  test('footer renders the resolved company name + wordmark', () => {
    const out = footer(BRAND, {}, COMPANY);

    assert.ok(out.includes('Acme Holdings Inc'), `company name missing: ${out}`);
    assert.ok(out.includes('https://acme.example/holdings-wordmark.png'), 'company wordmark missing');
    assert.ok(!FRAMEWORK_IDENTITY.test(out), 'footer leaked the framework identity');
  });

  test('footer falls back to brand.name when the company resolved nothing', () => {
    const out = footer({ name: 'Acme', url: 'https://acme.example' }, {}, {});

    assert.ok(out.includes('&copy;') && out.includes('Acme'), `copyright name missing: ${out}`);
    assert.ok(!FRAMEWORK_IDENTITY.test(out), 'footer leaked the framework identity');
  });

  test('footer omits the wordmark entirely when unconfigured', () => {
    const out = footer({ name: 'Acme', url: 'https://acme.example' }, {}, {});

    assert.ok(!out.includes('<mj-image'), `rendered a wordmark with nothing configured: ${out}`);
  });

  // ---------- Feedback template: no third-party asset host ----------
  test('feedback template fetches no image from the framework CDN', () => {
    const out = feedbackTemplate.build({
      data: { brand: BRAND, email: { subject: 'Hi' } },
      theme: {},
    });

    assert.ok(!FRAMEWORK_IDENTITY.test(out), 'feedback template leaked the framework identity');
    assert.ok(!/<img/.test(out), `feedback template still loads a hosted image: ${out}`);
  });

  test('feedback template still renders all four rating faces', () => {
    const out = feedbackTemplate.build({
      data: { brand: BRAND, email: { subject: 'Hi' } },
      theme: {},
    });

    // The glyphs that replaced the hosted PNGs: dislike/neutral/like/love.
    for (const face of ['&#128542;', '&#128528;', '&#128578;', '&#128525;']) {
      assert.ok(out.includes(face), `missing rating face ${face}`);
    }

    for (const rating of ['dislike', 'neutral', 'like', 'love']) {
      assert.ok(out.includes(`rating=${rating}`), `missing rating link for ${rating}`);
    }
  });

  // ---------- Integration: audit BCCs come from config, through the real build ----------
  test('built email: audit BCCs come from brand.contact.carbonCopy', async () => {
    const configured = await buildConfigured();
    const emails = configured.bcc.map((entry) => entry.email);

    assert.deepStrictEqual(emails, ['audit@acme.example', 'archive@acme.example']);
    assert.strictEqual(configured.bcc[0].name, 'Acme Audit');
    // A nameless entry falls back to the company name, not a framework one.
    assert.strictEqual(configured.bcc[1].name, 'Acme Holdings Inc');
  });

  test('built email: no carbonCopy config means NO bcc — never the framework addresses', async () => {
    const unconfigured = await buildUnconfigured();

    assert.deepStrictEqual(unconfigured.bcc, [], `unexpected bcc: ${JSON.stringify(unconfigured.bcc)}`);
    assert.ok(!FRAMEWORK_IDENTITY.test(JSON.stringify(unconfigured)), 'built email leaked the framework identity');
  });

  test('built email: copy: true still carbon-copies the brand itself (unchanged)', async () => {
    const unconfigured = await buildUnconfigured();

    assert.strictEqual(unconfigured.cc[0].email, 'support@acme.example');
  });

  test('built email: a carbonCopy entry with no email fails loudly', async () => {
    const malformed = await buildMalformed();

    assert.ok(malformed instanceof Error, 'expected a throw');
    assert.strictEqual(malformed.code, 400);
    assert.ok(/carbonCopy/.test(malformed.message), `unhelpful message: ${malformed.message}`);
  });
});
