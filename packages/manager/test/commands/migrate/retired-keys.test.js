/**
 * The migrate rule set: the retired config keys (NAMES walked at every depth,
 * exact PATHS from the root) and the retired `.env` keys. The loader knows none
 * of them; `omega migrate` reports each one and converts it with `--execute`.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');
const JSON5 = require('json5');

const { findRetiredKeys, replacementPath, RETIRED_KEYS, RETIRED_PATHS } = require('../../../src/migrate/retired-keys.js');
const { ConvertRefused } = require('../../../src/migrate/converters.js');
const { RETIRED_ENV_KEYS, findRetiredEnvKeys } = require('../../../src/migrate/retired-env.js');
const { stageBrand, runMigrate, block } = require('../../lib/migrate-harness.js');

const VALID = { brand: { id: 'sandbox-brand', name: 'Sandbox Brand' } };

// One line per finding, the shape the migrate report prints
const lines = (config) => findRetiredKeys(config).map(({ path, replacement, why }) => `${path} → ${replacement}: ${why}`);

// A path row's reason, as the table writes it
const whyOf = (path) => RETIRED_PATHS[path].why;

// Each finding's path, replacement and reason, in path order
const findings = (config, options) => findRetiredKeys(config, options)
  .map(({ path, replacement, why }) => ({ path, replacement, why }))
  .sort((a, b) => a.path.localeCompare(b.path));

// The writes each seo.index finding of a file converts to, the file's kind as the pass hands it
const seoIndexWrites = (config, kind = {}) => findRetiredKeys(config, { own: kind.name, types: kind.types })
  .filter((finding) => finding.path.endsWith('seo.index'))
  .map((finding) => finding.convert(false, { config, path: finding.path, to: 'targets.web.meta.index', ...kind }));

// The row at `path` fired, and its line carries every word given
function fired(config, path, ...words) {
  return lines(config).some((line) => line.startsWith(`${path} → `) && words.every((word) => line.includes(word)));
}

// What a converting row writes for `value` found at `path`, its destination `to`
const writesOf = (row, value, path, to) => row.convert(value, { config: {}, path, to });

const SEO_ITEM_ORG = `{
  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
  seo: {
    github: {
      content: [
        { name: 'fixture-tool', org: 'Acme-Org' },
      ],
    },
  },
  targets: { web: { type: 'web' } },
}
`;

describe('migrate-retired', () => {
  // ─── the config table ───
  test('every row names its replacement and why', () => {
    for (const [key, row] of [...Object.entries(RETIRED_KEYS), ...Object.entries(RETIRED_PATHS)]) {
      assert.strictEqual(typeof row.replacement, 'string', `${key}: names where the setting went`);
      assert.ok(row.why.length > 0, `${key}: says why`);
    }
  });

  test('parent is retired OUTRIGHT, and its last meaning is company.webhooks', () => {
    for (const value of [false, 'self', 'https://api.example.com', true]) {
      assert.ok(fired({ ...VALID, parent: value }, 'parent', 'company.webhooks'), `parent: ${value} names the new home`);
    }
  });

  test('the flat provider picks are retired: one providers block per role', () => {
    const config = {
      ...VALID,
      translation: { languages: ['es'], provider: 'chatgpt' },
      domain: { provider: 'namecheap', email: { provider: 'cloudflare' } },
      devlog: { enabled: true, provider: 'ghostii', orgs: ['x'] },
      certificates: { apple: { bundleIdPrefix: 'com.acme' } },
      payment: { processors: { stripe: { publishableKey: 'pk_test_x' } } },
    };

    for (const [path, replacement] of [
      ['translation.provider', 'translation.providers.<name>'],
      ['domain.provider', 'domain.providers.<registrar>'],
      ['domain.email.provider', 'domain.email.providers.<provider>'],
      ['devlog.provider', 'devlog.providers.ghostii'],
      ['devlog.orgs', 'devlog.providers.ghostii.orgs'],
      ['certificates.apple', 'certificates.providers.apple'],
      ['payment.processors', 'payment.providers'],
    ]) {
      assert.ok(fired(config, path, `→ ${replacement}:`), `${path} should name ${replacement}`);
    }
  });

  test('every converted monitoring + marketing leaf is retired by its exact path', () => {
    const config = {
      ...VALID,
      monitoring: {
        provider: 'sentry',
        org: 'acme-co',
        dsn: 'https://x@sentry.test/1',
        environment: 'production',
        sampleRate: 1,
        tracesSampleRate: 0.1,
        scrubEmail: true,
        attachScreenshot: false,
        bundlePatterns: ['/assets/js/'],
      },
      marketing: {
        campaigns: { provider: 'sendgrid', listId: 'lst_1' },
        newsletter: { provider: 'beehiiv', publicationId: 'pub_1' },
      },
      blog: { provider: 'ghostii' },
    };

    for (const [path, replacement] of [
      ['monitoring.provider', 'monitoring.providers.sentry'],
      ['monitoring.org', 'monitoring.providers.sentry.org'],
      ['monitoring.dsn', 'monitoring.providers.sentry.dsn'],
      ['monitoring.environment', 'monitoring.providers.sentry.environment'],
      ['monitoring.sampleRate', 'monitoring.providers.sentry.sampleRate'],
      ['monitoring.tracesSampleRate', 'monitoring.providers.sentry.tracesSampleRate'],
      ['monitoring.scrubEmail', 'monitoring.providers.sentry.scrubEmail'],
      ['monitoring.attachScreenshot', 'monitoring.providers.sentry.attachScreenshot'],
      ['monitoring.bundlePatterns', 'monitoring.providers.sentry.bundlePatterns'],
      ['marketing.campaigns.provider', 'marketing.campaigns.providers.sendgrid'],
      ['marketing.campaigns.listId', 'marketing.campaigns.providers.sendgrid.listId'],
      ['marketing.newsletter.provider', 'marketing.newsletter.providers.beehiiv'],
      ['marketing.newsletter.publicationId', 'marketing.newsletter.providers.beehiiv.publicationId'],
      ['blog.provider', 'blog.providers.ghostii'],
    ]) {
      assert.ok(fired(config, path, `→ ${replacement}:`), `${path} should name ${replacement}`);
    }
  });

  test('a retired NAME fires wherever it sits: shared level and inside a target', () => {
    assert.ok(fired({ ...VALID, web_manager: { auth: { enabled: true } } }, 'web_manager', 'client'));
    assert.ok(fired({ ...VALID, targets: { web: { web_manager: { chatsy: {} } } } }, 'targets.web.web_manager', 'client'));
    assert.ok(fired({ ...VALID, firebaseConfig: { projectId: 'acme' } }, 'firebaseConfig', 'cloud'));
    assert.ok(fired({ ...VALID, targets: { web: { client: { cookieConsent: { enabled: false } } } } }, 'targets.web.client.cookieConsent', 'client.consent'));
  });

  test('the current client key is untouched by the table', () => {
    const config = { ...VALID, targets: { web: { type: 'web', client: { auth: {}, chatsy: {}, consent: {} } } } };

    assert.deepStrictEqual(findRetiredKeys(config), []);
  });

  test('the legacy download and extension page maps name the blocks they derive from', () => {
    const config = {
      ...VALID,
      targets: { web: { type: 'web', download: { mac: { universal: 'https://acme.com/dl/mac' } }, extension: { chrome: 'https://acme.com/ext' } } },
    };

    assert.ok(fired(config, 'targets.web.download', 'targets.desktop.releases'));
    assert.ok(fired(config, 'targets.web.extension', 'targets.extension.listings'));
  });

  test('the four schema-less web sections are retired, one row each', () => {
    const config = {
      ...VALID,
      targets: {
        web: {
          type: 'web',
          favicon: { path: 'https://cdn.acme.com/favicon', 'theme-color': '#ffffff' },
          manifest: { name: 'Acme' },
          icons: { style: 'solid' },
          currency: 'USD',
        },
      },
    };

    const named = { favicon: 'assets/logo/brandmark.svg', manifest: 'site.webmanifest', icons: 'Font Awesome', currency: 'payment.currency' };
    for (const [key, replacement] of Object.entries(named)) {
      assert.ok(fired(config, `targets.web.${key}`, replacement), `${key} names what answers it now: ${lines(config).join(' | ')}`);
    }
  });

  test('the web redirect map, the webpack externals and the downloads mirror keys', () => {
    assert.ok(fired({ ...VALID, targets: { web: { redirects: [{ from: '/c/:id', to: '/code?id=:id' }] } } }, 'targets.web.redirects', 'edge.providers.cloudflare.rules.redirect'));
    assert.ok(fired({ ...VALID, targets: { desktop: { em: { webpack: { externals: ['better-sqlite3'] } } } } }, 'targets.desktop.em.webpack.externals', 'esbuild'));

    const mirror = { ...VALID, targets: { desktop: { downloads: { enabled: true, owner: 'Acme-Org', repo: 'download-server', tag: 'installer' } } } };
    for (const key of ['enabled', 'owner', 'repo', 'tag']) {
      assert.ok(fired(mirror, `targets.desktop.downloads.${key}`, 'one public releases repo per brand'), `downloads.${key} names the releases repo`);
    }
  });

  test('every de-branded top-level key names its new home', () => {
    const moved = {
      slapform: 'forms.providers.slapform',
      chatsy: 'inbound.chat.providers.chatsy',
      replyify: 'inbound.email.providers.replyify',
      cloudflare: 'edge.providers.cloudflare',
      recaptcha: 'captcha.providers.recaptcha',
      searchConsole: 'search.providers.searchConsole',
      gcp: 'cloud',
      firebase: 'cloud',
    };

    for (const [key, replacement] of Object.entries(moved)) {
      assert.ok(fired({ ...VALID, [key]: {} }, key, replacement), `${key} must name ${replacement}`);
    }

    assert.ok(fired({ ...VALID, advertising: { providers: { 'google-adsense': { client: 'ca-pub-1' } } } }, 'advertising.providers.google-adsense', 'advertising.providers.adsense'));
  });

  test('the retired adsense gates name the one switch', () => {
    for (const key of ['enabled', 'units']) {
      const config = { ...VALID, advertising: { providers: { adsense: { client: 'ca-pub-1', [key]: false } } } };
      assert.ok(fired(config, `advertising.providers.adsense.${key}`, 'advertising.providers.adsense', 'adsense has ONE switch'), `adsense.${key}`);
    }
  });

  test('config meta.title / meta.description are retired, and only as PATHS', () => {
    const config = { ...VALID, meta: { title: 'Site default', description: 'Site desc' } };
    assert.ok(fired(config, 'meta.title', 'brand.name'));
    assert.ok(fired(config, 'meta.description', 'brand.description'));
    assert.ok(fired({ ...VALID, targets: { web: { type: 'web', meta: { title: 'Site default' } } } }, 'targets.web.meta.title', 'brand.name'));

    // The analytics provider named `meta` keeps its name
    assert.deepStrictEqual(findRetiredKeys({ ...VALID, analytics: { providers: { meta: { id: '123' } } } }), []);
    assert.deepStrictEqual(findRetiredKeys({ ...VALID, targets: { web: { type: 'web', meta: { index: false } } } }), []);
  });

  test('seo.index and translation.exclude name their one-name homes', () => {
    assert.ok(fired({ ...VALID, seo: { index: false } }, 'seo.index', 'targets.web.meta.index'));
    assert.ok(fired({ ...VALID, translation: { exclude: ['docs'] } }, 'translation.exclude', 'translation.include'));
    assert.ok(fired({ ...VALID, targets: { web: { type: 'web', translation: { exclude: ['docs'] } } } }, 'targets.web.translation.exclude', 'translation.include'));
  });

  test('the seo.index row MOVES its value as it is to the meta.index of every web target it applied to', () => {
    assert.deepStrictEqual(seoIndexWrites({ ...VALID, seo: { index: false }, targets: { site: { type: 'web' }, api: { type: 'backend' } } }), [
      [{ path: 'targets.site.meta.index', value: false, from: ['seo.index'] }],
    ]);
    assert.deepStrictEqual(seoIndexWrites({ ...VALID, seo: { index: false }, targets: { a: { type: 'web' }, b: { type: 'web' } } }), [
      [{ path: 'targets.a.meta.index', value: false, from: ['seo.index'] }, { path: 'targets.b.meta.index', value: false, from: ['seo.index'] }],
    ], 'a base file declaring two web targets: the shared value applied to both');
    assert.deepStrictEqual(seoIndexWrites({ ...VALID, targets: { web: { type: 'web' }, community: { type: 'web', seo: { index: false } } } }), [
      [{ path: 'targets.community.meta.index', value: false, from: ['targets.community.seo.index'] }],
    ]);
  });

  test('the seo.index row at the root of an overlay or a company file moves under each web target the brand types give', () => {
    assert.deepStrictEqual(seoIndexWrites({ seo: { index: false } }, { types: { site: 'web', api: 'backend' } }), [
      [{ path: 'targets.site.meta.index', value: false, from: ['seo.index'] }],
    ]);
  });

  test('the seo.index row in a web target\'s own file lands at that file\'s root meta.index, and in its own entry at the entry\'s', () => {
    const own = { target: 'web', name: 'web', types: { web: 'web' } };

    assert.deepStrictEqual(seoIndexWrites({ seo: { index: false } }, own), [[{ path: 'meta.index', value: false, from: ['seo.index'] }]]);
    assert.deepStrictEqual(seoIndexWrites({ targets: { web: { type: 'web', seo: { index: false } } } }, own), [
      [{ path: 'targets.web.meta.index', value: false, from: ['targets.web.seo.index'] }],
    ]);
  });

  test('the seo.index row refuses where no web target reads it, so no write declares a target', () => {
    const refusal = 'no web target reads it where it sits, so it has no `meta.index` to move to: delete it by hand, then run `omega migrate --execute` again';
    const cases = [
      [{ ...VALID, seo: { index: false } }, {}],
      [{ ...VALID, seo: { index: false }, targets: { api: { type: 'backend' } } }, {}],
      [{ ...VALID, targets: { app: { type: 'desktop', seo: { index: false } } } }, {}],
      [{ seo: { index: false } }, { target: 'backend', name: 'api', types: { api: 'backend' } }],
    ];
    for (const [config, kind] of cases) {
      assert.throws(() => seoIndexWrites(config, kind), (error) => error instanceof ConvertRefused && error.message === refusal, JSON.stringify(config));
    }
  });

  test('the seo.index row refuses in the seo sidecar, which holds the seo section only', () => {
    const refusal = "config/seo.json5 holds the seo section only: write `meta.index` in the web target's entry of config/omega.json5 by hand and delete `index` here, then run `omega migrate --execute` again";

    assert.throws(() => seoIndexWrites({ seo: { index: false } }, { section: 'seo' }), (error) => error instanceof ConvertRefused && error.message === refusal);
  });

  // ─── a target's own file is that target's entry ───
  test('at the root of a web target\'s own file, an exact targets.web row fires first, its replacement as written', () => {
    const own = { own: 'site', types: { site: 'web' } };

    assert.deepStrictEqual(findings({ currency: 'EUR', extension: { chrome: 'x' }, download: { mac: 'x' }, favicon: { path: 'x' } }, own), [
      { path: 'currency', replacement: 'payment.currency', why: whyOf('targets.web.currency') },
      { path: 'download', replacement: 'targets.desktop.releases', why: whyOf('targets.web.download') },
      { path: 'extension', replacement: 'targets.extension.listings', why: whyOf('targets.web.extension') },
      { path: 'favicon', replacement: RETIRED_PATHS['targets.web.favicon'].replacement, why: whyOf('targets.web.favicon') },
    ]);
  });

  test('at the root of a target\'s own file, a shared row fires with its replacement as written', () => {
    assert.deepStrictEqual(findings({ devlog: { orgs: ['a'] } }, { own: 'api', types: { api: 'backend' } }), [
      { path: 'devlog.orgs', replacement: 'devlog.providers.ghostii.orgs', why: whyOf('devlog.orgs') },
    ]);
  });

  test('at the root of a desktop or backend own file, the per-type rows fire', () => {
    assert.deepStrictEqual(findings({ downloads: { repo: 'x' }, em: { webpack: { externals: ['a'] } } }, { own: 'app', types: { app: 'desktop' } }), [
      { path: 'downloads.repo', replacement: 'targets.desktop.releases.repo', why: whyOf('targets.desktop.downloads.repo') },
      { path: 'em.webpack.externals', replacement: RETIRED_PATHS['targets.desktop.em.webpack.externals'].replacement, why: whyOf('targets.desktop.em.webpack.externals') },
    ]);
    assert.deepStrictEqual(findings({ github: { repo: 'x' } }, { own: 'api', types: { api: 'backend' } }), [
      { path: 'github.repo', replacement: RETIRED_PATHS['targets.backend.github.repo'].replacement, why: whyOf('targets.backend.github.repo') },
    ]);
  });

  test('inside a target\'s own entry of its own file, a shared row fires as in the brand file\'s entry', () => {
    assert.deepStrictEqual(findings({ targets: { site: { type: 'web', devlog: { orgs: ['a'] } } } }, { own: 'site', types: { site: 'web' } }), [
      { path: 'targets.site.devlog.orgs', replacement: 'targets.site.devlog.providers.ghostii.orgs', why: whyOf('devlog.orgs') },
    ]);
  });

  test('a config key named like a built-in matches no row', () => {
    assert.deepStrictEqual(findRetiredKeys({ features: { constructor: { name: 'Builder' } } }), []);
    assert.deepStrictEqual(findRetiredKeys({ toString: 1 }), []);
    assert.deepStrictEqual(findRetiredKeys({ targets: { constructor: { seo: { index: false } } } }), []);
  });

  test('the translation.exclude row CONVERTS: each skipped route becomes a negation', () => {
    const [finding] = findRetiredKeys({ ...VALID, translation: { exclude: ['docs', '/changelog/'] } });

    assert.deepStrictEqual(writesOf(finding, ['docs', '/changelog/'], 'translation.exclude', 'translation.include'), [
      { path: 'translation.include', value: ['**', '!docs', '!changelog'], from: ['translation.exclude'] },
    ]);
  });

  test('every converting row names a key path to land at, and answers its writes', () => {
    for (const [key, row] of [...Object.entries(RETIRED_KEYS), ...Object.entries(RETIRED_PATHS)].filter(([, entry]) => entry.convert)) {
      assert.ok(replacementPath(row.replacement), `${key}: a converting row's replacement starts with a key path: ${row.replacement}`);
    }
  });

  test('the settings that land unchanged at a declared key MOVE as they are', () => {
    const unchanged = [
      ...['lookbackDays', 'orgs', 'excludeRepos', 'excludeCommits', 'excludeTopics', 'includePrivate', 'postPath', 'destinations', 'overrides'].map((key) => [`devlog.${key}`, `devlog.providers.ghostii.${key}`]),
      ...['org', 'dsn', 'environment', 'sampleRate', 'tracesSampleRate', 'scrubEmail', 'attachScreenshot', 'bundlePatterns'].map((key) => [`monitoring.${key}`, `monitoring.providers.sentry.${key}`]),
      ['marketing.campaigns.listId', 'marketing.campaigns.providers.sendgrid.listId'],
      ['marketing.newsletter.publicationId', 'marketing.newsletter.providers.beehiiv.publicationId'],
      ['targets.web.currency', 'payment.currency'],
      ['repo.org', 'repo.owner'],
      ['platforms.win', 'platforms.windows'],
      ['payment.processors', 'payment.providers'],
    ];

    for (const [path, to] of unchanged) {
      const value = { kept: [path] };
      assert.strictEqual(RETIRED_PATHS[path].replacement, to, `${path} names ${to}`);
      assert.deepStrictEqual(writesOf(RETIRED_PATHS[path], value, path, to), [{ path: to, value, from: [path] }], `${path} moves its value as it is`);
    }
  });

  test('a targets.<type> row fires inside the entry, on a target NAMED anything', () => {
    const config = {
      ...VALID,
      targets: {
        web: { type: 'web', meta: { title: 'Site default' }, redirects: [{ from: '/c/:id', to: '/code?id=:id' }] },
        community: { type: 'web', meta: { title: 'Site default' } },
        app: { type: 'desktop', downloads: { enabled: true } },
      },
    };

    assert.ok(fired(config, 'targets.web.meta.title', 'brand.name'));
    assert.ok(fired(config, 'targets.web.redirects', 'edge.providers.cloudflare.rules.redirect'));
    assert.ok(fired(config, 'targets.community.meta.title', 'brand.name'), 'the second web target fires at its real path');
    assert.ok(fired(config, 'targets.app.downloads.enabled', 'one public releases repo per brand'), 'the renamed desktop target fires too');

    // A type that owns no such row stays clean
    assert.deepStrictEqual(findRetiredKeys({ ...VALID, targets: { docs: { type: 'custom', meta: { title: 'Docs' } } } }), []);
  });

  // ─── a shared row inside a target entry ───
  test('a shared-level row fires on the same key inside a framework target entry, at its real path, its replacement inside the entry', () => {
    const config = { ...VALID, targets: { web: { type: 'web', cloudflare: { zone: 'abc' }, monitoring: { dsn: 'https://x@sentry.test/1' } } } };

    assert.deepStrictEqual(findings(config), [
      { path: 'targets.web.cloudflare', replacement: 'targets.web.edge.providers.cloudflare', why: whyOf('cloudflare') },
      { path: 'targets.web.monitoring.dsn', replacement: 'targets.web.monitoring.providers.sentry.dsn', why: whyOf('monitoring.dsn') },
    ]);
  });

  test('a targets.<type> row wins over the shared row the same key matches: one finding, its replacement as written', () => {
    const config = { ...VALID, targets: { web: { type: 'web', download: { mac: { universal: 'https://acme.test/mac' } } } } };

    assert.deepStrictEqual(findings(config), [
      { path: 'targets.web.download', replacement: 'targets.desktop.releases', why: whyOf('targets.web.download') },
    ]);
  });

  test('a targets.<type> row inside a web entry keeps its replacement as written: currency names payment.currency', () => {
    const config = { ...VALID, targets: { web: { type: 'web', currency: 'USD' } } };

    assert.deepStrictEqual(findings(config), [
      { path: 'targets.web.currency', replacement: 'payment.currency', why: whyOf('targets.web.currency') },
    ]);
  });

  test('a replacement already under targets, or in prose, prints as written inside a web entry', () => {
    const config = {
      ...VALID,
      targets: { web: { type: 'web', github: { user: 'acme' } }, community: { type: 'web', seo: { index: false } } },
    };

    assert.deepStrictEqual(findings(config), [
      { path: 'targets.community.seo.index', replacement: 'targets.web.meta.index', why: whyOf('seo.index') },
      { path: 'targets.web.github.user', replacement: 'nothing: the owner is `repo.owner`', why: whyOf('github.user') },
    ]);
  });

  test('a retired NAME inside a web entry names its replacement inside the entry, and inside a custom entry as written', () => {
    const at = (config, path) => findRetiredKeys(config).find((finding) => finding.path === path);

    const web = at({ ...VALID, targets: { web: { type: 'web', web_manager: { auth: { enabled: true } } } } }, 'targets.web.web_manager');
    assert.strictEqual(web?.replacement, 'targets.web.client');

    const custom = at({ ...VALID, targets: { docs: { type: 'custom', web_manager: { auth: { enabled: true } } } } }, 'targets.docs.web_manager');
    assert.strictEqual(custom?.replacement, 'client');
  });

  test('a custom target entry is not read as the shared level', () => {
    const config = { ...VALID, targets: { docs: { type: 'custom', meta: { title: 'Docs' }, cloudflare: { zone: 'abc' } } } };

    assert.deepStrictEqual(findRetiredKeys(config), []);
  });

  test('meta.title in a web entry and platforms.win in a desktop entry fire with their shared rows, each replacement under its entry', () => {
    const config = {
      ...VALID,
      targets: { web: { type: 'web', meta: { title: 'Site default' } }, desktop: { type: 'desktop', platforms: { win: { formats: ['nsis'] } } } },
    };

    assert.deepStrictEqual(findings(config), [
      {
        path: 'targets.desktop.platforms.win',
        replacement: 'targets.desktop.platforms.windows',
        why: whyOf('platforms.win'),
      },
      { path: 'targets.web.meta.title', replacement: 'targets.web.brand.name (and the page\'s own frontmatter `meta.title`)', why: whyOf('meta.title') },
    ]);
  });

  test('migrate --execute: translation.exclude inside a web target named community becomes its include, and a rerun changes nothing', async (t) => {
    const brand = stageBrand(`{
  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
  targets: {
    web: { type: 'web' },
    community: { type: 'web', translation: { exclude: ['docs'] } },
  },
}
`);
    const file = path.join(brand, 'config', 'omega.json5');

    const converted = await runMigrate(t, brand, { execute: true });
    const parsed = JSON5.parse(fs.readFileSync(file, 'utf8'));
    assert.deepStrictEqual(parsed.targets.community.translation, { include: ['**', '!docs'] }, converted.text);

    const written = fs.readFileSync(file, 'utf8');
    await runMigrate(t, brand, { execute: true });
    assert.strictEqual(fs.readFileSync(file, 'utf8'), written, 'the rerun leaves the file byte-identical');
  });

  test('migrate --execute: translation.exclude beside a different include in the same target is refused, both keys kept', async (t) => {
    const source = `{
  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
  targets: {
    web: { type: 'web' },
    community: { type: 'web', translation: { exclude: ['docs'], include: ['**', '!blog/**'] } },
  },
}
`;
    const brand = stageBrand(source);

    const { text } = await runMigrate(t, brand, { execute: true });

    assert.strictEqual(fs.readFileSync(path.join(brand, 'config', 'omega.json5'), 'utf8'), source, 'the file is untouched');
    assert.match(block(text, 'config/omega.json5'), /refused targets\.community\.translation\.exclude → targets\.community\.translation\.include/, text);
  });

  test('migrate: a brand whose only retired key is targets.web.cloudflare is told the cloudflare row inside the entry, and no by-hand line for it', async (t) => {
    const brand = stageBrand(`{
  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
  targets: { web: { type: 'web', cloudflare: { zone: 'abc' } } },
}
`);

    const { text } = await runMigrate(t, brand);

    assert.ok(text.includes(`remove targets.web.cloudflare → targets.web.edge.providers.cloudflare: ${whyOf('cloudflare')}`), text);
    assert.deepStrictEqual(text.split('\n').filter((line) => line.includes('targets.web.cloudflare') && line.includes('by hand')), [], text);
  });

  test('subdomains and oauth2 are NAME rows, walked at every depth', () => {
    assert.ok(fired({ ...VALID, brand: { ...VALID.brand, subdomains: ['admin', 'cdn'] } }, 'brand.subdomains', 'targets.web', "admin: { type: 'web' }"));
    assert.ok(fired({ ...VALID, targets: { admin: { type: 'web', brand: { subdomains: ['x'] } } } }, 'targets.admin.brand.subdomains', 'targets.web'));
    assert.ok(fired({ ...VALID, oauth2: { discord: { enabled: true } } }, 'oauth2', 'connections'));
    assert.ok(fired({ ...VALID, targets: { backend: { oauth2: { google: {} } } } }, 'targets.backend.oauth2', 'connections'));
  });

  test('every retired repo key names what replaced it', () => {
    const config = {
      ...VALID,
      repo: { providers: { github: { enabled: true, org: 'Acme-Org', repo: 'acme-site', shared: false, private: true } } },
      github: { user: 'acme', website: 'https://github.com/acme/acme-site' },
      targets: {
        web: { type: 'web' },
        api: { type: 'backend', github: { repo: 'acme-content' } },
        desktop: { type: 'desktop', releases: { owner: 'Acme-Binaries', repo: 'acme-bins' } },
      },
    };

    const rows = {
      'repo.providers.github': 'repo.owner',
      'repo.providers.github.repo': '<brand.id>-omega',
      'repo.providers.github.private': 'package.json `private` field',
      'repo.providers.github.shared': 'org profile',
      'repo.providers.github.enabled': 'presence of the `repo` block',
      'github.user': 'repo.owner',
      'github.website': '<brand.id>-<target name>',
      'targets.api.github.repo': '<brand.id>-<role>',
      'targets.desktop.releases.owner': '<brand.id>-releases',
      'targets.desktop.releases.repo': '<brand.id>-releases',
    };

    for (const [path, replacement] of Object.entries(rows)) {
      assert.ok(fired(config, path, replacement), `${path} must name ${replacement}: ${lines(config).join(' | ')}`);
    }
  });

  test('repo.org names repo.owner, and CONVERTS with the value as it is', () => {
    const config = { ...VALID, repo: { provider: 'github', org: 'Acme' } };
    const finding = findRetiredKeys(config).find((entry) => entry.path === 'repo.org');

    assert.ok(fired(config, 'repo.org', 'repo.owner'), lines(config).join(' | '));
    assert.deepStrictEqual(writesOf(finding, 'Acme', 'repo.org', 'repo.owner'), [{ path: 'repo.owner', value: 'Acme', from: ['repo.org'] }], 'the owner moves as it is');

    // The live spelling is clean
    assert.deepStrictEqual(findRetiredKeys({ ...VALID, repo: { provider: 'github', owner: 'Acme' } }), []);
  });

  test('the old repo block CONVERTS whole: its org is the owner, and it refuses an off block or one with no org', () => {
    const row = RETIRED_PATHS['repo.providers.github'];
    const move = (block) => writesOf(row, block, 'repo.providers.github', 'repo.owner');

    assert.deepStrictEqual(move({ org: 'acme-org', repo: 'acme-omega', shared: true }), [{ path: 'repo.owner', value: 'acme-org', from: ['repo.providers.github'] }]);
    assert.throws(() => move({ org: 'acme-org', enabled: false }), (error) => error instanceof ConvertRefused
      && error.message === "the block says enabled: false, and the repo block's presence is the switch now: delete the whole repo block by hand to keep the repo service off");
    for (const block of [{ repo: 'acme-omega' }, { org: '' }, { org: 7 }]) {
      assert.throws(() => move(block), (error) => error instanceof ConvertRefused && error.message === 'no org to move: write repo.owner by hand', JSON.stringify(block));
    }
  });

  test('migrate --execute: repo.org is CONVERTED to repo.owner, and no org is left', async (t) => {
    const brand = stageBrand(`{
  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
  repo: { provider: 'github', org: 'Acme' },
  targets: { web: { type: 'web' } },
}
`);
    const { text } = await runMigrate(t, brand, { execute: true });

    const parsed = JSON5.parse(fs.readFileSync(path.join(brand, 'config', 'omega.json5'), 'utf8'));
    assert.deepStrictEqual(parsed.repo, { provider: 'github', owner: 'Acme' }, `the owner moved, and org is gone: ${text}`);
  });

  test('migrate: an seo content item\'s org names seo.github.content[].owner, and --execute moves the value', async (t) => {
    const config = { ...VALID, seo: { github: { content: [{ name: 'fixture-tool', org: 'Acme-Org' }] } } };
    const finding = findRetiredKeys(config).find((entry) => entry.path === 'seo.github.content[0].org');
    assert.ok(fired(config, 'seo.github.content[0].org', '→ seo.github.content[].owner:'), lines(config).join(' | '));
    assert.deepStrictEqual(writesOf(finding, 'Acme-Org', finding.path, 'seo.github.content[0].owner'), [{ path: 'seo.github.content[0].owner', value: 'Acme-Org', from: [finding.path] }], 'the owner moves as it is');

    const brand = stageBrand(SEO_ITEM_ORG);
    const report = await runMigrate(t, brand);
    assert.match(block(report.text, 'config/omega.json5'), /due\s+move seo\.github\.content\[0\]\.org → seo\.github\.content\[0\]\.owner = "Acme-Org"/, report.text);

    const converted = await runMigrate(t, brand, { execute: true });
    const parsed = JSON5.parse(fs.readFileSync(path.join(brand, 'config', 'omega.json5'), 'utf8'));
    assert.deepStrictEqual(parsed.seo.github.content, [{ name: 'fixture-tool', owner: 'Acme-Org' }], `owner written, org gone: ${converted.text}`);
  });

  test('migrate --execute: an seo item carrying both org and owner is refused, never overwritten', async (t) => {
    const both = SEO_ITEM_ORG.replace("org: 'Acme-Org' }", "org: 'Acme-Org', owner: 'Other-Org' }");
    const brand = stageBrand(both);
    const { text, code } = await runMigrate(t, brand, { execute: true });

    assert.strictEqual(fs.readFileSync(path.join(brand, 'config', 'omega.json5'), 'utf8'), both, 'the file is untouched');
    assert.match(block(text, 'config/omega.json5'), /refused seo\.github\.content\[0\]\.org → seo\.github\.content\[0\]\.owner/, text);
    assert.ok(text.includes('delete one of the two by hand'), text);
    assert.strictEqual(code, 1);
  });

  test('an seo item\'s author.token names author.tokenEnv, and CONVERTS by dropping the env: prefix', () => {
    const config = { ...VALID, seo: { github: { content: [{ name: 'fixture-tool', author: { token: 'env:GH_SOCK' } }] } } };
    const finding = findRetiredKeys(config).find((entry) => entry.path === 'seo.github.content[0].author.token');

    assert.ok(fired(config, 'seo.github.content[0].author.token', '→ seo.github.content[].author.tokenEnv:'), lines(config).join(' | '));
    const to = 'seo.github.content[0].author.tokenEnv';
    assert.deepStrictEqual(writesOf(finding, 'env:GH_SOCK', finding.path, to), [{ path: to, value: 'GH_SOCK', from: [finding.path] }], 'the variable NAME moves, its prefix gone');
    assert.throws(() => writesOf(finding, 'env:', finding.path, to), ConvertRefused, 'env: with no name names no variable, so nothing moves');

    // The live spelling is clean
    assert.deepStrictEqual(findRetiredKeys({ ...VALID, seo: { github: { content: [{ name: 'fixture-tool', author: { tokenEnv: 'GH_SOCK' } }] } } }), []);
  });

  test('product limits CONVERT into the features catalog and the product map, at their real array path; rateLimit names the pace', () => {
    const config = { ...VALID, payment: { products: [{ id: 'basic', name: 'Basic', limits: { saves: 100 }, rateLimit: 'monthly' }] } };
    const finding = findRetiredKeys(config).find((entry) => entry.path === 'payment.products[0].limits');

    assert.ok(fired(config, 'payment.products[0].limits', 'payment.products[].features'), lines(config).join(' | '));
    assert.ok(fired(config, 'payment.products[0].rateLimit', 'features.<id>.usage.pace'), lines(config).join(' | '));
    assert.deepStrictEqual(finding.convert({ saves: 100 }, { config, path: finding.path, to: 'payment.products[0].features' }), [
      { path: 'payment.products[0].features', value: { saves: 100 }, from: ['payment.products[0].limits'] },
      { path: 'features.saves', value: { name: 'Saves', usage: {} } },
    ]);
  });

  test('an old product features LIST fires its row, and a features MAP never does', () => {
    const list = [{ id: 'support', name: 'Support', value: 'Email' }];

    assert.ok(fired({ ...VALID, payment: { products: [{ id: 'basic', features: list }] } }, 'payment.products[0].features', 'payment.products[].features'));
    assert.deepStrictEqual(findRetiredKeys({ ...VALID, payment: { products: [{ id: 'basic', features: { support: true } }] } }), []);
  });

  test('a product\'s `prices` names `unitAmount`, at its real array path, and the live spelling is clean', () => {
    const config = { ...VALID, payment: { products: [{ id: 'kit', type: 'one-time', prices: { amount: 9.99 } }] } };

    assert.ok(fired(config, 'payment.products[0].prices', 'payment.products[].unitAmount'), lines(config).join(' | '));
    assert.deepStrictEqual(findRetiredKeys({ ...VALID, payment: { products: [{ id: 'kit', type: 'one-time', unitAmount: { once: 999 } }] } }), []);
  });

  test('the save offer\'s `amount` names `unitAmount`, shared and in a target\'s entry, and the live spelling is clean', () => {
    const offering = (winback) => ({ ...VALID, payment: { winback }, targets: { web: { type: 'web', payment: { winback } } } });

    for (const path of ['payment.winback.amount', 'targets.web.payment.winback.amount']) {
      assert.ok(fired(offering({ amount: 7.5 }), path, 'payment.winback.unitAmount'), lines(offering({ amount: 7.5 })).join(' | '));
    }
    assert.deepStrictEqual(findRetiredKeys(offering({ unitAmount: 750 })), []);
  });

  test('the company file\'s old discovery roots, `brands`, are retired outright: the machine registry says where each brand sits', () => {
    const [finding] = findRetiredKeys({ ...VALID, brands: ['..'] });

    assert.strictEqual(finding.path, 'brands');
    assert.strictEqual(finding.replacement, 'nothing: the machine registry ~/.omega/brands.json says where each brand sits');
    assert.strictEqual(finding.convert, undefined, 'a removal, nothing to move');
  });

  test('platforms.win CONVERTS to platforms.windows with its settings as they are', () => {
    const config = { ...VALID, targets: { desktop: { type: 'desktop', platforms: { win: { signing: { strategy: 'cloud' } } } } } };
    const finding = findRetiredKeys(config).find((entry) => entry.path === 'targets.desktop.platforms.win');

    const to = 'targets.desktop.platforms.windows';
    assert.deepStrictEqual(writesOf(finding, { signing: { strategy: 'cloud' } }, finding.path, to), [{ path: to, value: { signing: { strategy: 'cloud' } }, from: [finding.path] }]);
  });

  test('platforms.linux.snap CONVERTS to its format: off is `false`, on keeps its settings without `enabled`, any other value is refused', () => {
    const config = { ...VALID, targets: { desktop: { type: 'desktop', platforms: { linux: { snap: true } } } } };
    const finding = findRetiredKeys(config).find((entry) => entry.path === 'targets.desktop.platforms.linux.snap');

    assert.strictEqual(finding.replacement, 'targets.desktop.platforms.linux.formats.snap');
    const snap = (value) => writesOf(finding, value, finding.path, finding.replacement).map((write) => write.value);
    assert.deepStrictEqual(snap({ enabled: true, confinement: 'strict' }), [{ confinement: 'strict' }]);
    assert.deepStrictEqual(snap({ enabled: false, grade: 'stable' }), [false]);
    assert.deepStrictEqual(snap(false), [false]);
    assert.deepStrictEqual(snap(true), [{}]);
    for (const value of ['yes', 1, null, ['strict']]) {
      assert.throws(() => snap(value), (error) => error instanceof ConvertRefused && error.message === 'platforms.linux.snap is neither an object nor a boolean; write platforms.linux.formats.snap by hand', JSON.stringify(value));
    }
  });

  test('the typed company name and parent wordmark name the resolved company', () => {
    const config = { ...VALID, brand: { ...VALID.brand, company: 'Acme Holdings Inc', images: { companyWordmark: '/wordmark.png' } } };

    assert.ok(fired(config, 'brand.company', 'company.name'));
    assert.ok(fired(config, 'brand.images.companyWordmark', 'company.images.wordmark'));
  });

  test('brand.contact.person is retired outright: one row for the block, deleted', () => {
    const config = { ...VALID, brand: { ...VALID.brand, contact: { email: 'support@acme.test', person: { name: 'Jane Doe, CEO', image: 'https://acme.test/jane.jpg' } } } };

    assert.ok(fired(config, 'brand.contact.person'), lines(config).join(' | '));
    assert.strictEqual(findRetiredKeys(config).length, 1, 'one row for the block, never one per leaf');

    // The contact block itself stays live
    assert.deepStrictEqual(findRetiredKeys({ ...VALID, brand: { ...VALID.brand, contact: { email: 'support@acme.test' } } }), []);
  });

  test('migrate --execute: brand.contact.person is deleted, and the contact email it sat beside survives', async (t) => {
    const brand = stageBrand(`{
  brand: {
    id: 'fixture-brand',
    name: 'Fixture Brand',
    url: 'https://fixture-brand.test',
    contact: { email: 'support@fixture-brand.test', person: { name: 'Jane Doe, CEO' } },
  },
  targets: { web: { type: 'web' } },
}
`);
    const report = await runMigrate(t, brand);
    assert.match(block(report.text, 'config/omega.json5'), /due\s+remove brand\.contact\.person → /, report.text);
    assert.strictEqual(report.code, 1, 'a due step is a loud exit');

    const converted = await runMigrate(t, brand, { execute: true });
    const parsed = JSON5.parse(fs.readFileSync(path.join(brand, 'config', 'omega.json5'), 'utf8'));
    assert.deepStrictEqual(parsed.brand.contact, { email: 'support@fixture-brand.test' }, `the person is gone: ${converted.text}`);
    assert.strictEqual(converted.code, undefined, converted.text);
  });

  test('migrate --execute: dataRequest is taken out of the brand\'s file, its target and the company\'s, and nothing is written in its place', async (t) => {
    const block = "{ queries: [{ collection: 'essays', where: [['owner', '==', '{uid}']] }] }";
    const brand = stageBrand(`{
  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
  company: { id: 'self' },
  dataRequest: ${block},
  targets: { web: { type: 'web' }, backend: { type: 'backend', dataRequest: ${block} } },
}
`);
    const files = [path.join(brand, 'config', 'omega.json5'), path.join(brand, 'company', 'config', 'omega.json5')];
    fs.mkdirSync(path.dirname(files[1]), { recursive: true });
    fs.writeFileSync(files[1], `{\n  dataRequest: ${block},\n  reviews: { enabled: true },\n}\n`);

    const { text } = await runMigrate(t, brand, { execute: true });

    const [ofBrand, ofCompany] = files.map((file) => JSON5.parse(fs.readFileSync(file, 'utf8')));
    assert.deepStrictEqual(ofBrand, {
      brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
      company: { id: 'self' },
      targets: { web: { type: 'web' }, backend: { type: 'backend' } },
    }, text);
    assert.deepStrictEqual(ofCompany, { reviews: { enabled: true } }, text);
    assert.ok(text.includes('dataRequest → targets.backend.records: '), `the report names where an exception goes: ${text}`);
  });

  test('the top-level adsense section and download map are rows too', () => {
    const config = {
      ...VALID,
      adsense: { accountId: 'pub-0000000000000000' },
      download: { mac: { universal: 'https://acme.test/mac' }, linux: { debian: 'https://acme.test/deb', snap: 'https://acme.test/snap' } },
    };

    assert.ok(fired(config, 'adsense', 'advertising.providers.adsense.client'), lines(config).join(' | '));
    assert.ok(fired(config, 'download', 'targets.desktop.releases'), lines(config).join(' | '));
    assert.strictEqual(findRetiredKeys(config).length, 2, 'one row per section, never one per leaf');

    // The live homes stay clean
    assert.deepStrictEqual(findRetiredKeys({ ...VALID, advertising: { providers: { adsense: { client: 'ca-pub-1' } } } }), []);
  });

  // ─── the .env table ───
  test('every retired env key names its replacement and why', () => {
    assert.deepStrictEqual(Object.keys(RETIRED_ENV_KEYS).sort(), [
      'BACKEND_MANAGER_ANTHROPIC_API_KEY',
      'BACKEND_MANAGER_KEY',
      'BACKEND_MANAGER_OPENAI_API_KEY',
      'BACKEND_MANAGER_WEBHOOK_KEY',
      'BEM_HTTPS_PORT',
      'BEM_TEST_RUNNER',
      'CHARGEBEE_SITE',
      'CHROME_EXTENSION_ID',
      'EDGE_PRODUCT_ID',
      'FIREFOX_EXTENSION_ID',
      'HCAPTCHA_SECRET',
      'OMEGA_ANTHROPIC_API_KEY',
      'OMEGA_OPENAI_API_KEY',
      'OMEGA_TEST_FIREBASE_ADMIN_KEY',
      'OMEGA_TEST_USER_UID',
      'PAYPAL_CLIENT_ID',
      'RECAPTCHA_SITE_KEY',
      'WIN_RUNNER_LOGON_ACCOUNT',
      'WIN_RUNNER_LOGON_PASSWORD',
    ]);

    for (const [name, row] of Object.entries(RETIRED_ENV_KEYS)) {
      assert.match(name, /^[A-Z][A-Z0-9_]*$/, `${name}: env names are SCREAMING_SNAKE_CASE`);
      assert.ok(typeof row.why === 'string' && row.why.length > 0, `${name}: says why`);

      // `null` is a key retired outright: a MECHANISM replaced it, not a value
      if (row.replacement === null) continue;

      assert.ok(typeof row.replacement === 'string' && row.replacement.length > 0, `${name}: names its new home`);
      if (row.home === 'env') assert.match(row.replacement, /^[A-Z][A-Z0-9_]*$/, `${name}: an env-side rename names an env key`);
    }
  });

  test('the AI twins and the backend-manager keys rename inside .env to their one name', () => {
    const renames = {
      OMEGA_OPENAI_API_KEY: 'OPENAI_API_KEY',
      BACKEND_MANAGER_OPENAI_API_KEY: 'OPENAI_API_KEY',
      OMEGA_ANTHROPIC_API_KEY: 'ANTHROPIC_API_KEY',
      BACKEND_MANAGER_ANTHROPIC_API_KEY: 'ANTHROPIC_API_KEY',
      BACKEND_MANAGER_KEY: 'OMEGA_ADMIN_KEY',
      BACKEND_MANAGER_WEBHOOK_KEY: 'OMEGA_WEBHOOK_KEY',
    };

    for (const [name, replacement] of Object.entries(renames)) {
      assert.deepStrictEqual(findRetiredEnvKeys({ [name]: 'x' }).map((row) => [row.key, row.replacement, row.home]), [[name, replacement, 'env']], name);
    }
  });

  test('the OAUTH2_ credentials rename to their CONNECTIONS_ name for every provider, a brand\'s own included', () => {
    const values = { OAUTH2_SPOTIFY_CLIENT_ID: 'a', OAUTH2_DISCORD_CLIENT_SECRET: 'b', OAUTH2_ACME_CLIENT_ID: 'c', OAUTH2_GOOGLE_CLIENT_ID: 'd', OAUTH2_GOOGLE_CLIENT_SECRET: 'e' };

    assert.deepStrictEqual(findRetiredEnvKeys(values).map((row) => [row.key, row.replacement, row.home]), Object.keys(values).map((key) => [key, key.replace(/^OAUTH2_/, 'CONNECTIONS_'), 'env']));
  });

  test('a name the family does not spell whole, or one left out on purpose, is never named', () => {
    for (const name of ['OAUTH2_REDIRECT_URI', 'MY_OAUTH2_GOOGLE_CLIENT_ID', 'OAUTH2_GOOGLE_CLIENT_ID_OLD', 'WIN_CSC_LINK']) {
      assert.deepStrictEqual(findRetiredEnvKeys({ [name]: 'x' }), [], name);
    }
  });

  test('the backend\'s old test-runner and https-port keys are retired outright, each saying why', () => {
    const found = findRetiredEnvKeys({ BEM_TEST_RUNNER: '1', BEM_HTTPS_PORT: '8443' });

    assert.deepStrictEqual(found.map((row) => [row.key, row.replacement]), [['BEM_TEST_RUNNER', null], ['BEM_HTTPS_PORT', null]]);
    for (const row of found) assert.ok(typeof row.why === 'string' && row.why.length > 0, `${row.key}: says why`);
  });

  test('the signing box\'s logon pair is retired outright', () => {
    for (const name of ['WIN_RUNNER_LOGON_ACCOUNT', 'WIN_RUNNER_LOGON_PASSWORD']) {
      assert.strictEqual(RETIRED_ENV_KEYS[name].replacement, null, name);
    }
  });

  // A name omega does not know goes to every target, so a filled line left there travels further
  test('migrate: an HCAPTCHA_SECRET line is named for deletion by hand, and the report exits 1', async (t) => {
    const brand = stageBrand("{ brand: { id: 'fixture-brand', name: 'Fixture Brand' }, targets: { backend: { type: 'backend' } } }\n");
    fs.writeFileSync(path.join(brand, '.env'), 'HCAPTCHA_SECRET="value-marker"\n');

    const { text, code } = await runMigrate(t, brand);

    assert.match(block(text, '.env'), /due\s+delete HCAPTCHA_SECRET by hand: retired outright, nothing replaces it \(.+\)/, text);
    assert.doesNotMatch(text, /value-marker/, 'a value never reaches the report');
    assert.strictEqual(code, 1);
  });

  test('the test-lane pair is retired outright, naming the mechanism', () => {
    for (const name of ['OMEGA_TEST_FIREBASE_ADMIN_KEY', 'OMEGA_TEST_USER_UID']) {
      assert.strictEqual(RETIRED_ENV_KEYS[name].replacement, null);
      assert.ok(RETIRED_ENV_KEYS[name].why.includes('a seeded persona from the backend emulator'), `${name}: names the seeded persona`);
    }
  });

  test('findRetiredEnvKeys reports only the keys a layer carries, in its own order', () => {
    const found = findRetiredEnvKeys({ GH_TOKEN: 'x', EDGE_PRODUCT_ID: '111', CHARGEBEE_SITE: 'acme' });

    assert.deepStrictEqual(found.map((row) => row.key), ['EDGE_PRODUCT_ID', 'CHARGEBEE_SITE']);
    assert.strictEqual(found[0].replacement, 'targets.<name>.listings.edge.id');
    assert.deepStrictEqual(findRetiredEnvKeys({ GH_TOKEN: 'x' }), [], 'a clean layer reports nothing');
    assert.deepStrictEqual(findRetiredEnvKeys({}), []);
  });

  test('a declared-but-empty line is still a retired line', () => {
    assert.deepStrictEqual(findRetiredEnvKeys({ RECAPTCHA_SITE_KEY: '' }).map((row) => row.key), ['RECAPTCHA_SITE_KEY']);
  });
});
