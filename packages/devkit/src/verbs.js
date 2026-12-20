/**
 * verbs: the ONE verb table. Every verb any OMEGA CLI answers to, declared once
 * with where it runs (`scope`), who answers it (`owners`), how a root runs it
 * (`fanout`, `order`, `dryRun`), whether it leaves files as they were
 * (`readOnly`; `migrate` only without `--execute`), which of its aliases the
 * manager leaves to the pass-through rather than claim (`passThrough`) and
 * which of its args are file paths, so a root re-spells them (`paths`). The
 * dispatcher, the brand-root fan-outs, the manager's alias table and the
 * target-script scaffolds (verb-scripts.js) read it; the field contract lives
 * in docs/devkit/index.md. Pure data: the
 * dispatcher that requires it is vendored into every framework dist.
 */

const { RUN_SWITCHES } = require('./test/run-flags.js');

const MANAGER = '@omega.js/manager';
const WEB = '@omega.js/web';
const BACKEND = '@omega.js/backend';
const DESKTOP = '@omega.js/desktop';
const EXTENSION = '@omega.js/extension';
const ALL = [MANAGER, WEB, BACKEND, DESKTOP, EXTENSION];

// The target types, their framework and their walk rank: the stdlib twin of
// @omega.js/config's target-types.js rows, which a test pins it against.
const TARGET_TYPE_TWIN = Object.freeze([
  Object.freeze({ id: 'web', framework: WEB, walkRank: 1 }),
  Object.freeze({ id: 'backend', framework: BACKEND, walkRank: 0 }),
  Object.freeze({ id: 'desktop', framework: DESKTOP, walkRank: 3 }),
  Object.freeze({ id: 'extension', framework: EXTENSION, walkRank: 2 }),
  Object.freeze({ id: 'mobile', framework: null, walkRank: 4 }),
]);

// The order every 'each' verb walks: backend's API goes live before the
// surfaces that call it. A target type with no rank runs after every ranked one.
const TARGET_ORDER = Object.freeze([...TARGET_TYPE_TWIN].sort((a, b) => a.walkRank - b.walkRank).map((row) => row.id));

const SCOPES = Object.freeze(['root', 'contextless', 'box']);
const FANOUTS = Object.freeze(['each', 'root', 'none']);

const VERBS = Object.freeze([
  // ─── contextless: run with no target at all ───────────────────────────────
  { name: 'onboard', aliases: ['-o', '--onboard', 'create', 'new'], scope: 'contextless', owners: [MANAGER],
    fanout: 'root', order: null, dryRun: false, readOnly: false, passThrough: [], paths: null },
  { name: 'status', aliases: [], scope: 'contextless', owners: [MANAGER],
    fanout: 'root', order: null, dryRun: false, readOnly: true, passThrough: [], paths: null },
  { name: 'help', aliases: ['h', '-h', '--help'], scope: 'contextless', owners: ALL,
    fanout: 'root', order: null, dryRun: false, readOnly: false, passThrough: [], paths: null },
  { name: 'version', aliases: ['v', '-v', '--version'], scope: 'contextless', owners: ALL,
    fanout: 'root', order: null, dryRun: false, readOnly: false, passThrough: [], paths: null },
  // none: prints ONE target's resolved root
  { name: 'cwd', aliases: [], scope: 'contextless', owners: [BACKEND],
    fanout: 'none', order: null, dryRun: false, readOnly: false, passThrough: [], paths: null },
  // none: reads one target's logs; interleaved streams would be unreadable
  { name: 'logs', aliases: ['log', '--logs', 'logs:read', 'logs:tail', 'logs:stream'], scope: 'contextless', owners: [DESKTOP, BACKEND],
    fanout: 'none', order: null, dryRun: false, readOnly: false, passThrough: [], paths: null },

  // ─── box: the signing box is a machine, not a project ─────────────────────
  // none: the runner is the box's own service, configured from the runner home
  { name: 'runner', aliases: ['--runner'], scope: 'box', owners: [DESKTOP],
    fanout: 'none', order: null, dryRun: false, readOnly: false, passThrough: [], paths: null },
  // none: signs one artifact on the box, from any directory
  { name: 'sign-windows', aliases: ['--sign-windows'], scope: 'box', owners: [DESKTOP],
    fanout: 'none', order: null, dryRun: false, readOnly: false, passThrough: [], paths: { at: [], flags: ['in', 'out', 'target'], switches: ['smoke', 'verify-only'] } },

  // ─── brand-root fan-outs ──────────────────────────────────────────────────
  { name: 'deploy', aliases: ['-d', '--deploy'], scope: 'root', owners: ALL,
    fanout: 'each', order: TARGET_ORDER, dryRun: false, readOnly: false, passThrough: [], paths: null },
  { name: 'build', aliases: ['-b', '--build'], scope: 'root', owners: ALL,
    fanout: 'each', order: TARGET_ORDER, dryRun: true, readOnly: false, passThrough: [], paths: null },
  // clean:npm is the backend's own spelling; the manager hands it through rather than claim it
  { name: 'clean', aliases: ['-c', '--clean', 'clean:npm'], scope: 'root', owners: ALL,
    fanout: 'each', order: TARGET_ORDER, dryRun: true, readOnly: false, passThrough: ['clean:npm'], paths: null },
  { name: 'update', aliases: ['-u', '--update'], scope: 'root', owners: ALL,
    fanout: 'each', order: TARGET_ORDER, dryRun: false, readOnly: false, passThrough: [], paths: null },
  { name: 'test', aliases: ['-t', '--test'], scope: 'root', owners: ALL,
    fanout: 'each', order: TARGET_ORDER, dryRun: false, readOnly: false, passThrough: [], paths: { at: 'all', flags: [], switches: RUN_SWITCHES } },

  // ─── the manager's own, run once at the brand root ────────────────────────
  // root: the link flip walks every target from the brand root, so it runs once, never per target
  { name: 'install', aliases: ['-i', 'i', '--install'], scope: 'root', owners: [MANAGER],
    fanout: 'root', order: null, dryRun: false, readOnly: false, passThrough: [], paths: null },
  // root: the brand root boots every target's dev at once; a target runs its own framework's in place
  { name: 'dev', aliases: ['--dev', 'serve', 'start'], scope: 'root', owners: ALL,
    fanout: 'root', order: null, dryRun: false, readOnly: false, passThrough: [], paths: null },
  { name: 'manage', aliases: [], scope: 'root', owners: [MANAGER],
    fanout: 'root', order: null, dryRun: false, readOnly: false, passThrough: [], paths: null },
  { name: 'bump', aliases: ['--bump'], scope: 'root', owners: [MANAGER],
    fanout: 'root', order: null, dryRun: false, readOnly: false, passThrough: [], paths: null },
  { name: 'company', aliases: [], scope: 'root', owners: [MANAGER],
    fanout: 'root', order: null, dryRun: false, readOnly: false, passThrough: [], paths: null },
  { name: 'devlog', aliases: [], scope: 'root', owners: [MANAGER],
    fanout: 'root', order: null, dryRun: false, readOnly: false, passThrough: [], paths: null },
  { name: 'pipeline', aliases: [], scope: 'root', owners: [MANAGER],
    fanout: 'root', order: null, dryRun: false, readOnly: false, passThrough: [], paths: null },
  // root: converts the brand config, then walks every target's migrate entry in-process
  { name: 'migrate', aliases: ['-m', '--migrate', 'migration'], scope: 'root', owners: [MANAGER],
    fanout: 'root', order: null, dryRun: false, readOnly: true, passThrough: [], paths: null },

  // ─── @omega.js/web ────────────────────────────────────────────────────────
  // none: materializes ONE named page or file into one web target
  { name: 'customize', aliases: ['-cz', '--customize'], scope: 'root', owners: [WEB],
    fanout: 'none', order: null, dryRun: false, readOnly: false, passThrough: [], paths: { at: [0], flags: [], switches: ['list'] } },
  { name: 'translate', aliases: ['--translate', 'translation'], scope: 'root', owners: [WEB],
    fanout: 'each', order: TARGET_ORDER, dryRun: false, readOnly: false, passThrough: [], paths: null },
  { name: 'audit', aliases: ['-a', '--audit'], scope: 'root', owners: [WEB],
    fanout: 'each', order: TARGET_ORDER, dryRun: false, readOnly: false, passThrough: [], paths: null },
  { name: 'purge', aliases: ['-cf', '--purge', 'cloudflare-purge'], scope: 'root', owners: [WEB],
    fanout: 'each', order: TARGET_ORDER, dryRun: false, readOnly: false, passThrough: [], paths: null },

  // ─── @omega.js/desktop ────────────────────────────────────────────────────
  { name: 'package', aliases: [], scope: 'root', owners: [DESKTOP],
    fanout: 'each', order: TARGET_ORDER, dryRun: false, readOnly: false, passThrough: [], paths: null },
  { name: 'validate-certs', aliases: ['certs', '--validate-certs'], scope: 'root', owners: [DESKTOP],
    fanout: 'each', order: TARGET_ORDER, dryRun: false, readOnly: false, passThrough: [], paths: null },
  // none: a CI leg's step on the tree that leg just built, one runner at a time
  { name: 'publish', aliases: ['-p', '--publish'], scope: 'root', owners: [DESKTOP],
    fanout: 'none', order: null, dryRun: false, readOnly: false, passThrough: [], paths: null },
  // none: cuts one signed release of one app
  { name: 'release', aliases: ['-r', '--release'], scope: 'root', owners: [DESKTOP],
    fanout: 'none', order: null, dryRun: false, readOnly: false, passThrough: [], paths: null },
  // none: closes the one release the CI run just built
  { name: 'finalize-release', aliases: ['finalize', '--finalize-release'], scope: 'root', owners: [DESKTOP],
    fanout: 'none', order: null, dryRun: false, readOnly: false, passThrough: [], paths: { at: [], flags: ['signed-dir'], switches: ['publish'] } },
  // none: opens one built app on this machine; the words after its path are the app's own
  { name: 'launch', aliases: ['open', '--launch'], scope: 'root', owners: [DESKTOP],
    fanout: 'none', order: null, dryRun: false, readOnly: false, passThrough: [], paths: { at: [0], flags: [], switches: [] } },
  // none: drives one running app over its debugging port
  { name: 'cdp', aliases: [], scope: 'root', owners: [DESKTOP],
    fanout: 'none', order: null, dryRun: false, readOnly: false, passThrough: [], paths: { at: { shot: [2], capture: [1] }, flags: [], switches: [] } },

  // ─── @omega.js/backend ────────────────────────────────────────────────────
  // none: clears the terminal; there is nothing per target to repeat
  { name: 'clear', aliases: [], scope: 'root', owners: [BACKEND],
    fanout: 'none', order: null, dryRun: false, readOnly: false, passThrough: [], paths: null },
  // none: a long-running emulator suite for one backend; the multi-target boot is `dev`
  { name: 'serve', aliases: [], scope: 'root', owners: [BACKEND],
    fanout: 'none', order: null, dryRun: false, readOnly: false, passThrough: [], paths: null },
  { name: 'indexes', aliases: ['indexes:get', 'firestore:indexes', 'firestore:indexes:get'], scope: 'root', owners: [BACKEND],
    fanout: 'each', order: TARGET_ORDER, dryRun: false, readOnly: false, passThrough: [], paths: null },
  // none: a long-running emulator keep-alive for one backend
  { name: 'emulator', aliases: ['emulators'], scope: 'root', owners: [BACKEND],
    fanout: 'none', order: null, dryRun: false, readOnly: false, passThrough: [], paths: null },
  // none: a long-running source watcher for one backend
  { name: 'watch', aliases: [], scope: 'root', owners: [BACKEND],
    fanout: 'none', order: null, dryRun: false, readOnly: false, passThrough: [], paths: null },
  // none: a long-running webhook forwarder into one local backend
  { name: 'stripe', aliases: ['stripe:listen'], scope: 'root', owners: [BACKEND],
    fanout: 'none', order: null, dryRun: false, readOnly: false, passThrough: [], paths: null },
  // none: reads or writes named documents in one project
  { name: 'firestore:get', aliases: ['firestore:set', 'firestore:query', 'firestore:delete'], scope: 'root', owners: [BACKEND],
    fanout: 'none', order: null, dryRun: false, readOnly: false, passThrough: [], paths: null },
  // none: reads or writes named users in one project
  { name: 'auth:get', aliases: ['auth:list', 'auth:delete', 'auth:set-claims', 'auth:token'], scope: 'root', owners: [BACKEND],
    fanout: 'none', order: null, dryRun: false, readOnly: false, passThrough: [], paths: null },
  // none: one stdio MCP server for one backend
  { name: 'mcp', aliases: [], scope: 'root', owners: [BACKEND],
    fanout: 'none', order: null, dryRun: false, readOnly: false, passThrough: [], paths: null },
  // none: a one-time conversion that changes what the live project enforces, run alone
  { name: 'migrate:rules', aliases: ['migrate:firestore-rules'], scope: 'root', owners: [BACKEND],
    fanout: 'none', order: null, dryRun: false, readOnly: false, passThrough: [], paths: null },
  // none: a one-time conversion of one older tree, run alone
  { name: 'migrate:markers', aliases: [], scope: 'root', owners: [BACKEND],
    fanout: 'none', order: null, dryRun: false, readOnly: false, passThrough: [], paths: null },
]);

/**
 * Every token that selects a verb: its name, then its aliases.
 *
 * @param {object} entry - A VERBS entry.
 * @returns {string[]}
 */
function tokensOf(entry) {
  return [entry.name, ...entry.aliases];
}

/**
 * The verb a token selects, or null. A name wins over an alias: `serve` is a
 * `dev` alias AND the backend's own verb, and the row that NAMES it answers.
 *
 * @param {string} token - The token as typed.
 * @returns {object|null} The VERBS entry.
 */
function findVerb(token) {
  return VERBS.find((entry) => entry.name === token)
    || VERBS.find((entry) => entry.aliases.includes(token))
    || null;
}

/**
 * The verb an invocation resolves to, as far as the dispatcher can see it: the
 * frameworks' own resolution rules minus their per-framework alias tables.
 * `--help`/`-h` wins outright (cli-router routes it ahead of positionals, so
 * `omega deploy --help` prints help), then the first positional token, then the
 * first flag-style alias. A bare `omega` has no verb: every CLI defaults to help.
 *
 * @param {string[]} argv - Arguments after the bin name.
 * @returns {string|null} The selecting token, or null for a bare invocation.
 */
function verbOf(argv) {
  if (argv.includes('--help') || argv.includes('-h')) return 'help';
  return argv.find((arg) => !arg.startsWith('-')) || argv[0] || null;
}

/**
 * Does this invocation promise to leave every file as it was? The verb it
 * selects (verbOf) has a `readOnly` row and it carries no `--execute`, the
 * switch that makes a report-by-default verb write. The boot steps that may
 * write or print (the freshness heal, the preludes) skip it.
 *
 * @param {string[]} args - The invocation's arguments, after the bin name.
 * @returns {boolean}
 */
function isReadOnlyVerb(args) {
  const entry = findVerb(verbOf(args));
  return entry !== null && entry.readOnly && !args.includes('--execute');
}

// The environment a verb runs for, by its row's name: the dev loop, a test run, and each
// verb that makes, checks or ships an artifact. A verb with no line here has no word of its own.
const VERB_ENVIRONMENTS = Object.freeze({
  dev: 'development', serve: 'development',
  test: 'testing',
  build: 'production', audit: 'production', deploy: 'production', package: 'production',
  publish: 'production', release: 'production', 'finalize-release': 'production',
  'validate-certs': 'production', 'sign-windows': 'production',
});

/**
 * The environment whose overlays a verb reads, whichever terminal it is typed in.
 * A lane that already named OMEGA_ENVIRONMENT keeps its word, and a verb with none takes
 * the ambient answer: both answer undefined here, which is how a `.env` load is told so.
 *
 * @param {string|null} token - The verb, by any of its tokens (verbOf's answer).
 * @param {object} [options]
 * @param {object} [options.env] - The env the lane's word is read from (default: process.env).
 * @returns {'development'|'testing'|'production'|undefined}
 */
function verbEnvironment(token, { env = process.env } = {}) {
  return env.OMEGA_ENVIRONMENT ? undefined : VERB_ENVIRONMENTS[findVerb(token)?.name];
}

module.exports = { VERBS, TARGET_TYPE_TWIN, TARGET_ORDER, SCOPES, FANOUTS, tokensOf, findVerb, verbOf, isReadOnlyVerb, verbEnvironment };
