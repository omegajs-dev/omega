// Vendors the private @omega.js workspace packages into a framework's dist/ so its
// published tarball is self-contained: a prepare-package `after` hook, run from the
// framework's cwd. It copies ONLY the referenced modules and their closure into
// <dist>/vendor/<package>/, rewrites every specifier to a relative path, and copies the
// `omega.vendorAssets` a manifest declares. TRANSACTIONAL: a failed run never leaves a
// part-rewritten dist. Package convention: the entry's directory is the module root
// ('@omega.js/x/foo' is src/foo.js). The manager's docs ride along (vendor-docs.js).
// The contract: docs/devkit/index.md.

const fs = require('fs');
const path = require('path');
const { isBuiltin } = require('node:module');
const jetpack = require('fs-jetpack');
const vendorDocs = require('./vendor-docs');
const Logger = require('../src/logger');
const { resolvePackageDir } = require('../src/local');
const { isInside } = require('../src/typed-path');
const { MODULE_FILE, LOADING_FILE, bareSpecifiers, packageName, stripComments } = require('../src/load-forms');

const logger = new Logger('devkit-vendor');

// Specifier body shared by every reference pattern: package name + optional subpath.
const SPECIFIER = '@omega\\.js\\/([a-z0-9-]+)(?:\\/([A-Za-z0-9._/-]+))?';

// The private workspace utility packages vendoring exists FOR (never published;
// hosts wire them as devDependencies). A dist reference to any OTHER @omega.js
// package is an error unless it's a declared runtime dependency: publishable
// packages (web, client, backend, ...) are never folded into a host's dist.
const VENDORABLE_PACKAGES = ['devkit', 'config', 'account', 'template-kit', 'analytics', 'monitoring'];

// The ways dist code can reference an @omega.js package: the one home of the
// reference shape, which the rewrite and every self-containment reader derive.
const REFERENCE_PREFIXES = [
  'require(?:\\.resolve)?\\(\\s*', // require / require.resolve
  'from\\s+',                     // import|export ... from
  'import\\s*\\(\\s*',             // dynamic import()
  'import\\s+',                   // side-effect import
];

// Each pattern captures: 1 = prefix (kept verbatim on rewrite), 2 = quote,
// 3 = package name, 4 = subpath. The match ends at the closing quote, so
// trailing syntax (`)`, `;`) is untouched.
const REFERENCE_PATTERNS = REFERENCE_PREFIXES.map((prefix) => new RegExp(`(${prefix})(['"])${SPECIFIER}\\2`, 'g'));

// A raw reference to a vendorable, the self-containment gates' one shape: it
// surviving into a shipped tree is a broken install, those packages never being
// published. Match whole file contents, never lines (`from` may end a line).
const PRIVATE_REFERENCE = new RegExp(
  `(?:${REFERENCE_PREFIXES.join('|')})['"]@omega\\.js\\/(${VENDORABLE_PACKAGES.join('|')})(?:['"/])`,
);

// Matches relative requires/imports: the walk of package-internal dependencies.
// Group 2 = the relative path in every pattern.
const RELATIVE_PATTERNS = [
  /require(?:\.resolve)?\(\s*(['"])(\.{1,2}\/[^'"]+)\1/g,
  /from\s+(['"])(\.{1,2}\/[^'"]+)\1/g,
  /import\s*\(\s*(['"])(\.{1,2}\/[^'"]+)\1/g,
  /import\s+(['"])(\.{1,2}\/[^'"]+)\1/g,
];

// Whether a path names its file in full, so it gains no `.js`.
const namesFile = (name) => MODULE_FILE.test(name) || name.endsWith('.json');

// Map a package subpath ('' | 'logger' | 'test/scope' | 'logger.js' |
// 'fixtures/package.json') to its module-root-relative file.
function subpathToFile(subpath, packageRoot) {
  const name = subpath || 'index';
  if (namesFile(name)) {
    return name;
  }

  // Directory modules: '@omega.js/devkit/translate' → 'translate/index.js',
  // '@omega.js/devkit/test' → 'test/index.mjs'
  if (packageRoot && !jetpack.exists(path.join(packageRoot, `${name}.js`))) {
    const index = ['index.mjs', 'index.js'].find((file) => jetpack.exists(path.join(packageRoot, name, file)));
    if (index) return `${name}/${index}`;
  }

  return `${name}.js`;
}

// Collect the modules and declaration files under dir that are host code. Never follows
// a symlink (a shipped fixture's node_modules links to itself), and never enters
// node_modules, the vendor output or dist/defaults: those are consumer templates, where
// an @omega.js/* specifier, the framework's own name included, must survive.
function findHostModules(dir, vendorRoot) {
  const files = [];
  const queue = [dir];
  const defaultsRoot = path.join(dir, 'defaults');

  while (queue.length > 0) {
    const current = queue.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const abs = path.join(current, entry.name);
      if (entry.isSymbolicLink()) {
        continue;
      }
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules' && abs !== vendorRoot && abs !== defaultsRoot) {
          queue.push(abs);
        }
        continue;
      }
      if (entry.isFile() && LOADING_FILE.test(entry.name)) {
        files.push(abs);
      }
    }
  }

  return files;
}

// The vendored modules a shipped test/ folder (the package's `files` carries it)
// reaches by path, `require('../../dist/vendor/<package>/<sub>')`, which nothing
// in dist may reach: each answers { name, subpath, file }, a seed like a dist one.
function findTestSeeds(hostPackage, cwd, vendorRoot) {
  const testRoot = path.join(cwd, 'test');
  const ships = (hostPackage.files || []).some((entry) => entry.replace(/^\.\//, '').replace(/\/$/, '') === 'test');
  if (!ships || !jetpack.exists(testRoot)) {
    return [];
  }

  const seeds = [];
  for (const file of findHostModules(testRoot, vendorRoot)) {
    const contents = stripComments(jetpack.read(file) || '');
    for (const pattern of RELATIVE_PATTERNS) {
      for (const match of contents.matchAll(pattern)) {
        const target = path.resolve(path.dirname(file), match[2]);
        if (!isInside(vendorRoot, target)) continue;
        const [name, ...rest] = path.relative(vendorRoot, target).split(path.sep);
        seeds.push({ name, subpath: rest.join('/'), file });
      }
    }
  }
  return seeds;
}

// Locate a vendorable package's module root (the directory of its src/index.js
// entry) — resolved from the host first, falling back to devkit's own tree so
// devkit always self-resolves.
function resolvePackageRoot(name, cwd) {
  try {
    return path.dirname(require.resolve(`@omega.js/${name}`, { paths: [cwd, __dirname] }));
  } catch (error) {
    throw new Error(`[devkit vendor] Cannot resolve '@omega.js/${name}' from ${cwd} — is it a devDependency of the host?`);
  }
}

// A package's ROOT dir for asset vendoring: the plain `resolvePackageDir` walk,
// never require.resolve, which resolves `main`: on a fresh tree a dist-building
// package's `main` is not written yet (a CI checkout preparing desktop before
// web), and assets live in the package's SOURCES.
function resolveAssetPackageRoot(name, cwd) {
  for (const base of [cwd, __dirname]) {
    const dir = resolvePackageDir(name, base);
    if (dir && jetpack.read(path.join(dir, 'package.json'), 'json')?.name === name) {
      return dir;
    }
  }
  throw new Error(`[devkit vendor] Cannot resolve '${name}' from ${cwd} — is it a devDependency of the host?`);
}

// Copy the host's declared cross-package assets (package.json `omega.vendorAssets`)
// into dist. Sources are package-root-relative files or dirs; `to` is
// dist-relative and must stay inside dist.
function vendorDeclaredAssets(hostPackage, cwd, distPath) {
  const declarations = (hostPackage.omega && hostPackage.omega.vendorAssets) || [];
  const copied = [];

  for (const entry of declarations) {
    if (!entry || !entry.package || !entry.from || !entry.to) {
      throw new Error(`[devkit vendor] omega.vendorAssets entries need { package, from, to } — got ${JSON.stringify(entry)}`);
    }

    const source = path.join(resolveAssetPackageRoot(entry.package, cwd), entry.from);
    if (!jetpack.exists(source)) {
      throw new Error(`[devkit vendor] Asset source not found: ${entry.package}/${entry.from}`);
    }

    const destination = path.resolve(distPath, entry.to);
    if (destination === distPath || !isInside(distPath, destination)) {
      throw new Error(`[devkit vendor] Asset 'to' must stay inside the output dir — got ${entry.to}`);
    }

    jetpack.copy(source, destination, { overwrite: true });
    copied.push(`${entry.package}/${entry.from} → ${entry.to}`);
  }

  return copied;
}

// From a seed set of module-root-relative files, follow relative requires/imports
// inside the package until closure. Returns the full set of files to vendor.
function resolveNeededFiles(name, packageRoot, seeds) {
  const needed = new Set();
  const queue = [...seeds];

  while (queue.length > 0) {
    const relative = queue.pop();
    if (needed.has(relative)) continue;

    const abs = path.join(packageRoot, relative);
    if (!jetpack.exists(abs)) {
      throw new Error(`[devkit vendor] '@omega.js/${name}' has no module '${relative}' (requested by the host or a package-internal require)`);
    }
    needed.add(relative);

    // TypeScript reads `index.mjs` through the `index.d.mts` beside it, so the two travel together.
    const types = relative.replace(/\.mjs$/, '.d.mts');
    if (types !== relative && jetpack.exists(path.join(packageRoot, types))) queue.push(types);

    // Comments never register as dependencies (#354) — the file is COPIED
    // verbatim, only the scan reads the stripped text.
    const contents = stripComments(jetpack.read(abs) || '');
    for (const pattern of RELATIVE_PATTERNS) {
      for (const match of contents.matchAll(pattern)) {
        let dep = path.join(path.dirname(relative), match[2]).split(path.sep).join('/');
        if (!namesFile(dep)) dep = `${dep}.js`;
        queue.push(dep);
      }
    }
  }

  return needed;
}

/**
 * Vendor the @omega.js modules a host framework actually uses into its dist and
 * rewrite the references.
 *
 * @param {object} [options]
 * @param {string} [options.cwd] - Host framework root (defaults to process.cwd())
 * @returns {{ rewritten: number, vendored: Object<string, string[]>, assets: string[], docs: object, vendorRoot: string }}
 */
function vendorPackages(options) {
  options = options || {};
  const cwd = path.resolve(options.cwd || process.cwd());

  const hostPackage = jetpack.read(path.join(cwd, 'package.json'), 'json');
  if (!hostPackage) {
    throw new Error(`[devkit vendor] No package.json found in ${cwd}`);
  }

  const output = (hostPackage.preparePackage && hostPackage.preparePackage.output) || './dist';
  const distPath = path.resolve(cwd, output);
  if (!jetpack.exists(distPath)) {
    throw new Error(`[devkit vendor] Output dir does not exist: ${distPath} — run prepare first`);
  }

  const vendorRoot = path.join(distPath, 'vendor');

  // The docs tree ships inside the manager (a no-op for any other package), on
  // every prepare, independent of dist. The Claude plugin ships from GitHub.
  const docs = vendorDocs({ cwd });

  // Declared cross-package assets copy on every run, independent of whether
  // any dist JS references @omega.js modules.
  const assets = vendorDeclaredAssets(hostPackage, cwd, distPath);
  if (assets.length > 0) {
    logger.log(`Vendored ${assets.length} declared asset(s) into ${hostPackage.name}: ${assets.join(', ')}`);
  }

  // The host's OWN name is never a vendor candidate: files that reference it (boot
  // harnesses, consumer fixtures under src/test/) run in a CONSUMER context where it
  // resolves via the consumer's node_modules. Those references survive verbatim.
  const hostSelfName = (hostPackage.name || '').startsWith('@omega.js/')
    ? hostPackage.name.slice('@omega.js/'.length)
    : null;

  // Published @omega.js RUNTIME deps (desktop's and extension's @omega.js/client) are
  // never vendor candidates either: client is a shared singleton, and a vendored copy
  // would duplicate it and freeze its version. Vendoring is ONLY for the private
  // workspace packages that never publish.
  const publishedNames = new Set(
    Object.keys({
      ...(hostPackage.dependencies || {}),
      ...(hostPackage.peerDependencies || {}),
      ...(hostPackage.optionalDependencies || {}),
    })
      .filter((name) => name.startsWith('@omega.js/'))
      .map((name) => name.slice('@omega.js/'.length))
  );
  const neverVendor = (name) => name === hostSelfName || publishedNames.has(name);

  // Package roots resolve once per name — subpath → file mapping needs them
  // to detect directory modules (translate/index.js vs translate.js).
  const packageRoots = new Map();
  const rootFor = (name) => {
    if (!packageRoots.has(name)) {
      packageRoots.set(name, resolvePackageRoot(name, cwd));
    }
    return packageRoots.get(name);
  };

  // 1. Scan dist for @omega.js references: which files need rewriting, which modules
  // are used. RAW on purpose (no stripComments): step 4's rewrite and CI's
  // self-containment check read raw text, so a comment-only reference must still land
  // in filesToRewrite.
  const seedsByPackage = new Map();
  const addSeed = (name, subpath, abs) => {
    if (neverVendor(name)) return false;
    if (!VENDORABLE_PACKAGES.includes(name)) {
      throw new Error(`[devkit vendor] ${hostPackage.name} references '@omega.js/${name}' (${path.relative(cwd, abs)}), which is not a vendorable private utility (${VENDORABLE_PACKAGES.join(', ')}): declare it as a runtime dependency instead, or drop the reference`);
    }
    if (!seedsByPackage.has(name)) seedsByPackage.set(name, new Set());
    seedsByPackage.get(name).add(subpathToFile(subpath, rootFor(name)));
    return true;
  };

  const filesToRewrite = [];
  findHostModules(distPath, vendorRoot).forEach((abs) => {
    const contents = jetpack.read(abs);
    if (!contents || !contents.includes('@omega.js/')) {
      return;
    }
    let uses = false;
    for (const pattern of REFERENCE_PATTERNS) {
      for (const match of contents.matchAll(pattern)) {
        uses = addSeed(match[3], match[4], abs) || uses;
      }
    }
    if (uses) filesToRewrite.push(abs);
  });

  // A shipped suite's by-path requires seed the same closure; the suite itself
  // already names relative paths, so it is never rewritten.
  findTestSeeds(hostPackage, cwd, vendorRoot).forEach(({ name, subpath, file }) => addSeed(name, subpath, file));

  // Nothing left to rewrite: a dist that references no @omega.js package, or an
  // ALREADY-rewritten one, whose files import FROM dist/vendor. Never remove that dir:
  // a prepare wipes the whole output dir first, so one existing HERE means a
  // standalone re-run, not a stale leftover.
  if (seedsByPackage.size === 0) {
    if (jetpack.exists(vendorRoot)) {
      logger.log(`${hostPackage.name} dist is already vendored (no unrewritten @omega.js references) — left intact`);
    } else {
      logger.log(`No @omega.js references found in ${hostPackage.name} dist — nothing to vendor`);
    }
    return { rewritten: 0, vendored: {}, assets, docs, vendorRoot };
  }

  // The copy below goes OVER THE TOP of an existing vendor tree, never a full reset. In
  // a MIXED dist (rewritten files plus one watch-mode copy that skipped the hook) the
  // scan seeds the still-RAW file alone, so wiping first would leave every rewritten
  // import dangling.
  const vendorExisted = jetpack.exists(vendorRoot);

  // Failure paths roll back only what THIS run could have created: with no
  // pre-existing tree the whole dir goes (zero half-state — dist JS is untouched
  // at that point, so the unreferenced vendor dir goes too); with one, it stays,
  // because removing it breaks the rewritten files it serves.
  const rollbackVendor = () => {
    if (!vendorExisted) jetpack.remove(vendorRoot);
  };

  // 2. Selective copy per package: seeds + transitive relative deps, nothing else. The
  // seed set GROWS as the vendored modules are read, to a fixed point, so a package
  // only a vendored file needs ships too. Seeds come from the STRIPPED source: a
  // commented-out require is no dependency. A failure here rolls back.
  const vendored = {};
  try {
    let grew = true;
    while (grew) {
      grew = false;
      for (const [name, seeds] of [...seedsByPackage]) {
        const packageRoot = rootFor(name);
        const needed = resolveNeededFiles(name, packageRoot, seeds);
        vendored[name] = [...needed].sort();

        for (const relative of needed) {
          const contents = stripComments(jetpack.read(path.join(packageRoot, relative)) || '');
          if (!contents.includes('@omega.js/')) continue;
          for (const pattern of REFERENCE_PATTERNS) {
            for (const match of contents.matchAll(pattern)) {
              const dependency = match[3];
              // A published runtime dep (@omega.js/client) resolves from the
              // host's node_modules at consumer runtime — same rule as host code.
              if (neverVendor(dependency)) continue;
              if (!VENDORABLE_PACKAGES.includes(dependency)) {
                throw new Error(`[devkit vendor] vendored '@omega.js/${name}/${relative}' references '@omega.js/${dependency}', which is not a vendorable private utility (${VENDORABLE_PACKAGES.join(', ')}) — declare it as a runtime dependency of ${hostPackage.name} instead, or drop the reference`);
              }
              const file = subpathToFile(match[4], rootFor(dependency));
              if (!seedsByPackage.has(dependency)) seedsByPackage.set(dependency, new Set());
              if (!seedsByPackage.get(dependency).has(file)) {
                seedsByPackage.get(dependency).add(file);
                grew = true;
              }
            }
          }
        }
      }
    }

    for (const [name, files] of Object.entries(vendored)) {
      const packageRoot = rootFor(name);
      for (const relative of files) {
        jetpack.copy(path.join(packageRoot, relative), path.join(vendorRoot, name, relative), { overwrite: true });
      }
    }
  } catch (error) {
    rollbackVendor();
    throw error;
  }

  // 3. Guard BEFORE touching any dist file (the after-hook runner can't block,
  // so a guard failure must leave dist exactly as prepare wrote it): every bare
  // specifier in the vendored modules must resolve from the host at consumer
  // runtime — i.e. live in its dependencies/peerDependencies/optionalDependencies.
  const hostRuntimeDeps = {
    ...(hostPackage.dependencies || {}),
    ...(hostPackage.peerDependencies || {}),
    ...(hostPackage.optionalDependencies || {}),
  };
  const missing = new Set();
  jetpack.find(vendorRoot, { matching: '**/*' }).filter((file) => LOADING_FILE.test(file)).forEach((file) => {
    for (const { specifier } of bareSpecifiers(jetpack.read(path.resolve(file)) || '')) {
      const name = packageName(specifier);
      // Cross-references between @omega.js packages are never host deps: the
      // vendorable ones become sibling paths in step 4's rewrite, and a
      // published runtime dep (client) resolves from the host's node_modules.
      if (name.startsWith('@omega.js/')) {
        continue;
      }
      if (!isBuiltin(name) && !hostRuntimeDeps[name]) {
        missing.add(name);
      }
    }
  });
  if (missing.size > 0) {
    rollbackVendor(); // dist JS is untouched, so a vendor dir this run created goes too
    throw new Error(`[devkit vendor] ${hostPackage.name} must declare runtime dependencies used by vendored modules: ${[...missing].join(', ')}`);
  }

  // 4. Rewrite the @omega.js references to relative paths into the vendor dirs, in the
  // host's files AND inside the vendored trees, where a surviving specifier is
  // MODULE_NOT_FOUND on a published install. Every file is computed in memory first;
  // a mid-batch write failure restores the originals before rethrowing.
  const vendoredFilesToRewrite = Object.entries(vendored)
    .flatMap(([name, files]) => files.map((relative) => path.join(vendorRoot, name, relative)));

  const rewrites = [];
  [...filesToRewrite, ...vendoredFilesToRewrite].forEach((abs) => {
    const contents = jetpack.read(abs);
    let updated = contents;
    for (const pattern of REFERENCE_PATTERNS) {
      updated = updated.replace(pattern, (match, prefix, quote, name, subpath) => {
        // Host files can only carry vendorable names here (the scan threw
        // otherwise); a vendored file can still carry a non-vendorable one
        // inside a COMMENT, which the seed scan strips and never validated.
        if (neverVendor(name) || !VENDORABLE_PACKAGES.includes(name)) return match;
        const target = path.join(vendorRoot, name, subpathToFile(subpath, rootFor(name)));
        let relative = path.relative(path.dirname(abs), target).split(path.sep).join('/');
        if (!relative.startsWith('.')) {
          relative = `./${relative}`;
        }
        return `${prefix}${quote}${relative}${quote}`;
      });
    }
    if (updated !== contents) {
      rewrites.push({ abs, contents, updated });
    }
  });

  const written = [];
  try {
    for (const rewrite of rewrites) {
      jetpack.write(rewrite.abs, rewrite.updated);
      written.push(rewrite);
    }
  } catch (error) {
    for (const rewrite of written) {
      jetpack.write(rewrite.abs, rewrite.contents);
    }
    throw new Error(`[devkit vendor] Rewrite failed mid-batch (${error.message}) — ${written.length} already-written file(s) restored, dist is unchanged`);
  }
  const rewritten = rewrites.length;

  const summary = Object.entries(vendored).map(([name, files]) => `${name} (${files.length})`).join(', ');
  logger.log(`Vendored ${summary} into ${path.relative(cwd, vendorRoot)}, rewrote ${rewritten} file(s) in ${hostPackage.name}`);

  return { rewritten, vendored, assets, docs, vendorRoot };
}

module.exports = vendorPackages;
// The canonical vendorable list — watch-all's vendor propagation watches
// exactly the packages this tool folds into dists.
module.exports.VENDORABLE_PACKAGES = VENDORABLE_PACKAGES;
module.exports.PRIVATE_REFERENCE = PRIVATE_REFERENCE;
module.exports.subpathToFile = subpathToFile;
