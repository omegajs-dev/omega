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

const { findRetiredKeys, RETIRED_KEYS, RETIRED_PATHS, ConvertRefused } = require('../../../src/migrate/retired-keys.js');
const { RETIRED_ENV_KEYS, findRetiredEnvKeys } = require('../../../src/migrate/retired-env.js');
const { stageBrand, runMigrate, block } = require('../../lib/migrate-harness.js');

const VALID = { brand: { id: 'sandbox-brand', name: 'Sandbox Brand' } };

// One line per finding, the shape the migrate report prints
const lines = (config) => findRetiredKeys(config).map(({ path, replacement, why }) => `${path} → ${replacement}: ${why}`);

// A path row's reason, as the table writes it
const whyOf = (path) => RETIRED_PATHS[path].why;

// Each finding's path, replacement and reason, in path order
const findings = (config) => findRetiredKeys(config)
  .map(({ path, replacement, why }) => ({ path, replacement, why }))
  .sort((a, b) => a.path.localeCompare(b.path));

// The row at `path` fired, and its line carries every word given
function fired(config, path, ...words) {
  return lines(config).some((line) => line.startsWith(`${path} → `) && words.every((word) => line.includes(word)));
}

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

  test('the translation.exclude row CONVERTS: each skipped route becomes a negation', () => {
    const [finding] = findRetiredKeys({ ...VALID, translation: { exclude: ['docs', '/changelog/'] } });

    assert.deepStrictEqual(finding.convert(['docs', '/changelog/']), ['**', '!docs', '!changelog']);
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
        replacement: 'targets.desktop.platforms.windows (with its formats inside: platforms.windows.formats.nsis)',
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
      'repo.providers.github.org': 'repo.owner',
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
    assert.strictEqual(finding.convert('Acme'), 'Acme', 'the owner moves as it is');

    // The live spelling is clean
    assert.deepStrictEqual(findRetiredKeys({ ...VALID, repo: { provider: 'github', owner: 'Acme' } }), []);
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
    assert.strictEqual(finding.convert('Acme-Org'), 'Acme-Org', 'the owner moves as it is');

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
    assert.strictEqual(finding.convert('env:GH_SOCK'), 'GH_SOCK', 'the variable NAME moves, its prefix gone');
    assert.throws(() => finding.convert('env:'), ConvertRefused, 'env: with no name names no variable, so nothing moves');

    // The live spelling is clean
    assert.deepStrictEqual(findRetiredKeys({ ...VALID, seo: { github: { content: [{ name: 'fixture-tool', author: { tokenEnv: 'GH_SOCK' } }] } } }), []);
  });

  test('product limits and rateLimit name the features catalog, at their real array path', () => {
    const config = { ...VALID, payment: { products: [{ id: 'basic', name: 'Basic', limits: { saves: 100 }, rateLimit: 'monthly' }] } };

    assert.ok(fired(config, 'payment.products[0].limits', 'payment.products[].features'), lines(config).join(' | '));
    assert.ok(fired(config, 'payment.products[0].rateLimit', 'features.<id>.usage.pace'), lines(config).join(' | '));
  });

  test('a price spelled `amount` names `once`, at its real array path, and CONVERTS', () => {
    const config = { ...VALID, payment: { products: [{ id: 'kit', type: 'one-time', prices: { amount: 9.99 } }] } };
    const [finding] = findRetiredKeys(config);

    assert.ok(fired(config, 'payment.products[0].prices.amount', 'payment.products[].prices.once'), lines(config).join(' | '));
    assert.strictEqual(finding.convert(9.99), 9.99, 'the number moves as it is');

    // The live spelling is clean
    assert.deepStrictEqual(findRetiredKeys({ ...VALID, payment: { products: [{ id: 'kit', type: 'one-time', prices: { once: 9.99 } }] } }), []);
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
      'CHARGEBEE_SITE',
      'CHROME_EXTENSION_ID',
      'EDGE_PRODUCT_ID',
      'FIREFOX_EXTENSION_ID',
      'OAUTH2_GOOGLE_CLIENT_ID',
      'OAUTH2_GOOGLE_CLIENT_SECRET',
      'OMEGA_TEST_FIREBASE_ADMIN_KEY',
      'OMEGA_TEST_USER_UID',
      'PAYPAL_CLIENT_ID',
      'RECAPTCHA_SITE_KEY',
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

  test('an env-side rename names the new ENV key, not a config path', () => {
    for (const name of ['OAUTH2_GOOGLE_CLIENT_ID', 'OAUTH2_GOOGLE_CLIENT_SECRET']) {
      const row = RETIRED_ENV_KEYS[name];

      assert.strictEqual(row.home, 'env', `${name}: its replacement lives in .env`);
      assert.strictEqual(row.replacement, name.replace(/^OAUTH2_/, 'CONNECTIONS_'), `${name}: the prefix is the whole rename`);
    }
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
