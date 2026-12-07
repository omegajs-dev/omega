/**
 * The company layer's ONE resolver: a brand's typed `company: { id, webhooks }`
 * in (`id` the parent's brand.id, or 'self'), the same object filled out as
 * `{ id, name, url, images, credit, cloud: { config }, webhooks }`, one shape
 * at every level. A brand with no company resolves to its own name, url and
 * `cloud.config` under a null id, and `credit` says whether a parent is named.
 * Inheritance is ONE rule: a file the child lacks resolves from the parent's
 * `company/` tree at the same path, through `file(relPath)`. The machine registry
 * `~/.omega/brands.json` says where the parent sits; off this laptop the
 * deploy's generated `config/company-resolved.json5` stands in for it.
 * The contract: docs/manager/company.md.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const JSON5 = require('json5');
const Logger = require('@omega.js/devkit/logger');
const { writeJson } = require('@omega.js/devkit/write-json');
const { isPlainObject } = require('./merge.js');
const { setAtPath } = require('./defaults.js');

const logger = new Logger('company');

// The company TREE inside the parent brand's repo, and the file an off-laptop
// run reads the resolved layer from: GENERATED beside the brand config by the
// deploy snapshot, which is the only place a brand-wide generated file can sit
// and still ride a mirror (git cannot re-include a path under an excluded
// directory, and every brand ignores `.omega/` whole).
const COMPANY_DIR = 'company';
const COMPANY_RESOLVED_FILE = path.join('config', 'company-resolved.json5');

// The machine registry: brand id to { root, name, url, updatedAt }. One file,
// no other company-shaped state.
const REGISTRY_FILE = 'brands.json';

// `company: { id: 'self' }` is the company brand itself, kept visible on
// purpose (Ian 2026-09-12: "dont retire parent field for parent brands, i like
// it visible").
const SELF = 'self';

// What the resolved `company` carries from the parent's whole load, each at its
// own path. Only the Firebase block today: the whole `company` section ships to
// every browser, so a later need adds its section here rather than the lot.
const PARENT_SECTIONS = ['cloud.config'];

// The `company` keys the LOADER fills: never typed, always resolved.
const RESOLVED_COMPANY_KEYS = ['name', 'url', 'images', 'credit', ...new Set(PARENT_SECTIONS.map((dotted) => dotted.split('.')[0]))];

// One warning per company id per process: a missing parent is a state a whole
// build runs in, never a per-call event.
const warned = new Set();

// The brand roots whose parent is loading in this process: a brand reached
// again through its own company chain ends the walk there, so two brands
// naming each other each load once and neither throws.
const loading = new Set();

// One warning per process for a registry file that is there but will not parse.
let warnedUnreadable = false;

/**
 * The machine home OMEGA keeps its per-machine state in. `OMEGA_HOME` moves it
 * (the test lanes point it at a temp dir so a fixture never writes a real line).
 * @returns {string} Absolute path.
 */
function omegaHome() {
  return process.env.OMEGA_HOME || path.join(os.homedir(), '.omega');
}

/**
 * The machine registry file.
 * @returns {string} Absolute path to `<home>/brands.json`.
 */
function registryFile() {
  return path.join(omegaHome(), REGISTRY_FILE);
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
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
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
 * The whole machine registry.
 * @returns {Object<string, { root: string, name: string, url: string, updatedAt: string }>}
 */
function readRegistry() {
  return readJson(registryFile()) || {};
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
 * Record (or refresh) ONE brand's line in the machine registry, which is what
 * every `loadConfig()` does for the brand it just loaded: the map of where the
 * brands are on this machine maintains itself.
 *
 * IDEMPOTENT: a line whose root, name and url already match is left untouched
 * (`updatedAt` is not churn). It NEVER throws: a read-only home, a racing
 * writer, or a machine with no home directory at all is a registry that misses,
 * which is inheritance-off, never a failed load.
 *
 * A write also PRUNES the lines whose root is gone: the file is a map of what
 * is on this machine, so a brand that was deleted or moved (and re-recorded
 * under its new root) leaves nothing behind to resolve into. A line whose root
 * is on disk is never pruned (`liveRoot`, the reader's own test).
 *
 * A registry file that is THERE but will not parse is never rewritten: writing
 * over it would keep one line and drop every other brand. The write itself is
 * a rename of a finished temp file, so a racing reader never sees half a file.
 * Every write logs its caller and the kept and pruned ids at debug level.
 *
 * @param {object} entry - The brand's own facts.
 * @param {string} entry.id - `brand.id` (the key).
 * @param {string} entry.root - The brand root on this machine.
 * @param {string} [entry.name] - `brand.name`.
 * @param {string} [entry.url] - `brand.url`.
 * @returns {boolean} True when a line was written.
 */
function recordBrand({ id, root, name, url }) {
  if (!id || !root) return false;

  try {
    const file = registryFile();
    const registry = fs.existsSync(file) ? readJson(file) : {};

    if (!registry) {
      if (!warnedUnreadable) {
        warnedUnreadable = true;
        logger.warn(`Machine registry ${file} does not parse: left as it is, no brand recorded. Delete it and any omega verb rebuilds it.`);
      }
      return false;
    }

    const current = registry[id];
    const line = { root, name: name || null, url: url || null };

    if (current && current.root === line.root && (current.name || null) === line.name && (current.url || null) === line.url) {
      return false;
    }

    registry[id] = { ...line, updatedAt: new Date().toISOString() };

    const live = Object.fromEntries(Object.entries(registry).filter(([, entry]) => liveRoot(entry)));
    const pruned = Object.keys(registry).filter((key) => !(key in live));

    const temp = `${file}.${process.pid}.tmp`;
    writeJson(temp, live);
    fs.renameSync(temp, file);

    logger.debug(`Registry write by ${process.argv[1] || process.argv0} (pid ${process.pid}): kept [${Object.keys(live).join(', ')}], pruned [${pruned.join(', ')}]`);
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
 * Whether a key's warning is still unprinted in this process, marking it
 * printed: a parent's state is one a whole build runs in, never a per-call event.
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
 */
function warnMissing(id) {
  if (firstWarning(id)) {
    console.warn(`Company ${id} is not on this machine: inheritance off. Clone it and run any omega verb inside it once.`);
  }
}

/**
 * The PARENT_SECTIONS of a config-shaped source, each at its own path and
 * always an object, so a reader never needs a fallback.
 * @param {object|null} source - A whole config, or a resolved `company` section.
 * @returns {object} e.g. `{ cloud: { config: {...} } }`.
 */
function carried(source) {
  // lazy require: validate.js reads RESOLVED_COMPANY_KEYS from this module
  const { getPath } = require('./validate.js');
  const sections = {};

  PARENT_SECTIONS.forEach((dotted) => {
    const value = getPath(source, dotted);
    setAtPath(sections, dotted, isPlainObject(value) ? structuredClone(value) : {});
  });

  return sections;
}

/**
 * The parent brand's whole config, read by the SAME loader as the brand's own:
 * every layer and the schema defaults, no target, the production view, and no
 * line written in the machine registry. Its schema errors are the parent's, not
 * the child's; a load that throws, or a cycle back to a brand already loading,
 * answers null, and the brands-file line stands in.
 * @param {string} parentRoot - The parent's brand root on this machine.
 * @param {string|null} root - The child's brand root.
 * @param {string} id - The company id, for the warning.
 * @returns {object|null} The parent's resolved config, or null.
 */
function loadParent(parentRoot, root, id) {
  if (loading.has(parentRoot)) return null;

  // lazy require: load.js depends on this module (resolveCompany)
  const { loadConfig, assertNoTypedCompany } = require('./load.js');
  loading.add(root);

  try {
    // A registry line's root is a brand root by construction, so its own file
    // is judged even before it holds a targets/ tree.
    assertNoTypedCompany(path.join(parentRoot, 'config', 'omega.json5'), readBrandConfig(parentRoot));
    return loadConfig(parentRoot, undefined, { environment: 'production', record: false }).config;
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
  const dir = root ? path.join(root, COMPANY_DIR) : null;
  return dir && isDir(dir) ? dir : null;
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
 * The resolver's answer, built around ONE inheritance rule.
 * @param {object} facts - The company's id/name/url/images/root, the `source`
 *   its PARENT_SECTIONS are carried from, the brand's own `webhooks` statement
 *   and `brandId`, plus the generated layer's config when there is no tree to
 *   read one from.
 * @returns {object} The resolveCompany() shape.
 */
function answer({ id = null, name = null, url = null, images = {}, source = null, root = null, config = null, configFile = null, webhooks = true, brandId = null }) {
  const dir = companyDir(root);

  // The WHOLE inheritance rule: a brand-level file the child lacks resolves
  // from the parent's company/ at the same relative path. Nothing per-kind.
  const file = (relPath) => {
    const candidate = dir && relPath ? path.join(dir, relPath) : null;
    return candidate && fs.existsSync(candidate) ? candidate : null;
  };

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
 * @param {object} [brandConfig] - The brand's authored config, when the caller
 *   already has it (loadConfig does); read from the brand root otherwise.
 * @returns {{ id: string|null, name: string|null, url: string|null, images: object, credit: boolean, cloud: { config: object }, webhooks: boolean, root: string|null, dir: string|null, file: Function, config: object|null, configFile: string|null }}
 *   `root` is the parent brand's root ON THIS MACHINE (null = inheritance off),
 *   `file(relPath)` that path inside the parent's `company/` when it exists,
 *   `cloud` (each of PARENT_SECTIONS) the parent's own, or the brand's own when
 *   it is its own parent or has none.
 */
function resolveCompany(brandRoot, brandConfig) {
  const root = brandRoot ? path.resolve(brandRoot) : null;
  const config = brandConfig || readBrandConfig(root) || {};
  const brand = config.brand || {};
  const id = config.company && typeof config.company.id === 'string' ? config.company.id.trim() : '';

  // The brand's OWN statement, on every branch: whose provider account the
  // manage walk may repoint (#677). Never the company's to answer.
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

  const line = readRegistry()[id];
  const parentRoot = liveRoot(line);

  // The parent's facts come from its whole load; a load that cannot answer
  // leaves the brands-file line's name and url, and the tree still inherits.
  if (parentRoot) {
    const parent = loadParent(parentRoot, root, id) || {};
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

  // Off this laptop: what the dispatching machine resolved rides beside the
  // brand config. Never a tree, so `file()` answers null for everything.
  const generated = readResolvedLayer(root);
  if (generated) {
    const company = generated.company || {};
    return reply({
      id: company.id || id,
      name: company.name,
      url: company.url,
      images: company.images || {},
      source: company,
      config: generated.config || {},
      configFile: path.join(root, COMPANY_RESOLVED_FILE),
    });
  }

  // A config that already CARRIES the facts: composeTargetConfig freezes the
  // resolved company into a target's upload (the deployed backend has no
  // registry, no company tree and no brand walk-up above it), so what the
  // dispatching machine resolved is the answer here. A human never authors
  // these keys: the loader refuses them in a brand file.
  const frozen = config.company || {};
  if (frozen.name || frozen.url || frozen.images) {
    return reply({ id, name: frozen.name, url: frozen.url, images: frozen.images || {}, source: frozen });
  }

  // Known in the registry but the folder is gone: the cached public facts still
  // stand, the tree does not.
  if (line) {
    return reply({ id, name: line.name, url: line.url });
  }

  warnMissing(id);
  return reply({ id });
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
  companySection,
  recordBrand,
  readRegistry,
  registryFile,
  COMPANY_DIR,
  COMPANY_RESOLVED_FILE,
  COMPANY_SELF: SELF,
  RESOLVED_COMPANY_KEYS,
};
