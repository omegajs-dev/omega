/**
 * page-data.js: who sets a config section's name in a website. A page can hold data under a
 * name the config has too, such as `features`, and a read of it shows the name alone. So the
 * codemod asks here whose it is before it changes a read or moves a block of a head.
 * What sets a name is what Eleventy gives a page as omega starts it: the data file beside the
 * page, the one of `src/` itself, and `src/_data/`. The head of a document
 * (`src/_<collection>/`) does too. A folder's data file between the two reaches no page.
 */
const fs = require('node:fs');
const path = require('node:path');
const { isPlainObject } = require('@omega.js/config/merge');
const { collectScriptFiles: collectFiles } = require('@omega.js/devkit/bare-requires');
const { templateReads } = require('../config-sections.js');
const { parseFrontmatter, resolveLayoutFile } = require('../customize.js');
const { layerDirs } = require('../layers.js');
const { SECTION_DIRS } = require('../sections.js');
const { isPageTranslation } = require('./frontmatter-rules.js');
const { THEME_FOLDER, movedRead } = require('./rules.js');

const TEMPLATE_EXTENSIONS = ['.html', '.md', '.markdown', '.liquid', '.xml'];
const DATA_EXTENSIONS = ['.json', '.js', '.cjs', '.mjs'];

// The end of a data file's name: `<page>.11tydata.*`, and a plain `<page>.json` as well
const DATA_FILE = /\.11tydata\.(?:js|cjs|mjs)$|(?:\.11tydata)?\.json$/;

// The folders at the top of `src/` whose files are no page: parts of one, or data of all
const PART_DIRS = ['_includes', '_data', 'assets', ...SECTION_DIRS];

/**
 * What a file of the website is, by its folder. A theme of the website's own holds layouts and parts.
 * @param {string} rel - the file, relative to `src/`
 * @returns {'page'|'document'|'layout'|'part'}
 */
function kindOf(rel) {
  const folders = path.dirname(rel).split(path.sep);
  const [top] = folders[0] === 'themes' ? folders.slice(2) : folders;
  if (top === '_layouts') return 'layout';
  if (folders[0] === 'themes' || PART_DIRS.includes(top)) return 'part';
  return top.startsWith('_') ? 'document' : 'page';
}

/** Whether a head or a data file gives a page this name. Its own answer on translation is no config section. */
const gives = (data, key) => Object.hasOwn(data, key) && !isPageTranslation(key, data[key]);

// A script that may set every name, as its text does not show which: one that spreads something
// in, or whose export is neither an object written out nor a function that hands one back
const OPAQUE = /\.\.\.(?!\s*(?:['"`.,;:!?)\]}<]|$))|\b(?:exports\s*=|export\s+default\b)\s*(?![\s{]|(?:async\b|function\b|\()[\s\S]*?(?:=>\s*\(|\breturn)\s*\{)/;
const SCRIPT_LAYOUT = /\blayout["']?\s*[:=]\s*(["'`])([^"'`]+)\1/;

/** Whether a script's text holds a name where a key can stand: of an object, or of an export. */
const holdsKey = (text, key) => new RegExp([
  `(?:^|[{,])[ \\t]*(["']?)${key}\\1[ \\t]*(?:[:,}]|$)`,
  `\\.${key}\\s*=[^=]`,
  `\\bexport\\s+(?:const|let|var|(?:async\\s+)?function)\\s+${key}\\b`,
].join('|'), 'm').test(text);

/**
 * Read one data file. A script is read as text and never run, so it is never `sure` of a name:
 * the text cannot say which key it is. A JSON file that does not parse may set every name.
 * @param {string} file - absolute path
 * @returns {{ file: string, sure: boolean, sets: function(string): boolean, layout: (string|undefined), broken: (boolean|undefined) }}
 */
function readDataFile(file) {
  const text = fs.readFileSync(file, 'utf8');
  if (!file.endsWith('.json')) {
    return { file, sure: false, sets: (key) => OPAQUE.test(text) || holdsKey(text, key), layout: text.match(SCRIPT_LAYOUT)?.[2] };
  }

  try {
    const data = JSON.parse(text.trim() || '{}');
    return { file, sure: true, sets: (key) => isPlainObject(data) && gives(data, key), layout: data?.layout };
  } catch {
    return { file, sure: true, sets: () => true, broken: true };
  }
}

/**
 * Read a page, a document or a layout: its head, and each name whose `resolved.<name>` read the
 * command would make the config's.
 * @param {string} file - absolute path
 * @returns {{ file: string, head: object, reads: Set<string> }}
 */
function readTemplate(file) {
  const text = fs.readFileSync(file, 'utf8');
  const { data } = parseFrontmatter(text);
  const reads = templateReads(text).filter((read) => read.root === 'resolved' && movedRead(read) !== null);
  return { file, head: isPlainObject(data) ? data : {}, reads: new Set(reads.map((read) => read.key)) };
}

/**
 * The layouts a website can name, through the layer chain of omega's default skin and of each
 * theme of its own.
 * @param {string} src - the website's `src/`
 * @returns {function(*): object[]} a `layout:` value → that layout and every one above it
 */
function layoutReader(src) {
  const themesDir = path.join(src, 'themes');
  const themes = fs.existsSync(themesDir) ? fs.readdirSync(themesDir) : [];
  const dirs = [...new Set([...themes, undefined].flatMap((activeTheme) => layerDirs('layouts', { consumerDir: src, activeTheme })))];
  const oldTheme = new RegExp(THEME_FOLDER);

  const byFile = new Map();
  const layoutNamed = (name) => {
    const file = typeof name === 'string' ? resolveLayoutFile(name.replace(oldTheme, ''), dirs) : null;
    if (file && !byFile.has(file)) byFile.set(file, readTemplate(file));
    return byFile.get(file);
  };

  const chains = new Map();
  return (name) => {
    if (chains.has(name)) return chains.get(name);
    const chain = [];
    for (let layout = layoutNamed(name); layout && !chain.includes(layout); layout = layoutNamed(layout.head.layout)) chain.push(layout);
    chains.set(name, chain);
    return chain;
  };
}

/**
 * Every page and document of a website, each with the data files and the layouts behind it.
 * @param {string} src - the website's `src/`
 * @returns {object[]}
 */
function readPages(src) {
  const files = collectFiles(src, [...TEMPLATE_EXTENSIONS, ...DATA_EXTENSIONS])
    .map((file) => ({ file, kind: kindOf(path.relative(src, file)) }))
    .filter(({ kind }) => kind === 'page' || kind === 'document');
  const dataByName = Map.groupBy(files.filter(({ file }) => DATA_FILE.test(file)), ({ file }) => file.replace(DATA_FILE, ''));

  // Read only once a page has it: most `.json` files under `src/` are no page's data
  const read = new Map();
  const dataNamed = (name) => {
    if (!read.has(name)) read.set(name, (dataByName.get(name) ?? []).map(({ file }) => readDataFile(file)));
    return read.get(name);
  };
  const layoutsOf = layoutReader(src);

  return files.filter(({ file }) => TEMPLATE_EXTENSIONS.includes(path.extname(file))).map(({ file, kind }) => {
    const template = readTemplate(file);
    const data = [...dataNamed(file.slice(0, -path.extname(file).length)), ...dataNamed(path.join(src, path.basename(src)))];
    const layout = Object.hasOwn(template.head, 'layout') ? template.head.layout : data.find((entry) => entry.layout)?.layout;
    return { ...template, kind, data, layouts: layoutsOf(layout) };
  });
}

/** The names `src/_data/` gives every page: one per data file or folder in it. */
function globalNames(src) {
  const dataDir = path.join(src, '_data');
  if (!fs.existsSync(dataDir)) return new Set();

  return new Set(fs.readdirSync(dataDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() || DATA_EXTENSIONS.includes(path.extname(entry.name)))
    .map((entry) => path.parse(entry.name).name));
}

/**
 * The given pages and the layouts behind them, then each page that joins through one of those
 * layouts with its own layouts, until none is left.
 * @param {object[]} pages - every page
 * @param {object[]} first - the ones to start from
 * @param {function(object, Set<object>): boolean} joins - whether a page joins, by the layouts reached
 * @returns {{ pages: Set<object>, layouts: Set<object> }}
 */
function reach(pages, first, joins) {
  const reached = { pages: new Set(), layouts: new Set() };
  for (let more = first; more.length > 0; more = pages.filter((page) => !reached.pages.has(page) && joins(page, reached.layouts))) {
    for (const page of more) {
      reached.pages.add(page);
      page.layouts.forEach((layout) => reached.layouts.add(layout));
    }
  }
  return reached;
}

/**
 * The files one name is not simply the config's in: `page` where it is their own for sure, `both`
 * where it may be. A layout one page sets the name for keeps its read and its head, and so each
 * page behind it that has the name from a head keeps that one too.
 * @param {string} key - the name
 * @param {object[]} pages - readPages' answer
 * @returns {Map<string, 'page'|'both'>} absolute path → whose it is
 */
function ownersOf(key, pages) {
  const inHead = (template) => gives(template.head, key);
  const isKept = (page, layouts) => page.layouts.some((layout) => layouts.has(layout) && (layout.reads.has(key) || inHead(layout)));
  const isSet = (page, bySure) => (page.kind === 'document' && inHead(page))
    || page.data.some((entry) => entry.sets(key) && (entry.sure || !bySure));

  const sure = reach(pages, pages.filter((page) => isSet(page, true)), (page, layouts) => inHead(page) && isKept(page, layouts));
  const maybe = reach(pages, pages.filter((page) => isSet(page, false)), (page, layouts) => [page, ...page.layouts].some(inHead) && isKept(page, layouts));
  const beside = pages.filter((page) => isKept(page, maybe.layouts));

  const answer = (templates, owner) => templates.flatMap(({ file, data = [] }) => [file, ...data.map((entry) => entry.file)]).map((file) => [file, owner]);
  return new Map([
    ...answer([...beside, ...maybe.pages, ...maybe.layouts], 'both'),
    ...answer([...sure.pages, ...sure.layouts], 'page'),
  ]);
}

/**
 * Look at a website once, as its files stand now, for whose a config section's name is.
 * @param {string} srcDir - the website's `src/`
 * @returns {{ ownerOf: function(string, string): ('page'|'config'|'both'), isUnread: function(string, string): boolean, broken: string[] }}
 *   both take a file relative to the target, and the name. `isUnread` says whether a name in a
 *   document's head is read by neither its own text nor a layout behind it. `broken` are the
 *   pages' data files that do not parse
 */
function pageData(srcDir) {
  const src = path.resolve(srcDir);
  const root = path.dirname(src);
  const pages = readPages(src);
  const globals = globalNames(src);

  const owners = new Map();
  const ownersFor = (key) => {
    if (!owners.has(key)) owners.set(key, ownersOf(key, pages));
    return owners.get(key);
  };

  return {
    ownerOf(file, key) {
      const full = path.join(root, file);
      const isPart = kindOf(path.relative(src, full)) === 'part';
      if (globals.has(key)) return isPart ? 'both' : 'page';
      if (isPart) return ownersFor(key).size > 0 ? 'both' : 'config';
      return ownersFor(key).get(full) ?? 'config';
    },
    isUnread(file, key) {
      const page = pages.find((entry) => entry.file === path.join(root, file));
      return page?.kind === 'document' && Object.hasOwn(page.head, key)
        && ![page, ...page.layouts].some((template) => template.reads.has(key));
    },
    broken: [...new Set(pages.flatMap((page) => page.data).filter((entry) => entry.broken).map((entry) => path.relative(root, entry.file)))],
  };
}

module.exports = { pageData, TEMPLATE_EXTENSIONS };
