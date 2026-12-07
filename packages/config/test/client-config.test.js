/**
 * client-config.test.js: clientConfig(), the ONE browser-safe subset
 * ([#894](https://github.com/Omega-JS-Stack/omega/issues/894)).
 *
 * Three surfaces bake a config into a public artifact (web's page chrome,
 * desktop's renderer bundle, every extension bundle), and each one used to
 * decide what a browser may see on its own: desktop shipped the WHOLE resolved
 * config, the extension kept a hand-written allow list, web wired a subset
 * together in its engine and its foot include. This function is that decision,
 * once, off the schema's own `client` flag.
 */

const { describe, test, expect } = require('@omega.js/devkit/test');
const assert = require('node:assert');
const { clientConfig, CLIENT_SECTIONS, ANALYTICS_PROVIDERS } = require('../src/index.js');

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
  forms: { providers: { slapform: { formId: 'form-1', plan: 'pro', templateId: 'tpl-1' } } },
  inbound: {
    chat: { providers: { chatsy: { enabled: true, agentId: 'agent-1', settings: { button: {} }, plan: 'pro' } } },
    email: { providers: { postmark: { serverId: 'srv-1' } } },
  },

  // build facts every surface composes
  runtime: 'browser-extension',
  environment: 'production',
  version: '3.1.4',
  buildTime: 1757000000000,
  target: 'extension',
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
  test('the client sections ride whole', () => {
    const client = clientConfig(RESOLVED());

    expect(client.brand).toStrictEqual({ id: 'acme', name: 'Acme', url: 'https://acme.com' });
    expect(client.theme).toStrictEqual({ id: 'classy', appearance: 'dark' });
    expect(client.analytics.providers).toStrictEqual({ google: { id: 'G-1' } });
    expect(client.advertising).toStrictEqual({ providers: { adsense: { client: 'ca-pub-1' } } });
    expect(client.captcha).toStrictEqual({ providers: { recaptcha: { siteKey: 'site-key' } } });
    expect(client.monitoring).toStrictEqual({ enabled: true, providers: { sentry: { dsn: 'https://dsn' } } });
    expect(client.connections).toStrictEqual({ twitch: { clientId: 'twitch-client' } });
    expect(client.features).toStrictEqual({ requests: { name: 'Requests' } });
    expect(client.client).toStrictEqual({ consent: { enabled: true }, auth: { config: { policy: 'authenticated' } } });
    expect(client.listings).toStrictEqual({ chrome: { id: 'abcdefghijklmnopqrstuvwxyzabcdef' } });
  });

  test('every bake carries one capability entry per provider row, and providers only when configured', () => {
    const rows = Object.values(ANALYTICS_PROVIDERS);
    const configured = clientConfig(RESOLVED()).analytics;
    // A page fires events whether or not the brand configured a provider, so the rows ride every bake
    const bare = clientConfig({ brand: { id: 'acme' } }).analytics;

    for (const analytics of [configured, bare]) {
      const baked = Object.values(analytics.capabilities);

      expect(baked.map((entry) => entry.id).sort(), 'one entry per row').toStrictEqual(rows.map((row) => row.id).sort());
      for (const row of rows) {
        expect(baked.find((entry) => entry.id === row.id), `${row.id} carries its row's fields`).toStrictEqual(JSON.parse(JSON.stringify(row)));
      }
    }

    expect(configured.providers).toStrictEqual({ google: { id: 'G-1' } });
    expect(bare.providers, 'no analytics section, no providers').toBe(undefined);
  });

  test('a non-client section NEVER passes', () => {
    const client = clientConfig(RESOLVED());

    for (const section of [
      'account', 'repo', 'edge', 'certificates', 'domain', 'search', 'marketing', 'translation',
      'platforms', 'releases', 'restartManager', 'remoteScripts', 'hosting', 'purgecss',
      'collections', 'categories', 'targets', 'type',
    ]) {
      expect(client[section], `${section} must never reach a browser`).toBe(undefined);
    }
  });

  test('cloud rides its PUBLIC half only: the web config, not the GCP account', () => {
    const client = clientConfig(RESOLVED());

    // The Firebase web config is public by design, and the client boots from it
    expect(client.cloud.config).toStrictEqual({ apiKey: 'public-web-key', projectId: 'acme' });
    expect(client.cloud.messaging).toStrictEqual({ vapidKey: 'vapid' });
    // The provisioning facts stay in the build
    expect(client.cloud.billingAccount).toBe(undefined);
    expect(client.cloud.organizationId).toBe(undefined);
    expect(client.cloud.apiSubdomain).toBe(undefined);
    expect(client.cloud.provider).toBe(undefined);
  });

  test('the resolved company carries its Firebase block to the browser', () => {
    const client = clientConfig(RESOLVED());

    // The client derives a Pages-hosted company's API address from this projectId
    expect(client.company.cloud.config).toStrictEqual({ apiKey: 'itw-web-key', projectId: 'itw-prod' });
  });

  test('forms and inbound ride the LEAVES the runtime reads, never their provisioning siblings', () => {
    const client = clientConfig(RESOLVED());

    expect(client.forms).toStrictEqual({ providers: { slapform: { formId: 'form-1' } } });
    expect(client.inbound).toStrictEqual({
      chat: { providers: { chatsy: { enabled: true, agentId: 'agent-1', settings: { button: {} } } } },
    });
  });

  test('every build fact rides', () => {
    const resolved = RESOLVED();
    const client = clientConfig(resolved);

    expect(client.runtime).toBe('browser-extension');
    expect(client.environment).toBe('production');
    expect(client.version).toBe('3.1.4');
    expect(client.buildTime).toBe(1757000000000);
    expect(client.target).toBe('extension');
    expect(client.url).toBe('https://acme.com');
    expect(client.dev).toStrictEqual(resolved.dev);
    // The resolved company (#677) is a config section, and the browser reads it
    expect(client.company).toStrictEqual(resolved.company);
  });

  test('a secret-shaped key inside a client section FAILS the build', () => {
    const resolved = RESOLVED();
    resolved.connections.twitch.clientSecret = 'never-in-a-bundle';

    assert.throws(() => clientConfig(resolved), (error) => {
        expect(error.message).toMatch(/connections\.twitch\.clientSecret/);
        expect(error.message).toMatch(/\.env/);
        return true;
      });
  });

  test('a secret-shaped key in a NON-client section is nobody\'s business here', () => {
    const resolved = RESOLVED();
    resolved.edge.providers.cloudflare.apiToken = 'stays-in-the-build';

    expect(clientConfig(resolved).edge).toBe(undefined);
  });

  test('payment rides with its winback offer RESOLVED, so the dialog and the coupon agree', () => {
    const client = clientConfig(RESOLVED());

    expect(client.payment.providers).toStrictEqual({ stripe: { publishableKey: 'pk_live' } });
    // The framework default (@omega.js/config's one home) is materialized here
    expect(client.payment.winback.enabled).toBe(true);
    expect(client.payment.winback.percent).toBe(50);
    expect(client.payment.winback.duration).toBe('once');
  });

  test('an empty resolved config answers the provider capabilities alone, never a throw', () => {
    for (const client of [clientConfig({}), clientConfig()]) {
      expect(Object.keys(client), 'nothing but the bake every page needs').toStrictEqual(['analytics']);
      expect(Object.keys(client.analytics)).toStrictEqual(['capabilities']);
    }
  });

  test('the subset never aliases the resolved config: a caller mutation cannot reach it', () => {
    const resolved = RESOLVED();
    const client = clientConfig(resolved);

    client.brand.name = 'Mutated';
    expect(resolved.brand.name).toBe('Acme');
  });

  test('the flag is DECLARED once, in the schema', () => {
    expect(CLIENT_SECTIONS.brand).toBe(true);
    expect(CLIENT_SECTIONS.account).toBe(undefined);
    expect(Array.isArray(CLIENT_SECTIONS.cloud)).toBeTruthy();
  });
});
