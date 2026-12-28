/**
 * Unit tests for @omega.js/config's schema module — the declared shared
 * sections and the schema paths other packages read.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { SHARED_SECTIONS, BACKEND_PROJECT_TYPES, backendProjectType } = require('../../src/index.js');

describe('schema', () => {
  test('SHARED_SECTIONS enumerates the disperse-owned sections', () => {
    assert.deepStrictEqual([...SHARED_SECTIONS].sort(), [
      'advertising', 'analytics', 'auth', 'brand', 'captcha', 'cloud', 'connections', 'edge', 'features', 'forms',
      'inbound', 'monitoring', 'payment', 'repo', 'search', 'theme', 'translation',
    ]);
  });

  test('SHARED_SECTIONS carries the role homes, so disperse enumerates them like any other shared section', () => {
    for (const section of ['repo', 'edge', 'captcha', 'search', 'forms', 'inbound']) {
      assert.ok(SHARED_SECTIONS.includes(section), `${section} is a shared section and must be enumerated`);
    }
  });

  test('advertising schema: role-keyed providers with the inhouse source (ads spec)', () => {
    const { SHARED_SCHEMA } = require('../../src/schema.js');
    const paths = SHARED_SCHEMA.map((entry) => entry.path);

    assert.ok(paths.includes('advertising.providers.adsense.client'));
    assert.ok(paths.includes('advertising.providers.inhouse.source'));
    assert.ok(paths.includes('company.id'), 'the in-house company source derives its api from the RESOLVED company.url, whose one typed input is company.id');
    for (const slot of ['displaySlot', 'inArticleSlot', 'inFeedSlot', 'multiplexSlot']) {
      assert.ok(paths.includes(`advertising.providers.adsense.${slot}`), `missing ${slot}`);
    }

    // The vendor prefix and the kebab spellings are gone for good
    assert.ok(!paths.some((path) => path.includes('google-adsense')), 'no vendor-prefixed provider id survives');
    assert.ok(!paths.some((path) => /^advertising\..*-/.test(path)), 'no kebab-case key survives under advertising');
  });

  // adsense is case 1 of the gating doctrine (docs/shared/config.md § Feature gating
  // polarity): a DATA-bearing feature switches on its data's presence. A second switch
  // beside `client` (`units`, `enabled`) is how a config says "managed but ad-free" to one
  // half of the stack and "serve ads" to the other.
  test('advertising: adsense is pure client-presence — no second switch', () => {
    const { SHARED_SCHEMA } = require('../../src/schema.js');
    const { validateConfig } = require('../../src/validate.js');
    const rule = SHARED_SCHEMA.find((entry) => entry.path === 'advertising.providers.adsense.client');

    assert.ok(rule, 'missing advertising.providers.adsense.client');
    assert.strictEqual(rule.type, 'string');
    assert.strictEqual(rule.required, false);
    assert.match(rule.description, /presence/i, 'the description names the polarity it drives');

    for (const gate of ['units', 'enabled']) {
      assert.strictEqual(SHARED_SCHEMA.find((entry) => entry.path === `advertising.providers.adsense.${gate}`), undefined, `advertising.providers.adsense.${gate} is deleted — client presence decides everything`);
    }

    // `advertising` stays presence-gated end to end: no adsense rule carries a
    // default, so no brand resolves an advertising block it never wrote (the build's
    // automatic vert placements key on `site.advertising` existing at all).
    for (const adsenseRule of SHARED_SCHEMA.filter((entry) => entry.path.startsWith('advertising.'))) {
      assert.strictEqual(Object.prototype.hasOwnProperty.call(adsenseRule, 'default'), false, `${adsenseRule.path} gives every brand an advertising block`);
    }
    assert.strictEqual(require('../../src/defaults.js').schemaDefaults('web').advertising, undefined, 'no brand grows an advertising block');

    const base = { brand: { id: 'mini', name: 'MiniCo' } };
    assert.deepStrictEqual(validateConfig({ ...base, advertising: { providers: { adsense: { client: 'ca-pub-1' } } } }).errors, [], 'the one expressible ON state is a client id');
  });

  // Coinbase Commerce's ONLY credential is a secret (COINBASE_COMMERCE_API_KEY), which can
  // never live in config, so there is no data to gate on: the switch is an explicit
  // `enabled`. Default OFF because an accidental ON puts a Crypto button on the checkout
  // that no key can complete.
  test('payment: coinbase is an explicit enabled switch, default OFF', () => {
    const { SHARED_SCHEMA } = require('../../src/schema.js');
    const { validateConfig } = require('../../src/validate.js');

    const rule = SHARED_SCHEMA.find((entry) => entry.path === 'payment.providers.coinbase.enabled');

    assert.ok(rule, 'missing payment.providers.coinbase.enabled');
    assert.strictEqual(rule.type, 'boolean');
    assert.strictEqual(rule.required, false);
    assert.strictEqual(rule.default, false, 'the polarity is stated by the default');

    // The sibling providers keep their own (case-1) data switches
    const paths = SHARED_SCHEMA.map((entry) => entry.path);
    for (const path of ['payment.providers.stripe.publishableKey', 'payment.providers.paypal.clientId', 'payment.providers.chargebee.site']) {
      assert.ok(paths.includes(path), `missing ${path}`);
    }

    // A brand carrying the block validates clean
    const base = { brand: { id: 'mini', name: 'MiniCo' } };
    assert.deepStrictEqual(validateConfig({ ...base, payment: { providers: { coinbase: { enabled: true } } } }).errors, [], 'an enabled crypto provider is expressible');
  });

  // the price currency had two homes (targets.web.currency for the pricing
  // page, a bare 'USD' fallback in the backend's order history) and one of them was
  // undeclared. It is a payment fact: every reader now names payment.currency, and
  // the default states the answer they each carried.
  test('payment: the price currency is declared, ISO 4217, default USD', () => {
    const { SHARED_SCHEMA } = require('../../src/schema.js');
    const { validateConfig } = require('../../src/validate.js');
    const { schemaDefaults } = require('../../src/defaults.js');

    const rule = SHARED_SCHEMA.find((entry) => entry.path === 'payment.currency');

    assert.ok(rule, 'missing payment.currency');
    assert.strictEqual(rule.type, 'string');
    assert.strictEqual(rule.required, false);
    assert.strictEqual(rule.default, 'USD', "the backend's order history read 'USD' when nothing said otherwise");
    assert.ok(rule.description, 'payment.currency documents what it drives');

    // The default resolves for every reader, so nothing carries a fallback of its own.
    assert.strictEqual(schemaDefaults().payment.currency, 'USD');

    // A brand naming its own currency validates clean; a non-string bounces.
    const base = { brand: { id: 'mini', name: 'MiniCo' } };
    assert.deepStrictEqual(validateConfig({ ...base, payment: { currency: 'EUR' } }).errors, []);
    assert.ok(validateConfig({ ...base, payment: { currency: 840 } }).errors
        .some((e) => e.includes('config.payment.currency has wrong type')), 'a currency is the ISO code, never the numeric one');
  });

  test('monitoring declares every knob the monitoring package resolves', () => {
    const { SHARED_SCHEMA } = require('../../src/schema.js');
    const paths = SHARED_SCHEMA.map((entry) => entry.path);

    // Undeclared keys pass validation silently, so a typo (scrubemail) would
    // vanish instead of failing: every documented knob is declared here. The
    // knobs hang off the PROVIDER; only `enabled` is role-level.
    assert.ok(paths.includes('monitoring.enabled'), 'missing monitoring.enabled');
    for (const key of ['org', 'dsn', 'environment', 'sampleRate', 'tracesSampleRate', 'scrubEmail', 'attachScreenshot', 'bundlePatterns',
      'replaysSessionSampleRate', 'replaysOnErrorSampleRate']) {
      assert.ok(paths.includes(`monitoring.providers.sentry.${key}`), `missing monitoring.providers.sentry.${key}`);
    }
  });

  test('the de-branded role sections are declared', () => {
    const { SHARED_SCHEMA } = require('../../src/schema.js');
    const paths = SHARED_SCHEMA.map((entry) => entry.path);

    const declared = [
      'forms.providers.slapform.formId',
      'inbound.chat.providers.chatsy.agentId',
      'inbound.chat.providers.chatsy.settings',
      'inbound.email.providers.replyify.agentId',
      'edge.providers.cloudflare',
      'edge.providers.cloudflare.zone',
      'captcha.providers.recaptcha.siteKey',
      'search.providers.searchConsole.submitSitemap',
      'repo.owner',
      // the gcp/firebase fold — one cloud home, projectId only under cloud.config
      'cloud.organizationId',
      'cloud.billingAccount',
      'cloud.shared',
      'cloud.supportEmail',
      'cloud.apiSubdomain',
    ];
    for (const path of declared) {
      assert.ok(paths.includes(path), `missing ${path}`);
    }

    assert.ok(!paths.includes('cloud.projectId'), 'projectId has ONE home: cloud.config.projectId');
    // Every config key is camelCase — no hyphen survives anywhere in the schema
    assert.ok(!paths.some((path) => path.includes('-')), 'no hyphenated config key survives');
  });

  // The web target owns no redirect map: a templated redirect is a Cloudflare
  // redirect RULE the edge service reconciles, and an enumerable one is a redirect
  // PAGE. So the rules block owes the schema a rule of its own.
  test('edge.providers.cloudflare.rules.redirect is declared — the templated-redirect home', () => {
    const { SHARED_SCHEMA, TARGET_SCHEMAS } = require('../../src/schema.js');
    const { validateConfig } = require('../../src/validate.js');

    assert.ok(!TARGET_SCHEMAS.web.some((entry) => entry.path === 'redirects'), 'targets.web.redirects is gone — the web build answers no redirect config');

    const rule = SHARED_SCHEMA.find((entry) => entry.path === 'edge.providers.cloudflare.rules.redirect');
    assert.ok(rule, 'missing edge.providers.cloudflare.rules.redirect');
    assert.strictEqual(rule.type, 'array');
    assert.match(rule.description, /targetUrl/, 'the description names the destination key');

    const base = { brand: { id: 'mini', name: 'MiniCo' } };
    assert.deepStrictEqual(validateConfig({
        ...base,
        edge: {
          providers: {
            cloudflare: {
              rules: {
                redirect: [{
                  name: 'Redirect: QR short code',
                  expression: '(starts_with(http.request.uri.path, "/c/"))',
                  statusCode: 301,
                  preserveQueryString: false,
                  targetUrl: { expression: 'concat("https://", http.host, "/code?id=", substring(http.request.uri.path, 3))' },
                  enabled: true,
                }],
              },
            },
          },
        },
      }).errors, [], 'the DashQR pattern passes as a rules entry');
    assert.strictEqual(validateConfig({ ...base, edge: { providers: { cloudflare: { rules: { redirect: { '/c/:id': '/code' } } } } } }).errors.length, 1, 'a map is not a rules list — Cloudflare evaluates them in order');
  });

  // Every key a real brand config carries owes the schema a rule: an
  // undeclared key validates only by not being looked at, so
  // a typo in one of these reads as nothing and the validator cannot say what it
  // means. Each one is carried by a converted brand or read by a service.
  test('the carried keys brand configs already use are declared', () => {
    const { SHARED_SCHEMA } = require('../../src/schema.js');
    const { validateConfig } = require('../../src/validate.js');
    const rules = new Map(SHARED_SCHEMA.map((entry) => [entry.path, entry]));

    const expected = [
      ['brand.type', 'string'],
      ['brand.font', 'string'],
      ['brand.contact.phone', 'string'],
      ['cloud.oauthRedirectsConfigured', 'boolean'],
      ['analytics.providers.google.propertyId', 'string'],
      ['analytics.providers.google.accountId', 'string'],
      ['analytics.providers.meta.accountId', 'string'],
      ['analytics.providers.tiktok.accountId', 'string'],
      ['inbound.chat.providers.chatsy.accountId', 'string'],
    ];
    for (const [path, type] of expected) {
      assert.ok(rules.has(path), `missing ${path}`);
      assert.strictEqual(rules.get(path).type, type, `${path} is a ${type}`);
      assert.ok(rules.get(path).description, `${path} documents what it drives`);
      assert.strictEqual(rules.get(path).required, false, `${path} stays optional`);
    }

    // A rule is only worth having if it fails loudly on the wrong shape.
    const base = { brand: { id: 'mini', name: 'MiniCo' } };
    assert.deepStrictEqual(validateConfig({
        brand: { ...base.brand, type: 'Corporation', font: 'CromaSans-ExtraBold', contact: { phone: '+1-555-0100' } },
        cloud: { oauthRedirectsConfigured: true },
        analytics: { providers: { google: { propertyId: '222', accountId: '111' }, meta: { accountId: 'act_1' }, tiktok: { accountId: '7' } } },
        inbound: { chat: { providers: { chatsy: { accountId: 'uid-1' } } } },
      }).errors, [], 'the shapes real brands carry pass');
    assert.ok(validateConfig({ ...base, cloud: { oauthRedirectsConfigured: 'yes' } }).errors
        .some((e) => e.includes('config.cloud.oauthRedirectsConfigured has wrong type')), 'the reconcile flag is a boolean, never a string');
    assert.ok(validateConfig({ ...base, analytics: { providers: { google: { propertyId: 222 } } } }).errors
        .some((e) => e.includes('config.analytics.providers.google.propertyId has wrong type')), 'a GA property id is the string the Admin API returns');
  });

  test('socials is declared — the block @omega.js/web generates shortlink pages from', () => {
    const { SHARED_SCHEMA } = require('../../src/schema.js');
    const { validateConfig } = require('../../src/validate.js');
    const rule = SHARED_SCHEMA.find((entry) => entry.path === 'socials');

    // Undeclared keys pass validation silently, and this block now drives real
    // output (a redirect page per entry) — it has to be a declared object.
    assert.ok(rule, 'missing socials');
    assert.strictEqual(rule.type, 'object');
    assert.match(rule.description, /redirect/, 'the description names the shortlink lane');

    const base = { brand: { id: 'mini', name: 'MiniCo' } };
    assert.deepStrictEqual(validateConfig({ ...base, socials: { twitter: 'somiibo' } }).errors, [], 'the string form is a handle');
    assert.deepStrictEqual(validateConfig({ ...base, socials: { spotify: { handle: 'x', redirect: 'https://open.spotify.com/artist/x' } } }).errors, [], 'the object form carries the handle plus its own redirect target');
    assert.strictEqual(validateConfig({ ...base, socials: ['twitter'] }).errors.length, 1, 'a list is not a socials block');
  });

  // Case 2 of the gating doctrine (docs/shared/config.md): a zero-data feature the
  // framework runs for every brand, switched by `enabled`, default ON, read
  // `!== false` at the service. The repo service is not on the list: its switch is
  // the PRESENCE of the `repo` block.
  test('the service enabled switches the manager reads are declared, default ON', () => {
    const { SHARED_SCHEMA } = require('../../src/schema.js');
    const { validateConfig } = require('../../src/validate.js');
    const { schemaDefaults } = require('../../src/defaults.js');
    const rules = new Map(SHARED_SCHEMA.map((entry) => [entry.path, entry]));

    const expected = [
      'search.providers.searchConsole.enabled',
      'edge.providers.cloudflare.enabled',
    ];
    for (const path of expected) {
      assert.ok(rules.has(path), `missing ${path}`);
      assert.strictEqual(rules.get(path).type, 'boolean', `${path} is a boolean`);
      assert.strictEqual(rules.get(path).required, false, `${path} stays optional`);
      assert.strictEqual(rules.get(path).default, true, `${path} defaults ON — the service runs unless told not to`);
      assert.ok(rules.get(path).description, `${path} documents what false skips`);
    }

    // The default sits in the defaults layer, so every brand resolves the answer.
    const defaults = schemaDefaults('web');
    assert.strictEqual(defaults.search.providers.searchConsole.enabled, true);
    assert.strictEqual(defaults.edge.providers.cloudflare.enabled, true);

    const base = { brand: { id: 'mini', name: 'MiniCo' } };
    assert.deepStrictEqual(validateConfig({
        ...base,
        search: { providers: { searchConsole: { enabled: false } } },
        edge: { providers: { cloudflare: { enabled: false } } },
      }).errors, [], 'the OFF state every one of them honors is expressible');
    assert.ok(validateConfig({ ...base, search: { providers: { searchConsole: { enabled: 'no' } } } }).errors
        .some((e) => e.includes('config.search.providers.searchConsole.enabled has wrong type')), 'a truthy string would read as ON — the switch is a boolean');
  });

  // Devlog publishes AI-written posts to the brand's LIVE site, so the literal
  // `true` is the only ON and absence is off (the gating doctrine,
  // docs/shared/config.md).
  test('devlog.enabled is declared, with no default', () => {
    const { SHARED_SCHEMA } = require('../../src/schema.js');
    const { validateConfig } = require('../../src/validate.js');
    const { schemaDefaults } = require('../../src/defaults.js');
    const rule = SHARED_SCHEMA.find((entry) => entry.path === 'devlog.enabled');

    assert.ok(rule, 'missing devlog.enabled');
    assert.strictEqual(rule.type, 'boolean', 'a truthy string must not read as ON');
    assert.strictEqual(rule.required, false, 'a brand that never devlogs says nothing');
    assert.ok(!('default' in rule), 'no default: the switch is the brand\'s own to write');
    assert.match(rule.description, /publish/i, 'the description names what true turns on: published devlog posts');

    assert.strictEqual(schemaDefaults('web').devlog, undefined, 'nothing devlog lands in the defaults layer');

    const base = { brand: { id: 'mini', name: 'MiniCo' } };
    assert.deepStrictEqual(validateConfig(base).errors, [], 'absence is valid — and means off');
    assert.deepStrictEqual(validateConfig({ ...base, devlog: { enabled: true, providers: { ghostii: { orgs: ['x'] } } } }).errors, [], 'the opt-in a brand actually writes still validates');
    assert.ok(validateConfig({ ...base, devlog: { enabled: 'yes' } }).errors
        .some((e) => e.includes('config.devlog.enabled has wrong type')), 'the switch is a boolean, so the near-miss is loud instead of ON');
  });

  // Every path a service reads (`certificates`, the KEY under `domain.providers`,
  // the TikTok app id, the verts' fallback and tags) or WRITES back (the captcha
  // and search confirmations) is declared: an undeclared one has no type, no
  // description, and no validator finding when it is misspelled.
  test('the paths services read and write back are declared', () => {
    const { SHARED_SCHEMA } = require('../../src/schema.js');
    const { schemaDefaults } = require('../../src/defaults.js');
    const rules = new Map(SHARED_SCHEMA.map((entry) => [entry.path, entry]));

    const expected = {
      'certificates.providers.apple.bundleIdPrefix': 'string',
      'certificates.providers.apple.capabilities': 'array',
      'certificates.providers.apple.profiles': 'array',
      'certificates.providers.apple.certificates': 'array',
      'captcha.providers.recaptcha.domainsConfirmed': 'array',
      'domain.providers.namecheap': 'object|boolean',
      'analytics.providers.tiktok.appId': 'string',
      'search.providers.searchConsole.gaLinked': 'boolean',
      'advertising.fallback': 'string|boolean',
      'advertising.tags': 'array',
    };

    for (const [path, type] of Object.entries(expected)) {
      const rule = rules.get(path);
      assert.ok(rule, `missing ${path}`);
      assert.strictEqual(rule.type, type, `${path} declares its shape`);
      assert.strictEqual(rule.required, false, `${path} is the brand's own answer, never demanded`);
      assert.ok(rule.description, `${path} documents what it drives`);
      // No default: these are owner decisions (the Apple prefix, the registrar)
      // and machine-written confirmations. A default would resolve in every
      // brand: Apple signing in a website-only brand, a registrar in a brand
      // that owns no domain.
      assert.ok(!('default' in rule), `${path} must carry no default`);
    }

    assert.deepStrictEqual(schemaDefaults('desktop').certificates, { enabled: true }, 'only the service switch lands in the defaults layer, never an Apple key');
    assert.strictEqual(schemaDefaults('web').domain, undefined, 'nothing domain lands in the defaults layer');
  });

  // the seven SendGrid unsubscribe (ASM) group ids the backend's send path
  // attaches. They were hardcoded in the backend, so a brand on any other SendGrid
  // account sent with ids that do not exist there. The ids are per ACCOUNT: the
  // campaigns service provisions each group by name and writes its id here.
  test('the SendGrid unsubscribe group ids are declared, one row per group', () => {
    const { SHARED_SCHEMA } = require('../../src/schema.js');
    const { validateConfig } = require('../../src/validate.js');
    const { schemaDefaults } = require('../../src/defaults.js');
    const rules = new Map(SHARED_SCHEMA.map((entry) => [entry.path, entry]));

    const keys = ['orders', 'hello', 'account', 'marketing', 'security', 'newsletter', 'internal'];

    for (const key of keys) {
      const path = `marketing.campaigns.providers.sendgrid.groups.${key}`;
      const rule = rules.get(path);
      assert.ok(rule, `missing ${path}`);
      assert.strictEqual(rule.type, 'integer', `${path} is an ASM group id`);
      assert.strictEqual(rule.required, false, `${path} is machine-written, never demanded`);
      assert.ok(rule.description, `${path} documents which email it gates`);
      // No default: the id belongs to the brand's own SendGrid account, so
      // omega's answer would be another account's group.
      assert.ok(!('default' in rule), `${path} must carry no default`);
    }

    assert.strictEqual(schemaDefaults('backend').marketing?.campaigns?.providers?.sendgrid?.groups, undefined, 'no group ids land in the defaults layer');

    const base = { brand: { id: 'mini', name: 'MiniCo' } };
    const groups = Object.fromEntries(keys.map((key, i) => [key, 100 + i]));
    assert.deepStrictEqual(validateConfig({ ...base, marketing: { campaigns: { providers: { sendgrid: { groups } } } } }).errors, [], 'the shape the campaigns service writes back validates clean');
    assert.ok(validateConfig({ ...base, marketing: { campaigns: { providers: { sendgrid: { groups: { ...groups, orders: '16223' } } } } } }).errors
        .some((e) => e.includes('config.marketing.campaigns.providers.sendgrid.groups.orders has wrong type')), 'a stringified id is caught — SendGrid answers ids as numbers');
  });

  // Omega's sign-in code knows four providers, so a fifth name would be a button that does nothing.
  test('auth.providers: a name omega has no sign-in for fails the load, and the line names it', () => {
    const { validateConfig } = require('../../src/validate.js');
    const errorsOf = (providers) => validateConfig({ brand: { id: 'mini', name: 'MiniCo' }, auth: { providers } }).errors;

    assert.deepStrictEqual(errorsOf({ google: false, facebook: { enabled: true }, twitter: { name: 'Twitter' }, github: { enabled: true, logo: 'github' } }), []);
    assert.ok(errorsOf({ linkedin: { enabled: true } }).some((line) => line.includes('auth.providers.linkedin')));
  });

  // A backend with no cap refuses every sign-up, so a line that takes the cap away fails here.
  test('auth: the section and the cap on sign-ups in it have no off, while its providers do', () => {
    const { validateConfig } = require('../../src/validate.js');
    const errorsOf = (auth) => validateConfig({ brand: { id: 'mini', name: 'MiniCo' }, auth }, { target: 'backend' }).errors;

    assert.deepStrictEqual(errorsOf({ providers: false }), []);
    for (const [auth, line] of [
      [false, 'config.auth has wrong type: got boolean, expected object'],
      [null, 'config.auth has wrong type: got null, expected object'],
      [{ signup: false }, 'config.auth.signup has wrong type: got boolean, expected object'],
      [{ signup: null }, 'config.auth.signup has wrong type: got null, expected object'],
      [{ signup: { maxPerIpPerDay: null } }, 'config.auth.signup.maxPerIpPerDay has wrong type: got null, expected integer'],
    ]) assert.deepStrictEqual(errorsOf(auth), [line]);
  });

  // A backend with no number for the day cannot count a visitor, so neither section on the way to it is ever off.
  test('usage: the section and what stands in it for visitors who are not signed in have no off', () => {
    const { validateConfig } = require('../../src/validate.js');
    const errorsOf = (usage) => validateConfig({ brand: { id: 'mini', name: 'MiniCo' }, usage }, { target: 'backend' }).errors;

    assert.deepStrictEqual(errorsOf({ signedOut: { maxPerDay: 10 } }), []);
    for (const [usage, line] of [
      [false, 'config.usage has wrong type: got boolean, expected object'],
      [null, 'config.usage has wrong type: got null, expected object'],
      [{ signedOut: false }, 'config.usage.signedOut has wrong type: got boolean, expected object'],
      [{ signedOut: null }, 'config.usage.signedOut has wrong type: got null, expected object'],
    ]) assert.deepStrictEqual(errorsOf(usage), [line]);
  });

  // The client blob stays un-enumerated by design; these four @omega.js/client keys are
  // declared because a brand AUTHORS them.
  test('the client keys a brand authors are declared', () => {
    const { SHARED_SCHEMA } = require('../../src/schema.js');
    const { validateConfig } = require('../../src/validate.js');
    const { schemaDefaults } = require('../../src/defaults.js');
    const rules = new Map(SHARED_SCHEMA.map((entry) => [entry.path, entry]));

    for (const path of ['client.auth.config.policy', 'client.exitPopup.enabled', 'client.pushNotifications.enabled', 'client.serviceWorker.enabled']) {
      assert.ok(rules.has(path), `missing ${path}`);
      assert.strictEqual(rules.get(path).required, false, `${path} is the brand's own answer, never demanded`);
      assert.ok(rules.get(path).description, `${path} documents what it drives`);
    }

    // The three switches carry @omega.js/client's own polarity: each defaults ON.
    const defaults = schemaDefaults('web');
    assert.strictEqual(defaults.client.exitPopup.enabled, true);
    assert.strictEqual(defaults.client.pushNotifications.enabled, true);
    assert.strictEqual(defaults.client.serviceWorker.enabled, true);
    // The policy is a PAGE decision (the auth layouts set it in frontmatter), so
    // the config answers nothing.
    assert.ok(!('default' in rules.get('client.auth.config.policy')), 'the policy must carry no default');

    const base = { brand: { id: 'mini', name: 'MiniCo' } };
    const { errors, warnings } = validateConfig({
      ...base,
      client: {
        auth: { config: { policy: 'disabled' } },
        exitPopup: { enabled: false },
        pushNotifications: { enabled: false },
        serviceWorker: { enabled: false },
      },
    });

    assert.deepStrictEqual(errors, [], 'the OFF state each of them honors is expressible');
    assert.deepStrictEqual(warnings, [], 'and a brand that turns them off is not told it may have a typo');

    assert.ok(validateConfig({ ...base, client: { auth: { config: { policy: 'authed' } } } }).errors
        .some((e) => e.includes('config.client.auth.config.policy "authed" is not allowed')), 'a near-miss policy is loud instead of silently no-policy');
  });

  // ─── backendProjectType ───
  // The repo block is TWO keys, and the schema is where a second provider lands.
  // `github`, `repo.providers.github.*` and the desktop releases owner/repo are
  // `omega migrate` rows instead, so a brand still carrying one hears about it.
  test('the repo block is provider + owner, and nothing else is declared', () => {
    const { SHARED_SCHEMA, REPO_PROVIDERS } = require('../../src/schema.js');
    const rules = new Map(SHARED_SCHEMA.map((entry) => [entry.path, entry]));
    const repoPaths = [...rules.keys()].filter((path) => path === 'repo' || path.startsWith('repo.'));

    assert.deepStrictEqual(repoPaths, ['repo', 'repo.provider', 'repo.owner']);
    assert.deepStrictEqual(rules.get('repo.provider').enum, REPO_PROVIDERS);
    assert.strictEqual(rules.get('repo.provider').type, 'string');
    assert.strictEqual(rules.get('repo.owner').type, 'string');

    // The presence-gate exclusion (docs/shared/config.md, Defaults &
    // self-healing): the BLOCK's presence is the switch, so a defaulted provider
    // would say a brand hosts its source somewhere when it declared nothing.
    assert.ok(!Object.prototype.hasOwnProperty.call(rules.get('repo.provider'), 'default'));

    assert.ok(!rules.has('github'), 'the separate GitHub identity block is retired, not declared');
  });

  test('hosting is declared on the WEB target only', () => {
    const { TARGET_SCHEMAS, HOSTING_PROVIDERS } = require('../../src/schema.js');
    const web = new Map(TARGET_SCHEMAS.web.map((entry) => [entry.path, entry]));

    assert.ok(web.has('hosting'));
    assert.deepStrictEqual(web.get('hosting.provider').enum, HOSTING_PROVIDERS);

    for (const [type, rules] of Object.entries(TARGET_SCHEMAS)) {
      if (type === 'web') continue;
      assert.ok(!rules.some((rule) => rule.path === 'hosting' || rule.path.startsWith('hosting.')), `${type} declares no hosting key: only a web target has a built site to serve`);
    }
  });

  test('the desktop releases block is a presence switch, with no repo to name', () => {
    const { TARGET_SCHEMAS } = require('../../src/schema.js');
    const paths = TARGET_SCHEMAS.desktop.map((rule) => rule.path);

    assert.ok(paths.includes('releases'));
    assert.ok(paths.includes('releases.enabled'));
    assert.ok(!paths.includes('releases.owner'), 'the releases repo derives: `<brand.id>-releases` under repo.owner');
    assert.ok(!paths.includes('releases.repo'), 'the releases repo derives: `<brand.id>-releases` under repo.owner');
  });

  // the schema was behind the desktop runtime. Every key the annotated
  // default carries (plus omega.authPersistence, which the client bridge reads)
  // owes a rule, so a typo in one of them is loud again instead of passing as a
  // feature nobody declared.
  test('the desktop target declares every key its runtime reads', () => {
    const { TARGET_SCHEMAS, SHARED_SCHEMA } = require('../../src/schema.js');
    const paths = new Set(TARGET_SCHEMAS.desktop.map((rule) => rule.path));

    for (const key of [
      'omega.authPersistence',
      'app.appId',
      'app.productName',
      'app.copyright',
      'app.languages',
      'app.darkModeSupport',
      'startup.openAtLogin.enabled',
      'startup.openAtLogin.mode',
      'autoUpdate.enabled',
      'autoUpdate.autoDownload',
      'autoUpdate.startupDelayMs',
      'autoUpdate.feedCheckIntervalMs',
      'autoUpdate.idleEvalIntervalMs',
      'autoUpdate.maxAgeMs',
      'remoteConfig.enabled',
      'remoteConfig.url',
    ]) {
      assert.ok(paths.has(key), `targets.desktop.${key} owes a schema rule`);
    }

    // `type` is EVERY target entry's key, so its one home is the shared
    // schema: declaring it per target would be four copies of one contract.
    assert.ok(SHARED_SCHEMA.some((rule) => rule.path === 'type'), 'every target entry declares its type');

    // No beta/update channels exist and nothing in the desktop runtime reads
    // one: `autoUpdate.channel` stays undeclared, and the annotated default
    // never offers it.
    assert.ok(!paths.has('autoUpdate.channel'), 'there are no update channels to declare');
  });

  test('backendProjectType reads the backend target entry, firebase unless it says custom', () => {
    assert.deepStrictEqual(BACKEND_PROJECT_TYPES, ['firebase', 'custom']);

    assert.strictEqual(backendProjectType({ projectType: 'custom' }), 'custom');
    assert.strictEqual(backendProjectType({ projectType: 'firebase' }), 'firebase');
    // An absent entry, an empty entry, and a nonsense value all read firebase —
    // the validator is what makes the nonsense loud; the reader never guesses a
    // brand OFF Cloud Functions.
    assert.strictEqual(backendProjectType(undefined), 'firebase');
    assert.strictEqual(backendProjectType({}), 'firebase');
    assert.strictEqual(backendProjectType({ projectType: 'render' }), 'firebase');
    // It reads a RESOLVED backend config the same way — the target entry's keys
    // land at the top level there.
    assert.strictEqual(backendProjectType({ brand: { id: 'b' }, projectType: 'custom' }), 'custom');
  });

  // Strictness keeps every documented escape hatch open only if it has a rule:
  // an undeclared block fails the load, so each one the desktop reads is typed.
  test('the documented override blocks are declared: desktop open subtrees, the backend MCP auth url', () => {
    const { TARGET_SCHEMAS } = require('../../src/schema.js');
    const rules = new Map(TARGET_SCHEMAS.desktop.map((rule) => [rule.path, rule]));

    for (const [path, type] of [['electronBuilder', 'object'], ['windows', 'object'], ['cdp', 'object'], ['fileAssociations', 'array'], ['protocols', 'array']]) {
      assert.strictEqual(rules.get(path)?.type, type, `targets.desktop.${path} owes a ${type} rule`);
      assert.strictEqual(rules.get(path).default, undefined, `${path} carries no default: the block is the brand's own`);
      assert.ok(rules.get(path).description, `${path} says what reads it`);
    }

    // The backend's one documented override: the MCP consumer auth URL
    const backend = new Map(TARGET_SCHEMAS.backend.map((rule) => [rule.path, rule]));
    assert.strictEqual(backend.get('mcp.authUrl')?.type, 'string', 'targets.backend.mcp.authUrl owes a rule');
  });

  test('the manager switches default ON in the schema; its Stripe and GA4 data keep no default', () => {
    const { SHARED_SCHEMA, configSections } = require('../../src/schema.js');
    const { schemaDefaults } = require('../../src/defaults.js');
    const rules = new Map(SHARED_SCHEMA.map((rule) => [rule.path, rule]));

    // Zero-data switches (case 2): default ON
    for (const path of ['enabled', 'server.enabled', 'assets.enabled', 'payment.enabled']) {
      assert.strictEqual(rules.get(path)?.type, 'boolean', `${path} owes a boolean rule`);
      assert.strictEqual(rules.get(path).default, true, `${path} defaults ON`);
    }
    const defaults = schemaDefaults();
    assert.strictEqual(defaults.enabled, true);
    assert.strictEqual(defaults.server.enabled, true);
    assert.strictEqual(defaults.assets.enabled, true);
    assert.strictEqual(defaults.payment.enabled, true);

    // Data the payment and analytics services write back: no framework answer
    for (const [path, type] of [
      ['payment.providers.stripe.updateAccountInfo', 'boolean'],
      ['payment.providers.stripe.radar', 'array'],
      ['payment.providers.stripe.radarConfirmed', 'boolean'],
      ['payment.providers.stripe.disputesConfirmed', 'boolean'],
      ['analytics.providers.google.timeZone', 'string'],
      ['analytics.providers.google.currency', 'string'],
      ['analytics.providers.google.enhancedMeasurement', 'object'],
    ]) {
      assert.strictEqual(rules.get(path)?.type, type, `${path} owes a ${type} rule`);
      assert.strictEqual(rules.get(path).default, undefined, `${path}: the manager's engine data is its default`);
    }

    // The brand switch is a scalar, never a namespace a page's `config:` overrides
    assert.ok(!configSections('web').includes('enabled'));
  });

  // A value more here would switch its feature on for every brand of a company, and one less
  // is asked again in each of them
  test('answerLevel: exactly the values one answer serves every brand with are saved for the company', () => {
    const { SHARED_SCHEMA, TARGET_SCHEMAS } = require('../../src/schema.js');
    const rules = [...SHARED_SCHEMA, ...Object.values(TARGET_SCHEMAS).flat()].filter((rule) => 'answerLevel' in rule);

    assert.deepStrictEqual([...new Set(rules.map((rule) => rule.path))].sort(), [
      'analytics.providers.google.accountId',
      'analytics.providers.tiktok.appId',
      'brand.address',
      'certificates.providers.apple.bundleIdPrefix',
      'cloud.billingAccount',
      'cloud.organizationId',
      'domain.providers',
      'listings.chrome.publisher',
    ]);
    assert.deepStrictEqual([...new Set(rules.map((rule) => rule.answerLevel))], ['company'], 'the field has one value');
  });

  test('schemaRule finds the rule of a path as a file spells it, inside a target entry of any name too', () => {
    const { schemaRule } = require('../../src/index.js');

    assert.strictEqual(schemaRule('cloud.billingAccount').path, 'cloud.billingAccount');
    assert.strictEqual(schemaRule('targets.addon.listings.chrome.publisher').path, 'listings.chrome.publisher');
    assert.strictEqual(schemaRule('targets.site.analytics.providers.google.accountId').path, 'analytics.providers.google.accountId');
    assert.strictEqual(schemaRule('cloud.unlisted'), undefined);
    assert.strictEqual(schemaRule('targets.addon.unlisted'), undefined);
  });

  // An owner reads a key's description, so it is a clean present-tense line.
  test('every schema description reads clean: no issue tag', () => {
    const { SHARED_SCHEMA, TARGET_SCHEMAS } = require('../../src/schema.js');
    const rules = [...SHARED_SCHEMA, ...Object.values(TARGET_SCHEMAS).flat()];
    const dirty = rules
      .filter((rule) => typeof rule.description === 'string')
      .filter((rule) => /\(#|#\d/.test(rule.description))
      .map((rule) => rule.path);

    assert.ok(rules.length > 200, 'the walk reaches every rule set');
    assert.deepStrictEqual(dirty, []);
  });
});
