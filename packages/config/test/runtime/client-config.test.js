/**
 * client-config.test.js: clientConfig(), the ONE browser-safe subset, and
 * mainConfig(), the same cut with what a desktop app's main process reads beside it.
 *
 * Every surface that bakes a config into something a person can open (web's page
 * chrome, a desktop app's bundles, every extension bundle) gets it from here: no
 * whole resolved config, no hand-written allow list. The schema's own two lists
 * are that decision, once.
 */

const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const { describe, test, ownEnv, mkTmp } = require('@omega.js/devkit/test');
const assert = require('node:assert/strict');
const { clientConfig, mainConfig, loadConfig, validateConfig, setAtPath, CLIENT_SECTIONS, MAIN_SECTIONS, CLIENT_FACT_KEYS, ANALYTICS_PROVIDERS } = require('../../src/index.js');
const { PACKAGES_DIR, parse, visit } = require('../../../devkit/test/lib/_production-source.js');

// The sections of RESOLVED that no page, window or main process has a use for
const BUILD_SECTIONS = [
  'account', 'repo', 'edge', 'certificates', 'domain', 'search', 'marketing', 'translation', 'platforms',
  'releases', 'listings', 'hosting', 'purgecss', 'collections', 'categories', 'targets', 'type',
];

// Every leaf a page, an app's window, an extension page or a desktop main process reads of the
// sections cut by their leaves, filled in
const READ = {
  analytics: { providers: { google: { id: 'G-1' }, meta: { id: '2285141245555388' }, tiktok: { id: 'DA4G5FRC77U2AAK83590' } } },
  app: { productName: 'Acme Desk' },
  captcha: { providers: { recaptcha: { siteKey: 'site-key' } } },
  company: { name: 'ITW', url: 'https://itw.com', credit: true, cloud: { config: { projectId: 'itw-prod' } } },
  monitoring: {
    providers: {
      sentry: {
        dsn: 'https://dsn', environment: 'staging', sampleRate: 0.5, tracesSampleRate: 0.2, replaysSessionSampleRate: 0.1,
        replaysOnErrorSampleRate: 1, bundlePatterns: ['/assets/js/'], attachScreenshot: true, scrubEmail: false,
      },
    },
  },
  payment: {
    currency: 'EUR',
    products: [{ id: 'pro', name: 'Pro', type: 'subscription', unitAmount: { monthly: 900 }, features: { requests: 100 } }],
    providers: { stripe: { publishableKey: 'pk_live' }, paypal: { clientId: 'paypal-client' }, chargebee: { site: 'acme' }, coinbase: { enabled: true } },
    winback: { enabled: true, percent: 40, duration: 'forever' },
  },
};

// What a desktop app's main process reads of them and no page does: whose push key it sends with
const READ_BY_MAIN = { company: { id: 'itw-creative-works' } };

// Every leaf beside those: the manager, the backend or a build alone reads it
const KEPT_OUT = [
  'analytics.enabled', 'analytics.providers.google.accountId', 'analytics.providers.google.propertyId', 'analytics.providers.google.timeZone',
  'analytics.providers.google.currency', 'analytics.providers.google.enhancedMeasurement', 'analytics.providers.meta.accountId',
  'analytics.providers.tiktok.accountId', 'analytics.providers.tiktok.appId',
  'app.appId', 'app.category', 'app.copyright', 'app.languages', 'app.darkModeSupport',
  'captcha.providers.recaptcha.enabled', 'captcha.providers.recaptcha.project', 'captcha.providers.recaptcha.domainsConfirmed',
  'company.images', 'company.webhooks', 'company.cloud.config.apiKey',
  'monitoring.enabled', 'monitoring.providers.sentry.org',
  'payment.enabled', 'payment.cartReminders', 'payment.providers.stripe.radar', 'payment.providers.stripe.radarConfirmed',
  'payment.providers.stripe.disputesConfirmed', 'payment.providers.stripe.updateAccountInfo',
];

/** A resolved config with all three: each leaf of READ and of READ_BY_MAIN, and a mark that says its own path in each of KEPT_OUT. */
function markedConfig() {
  const resolved = { ...RESOLVED(), ...structuredClone(READ) };
  Object.assign(resolved.company, READ_BY_MAIN.company);
  KEPT_OUT.forEach((leaf) => setAtPath(resolved, leaf, `kept out: ${leaf}`));

  return resolved;
}

// A resolved config with one key in every shape the gate has to judge.
const RESOLVED = () => ({
  // client sections
  brand: { id: 'acme', name: 'Acme', url: 'https://acme.com' },
  company: { id: 'itw-creative-works', name: 'ITW', url: 'https://itw.com', images: {}, cloud: { config: { apiKey: 'itw-web-key', projectId: 'itw-prod' } } },
  theme: { id: 'classy', appearance: 'dark' },
  analytics: { providers: { google: { id: 'G-1' } } },
  advertising: { providers: { adsense: { client: 'ca-pub-1' } } },
  captcha: { providers: { recaptcha: { siteKey: 'site-key' } } },
  monitoring: { enabled: true, providers: { sentry: { dsn: 'https://dsn' } } },
  connections: { twitch: { clientId: 'twitch-client' } },
  features: { requests: { name: 'Requests' } },
  payment: { providers: { stripe: { publishableKey: 'pk_live' } }, products: [] },
  client: { consent: { enabled: true }, auth: { config: { policy: 'authenticated' } } },
  listings: { chrome: { id: 'abcdefghijklmnopqrstuvwxyzabcdef' } },
  cloud: {
    provider: 'firebase',
    config: { apiKey: 'public-web-key', projectId: 'acme' },
    messaging: { vapidKey: 'vapid' },
    // Provisioning facts a browser has no use for
    billingAccount: '01ABCD-234567-89EFGH',
    organizationId: '123456789',
    apiSubdomain: true,
  },
  forms: { providers: { slapform: { enabled: false, formId: 'form-1', plan: 'pro', templateId: 'tpl-1' } } },
  inbound: {
    chat: { providers: { chatsy: { enabled: true, agentId: 'agent-1', settings: { button: {} }, plan: 'pro' } } },
    email: { providers: { postmark: { serverId: 'srv-1' } } },
  },
  auth: { providers: { twitter: { enabled: true, id: 'twitter.com', name: 'X', logo: 'x' } }, signup: { maxPerIpPerDay: 2 } },

  // build facts every surface composes
  runtime: 'browser-extension',
  environment: 'production',
  version: '3.1.4',
  buildTime: 1757000000000,
  target: 'extension',
  backend: false,
  url: 'https://acme.com',
  dev: { ports: { backend: 5002 }, origin: 'https://localhost:4001' },

  // sections the browser never sees
  account: { enabled: true, admins: [{ email: 'root@acme.com' }] },
  repo: { provider: 'github', owner: 'Acme-Org' },
  edge: { providers: { cloudflare: { zone: 'acme.com' } } },
  certificates: { providers: { apple: { teamId: 'TEAM' } } },
  domain: { namecheap: {} },
  search: { providers: { google: { property: 'acme.com' } } },
  marketing: { campaigns: {}, newsletter: {} },
  translation: { enabled: true, languages: ['es'] },
  platforms: { windows: { signing: 'cloud' } },
  releases: { enabled: true },
  restartManager: true,
  remoteScripts: true,
  hosting: { provider: 'github' },
  purgecss: { safelist: { standard: ['x'] } },
  collections: { docs: { field: 'doc.category' } },
  categories: ['privacy-security'],
  targets: { web: { type: 'web' }, extension: { type: 'extension' } },
  type: 'extension',
});

describe('client-config', () => {
  test('the client sections ride', () => {
    const client = clientConfig(RESOLVED());

    assert.deepStrictEqual(client.brand, { id: 'acme', name: 'Acme', url: 'https://acme.com' });
    assert.deepStrictEqual(client.theme, { id: 'classy', appearance: 'dark' });
    assert.deepStrictEqual(client.analytics.providers, { google: { id: 'G-1' } });
    assert.deepStrictEqual(client.advertising, { providers: { adsense: { client: 'ca-pub-1' } } });
    assert.deepStrictEqual(client.captcha, { providers: { recaptcha: { siteKey: 'site-key' } } });
    assert.deepStrictEqual(client.monitoring, { providers: { sentry: { dsn: 'https://dsn' } } });
    assert.deepStrictEqual(client.connections, { twitch: { clientId: 'twitch-client' } });
    assert.deepStrictEqual(client.features, { requests: { name: 'Requests' } });
    assert.deepStrictEqual(client.client, { consent: { enabled: true }, auth: { config: { policy: 'authenticated' } } });
  });

  test('every bake carries one capability entry per provider row, and providers only when configured', () => {
    const rows = Object.values(ANALYTICS_PROVIDERS);
    const configured = clientConfig(RESOLVED()).analytics;
    // A page fires events whether or not the brand configured a provider, so the rows ride every bake
    const bare = clientConfig({ brand: { id: 'acme' } }).analytics;

    for (const analytics of [configured, bare]) {
      const baked = Object.values(analytics.capabilities);

      assert.deepStrictEqual(baked.map((entry) => entry.id).sort(), rows.map((row) => row.id).sort(), 'one entry per row');
      for (const row of rows) {
        assert.deepStrictEqual(baked.find((entry) => entry.id === row.id), JSON.parse(JSON.stringify(row)), `${row.id} carries its row's fields`);
      }
    }

    assert.deepStrictEqual(configured.providers, { google: { id: 'G-1' } });
    assert.strictEqual(bare.providers, undefined, 'no analytics section, no providers');
  });

  test('a non-client section NEVER passes', () => {
    const client = clientConfig(RESOLVED());

    for (const section of [...BUILD_SECTIONS, 'restartManager', 'remoteScripts']) {
      assert.strictEqual(client[section], undefined, `${section} must never reach a browser`);
    }
  });

  test('a value only the manager or the backend reads reaches no page and no app, whatever section it stands in', () => {
    const held = (cut) => JSON.stringify(cut).match(/kept out: [\w.]+/g) || [];

    assert.deepStrictEqual(held(clientConfig(markedConfig())), []);
    assert.deepStrictEqual(held(mainConfig(markedConfig())), []);
  });

  test('every value a page or an app reads of those sections still reaches both', () => {
    const client = clientConfig(markedConfig());
    const main = mainConfig(markedConfig());

    for (const [section, read] of Object.entries(READ)) {
      // The provider table a page gets beside two of them is no value of the brand's
      const { capabilities, ...baked } = client[section];

      assert.deepStrictEqual(baked, read, `${section}, in a page`);
      assert.deepStrictEqual(main[section], { ...read, ...READ_BY_MAIN[section] }, `${section}, in a desktop app's main process`);
    }
  });

  test('a desktop app\'s main process gets the apps it sends to and its company\'s id, and a page, a window and an extension get neither', () => {
    const phone = { bundleId: 'com.acme.phone', name: 'Acme Phone', capabilities: ['APPLE_ID_AUTH'], push: ['sandbox'], pushFrom: ['backend', 'desktop'] };
    const watch = { bundleId: 'com.acme.watch', push: ['production'], pushFrom: ['backend'] };
    const resolved = (...apps) => ({
      ...RESOLVED(),
      certificates: { enabled: true, providers: { apple: { bundleIdPrefix: 'com.acme', capabilities: ['APPLE_ID_AUTH'], apps } } },
    });
    const main = mainConfig(resolved(phone, watch));

    // The app the backend alone sends to would show anyone who unpacks this one what else there is
    assert.deepStrictEqual(main.certificates, { providers: { apple: { apps: [{ bundleId: 'com.acme.phone', push: ['sandbox'], pushFrom: ['desktop'] }] } } });
    assert.strictEqual(main.company.id, 'itw-creative-works');
    // The app checks what it was packed with as it starts
    assert.deepStrictEqual(validateConfig(main, { target: 'desktop', decorated: true }).errors.filter((line) => /certificates|company/.test(line)), []);

    const client = clientConfig(resolved(phone, watch));
    assert.deepStrictEqual({ certificates: client.certificates, id: client.company.id }, { certificates: undefined, id: undefined });
    assert.strictEqual(mainConfig(resolved(watch)).certificates, undefined);
  });

  test('cloud rides its PUBLIC half only: the web config, not the GCP account', () => {
    const client = clientConfig(RESOLVED());

    // The Firebase web config is public by design, and the client boots from it
    assert.deepStrictEqual(client.cloud.config, { apiKey: 'public-web-key', projectId: 'acme' });
    assert.deepStrictEqual(client.cloud.messaging, { vapidKey: 'vapid' });
    // The provisioning facts stay in the build
    assert.strictEqual(client.cloud.billingAccount, undefined);
    assert.strictEqual(client.cloud.organizationId, undefined);
    assert.strictEqual(client.cloud.apiSubdomain, undefined);
    assert.strictEqual(client.cloud.provider, undefined);
  });

  test('the resolved company carries its project id to the browser', () => {
    const client = clientConfig(RESOLVED());

    // The client derives a Pages-hosted company's API address from it
    assert.deepStrictEqual(client.company.cloud.config, { projectId: 'itw-prod' });
  });

  test('forms and inbound ride the LEAVES the runtime reads, never their provisioning siblings', () => {
    const client = clientConfig(RESOLVED());

    // A form's switch rides beside its id: the page itself decides an off form
    assert.deepStrictEqual(client.forms, { providers: { slapform: { enabled: false, formId: 'form-1' } } });
    assert.deepStrictEqual(client.inbound, {
      chat: { providers: { chatsy: { enabled: true, agentId: 'agent-1', settings: { button: {} } } } },
    });
  });

  test('auth rides its sign-in providers, which a page names them by, never the cap on sign-ups beside them', () => {
    assert.deepStrictEqual(clientConfig(RESOLVED()).auth, { providers: { twitter: { enabled: true, id: 'twitter.com', name: 'X', logo: 'x' } } });
  });

  test('every build fact rides', () => {
    const resolved = RESOLVED();
    const client = clientConfig(resolved);

    assert.strictEqual(client.runtime, 'browser-extension');
    assert.strictEqual(client.environment, 'production');
    assert.strictEqual(client.version, '3.1.4');
    assert.strictEqual(client.buildTime, 1757000000000);
    assert.strictEqual(client.target, 'extension');
    assert.strictEqual(client.backend, false, 'that a brand has no backend is a fact too, never a key left out');
    assert.strictEqual(client.url, 'https://acme.com');
    assert.deepStrictEqual(client.dev, resolved.dev);
  });

  test('a secret-shaped key inside a client section FAILS the build', () => {
    const resolved = RESOLVED();
    resolved.connections.twitch.clientSecret = 'never-in-a-bundle';

    assert.throws(() => clientConfig(resolved), (error) => {
        assert.match(error.message, /connections\.twitch\.clientSecret/);
        assert.match(error.message, /\.env/);
        return true;
      });
  });

  test('a secret-shaped key in a NON-client section is nobody\'s business here', () => {
    const resolved = RESOLVED();
    resolved.edge.providers.cloudflare.apiToken = 'stays-in-the-build';

    assert.strictEqual(clientConfig(resolved).edge, undefined);
  });

  test('payment rides with its winback offer RESOLVED, so the dialog and the coupon agree', () => {
    const client = clientConfig(RESOLVED());

    assert.deepStrictEqual(client.payment.providers, { stripe: { publishableKey: 'pk_live' } });
    // The framework default (@omega.js/config's one home) is materialized here
    assert.strictEqual(client.payment.winback.enabled, true);
    assert.strictEqual(client.payment.winback.percent, 50);
    assert.strictEqual(client.payment.winback.duration, 'once');

    const off = clientConfig({ ...RESOLVED(), payment: { ...RESOLVED().payment, winback: false } });
    assert.deepStrictEqual(off.payment.winback, { enabled: false, percent: 50, duration: 'once' }, 'an offer switched off with `false` reaches the page off');
  });

  test('an empty resolved config answers the provider capabilities alone, never a throw', () => {
    for (const client of [clientConfig({}), clientConfig()]) {
      assert.deepStrictEqual(Object.keys(client), ['analytics'], 'nothing but the bake every page needs');
      assert.deepStrictEqual(Object.keys(client.analytics), ['capabilities']);
    }
  });

  test('the subset never aliases the resolved config: a caller mutation cannot reach it', () => {
    const resolved = RESOLVED();
    const client = clientConfig(resolved);

    client.brand.name = 'Mutated';
    assert.strictEqual(resolved.brand.name, 'Acme');
  });

  test('the flag is DECLARED once, in the schema', () => {
    assert.strictEqual(CLIENT_SECTIONS.theme, true);
    assert.strictEqual(CLIENT_SECTIONS.account, undefined);
    assert.ok(Array.isArray(CLIENT_SECTIONS.cloud));
  });

  test('the addresses that get a copy of each email reach no page and no app, and the rest of the brand reaches both', () => {
    const contact = { email: 'support@acme.com', phone: '+1 555 0100' };
    const brand = {
      id: 'acme',
      name: 'Acme',
      url: 'https://acme.com',
      description: 'Everything a coyote needs.',
      tagline: 'It works once.',
      type: 'Corporation',
      font: 'Inter-Bold',
      color: '#166534',
      address: { line1: '123 Main St', city: 'City', country: 'United States' },
      images: { brandmark: '/brandmark.png', social: '/social.png' },
    };
    const resolved = { ...RESOLVED(), brand: { ...brand, contact: { ...contact, carbonCopy: [{ email: 'audit@acme.com', name: 'Audit' }] } } };

    assert.deepStrictEqual(clientConfig(resolved).brand, { ...brand, contact });
    assert.deepStrictEqual(mainConfig(resolved).brand, { ...brand, contact });
  });
});

/**
 * The config path of one name under another's, given the path above it: anything's `config` is the
 * app's own, `omega.config` as much as the name `const { config } = omega` takes out.
 * @param {string[]|null} above - The path of what it stands under, null when that is no piece of the config.
 * @param {string} name - The key.
 * @returns {string[]|null} [] for the config itself, null for anything else.
 */
const under = (above, name) => (above ? [...above, name] : name === 'config' ? [] : null);

/**
 * The config path an expression reads, `omega.config.brand?.url` → ['brand', 'url'].
 * @param {object} node - The expression.
 * @param {Map<string, string[]>} held - The names that hold a piece of the config → that piece's path.
 * @returns {string[]|null} [] for the config itself, null for anything else.
 */
function configPath(node, held) {
  if (node?.type === 'ChainExpression') return configPath(node.expression, held);
  if (node?.type === 'LogicalExpression') return (node.operator !== '&&' && configPath(node.left, held)) || configPath(node.right, held);
  if (node?.type === 'Identifier') return held.get(node.name) || null;
  if (node?.type !== 'MemberExpression') return null;

  const above = configPath(node.object, held);
  const key = node.computed ? node.property.value : node.property.name;
  // A key only the run knows, `config[name]`, reads all that is above it
  return typeof key === 'string' ? under(above, key) : above;
}

/**
 * Every module a desktop app's main process and preload load, read as code. @omega.js/config stays
 * out: its functions judge the config of any target, the app's own check at its start included.
 * @returns {Map<string, object>} Each file → its tree.
 */
function mainModules() {
  const modules = new Map();
  const waiting = ['main.js', 'preload.js'].map((name) => path.join(PACKAGES_DIR, 'desktop', 'src', name));

  for (const file of waiting) {
    if (modules.has(file)) continue;
    modules.set(file, parse(fs.readFileSync(file, 'utf8')));
    visit(modules.get(file), (node) => {
      const loaded = (node.callee?.name === 'require' ? node.arguments[0] : node.source)?.value;
      if (!/^(\.|@omega\.js\/(?!config(\/|$)))/.test(loaded)) return;
      // The client's exports name its built copy, and its source is what this tree holds
      const target = fs.realpathSync(createRequire(file).resolve(loaded)).replace(/([\\/]client[\\/])dist([\\/])/, '$1src$2');
      if (/\.[cm]?js$/.test(target)) waiting.push(target);
    });
  }
  return modules;
}

/**
 * Every config path that code reads: off `<x>.config`, off a name that holds a piece of it, inside a
 * function it is handed to or that takes it out of its argument, and by its path, in a switch rule
 * (`onUnlessOff('autoUpdate.enabled')`) or in `getAtPath`.
 * @param {Map<string, object>} [modules] - Each file → its tree.
 * @returns {Map<string, string>} Each dotted path → the first place that reads it.
 */
function mainReads(modules = mainModules()) {
  const handed = new Map();
  for (const tree of modules.values()) {
    visit(tree, (node) => {
      if (node.type !== 'CallExpression') return;
      const at = node.arguments.findIndex((argument) => configPath(argument, new Map())?.length === 0);
      if (at !== -1) handed.set(node.callee.name || node.callee.property?.name, at);
    });
  }

  const reads = new Map();
  for (const [file, tree] of modules) {
    const held = new Map();
    const see = (at, node) => {
      if (at.length && !reads.has(at.join('.'))) reads.set(at.join('.'), `${path.relative(PACKAGES_DIR, file)}:${node.loc.start.line}`);
    };
    const hold = (pattern, at) => {
      if (pattern.type === 'Identifier' && at) held.set(pattern.name, at);
      if (pattern.type === 'AssignmentPattern') hold(pattern.left, at);
      if (pattern.type !== 'ObjectPattern') return;
      for (const property of pattern.properties.filter((each) => each.type === 'Property')) {
        const taken = under(at, property.key.name ?? property.key.value);
        if (taken) see(taken, property);
        hold(property.value, taken);
      }
    };

    visit(tree, (node) => {
      const made = node.init || node.value || node;
      const argument = handed.get((node.id || node.key)?.name);
      if (argument !== undefined && made.params?.[argument]) hold(made.params[argument], []);
      if (argument !== undefined && typeof made.arguments?.[0]?.value === 'string') see(made.arguments[0].value.split('.'), node);

      if (node.type === 'VariableDeclarator') hold(node.id, configPath(node.init, held));
      for (const parameter of node.params || []) hold(parameter, null);
      const read = node.type === 'MemberExpression' && configPath(node, held);
      if (read) see(read, node);

      if ((node.callee?.property || node.callee)?.name !== 'getAtPath') return;
      const [from, at] = node.arguments;
      const above = configPath(from, held);
      if (above && typeof at?.value === 'string') see([...above, ...at.value.split('.')], node);
    });
  }
  return reads;
}

describe('main-config', () => {
  test('a section on neither list stays out of a desktop app\'s main process', () => {
    const main = mainConfig({ ...RESOLVED(), windows: { main: { width: 900 } }, neverDeclared: { note: 'nobody let it in' } });

    assert.deepStrictEqual(main.windows, { main: { width: 900 } }, 'a section main reads rides');
    const kept = ['neverDeclared', ...BUILD_SECTIONS].filter((section) => section in main);
    assert.deepStrictEqual(kept, []);
  });

  test('a secret-shaped key inside a section main alone reads FAILS the build, naming it', () => {
    assert.throws(
      () => mainConfig({ ...RESOLVED(), windows: { main: { clientSecret: 'never-in-an-app' } } }),
      /windows\.main\.clientSecret/,
    );
  });

  test('the config check of the playground\'s desktop app passes on the config it is packed with', () => {
    // A temp home of its own: the playground's company resolves from no other case's registry line.
    const env = ownEnv({ OMEGA_HOME: mkTmp('omega-config-main-home-') });
    const { config } = loadConfig(path.join(PACKAGES_DIR, '..', 'brands', 'playground-omega', 'targets', 'desktop'), 'desktop', { env });
    const packed = mainConfig({ ...config, runtime: 'electron', environment: 'production', version: '1.0.0', buildTime: 1757000000000, target: 'desktop', backend: true });

    assert.deepStrictEqual(validateConfig(packed, { target: 'desktop', decorated: true }).errors, []);
  });

  test('a read of the config is found however it is spelled', () => {
    const spelled = {
      'omega.config.releases;': ['releases'],
      'const { config } = omega; config.releases;': ['releases'],
      'function z({ config }) { return config.releases; }': ['releases'],
      "omega.config['releases'];": ['releases'],
      "getAtPath(omega.config, 'releases.enabled');": ['releases.enabled'],
    };
    const readsOf = (source) => [...mainReads(new Map([[path.join(PACKAGES_DIR, 'spelled.js'), parse(source)]])).keys()];

    assert.deepStrictEqual(Object.fromEntries(Object.keys(spelled).map((source) => [source, readsOf(source)])), spelled);
  });

  test('every config path a desktop app\'s main process reads stands on a list, and it reads each row of its own', () => {
    const rowsOf = (list) => Object.entries(list).flatMap(([section, rule]) => (rule === true ? [section] : rule.map((leaf) => `${section}.${leaf}`)));
    const meet = (one, other) => `${one}.`.startsWith(`${other}.`) || `${other}.`.startsWith(`${one}.`);
    const reads = mainReads();
    const listed = [...rowsOf(CLIENT_SECTIONS), ...rowsOf(MAIN_SECTIONS), ...CLIENT_FACT_KEYS];

    const unlisted = [...reads].filter(([read]) => !listed.some((row) => meet(row, read)));
    assert.deepStrictEqual(unlisted, [], 'a packed app gets nothing there: the path needs a row, or the read goes');
    const unread = rowsOf(MAIN_SECTIONS).filter((row) => ![...reads.keys()].some((read) => meet(row, read)));
    assert.deepStrictEqual(unread, [], 'a row nothing reads is only one more thing an app shows');
  });
});
