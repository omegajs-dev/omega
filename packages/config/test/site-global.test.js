/**
 * site-global.test.js — toSiteGlobal() shaping of resolved configs.
 */

const { describe, test, expect } = require('@omega.js/devkit/test');
const { toSiteGlobal } = require('../src/site-global.js');

describe('site-global', () => {
  test('identity-maps content keys and strips machinery', () => {
    const resolved = {
      brand: { id: 'somiibo', name: 'Somiibo', url: 'https://somiibo.com' },
      theme: { id: 'classy', appearance: 'dark' },
      meta: { title: 'T', description: 'D' },
      analytics: { providers: { google: { id: 'G-1' } } },
      socials: { twitter: 'somiibo' },
      translation: { default: 'en', languages: ['en', 'es'] },
      customKey: { anything: true },
      targets: { web: { type: 'web' }, backend: { type: 'backend' } },
      enabled: true,
    };

    const site = toSiteGlobal(resolved);

    expect(site.brand.name).toBe('Somiibo');
    expect(site.theme.id).toBe('classy');
    expect(site.socials.twitter).toBe('somiibo');
    expect(site.customKey.anything).toBe(true); // any-key passthrough
    // Raw machinery never passes through — site.targets is the CURATED view (#85)
    expect(site.targets).not.toBe(resolved.targets);
    expect(site.targets).toStrictEqual({ web: { enabled: true }, backend: { enabled: true } });
    expect(site.enabled).toBe(undefined);
  });

  test('derives url from brand.url with explicit url winning', () => {
    expect(toSiteGlobal({ brand: { url: 'https://a.com' } }).url).toBe('https://a.com');
    expect(toSiteGlobal({ url: 'https://explicit.com', brand: { url: 'https://a.com' } }).url).toBe('https://explicit.com');
    expect(toSiteGlobal({}).url).toBe('');
    expect(toSiteGlobal({}).baseurl).toBe('');
    expect(toSiteGlobal({ baseurl: '/sub' }).baseurl).toBe('/sub');
  });

  test('does not mutate the input config', () => {
    const resolved = { brand: { url: 'https://a.com' }, targets: { web: { type: 'web' } } };
    const before = JSON.stringify(resolved);
    toSiteGlobal(resolved);
    expect(JSON.stringify(resolved)).toBe(before);
  });

  // ── curated site.targets (#85) ────────────────────────────────────────────
  test('exposes curated site.targets: presence + enabled, machinery absent', () => {
    const site = toSiteGlobal({
      brand: { id: 'acme' },
      targets: {
        web: { type: 'web' },
        backend: { type: 'backend' },
        desktop: { type: 'desktop', platforms: { win: { signing: { strategy: 'local' } } }, app: { category: 'utilities' } },
      },
    });

    expect(Object.keys(site.targets).sort()).toStrictEqual(['backend', 'desktop', 'web']);
    expect(site.targets.web.enabled).toBe(true);
    expect(site.targets.desktop.enabled).toBe(true);
    // Raw machinery never leaks through the curated view
    expect(site.targets.desktop.platforms).toBe(undefined);
    expect(site.targets.desktop.app).toBe(undefined);
  });

  test('derives the desktop releases URL: the brand\'s ONE releases repo (#799)', () => {
    const site = toSiteGlobal({
      brand: { id: 'omega-playground' },
      repo: { owner: 'Omega-JS-Stack' },
      targets: { desktop: { type: 'desktop', releases: {} } },
    });

    // `<brand.id>-releases`, the default @omega.js/config's releasesRepo owns: the
    // same address the desktop build bakes into app-update.yml.
    expect(site.targets.desktop.releasesUrl).toBe('https://github.com/Omega-JS-Stack/omega-playground-releases/releases/latest');
  });

  test('desktop releases URL: the address derives, with no override left to disagree with it (#883)', () => {
    const site = toSiteGlobal({
      brand: { id: 'acme', name: 'Acme App' },
      repo: { owner: 'Acme-Org' },
      // The retired owner/repo keys are inert: a config still carrying them (the
      // validator fails it) never moves the download surface.
      targets: { desktop: { type: 'desktop', releases: { owner: 'Acme-Binaries', repo: 'acme-bins' } } },
    });

    // The hub and every direct-download URL come from the same releasesRepo call
    // @omega.js/desktop bakes into the publish block, so they cannot disagree.
    expect(site.targets.desktop.releasesUrl).toBe('https://github.com/Acme-Org/acme-releases/releases/latest');
    expect(site.targets.desktop.downloads.mac.dmg).toBe('https://github.com/Acme-Org/acme-releases/releases/latest/download/Acme-App-mac-dmg.dmg');
  });

  test('desktop releases URL omitted without a repo owner', () => {
    const site = toSiteGlobal({ brand: { id: 'acme' }, targets: { desktop: { type: 'desktop', releases: {} } } });
    expect(site.targets.desktop.enabled).toBe(true);
    expect(site.targets.desktop.releasesUrl).toBe(undefined);
  });

  // ── per-format direct downloads (#620, #867) ─────────────────────────────
  test('derives a download URL per FORMAT, beside the releases hub', () => {
    const site = toSiteGlobal({
      brand: { id: 'acme', name: 'Acme App' },
      repo: { owner: 'Acme-Org' },
      targets: { desktop: { type: 'desktop', releases: {} } },
    });

    // /releases/latest/download/<asset> resolves only because the asset name
    // carries no version — the whole point of #620.
    expect(site.targets.desktop.downloads).toStrictEqual({
      mac: { dmg: 'https://github.com/Acme-Org/acme-releases/releases/latest/download/Acme-App-mac-dmg.dmg' },
      windows: { nsis: 'https://github.com/Acme-Org/acme-releases/releases/latest/download/Acme-App-windows-nsis.exe' },
      linux: {
        deb: 'https://github.com/Acme-Org/acme-releases/releases/latest/download/Acme-App-linux-deb.deb',
        appimage: 'https://github.com/Acme-Org/acme-releases/releases/latest/download/Acme-App-linux-appimage.AppImage',
        // A store format links the store, because the store holds the file, under brand.id
        snap: 'https://snapcraft.io/acme',
      },
    });
    expect(site.targets.desktop.releasesUrl, 'the hub stays — the direct URLs sit BESIDE it').toBe('https://github.com/Acme-Org/acme-releases/releases/latest');
  });

  test('the artifact names are the packager\'s own — app.productName wins over brand.name', () => {
    const { desktopArtifactNames } = require('../src/platforms.js');
    const site = toSiteGlobal({
      brand: { id: 'acme', name: 'Acme App' },
      repo: { owner: 'Acme-Org' },
      targets: { desktop: { type: 'desktop', app: { productName: 'Acme Studio' }, releases: {} } },
    });

    // One rule, two readers: @omega.js/desktop's build-config writes THESE names
    // into electron-builder.yml.
    const names = desktopArtifactNames('Acme Studio');
    expect(site.targets.desktop.downloads.mac.dmg.endsWith(`/${names.mac.dmg}`)).toBeTruthy();
    expect(names.mac.dmg).toBe('Acme-Studio-mac-dmg.dmg');
  });

  test('no product name, no direct URLs — a guessed filename is a dead button', () => {
    const site = toSiteGlobal({
      brand: { id: 'acme' },
      repo: { owner: 'Acme-Org' },
      targets: { desktop: { type: 'desktop', releases: {} } },
    });

    expect(site.targets.desktop.downloads).toBe(undefined);
    expect(site.targets.desktop.releasesUrl, 'the hub still answers').toBeTruthy();
  });

  test('the direct URLs survive the second toSiteGlobal pass', () => {
    const once = toSiteGlobal({
      brand: { id: 'acme', name: 'Acme App' },
      repo: { owner: 'Acme-Org' },
      targets: { desktop: { type: 'desktop', releases: {} } },
    });
    const twice = toSiteGlobal(once);

    // Pass two sees the curated view: no app block, no brand-derived product
    // name to re-derive from. The curated URLs are the authority.
    expect(twice).toStrictEqual(once);
  });

  // ── the releases opt-in gate (#124) ───────────────────────────────────────
  test('a bare desktop target derives nothing — no releases config, no links', () => {
    const site = toSiteGlobal({
      brand: { id: 'acme' },
      repo: { owner: 'Acme-Org' },
      targets: { desktop: { type: 'desktop', app: { category: 'utilities' } } },
    });

    expect(site.targets.desktop).toStrictEqual({ enabled: true });
    expect(site.download).toBe(undefined);
  });

  test('a present releases block opts in (enabled defaults true)', () => {
    const url = 'https://github.com/Acme-Org/acme-releases/releases/latest';
    const base = { brand: { id: 'acme' }, repo: { owner: 'Acme-Org' } };

    for (const releases of [{}, { enabled: true }, { repo: 'acme-releases' }]) {
      const site = toSiteGlobal({ ...base, targets: { desktop: { type: 'desktop', releases } } });
      expect(site.targets.desktop.releasesUrl).toBe(url);
    }
  });

  test('releases.enabled false always suppresses the derivation', () => {
    const site = toSiteGlobal({
      brand: { id: 'acme' },
      repo: { owner: 'Acme-Org' },
      targets: { desktop: { type: 'desktop', releases: { enabled: false, repo: 'update-server' } } },
    });

    expect(site.targets.desktop, 'no releasesUrl — the download page has nothing to point at').toStrictEqual({ enabled: true });
  });

  test('double application is idempotent for a bare and a suppressed desktop target', () => {
    for (const desktop of [{}, { releases: { enabled: false, repo: 'update-server' } }]) {
      const once = toSiteGlobal({
        brand: { id: 'acme' },
        repo: { owner: 'Acme-Org' },
        targets: { desktop },
      });
      const twice = toSiteGlobal(once);

      expect(once.targets.desktop.releasesUrl).toBe(undefined);
      expect(twice).toStrictEqual(once);
    }
  });

  test('#886: the curated facts key off the entry TYPE, not the name', () => {
    // A brand may name its desktop target anything; the type is what says which
    // facts it carries, so the renamed target still derives its downloads.
    const config = {
      brand: { id: 'acme', name: 'Acme' },
      repo: { owner: 'Acme-Org' },
      targets: {
        web: { type: 'web' },
        app: { type: 'desktop', releases: {} },
        addon: { type: 'extension', listings: { chrome: { url: 'https://store/x' } } },
      },
    };

    const site = toSiteGlobal(config);

    expect(site.targets.app.releasesUrl).toBe('https://github.com/Acme-Org/acme-releases/releases/latest');
    expect(site.targets.app.downloads.mac.dmg.endsWith('.dmg')).toBeTruthy();
    expect(site.targets.addon.listings).toStrictEqual({ chrome: { url: 'https://store/x' } });
    expect(site.targets.web).toStrictEqual({ enabled: true });
    expect(site.targets.desktop, 'nothing is keyed by the type word').toBe(undefined);

    // ...and the second pass over the curated view keeps them (idempotence)
    expect(toSiteGlobal(site)).toStrictEqual(site);
  });

  test('exposes extension listings on site.targets.extension', () => {
    const site = toSiteGlobal({
      brand: { id: 'acme' },
      targets: {
        extension: { type: 'extension',
          listings: {
            chrome: { url: 'https://chromewebstore.google.com/detail/x', state: 'live' },
            firefox: { url: 'https://addons.mozilla.org/x' },
          },
        },
      },
    });

    expect(site.targets.extension.listings.chrome.url).toBe('https://chromewebstore.google.com/detail/x');
    expect(site.targets.extension.listings.chrome.state).toBe('live');
    expect(site.targets.extension.listings.firefox.url).toBe('https://addons.mozilla.org/x');
  });

  // ── the curated view is the ONE home (#610): no derived page maps ──
  test('#610: the site data carries NO download or extension page map — site.targets is the only home', () => {
    const site = toSiteGlobal({
      brand: { id: 'omega-playground' },
      repo: { owner: 'Omega-JS-Stack' },
      targets: {
        desktop: { type: 'desktop', releases: {} },
        extension: { type: 'extension', listings: { chrome: { url: 'https://chromewebstore.google.com/detail/x', state: 'live' } } },
      },
    });

    // Two homes for one fact is what #610 closed: the /download page, the
    // /extension page and the shortlink generator all read site.targets now.
    expect(site.download, 'no derived download map').toBe(undefined);
    expect(site.extension, 'no derived extension map').toBe(undefined);
    expect(site.targets.desktop.releasesUrl, 'the desktop releases URL is the ONE download fact').toBe('https://github.com/Omega-JS-Stack/omega-playground-releases/releases/latest');
    expect(site.targets.extension.listings, 'the store listings are the ONE extension fact').toStrictEqual({ chrome: { url: 'https://chromewebstore.google.com/detail/x', state: 'live' } });
  });

  test('#610: a config still carrying the legacy keys keeps nothing — they are not site data', () => {
    const site = toSiteGlobal({
      brand: { id: 'acme' },
      download: { mac: { dmg: 'https://acme.com/dl/mac' } },
      extension: { chrome: 'https://acme.com/ext' },
      targets: { desktop: { type: 'desktop', releases: {} } },
    });

    // The identity map still copies whatever the config carries — the validator
    // is what refuses the keys; nothing DERIVES into them any more.
    expect(site.targets.desktop.enabled).toBe(true);
  });

  test('double application is idempotent — the build pipeline applies toSiteGlobal twice', () => {
    const resolved = {
      brand: { id: 'acme' },
      repo: { owner: 'Acme-Org' },
      targets: {
        desktop: { type: 'desktop', releases: {} },
        extension: { type: 'extension', listings: { chrome: { url: 'https://store/x', state: 'live' } } },
      },
    };

    const once = toSiteGlobal(resolved);
    const twice = toSiteGlobal(once);

    // The derived URL must survive the second pass: the raw releases block is
    // gone by then, so a re-derivation off the curated view would drop the links.
    expect(once.targets.desktop.releasesUrl).toBe('https://github.com/Acme-Org/acme-releases/releases/latest');
    expect(twice).toStrictEqual(once);
  });

  test('array-form (multi-instance) targets derive nothing — presence only', () => {
    const site = toSiteGlobal({
      brand: { id: 'acme' },
      repo: { owner: 'Acme-Org' },
      targets: {
        desktop: [{ id: 'main', releases: { repo: 'update-server' } }],
        extension: [{ id: 'main', listings: { chrome: { url: 'https://store/x' } } }],
      },
    });

    // Which instance's facts belong on the site is ambiguous — never guess a URL.
    expect(site.targets.desktop).toStrictEqual({ enabled: true });
    expect(site.targets.extension).toStrictEqual({ enabled: true });
  });

  test('empty listing entries stay absent from the curated view', () => {
    const site = toSiteGlobal({
      targets: { extension: { type: 'extension', listings: { chrome: {}, firefox: { url: 'https://addons.mozilla.org/x' } } } },
    });

    expect(site.targets.extension.listings.chrome).toBe(undefined);
    expect(site.targets.extension.listings.firefox.url).toBe('https://addons.mozilla.org/x');
  });

  test('a listing with no url still rides the curated view — its state is the page\'s answer', () => {
    const site = toSiteGlobal({ targets: { extension: { type: 'extension', listings: { chrome: { state: 'pending' } } } } });

    expect(site.targets.extension.listings).toStrictEqual({ chrome: { state: 'pending' } });
  });
});
