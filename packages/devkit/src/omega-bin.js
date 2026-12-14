/**
 * omega-bin: the context-aware dispatcher behind every framework's `omega`/`omg`/`mgr`
 * bin. npm links one arbitrary winner of those bins, so this resolves the ROOT that owns
 * the cwd (a brand root, a standalone target, the monorepo root) and runs THAT root's CLI.
 * Below a root, a verb runs only inside a target of one of its owner frameworks, at that
 * target's root; any other verb refuses and prints the root form. A verb that needs no
 * brand and that only the manager owns runs the manager wherever it is typed. Stdlib plus
 * its siblings, loading the test runner's only to run one: it is vendored into every
 * framework dist. The contract: docs/devkit/index.md.
 */

const fs = require('fs');
const path = require('path');
const { createRequire } = require('module');
const { VERBS, TARGET_TYPE_TWIN, TARGET_ORDER, tokensOf, findVerb } = require('./verbs.js');
const { PICKER_FLAG, takePicker } = require('./target-picker.js');
const { isMonorepoRoot } = require('./monorepo-root.js');
const { respell, isInside, mapPathArgs, respellArgs, typedFromEnv, shownPath } = require('./typed-path.js');

// The framework packages, in the type rows' order: a multi-framework manifest
// dispatches the first framework in this order among those it declares.
const FRAMEWORK_NAMES = TARGET_TYPE_TWIN.map((row) => row.framework).filter(Boolean);

const MANAGER = '@omega.js/manager';

// Every package in the OMEGA monorepo carries this name prefix; no consumer
// target ever does. A manifest with it IS the package, never a project built
// on top of one (#757).
const OMEGA_SCOPE = '@omega.js/';

// A backend's runtime cwd (functions/) and its staged output (dist/): a VIEW of the target one
// level up, never a context of its own, though dist/ carries a composed config/omega.json5 and a
// generated manifest that would read as a brand root and a target. Stdlib twin of
// @omega.js/config's TARGET_SUBDIRS, the canonical list.
const TARGET_SUBDIRS = ['functions', 'dist'];

// The verbs that run with NO target context, every spelling (a flag-style alias
// selects a verb too): the registry's contextless rows. Any other verb run where
// no target exists would scaffold one into the cwd.
const CONTEXTLESS_VERBS = new Set(VERBS.filter((entry) => entry.scope === 'contextless').flatMap(tokensOf));

// The signing box's verbs. A box that hosts the Windows EV signing runner is a
// MACHINE, not a project: `omega runner` and `omega sign-windows` read their
// configuration from the runner home and run from any directory. Both belong
// to @omega.js/desktop, so with no target they go to desktop's CLI — the host
// when desktop won the bin link (a bare `npm i -g @omega.js/desktop`), else
// desktop resolved from the cwd (a monorepo checkout, a brand root) — and
// refuse naming the install when it is nowhere. They scaffold nothing
// ([#337](https://github.com/Omega-JS-Stack/omega/issues/337)).
const BOX_VERBS = new Set(VERBS.filter((entry) => entry.scope === 'box').map((entry) => entry.name));
const DESKTOP = '@omega.js/desktop';

// The contextless verbs only the manager answers, every spelling (onboard,
// status): no framework CLI knows them, so they run the manager wherever they
// are typed, inside a target included.
const MANAGER_VERBS = new Set(VERBS
  .filter((entry) => entry.scope === 'contextless' && entry.owners.every((owner) => owner === MANAGER))
  .flatMap(tokensOf));

/**
 * The signing-box verb this invocation selects, or null. The ONE reading of
 * "is this the box's", shared by the dispatcher below and by
 * @omega.js/desktop's CLI (which skips the project `.env` cascade for exactly
 * these) — two readings would drift, and the drift is a brand's token reaching
 * the box.
 *
 * Both spellings count: the bare token (`omega runner status`) and the `--`
 * flag desktop's alias table takes (`omega --runner`, `omega --sign-windows
 * --smoke`). `--help` is never one: it prints help, in every spelling. A box
 * verb sitting in an ARGUMENT position is not one either — `omega test runner`
 * runs the test verb — so the first positional has to be the box verb itself.
 *
 * @param {string[]} argv - Arguments after the bin name.
 * @returns {string|null} The box verb's canonical name, or null.
 */
function boxVerbOf(argv) {
  argv = argv || [];
  if (argv.includes('--help') || argv.includes('-h')) return null;

  const positional = argv.find((arg) => !arg.startsWith('-'));
  if (positional && BOX_VERBS.has(positional)) return positional;

  const flag = argv.find((arg) => arg.startsWith('--') && BOX_VERBS.has(arg.slice(2)));
  return flag ? flag.slice(2) : null;
}

/**
 * Boolean half of boxVerbOf — what callers that only need the yes/no ask.
 *
 * @param {string[]} argv - Arguments after the bin name.
 * @returns {boolean}
 */
function isBoxVerbArgv(argv) {
  return boxVerbOf(argv) !== null;
}

function readPackage(dir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  } catch (e) {
    return null;
  }
}

function frameworksOf(pkg) {
  if (!pkg) return [];
  const declared = Object.assign({}, pkg.dependencies || {}, pkg.devDependencies || {});
  return FRAMEWORK_NAMES.filter((name) => declared[name]);
}

/**
 * Is `dir` a brand-monorepo root? Carries a config/omega.json5 that is not
 * itself a TARGET_SUBDIR view (functions/, dist/) and not a TARGET of a brand above
 * it (directly under a targets/ dir whose parent also carries a brand config).
 * Stdlib twin of @omega.js/config's resolveBrandRoot rule — that module is the
 * canonical definition; this copy exists because the dispatcher cannot depend
 * on @omega.js/config.
 */
function isBrandRoot(dir) {
  if (TARGET_SUBDIRS.includes(path.basename(path.resolve(dir)))) return false;
  if (!fs.existsSync(path.join(dir, 'config', 'omega.json5'))) return false;

  const parent = path.dirname(dir);
  const isTargetOfBrand = path.basename(parent) === 'targets'
    && fs.existsSync(path.join(path.dirname(parent), 'config', 'omega.json5'));

  return !isTargetOfBrand;
}

/**
 * Walk up from startDir to the nearest dispatch context: a dir declaring a
 * framework (a target), then a brand root, then the monorepo root. An `@omega.js/*`
 * package's own root is never a target (its devDependencies on sibling frameworks
 * would read as one), so the walk passes it and keeps the nearest for the monorepo's
 * root form. The walk stops at the nearest `.git`, that directory still checked.
 *
 * @returns {{ kind: 'framework', name: string, dir: string }
 *   | { kind: 'brand', dir: string }
 *   | { kind: 'monorepo', dir: string, package?: { name: string, dir: string } } | null}
 */
function findTarget(startDir) {
  let dir = path.resolve(startDir);
  let omegaPackage = null;
  while (true) {
    const pkg = readPackage(dir);
    const isOmegaPackage = !!pkg && typeof pkg.name === 'string' && pkg.name.startsWith(OMEGA_SCOPE);

    if (isOmegaPackage) {
      omegaPackage = omegaPackage || { name: pkg.name, dir };
    } else {
      const matches = TARGET_SUBDIRS.includes(path.basename(dir)) ? [] : frameworksOf(pkg);
      if (matches.length > 1) {
        // Targets are one-framework-per-target by design: a multi-framework
        // manifest dispatches by FRAMEWORK_NAMES order, which must never be silent.
        console.error(`omega: ${dir} declares ${matches.length} frameworks (${matches.join(', ')}): dispatching ${matches[0]}`);
      }
      const own = matches[0] || null;
      if (own) return { kind: 'framework', name: own, dir };

      if (isBrandRoot(dir)) {
        return { kind: 'brand', dir };
      }
    }

    if (isMonorepoRoot(dir)) {
      return omegaPackage ? { kind: 'monorepo', dir, package: omegaPackage } : { kind: 'monorepo', dir };
    }

    // Repo boundary — stop here rather than statting out through the host
    // filesystem to /.
    if (fs.existsSync(path.join(dir, '.git'))) return null;

    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/**
 * The root a context runs its verbs from, what kind of root it is, and the
 * `--target=` word that picks the cwd's target or package there (null when the
 * cwd sits in none).
 *
 * @returns {{ dir: string, kind: 'brand'|'target'|'monorepo', target: string|null }}
 */
function rootOf(context, cwd) {
  if (context.kind === 'framework') {
    const targetsDir = path.dirname(context.dir);
    const brandRoot = path.dirname(targetsDir);
    // A target under a brand's targets/ runs from the brand root; a standalone target is its own root
    if (path.basename(targetsDir) === 'targets' && isBrandRoot(brandRoot)) {
      return { dir: brandRoot, kind: 'brand', target: path.basename(context.dir) };
    }
    return { dir: context.dir, kind: 'target', target: null };
  }

  if (context.kind === 'monorepo') {
    return { dir: context.dir, kind: 'monorepo', target: context.package ? path.basename(context.package.dir) : null };
  }

  // A brand: a dir under targets/ with no framework dep is still a target (a custom one)
  const [top, name] = path.relative(context.dir, cwd).split(path.sep);
  return { dir: context.dir, kind: 'brand', target: top === 'targets' && name ? name : null };
}

/**
 * The folder this command was typed in. In a workspace `npx` starts the bin at the workspace's
 * root and names that folder in INIT_CWD alone; an npm script's line is read from the root,
 * npm's own rule, and a parent that handed a folder on spelled the paths already.
 * @returns {string}
 */
function typedFolder() {
  const cwd = process.cwd();
  const { npm_command: npmCommand, INIT_CWD: initCwd } = process.env;
  const handed = shownPath('.') !== '.';
  return !handed && npmCommand === 'exec' && initCwd && isInside(cwd, initCwd) ? initCwd : cwd;
}

/**
 * Stand at the target's root before its framework's CLI starts, so a command typed in any
 * folder inside the target acts on the target: the typed paths spelled from that root, and
 * the folder they were typed in handed on, for the paths the command prints.
 * @param {string} dir - The target's root.
 * @param {string[]} argv - Arguments after the bin name.
 * @param {string|null} verb - The token that selects the verb.
 */
function enterTarget(dir, argv, verb) {
  const from = typedFolder();
  if (from === dir) return;

  const row = verb === null ? null : findVerb(verb);
  if (row && row.paths) {
    // Words are counted after the verb, so it is left out of the reading and put back in its place
    const at = argv.indexOf(verb);
    const rest = respellArgs(argv.filter((arg, index) => index !== at), row.paths, from, dir);
    process.argv = [...process.argv.slice(0, 2), ...rest.slice(0, at), verb, ...rest.slice(at)];
  }
  Object.assign(process.env, typedFromEnv(from, dir));
  process.chdir(dir);
}

/** Does the verb this token selects run in place below its root? */
function ownsInPlace(context, token) {
  // Only in a TARGET of one of its owner frameworks (a brand target or a standalone project); framework source is never a target
  if (context.kind !== 'framework') return false;
  // Every row the token selects counts: `serve` is web's dev alias and the backend's own verb
  return VERBS.some((row) => tokensOf(row).includes(token) && row.owners.includes(context.name));
}

/** Refuse a verb run below its root, printing the one command that runs it, its paths spelled from there. */
function refuseOutsideRoot(verb, argv, root, row) {
  const from = typedFolder();
  const rest = respellArgs(argv.filter((arg, index) => index !== argv.indexOf(verb)), row && row.paths, from, root.dir);
  // A brand-wide verb (only the manager owns it) runs once for the whole brand, so it picks no target
  const brandWide = root.kind === 'brand' && !!row && row.owners.every((owner) => owner === MANAGER);
  const picker = root.target && !brandWide ? ` --${PICKER_FLAG}=${root.target}` : '';
  const form = root.kind === 'monorepo'
    ? monorepoForm(root.dir, verb, rest, root.target)
    : [`npx omega ${verb}${picker}`, ...rest].join(' ');
  console.error(`omega: refusing to run "${verb}" in ${from}: this verb runs at the ${root.kind} root. Run: cd ${root.dir} && ${form}`);
  process.exit(1);
}

/**
 * Resolve a dispatch target's ./cli from where it is declared.
 * @returns {{ cliPath: string } | { error: Error }} — callers decide whether an
 *   unresolvable target is fatal (cross-framework) or falls back (brand).
 */
function tryResolveCli(name, fromDir) {
  const req = createRequire(path.join(fromDir, 'package.json'));
  try {
    return { cliPath: req.resolve(`${name}/cli`) };
  } catch (e) {
    return { error: e };
  }
}

/** Resolve a dispatch target's ./cli from where it is declared, with a clear failure. */
function resolveCli(name, fromDir, hint) {
  const { cliPath, error } = tryResolveCli(name, fromDir);
  if (error) {
    console.error(`omega: found ${name} context (${fromDir}) but could not resolve '${name}/cli': ${error.message}`);
    console.error(hint);
    process.exit(1);
  }
  return cliPath;
}

/**
 * The verb an invocation resolves to, as far as the dispatcher can see it: the
 * frameworks' own resolution rules minus their per-framework alias tables.
 * `--help`/`-h` wins outright (cli-router routes it ahead of positionals, so
 * `omega deploy --help` prints help), then the first positional token, then the
 * first flag-style alias. A bare `omega` has no verb — every CLI defaults to help.
 *
 * @param {string[]} argv - Arguments after the bin name.
 * @returns {string|null} The selecting token, or null for a bare invocation.
 */
function verbOf(argv) {
  if (argv.includes('--help') || argv.includes('-h')) return 'help';
  return argv.find((arg) => !arg.startsWith('-')) || argv[0] || null;
}

/**
 * Whether a package's own `test` script runs its `./cli` file: a token of the
 * script that resolves, from the package dir, to that export.
 * @param {string} dir - The package dir.
 * @param {object} manifest - Its package.json.
 * @returns {boolean}
 */
function testsThroughOwnCli(dir, manifest) {
  const cli = manifest.exports && manifest.exports['./cli'];
  const command = manifest.scripts && manifest.scripts.test;
  return Boolean(cli && command) && command.split(/\s+/).some((token) => path.resolve(dir, token) === path.resolve(dir, cli));
}

/** Every package under the monorepo's packages/ with a manifest. */
function workspacePackages(root) {
  const packagesDir = path.join(root, 'packages');
  return fs.readdirSync(packagesDir)
    .map((dirName) => ({ dirName, dir: path.join(packagesDir, dirName), manifest: readPackage(path.join(packagesDir, dirName)) }))
    .filter((pkg) => pkg.manifest);
}

/**
 * The framework packages whose own `test` script runs their `./cli`, so that CLI's
 * `test` in the package dir is their own suite, in the registry's target order. Any
 * other package's suite is its `npm test`: the manager's CLI `test` is the brand
 * fan-out, and a framework on the kit's runner runs its CLI `test` as a target's.
 */
function monorepoPackages(root) {
  const rank = (dirName) => (TARGET_ORDER.includes(dirName) ? TARGET_ORDER.indexOf(dirName) : TARGET_ORDER.length);
  return workspacePackages(root)
    .filter((pkg) => FRAMEWORK_NAMES.includes(pkg.manifest.name) && pkg.manifest.bin && pkg.manifest.bin.omega && testsThroughOwnCli(pkg.dir, pkg.manifest))
    .sort((a, b) => rank(a.dirName) - rank(b.dirName) || a.dirName.localeCompare(b.dirName));
}

/**
 * The ONE command the monorepo root accepts for a verb, shared by the root's own
 * refusal and the in-package refusal so the two cannot drift: `test` picks a
 * framework package (any other package's suite is its own workspace's npm test),
 * `dev` is the root watch, and every other verb is a workspace script.
 *
 * @param {string} root - The monorepo root.
 * @param {string} verb - The verb as typed.
 * @param {string[]} rest - The args after the verb, their paths from the root.
 * @param {string|null} pkg - The package dir name the cwd sits in, if any.
 * @returns {string}
 */
function monorepoForm(root, verb, rest, pkg) {
  const entry = findVerb(verb);
  if (entry && entry.name === 'test') {
    if (pkg && !monorepoPackages(root).some((candidate) => candidate.dirName === pkg)) {
      // npm runs a workspace's script in the package dir, so its paths start there
      const args = respellArgs(rest, entry.paths, root, path.join(root, 'packages', pkg));
      return [`npm test --workspace packages/${pkg}`, ...(args.length > 0 ? ['--', ...args] : [])].join(' ');
    }
    return [`npx omega test --${PICKER_FLAG}=${pkg || '<package>'}`, ...rest].join(' ');
  }
  if (entry && entry.name === 'dev') return 'npm start';
  return `npm run ${entry ? entry.name : verb} --workspaces --if-present`;
}

/** A package `npx omega test` does not run, named with the command that does. */
function npmSuite(root, pkg) {
  return `${pkg.manifest.name || pkg.dirName}'s suite is ${monorepoForm(root, 'test', [], pkg.dirName)}`;
}

/**
 * The picked packages one monorepo `test` runs, each with its args, the paths
 * spelled from its dir: every one when no path is typed, else those a path picks
 * a suite in. A path that picks none is named, with the form of the package it sits
 * in when that one runs through npm, and nothing runs. One that also holds a
 * package run through npm leaves it out, and that package is named with its command.
 * @param {object} run - The monorepo `root` the paths are read from, the `picked` packages, the `npmOnly` ones `npx omega test` does not run, the args after the verb (`rest`), those that are paths (`typed`) and the test row's `paths`.
 * @returns {Array<{pkg: object, args: string[]}>|null} Null when a path picks no suite.
 */
function monorepoRuns({ root, picked, npmOnly, rest, typed, paths }) {
  if (typed.length === 0) return picked.map((pkg) => ({ pkg, args: rest }));

  // Loaded here alone: no other verb the dispatcher routes needs the test runner
  const { pathsInto, hintPath } = require('./test/run-kit.js');
  const { noMatchMessage } = require('./test/scope.js');
  const reached = picked.map((pkg) => ({ pkg, own: pathsInto(pkg.dir, typed, root) }));
  const unmatched = typed.filter((one) => !reached.some(({ own }) => own.includes(one)));
  for (const one of unmatched) {
    const owner = npmOnly.find((pkg) => pathsInto(pkg.dir, [one], root).length > 0);
    console.error(`omega: ${owner
      ? `"${one}" is ${owner.manifest.name || owner.dirName}'s, which runs through ${monorepoForm(root, 'test', [one], owner.dirName)}. Nothing ran.`
      : noMatchMessage(one, hintPath(one, picked.map((pkg) => pkg.dir), root))}`);
  }
  if (unmatched.length > 0) return null;

  const skipped = npmOnly.filter((pkg) => pathsInto(pkg.dir, typed, root).length > 0);
  if (skipped.length > 0) console.error(`omega: skipped here: ${skipped.map((pkg) => npmSuite(root, pkg)).join('; ')}.`);

  return reached
    .filter(({ own }) => own.length > 0)
    .map(({ pkg, own }) => ({ pkg, args: mapPathArgs(rest, paths, (one) => (own.includes(one) ? respell(one, root, pkg.dir) : null)) }));
}

/**
 * The monorepo root: `test` runs each package a typed path or `--target=` picks
 * through its own CLI file, never the dispatcher (which refuses inside a package),
 * in the package dir, stopping at the first failure; every other verb is a root npm
 * script and refuses naming it.
 * @returns {Promise<number>} The exit code: the first failing package's, else 0
 */
async function runMonorepoRoot({ root, argv, verb, spawn }) {
  const entry = findVerb(verb);
  if (!entry || entry.name !== 'test') {
    console.error(`omega: the monorepo root runs only \`npx omega test [--${PICKER_FLAG}=<package>] [paths]\`; for "${verb}" run the root npm script: ${monorepoForm(root, verb, [])}`);
    return 1;
  }

  const packages = monorepoPackages(root);
  const known = packages.map((pkg) => pkg.dirName).join(', ');
  const { tokens, rest } = takePicker(argv.filter((arg, index) => index !== argv.indexOf(verb)));
  const typed = [];
  mapPathArgs(rest, entry.paths, (one) => {
    typed.push(one);
    return one;
  });

  // The monorepo has no "all" default: the whole battery is `npm test`
  if (tokens.length === 0 && typed.length === 0) {
    console.error(`omega: pick what to test: npx omega test <paths>, e.g. npx omega test packages/backend/test/rules, or --${PICKER_FLAG}=<package>[,...] for a whole package. The packages are ${known}; the whole battery is npm test.`);
    return 1;
  }

  const matches = (pkg, token) => token === pkg.dirName || token === pkg.manifest.name;
  // A package the picker does not run names its own form
  const npmOnly = workspacePackages(root).filter((pkg) => !packages.some((each) => each.dir === pkg.dir));
  const unpicked = npmOnly.filter((pkg) => tokens.some((token) => matches(pkg, token)));
  if (unpicked.length > 0) {
    console.error(`omega: ${unpicked.map((pkg) => npmSuite(root, pkg)).join('; ')}, never --${PICKER_FLAG}=. Nothing ran.`);
    return 1;
  }

  const unknown = tokens.filter((token) => !packages.some((pkg) => matches(pkg, token)));
  if (unknown.length > 0) {
    console.error(`omega: unknown --${PICKER_FLAG} ${unknown.map((token) => `"${token}"`).join(', ')}: the monorepo's packages are ${known}. Nothing ran.`);
    return 1;
  }

  const picked = packages.filter((pkg) => tokens.length === 0 || tokens.some((token) => matches(pkg, token)));
  const runs = monorepoRuns({ root, picked, npmOnly: tokens.length === 0 ? npmOnly : [], rest, typed, paths: entry.paths });
  if (runs === null) return 1;

  for (const { pkg, args } of runs) {
    const { cliPath, error } = tryResolveCli(pkg.manifest.name, pkg.dir);
    if (!cliPath) {
      console.error(`omega: ${pkg.manifest.name}'s './cli' did not resolve (${error.message}; an unbuilt dist? run its prepare). Nothing ran for it.`);
      return 1;
    }

    console.error(`omega: ${pkg.manifest.name}: omega test ${args.join(' ')}`.trimEnd());
    const { status } = await spawn(process.execPath, [cliPath, 'test', ...args], {
      cwd: pkg.dir,
      stdio: 'inherit',
    });
    if (status !== 0) return status;
  }
  return 0;
}

/**
 * One package's suite to its end, through the one way a program starts. Loaded
 * here alone: no other verb the dispatcher routes starts one itself.
 * @returns {Promise<{status: number}>} Its exit code, a stop's own for one a stop ended.
 */
async function runToEnd(command, args, options) {
  const { startProgram } = require('./start-program.js');
  return { status: (await startProgram(command, args, options).closed).code };
}

/**
 * Dispatch one invocation to the CLI that owns the cwd's root.
 * @returns {Promise<number|undefined>} The exit code that CLI's run() answers
 */
async function run({ hostName, hostRun, argv = process.argv.slice(2), spawn = runToEnd }) {
  const cwd = process.cwd();
  const target = findTarget(cwd);
  const verb = verbOf(argv);
  // A contextless or box verb has no root to run from, and a bare `omega` prints help
  const rootless = verb === null || CONTEXTLESS_VERBS.has(verb) || boxVerbOf(argv) !== null;

  if (target && !rootless) {
    const root = rootOf(target, cwd);
    const row = findVerb(verb);
    if (cwd !== root.dir && !ownsInPlace(target, verb)) refuseOutsideRoot(verb, argv, root, row);
  }

  // Inside a brand or a target, a manager-only verb skips the target's own
  // framework, which does not know it; the no-context branch below prefers the manager too
  if (target && target.kind !== 'monorepo' && MANAGER_VERBS.has(verb)) {
    const manager = tryResolveCli(MANAGER, cwd);
    if (manager.cliPath) return require(manager.cliPath).run();
    if (hostName === MANAGER) return hostRun();
    console.error(`omega: "${verb}" is ${MANAGER}'s, which is not installed from ${cwd}. Run npm install at the project root, then run it again.`);
    process.exit(1);
  }

  // No context — the bootstrap case (a verb run in a fresh directory has
  // no framework dep yet, by definition). Run the INSTALLED @omega.js/manager
  // when one resolves, else the HOST framework's CLI exactly like the
  // pre-dispatcher bins did, and say which one so a hoist-winner at a brand
  // root is never a silent mystery.
  if (!target || (target.kind === 'monorepo' && rootless)) {
    // …but ONLY for a verb that cannot write. The fallback hands a mutating verb
    // to whichever framework won npm's bin link, and that verb scaffolds its own
    // target into the cwd — a directory that owns no target is never where that
    // should land (#699). Twin of ensure-target's refusal (devkit scaffold-guard.js).
    const boxVerb = boxVerbOf(argv);
    if (boxVerb) {
      if (hostName === DESKTOP) return hostRun();
      const { cliPath } = tryResolveCli(DESKTOP, process.cwd());
      if (!cliPath) {
        console.error(`omega: "${boxVerb}" is ${DESKTOP}'s — a signing box runs it from any directory, but ${DESKTOP} is not installed here (from ${process.cwd()}). \`npm i -g ${DESKTOP}\`, then run it again.`);
        process.exit(1);
      }
      console.error(`omega: no target context found from ${process.cwd()} — "${boxVerb}" is a signing-box verb, running ${DESKTOP}`);
      return require(cliPath).run();
    }
    if (verb && !CONTEXTLESS_VERBS.has(verb)) {
      console.error(`omega: refusing to run "${verb}" — ${process.cwd()} is not inside an OMEGA target (no framework dependency and no config/omega.json5 above it). Nothing was scaffolded.`);
      console.error('Run it from a root (a brand root or a standalone target), or `npx omega onboard` to create one here. Without a target, only onboard (create, new), status, help, version, cwd and logs run; the signing box\'s runner and sign-windows run through @omega.js/desktop.');
      process.exit(1);
    }

    // The manager wins a contextless run whenever the install carries one: the
    // verbs that survive the refusal above are the ones that run where no
    // target exists yet (onboard, create, new), and those are the manager's own.
    // Without this, a fresh brand-template clone that installed ONLY
    // @omega.js/manager still ran the backend, because the manager DEPENDS on
    // the backend and npm's arbitrary hoist winner linked the backend's bin:
    // `npx omega onboard` answered `Unknown command`
    // ([#908](https://github.com/Omega-JS-Stack/omega/issues/908)).
    const manager = tryResolveCli(MANAGER, process.cwd());
    if (manager.cliPath) {
      console.error(`omega: no target context found from ${process.cwd()}: running ${MANAGER}`);
      return require(manager.cliPath).run();
    }

    console.error(`omega: no target context found from ${process.cwd()} — running ${hostName}`);
    return hostRun();
  }

  // Below the monorepo root every verb refused above, so this is the root, which runs `test` over its packages
  if (target.kind === 'monorepo') return runMonorepoRoot({ root: target.dir, argv, verb, spawn });

  // A brand root — the manager owns brand-level commands (`omega test` fans
  // out over targets/*). Resolve it from the brand root and hand over.
  if (target.kind === 'brand') {
    const { cliPath } = tryResolveCli(MANAGER, target.dir);

    // Brand-SHAPED is not always a brand: every verb's ensureTarget scaffolds
    // config/omega.json5 into a standalone project before its framework dep lands
    // in package.json, so the walk classifies a fresh target as a brand root. With
    // no manager installed there is no brand-level CLI to hand over to — fall
    // back to the host framework rather than dead-ending (#194). A real brand
    // root still dispatches to the manager the moment it exists.
    if (!cliPath) {
      // When the HOST is the manager itself (its own bin in a fresh template
      // clone), "install the manager" would name the thing about to run —
      // that message is for framework hosts only.
      if (hostName === MANAGER) {
        console.error(`omega: brand-shaped directory at ${target.dir} with no installed ${MANAGER} — running the bundled ${hostName} (run npm install to use the pinned version)`);
      } else {
        console.error(`omega: brand-shaped directory at ${target.dir} but ${MANAGER} is not installed, running ${hostName} instead (install ${MANAGER} at the brand root if this really is a brand)`);
      }
      return hostRun();
    }
    return require(cliPath).run();
  }

  enterTarget(target.dir, argv, verb);

  // The bin that won npm's .bin link belongs to this target's framework: run it directly.
  if (target.name === hostName) {
    return hostRun();
  }

  // The target belongs to a DIFFERENT framework: resolve its CLI from where the
  // dependency is declared and hand over.
  const cliPath = resolveCli(target.name, target.dir,
    'Is the framework installed? Try npm install, or `npx omega i local` at the brand root for a monorepo link.');
  return require(cliPath).run();
}

/**
 * The one write of a bin's exit code: a CLI answers its code, and its entry hands
 * that answer here to become the process's exit code.
 * @param {Promise<number>|number} answer - The run's exit code
 */
async function exitWith(answer) {
  process.exitCode = await answer;
}

/** The bin entry: dispatch, then set the exit code the run answers. */
function main(options) {
  return exitWith(run(options));
}

module.exports = { run, main, exitWith, findTarget, frameworksOf, OMEGA_SCOPE, isBrandRoot, isMonorepoRoot, verbOf, isBoxVerbArgv, testsThroughOwnCli, TARGET_SUBDIRS, CONTEXTLESS_VERBS, BOX_VERBS, MANAGER };
