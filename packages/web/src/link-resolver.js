/**
 * Built-output link resolution: every internal link and picture a built page
 * emits must land on something the same build wrote. The URL contract and the
 * per-page exceptions: docs/web/test-framework.md § The internal link check.
 *
 * WHERE a page's output lives is the caller's, through the `resolves`/`dirOf`
 * seam: `omega test` and the deploy check a real `dist/` on disk, while the
 * framework's own default-page guard scans a fixture build's in-memory pages,
 * whose URL set IS the resolution table.
 */
const fs = require('node:fs');
const path = require('node:path');
const jetpack = require('fs-jetpack');
const JSON5 = require('json5');
const { isPlainObject } = require('@omega.js/config/merge');
const { escapeRegex } = require('@omega.js/devkit/escape-regex');
const { PICTURE_ENDINGS } = require('@omega.js/devkit/gitattributes');
const { tagsOf, attributesOf, mapAddresses } = require('./page-tags.js');
const { readBuildPathPrefix, stripPathPrefix } = require('./path-prefix.js');

// Anything with a scheme (https:, mailto:, tel:, data:, javascript:, a brand's
// own app protocol), a protocol-relative host, or a bare fragment leaves the site.
const EXTERNAL = /^(?:[a-zA-Z][a-zA-Z0-9+.-]*:|\/\/|#)/;

// A picture's address: its name, the size the build adds to it, its ending
const PICTURE = new RegExp(`^(.*?)(-\\d+px)?(${PICTURE_ENDINGS.map(escapeRegex).join('|')})$`, 'i');

// The pages half of a build: a feed, a sitemap or a robots file is data, not a
// document with links in it (`/feeds/posts.json` carries escaped JSON that reads
// as an href to any HTML-shaped scan).
const HTML_OUTPUT = /(?:^|\/)[^/.]+$|\.html$/;

// The brand's declared exceptions, relative to the target root: data a human
// maintains and shrinks, not config the merge chain layers. json5 so the reason
// each exception exists lives beside it, in a comment.
const EXCEPTIONS_FILE = path.join('config', 'link-exceptions.json5');

// The checks that file can excuse, one list per page each: the link check's
// own and the four built-output audit checks (src/dist-audit.js).
const CHECKS = ['links', 'meta', 'fragments', 'alt', 'sitemap'];

/** `/foo/` and `/foo` are the same page; `/` is its own. */
const normalize = (url) => url.replace(/\/+$/, '') || '/';

/** Where a page's relative links resolve from, given its URL. */
const pageDir = (url) => path.posix.dirname(url === '/' ? '/index' : normalize(url));

/** Where a page's relative links resolve from, given its dist-relative file path. */
const fileDir = (file) => path.posix.resolve('/', path.posix.dirname(toPosix(file)));

/** Native separators → the posix ones every URL in here is written with. */
function toPosix(file) {
  return file.split(path.sep).join('/');
}

/**
 * A percent-encoded address or fragment as the file or the id spells it. A
 * malformed escape is a value the page emitted, not a programmer error here, so
 * it is taken raw rather than crashing the run.
 * @param {string} value
 * @returns {string}
 */
function decodeEscapes(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * The addresses one attribute of a page holds.
 * @param {string} name - the attribute's name
 * @param {string} value - its raw value
 * @returns {string[]} empty for an attribute that holds none
 */
function attributeAddresses(name, value) {
  const addresses = [];
  mapAddresses(name, value, (address) => {
    addresses.push(address);
    return address;
  });
  return addresses;
}

/** What an address is one of: its picture, whatever the size and the ending, else itself. */
function subjectOf(url) {
  const picture = PICTURE.exec(url);
  return picture ? `${picture[1]}.*` : url;
}

/** How well an address names its picture: its own first, then its full-size `.webp`, then a size. */
function nameRank(url) {
  const [, , size, ending = ''] = PICTURE.exec(url) || [];
  return size ? 2 : Number(ending.toLowerCase() === '.webp');
}

/**
 * One address for each picture a page is missing. omega writes a picture as
 * eight addresses, four sizes in its own format and in `.webp`: a picture that
 * is gone is named by its own address, one that lacks only a size by that size.
 * @param {Iterable<string>} urls - the page's unresolved SITE URLs
 * @returns {string[]} every other URL as it came, and one for each picture
 */
function onePerPicture(urls) {
  const named = new Map();

  for (const url of urls) {
    const subject = subjectOf(url);
    if (!named.has(subject) || nameRank(url) < nameRank(named.get(subject))) named.set(subject, url);
  }

  return [...named.values()];
}

/**
 * Resolve one address emitted by a page. On a mounted site an address of the
 * site without the base path leaves the site, so it resolves to nothing whatever
 * file is there.
 * @param {string} value - the raw address
 * @param {string} dir - the emitting page's directory (site-absolute, posix)
 * @param {function(string): boolean} resolves - does this site URL exist?
 * @param {string} [prefix] - the base path a mounted build carries
 * @returns {string|null} the unresolved SITE URL, or null when it resolves
 */
function resolveLink(value, dir, resolves, prefix) {
  if (EXTERNAL.test(value)) return null;

  const target = value.split('#')[0].split('?')[0];
  // A bare `?query` or `#fragment` stays on the emitting page.
  if (!target) return null;

  if (!target.startsWith('/')) {
    const url = normalize(path.posix.join(dir, target));
    return resolves(url) ? null : url;
  }

  const sitePath = stripPathPrefix(target, prefix || '');
  const url = normalize(sitePath);
  const mounted = !prefix || sitePath !== target;
  return mounted && resolves(url) ? null : url;
}

/**
 * Every address the given pages emit that resolves to nothing, page by page.
 * @param {Iterable<[string, string]>} pages - page id → its rendered HTML
 * @param {object} options
 * @param {function(string): boolean} options.resolves - does this site URL exist?
 * @param {function(string): string} [options.dirOf] - a page id → its directory (default: it is a URL)
 * @param {string} [options.prefix] - the base path a mounted build carries
 * @returns {Map<string, Set<string>>} page id → its unresolved SITE URLs
 */
function deadAddresses(pages, { resolves, dirOf = pageDir, prefix = '' }) {
  const dead = new Map();

  for (const [id, html] of pages) {
    const dir = dirOf(id);
    const urls = attributesOf(tagsOf(html).join(''))
      .flatMap(([name, value]) => attributeAddresses(name, value))
      .map((address) => resolveLink(address, dir, resolves, prefix))
      .filter(Boolean);
    if (urls.length) dead.set(id, new Set(urls));
  }

  return dead;
}

/** The addresses to name, each with the page ids emitting it: a picture once for each page. */
function byAddress(dead) {
  const unresolved = new Map();

  for (const [id, urls] of dead) {
    for (const url of onePerPicture(urls)) {
      if (!unresolved.has(url)) unresolved.set(url, new Set());
      unresolved.get(url).add(id);
    }
  }

  return unresolved;
}

/**
 * Read every link and picture the given pages emit and keep the ones that
 * resolve to nothing, a picture once for each page whatever its sizes.
 * @param {Iterable<[string, string]>} pages - page id → its rendered HTML
 * @param {object} options - as `deadAddresses` takes them
 * @returns {Map<string, Set<string>>} unresolved SITE URL → the page ids emitting it
 */
function scanLinks(pages, options) {
  return byAddress(deadAddresses(pages, options));
}

/**
 * Resolve site URLs against a real build output, under the flat file contract.
 * A directory is NOT a page: `/blog` must fall through to `blog.html` even
 * though `dist/blog/` exists, and `/` is never satisfied by `dist/` itself. A
 * page writes a space or an accent of a file's name as a code (`%20`), so the
 * file is looked for by its real name.
 * @param {string} distDir - the build output root
 * @returns {function(string): boolean}
 */
function distResolves(distDir) {
  // The names are compared here and never by the disk: a Mac's finds a file in any
  // capitals, and the site's host does not. A Mac also keeps an accent in two
  // parts, which git joins on the way out.
  const files = new Set(fs.readdirSync(distDir, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => toPosix(path.relative(distDir, path.join(entry.parentPath, entry.name))).normalize('NFC')));

  return (url) => {
    if (url === '/') return files.has('index.html');

    const rel = path.posix.normalize(decodeEscapes(url)).replace(/^\/+/, '').normalize('NFC');
    return [rel, `${rel}.html`, path.posix.join(rel, 'index.html')].some((candidate) => files.has(candidate));
  };
}

/**
 * Split the unresolved links into the ones that fail and the exceptions that
 * have quietly started resolving. An exception excuses a link only on the pages
 * that DECLARED it: the same dead URL emitted by an undeclared page is still a
 * failure, so a brand page cannot ride on the framework's known gaps.
 *
 * @param {Map<string, Set<string>>} unresolved - from `scanLinks`
 * @param {Object<string, string[]|true>} exceptions - source page → its allowed dead links, `true` for all of them
 * @param {Map<string, Set<string>>} dead - from `deadAddresses`: each address of a picture that `unresolved` names once
 * @returns {{offenders: string[], stale: string[]}} both human-readable and sorted
 */
function applyExceptions(unresolved, exceptions, dead) {
  const excused = (page, link) => exceptions[page] === true || (exceptions[page] || []).includes(link);

  const offenders = [...unresolved]
    .map(([link, pages]) => [link, [...pages].filter((page) => !excused(page, link)).sort()])
    .filter(([, pages]) => pages.length)
    .map(([link, [first, ...rest]]) => `${link} (linked from ${first}${rest.length ? ` +${rest.length} more` : ''})`)
    .sort();

  const stale = Object.entries(exceptions)
    .flatMap(([page, links]) => {
      // `true` excuses every link of the page, so it is stale once the page has no dead one
      if (links === true) return dead.has(page) ? [] : [page];
      return links.filter((link) => !dead.get(page)?.has(link)).map((link) => `${page} → ${link}`);
    })
    .sort();

  return { offenders, stale };
}

/**
 * Read a target's declared exceptions. Absent file = no exceptions, which is
 * the state every brand should be in; a malformed one is a hard error, never a
 * silently empty map (that would turn the guard off).
 *
 * One list per CHECK; a bare array is the link check's. `true` in place of a list
 * excuses the whole check on that page, whatever it finds there.
 *
 * @param {string} targetRoot - the consumer project root
 * @returns {Object<string, Object<string, string[]|true>>} page → its declared lists, by check
 */
function loadExceptions(targetRoot) {
  const source = jetpack.read(path.join(targetRoot, EXCEPTIONS_FILE));
  if (source === undefined) {
    return {};
  }

  let declared;
  try {
    declared = JSON5.parse(source);
  } catch (error) {
    throw new Error(`${EXCEPTIONS_FILE} cannot be read: ${error.message}`);
  }
  const isList = (value) => Array.isArray(value) && value.every((item) => typeof item === 'string');

  const valid = isPlainObject(declared)
    && Object.values(declared).every((entry) => isList(entry)
      || (isPlainObject(entry) && Object.values(entry).every((value) => value === true || isList(value))));

  if (!valid) {
    throw new Error(`${EXCEPTIONS_FILE} must be an object of "<page>.html": ["/dead-link", ...] or "<page>.html": { ${[...CHECKS].join(': [...], ')}: true } — got ${JSON.stringify(declared)}`);
  }

  return Object.fromEntries(Object.entries(declared).map(([page, entry]) => {
    if (Array.isArray(entry)) return [page, { links: entry }];

    for (const check of Object.keys(entry)) {
      // A check nobody runs is a typo, and a typo read as "no exception" is a
      // declaration silently turned off.
      if (!CHECKS.includes(check)) {
        throw new Error(`${EXCEPTIONS_FILE}: "${page}" declares an unknown check "${check}" — the checks are ${CHECKS.join(', ')}`);
      }
    }

    return [page, entry];
  }));
}

/**
 * The link check's slice of the declared exceptions.
 * @param {string} targetRoot - the consumer project root
 * @returns {Object<string, string[]|true>} source page → its allowed dead links, `true` for all of them
 */
function loadLinkExceptions(targetRoot) {
  return Object.fromEntries(Object.entries(loadExceptions(targetRoot))
    .filter(([, entry]) => entry.links)
    .map(([page, entry]) => [page, entry.links]));
}

/**
 * The link check over a built dist: every internal link and picture resolves.
 * @param {object} options
 * @param {string} options.distDir - the build output root
 * @param {Object<string, string[]|true>} [options.exceptions] - source page → its allowed dead links, `true` for all of them
 * @returns {{pageCount: number, offenders: string[], stale: string[]}}
 */
function checkDistLinks(options) {
  const disk = jetpack.cwd(options.distDir);
  const files = disk.find({ matching: '**/*.html', files: true, directories: false }) || [];
  const pages = files.map((file) => [toPosix(file), disk.read(file)]);
  // A MOUNTED build writes every root-relative URL under its base path
  // while dist paths stay site-relative, so the emitted href has to come back
  // off the mount before it resolves, and a dead one is reported by the SITE
  // url, the one a brand's exception list is written in.
  const prefix = readBuildPathPrefix(pages.map(([, html]) => html));

  const dead = deadAddresses(pages, { resolves: distResolves(options.distDir), dirOf: fileDir, prefix });

  return { pageCount: pages.length, ...applyExceptions(byAddress(dead), options.exceptions || {}, dead) };
}

/**
 * The link check as lines a person reads, for `omega test` and the deploy.
 * `dead` is a link or a picture that resolves to nothing. `stale` is a declared
 * exception that has started resolving: standing over a fixed link it masks the
 * next regression at that URL, so the declared list has to shrink.
 * @param {object} options
 * @param {string} options.distDir - the build output
 * @param {string} options.targetRoot - the consumer root (holds the exception list)
 * @returns {{ dead: string[], stale: string[] }} one line per finding (both empty = the check passed)
 */
function linkFindings({ distDir, targetRoot }) {
  const exceptions = loadLinkExceptions(targetRoot);
  const { offenders, stale } = checkDistLinks({ distDir, exceptions });
  // The stale entry of a `true` is the page itself, which never was the dead link
  const reason = (entry) => (exceptions[entry] === true ? 'has no dead link left' : 'resolves now');

  return {
    dead: offenders.map((entry) => `dead internal link: ${entry}; add the page or the file, or fix the link`),
    stale: stale.map((entry) => `stale link exception in ${EXCEPTIONS_FILE}: ${entry} ${reason(entry)}; drop it`),
  };
}

module.exports = {
  linkFindings,
  checkDistLinks,
  loadExceptions,
  loadLinkExceptions,
  scanLinks,
  decodeEscapes,
  applyExceptions,
  resolveLink,
  distResolves,
  normalize,
  pageDir,
  fileDir,
  toPosix,
  EXTERNAL,
  HTML_OUTPUT,
  EXCEPTIONS_FILE,
  CHECKS,
};
