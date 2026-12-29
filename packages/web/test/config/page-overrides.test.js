/**
 * The three namespaces: a page overrides omega.json5 under a `config:`
 * parent, `meta` is page machinery that never appears in the config file, and
 * the `site` global keeps build facts only.
 *
 * The membership rule runs BOTH ways: in the config file means under `config:`, never
 * restated bare, and not in the config file means not allowed under `config:`. A
 * typo there (`config: { them: … }`) would otherwise merge a key nothing reads and
 * change nothing, silently.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, casePage } = require('@omega.js/web/test');

const { configureOmega } = require('../../dist/index.js');
const { SITE_FACT_KEYS } = require('../../dist/config-sections.js');
const { buildSite, readBuildJson, readPageConfig, BARE } = require('../lib/build.js');

const bareData = JSON.parse(fs.readFileSync(path.join(BARE, 'site-data.json'), 'utf8'));

// A brand that runs the chat widget — the page-level override under test
// switches it off for ONE page.
const chatOn = {
  ...bareData,
  inbound: { chat: { providers: { chatsy: { enabled: true, agentId: 'agent-607' } } } },
};

/**
 * A one-page consumer whose index.md carries the given frontmatter lines.
 * @param {string[]} frontmatter
 * @param {string} [layout]
 * @returns {string} The consumer's src folder
 */
function makeConsumer(frontmatter, layout = 'blueprint/index') {
  const consumerDir = path.join(mkTmp('omega-pageconfig-'), 'src');
  fs.mkdirSync(path.join(consumerDir, 'pages'), { recursive: true });
  fs.writeFileSync(path.join(consumerDir, 'pages', 'index.md'), [
    '---',
    `layout: ${layout}`,
    'permalink: /',
    ...frontmatter,
    '---',
    '',
  ].join('\n'));
  return consumerDir;
}

// A site with each section on that a page can turn off
const allOn = {
  ...bareData,
  analytics: { providers: { google: { id: 'G-1' }, meta: { id: '1580' } } },
  captcha: { providers: { recaptcha: { siteKey: 'site-key' } } },
  cloud: { config: { apiKey: 'web-key', projectId: 'demo-switches' } },
  forms: { providers: { slapform: { formId: 'form-1' } } },
  inbound: chatOn.inbound,
  monitoring: { providers: { sentry: { dsn: 'https://key@o1.ingest.sentry.io/1' } } },
  payment: {
    currency: 'USD',
    products: [{ id: 'pro', name: 'Pro', type: 'subscription' }],
    providers: { stripe: { publishableKey: 'pk_test_1' }, paypal: { clientId: 'paypal-1' } },
  },
};

// What a page writes under `config:` → what it is given of that section, from the site's own.
// One with nothing left is an empty one, which every reader on a page takes as off.
const nothing = () => ({});
const PAGE_SWITCHES = [
  [{ monitoring: false }, nothing],
  [{ monitoring: { providers: { sentry: false } } }, nothing],
  [{ captcha: false }, nothing],
  [{ captcha: { providers: { recaptcha: false } } }, nothing],
  [{ payment: false }, nothing],
  [{ forms: false }, nothing],
  [{ inbound: false }, nothing],
  [{ cloud: false }, nothing],
  [{ payment: { providers: { stripe: false } } }, (site) => ({ ...site, providers: { paypal: { clientId: 'paypal-1' } } })],
  [{ analytics: { providers: { google: false } } }, (site) => ({ ...site, providers: { meta: { id: '1580' } } })],
];

// One build for all of them, since no case changes it: a page each, at its place in the list
let switched;
function switchedPages() {
  if (!switched) {
    const consumerDir = makeConsumer([]);
    PAGE_SWITCHES.forEach(([block], index) => {
      fs.writeFileSync(path.join(consumerDir, 'pages', `${index}.md`), `---\nlayout: core/root\npermalink: /${index}/\nconfig: ${JSON.stringify(block)}\n---\n`);
    });
    switched = buildSite(consumerDir, allOn, { environment: 'development' }, 'page-config-switches');
  }
  return switched;
}

describe('page-config-overrides', () => {
  test('a page `config:` block overrides the brand config for that page only', async () => {
    const consumerDir = makeConsumer([
      'config:',
      '  inbound:',
      '    chat:',
      '      providers:',
      '        chatsy:',
      '          enabled: false',
    ]);
    const pages = await buildSite(consumerDir, chatOn, { environment: 'development' }, 'page-config-chat-off');
    const html = pages.get('/');
    assert.ok(html, 'page built');
    assert.ok(!html.includes('href="https://chatsy.ai"'), 'the page config switched the chat preconnect off');
    // The site's snapshot plus THIS page's `config:` delta, the one line
    // head.html emits after the loader tag.
    const line = html.match(/Object\.assign\(self\.OMEGA_BUILD_JSON\.config,\s*(\{.*?\})\s*\);/s);
    assert.ok(line && line[1].includes('"inbound"'), 'the page emits its own delta line, naming the section it changed');
    const chatsy = readPageConfig(pages, html).inbound.chat.providers.chatsy;
    assert.strictEqual(chatsy.enabled, false, 'the page delta carries the page value');
    assert.strictEqual(chatsy.agentId, 'agent-607', 'the rest of the brand chat block still merges underneath');
    assert.strictEqual(readBuildJson(pages).config.inbound.chat.providers.chatsy.enabled, true, 'and the SITE snapshot is untouched: the delta is this page\'s alone');
  });

  test('with no page `config:`, the brand config stands', async () => {
    const consumerDir = makeConsumer([]);
    const pages = await buildSite(consumerDir, chatOn, { environment: 'development' }, 'page-config-chat-on');
    const html = pages.get('/');
    assert.ok(html.includes('href="https://chatsy.ai"'), 'the brand chat block still renders the preconnect');
    // A page that changes nothing about a section emits no delta for it: the
    // line after the loader tag names only what its own view really differs on
    // (this page's layout chain moves `theme`, and nothing else).
    const delta = html.match(/Object\.assign\(self\.OMEGA_BUILD_JSON\.config,\s*(\{.*?\})\s*\);/s);
    assert.ok(!delta || !delta[1].includes('"inbound"'), 'no page block, no chat delta');
    assert.strictEqual(readPageConfig(pages, html).inbound.chat.providers.chatsy.enabled, true, 'the snapshot carries the brand value');
  });

  test('a page that restates a site list, each item with its keys in another order, carries no config line of its own', async () => {
    const withProducts = {
      ...bareData,
      payment: { currency: 'USD', products: [{ id: 'basic', name: 'Basic', type: 'subscription' }, { id: 'pro', name: 'Pro', type: 'subscription' }] },
    };
    const consumerDir = makeConsumer([
      'config:',
      '  payment:',
      '    products:',
      '      - { type: subscription, name: Basic, id: basic }',
      '      - { type: subscription, name: Pro, id: pro }',
      // The one layout that moves no config section itself
    ], 'core/root');
    const pages = await buildSite(consumerDir, withProducts, { environment: 'development' }, 'page-config-restated-list');

    assert.ok(!pages.get('/').includes('Object.assign(self.OMEGA_BUILD_JSON.config'));
  });

  for (const [index, [block, given]] of PAGE_SWITCHES.entries()) {
    test(`a page that writes \`config: ${JSON.stringify(block)}\` is given the section as it turned it, never the site's own`, async () => {
      const pages = await switchedPages();
      const [section] = Object.keys(block);
      const site = readBuildJson(pages).config[section];

      assert.ok(Object.keys(site).length, 'the site itself has the section on');
      assert.deepStrictEqual(readPageConfig(pages, pages.get(`/${index}/`))[section], given(site));
    });
  }

  // The extension's token stands in that page's own address
  test('the page /token turns the recording of visits off for itself alone', async () => {
    const pages = await switchedPages();
    const ratesOn = (url) => {
      const { replaysSessionSampleRate, replaysOnErrorSampleRate } = readPageConfig(pages, pages.get(url)).monitoring.providers.sentry;
      return [replaysSessionSampleRate, replaysOnErrorSampleRate];
    };

    assert.deepStrictEqual({ token: ratesOn('/token'), signin: ratesOn('/signin') }, { token: [0, 0], signin: [undefined, undefined] });
  });

  /** What a page is given of `client`, for a brand that writes this under it and a page that writes that. */
  async function clientGiven(brands, pages) {
    // The one layout that moves no config section itself
    const consumerDir = makeConsumer([`config: ${JSON.stringify({ client: pages })}`], 'core/root');
    const built = await buildSite(consumerDir, { ...bareData, client: brands }, { environment: 'development' }, 'page-config-client-off');
    return readPageConfig(built, built.get('/')).client;
  }

  test('a client section the brand turned off with a bare `false` stays off under a page\'s own line about it, until the page turns it on', async () => {
    const quiet = { config: { autoRequest: 0 } };
    const brands = { pushNotifications: false };

    assert.strictEqual((await clientGiven(brands, { pushNotifications: quiet })).pushNotifications.enabled, false);
    assert.strictEqual((await clientGiven(brands, { pushNotifications: { ...quiet, enabled: true } })).pushNotifications.enabled, true);
  });

  for (const [named, brands] of [['`auth`, which has no switch of its own', { auth: false }], ['a key of the brand\'s own', { newsBar: false }]]) {
    test(`any other \`false\` under \`client\` reaches a page as the brand wrote it: ${named}`, async () => {
      const [key] = Object.keys(brands);

      assert.strictEqual((await clientGiven(brands, { pushNotifications: { config: { autoRequest: 0 } } }))[key], false);
    });
  }

  // A closing tag ends a script where it stands, and the pair of the last one makes a browser read past the script's end
  for (const [environment, tag] of [['development', '</script>'], ['production', '</script>'], ['production', '<!-- <script>']]) {
    test(`a setting that holds ${tag} reads as it was written, and none of it is shown, on a ${environment} page`, async () => {
      const setting = { first: `before ${tag} SETTING`, second: 'also set' };
      const consumerDir = makeConsumer([`config: ${JSON.stringify({ client: { newsBar: setting } })}`], 'core/root');
      fs.appendFileSync(path.join(consumerDir, 'pages', 'index.md'), 'The words of the page.\n');
      const pages = await buildSite(consumerDir, { ...bareData, client: { newsBar: { first: '' } } }, { environment }, 'page-config-script-tag');
      const html = pages.get('/');

      // The page as a visitor's browser loads it, its bundles left empty
      const { call } = await casePage({
        html,
        routes: {
          ...Object.fromEntries([...html.matchAll(/(?:src|href)=["']?(\/[^"'?\s>]+)/g)].map(([, address]) => [address, { body: '' }])),
          '/build.js': { body: pages.get('/build.js'), headers: { 'content-type': 'text/javascript' } },
        },
      });
      const { read, shown } = await call(() => ({ read: self.OMEGA_BUILD_JSON.config.client.newsBar, shown: document.body.innerText }));

      assert.deepStrictEqual(read, setting);
      assert.ok(shown.includes('The words of the page.') && !shown.includes('SETTING'), shown);
    });
  }

  test('restating a config section BARE in a page is a build error naming the file and the key', async () => {
    const consumerDir = makeConsumer([
      'theme:',
      '  main:',
      '    class: "smuggled"',
    ]);
    await assert.rejects(buildSite(consumerDir, bareData, { environment: 'development' }, 'page-config-bare-fail'), (error) => {
      // Eleventy wraps a preprocessor throw: the engine's message is down
      // the originalError/cause chain.
      const parts = [];
      for (let node = error; node; node = node.originalError || node.cause) parts.push(node.message);
      const message = parts.join(' | ');
      assert.match(message, /index\.md/, 'the error names the file');
      assert.match(message, /`theme`/, 'the error names the key');
      assert.match(message, /config:/, 'the error names the lane that replaced it');
      return true;
    });
  });

  // Nothing reads an access rule anywhere else, so a page that built with one would be open to everybody.
  for (const [named, lines] of [
    ['bare', ['auth:', '  config:', '    policy: authenticated']],
    ['right under `config:`', ['config:', '  auth:', '    config:', '      policy: authenticated']],
  ]) {
    test(`a page that says who may see it ${named} is a build error naming the file and the one place for it`, async () => {
      await assert.rejects(buildSite(makeConsumer(lines), bareData, { environment: 'development' }, 'page-config-access-fail'), (error) => {
        const parts = [];
        for (let node = error; node; node = node.originalError || node.cause) parts.push(node.message);
        const message = parts.join(' | ');
        assert.match(message, /index\.md/);
        assert.match(message, /`config\.client\.auth`/);
        return true;
      });
    });
  }

  test('a page still says under `config: auth:` which ways to sign in it offers', async () => {
    const consumerDir = makeConsumer(['config:', '  auth:', '    providers:', '      google: false', '      github: { enabled: true }']);
    const pages = await buildSite(consumerDir, bareData, { environment: 'development' }, 'page-config-providers');

    const { google, github } = readPageConfig(pages, pages.get('/')).auth.providers;
    assert.deepStrictEqual([google, github.enabled, github.id], [false, true, 'github.com']);
  });

  test('a key under `config:` that is not a config section is a build error naming the file and the key', async () => {
    const consumerDir = makeConsumer([
      'config:',
      '  headline: "not a section"',
    ]);
    await assert.rejects(buildSite(consumerDir, bareData, { environment: 'development' }, 'page-config-strict-fail'), (error) => {
      const parts = [];
      for (let node = error; node; node = node.originalError || node.cause) parts.push(node.message);
      const message = parts.join(' | ');
      assert.match(message, /index\.md/, 'the error names the file');
      assert.match(message, /`headline`/, 'the error names the key');
      assert.match(message, /omega\.json5/, 'the error names what `config:` holds');
      return true;
    });
  });

  // A `config:` that is not a MAP of sections is the loudest version of the same
  // mistake: `deepMerge` lets a null/array/scalar REPLACE the seeded config, so
  // resolved.config for that page stops being the brand config entirely and
  // every read under it renders empty. Each spelling fails naming the shape.
  for (const { label, lines, shape } of [
    { label: 'an empty key', lines: ['config:'], shape: /empty|null/i },
    { label: 'a list', lines: ['config:', '  - theme'], shape: /array/ },
    { label: 'a scalar', lines: ['config: "theme"'], shape: /string/ },
  ]) {
    test(`\`config:\` as ${label} is a build error naming the file and the shape`, async () => {
      const consumerDir = makeConsumer(lines);
      await assert.rejects(buildSite(consumerDir, bareData, { environment: 'development' }, `page-config-shape-${label.replace(/\s+/g, '-')}`), (error) => {
        const parts = [];
        for (let node = error; node; node = node.originalError || node.cause) parts.push(node.message);
        const message = parts.join(' | ');
        assert.match(message, /index\.md/, 'the error names the file');
        assert.match(message, /`config:`/, 'the error names the block');
        assert.match(message, shape, 'the error names the shape it received');
        return true;
      });
    });
  }

  test('a brand section with no schema rule is still config: `config:` takes it', async () => {
    const consumerDir = makeConsumer([
      'config:',
      '  brandOwn:',
      '    label: "page value"',
    ]);
    const withOwnSection = { ...bareData, brandOwn: { label: 'brand value', kept: 'yes' } };
    const pages = await buildSite(consumerDir, withOwnSection, { environment: 'development' }, 'page-config-brand-own');
    assert.ok(pages.get('/'), 'the page built: a key the brand config carries is a section');
  });

  test('`meta` is PAGE machinery: omega.json5 has no meta section, so the head falls back to the brand', async () => {
    const consumerDir = makeConsumer([
      'meta:',
      '  title: "Page title wins"',
    ]);
    // A leftover config `meta` block (the validator now refuses one) reaches
    // NOTHING: the engine seeds the walk from frontmatter alone.
    const leftover = { ...bareData, meta: { title: 'Config meta title', description: 'Config meta description' } };
    const pages = await buildSite(consumerDir, leftover, { environment: 'development' }, 'page-config-meta-bare');
    const html = pages.get('/');
    assert.ok(html.includes('<title>Page title wins</title>'), 'the page meta.title is the title');
    assert.ok(!html.includes('Config meta description'), 'no config meta section feeds the walk');
    assert.ok(html.includes(`content="${bareData.brand.description}"`), 'the description falls back to brand.description');
  });

  test('a page `meta:` left empty is a null, and it replaces the site-wide index seed', async () => {
    const offSearch = { ...bareData, meta: { index: false } };
    const robots = (html) => html.match(/<meta name="robots" content="([^"]*)"/)[1];

    const seeded = await buildSite(makeConsumer([]), offSearch, { environment: 'development' }, 'page-config-meta-seed');
    assert.strictEqual(robots(seeded.get('/')), 'noindex', 'the site seed takes a page with no meta off search');

    const emptied = await buildSite(makeConsumer(['meta:']), offSearch, { environment: 'development' }, 'page-config-meta-null');
    assert.strictEqual(robots(emptied.get('/')), 'index', 'the null page meta replaced the seed whole');
  });

  test('with no page meta at all, the head is the brand: brand.name and brand.description', async () => {
    const consumerDir = makeConsumer([]);
    const pages = await buildSite(consumerDir, bareData, { environment: 'development' }, 'page-config-meta-site');
    const html = pages.get('/');
    assert.ok(html.includes(`<title>${bareData.brand.name}</title>`), 'brand.name is the site-wide title default');
    assert.ok(html.includes(`content="${bareData.brand.description}"`), 'brand.description is the site-wide description default');
  });

  test('`resolved.config` is the WHOLE merged config, with the page block on top', async () => {
    const consumerDir = makeConsumer([
      'config:',
      '  brandOwn:',
      '    label: "page value"',
    ]);
    fs.appendFileSync(path.join(consumerDir, 'pages', 'index.md'), [
      '<p id="own">{{ resolved.config.brandOwn.label }}</p>',
      '<p id="kept">{{ resolved.config.brandOwn.kept }}</p>',
      '<p id="deep">{{ resolved.config.theme.id }}</p>',
      '<p id="brand">{{ resolved.config.brand.name }}</p>',
      '',
    ].join('\n'));
    const withOwnSection = { ...bareData, brandOwn: { label: 'brand value', kept: 'yes' } };
    const pages = await buildSite(consumerDir, withOwnSection, { environment: 'development' }, 'page-config-whole');
    const html = pages.get('/');
    assert.match(html, /id="own">page value</, 'the page block wins its own key');
    assert.match(html, /id="kept">yes</, 'every sibling key of the overridden section is still there');
    assert.match(html, /id="deep">classy</, 'a section the page never named rides along');
    assert.match(html, new RegExp(`id="brand">${bareData.brand.name}<`), 'the whole config is under it, not a filtered subset');
  });

  test('the `site` global carries BUILD FACTS only: every config section is on resolved.config', () => {
    const globals = {};
    const noop = () => {};
    const stub = {
      setLiquidOptions: noop,
      setIncludesDirectory: noop,
      amendLibrary: noop,
      addGlobalData: (name, value) => { globals[name] = value; },
      addPreprocessor: noop,
      addFilter: noop,
      addUrlTransform: noop,
      addTransform: noop,
      addTemplate: noop,
      addCollection: noop,
      addWatchTarget: noop,
      addPlugin: (plugin, ...args) => plugin(stub, ...args),
      on: noop,
      ignores: new Set(),
    };
    configureOmega(stub, {
      consumerDir: BARE,
      siteData: { ...bareData, analytics: { providers: { google: { id: 'G-1' } } }, payment: { products: [] } },
      environment: 'development',
      assetManifest: { js: { pages: {} }, css: { pages: {}, layouts: {} } },
    });

    const strays = Object.keys(globals.site).filter((key) => !SITE_FACT_KEYS.includes(key));
    assert.deepStrictEqual(strays, [], `site.${strays.join(', site.')} is config, not a build fact: it belongs in resolved.config `
      + '(a collection this brand declares is a legitimate site key too; the bare fixture declares none)');
  });
});
