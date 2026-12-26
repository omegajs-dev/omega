/**
 * site-global.js: shape a resolved omega.json5 config as the `site.*` global templates
 * read. An identity mapping, with the machinery keys stripped, `url` derived, `baseurl`
 * defaulted and the sign-in providers filled in. ENGINE-owned keys (posts, data) are not here.
 *
 * `site.targets` is a CURATED allow-list of display-safe facts, never a spread of the raw
 * config. The web build applies this function TWICE, so every derivation must survive a
 * second pass over its own output.
 *
 * The facts and their rules: docs/shared/config.md § The site global.
 */

const { FORMATS, enabledFormats, desktopProductName, desktopArtifactNames, snapName } = require('./platforms.js');
const { releasesRepo, releasesOn } = require('./repo.js');
const { isPlainObject } = require('./merge.js');
const { signInProviders } = require('./schema-auth.js');

// Keys that are resolution machinery, not site content
const MACHINERY_KEYS = ['targets', 'enabled'];

/**
 * Whether the brand OPTED IN to derived desktop download links:
 * declaring a desktop target is not enough — a `targets.desktop.releases`
 * block must be present (`enabled` defaults true when it is), and
 * `releases: false` or `releases.enabled: false` always suppresses. On the pipeline's second
 * toSiteGlobal pass the raw block is gone, so a curated `releasesUrl` is
 * itself the opt-in (idempotence).
 * @param {object} desktop - the desktop target's entry
 * @returns {boolean}
 */
function desktopReleasesEnabled(desktop) {
  if (!desktop) return false;

  return releasesOn(desktop) && Boolean(desktop.releases || desktop.releasesUrl);
}

/**
 * The GitHub releases URL a desktop target's downloads point at: the brand's ONE
 * public releases repo, whose address `@omega.js/config`'s `releasesRepo` owns
 * Nothing is derived here; a repo the derivation cannot address (no
 * owner, no brand.id) yields no URL.
 * @param {object} desktop - the desktop target's entry
 * @param {object} config - resolved config object
 * @returns {string|undefined}
 */
function desktopReleasesUrl(desktop, config) {
  // Idempotence: the build applies toSiteGlobal more than once (consumer.js loadSiteData,
  // then engine.js configureOmega). On a second pass the raw releases block is gone, so
  // the curated view's own URL is the authority: re-deriving would drop the links.
  if (!desktop?.releases && desktop?.releasesUrl) return desktop.releasesUrl;

  const releases = releasesRepo(config);

  return releases ? `https://github.com/${releases.slug}/releases/latest` : undefined;
}

/**
 * The download URL of every desktop FORMAT, keyed platform then format.
 * An `asset` format links the file itself: GitHub's
 * `/releases/latest/download/<asset>` serves the newest release's asset by
 * name, which only holds because the names are versionless. A `store` format
 * links the store page, because the store holds the file.
 * @param {object} desktop - the desktop target's entry
 * @param {object} config - resolved config object
 * @param {string} releasesUrl - the derived releases hub URL
 * @returns {object|undefined}
 */
function desktopDownloads(desktop, config, releasesUrl) {
  // Idempotence, same trap as the URL above: the second toSiteGlobal pass sees
  // the curated view, which carries no app block and no brand-derived product
  // name, so the curated URLs are the authority by then.
  if (desktop?.downloads) return desktop.downloads;

  // No product name (an invalid config: brand.name is required) derives
  // nothing, because a guessed filename is a download button that 404s.
  const productName = desktopProductName({ app: desktop?.app, brand: config?.brand });
  const names = desktopArtifactNames(productName);
  if (!Object.keys(names).length) return undefined;

  // Only what this brand SHIPS gets a link: a dropped platform or format must
  // not render a button that 404s.
  const downloads = {};
  for (const { platform, format } of enabledFormats(desktop, 'desktop')) {
    // An asset links its file; the one store format (the snap) links the Snap
    // Store listing, whose slug is the name the build pins and the publishing
    // walk registers (snapName).
    const filename = names[platform]?.[format];
    const url = filename
      ? `${releasesUrl}/download/${filename}`
      : `https://snapcraft.io/${snapName(config)}`;

    downloads[platform] = downloads[platform] || {};
    downloads[platform][format] = url;
  }

  return Object.keys(downloads).length ? downloads : undefined;
}

/**
 * What each linked format IS, keyed like `downloads`: the format table's
 * `kind` (`asset` | `store`), so the page hands a store link over as a plain
 * link and an asset with its install walkthrough. It reads the curated
 * downloads alone, so the second toSiteGlobal pass derives the same map.
 * @param {object} downloads - the curated downloads map
 * @returns {object}
 */
function desktopDownloadKinds(downloads) {
  const kinds = {};
  for (const [platform, formats] of Object.entries(downloads)) {
    kinds[platform] = {};
    for (const format of Object.keys(formats)) {
      kinds[platform][format] = FORMATS.desktop[platform][format].kind;
    }
  }

  return kinds;
}

/**
 * Curate one target's display-safe view. Presence = enabled; per-type extras are
 * allow-listed here, never spread from the raw entry. The `type` says which, never the
 * NAME: a brand that names its desktop target `app` gets `site.targets.app.downloads`.
 * @param {object} entry - the target's own config entry, or its curated view on the second pass
 * @param {object} config - resolved config object
 * @returns {object}
 */
function curateTarget(entry, config) {
  const type = entry?.type;
  const view = { enabled: true, ...(type && { type }) };

  if (type === 'desktop' && desktopReleasesEnabled(entry)) {
    const releasesUrl = desktopReleasesUrl(entry, config);
    if (releasesUrl) {
      view.releasesUrl = releasesUrl;
      const downloads = desktopDownloads(entry, config, releasesUrl);
      if (downloads) {
        view.downloads = downloads;
        view.downloadKinds = desktopDownloadKinds(downloads);
      }
    }
  }

  if (type === 'extension') {
    const { listings } = entry;
    if (listings) {
      const curated = {};
      for (const [store, entry] of Object.entries(listings)) {
        if (!entry?.url && !entry?.state) continue; // empty entries stay absent, never a truthy {}
        curated[store] = {
          ...(entry.url ? { url: entry.url } : {}),
          ...(entry.state ? { state: entry.state } : {}),
        };
      }
      if (Object.keys(curated).length) view.listings = curated;
    }
  }

  return view;
}

/**
 * Convert a RESOLVED config (loadConfig(...).config) into the site.* global.
 * @param {object} config - resolved config object
 * @returns {object} the site global (new object; config is not mutated)
 */
function toSiteGlobal(config) {
  const site = {};

  for (const [key, value] of Object.entries(config || {})) {
    if (MACHINERY_KEYS.includes(key)) continue;
    site[key] = value;
  }

  site.url = config?.url || config?.brand?.url || '';
  site.baseurl = config?.baseurl || '';

  // Whole entries, so a page's own `config:` block can turn on a provider the brand has off
  site.auth = { ...config?.auth, providers: signInProviders(config) };

  // Curated targets view: raw machinery stays stripped above.
  const targets = config?.targets;
  if (isPlainObject(targets)) {
    site.targets = {};
    for (const [name, entry] of Object.entries(targets)) {
      site.targets[name] = curateTarget(entry, config);
    }
  }

  return site;
}

module.exports = { toSiteGlobal };
