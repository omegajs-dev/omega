/**
 * The company layer's ONE resolver: a brand's typed `company: { id, webhooks }`
 * in (`id` the parent's brand.id, or 'self'), the same object filled out as
 * `{ id, name, url, images, credit, cloud: { config }, webhooks }`, one shape
 * at every level. A brand with no company resolves to its own name, url and
 * `cloud.config` under a null id, and `credit` says whether a parent is named.
 * `file(relPath)` reads the company level alone (its `company/` tree); which level's
 * file wins is levels.js's `levelFile`. `~/.omega/brands.json` says where the parent sits.
 * A line keeps its folder while that folder holds the brand, and no folder that is made to be
 * thrown away gets one; off this laptop the deploy's generated `config/company-resolved.json5`
 * and folder stand in for the parent. The contract: docs/manager/company.md.
 */

const fs = require('node:fs');
const path = require('node:path');
const JSON5 = require('json5');
const Logger = require('@omega.js/devkit/logger');
const { replaceJson } = require('@omega.js/devkit/write-json');
const { omegaHome } = require('@omega.js/devkit/omega-home');
const { isInTemp } = require('@omega.js/devkit/temp-dir');
const { realPath } = require('@omega.js/devkit/typed-path');
const { isPlainObject } = require('./merge.js');
const { setAtPath } = require('./defaults.js');
const { getAtPath } = require('./paths.js');

const logger = new Logger('company');

// The company TREE inside the parent brand's repo, and the pair an off-laptop run reads
// instead: the resolved layer's file and the folder of the shared files a build needs.
// The deploy snapshot GENERATES both beside the brand config, not under `.omega/`: every
// brand ignores that folder whole, so nothing under it would ever ride a mirror.
const COMPANY_DIR = 'company';
const COMPANY_RESOLVED_DIR = path.join('config', 'company-resolved');
const COMPANY_RESOLVED_FILE = `${COMPANY_RESOLVED_DIR}.json5`;

// The folders of backend code a company shares. Whatever else stands beside them, a key
// file or a .env, is read by no build and carried by no deploy.
const COMPANY_CODE_FOLDERS = ['routes', 'schemas', 'hooks', 'jobs'];

// The machine registry: brand id to { root, name, url, updatedAt }. One file,
// no other company-shaped state.
const REGISTRY_FILE = 'brands.json';

// `company: { id: 'self' }` is the company brand itself, kept visible on
// purpose: a parent brand keeps its company field rather than dropping it.
const SELF = 'self';

// What the resolved `company` carries from the parent's whole load, each at its
// own path. Only the Firebase block today: a later need adds its section here
// rather than the lot, and a page still gets no more than CLIENT_SECTIONS lists.
const PARENT_SECTIONS = ['cloud.config'];

// The `company` keys the LOADER fills: never typed, always resolved.
const RESOLVED_COMPANY_KEYS = ['name', 'url', 'images', 'credit', ...new Set(PARENT_SECTIONS.map((dotted) => dotted.split('.')[0]))];

// One warning per key per process: a missing parent, or a brand in two folders, is
// a state a whole build runs in, never a per-call event.
const warned = new Set();

// The brand roots whose parent is loading in this process: a brand reached
// again through its own company chain ends the walk there, so two brands
// naming each other each load once and neither throws.
const loading = new Set();

// The registry files whose every line this process has looked at: a command loads its
// config many times, and one look is enough.
const lookedThrough = new Set();

// One warning per process for a registry file that is there but will not parse.
let warnedUnreadable = false;

/**
 * The machine registry file.
 * @param {object} [options]
 * @param {object} [options.env] - Env object (defaults to process.env).
 * @returns {string} Absolute path to `<home>/brands.json`.
 */
function registryFile({ env = process.env } = {}) {
  return path.join(omegaHome({ env }), REGISTRY_FILE);
}

/**
 * Parse a JSON/JSON5 file, tolerantly: this whole module is a CACHE plus a
 * parent's own public facts, and neither may ever fail a brand's load.
 * @param {string} file - Absolute path.
 * @returns {object|null} The parsed object, or null.
 */
function readJson(file) {
  try {
    const parsed = JSON5.parse(fs.readFileSync(file, 'utf8'));
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * A brand root's authored omega.json5.
 * @param {string|null} root - Brand root.
 * @returns {object|null}
 */
function readBrandConfig(root) {
  return root ? readJson(path.join(root, 'config', 'omega.json5')) : null;
}

/**
 * A registry file as it stands, for a caller that must tell a broken one from none.
 * @param {string} file - The registry file.
 * @returns {object|null} Empty when it is not there, null when it does not parse.
 */
function registryIn(file) {
  return fs.existsSync(file) ? readJson(file) : {};
}

/**
 * What a run says of a registry file that does not parse.
 * @param {string} file - The registry file.
 * @param {string} missed - What the run could not do, e.g. `no brand recorded`.
 * @returns {string}
 */
function brokenRegistry(file, missed) {
  return `Machine registry ${file} does not parse: left as it is, ${missed}. Delete it and any omega verb rebuilds it.`;
}

/**
 * The whole machine registry.
 * @param {object} [options]
 * @param {object} [options.env] - Env object (defaults to process.env).
 * @returns {Object<string, { root: string, name: string, url: string, updatedAt: string }>}
 */
function readRegistry({ env = process.env } = {}) {
  return registryIn(registryFile({ env })) || {};
}

/**
 * A registry line's root when it is on this machine now, else null: the ONE
 * test both the reader and the write's prune apply, so a line the reader would
 * resolve is never a line the prune drops.
 * @param {object} line - A registry line.
 * @returns {string|null}
 */
function liveRoot(line) {
  return line && typeof line.root === 'string' && isDir(line.root) ? line.root : null;
}

/**
 * Whether a folder still holds a brand: its config names that id. A config that is there
 * and cannot be read counts, or one typing mistake in it would hand the line to a copy.
 * @param {string} root - The folder a registry line names.
 * @param {string} id - The brand's id.
 * @returns {boolean}
 */
function holdsBrand(root, id) {
  // lazy require: load.js depends on this module (resolveCompany)
  const { resolveConfigPath } = require('./load.js');
  if (!resolveConfigPath(root)) return false;

  const config = readBrandConfig(root);
  return !config || (config.brand || {}).id === id;
}

/**
 * Whether a folder is part of one of omega's packages, as a starter config and a test
 * project are: a template, never a brand. Every manifest above it is asked, since a test
 * project has one of its own.
 * @param {string} folder - The folder's real path.
 * @returns {boolean}
 */
function isInOmegaPackage(folder) {
  const parent = path.dirname(folder);
  const { name } = readJson(path.join(folder, 'package.json')) || {};

  return String(name).startsWith('@omega.js/') || (parent !== folder && isInOmegaPackage(parent));
}

/**
 * Whether a folder may stand in a machine registry. One that is made to be thrown away, in the
 * temp folder or in one of omega's packages, may only where the list lies in the temp folder too,
 * as every test's own does. Each is judged by its real path, so a link counts as where it leads.
 * @param {string} root - The folder.
 * @param {string} file - The registry file.
 * @returns {boolean}
 */
function mayStand(root, file) {
  return isInTemp(path.dirname(file)) || !(isInTemp(root) || isInOmegaPackage(realPath(root)));
}

/**
 * Record (or refresh) ONE brand's line in the machine registry; a folder that may not stand in
 * it gets none, and says nothing. A write PRUNES the lines whose root is gone and those that may
 * not stand there, and the first call of a process writes for the latter alone. While the folder
 * a line names still holds the brand, a run in a copy warns and takes no line. It NEVER throws: a
 * miss is inheritance-off. A file that will not parse is left alone, or every other brand is lost.
 * @param {object} entry - The brand's own facts: `id` (`brand.id`, the key), `root` (its
 *   root on this machine), `name` and `url` (`brand.name`, `brand.url`).
 * @param {object} [options]
 * @param {object} [options.env] - Env object (defaults to process.env).
 * @returns {boolean} True when the file was written, for a line that only went too.
 */
function recordBrand({ id, root, name, url }, { env = process.env } = {}) {
  if (!id || !root) return false;

  try {
    const file = registryFile({ env });
    if (!mayStand(root, file)) return false;

    const registry = registryIn(file);

    if (!registry) {
      if (!warnedUnreadable) {
        warnedUnreadable = true;
        logger.warn(brokenRegistry(file, 'no brand recorded'));
      }
      return false;
    }

    const isStray = (entry) => typeof entry?.root === 'string' && !mayStand(entry.root, file);
    const current = registry[id];
    const line = { root, name: name || null, url: url || null };
    const isRight = current && current.root === line.root && (current.name || null) === line.name && (current.url || null) === line.url;

    // The native call, so a link and another case of the letters are both the same folder
    const listed = isRight || isStray(current) ? null : liveRoot(current);
    const held = listed && holdsBrand(listed, id) && fs.realpathSync.native(listed) !== fs.realpathSync.native(root);

    if (held && firstWarning(`copy:${root}`)) {
      logger.warn(`Brand ${id} is in two folders on this machine. ${REGISTRY_FILE} keeps ${listed}; this run is in ${root}. To use this one, delete or rename the other, then run any omega verb here.`);
    }

    const keepsLine = isRight || held;
    const isFirstLook = !lookedThrough.has(file);
    lookedThrough.add(file);

    if (keepsLine && !(isFirstLook && Object.values(registry).some(isStray))) return false;

    if (!keepsLine) registry[id] = { ...line, updatedAt: new Date().toISOString() };

    const live = Object.fromEntries(Object.entries(registry).filter(([, entry]) => liveRoot(entry) && !isStray(entry)));
    const pruned = Object.keys(registry).filter((key) => !(key in live));

    replaceJson(file, live);

    new Logger('company', { env }).debug(`Registry write by ${process.argv[1] || process.argv0} (pid ${process.pid}): kept [${Object.keys(live).join(', ')}], pruned [${pruned.join(', ')}]`);
    return true;
  } catch {
    return false;
  }
}

/**
 * The generated layer an off-laptop run reads: what the dispatching machine
 * resolved, written beside the brand config and carried by the deploy snapshot.
 * @param {string|null} brandRoot
 * @returns {{ config: object, company: object }|null}
 */
function readResolvedLayer(brandRoot) {
  const generated = brandRoot ? readJson(path.join(brandRoot, COMPANY_RESOLVED_FILE)) : null;
  return generated && generated.company ? generated : null;
}

/** A directory that is really there. */
function isDir(dir) {
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Whether a key's warning is still unprinted in this process, marking it printed.
 * @param {string} key - What the line is about.
 * @returns {boolean}
 */
function firstWarning(key) {
  if (warned.has(key)) return false;
  warned.add(key);
  return true;
}

/**
 * The one line a missing parent prints, once per company id per process.
 * @param {string} id
 * @param {string} [root] - The folder its registry line names, when it has a line: that
 *   folder is gone, or holds no config.
 */
function warnMissing(id, root) {
  if (firstWarning(id)) {
    console.warn(root
      ? `Company ${id} is no longer at ${root}: its config and keys can be missing. Run any omega verb inside it once, where it is now.`
      : `Company ${id} is not on this machine: inheritance off. Clone it and run any omega verb inside it once.`);
  }
}

/**
 * The PARENT_SECTIONS of a config-shaped source, each at its own path and
 * always an object, so a reader never needs a fallback.
 * @param {object|null} source - A whole config, or a resolved `company` section.
 * @returns {object} e.g. `{ cloud: { config: {...} } }`.
 */
function carried(source) {
  const sections = {};

  PARENT_SECTIONS.forEach((dotted) => {
    const value = getAtPath(source, dotted);
    setAtPath(sections, dotted, isPlainObject(value) ? structuredClone(value) : {});
  });

  return sections;
}

/**
 * The parent brand's whole config, read by the SAME loader as the brand's own:
 * every layer and the schema defaults, no target, the production view, and no
 * line written in the machine registry. Its schema errors are the parent's, not
 * the child's; a folder with no config, a load that throws, or a cycle back to a
 * brand already loading answers null, and the brands-file line stands in.
 * @param {string} parentRoot - The parent's brand root on this machine.
 * @param {string|null} root - The child's brand root.
 * @param {string} id - The company id, for the warning.
 * @param {object} options - `env`, the env object the child's own load reads.
 * @returns {object|null} The parent's resolved config, or null.
 */
function loadParent(parentRoot, root, id, { env }) {
  if (loading.has(parentRoot)) return null;

  // lazy require: load.js depends on this module (resolveCompany)
  const { loadConfig, assertNoTypedCompany, resolveConfigPath } = require('./load.js');

  if (!resolveConfigPath(parentRoot)) {
    warnMissing(id, parentRoot);
    return null;
  }

  loading.add(root);

  try {
    // A registry line's root is a brand root by construction, so its own file
    // is judged even before it holds a targets/ tree.
    assertNoTypedCompany(path.join(parentRoot, 'config', 'omega.json5'), readBrandConfig(parentRoot));
    return loadConfig(parentRoot, undefined, { environment: 'production', record: false, env }).config;
  } catch (error) {
    if (firstWarning(`load:${id}`)) {
      logger.warn(`Company ${id} at ${parentRoot} does not load (${error.message}): its brands-file name and url stand in.`);
    }
    return null;
  } finally {
    loading.delete(root);
  }
}

/**
 * The company tree (`<root>/company`), when the root has one.
 * @param {string|null} root
 * @returns {string|null}
 */
function companyDir(root) {
  return root ? heldDir(path.join(root, COMPANY_DIR)) : null;
}

/** The folder itself when it is there, else null. */
function heldDir(dir) {
  return isDir(dir) ? dir : null;
}

/**
 * The wordmark a company hands its brands: the company brand's OWN wordmark.
 * @param {object} brand - A brand block.
 * @returns {{ wordmark?: string }}
 */
function wordmarkOf(brand) {
  const wordmark = brand && brand.images ? brand.images.wordmark : null;
  return wordmark ? { wordmark } : {};
}

/**
 * The resolver's answer, with `file()` the company level's own read.
 * @param {object} facts - The company's id/name/url/images/root, the `source`
 *   its PARENT_SECTIONS are carried from, the brand's own `webhooks` statement
 *   and `brandId`, plus the generated layer's config and folder (`dir`) on a
 *   runner, which has no parent root to find the tree under.
 * @returns {object} The resolveCompany() shape.
 */
function answer({ id = null, name = null, url = null, images = {}, source = null, root = null, dir = companyDir(root), config = null, configFile = null, webhooks = true, brandId = null }) {
  // The company level's own read; which level wins is levels.js's levelFile.
  // lazy require: levels.js depends on this module (resolveCompany)
  const file = (relPath) => require('./levels.js').fileAt(dir, relPath);

  const layerFile = configFile || file(path.join('config', 'omega.json5'));

  return {
    id,
    name: name || null,
    url: url || null,
    images: images || {},
    // The ONE answer every "by <parent>" line reads: the brand names a company
    // other than itself, and that company's name resolved.
    credit: Boolean(id && id !== SELF && id !== brandId && name),
    ...carried(source),
    // Typed boolean, default true: only an explicit `false` opts out.
    webhooks: webhooks !== false,
    root: root || null,
    dir,
    file,
    // The company CONFIG layer itself, already parsed: read from the parent's
    // company/config/omega.json5 here, handed over by the generated layer on a
    // runner.
    config: config || (layerFile ? readJson(layerFile) : null),
    configFile: layerFile || null,
  };
}

/**
 * The company a brand belongs to, filled from its typed `company.id`.
 *
 * @param {string} brandRoot - The brand (or standalone-project) root.
 * @param {object} [brandConfig] - The brand's authored config (default: read from the brand root).
 * @param {object} [options] - `env`: the env object that names the machine home (default `process.env`).
 * @returns {{ id: string|null, name: string|null, url: string|null, images: object, credit: boolean, cloud: { config: object }, webhooks: boolean, root: string|null, dir: string|null, file: Function, config: object|null, configFile: string|null }}
 *   `root` is the parent brand's root ON THIS MACHINE (null = inheritance off),
 *   `dir` its `company/` tree (a runner's carried folder) and `file(relPath)` that path inside it,
 *   `cloud` (each of PARENT_SECTIONS) the parent's own, or the brand's own when
 *   it is its own parent or has none.
 */
function resolveCompany(brandRoot, brandConfig, { env = process.env } = {}) {
  const root = brandRoot ? path.resolve(brandRoot) : null;
  const config = brandConfig || readBrandConfig(root) || {};
  const brand = config.brand || {};
  const id = config.company && typeof config.company.id === 'string' ? config.company.id.trim() : '';

  // The brand's OWN statement, on every branch: whose provider account the
  // manage walk may repoint. Never the company's to answer.
  const webhooks = !(config.company && config.company.webhooks === false);
  const reply = (facts) => answer({ ...facts, webhooks, brandId: brand.id });

  // No company: the brand IS the whole entity, so the company facts are its own
  // and every reader works without a fallback.
  if (!id) {
    return reply({ id: null, name: brand.name, url: brand.url, source: config });
  }

  // The company brand itself: its own company/ tree, its own public facts.
  if (id === SELF) {
    return reply({ id: SELF, name: brand.name, url: brand.url, images: wordmarkOf(brand), source: config, root });
  }

  const line = readRegistry({ env })[id];
  const parentRoot = liveRoot(line);

  // The parent's facts come from its whole load; a load that cannot answer
  // leaves the brands-file line's name and url, and the tree still inherits.
  if (parentRoot) {
    const parent = loadParent(parentRoot, root, id, { env }) || {};
    const parentBrand = parent.brand || {};

    return reply({
      id,
      name: parentBrand.name || line.name,
      url: parentBrand.url || line.url,
      images: wordmarkOf(parentBrand),
      source: parent,
      root: parentRoot,
    });
  }

  // Off this laptop: what the dispatching machine resolved rides beside the brand
  // config, its folder standing in for the tree with only the files a build needs.
  const generated = readResolvedLayer(root);
  if (generated) {
    const company = generated.company || {};
    return reply({
      id: company.id || id,
      name: company.name,
      url: company.url,
      images: company.images || {},
      source: company,
      dir: heldDir(path.join(root, COMPANY_RESOLVED_DIR)),
      config: generated.config || {},
      configFile: path.join(root, COMPANY_RESOLVED_FILE),
    });
  }

  // A config that already CARRIES the facts: composeTargetConfig freezes the resolved
  // company into a target's upload, because the deployed backend has no registry, no
  // company tree and no brand walk-up above it. A human never authors these keys: the
  // loader refuses them in a brand file.
  const frozen = config.company || {};
  if (frozen.name || frozen.url || frozen.images) {
    return reply({ id, name: frozen.name, url: frozen.url, images: frozen.images || {}, source: frozen });
  }

  // Known in the registry but the folder is gone: the cached public facts still
  // stand, the tree does not.
  if (line) {
    warnMissing(id, line.root);
    return reply({ id, name: line.name, url: line.url });
  }

  warnMissing(id);
  return reply({ id });
}

/**
 * The company tree a brand reads its shared files from: levelFile's and levelDir's
 * `companyRoot`, for a caller that resolves it once and hands it to each lookup.
 * @param {string|null} brandRoot - The brand root, null for a framework used alone.
 * @param {object} [options]
 * @param {object} [options.env] - The env object that names the machine home (default `process.env`).
 * @returns {string|null} Null with no brand, no company, or no tree of it here.
 */
function resolveCompanyRoot(brandRoot, { env } = {}) {
  return brandRoot ? resolveCompany(brandRoot, undefined, { env }).dir : null;
}

/**
 * Where a company keeps the backend code of one target of its brands.
 * @param {string} targetName - The target's name in each brand, its folder there too.
 * @returns {string} The folder the COMPANY_CODE_FOLDERS stand in, relative to the company's folder.
 */
function companyCodeDir(targetName) {
  return `targets/${targetName}/src`;
}

/**
 * The shared folders of that code, for a reader that must take nothing which stands beside them.
 * @param {string} targetName - As companyCodeDir takes it.
 * @returns {string[]} One path per COMPANY_CODE_FOLDERS entry, relative to the company's folder.
 */
function companyCodePaths(targetName) {
  return COMPANY_CODE_FOLDERS.map((folder) => `${companyCodeDir(targetName)}/${folder}`);
}

/**
 * The `brand.id` of the company a brand belongs to: its own where the brand is the company, or
 * names none. What this computer keeps once for a whole company is named by it.
 * @param {object} config - A config's `brand` and `company`, as written or resolved.
 * @returns {string|undefined}
 */
function companyBrandId({ brand, company }) {
  const id = company?.id;

  return id && id !== SELF ? id : brand?.id;
}

/**
 * The RESOLVED `company` section a config carries, picked from a
 * resolveCompany() answer: the typed `id` and `webhooks` around every
 * RESOLVED_COMPANY_KEYS entry, so a new PARENT_SECTIONS entry reaches every
 * writer of the section with no edit there.
 * @param {object} company - A resolveCompany() answer.
 * @returns {{ id: string|null, name: string|null, url: string|null, images: object, credit: boolean, cloud: { config: object }, webhooks: boolean }}
 */
function companySection(company) {
  const resolved = Object.fromEntries(RESOLVED_COMPANY_KEYS.map((key) => [key, company[key]]));

  return { id: company.id, ...resolved, webhooks: company.webhooks };
}

module.exports = {
  resolveCompany,
  resolveCompanyRoot,
  companyCodeDir,
  companyCodePaths,
  companyBrandId,
  companySection,
  companyDir,
  recordBrand,
  readRegistry,
  registryFile,
  registryIn,
  brokenRegistry,
  liveRoot,
  COMPANY_CODE_FOLDERS,
  COMPANY_DIR,
  COMPANY_RESOLVED_DIR,
  COMPANY_RESOLVED_FILE,
  COMPANY_SELF: SELF,
  RESOLVED_COMPANY_KEYS,
};
