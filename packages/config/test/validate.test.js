/**
 * Unit tests for @omega.js/config's validate module — schema validation
 * (shared + per-target refinements), the `runSchema` primitive, and error
 * formatting. (File discovery + the full resolution chain are covered by
 * load.test.js.)
 */
const { describe, test, expect } = require('@omega.js/devkit/test');

const {
  validateConfig,
  runSchema,
  formatErrors,
  schemaDefaults,
  missingDefaults,
  TARGETS,
  AMO_CATEGORIES,
} = require('../src/index.js');

// ─── validateConfig: shared schema ───

const VALID = { brand: { id: 'sandbox-brand', name: 'Sandbox Brand' } };


// ─── the schema is STRICT: an undeclared path fails the load ───

const UNDECLARED = 'is not a key the schema declares. Remove it, or if it is a legacy key run `npx omega migrate` at the brand root (report) and `--execute` to convert (docs/shared/config.md → Validation)';

// ─── a declared list: the strict check walks each item ───

// A brand root carrying `source` as its config/omega.json5, loaded the real way
function loadStaged(source) {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { loadConfig } = require('../src/load.js');

  const previous = process.env.OMEGA_HOME;
  process.env.OMEGA_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-config-home-'));

  try {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-config-brand-'));
    fs.mkdirSync(path.join(root, 'config'));
    fs.writeFileSync(path.join(root, 'config', 'omega.json5'), source);
    return loadConfig(root);
  } finally {
    if (previous === undefined) delete process.env.OMEGA_HOME;
    else process.env.OMEGA_HOME = previous;
  }
}

describe('validate', () => {
  test('minimal valid config passes', () => {
    expect(validateConfig(VALID).errors).toStrictEqual([]);
  });

  test('missing required fields are reported', () => {
    const { errors } = validateConfig({ brand: { url: 'https://x.com' } });

    expect(errors.some((e) => e.startsWith('config.brand.id is required'))).toBeTruthy();
    expect(errors.some((e) => e.startsWith('config.brand.name is required'))).toBeTruthy();
  });

  test('match, enum, and type violations are reported', () => {
    const { errors } = validateConfig({
      brand: { id: 'Not A Slug', name: 'X' },
      theme: { appearance: 'neon' },
      payment: { products: { basic: {} } },
    });

    expect(errors.some((e) => e.includes('config.brand.id') && e.includes('does not match'))).toBeTruthy();
    expect(errors.some((e) => e.includes('config.theme.appearance') && e.includes('must be one of [system, light, dark]'))).toBeTruthy();
    expect(errors.some((e) => e.includes('config.payment.products has wrong type'))).toBeTruthy();
  });

  test('email identity keys are optional but typed when present', () => {
    // The email path reads these instead of carrying a built-in identity
    // (docs/backend/email-system.md → "Identity is config, or it is an error").
    const configured = validateConfig({
      ...VALID,
      brand: {
        ...VALID.brand,
        contact: {
          email: 'hello@sandbox.example',
          carbonCopy: [{ email: 'audit@sandbox.example', name: 'Audit' }],
        },
        images: { wordmark: 'https://x.com/wordmark.png' },
      },
    });

    expect(configured.errors).toStrictEqual([]);
    expect(validateConfig(VALID).errors).toStrictEqual([]);

    const { errors } = validateConfig({
      ...VALID,
      brand: { ...VALID.brand, contact: { carbonCopy: 'not-an-array' } },
    });

    expect(errors.some((e) => e.includes('config.brand.contact.carbonCopy has wrong type'))).toBeTruthy();
  });

  test('brand.contact.person is not a key: a config carrying it fails the load', () => {
    const { errors } = validateConfig({
      ...VALID,
      brand: { ...VALID.brand, contact: { email: 'hello@sandbox.example', person: { name: 'Jane Doe, CEO' } } },
    });

    expect(errors).toStrictEqual([`config.brand.contact.person.name ${UNDECLARED}`]);
  });

  test('parent is not a key, and its last meaning is company.webhooks (#677)', () => {
    // Every shape of it fails like any unknown key: the loader knows no old
    // name, and `omega migrate` is what names the new home.
    for (const value of [false, 'self', 'https://api.example.com', true]) {
      const { errors } = validateConfig({ ...VALID, parent: value });
      expect(errors.some((e) => e.startsWith('config.parent is not a key the schema declares') && e.includes('npx omega migrate')), `parent: ${value} fails the load`).toBeTruthy();
      expect(!errors.some((e) => e.includes('company.webhooks')), 'the loader carries no legacy knowledge').toBeTruthy();
    }

    // The successor: a typed boolean inside the company block, default true.
    expect(validateConfig({ ...VALID, company: { id: 'itw-creative-works', webhooks: false } }).errors).toStrictEqual([]);
    expect(validateConfig({ ...VALID, company: { id: 'itw-creative-works', webhooks: 'no' } }).errors
      .some((e) => e.includes('config.company.webhooks has wrong type'))).toBeTruthy();
  });

  test('company: the id is the one typed key, and the rest is resolved (#677)', () => {
    expect(validateConfig({ ...VALID, company: { id: 'itw-creative-works' } }).errors).toStrictEqual([]);
    expect(validateConfig({ ...VALID, company: { id: 'self' } }).errors).toStrictEqual([]);

    const { errors } = validateConfig({ ...VALID, company: { id: 42 } });
    expect(errors.some((e) => e.includes('config.company.id has wrong type'))).toBeTruthy();
  });

  test('auth.signup.maxPerIpPerDay is a positive integer (backend rule, #133)', () => {
    const opts = { target: 'backend' };

    // A brand raising the per-IP cap (shared NAT/CGNAT/VPN egress)
    expect(validateConfig({ ...VALID, auth: { signup: { maxPerIpPerDay: 25 } } }, opts).errors).toStrictEqual([]);
    // Absent = the framework default (2) applies
    expect(validateConfig(VALID, opts).errors).toStrictEqual([]);

    for (const value of [0, -1, 2.5]) {
      const { errors } = validateConfig({ ...VALID, auth: { signup: { maxPerIpPerDay: value } } }, opts);
      expect(errors.some((e) => e.includes('config.auth.signup.maxPerIpPerDay')), `${value} must fail validation; the cap is a positive integer`).toBeTruthy();
    }

    const { errors } = validateConfig({ ...VALID, auth: { signup: { maxPerIpPerDay: '2' } } }, opts);
    expect(errors.some((e) => e.includes('config.auth.signup.maxPerIpPerDay has wrong type') && e.includes('integer'))).toBeTruthy();
  });

  test('#1061: connections.<provider>.max is a positive whole number, on a packaged provider and a brand\'s own', () => {
    for (const provider of ['google', 'house-sso']) {
      for (const max of [0, 1.5]) {
        const { errors } = validateConfig({ ...VALID, connections: { [provider]: { enabled: true, max } } });

        expect(errors.some((e) => e.includes(`connections.${provider}.max`)), `max: ${max} on ${provider} is refused naming the key: ${errors.join(' | ')}`).toBeTruthy();
      }
    }

    const raised = validateConfig({ ...VALID, connections: { google: { enabled: true, max: 2 }, 'house-sso': { enabled: true, max: 2 } } });

    expect(raised.errors, 'max: 2 passes').toStrictEqual([]);
  });

  test('#1061: the max default is 1, and it resolves without being written into a brand file', () => {
    const connections = schemaDefaults().connections;

    for (const [provider, entry] of Object.entries(connections)) {
      expect(entry.max, `${provider} resolves one account per user unless the brand raises it`).toBe(1);
    }

    for (const authored of [{}, { connections: { google: { enabled: true } } }]) {
      const paths = missingDefaults({ ...VALID, ...authored }).map((entry) => entry.path);

      expect(!paths.some((dotted) => dotted.startsWith('connections')), `no max is ever written into a brand file: ${paths.join(', ')}`).toBeTruthy();
    }
  });

  test('match/enum only run on present values — null/empty ids are silent', () => {
    const { errors } = validateConfig({
      ...VALID,
      analytics: { providers: { google: { id: null }, meta: { id: null } } },
    });

    expect(errors).toStrictEqual([]);
  });

  test('translation section: valid shape passes, providers block + types enforced', () => {
    expect(validateConfig({
        ...VALID,
        translation: { enabled: true, default: 'en', languages: ['es', 'fr'], providers: { claude: {} }, include: ['**', '!blog/**'] },
      }).errors).toStrictEqual([]);

    const { errors } = validateConfig({
      ...VALID,
      translation: { languages: 'es', providers: 'chatgpt' },
    });

    expect(errors.some((e) => e.includes('config.translation.languages has wrong type'))).toBeTruthy();
    expect(errors.some((e) => e.includes('config.translation.providers has wrong type'))).toBeTruthy();
  });

  test('monitoring + marketing in the new shape validate clean, and their role-level keys stay put (#425)', () => {
    expect(validateConfig({
        ...VALID,
        monitoring: {
          enabled: true,
          providers: { sentry: { org: 'acme-co', dsn: 'https://x@sentry.test/1', sampleRate: 1, scrubEmail: false, bundlePatterns: ['/assets/js/'] } },
        },
        marketing: {
          campaigns: { enabled: true, providers: { sendgrid: { listId: 'lst_1' } } },
          newsletter: { enabled: false, providers: { beehiiv: { publicationId: 'pub_1' } }, content: [{ tone: 'practical' }] },
          prune: { enabled: true },
        },
      }).errors).toStrictEqual([]);

    // …and the provider-hung leaves are typed, so a wrong shape still fails
    const { errors } = validateConfig({
      ...VALID,
      monitoring: { providers: { sentry: { dsn: 'sentry.test/1', sampleRate: 2 } } },
      marketing: { campaigns: { enabled: 'yes', providers: { sendgrid: { listId: 42 } } } },
    });

    expect(errors.some((e) => e.includes('config.monitoring.providers.sentry.dsn') && e.includes('does not match'))).toBeTruthy();
    expect(errors.some((e) => e.includes('config.monitoring.providers.sentry.sampleRate') && e.includes('above the maximum'))).toBeTruthy();
    expect(errors.some((e) => e.includes('config.marketing.campaigns.enabled has wrong type'))).toBeTruthy();
    expect(errors.some((e) => e.includes('config.marketing.campaigns.providers.sendgrid.listId has wrong type'))).toBeTruthy();
  });

  test('devlog + seo are schema-known optional objects (manager-read sections)', () => {
    expect(validateConfig({ ...VALID, devlog: { enabled: true, providers: { ghostii: { orgs: ['x'] } } }, seo: { github: { content: [] } } }).errors).toStrictEqual([]);

    const { errors } = validateConfig({ ...VALID, devlog: 'yes', seo: [1] });
    expect(errors.some((e) => e.includes('config.devlog has wrong type'))).toBeTruthy();
    expect(errors.some((e) => e.includes('config.seo has wrong type'))).toBeTruthy();
  });

  test('the six manager-level sections are shared keys: a website-only brand carries them at the top level (#277)', () => {
    // The manager reads these at brand level UNFOLDED (manage.js loads the brand
    // config with no target), so a brand whose only target is web still needs a
    // home for them, and adding targets.backend just to hold them would falsely
    // enable the target.
    const websiteOnly = {
      ...VALID,
      targets: { web: { type: 'web' } },
      repo: { owner: 'itw-creative-works' },
      reviews: { enabled: true, sites: ['trustpilot.com'] },
      marketing: { campaigns: { enabled: true, providers: { sendgrid: { listId: 'lst_1' } } }, prune: { enabled: true } },
      blog: { enabled: false },
      dataRequest: { queries: [] },
    };

    expect(validateConfig(websiteOnly).errors).toStrictEqual([]);
    expect(validateConfig(websiteOnly, { target: 'web' }).errors).toStrictEqual([]);

    // Shared keys are TYPED shared too: no backend target needed to catch a shape mistake.
    const { errors } = validateConfig({ ...VALID, repo: 'itw', reviews: 'yes', marketing: [1], blog: 'on', dataRequest: 3 });
    expect(errors.some((e) => e.includes('config.repo has wrong type'))).toBeTruthy();
    expect(errors.some((e) => e.includes('config.reviews has wrong type'))).toBeTruthy();
    expect(errors.some((e) => e.includes('config.marketing has wrong type'))).toBeTruthy();
    expect(errors.some((e) => e.includes('config.blog has wrong type'))).toBeTruthy();
    expect(errors.some((e) => e.includes('config.dataRequest has wrong type'))).toBeTruthy();
  });

  test('directory + sponsorships are shared keys, typed shared, and secret-free (#246)', () => {
    // The manager's directory service reads both at brand level, unfolded, the
    // same way as the #277 six.
    const participating = {
      ...VALID,
      targets: { web: { type: 'web' } },
      company: { id: 'itw-creative-works' },
      directory: { enabled: true },
      sponsorships: {
        acceptable: ['tech'],
        unacceptable: ['gambling'],
        prices: { 'guest-post': 70, 'link-insertion': 50 },
      },
    };

    expect(validateConfig(participating).errors).toStrictEqual([]);
    expect(validateConfig(participating, { target: 'web' }).errors).toStrictEqual([]);

    const { errors } = validateConfig({
      ...VALID,
      directory: { enabled: 'yes' },
      sponsorships: { acceptable: 'tech', unacceptable: 'gambling', prices: [70] },
    });
    expect(errors.some((e) => e.includes('config.directory.enabled has wrong type'))).toBeTruthy();
    expect(errors.some((e) => e.includes('config.sponsorships.acceptable has wrong type'))).toBeTruthy();
    expect(errors.some((e) => e.includes('config.sponsorships.unacceptable has wrong type'))).toBeTruthy();
    expect(errors.some((e) => e.includes('config.sponsorships.prices has wrong type'))).toBeTruthy();

    // The entry is pushed into a world-readable collection: the secret-shape
    // guard is the hard floor on what a brand can put in these sections.
    const secret = validateConfig({ ...VALID, sponsorships: { apiSecret: 'sk_live_x' } });
    expect(secret.errors.some((e) => e.includes('config.sponsorships.apiSecret looks like a secret'))).toBeTruthy();
  });

  test('an unrecognized top-level key is an error: the six manager sections are NAMED keys (#277)', () => {
    expect(validateConfig({ ...VALID, bogusSection: { a: 1 } }).errors).toStrictEqual(['config.bogusSection.a is not a key the schema declares. Remove it, or if it is a legacy key run `npx omega migrate` at the brand root (report) and `--execute` to convert (docs/shared/config.md → Validation)']);

    // A secret-shaped key still bounces as a secret alongside a bogus one
    const { errors } = validateConfig({
      ...VALID,
      bogusSection: { a: 1 },
      payment: { providers: { stripe: { apiSecret: 'x' } } },
    });
    expect(errors.some((e) => e.includes('config.payment.providers.stripe.apiSecret looks like a secret'))).toBeTruthy();
  });

  // ─── validateConfig: targets sanity ───
  test('#886: every entry declares a type, and the KEY is only a name', () => {
    const { errors } = validateConfig({
      ...VALID,
      targets: {
        web: { type: 'web' },
        untyped: {},
        admin: { type: 'website' },
        backend: true,
      },
    });

    expect(errors.some((e) => e.includes('config.targets.untyped must declare `type`'))).toBeTruthy();
    expect(errors.some((e) => e.includes('config.targets.admin must declare `type`') && e.includes('"website"'))).toBeTruthy();
    expect(errors.some((e) => e.includes('config.targets.backend must be an object declaring its type'))).toBeTruthy();
    expect(errors.length).toBe(3);
  });

  test('#886: the retired instance ARRAY names its replacement, a sibling key', () => {
    const { errors } = validateConfig({
      ...VALID,
      targets: { web: [{ id: 'main' }, { id: 'admin' }] },
    });

    expect(errors.some((e) => e.includes('config.targets.web is an array')
        && e.includes('sibling key')
        && e.includes('docs/shared/breaking-changes.md 2026-09-11')), `the array form must bounce with the migration pointer: ${errors.join(' | ')}`).toBeTruthy();
  });

  test('#886: a key that is not a dir-safe slug is an error, since the name IS the folder', () => {
    const { errors } = validateConfig({
      ...VALID,
      targets: { 'Admin Console': { type: 'web' } },
    });

    expect(errors.some((e) => e.includes('config.targets.Admin Console is not a usable target name'))).toBeTruthy();
    expect(errors.length).toBe(1);
  });

  test('#886: any NAME is legal when its type is, so targets/website is a brand\'s own choice', () => {
    expect(validateConfig({ ...VALID, targets: { website: { type: 'web' }, community: { type: 'web' }, api: { type: 'custom' } } }).errors).toStrictEqual([]);
  });

  test('all canonical types are accepted (mobile stays reserved but valid)', () => {
    const targets = Object.fromEntries(TARGETS.map((t) => [t, { type: t }]));

    expect(validateConfig({ ...VALID, targets }).errors).toStrictEqual([]);
  });

  test('#886: more than one backend target is a WARNING, never an error', () => {
    const multi = validateConfig({ ...VALID, targets: { backend: { type: 'backend' }, eu: { type: 'backend' } } });

    expect(multi.errors).toStrictEqual([]);
    expect(multi.warnings.some((w) => w.includes('2 backend targets') && w.includes('unsupported'))).toBeTruthy();

    const single = validateConfig({ ...VALID, targets: { backend: { type: 'backend' } } });
    expect(single.errors).toStrictEqual([]);
    expect(single.warnings).toStrictEqual([]);
  });

  // ─── validateConfig: per-target refinements ───
  test('target refinements only apply with options.target', () => {
    const config = { ...VALID, startup: { mode: 'invisible' } };

    // Shared-only, a desktop key is just a key nobody declared
    expect(validateConfig(config).errors.map((e) => e.split(' ')[0])).toStrictEqual(['config.startup.mode']);

    const { errors } = validateConfig(config, { target: 'desktop' });
    expect(errors.some((e) => e.includes('config.startup.mode') && e.includes('must be one of [normal, hidden]'))).toBeTruthy();
  });

  test('desktop remoteScripts is a declared key: the opt-in shape passes, wrong types are reported (#21)', () => {
    const armed = { ...VALID, remoteScripts: { enabled: true, url: 'https://acme.example.com/data/scripts/main.js' } };
    expect(validateConfig(armed, { target: 'desktop' }).errors).toStrictEqual([]);

    const { errors } = validateConfig(
      { ...VALID, remoteScripts: { enabled: 'yes', url: 'ftp://acme.example.com/main.js' } },
      { target: 'desktop' },
    );
    expect(errors.some((e) => e.includes('config.remoteScripts.enabled has wrong type'))).toBeTruthy();
    expect(errors.some((e) => e.includes('config.remoteScripts.url') && e.includes('does not match'))).toBeTruthy();
  });

  test('desktop releases.enabled is a declared key: booleans pass, a string bounces (#124)', () => {
    const gated = { ...VALID, releases: { enabled: false } };
    expect(validateConfig(gated, { target: 'desktop' }).errors).toStrictEqual([]);

    const { errors } = validateConfig(
      { ...VALID, releases: { enabled: 'nope' } },
      { target: 'desktop' },
    );
    expect(errors.some((e) => e.includes('config.releases.enabled has wrong type'))).toBeTruthy();
  });

  test('extension listings are declared keys: valid urls pass, a non-url bounces (#85)', () => {
    const listed = {
      ...VALID,
      listings: {
        chrome: { url: 'https://chromewebstore.google.com/detail/x', state: 'live' },
        firefox: { url: 'https://addons.mozilla.org/x' },
        edge: { url: 'https://microsoftedge.microsoft.com/addons/x' },
      },
    };
    expect(validateConfig(listed, { target: 'extension' }).errors).toStrictEqual([]);

    const { errors } = validateConfig(
      { ...VALID, listings: { chrome: { url: 'not-a-url' } } },
      { target: 'extension' },
    );
    expect(errors.some((e) => e.includes('config.listings.chrome.url') && e.includes('does not match'))).toBeTruthy();
  });

  test('extension listing IDS are declared keys beside the url, one home for the store identifier (#893)', () => {
    // A store item id is public by design (it is IN the listing URL), so it lives
    // in config beside the url it belongs to, never in .env, which holds secrets.
    const identified = {
      ...VALID,
      listings: {
        chrome: { id: 'abcdefghijklmnopabcdefghijklmnop', url: 'https://chromewebstore.google.com/detail/x' },
        firefox: { id: 'extension@acme.com' },
        edge: { id: '11111111-2222-3333-4444-555555555555' },
      },
    };
    expect(validateConfig(identified, { target: 'extension' }).errors).toStrictEqual([]);

    const { errors } = validateConfig(
      { ...VALID, listings: { chrome: { id: 12345 } } },
      { target: 'extension' },
    );
    expect(errors.some((e) => e.includes('config.listings.chrome.id has wrong type'))).toBeTruthy();
  });

  test('extension categories are AMO slugs: the live list passes, anything else names the list (#884)', () => {
    // The first Firefox publish sends these to addons.mozilla.org verbatim, so a
    // slug AMO does not know is a submission that fails at the store instead of
    // in the build. Every live slug validates, because the list IS the schema's.
    expect(validateConfig({ ...VALID, categories: AMO_CATEGORIES }, { target: 'extension' }).errors).toStrictEqual([]);

    const { errors } = validateConfig(
      { ...VALID, categories: ['alerts-updates', 'productivity'] },
      { target: 'extension' },
    );
    expect(errors.some((e) => e.includes('config.categories') && e.includes('"productivity"') && e.includes('alerts-updates'))).toBeTruthy();

    const typed = validateConfig({ ...VALID, categories: 'alerts-updates' }, { target: 'extension' });
    expect(typed.errors.some((e) => e.includes('config.categories has wrong type'))).toBeTruthy();
  });

  test('unknown options.target throws (programmer error, not a config error)', () => {
    expect(() => validateConfig(VALID, { target: 'website' })).toThrow(/Unknown target "website"/);
  });

  // ─── validateConfig: secrets ───
  test('secret-shaped keys are validation errors', () => {
    const { errors } = validateConfig({ ...VALID, payment: { providers: { stripe: { apiSecret: 'x' } } } });

    expect(errors.some((e) => e.includes('config.payment.providers.stripe.apiSecret looks like a secret'))).toBeTruthy();
  });

  // ─── validateConfig: a product price is a number (#674) ───
  test('a bare-number price catalog passes, at every frequency and for `once`', () => {
    const { errors } = validateConfig({
      ...VALID,
      payment: {
        products: [
          { id: 'premium', type: 'subscription', prices: { monthly: 9.99, annually: 99.99 } },
          { id: 'credits', type: 'one-time', prices: { once: 49.99 } },
          { id: 'basic', type: 'subscription' },
        ],
      },
    });

    expect(errors).toStrictEqual([]);
  });

  test('an object-shaped price is refused, naming the product and the key (#674)', () => {
    // The disagreement it closes: the checkout page unwrapped `{ amount: N }` and
    // every backend reader took the bare number, so this shape priced the summary
    // correctly and put `[object Object]` in the confirmation URL's amount.
    const { errors } = validateConfig({
      ...VALID,
      payment: {
        products: [{ id: 'credits', type: 'one-time', prices: { once: { amount: 49.99 } } }],
      },
    });

    expect(errors.length).toBe(1);
    expect(errors[0].includes('config.payment.products'), errors[0]).toBeTruthy();
    expect(errors[0].includes('credits'), errors[0]).toBeTruthy();
    expect(errors[0].includes('once'), errors[0]).toBeTruthy();
  });

  test('a subscription price carrying the same object shape is refused too (#674)', () => {
    const { errors } = validateConfig({
      ...VALID,
      payment: { products: [{ id: 'premium', type: 'subscription', prices: { monthly: { amount: 9.99 }, annually: 99.99 } }] },
    });

    expect(errors.length, errors.join(' | ')).toBe(1);
    expect(errors[0].includes('monthly'), errors[0]).toBeTruthy();
  });

  // ─── validateConfig: authDomain is the brand's own host (cp268) ───
  test('an authDomain equal to the brand host passes (the playground shape)', () => {
    const { errors } = validateConfig({
      ...VALID,
      brand: { ...VALID.brand, url: 'https://playground.omegajs.dev' },
      cloud: { provider: 'firebase', config: { projectId: 'omegajs-playground', authDomain: 'playground.omegajs.dev' } },
    });

    expect(errors).toStrictEqual([]);
  });

  test('a firebaseapp.com authDomain hard-fails, naming the self-hosted requirement', () => {
    const { errors } = validateConfig({
      ...VALID,
      brand: { ...VALID.brand, url: 'https://playground.omegajs.dev' },
      cloud: { provider: 'firebase', config: { projectId: 'omegajs-playground', authDomain: 'omegajs-playground.firebaseapp.com' } },
    });

    expect(errors.length).toBe(1);
    expect(errors[0].includes('config.cloud.config.authDomain')).toBeTruthy();
    expect(errors[0].includes('firebaseapp.com')).toBeTruthy();
    expect(errors[0].includes('/__/auth/*'), 'the message says self-hosting is the requirement').toBeTruthy();
  });

  test('an authDomain on another host fails, naming both values', () => {
    const { errors } = validateConfig({
      ...VALID,
      brand: { ...VALID.brand, url: 'https://playground.omegajs.dev' },
      cloud: { provider: 'firebase', config: { projectId: 'omegajs-playground', authDomain: 'auth.other.example' } },
    });

    expect(errors.length).toBe(1);
    expect(errors[0].includes('auth.other.example'), 'the configured value').toBeTruthy();
    expect(errors[0].includes('playground.omegajs.dev'), 'the brand host').toBeTruthy();
  });

  // #588 (Ian 2026-09-01): the authDomain is a BRAND fact. One Firebase project,
  // one backend, shared by every instance a brand runs, so the comparison reads
  // brand.url and never the instance's own top-level `url` (which a multi-instance
  // target now derives from the instance id). Reading it the other way made a
  // `targets/website-admin` load fail its own brand's authDomain.
  test('authDomain compares against the BRAND host, never the instance url', () => {
    const base = {
      ...VALID,
      brand: { ...VALID.brand, url: 'https://playground.omegajs.dev' },
      cloud: { provider: 'firebase', config: { projectId: 'omegajs-playground', authDomain: 'playground.omegajs.dev' } },
    };

    expect(validateConfig({ ...base, url: 'https://admin.omegajs.dev' }, { target: 'web' }).errors, "an instance's url does not turn the brand's own authDomain into a mismatch").toStrictEqual([]);

    // ... and it licenses nothing either: an authDomain on the INSTANCE host is
    // still the mismatch it was, named against the brand host
    const onInstanceHost = validateConfig({
      ...base,
      url: 'https://admin.omegajs.dev',
      cloud: { provider: 'firebase', config: { projectId: 'omegajs-playground', authDomain: 'admin.omegajs.dev' } },
    }, { target: 'web' });

    expect(onInstanceHost.errors.length).toBe(1);
    expect(onInstanceHost.errors[0].includes('playground.omegajs.dev'), 'the brand host is what it names').toBeTruthy();
  });

  test('an absent authDomain passes, and a demo-* project is exempt', () => {
    const absent = validateConfig({
      ...VALID,
      brand: { ...VALID.brand, url: 'https://sandbox-brand.example.com' },
      cloud: { provider: 'firebase', config: { projectId: 'demo-sandbox-brand' } },
    });
    expect(absent.errors).toStrictEqual([]);

    // demo-* is emulator-only: no real project, no redirect sign-in
    const demo = validateConfig({
      ...VALID,
      brand: { ...VALID.brand, url: 'https://sandbox-brand.example.com' },
      cloud: { provider: 'firebase', config: { projectId: 'demo-sandbox-brand', authDomain: 'demo-sandbox-brand.firebaseapp.com' } },
    });
    expect(demo.errors).toStrictEqual([]);
  });

  test('#564: `targets.web.meta.index` is LIVE, the site-wide default of the page flag', () => {
    // Authored shape: nothing in the block is retired any more.
    expect(validateConfig({ ...VALID, targets: { web: { type: 'web', meta: { index: false } } } }, { target: 'web' }).errors, 'the authored site default carries no retired key').toStrictEqual([]);

    // Resolved shape: a target's keys land at the top level, which is where the
    // web schema rule reads them.
    expect(validateConfig({ ...VALID, meta: { index: false } }, { target: 'web' }).errors, 'the resolved site default validates clean').toStrictEqual([]);

    const bad = validateConfig({ ...VALID, meta: { index: 'false' } }, { target: 'web' });
    expect(bad.errors.some((e) => e.includes('meta.index') && e.includes('boolean')), `a non-boolean must bounce: ${bad.errors.join(' | ')}`).toBeTruthy();
  });

  // ─── one repo block, one hosting key (#883) ───────────────────────────────
  // `repo: { provider, owner }` is the whole declaration, and the owner holds
  // every repo the brand's names derive under. A block with no owner would let
  // every derivation answer null and every reader skip in its own quiet way.
  test('#883: the repo block is provider + owner, and the owner is required when the block is there', () => {
    expect(validateConfig({ ...VALID, repo: { owner: 'Acme-Org' } }).errors).toStrictEqual([]);
    expect(validateConfig({ ...VALID, repo: { provider: 'github', owner: 'Acme' } }).errors).toStrictEqual([]);

    const { errors } = validateConfig({ ...VALID, repo: { provider: 'github' } });
    expect(errors.some((e) => e.includes('config.repo.owner is required when the repo block is present')), `an owner-less block must bounce: ${errors.join(' | ')}`).toBeTruthy();

    expect(validateConfig({ ...VALID, repo: { owner: '   ' } }).errors
        .some((e) => e.includes('config.repo.owner is required')), 'whitespace is not an owner').toBeTruthy();
  });

  // The retired key is no alias: the strict schema refuses it and points at the
  // one code that converts it.
  test('repo.org is refused, naming the path and npx omega migrate', () => {
    const { errors } = validateConfig({ ...VALID, repo: { provider: 'github', org: 'Acme' } });

    expect(errors.some((e) => e.startsWith('config.repo.org ') && e.includes('npx omega migrate')), `repo.org must fail the load: ${errors.join(' | ')}`).toBeTruthy();
  });

  test('#883: repo.provider names a host OMEGA builds for', () => {
    const { errors } = validateConfig({ ...VALID, repo: { provider: 'gitlab', owner: 'Acme-Org' } });

    expect(errors.some((e) => e.includes('config.repo.provider "gitlab" is not a host OMEGA builds for')
        && e.includes('github')), `an unbuilt provider must bounce and name the table: ${errors.join(' | ')}`).toBeTruthy();
  });

  // Only a web target has a built site to serve, so `hosting` anywhere else is a
  // statement nothing reads: the deploy would publish nothing and the manage walk
  // would create no repo for it.
  test('#883: hosting is a WEB target key, and its provider is table-checked', () => {
    expect(validateConfig({
        ...VALID,
        repo: { owner: 'Acme-Org' },
        targets: { web: { type: 'web', hosting: { provider: 'github' } }, community: { type: 'web' } },
      }).errors).toStrictEqual([]);

    const wrongTarget = validateConfig({
      ...VALID,
      targets: { web: { type: 'web' }, desktop: { type: 'desktop', hosting: { provider: 'github' } } },
    });
    expect(wrongTarget.errors.some((e) => e.includes('config.targets.desktop.hosting is a web-target key')), `hosting on a non-web target must bounce: ${wrongTarget.errors.join(' | ')}`).toBeTruthy();

    const wrongProvider = validateConfig({
      ...VALID,
      targets: { web: { type: 'web', hosting: { provider: 'vercel' } } },
    });
    expect(wrongProvider.errors.some((e) => e.includes('config.targets.web.hosting.provider "vercel" is not a host OMEGA builds for')), `an unbuilt hosting provider must bounce: ${wrongProvider.errors.join(' | ')}`).toBeTruthy();
  });

  // `releases: {}` stays the presence switch for the site's download links: only
  // the owner/repo override left with #883.
  test('#883: a bare releases block still validates, with no repo to name', () => {
    expect(validateConfig({
        ...VALID,
        repo: { owner: 'Acme-Org' },
        targets: { web: { type: 'web' }, desktop: { type: 'desktop', releases: {} } },
      }).errors).toStrictEqual([]);
  });

  test('the new homes themselves validate clean — the provider keeps its own name one level down', () => {
    const config = {
      ...VALID,
      forms: { providers: { slapform: { formId: 'abc' } } },
      inbound: {
        chat: { providers: { chatsy: { agentId: 'abc', settings: {} } } },
        email: { providers: { replyify: { agentId: 'abc' } } },
      },
      edge: { providers: { cloudflare: { zone: 'zone-id' } } },
      captcha: { providers: { recaptcha: { siteKey: 'key' } } },
      search: { providers: { searchConsole: { submitSitemap: false } } },
      repo: { owner: 'Acme-Org' },
      cloud: { provider: 'firebase', config: { projectId: 'acme' }, organizationId: false, billingAccount: false },
      advertising: { providers: { adsense: { client: 'ca-pub-1', displaySlot: '1' } } },
    };

    expect(validateConfig(config).errors).toStrictEqual([]);
  });

  // ─── runSchema: conditional required ───
  test('required-as-function receives the full config', () => {
    const schema = [{
      path: 'analytics.providers.google.id',
      type: 'string',
      required: (config) => config.analytics && config.analytics.enabled === true,
    }];

    expect(runSchema({ analytics: { enabled: false } }, schema)).toStrictEqual([]);
    expect(runSchema({ analytics: { enabled: true } }, schema).length).toBe(1);
  });

  test('integer type + min bound: only whole numbers at or above the bound pass', () => {
    const schema = [{ path: 'limits.perDay', type: 'integer', min: 1 }];

    expect(runSchema({ limits: { perDay: 1 } }, schema)).toStrictEqual([]);
    expect(runSchema({ limits: { perDay: 99 } }, schema)).toStrictEqual([]);
    expect(runSchema({ limits: { perDay: 1.5 } }, schema).length).toBe(1);
    expect(runSchema({ limits: { perDay: 0 } }, schema)[0]).toMatch(/limits\.perDay 0 is below the minimum 1/);
  });

  test('a throwing required() rule surfaces as a named error, never silent-optional', () => {
    const schema = [{
      path: 'brand.name',
      type: 'string',
      required: () => { throw new Error('broken rule'); },
    }];

    const errors = runSchema({}, schema);
    expect(errors.length).toBe(1);
    expect(errors[0]).toMatch(/brand\.name required\(\) threw: broken rule/);
  });

  // ─── formatErrors ───
  test('formatErrors renders a numbered block; empty list renders empty', () => {
    expect(formatErrors([])).toBe('');
    expect(formatErrors(['a', 'b'])).toBe('  1. a\n  2. b');
  });

  // #272 — brand.color is documented (packages/web/README.md) and consumed by
  // the engine (head.html builds the --omega-accent ramps from it), so the
  // schema owes it a shape: the ramp composer reads a hex string.
  test('brand.color is optional, hex-validated when present', () => {
    expect(validateConfig({ ...VALID, brand: { ...VALID.brand, color: '#4F46E5' } }).errors, 'a 6-digit hex passes').toStrictEqual([]);
    expect(validateConfig({ ...VALID, brand: { ...VALID.brand, color: '#f0a' } }).errors, 'the 3-digit form passes').toStrictEqual([]);
    expect(validateConfig(VALID).errors, 'absence stays valid').toStrictEqual([]);

    const junk = validateConfig({ ...VALID, brand: { ...VALID.brand, color: 'indigo' } });
    expect(junk.errors.some((e) => e.includes('config.brand.color') && e.includes('does not match')), `a non-hex color fails loudly: ${junk.errors.join(' | ')}`).toBeTruthy();

    const typed = validateConfig({ ...VALID, brand: { ...VALID.brand, color: 0x4F46E5 } });
    expect(typed.errors.some((e) => e.includes('config.brand.color has wrong type')), 'a number is not a color').toBeTruthy();
  });

  // #250 — the purge pass now READS targets.web.purgecss.safelist
  // (packages/web/src/assets.js mergeSafelist), so the schema owes it a shape:
  // the object form's lanes and the array shorthand PurgeCSS itself accepts.
  test('targets.web.purgecss.safelist is declared — both accepted shapes pass, a mistyped one is loud', () => {
    const lanes = validateConfig({
      ...VALID,
      purgecss: { safelist: { standard: ['collapse'], deep: ['^tooltip'], greedy: ['^brand-'], keyframes: ['^fade'] } },
    }, { target: 'web' });
    expect(lanes.errors, 'every lane takes an array of string patterns').toStrictEqual([]);

    // PurgeCSS's own shorthand: a bare array IS the standard lane.
    expect(validateConfig({ ...VALID, purgecss: { safelist: ['collapse'] } }, { target: 'web' }).errors, 'the array shorthand passes').toStrictEqual([]);
    expect(validateConfig(VALID, { target: 'web' }).errors, 'absence stays valid').toStrictEqual([]);

    // The typo that used to purge a brand's classes silently.
    const bare = validateConfig({ ...VALID, purgecss: { safelist: 'brand-' } }, { target: 'web' });
    expect(bare.errors.some((e) => e.includes('config.purgecss.safelist has wrong type')), `a bare string is not a safelist: ${bare.errors.join(' | ')}`).toBeTruthy();

    const lane = validateConfig({ ...VALID, purgecss: { safelist: { greedy: '^brand-' } } }, { target: 'web' });
    expect(lane.errors.some((e) => e.includes('config.purgecss.safelist.greedy has wrong type')), `a lane takes an array, not one pattern: ${lane.errors.join(' | ')}`).toBeTruthy();

    const section = validateConfig({ ...VALID, purgecss: ['collapse'] }, { target: 'web' });
    expect(section.errors.some((e) => e.includes('config.purgecss has wrong type')), 'the section itself is an object').toBeTruthy();
  });

  // ─── targets.backend.projectType (#584) ───
  test('targets.backend.projectType takes firebase or custom, and nothing else', () => {
    expect(validateConfig({ ...VALID, projectType: 'firebase' }, { target: 'backend' }).errors).toStrictEqual([]);
    expect(validateConfig({ ...VALID, projectType: 'custom' }, { target: 'backend' }).errors).toStrictEqual([]);
    expect(validateConfig(VALID, { target: 'backend' }).errors, 'absence is the firebase default').toStrictEqual([]);

    const wrong = validateConfig({ ...VALID, projectType: 'render' }, { target: 'backend' });
    expect(wrong.errors.some((e) => e.includes('config.projectType') && e.includes('custom')), `an unknown project type must be loud and name the options: ${wrong.errors.join(' | ')}`).toBeTruthy();
  });

  test('an undeclared leaf is an error naming the path and omega migrate', () => {
    const { warnings, errors } = validateConfig({ ...VALID, brand: { ...VALID.brand, nickname: 'sandy' } });

    expect(errors).toStrictEqual([`config.brand.nickname ${UNDECLARED}`]);
    expect(warnings, 'never a warning: the load fails').toStrictEqual([]);
  });

  test('one error line per undeclared path, so a brand sees each key', () => {
    const { errors } = validateConfig({ ...VALID, brand: { ...VALID.brand, nickname: 'sandy' }, extras: { a: 1, b: [2] } });

    expect(errors).toStrictEqual([
      `config.brand.nickname ${UNDECLARED}`,
      `config.extras.a ${UNDECLARED}`,
      `config.extras.b ${UNDECLARED}`,
    ]);
  });

  test('a retired name fails exactly like any unknown key, with no special message', () => {
    const { errors } = validateConfig({ ...VALID, slapform: { endpoint: 'https://slapform.test/f/abc' }, translation: { exclude: ['docs'] } });

    expect(errors).toStrictEqual([
      `config.slapform.endpoint ${UNDECLARED}`,
      `config.translation.exclude ${UNDECLARED}`,
    ]);
  });

  test('a retired key inside a target entry fails its PER-TARGET load, hoisted to the top level', () => {
    const config = { ...VALID, targets: { web: { type: 'web', download: { mac: 'https://acme.test/mac.dmg' } } } };

    // The whole-file walk leaves the targets namespace to the targets check…
    expect(validateConfig(config).errors).toStrictEqual([]);

    // …and the target's own load sees the key where its framework would read it
    const { errors } = validateConfig({ ...VALID, download: { mac: 'https://acme.test/mac.dmg' } }, { target: 'web' });
    expect(errors).toStrictEqual([`config.download.mac ${UNDECLARED}`]);
  });

  test('a fully declared config fails nothing', () => {
    const declared = {
      ...VALID,
      theme: { id: 'classy', appearance: 'system' },
      captcha: { providers: { recaptcha: { siteKey: '6Lc-key', domainsConfirmed: ['brand.test'] } } },
      certificates: { enabled: true, providers: { apple: { bundleIdPrefix: 'com.acme' } } },
      domain: { providers: { namecheap: {} } },
      advertising: { fallback: 'inhouse', tags: ['news'] },
    };

    expect(validateConfig(declared)).toStrictEqual({ errors: [], warnings: [] });
  });

  test('a declared object/array rule keeps its subtree open', () => {
    // brand.address is the brand's own postal shape, connections an open
    // provider map, and an empty section a schema declares BELOW is no leaf.
    const { errors } = validateConfig({
      ...VALID,
      brand: { ...VALID.brand, address: { line1: '1 Main St', city: 'Springfield' } },
      connections: { acme: { enabled: true, scope: ['read'] } },
      certificates: {},
    });

    expect(errors).toStrictEqual([]);
  });

  test('the whole-file walk leaves a target entry\'s own keys to the targets check', () => {
    const { errors } = validateConfig({
      ...VALID,
      targets: { web: { type: 'web', whateverThePageWants: true }, api: { type: 'custom', port: 8080 } },
    });

    expect(errors, 'targets.<name>.* is judged by that target\'s own load, and a custom target\'s keys are its own').toStrictEqual([]);
  });

  // The documented desktop escape hatches: build-config and the runtime read
  // each one off the resolved desktop config, so strictness must keep them open.
  test('the desktop escape hatches pass a desktop load: electronBuilder, windows, cdp, fileAssociations, protocols', () => {
    const config = {
      ...VALID,
      electronBuilder: { mac: { hardenedRuntime: true }, extraResources: ['assets/**'] },
      windows: { main: { width: 1200, titleBarOverlay: { color: '#000' } } },
      cdp: { readySignal: 'overlay' },
      fileAssociations: [{ ext: 'acme', name: 'Acme File' }],
      protocols: [{ name: 'Acme', schemes: ['acme'] }],
    };

    expect(validateConfig(config, { target: 'desktop' }).errors).toStrictEqual([]);

    const wrong = validateConfig({ ...VALID, electronBuilder: 'yes', fileAssociations: { ext: 'acme' } }, { target: 'desktop' }).errors;
    expect(wrong.some((e) => e.includes('config.electronBuilder has wrong type')), wrong.join(' | ')).toBeTruthy();
    expect(wrong.some((e) => e.includes('config.fileAssociations has wrong type')), wrong.join(' | ')).toBeTruthy();
  });

  // The manager's own switches and engine data: documented, brand-overridable,
  // and written back by its services, so each one owes a rule.
  test('the manager-read keys pass: the brand switch, the service switches, stripe and GA4 engine data', () => {
    const config = {
      ...VALID,
      enabled: false,
      server: { enabled: false },
      assets: { enabled: false },
      payment: {
        enabled: false,
        providers: { stripe: { updateAccountInfo: false, radar: [{ action: 'block', predicate: ':risk_level: = \'highest\'' }], radarConfirmed: true, disputesConfirmed: true } },
      },
      analytics: { providers: { google: { timeZone: 'America/Los_Angeles', currency: 'USD', enhancedMeasurement: { scrollsEnabled: false } } } },
    };

    expect(validateConfig(config).errors).toStrictEqual([]);
    expect(validateConfig({ ...VALID, server: false, assets: false }).errors, 'the section-level off switch too').toStrictEqual([]);
  });

  // Keys the framework writes onto a RESOLVED config, never a brand: the company
  // the loader fills and the build facts a surface bakes. A decorated config
  // re-validated at boot (the desktop main process) must pass.
  test('the loader-filled company and the baked build facts pass a DECORATED re-validation', () => {
    const resolved = {
      ...VALID,
      company: { id: null, name: 'Sandbox Brand', url: 'https://sandbox.test', images: {} },
      runtime: 'electron',
      environment: 'production',
      version: '1.2.3',
      buildTime: 1700000000000,
      target: 'desktop',
      url: 'https://sandbox.test',
      dev: null,
    };

    expect(validateConfig(resolved, { target: 'desktop', decorated: true }).errors).toStrictEqual([]);

    // An authored load declares no build fact: a brand typing one is refused
    const authored = validateConfig(resolved, { target: 'desktop' }).errors.map((e) => e.split(' ')[0]);
    expect(authored).toStrictEqual(['config.runtime', 'config.environment', 'config.version', 'config.buildTime', 'config.target', 'config.dev']);
  });

  test('a typo under a web dev key fails by default: `dev` is no open build fact on an authored load', () => {
    const { errors } = validateConfig({ ...VALID, dev: { limitCollectionz: 5 } }, { target: 'web' });

    expect(errors).toStrictEqual([`config.dev.limitCollectionz ${UNDECLARED}`]);
  });

  // A section with typed keys is CLOSED: only a rule with nothing declared
  // beneath it (or `open: true`) opens its subtree.
  test('a retired path or a typo inside a container section fails the load', () => {
    const cases = [
      [{ devlog: { enabeld: true } }, undefined, 'devlog.enabeld'],
      [{ devlog: { enabled: true, lookbackDays: 3 } }, undefined, 'devlog.lookbackDays'],
      [{ marketing: { campaigns: { provider: 'sendgrid' } } }, undefined, 'marketing.campaigns.provider'],
      [{ blog: { provider: 'ghostii' } }, undefined, 'blog.provider'],
      [{ seo: { index: false } }, undefined, 'seo.index'],
      [{ repo: { owner: 'Acme-Org', providers: { github: { org: 'Acme-Org' } } } }, undefined, 'repo.providers.github.org'],
      [{ meta: { title: 'Site' } }, 'web', 'meta.title'],
      [{ platforms: { win: { arch: ['x64'] } } }, 'desktop', 'platforms.win.arch'],
      [{ platforms: { linux: { snap: { enabled: true } } } }, 'desktop', 'platforms.linux.snap.enabled'],
      [{ releases: { owner: 'Acme-Org', repo: 'acme-bins' } }, 'desktop', 'releases.owner'],
    ];

    for (const [config, target, path] of cases) {
      const { errors } = validateConfig({ ...VALID, ...config }, { target });
      expect(errors.includes(`config.${path} ${UNDECLARED}`), `${path} must fail: ${errors.join(' | ')}`).toBeTruthy();
    }

    // The open bags stay open: the client settings bag and the cloudflare engine data
    expect(validateConfig({ ...VALID, client: { auth: { enabled: true } }, edge: { providers: { cloudflare: { settings: { ssl: 'full' } } } } }).errors).toStrictEqual([]);
  });

  test('an seo content item carrying org fails the load, naming the item by its position', () => {
    const { errors } = loadStaged(`{
  brand: { id: 'fixture-brand', name: 'Fixture Brand' },
  seo: { github: { content: [{ name: 'fixture-tool', org: 'Acme-Org' }] } },
}
`);

    expect(errors).toStrictEqual([`config.seo.github.content[0].org ${UNDECLARED}`]);
  });

  test('an seo content item carrying only declared keys loads', () => {
    const { errors } = loadStaged(`{
  brand: { id: 'fixture-brand', name: 'Fixture Brand' },
  seo: { github: { content: [{ name: 'fixture-tool', owner: 'Acme-Org', title: 'Fixture Tool', description: 'automates fixture things' }] } },
}
`);

    expect(errors).toStrictEqual([]);
  });

  test('a list with no keys declared below it stays one value: nothing inside payment.products is judged', () => {
    const { errors } = validateConfig({ ...VALID, payment: { products: [{ id: 'basic', name: 'Basic', madeUpKey: { deep: true } }] } });

    expect(errors).toStrictEqual([]);
  });

  test('every key the seo repo op and its templates read off an item has a schema rule', () => {
    const { SHARED_SCHEMA } = require('../src/schema.js');
    const paths = SHARED_SCHEMA.map((rule) => rule.path);
    const read = ['name', 'owner', 'template', 'title', 'description', 'topics', 'features', 'cta', 'custom', 'author'];

    expect(paths.includes('seo.github.content'), 'the list itself owes a rule').toBeTruthy();
    for (const key of read) {
      expect(paths.includes(`seo.github.content.${key}`), `seo.github.content.${key} owes a rule`).toBeTruthy();
    }
  });

  // The drift guard: a framework's ANNOTATED DEFAULT is the checklist of what
  // its runtime reads, so it must declare itself completely.
  test('the desktop annotated default carries no undeclared paths (#911)', () => {
    const fs = require('node:fs');
    const os = require('node:os');
    const path = require('node:path');
    const { loadConfig } = require('../src/load.js');

    // Every load records its brand in the machine registry, and a framework's
    // default file is no brand of this machine: point the home at a temp dir.
    const previous = process.env.OMEGA_HOME;
    process.env.OMEGA_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-config-home-'));

    try {
      const defaults = path.join(__dirname, '..', '..', 'desktop', 'src', 'defaults');
      const { errors, warnings } = loadConfig(defaults, 'desktop');

      expect(errors, errors.join(' | ')).toStrictEqual([]);
      expect(warnings, warnings.join(' | ')).toStrictEqual([]);
    } finally {
      if (previous === undefined) delete process.env.OMEGA_HOME;
      else process.env.OMEGA_HOME = previous;
    }
  });

  // Every in-repo brand loads clean, whole-file AND through each target's own
  // load, which hoists targets.<name>.* to the top level where strictness sees it.
  test('the in-repo brands load with zero errors, whole-file and per target', () => {
    const fs = require('node:fs');
    const os = require('node:os');
    const path = require('node:path');
    const { loadConfig } = require('../src/load.js');

    const previous = process.env.OMEGA_HOME;
    process.env.OMEGA_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-config-home-'));

    try {
      for (const brand of ['naked-brand', 'sandbox-brand', 'playground-omega', 'newsflash-brand']) {
        const root = path.join(__dirname, '..', '..', '..', 'brands', brand);
        const whole = loadConfig(root);
        expect(whole.errors, `${brand}: ${whole.errors.join(' | ')}`).toStrictEqual([]);

        for (const [name, entry] of Object.entries(whole.config.targets || {})) {
          if (!TARGETS.includes(entry.type) || entry.type === 'mobile') continue;

          const dir = fs.existsSync(path.join(root, 'targets', name)) ? path.join(root, 'targets', name) : root;
          const { errors } = loadConfig(dir, entry.type);
          expect(errors, `${brand} targets.${name}: ${errors.join(' | ')}`).toStrictEqual([]);
        }
      }
    } finally {
      if (previous === undefined) delete process.env.OMEGA_HOME;
      else process.env.OMEGA_HOME = previous;
    }
  });

  // The ONE authored-file walk the migrate pass and the web converter share
  test('undeclaredAuthoredPaths: the whole file, then each framework target as its own load sees it', () => {
    const { undeclaredAuthoredPaths } = require('../src/index.js');
    const file = {
      ...VALID,
      bogus: 1,
      targets: { web: { type: 'web', meta: { index: false }, nope: true }, api: { type: 'custom', port: 8080 }, odd: { type: 'website', x: 1 } },
    };

    expect(undeclaredAuthoredPaths(file)).toStrictEqual(['bogus', 'targets.web.nope']);

    // A target's own file: its top level is that target's layer
    expect(undeclaredAuthoredPaths({ meta: { index: false }, nope: true }, { target: 'web' })).toStrictEqual(['nope']);
    expect(undeclaredAuthoredPaths({ meta: { index: false } })).toStrictEqual(['meta.index']);
  });
});
