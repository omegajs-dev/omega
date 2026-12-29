/**
 * omega.json5 discovery + loading: ONE authored location per project dir,
 * config/omega.json5, and one merge chain. The chain, the overlays, the target names and
 * the target layer: docs/shared/config.md § Resolution.
 *
 * Never probe functions/config or dist/config from the TARGET root: the staged compose
 * output must not read back as an authored local layer, or a brand edit goes stale behind
 * the previous stage. The resolved `targets` map is kept only to enumerate the enabled
 * targets; settings are never read from it. Secrets throw BEFORE any merge, while schema
 * findings come back as `errors`, so callers pick their strictness.
 */

const fs = require('node:fs');
const path = require('node:path');
const JSON5 = require('json5');

const { deepMerge, isPlainObject } = require('./merge.js');
const { resolveCompany, companySection, recordBrand, RESOLVED_COMPANY_KEYS } = require('./company.js');
const { findKeyPaths } = require('./paths.js');
const { findSecretKeys } = require('./secrets.js');
const { validateConfig } = require('./validate.js');
const { assertTargetType } = require('./schema.js');
const { schemaDefaults } = require('./defaults.js');
const { targetNameFromDir, targetUrl } = require('./targets.js');
const { pagesAddress } = require('./repo.js');
const { LEVELS } = require('./levels.js');
const { onUnlessOff } = require('./env-when.js');
const { TWO_SHAPES_ERROR, hasTwoShapes, withOneShape } = require('./offer-shape.js');

const FILE_NAME = 'omega.json5';
const SEO_FILE_NAME = 'seo.json5';

// A file's own `seo: false`, the section alone: `seo: { enabled: false }` still reads the sidecar
const seoOn = onUnlessOff('seo');

const CONFIG_LOCATIONS = [
  path.join('config', FILE_NAME),
];

// Dirs a caller can resolve FROM that are one level below the target root: a
// backend's runtime cwd (functions/) and its staged build output (dist/, where
// `omega test` runs). Both normalize up before the brand walk.
const TARGET_SUBDIRS = ['functions', 'dist'];

/**
 * Resolve the omega.json5 path for a project dir.
 * @param {string} projectDir - The project root (target root in a brand monorepo).
 * @returns {string|null} Absolute path, or null when the project has none.
 */
function resolveConfigPath(projectDir) {
  const hit = CONFIG_LOCATIONS
    .map((relative) => path.join(projectDir, relative))
    .find((absolute) => fs.existsSync(absolute));

  return hit || null;
}

/**
 * The environment an overlay chain composes for. A lane that KNOWS the
 * environment its artifact is for (a production build, a deploy stage) names it
 * exactly the way composeTargetEnv() takes one for the `.env.<environment>`
 * overlay beside it; anything else gets `fallback`. One vocabulary, so a name
 * outside it is a caller defect and fails loud rather than resolving to no
 * overlay at all.
 * @param {string} [environment] - The environment the caller named, or undefined.
 * @param {string|null} fallback - What an unnamed environment resolves to.
 * @returns {string|null} The environment whose overlay composes, or null for none.
 */
function resolveOverlayEnvironment(environment, fallback) {
  // lazy require: env.js depends on this module (findBrandRoot)
  const { ENV_ENVIRONMENTS } = require('./env.js');

  if (environment === undefined || environment === null) return fallback;

  if (!ENV_ENVIRONMENTS.includes(environment)) {
    throw new Error(`Unknown environment "${environment}": must be one of [${ENV_ENVIRONMENTS.join(', ')}]`);
  }

  return environment;
}

/**
 * ONE layer's environment overlay: the `omega.<environment>.json5`
 * beside its own base file, the config mirror of the `.env` + `.env.<environment>`
 * pair. Only ONE environment is ever asked for, so an overlay named for
 * any other word is not a layer and is never read (nothing to warn about: it is
 * simply not part of the chain).
 * @param {string|null} basePath - The layer's omega.json5 path, or null when the layer has none.
 * @param {string|null} environment - The environment whose overlay composes (one of ENV_ENVIRONMENTS), or null for none.
 * @returns {string|null} Absolute overlay path, or null when there is no overlay.
 */
function resolveOverlayPath(basePath, environment) {
  if (!basePath || !environment) return null;

  const overlay = overlayPath(basePath, environment);
  return fs.existsSync(overlay) ? overlay : null;
}

/**
 * The ONE spelling of a layer's environment overlay: `omega.<environment>.json5`
 * beside its base file, whether or not either exists. Every reader and writer
 * of an overlay names it through here.
 * @param {string} basePath - The layer's omega.json5 path.
 * @param {string} environment - One of ENV_ENVIRONMENTS.
 * @returns {string} Absolute overlay path.
 */
function overlayPath(basePath, environment) {
  return path.join(path.dirname(basePath), `${path.basename(FILE_NAME, '.json5')}.${environment}.json5`);
}

/**
 * Cheap probe: does this project have an omega.json5 at all? Frameworks use it
 * to fail soft in non-consumer dirs (seeded-empty config); tooling uses it as
 * the "is this project migrated yet?" signal. Brand-aware like loadConfig:
 * a target inside a brand monorepo has a config even when its OPTIONAL
 * local-layer file is absent (the brand file is the config) — a target-dir-only
 * probe made every framework gate fail soft with an EMPTY config there
 * (desktop audit hard-failed loud; the extension build silently baked a
 * bundle with no brand config).
 * @param {string} projectDir
 * @returns {boolean}
 */
function hasOmegaConfig(projectDir) {
  if (resolveConfigPath(projectDir) !== null || findBrandConfigPath(projectDir) !== null) {
    return true;
  }

  // Mirror loadConfig's TARGET_SUBDIR → target-root fallback so probe and load
  // always agree — a probe-false/load-success split makes framework gates
  // proceed with an empty config, the failure this probe exists to prevent.
  return TARGET_SUBDIRS.includes(path.basename(path.resolve(projectDir)))
    && resolveConfigPath(path.dirname(path.resolve(projectDir))) !== null;
}

/**
 * Read one JSON5 file a person edits. JSON5's own message names no file, this error does.
 * @param {string} absolutePath
 * @returns {*} What the file holds.
 * @throws {Error} Naming the file and the reason, when it cannot be read or parsed.
 */
function readConfigFile(absolutePath) {
  try {
    return JSON5.parse(fs.readFileSync(absolutePath, 'utf8'));
  } catch (e) {
    throw new Error(`Failed to parse ${absolutePath}: ${e.message}`);
  }
}

/**
 * The ONE spelling of the seo sidecar's path: `seo.json5` beside a base file.
 * @param {string} basePath - A base omega.json5 path.
 * @returns {string} The sidecar path beside it, whether or not it exists.
 */
function seoSidecarPath(basePath) {
  return path.join(path.dirname(basePath), SEO_FILE_NAME);
}

/**
 * The brand root's seo sidecar, whose root IS that layer's `seo` section, so it
 * merges and is judged exactly like the base. A base whose own `seo` is `false`
 * has none: the file is never opened, or it would replace that `false`.
 * @param {string|null} basePath - The brand root's omega.json5 path, or null to read none.
 * @param {object|null} base - That file, parsed.
 * @returns {{ path: string|null, layer: object|null }} The sidecar's path and its
 *   `{ seo }` layer, both null when there is no sidecar.
 */
function readSeoSidecar(basePath, base) {
  const sidecarPath = basePath && seoOn(base) ? seoSidecarPath(basePath) : null;
  if (!sidecarPath || !fs.existsSync(sidecarPath)) return { path: null, layer: null };

  return { path: sidecarPath, layer: { seo: readConfigFile(sidecarPath) } };
}

/**
 * {brand}/targets/{target} → the brand root — only counts when the brand root
 * actually carries a config (a plain `targets` folder outside a brand monorepo
 * has none, so the walk-up is a no-op there). The env cascade (env.js) walks
 * the same way — this is the ONE definition of the hierarchy.
 * @param {string} projectDir - The target dir (or one of its TARGET_SUBDIRS: functions/, dist/).
 * @returns {string|null} Absolute brand root, or null outside a brand monorepo.
 */
function findBrandRoot(projectDir) {
  let targetDir = path.resolve(projectDir);

  // A backend's runtime cwd is its functions/ dir, and `omega test` resolves from the
  // staged dist/: the target root is one level up from either. Without this the walk looks
  // for targets/ one level too low, and a brand-root .env never joins the cascade.
  if (TARGET_SUBDIRS.includes(path.basename(targetDir))) {
    targetDir = path.dirname(targetDir);
  }

  const targetsDir = path.dirname(targetDir);
  if (path.basename(targetsDir) !== 'targets') return null;

  const brandRoot = path.dirname(targetsDir);
  return fs.existsSync(path.join(brandRoot, 'config', FILE_NAME)) ? brandRoot : null;
}

/**
 * The BRAND layer's omega.json5 for a project dir — the file a target inside a
 * brand monorepo rides when it has no local-layer file of its own.
 * @param {string} projectDir - Target dir, brand root, or a TARGET_SUBDIR of one (functions/, dist/).
 * @returns {string|null} Absolute brand omega.json5 path, or null outside a brand.
 */
function findBrandConfigPath(projectDir) {
  const brandRoot = findBrandRoot(projectDir);
  return brandRoot ? path.join(brandRoot, 'config', FILE_NAME) : null;
}

/**
 * The BRAND ROOT every company question is asked from: a target resolves it
 * through its brand, a brand root (or standalone project) answers for itself.
 *
 * Same normalization as findBrandRoot: the company is named by the brand's own
 * config, never by anything inside the runtime cwd or the staged build output.
 * Reading only `functions/` left a STANDALONE project resolving from dist/ (the
 * view `omega test` loads) looking one level too low, so its company layer
 * vanished.
 * @param {string} projectDir - Target dir, brand root, or a TARGET_SUBDIR of one (functions/, dist/).
 * @returns {string} Absolute brand (or standalone-project) root.
 */
function companyHostRoot(projectDir) {
  let dir = path.resolve(projectDir);
  if (TARGET_SUBDIRS.includes(path.basename(dir))) dir = path.dirname(dir);

  return findBrandRoot(dir) || dir;
}

/**
 * The inheritable company layer: the company file minus each `targets` entry
 * the brand never declares, so a company gives values to a brand's targets and
 * never declares one. With no entry left, the layer has no `targets` at all.
 * @param {object|null} config - A company file or its overlay, already gated raw.
 * @param {string[]} declared - The target names the brand's own layers hold.
 * @returns {object|null} The layer to merge, or null with no file.
 */
function stripCompanyPlumbing(config, declared) {
  if (!config) return null;
  const { targets, ...inheritable } = config;
  const kept = Object.keys(targets || {}).filter((name) => declared.includes(name));
  if (!kept.length) return inheritable;

  return { ...inheritable, targets: Object.fromEntries(kept.map((name) => [name, targets[name]])) };
}

/**
 * The target names a brand declares itself: the `targets` keys of each layer
 * it authors (the brand file, the target's file, and the overlay of each).
 * @param {...(object|null)} layers - The brand's own raw layers.
 * @returns {string[]}
 */
function ownTargetNames(...layers) {
  return layers.flatMap((layer) => (layer && isPlainObject(layer.targets) ? Object.keys(layer.targets) : []));
}

/**
 * SEARCH upward from any directory to the nearest brand-monorepo root: the first ancestor
 * carrying an omega.json5 that is not itself a TARGET of a brand above it. findBrandRoot
 * only CLASSIFIES one target dir; a standalone project resolves to itself here.
 *
 * BOUNDED at the nearest `.git` (checked first, since a brand root is normally its own git
 * root): past it is somebody else's tree. The plugin's inject hook bounds its walk alike.
 *
 * @param {string} startDir - Any directory inside the project tree
 * @returns {string|null} Absolute brand (or standalone-project) root, or null
 *   when no omega.json5 exists anywhere up the tree.
 */
function resolveBrandRoot(startDir) {
  let dir = path.resolve(startDir);

  while (true) {
    // A backend's functions/ dir carries the target's config (functions/config/)
    // but is never a root itself — its target dir one level up is. Its staged
    // dist/ carries the same compose output and is no more a root than
    // functions/ is.
    if (!TARGET_SUBDIRS.includes(path.basename(dir)) && resolveConfigPath(dir)) {
      const grandparent = path.dirname(path.dirname(dir));
      const isTargetOfBrand = path.basename(path.dirname(dir)) === 'targets'
        && fs.existsSync(path.join(grandparent, 'config', FILE_NAME));

      if (!isTargetOfBrand) {
        return dir;
      }
    }

    // Repo boundary — stop here rather than statting out through the host
    // filesystem to /.
    if (fs.existsSync(path.join(dir, '.git'))) return null;

    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function stripTargets(config) {
  if (!config) return null;
  const { targets, ...shared } = config;
  return shared;
}

/**
 * The company keys nobody types, refused where a human writes them: the BRAND
 * file, the COMPANY file, and a brand root's own file read as the local layer.
 * Any other local layer is exempt: it may be a staged compose output, which
 * carries the RESOLVED facts on purpose (the deployed runtime has no registry
 * and no company tree to re-resolve them from).
 * @param {string|null} file - The layer's path, for the message.
 * @param {object|null} data - The parsed layer.
 */
function assertNoTypedCompany(file, data) {
  if (!data || !isPlainObject(data.company)) return;

  const typed = RESOLVED_COMPANY_KEYS.filter((key) => data.company[key] !== undefined);
  if (typed.length) {
    throw new Error(`${typed.map((key) => `company.${key}`).join(', ')} in ${file} is resolved from the company, delete it: the brand types company: { id: '<parent brand.id>' } (or 'self') and the loader fills the rest`);
  }
}

/**
 * Whether the local layer is a brand ROOT's own file: no brand above it, and its
 * folder holds the `targets/` tree findBrandRoot walks. A staged compose output
 * lives inside a target and its upload ships that folder alone, so it has none.
 * Unlike resolveBrandRoot, it asks for that tree: a lone uploaded config is no root.
 * @param {string|null} localPath - The local layer's omega.json5 path.
 * @param {string|null} brandPath - The brand layer's path, null with no brand above.
 * @returns {boolean}
 */
function isBrandRootFile(localPath, brandPath) {
  if (brandPath || !localPath) return false;
  return fs.existsSync(path.join(path.dirname(path.dirname(localPath)), 'targets'));
}

/**
 * Raw-file hard fails, applied BEFORE any merge: a key named `__proto__` (any
 * code that assigns it sets the object's prototype, never the key), secrets
 * anywhere in the file (requested target or not) and the legacy targets ARRAY
 * (it would silently mangle into {0: 'web', …} through the merge).
 */
function assertUsableRawFile(file, data) {
  if (!data) return;

  const protos = findKeyPaths(data, (key) => key === '__proto__');
  if (protos.length) {
    throw new Error(`\`__proto__\` is not a usable key name in ${file}: ${protos.join(', ')}`);
  }

  const secrets = findSecretKeys(data);
  if (secrets.length) {
    throw new Error(`Secret-shaped keys in ${file} — secrets live in .env, never in ${FILE_NAME}: ${secrets.join(', ')}`);
  }

  if (data.targets !== undefined && !isPlainObject(data.targets)) {
    throw new Error(`targets in ${file} must be an object keyed by target name (key presence = enabled) — the legacy array form is not valid ${FILE_NAME}`);
  }
}

/**
 * Each layer's environment overlay and the brand root's seo sidecar (the brand
 * slot from a target, the local slot with no brand above), then the raw-file
 * gate every one of those files passes. ONE copy for both readers of the
 * chain: an overlay or a sidecar meets the SAME hard fails as its base, so the
 * gate is one block that cannot drift.
 * @param {object} options - Each layer's base path (`companyPath`, `brandPath`,
 *   `localPath`) and parsed file, and the `environment` the overlays are FOR (null reads none).
 * @returns {{ companyOverlay: object|null, brandOverlay: object|null, localOverlay: object|null, brandSeo: object|null, localSeo: object|null }}
 *   Each layer's overlay and `{ seo }` sidecar layer, or null where it has none.
 */
function resolveLayerFiles({ companyPath, company, brandPath, brand, localPath, local, environment }) {
  const companyOverlayPath = resolveOverlayPath(companyPath, environment);
  const brandOverlayPath = resolveOverlayPath(brandPath, environment);
  const localOverlayPath = resolveOverlayPath(localPath, environment);

  const companyOverlay = companyOverlayPath ? readConfigFile(companyOverlayPath) : null;
  const brandOverlay = brandOverlayPath ? readConfigFile(brandOverlayPath) : null;
  const localOverlay = localOverlayPath ? readConfigFile(localOverlayPath) : null;
  // The sidecar is the brand root's file only: a target reads it as the brand
  // layer, and the local layer reads it only where there is no brand above.
  const brandSeo = readSeoSidecar(brandPath, brand);
  const localSeo = readSeoSidecar(brandPath ? null : localPath, local);

  assertUsableRawFile(companyPath, company);
  assertUsableRawFile(brandPath, brand);
  assertUsableRawFile(localPath, local);
  assertUsableRawFile(brandSeo.path, brandSeo.layer);
  assertUsableRawFile(localSeo.path, localSeo.layer);
  assertUsableRawFile(companyOverlayPath, companyOverlay);
  assertUsableRawFile(brandOverlayPath, brandOverlay);
  assertUsableRawFile(localOverlayPath, localOverlay);
  assertNoTypedCompany(companyPath, company);
  assertNoTypedCompany(brandPath, brand);
  assertNoTypedCompany(companyOverlayPath, companyOverlay);
  assertNoTypedCompany(brandOverlayPath, brandOverlay);

  if (isBrandRootFile(localPath, brandPath)) {
    assertNoTypedCompany(localPath, local);
    assertNoTypedCompany(localOverlayPath, localOverlay);
  }

  return { companyOverlay, brandOverlay, localOverlay, brandSeo: brandSeo.layer, localSeo: localSeo.layer };
}

/**
 * WHICH target a STANDALONE project is (no brand root above it, so no dir to
 * read the name off): the single declared target of the framework's type, else
 * the type word. A deployed backend staged from `api: { type: 'backend' }` is
 * the `api` target, so its entry is the target layer, `enabled` is true and its
 * url derives, exactly as it does inside the brand it was staged from. Two
 * targets of one type have no single answer, so the type word stands.
 * @param {object} targets - The merged targets map.
 * @param {string} target - The framework type this project runs.
 * @returns {string} The target name.
 */
function standaloneTargetName(targets, target) {
  const matches = Object.keys(targets || {})
    .filter((name) => isPlainObject(targets[name]) && targets[name].type === target);

  return matches.length === 1 ? matches[0] : target;
}

/**
 * ONE layer's contribution to a target's config: its `targets.<name>` entry,
 * or null when that layer says nothing about this target. Every merge chain
 * (loadConfig and composeTargetConfig alike) folds the layers through this.
 * @param {object|null} layer - A raw config layer (company, brand, or local).
 * @param {string|null} name - The resolved target name.
 * @returns {object|null} The target layer, or null.
 */
function targetLayerOf(layer, name) {
  return layer && layer.targets && isPlainObject(layer.targets[name]) ? layer.targets[name] : null;
}

/**
 * Enabled targets of a config (raw or resolved): the keys of its `targets`
 * object — key presence IS the enablement signal.
 * @param {object} config
 * @returns {string[]}
 */
function getEnabledTargets(config) {
  const targets = config ? config.targets : undefined;
  return isPlainObject(targets) ? Object.keys(targets) : [];
}

/**
 * The RESOLVED `company` section: the same keys the consumer typed (`{ id }`,
 * and `{ webhooks }` when the brand opts out), filled with the company's public
 * facts. A brand with no company resolves to its OWN name, url and
 * `cloud.config` under a null id, so no reader anywhere needs a fallback.
 * @param {string} hostRoot - The brand root the company is named from.
 * @param {object} config - The merged config (its `company`, `brand` and `cloud` blocks).
 * @param {object} options - `env`, the env object the load reads.
 * @returns {{ id: string|null, name: string|null, url: string|null, images: object, credit: boolean, cloud: { config: object }, webhooks: boolean }}
 */
function companyFacts(hostRoot, config, { env }) {
  return companySection(resolveCompany(hostRoot, config, { env }));
}

/**
 * Fill an unset `brand.url` with the `web` target's default Pages address:
 * a brand with no domain of its own writes nothing (or nulls a declared one
 * out) and every reader still gets a real url. Mutates the merged config.
 * @param {object} config - The merged config (its `brand` and `repo` blocks).
 * @param {object} targets - The merged `targets` map, every entry whole.
 * @returns {boolean} Whether `brand.url` was filled.
 */
function fillPagesBrandUrl(config, targets) {
  if (config.brand && config.brand.url) return false;

  const entry = isPlainObject(targets) ? targets.web : null;
  if (!isPlainObject(entry) || entry.type !== 'web') return false;

  const address = pagesAddress({ ...config, targets }, 'web');
  if (!address) return false;

  // pagesAddress resolved, so brand.id did and config.brand exists
  config.brand.url = address;
  return true;
}

/**
 * The config chain's file layers, weakest first in the ONE level order: each
 * level's base, then the brand level's seo sidecar, then its environment overlay.
 * The local file is the target level under a brand, else the brand level itself.
 * @param {object} options
 * @param {string|null} options.localPath - The local layer's omega.json5, or null.
 * @param {string|null} options.brandPath - The brand root's omega.json5 above it, or null.
 * @param {string} options.hostRoot - The brand root the company is named from.
 * @param {string|null} options.environment - The overlay to read, or null for none.
 * @param {object} options.env - The env object that names the machine home.
 * @returns {{ layers: Array<{ level: string, layer: object|null }>, company: object, files: { local: string|null, brand: string|null, company: string|null } }}
 */
function configLayers({ localPath, brandPath, hostRoot, environment, env }) {
  const local = localPath ? readConfigFile(localPath) : {};
  const brand = brandPath ? readConfigFile(brandPath) : null;

  // The company layer comes from the brand's typed `company: { id }` through the
  // ONE resolver, which also answers for a runner that received a
  // generated layer instead of a machine to resolve on.
  const company = resolveCompany(hostRoot, brand || local, { env });
  const companyPath = company.configFile;

  const { companyOverlay, brandOverlay, localOverlay, brandSeo, localSeo } = resolveLayerFiles({
    companyPath, company: company.config, brandPath, brand, localPath, local, environment,
  });
  const ownTargets = ownTargetNames(brand, brandOverlay, local, localOverlay);

  const byLevel = {
    company: [stripCompanyPlumbing(company.config, ownTargets), stripCompanyPlumbing(companyOverlay, ownTargets)],
    brand: brandPath ? [brand, brandSeo, brandOverlay] : [local, localSeo, localOverlay],
    target: brandPath ? [local, localOverlay] : [],
  };
  const layers = LEVELS.flatMap((level) => (byLevel[level] || []).map((layer) => ({ level, layer: withOneShape(layer) })));

  return { layers, company, files: { local: localPath, brand: brandPath, company: companyPath } };
}

/**
 * Merge the chain: each layer's shared keys and its `targets[name]` entry, or each layer
 * whole with no name, then the result over the framework level's `defaults`. In that order,
 * so a thing one layer turns off and a stronger one turns on again still has its defaults.
 * @param {object} options
 * @param {Array<object|undefined>} [options.defaults] - The framework level, weakest first.
 * @param {Array<{ layer: object|null }>} options.layers - configLayers()'s layers.
 * @param {string|null} [options.name] - The target name, null for a whole merge.
 * @returns {object} The merged config.
 */
function foldLayers({ defaults = [], layers, name = null }) {
  const files = layers.map(({ layer }) => layer);
  const said = name ? files.flatMap((layer) => [stripTargets(layer), targetLayerOf(layer, name)]) : files;

  return deepMerge(...defaults, deepMerge(...said));
}

/**
 * The merged `targets` map, in the order the brand file declares its targets, then any name
 * only a later brand or target file declares. A site's dev port is its place in this map, so
 * a layer that only gives a declared target values must not move it.
 * @param {Array<{ level: string, layer: object|null }>} layers - configLayers()'s layers.
 * @returns {object} The map, `{}` when no layer has one.
 */
function mergedTargets(layers) {
  const merged = deepMerge(...layers.map(({ layer }) => layer && layer.targets));
  const names = ownTargetNames(...layers.filter(({ level }) => level !== 'company').map(({ layer }) => layer));

  // Every merged name is an own one: configLayers() drops a company entry no own layer declares
  return Object.fromEntries([...new Set(names)].map((name) => [name, merged[name]]));
}

/**
 * The brand level's own `brand.url`: the strongest one stated at the company
 * or the brand level, the base a target derives its own url from.
 * @param {Array<{ level: string, layer: object|null }>} layers - configLayers()'s layers.
 * @returns {string|null}
 */
function brandLevelUrl(layers) {
  const stated = layers
    .filter(({ level, layer }) => (level === 'company' || level === 'brand') && layer && isPlainObject(layer.brand) && layer.brand.url)
    .map(({ layer }) => layer.brand.url);

  return stated.length ? stated[stated.length - 1] : null;
}

/**
 * Load + resolve a project's omega.json5. Schema findings come back as `errors`, never thrown.
 * @param {string} projectDir - The project root (target root in a brand monorepo).
 * @param {string} [target] - The framework TYPE this project runs; omitted = a whole merge.
 * @param {object} [options] - `defaults`: what this framework does differently from the schema.
 * @param {string} [options.environment] - The overlay's environment. A lane that builds a PRODUCTION
 *   artifact must name it: the default is this machine's, `development` from a terminal.
 * @param {boolean} [options.record] - `false` skips the brand's line in the machine registry.
 * @param {object} [options.env] - Env object for the whole load (defaults to process.env).
 * @returns {{ config: object, errors: string[], warnings: string[], enabled: boolean|null, name: string|null, files: { local: string, brand: string|null, company: string|null } }}
 *   `enabled` = whether the resolved `name` is listed under `targets`; both null with no target.
 */
function loadConfig(projectDir, target, options) {
  options = options || {};
  const { env = process.env } = options;

  if (target) assertTargetType(target);

  // From a TARGET_SUBDIR (functions/, dist/) the local layer is its own config/omega.json5
  // (the STAGED compose, the deployed runtime's view). Before any stage exists, fall back
  // to the target root's authored file one level up, so the load sees the same layers the
  // stage would compose.
  let localPath = resolveConfigPath(projectDir);
  if (!localPath && TARGET_SUBDIRS.includes(path.basename(path.resolve(projectDir)))) {
    localPath = resolveConfigPath(path.dirname(path.resolve(projectDir)));
  }
  const brandPath = findBrandConfigPath(projectDir);

  // The local-layer file is OPTIONAL inside a brand monorepo (the brand
  // file's targets section IS the per-target home): a target with
  // no omega.json5 of its own rides the brand file alone. Standalone
  // projects (no brand config above) still require their own file.
  if (!localPath && !brandPath) {
    throw new Error(`No ${FILE_NAME} found under ${projectDir} (looked in ${CONFIG_LOCATIONS.join(', ')}) — probe with hasOmegaConfig() first; legacy configs must be migrated (see docs/shared/config.md)`);
  }

  // Each layer's environment overlay: the environment the CALLER named, else this
  // machine's ambient answer, which is what a dev boot and a deployed runtime both want.
  // lazy require: env.js depends on this module (findBrandRoot)
  const { envEnvironment } = require('./env.js');
  const environment = resolveOverlayEnvironment(options.environment, envEnvironment({ env }));
  const { layers, files } = configLayers({ localPath, brandPath, hostRoot: companyHostRoot(projectDir), environment, env });

  const hasTargets = layers.some(({ layer }) => !!(layer && layer.targets));
  const targets = mergedTargets(layers);

  // WHICH target this is comes from its dir name: targets/community is
  // the `community` entry. Only brand-monorepo targets resolve through the
  // walk: a standalone project's dir name is arbitrary, so it is named by what
  // its own file declares for the framework it runs.
  const name = target ? (targetNameFromDir(projectDir) || standaloneTargetName(targets, target)) : null;

  // A dir whose entry runs a DIFFERENT framework has no honest resolution: the
  // caller would silently merge somebody else's target layer.
  const declared = name ? targets[name] : null;
  if (target && declared && declared.type && declared.type !== target) {
    throw new Error(`targets.${name} is type ${declared.type}; this project runs the ${target} framework`);
  }

  const config = foldLayers({ defaults: [schemaDefaults(target), options.defaults], layers, name });

  // Keep the merged targets map on the resolved config (presence = enabled). A whole merge
  // takes it too: the fold alone leaves the targets in the merge's order, not the brand's
  if (hasTargets) {
    config.targets = targets;
  }

  const filledBrandUrl = fillPagesBrandUrl(config, targets);

  // The target's own public URL, derived only while the resolved brand.url still equals the
  // BRAND layer's. A brand.url OVERRIDE that reached this target IS its url already, never
  // a base to stack the name on (shop.shop.acme.test, https://admin.localhost:4000).
  // The rules: docs/shared/config.md § Targets.
  if (target && name !== target && !config.url) {
    // A filled Pages address IS the brand layer's url: no layer stated one.
    const brandLayerUrl = (filledBrandUrl ? config.brand.url : null) || brandLevelUrl(layers);
    const resolvedUrl = (config.brand && config.brand.url) || null;

    const resolvedTargetUrl = resolvedUrl && resolvedUrl !== brandLayerUrl
      ? resolvedUrl
      : targetUrl(config, name);

    if (resolvedTargetUrl) {
      config.url = resolvedTargetUrl;
    }
  }

  const enabled = target
    ? hasTargets && Object.prototype.hasOwnProperty.call(targets, name)
    : null;

  const { errors, warnings } = validateConfig(config, { target });

  // A stronger file's save offer hides one with two shapes below it, which is no less wrong
  const offers = layers.flatMap(({ layer }) => [layer, targetLayerOf(layer, name)]).map((part) => part?.payment?.winback);
  if (offers.some(hasTwoShapes) && !errors.includes(TWO_SHAPES_ERROR)) errors.push(TWO_SHAPES_ERROR);

  // The `company` section comes back filled, so every reader of a parent fact reads one
  // shape whether the brand has a company, IS one, or stands alone. Filled AFTER
  // validation, so a typed name/url/images is still the author's key when the validator
  // judges it.
  config.company = companyFacts(companyHostRoot(projectDir), config, { env });

  // A brand run writes its own line in the machine registry, which is what makes
  // a sibling brand's `company: { id }` resolvable here without anyone maintaining
  // a map. A copy leaves the real folder's line alone. Never fails the load.
  if (options.record !== false) {
    recordBrand({
      id: config.brand && config.brand.id,
      root: companyHostRoot(projectDir),
      name: config.brand && config.brand.name,
      url: config.brand && config.brand.url,
    }, { env });
  }

  return { config, errors, warnings, enabled, name, files };
}

/**
 * What an upload keeps of one `targets` entry: its `type`, and the identifier its app declares,
 * which a backend sends a push to (bundle-id.js).
 * @param {object} entry - The merged entry.
 * @returns {{ type: string, app?: { appId: string } }}
 */
function uploadedEntry({ type, app }) {
  return { type, ...(app?.appId ? { app: { appId: app.appId } } : {}) };
}

/**
 * Compose the company+brand+local layers into ONE self-contained config file for a target's
 * deploy upload, where no brand walk-up is possible. `targets` keeps only uploadedEntry's part:
 * a raw merged map would re-apply a brand-target value above a local-shared one. Framework
 * defaults are NOT baked in, so they evolve with the shipped package.
 * @param {string} projectDir - Target root or one of its TARGET_SUBDIRS (functions/, dist/).
 * @param {string} target - Canonical target the upload serves ('backend').
 * @param {object} [options] - `env`: the env object that names the machine home (default `process.env`).
 * @param {string} [options.environment] - The overlay the upload is FOR. Omitted = no overlay.
 * @returns {{ config: object, files: { local: string|null, brand: string|null, company: string|null } }}
 *   A null `files` entry = that layer contributed no file.
 */
function composeTargetConfig(projectDir, target, options) {
  options = options || {};
  const { env = process.env } = options;

  assertTargetType(target);

  // No fallback: an unnamed environment composes NO overlay (see above).
  const environment = resolveOverlayEnvironment(options.environment, null);

  // Compose is a BUILD-time op over the AUTHORED layers: a TARGET_SUBDIR
  // (functions/, dist/) normalizes up to its target root, so a previously-staged
  // config/omega.json5 (compose OUTPUT) can never read back in as a local
  // layer — that would freeze brand edits behind the last stage.
  let targetRoot = path.resolve(projectDir);
  if (TARGET_SUBDIRS.includes(path.basename(targetRoot))) {
    targetRoot = path.dirname(targetRoot);
  }

  const localPath = resolveConfigPath(targetRoot);
  const brandPath = findBrandConfigPath(targetRoot);
  if (!localPath && !brandPath) {
    throw new Error(`No ${FILE_NAME} found under ${projectDir} (looked in ${CONFIG_LOCATIONS.join(', ')})`);
  }

  // The same chain loadConfig folds, with no framework level: framework
  // defaults evolve with the shipped package, so none is baked in.
  const { layers, files } = configLayers({ localPath, brandPath, hostRoot: companyHostRoot(targetRoot), environment, env });

  // Same collapse as loadConfig: the target dir NAMES the entry that is this
  // compose's target layer (outside a brand, the file's single target of this
  // framework's type).
  const targets = mergedTargets(layers);
  const name = targetNameFromDir(targetRoot) || standaloneTargetName(targets, target);

  const config = foldLayers({ layers, name });

  const hasTargets = layers.some(({ layer }) => !!(layer && layer.targets));
  if (hasTargets) {
    config.targets = Object.fromEntries(Object.entries(targets).map(([entryName, entry]) => (
      [entryName, isPlainObject(entry) && entry.type ? uploadedEntry(entry) : {}]
    )));
  }

  fillPagesBrandUrl(config, targets);

  // The resolved company rides the upload like every other layer above it: the
  // deployed runtime has no registry and no company tree, so the facts have to
  // be frozen in here.
  config.company = companyFacts(companyHostRoot(targetRoot), config, { env });

  return { config, files };
}

module.exports = { loadConfig, composeTargetConfig, assertNoTypedCompany, hasOmegaConfig, resolveConfigPath, overlayPath, seoSidecarPath, readConfigFile, getEnabledTargets, findBrandRoot, findBrandConfigPath, resolveBrandRoot, FILE_NAME, CONFIG_LOCATIONS, TARGET_SUBDIRS };
