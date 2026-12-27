/**
 * config-sections.js: the three namespaces a template reads from, named once
 * (docs/web/frontmatter.md). The engine, `omega migrate` and the template guard
 * lane all need the SAME answer to "is this key a config section?".
 *
 * PAGE_CONFIG_SECTIONS is the schema's own list minus the page machinery below, never
 * a private list. It answers the `config:` question in BOTH directions: a section
 * restated bare is a build error, and so is a `config:` key that is no section.
 */
const { isDeepStrictEqual } = require('node:util');
const { isPlainObject } = require('@omega.js/config/merge');
const { SHARED_SCHEMA, configSections } = require('@omega.js/config/schema');
const { hasSwitch } = require('@omega.js/config/switches');

// `meta` is the ONE schema section that is not a `config:` section on a page: the
// page spells `meta.index` bare, exactly as the site default is spelled one level
// up. So it is never moved by `omega migrate`, and refused under `config:`.
const PAGE_MACHINERY_SECTIONS = ['meta'];

// The sections that are a REAL config section AND a page-machinery name at
// `resolved.<key>`. A page overrides `translation.include` bare, under the name
// the site uses, so `resolved.translation` is a LEGAL read (the page half) while
// `config: { translation: … }` still reaches `resolved.config.translation`.
const PAGE_OVERRIDE_SECTIONS = ['translation'];

// Every top-level key a web build's resolved config can hold, MINUS the page
// machinery above.
const PAGE_CONFIG_SECTIONS = new Set(
  configSections('web').filter((key) => !PAGE_MACHINERY_SECTIONS.includes(key)),
);

// The ones `omega migrate` moves under `config:`: every one but `auth`. A page's own
// `auth:` says who may see the page, which is `config.client.auth` (pageAuthError below)
const CONFIG_SECTIONS = new Set([...PAGE_CONFIG_SECTIONS].filter((key) => key !== 'auth'));

// The sections a `site.<key>` read is DEAD on: the config ones, plus `meta`,
// which is the page's own walk at `resolved.meta`. `site.meta` renders the same
// empty string and `omega migrate` rewrites it too, so the census owns it.
const DEAD_SITE_SECTIONS = new Set([...PAGE_CONFIG_SECTIONS, 'meta']);

// The BUILD FACTS the `site` global carries: what the BUILD knows and the config
// cannot say. One array per brand collection joins them, kept disjoint by
// dynamic-pages' readCollection guard. The guard lane fails any other
// `site.<key>` read in the framework's own templates.
const SITE_FACT_KEYS = [
  'targets',      // the curated per-target display view
  'target',       // WHICH target this build is: `{ name, type }`
  'posts',        // the indexed collections, Jekyll doc shape
  'team',
  'updates',
  'alternatives',
  'data',         // site.data._includes — the json-in-_includes data system
  'omega',        // the build stamp: cache_breaker, version, date, redirects map
  'time',         // Jekyll's build timestamp (the JSON-LD/og dateModified reads it)
  'characters',   // the literal-character set templates interpolate
  'pricing',      // the payment view-model composePricing built
  'brandTokens',  // the --omega-accent-* ramp headBrandTokens built
  'license',      // the deploy-time license stamp: gates the attribution
];

// The census: what counts as a READ, one answer for `omega migrate`, the engine's
// build guard and the static guard lane. Only inside Liquid delimiters
// (`site.company.com` is a hostname), never in a fenced or `{% raw %}` display
// region; NOT_A_READ names a filename and a hostname tail that survive both.
const TEMPLATE_READ = /\b(site|resolved)\.([a-zA-Z_][a-zA-Z0-9_]*)((?:\.[a-zA-Z_][a-zA-Z0-9_]*)*)/g;
const NOT_A_READ = new Set(['webmanifest', 'com']);

// Liquid's two delimiter pairs. Non-greedy and multi-line: a tag's args wrap.
const LIQUID_REGION = /\{\{[\s\S]*?\}\}|\{%[\s\S]*?%\}/g;
// The escape hatch, whole — its body is display even though it looks like Liquid.
const RAW_REGION = /\{%-?\s*raw\s*-?%\}[\s\S]*?\{%-?\s*endraw\s*-?%\}/g;

/**
 * The [start, end) offsets of every DISPLAY region: markdown fenced code
 * blocks (``` and ~~~, the fence lines included) and `{% raw %}` blocks.
 * @param {string} source
 * @returns {Array<[number, number]>}
 */
function displayRegions(source) {
  const regions = [];

  // Fences are a LINE state machine: a fence opens on a line whose first
  // non-space run is ``` or ~~~, and closes on the next one of the same kind.
  // An unclosed fence runs to the end of the file, which is what a markdown
  // renderer does with it too.
  let offset = 0;
  let open = null;
  for (const line of source.split('\n')) {
    const fence = line.match(/^[ \t]*(`{3,}|~{3,})/);
    if (fence) {
      if (!open) {
        open = { marker: fence[1][0], start: offset };
      } else if (fence[1][0] === open.marker) {
        regions.push([open.start, offset + line.length + 1]);
        open = null;
      }
    }
    offset += line.length + 1;
  }
  if (open) regions.push([open.start, source.length]);

  RAW_REGION.lastIndex = 0;
  let raw;
  while ((raw = RAW_REGION.exec(source)) !== null) regions.push([raw.index, raw.index + raw[0].length]);

  return regions;
}

/**
 * The [start, end) offsets of every Liquid output/tag region OUTSIDE a display
 * region — the only places a read can live.
 * @param {string} source
 * @returns {Array<[number, number]>}
 */
function liquidRegions(source) {
  const display = displayRegions(source);
  const regions = [];
  LIQUID_REGION.lastIndex = 0;
  let match;
  while ((match = LIQUID_REGION.exec(source)) !== null) {
    if (display.some(([start, end]) => match.index >= start && match.index < end)) continue;
    regions.push([match.index, match.index + match[0].length]);
  }
  return regions;
}

/**
 * Every `site.*` / `resolved.*` READ in a template's source, in source order.
 * @param {string} source
 * @returns {Array<{ root: string, key: string, expression: string, index: number, line: number }>}
 *   `expression` is the whole dotted path (what a diagnostic prints and what a
 *   rewrite replaces); `index` is its offset; `line` its 1-based line.
 */
function templateReads(source) {
  const regions = liquidRegions(source);
  if (!regions.length) return [];

  const found = [];
  TEMPLATE_READ.lastIndex = 0;
  let match;
  while ((match = TEMPLATE_READ.exec(source)) !== null) {
    if (NOT_A_READ.has(match[2])) continue;
    if (!regions.some(([start, end]) => match.index >= start && match.index < end)) continue;
    found.push({
      root: match[1],
      key: match[2],
      expression: match[0],
      index: match.index,
      line: source.slice(0, match.index).split('\n').length,
    });
  }
  return found;
}

// The other dead read the census owns: a migrated include's bare `random_id`.
// OMEGA has no such global, so it renders EMPTY with no error and every accordion
// on the page shares one container id. The fix assigns the `omega_random` filter,
// so a leftover read is one the file never assigns.
const RANDOM_ID = /(?<![.\w])random_id\b/g;
const RANDOM_ID_ASSIGN = /\{%-?\s*assign\s+random_id\s*=/;

/**
 * Every BARE `random_id` read in a template's source, in source order.
 * A dotted `block.random_id` is somebody else's property, and the file's own
 * `{% assign random_id = … %}` is the fix, not a read.
 * @param {string} source
 * @returns {Array<{ expression: string, index: number, line: number }>}
 */
function randomIdReads(source) {
  const regions = liquidRegions(source);
  if (!regions.length) return [];

  const found = [];
  RANDOM_ID.lastIndex = 0;
  let match;
  while ((match = RANDOM_ID.exec(source)) !== null) {
    if (!regions.some(([start, end]) => match.index >= start && match.index < end)) continue;
    if (/\bassign\s+$/.test(source.slice(Math.max(0, match.index - 32), match.index))) continue;
    found.push({
      expression: match[0],
      index: match.index,
      line: source.slice(0, match.index).split('\n').length,
    });
  }
  return found;
}

/** Does this source define `random_id` itself? */
function assignsRandomId(source) {
  return RANDOM_ID_ASSIGN.test(source);
}

/** Does an `auth` block hold anything but the ways to sign in, the one thing it is for? */
function holdsAccess(auth) {
  if (auth === undefined) return false;

  return !isPlainObject(auth) || Object.keys(auth).some((key) => key !== 'providers');
}

/**
 * What is wrong with where a page says who may see it: nothing reads that anywhere but at
 * `config.client.auth`, so the page would build and be open to everybody.
 * @param {object} frontmatter - the page's own
 * @param {object} options
 * @param {boolean} options.bare - whether its bare keys are judged too: a document's are its own content
 * @returns {string|null} the rest of the build's error line, null when nothing is
 */
function pageAuthError(frontmatter, { bare }) {
  const { auth, config } = frontmatter;
  const written = (bare && holdsAccess(auth) && '`auth:`') || (holdsAccess(config?.auth) && '`config: auth:`');
  if (!written) return null;

  return `${written} says who may see this page where nothing reads it, so everybody could. The one place is `
    + '`config.client.auth` (config:\n  client:\n    auth:\n      config:\n        policy: authenticated). '
    + 'Move it there by hand: `omega migrate` leaves it as it is (docs/web/frontmatter.md).';
}

/**
 * The site's `client` with each section turned off by a bare `false` written out as
 * `{ enabled: false }`, so a page's own lines about it lie over that and leave it off. Over a
 * bare `false` they would take its place whole. One the schema gives no `enabled` stays as it is.
 * @param {object} client - the finished config's own
 * @returns {object} a new one
 */
function spellOutOff(client) {
  return Object.fromEntries(Object.entries(client).map(([key, value]) => (
    [key, value === false && hasSwitch(SHARED_SCHEMA, `client.${key}`) ? { enabled: false } : value]
  )));
}

/**
 * What a page's own `config:` block changes of the config its browser runs on: the sections it
 * names that differ from the site's, each whole, since the page's line replaces a section whole.
 * @param {string[]} sections - the ones the block names
 * @param {object} siteClient - the site's config as `/build.js` carries it
 * @param {object} pageClient - the page's merged one, through the same cut
 * @returns {object|null} null when the page changes nothing of it
 */
function pageConfigDelta(sections, siteClient, pageClient) {
  const delta = {};

  for (const section of sections) {
    if (!(section in siteClient) && !(section in pageClient)) continue;

    // One the page left nothing of goes out empty, which every reader takes as off. Left
    // unnamed, the site's own would stand
    const own = section in pageClient ? pageClient[section] : {};
    if (!isDeepStrictEqual(own, siteClient[section])) delta[section] = own;
  }

  return Object.keys(delta).length ? delta : null;
}

module.exports = {
  CONFIG_SECTIONS,
  PAGE_CONFIG_SECTIONS,
  PAGE_OVERRIDE_SECTIONS,
  DEAD_SITE_SECTIONS,
  SITE_FACT_KEYS,
  NOT_A_READ,
  RANDOM_ID_ASSIGN_IDIOM: '{% assign random_id = 100 | omega_random %}',
  displayRegions,
  liquidRegions,
  templateReads,
  randomIdReads,
  assignsRandomId,
  pageAuthError,
  spellOutOff,
  pageConfigDelta,
};
