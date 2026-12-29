/**
 * pack-local: make a tree installable somewhere else, where only what travels with it
 * resolves. It stages an INSTALL ROOT in place: each LOCAL package packed into
 * `<dir>/omega_modules/*.tgz`, every manifest naming one respelled, and a lockfile that
 * keeps each version the brand locked. `restore()` undoes it, and `recoverStaged()` what a
 * killed run left, neither over what a person saved meanwhile.
 * Packed: the `file:` deps of the root and every workspace member; their linked @omega.js
 * runtime deps, redirected by `overrides` on the ROOT manifest (npm honors them there only);
 * and the overrides the install root around carries. A `.tgz` spec is COPIED.
 * The contract: docs/shared/deploys.md.
 */

// Libraries
const fs = require('fs');
const path = require('path');
const jetpack = require('fs-jetpack');
const { runProgram } = require('./start-program.js');
const chalk = require('chalk').default;
const { readLock } = require('./brand-version.js');
const { inheritLock, movedVersions, pruneLockfile, regenerateLockfile } = require('./lockfile.js');
const { putBackFile, textOf } = require('./put-back.js');
const { resolveWanted } = require('./update.js');
const { formatJson, replaceJson } = require('./write-json.js');
const { findInstallRoot, resolvePackageDir, withHealLock, isDistFresh } = require('./local.js');
const { isInside } = require('./typed-path.js');
const { collectManifests } = require('./workspaces.js');

// Constants
const STAGING_DIR = 'omega_modules';
const LOCKFILE = 'package-lock.json';
// What a stage wrote over, for the run after one that was killed: a folder, so git and npm pass over all of it
const RECORD_DIR = path.join('.omega', 'staged');
const RECORD_FILE = 'files.json';
const SCOPE = '@omega.js/';
const FILE_SPEC = 'file:';
const DEP_BLOCKS = ['dependencies', 'devDependencies'];

/** A `file:` spec for a path, always POSIX-spelled (npm reads no backslashes). */
function fileSpec(from, target) {
  return FILE_SPEC + path.relative(from, target).split(path.sep).join('/');
}

/** Whether an override's value is a `file:` spec, not a version or a map of its own. */
const isFileRule = (rule) => typeof rule === 'string' && rule.startsWith(FILE_SPEC);

/**
 * Resolve a LINKED local package: the installed entry `resolvePackageDir` walks
 * to from `fromDir` (npm workspaces and `omega i local` hoist to the
 * brand/monorepo root), and only when that entry is a SYMLINK. A
 * symlink IS the local-era shape, and the registry may have no copy of what it
 * points at; a real directory is a registry install the remote can fetch itself.
 * @param {string} name - Package name.
 * @param {string} fromDir - Directory whose manifest declares it.
 * @returns {string|null} Absolute real path of the linked checkout, or null.
 */
function resolveLinkedPackage(name, fromDir) {
  const installed = resolvePackageDir(name, fromDir);
  if (!installed || jetpack.inspect(installed).type !== 'symlink') {
    return null;
  }

  return fs.realpathSync(installed);
}

/**
 * The install root `dir` belonged to before it became one of its own, the home of the
 * overrides and the lock it takes along: the brand around it, else the project it is built in.
 * @param {string} dir - The install root being staged.
 * @param {object} options
 * @param {boolean} options.hasLock - Whether `dir` has a lock of its own.
 * @returns {{ dir: string, pkg: object }|null} The root around, or null for a dir that stands alone.
 */
function installRootAround(dir, { hasLock }) {
  if (hasLock && findInstallRoot(dir) === dir) {
    return null;
  }

  const around = findInstallRoot(path.dirname(dir));
  return { dir: around, pkg: jetpack.read(path.join(around, 'package.json'), 'json') || {} };
}

/**
 * The overrides of the install root around, as another manifest can carry them: npm looks
 * a `$name` up in the root manifest it stands in, so each one is spelled out.
 * @param {object} pkg - The manifest of the root around.
 * @returns {Object<string, string|object>} Its overrides.
 */
function spelledOverrides({ overrides = {}, ...pkg }) {
  // The last block wins, as npm's own lookup answers
  const declared = { ...pkg.peerDependencies, ...pkg.dependencies, ...pkg.optionalDependencies, ...pkg.devDependencies };
  const spell = (rules) => Object.fromEntries(Object.entries(rules).map(([key, rule]) => [
    key,
    typeof rule === 'string' ? (rule.startsWith('$') && declared[rule.slice(1)]) || rule : spell(rule),
  ]));

  return spell(overrides);
}

/**
 * Put the inherited overrides into the staged manifest, under its own. A `file:` one is
 * left to the tarball that redirects it.
 * @param {object} options
 * @param {object} options.pkg - The staged root manifest (mutated).
 * @param {Object<string, string|object>} options.inherited - spelledOverrides() output.
 * @param {object|null} options.lock - The lock the dir starts from, null for none.
 * @returns {void}
 */
function carryOverrides({ pkg, inherited, lock }) {
  const own = pkg.overrides || {};
  const carried = Object.entries(inherited).filter(([key, rule]) => !isFileRule(rule) && !(key in own));
  if (!carried.length) return;

  pkg.overrides = { ...Object.fromEntries(carried), ...own };

  // npm refuses an override that gives a DIRECT dependency another spec than the manifest
  // does, so the manifest takes the override's
  for (const [key, rule] of carried) {
    const [, name, range] = /^(@?[^@]+)(?:@(.+))?$/.exec(key);
    const spec = typeof rule === 'string' ? rule : rule['.'] ?? range;
    const locked = lock?.packages?.[`node_modules/${name}`]?.version;

    if (!spec || spec === '*') continue;

    for (const block of DEP_BLOCKS) {
      const asked = pkg[block]?.[name];
      // `name@range` holds for some askers alone: one that asks for that very range, or one whose
      // locked version the override allows
      if (asked && (!range || asked === range || resolveWanted(spec, [locked]) === locked)) pkg[block][name] = spec;
    }
  }
}

/**
 * Every local package the install must carry, and where each one is named. An
 * ENTRY is one place a manifest names a package (respelled there, or redirected by
 * an override on the root); a SOURCE is the package itself, packed or copied once.
 *
 * @param {object} options - `dir`, the install root being staged, and:
 * @param {Array<object>} options.manifests - collectManifests() output.
 * @param {{ dir: string }|null} options.around - installRootAround() output.
 * @param {Object<string, string|object>} options.inherited - The overrides `around` carries.
 * @returns {{ entries: Array<object>, sources: Array<{ name: string, from: string }> }}
 *   Sources in pack order: direct first, then the linked ones they pull in.
 */
function collectTargets({ dir, manifests, around, inherited }) {
  const entries = [];
  const sources = [];
  const claimed = new Set();
  const rootManifest = manifests[0];

  const add = (entry) => {
    entries.push(entry);
    if (!claimed.has(entry.name)) {
      claimed.add(entry.name);
      sources.push({ name: entry.name, from: entry.from });
    }
  };

  // Direct: file: specs resolving OUTSIDE the dir, per manifest. A spec already
  // pointing inside is what the install carries, so it stays as it is.
  for (const manifest of manifests) {
    for (const block of DEP_BLOCKS) {
      for (const [name, spec] of Object.entries(manifest.pkg[block] || {})) {
        if (!spec.startsWith(FILE_SPEC)) {
          continue;
        }

        const from = path.resolve(manifest.dir, spec.slice(FILE_SPEC.length));
        if (!isInside(dir, from)) {
          add({ name, from, manifest, block });
        }
      }
    }
  }

  // Inherited: the overrides of the install root this dir was part of, the
  // ones npm would have applied to it there (the second hop's linked client).
  const ownOverrides = rootManifest.pkg.overrides || {};

  for (const [name, spec] of Object.entries({ ...inherited, ...ownOverrides })) {
    if (!isFileRule(spec) || claimed.has(name)) {
      continue;
    }

    const base = ownOverrides[name] === spec ? rootManifest.dir : around.dir;
    const from = path.resolve(base, spec.slice(FILE_SPEC.length));
    if (!isInside(dir, from)) {
      add({ name, from, manifest: rootManifest, block: null });
    }
  }

  // Transitive: each packed package's linked @omega.js runtime deps. A copied
  // tarball has none to walk: whatever it needed was resolved a hop ago and
  // rides along as an inherited override.
  for (let index = 0; index < sources.length; index++) {
    const source = sources[index];
    if (source.from.endsWith('.tgz')) {
      continue;
    }

    const manifest = jetpack.read(path.join(source.from, 'package.json'), 'json');
    for (const name of Object.keys((manifest || {}).dependencies || {})) {
      if (!name.startsWith(SCOPE) || claimed.has(name)) {
        continue;
      }

      const from = resolveLinkedPackage(name, source.from);
      if (!from) {
        continue; // Registry-installed (or absent): npm resolves it the normal way
      }

      add({ name, from, manifest: rootManifest, block: null });
    }
  }

  return { entries, sources };
}

/**
 * `npm pack` one local package into a folder, the one way a deploy and the publish rehearsal both do it. One of
 * omega's own is packed under its heal lock, and its `prepare` runs only when its dist is behind its source: a
 * rebuild empties that dist for a moment, under whatever runs from it.
 * @param {{ name: string, from: string }} source - The package, and the folder it is packed from.
 * @param {string} destination - Where the tarball goes.
 * @param {object} options - `log`, `stop` and `env`, as stageLocalPackages takes them.
 * @returns {Promise<string>} What npm printed, its last line the tarball's name.
 */
function packLocalPackage({ name, from }, destination, { log, stop, env }) {
  const pack = (flags = '') => runProgram(
    `npm pack --pack-destination "${destination}" --foreground-scripts=false${flags}`,
    { cwd: from, stdio: ['ignore', 'pipe', 'pipe'], ownGroup: true, stop, env },
  );
  if (!name.startsWith(SCOPE)) return pack();

  return withHealLock(from, () => pack(isDistFresh(from) ? ' --ignore-scripts' : ''), { mustHold: true, stop, log });
}

/**
 * Undo what a stage wrote over the files of a folder (putBackFile), and take its tarballs away. One
 * line names each file that a person saved meanwhile, which stays.
 * @param {string} root - The folder.
 * @param {object} stage - What the stage did, as its record holds it too.
 * @param {Array<{ file: string, original: string|null, staged: string|null, open?: boolean }>} stage.files - Each file from the
 *   root, its text before and after (null for no file); `open`, for the lockfile, while npm may still write it.
 * @param {boolean} stage.tarballs - Whether the staging folder is this stage's.
 * @param {Function} log - One line per file that stays.
 */
function putBack(root, { files, tarballs }, log) {
  for (const { file, original, staged, open } of files) {
    // A run killed under npm never learned what npm wrote: a lockfile that names a tarball is that
    const isOurs = (held) => held === staged || Boolean(open && held?.includes(`${STAGING_DIR}/`));

    if (!putBackFile(path.join(root, file), { original, isOurs })) {
      log(chalk.yellow(`  ⚠ ${file} was changed after omega staged it, so it stays as it is. Its omega entries may name ${STAGING_DIR}/, which is gone: check them before you commit it.`));
    }
  }

  if (tarballs) jetpack.remove(path.join(root, STAGING_DIR));
}

/**
 * Put a folder right that a killed run left staged: a deploy or a check runs it first, under the
 * folder's lock, so the record is no live run's.
 * @param {string} root - The folder, a brand's root.
 * @param {object} [options]
 * @param {Function} [options.log] - One line when it did, and one per file that stays (silent by default).
 */
function recoverStaged(root, { log = () => {} } = {}) {
  const record = path.join(root, RECORD_DIR);
  const stage = jetpack.read(path.join(record, RECORD_FILE), 'json');
  if (!stage) return;

  putBack(root, stage, log);
  jetpack.remove(record);
  log(chalk.yellow(`  ⚠ An omega run was ended before it put this brand's files back, so they are put back now and ${STAGING_DIR}/ is gone.`));
}

/**
 * Stage an install root's local packages into it.
 *
 * @param {object} options - Options.
 * @param {string} options.dir - The install root: a brand root, a target, or a generated functions folder.
 * @param {Function} [options.log] - One line per step (silent by default).
 * @param {object} [options.stop] - The hearStop of the deploy this is one step of.
 * @param {object} [options.env] - The environment npm runs in and is found on (default: process.env).
 * @param {boolean} [options.recoverable] - Keep a record in the folder until the restore, for recoverStaged: a
 *   brand's own files, never a generated folder, which the record would go up with.
 * @returns {Promise<{ staged: string[], restore: Function }>} The packed names, and the restore, once: a second does nothing.
 */
async function stageLocalPackages({ dir, log = () => {}, stop, env = process.env, recoverable = false }) {
  const root = path.resolve(dir);
  const lockPath = path.join(root, LOCKFILE);
  const stagingPath = path.join(root, STAGING_DIR);

  const pkg = jetpack.read(path.join(root, 'package.json'), 'json');
  if (!pkg) {
    return { staged: [], restore: async () => {} };
  }

  const originalLock = jetpack.read(lockPath);
  const hasLock = originalLock !== undefined;
  const around = installRootAround(root, { hasLock });
  const inherited = around ? spelledOverrides(around.pkg) : {};

  const manifests = collectManifests(root, pkg);
  const rootManifest = manifests[0];
  const { entries, sources } = collectTargets({ dir: root, manifests, around, inherited });

  if (!sources.length && hasLock) {
    return { staged: [], restore: async () => {} };
  }

  // As first read: what goes back after the deploy and after a failure
  const touched = [...new Set([rootManifest, ...entries.map((entry) => entry.manifest)])];
  const firstRead = touched.map((manifest) => ({ manifest, file: path.relative(root, manifest.file).split(path.sep).join('/'), original: textOf(manifest.file) }));
  const lock = { file: LOCKFILE, original: originalLock ?? null, staged: originalLock ?? null, open: true };

  // With nothing packed the staging folder is not this stage's: a spec pointing inside `dir` may read it
  const stage = { files: [], tarballs: sources.length > 0 };
  const record = path.join(root, RECORD_DIR);
  const keepRecord = () => {
    if (recoverable) replaceJson(path.join(record, RECORD_FILE), stage);
  };

  let restored = false;
  const restore = () => {
    if (restored) return;
    putBack(root, stage, log);
    if (recoverable) jetpack.remove(record);
    process.off('exit', restore);
    restored = true;
  };
  // A process that ends with nothing unwound, on a second Ctrl+C say, puts them back too, ahead of its
  // release of the folder's lock: a run that waits for it finds the files right
  process.prependListener('exit', restore);

  try {
    if (recoverable) jetpack.write(path.join(record, '.gitignore'), '*\n');
    keepRecord();

    if (sources.length) {
      jetpack.dir(stagingPath, { empty: true });
    }

    const tarballs = {};

    for (const source of sources) {
      // A `.tgz` was packed a hop ago, by the stage that produced the tree this
      // one is staging out of: copying it keeps the artifact identical and asks
      // nothing of sources that are a machine away.
      if (source.from.endsWith('.tgz')) {
        if (!jetpack.exists(source.from)) {
          throw new Error(`Local dependency ${source.name} names a tarball that is not there: ${source.from}`);
        }

        const filename = path.basename(source.from);
        jetpack.copy(source.from, path.join(stagingPath, filename));
        tarballs[source.name] = filename;
        log(`  ${chalk.green('✓')} Copied ${chalk.cyan(source.name)} → ${STAGING_DIR}/${filename}`);
        continue;
      }

      if (!jetpack.exists(path.join(source.from, 'package.json'))) {
        throw new Error(`Local dependency ${source.name} has no package.json at ${source.from}`);
      }

      log(`  ${chalk.dim('→')} Packing local package ${chalk.cyan(source.name)}...`);

      const output = await packLocalPackage(source, stagingPath, { log, stop, env });

      const filename = String(output).trim().split('\n').pop().trim();
      if (!filename.endsWith('.tgz') || !jetpack.exists(path.join(stagingPath, filename))) {
        throw new Error(`npm pack for ${source.name} did not produce a tarball (got: ${filename || 'nothing'})`);
      }

      tarballs[source.name] = filename;
      log(`  ${chalk.green('✓')} Staged ${chalk.cyan(source.name)} → ${STAGING_DIR}/${filename}`);
    }

    // From here to the regeneration nothing waits, so no save can come between this look and the writes
    const saved = [...firstRead, lock].find(({ file, original }) => textOf(path.join(root, file)) !== original);
    if (saved) {
      throw new Error(`${saved.file} was saved while omega packed, so it was not staged and stays as it is now. Run this again.`);
    }

    stage.files.push(lock);
    if (!hasLock) {
      inheritLock({ root, from: around.dir });
      lock.staged = textOf(lockPath);
    }
    carryOverrides({ pkg: rootManifest.pkg, inherited, lock: readLock(root).lock });

    const overrides = {};

    for (const entry of entries) {
      const tarball = path.join(stagingPath, tarballs[entry.name]);

      if (entry.block) {
        // Relative to the manifest that names it: a member's spec climbs out of
        // its own folder, the root's does not.
        entry.manifest.pkg[entry.block][entry.name] = fileSpec(entry.manifest.dir, tarball);
      } else {
        // A packed package still declares its own REGISTRY spec internally
        // (`@omega.js/client: ^0.1.0`), so only an override redirects that
        // nested resolution to the artifact beside it.
        overrides[entry.name] = fileSpec(root, tarball);
      }
    }

    if (Object.keys(overrides).length > 0) {
      rootManifest.pkg.overrides = Object.assign({}, rootManifest.pkg.overrides, overrides);
    }

    const respelled = firstRead.map(({ manifest, file, original }) => ({ file, original, staged: formatJson(manifest.pkg) }));
    stage.files.push(...respelled);
    keepRecord();
    for (const { file, staged } of respelled) {
      jetpack.write(path.join(root, file), staged);
    }
    // The regeneration's own first step, taken here so that the record knows its text too
    pruneLockfile({ root });
    lock.staged = textOf(lockPath);
    keepRecord();

    // A remote install runs `npm ci`, so the uploaded lockfile must match the staged
    // shape: npm keeps each version that fits what the manifests ask for, drops the links and
    // picks the rest (the one helper keeps it THIS dir's lock, never an enclosing workspace root's).
    log(`  ${chalk.dim('→')} Regenerating ${LOCKFILE} for the staged shape...`);
    await regenerateLockfile({ root, stop, env });
    Object.assign(lock, { staged: textOf(lockPath), open: false });
    keepRecord();

    const started = hasLock ? { from: root, lock: JSON.parse(originalLock) } : { from: around.dir };
    const moved = movedVersions({ root, ...started });
    if (moved.length) {
      const list = moved.map(({ name, locked, picked }) => `${name} ${locked} → ${picked}`).join(', ');
      log(chalk.yellow(`  ⚠ Not the versions ${path.basename(started.from)}/package-lock.json names: ${list}`));
    }
  } catch (error) {
    // Loud and clean: the deploy stops here, and the tree goes back
    // rather than sitting half-staged.
    restore();
    if (error.stopped) throw error;
    throw new Error(`Package staging failed, nothing deployed and ${path.basename(root)}/ restored:\n${error.message}`);
  }

  return { staged: sources.map((source) => source.name), restore: async () => restore() };
}

module.exports = { stageLocalPackages, recoverStaged, packLocalPackage, STAGING_DIR, LOCKFILE };
