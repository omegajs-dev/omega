// `npx omega runner <subcommand>`: Windows EV-token signing runner manager. The
// subcommands, the design and the pitfalls: docs/desktop/runner.md.
//
// Everything runs at user privilege, and every runner comes up in the user's own
// session, because a service or a task in Session 0 cannot see the signing token.
//
// Every subcommand except `monitor` refuses on non-Windows
// (set OMEGA_RUNNER_FORCE=1 to override, testing only).

const path     = require('path');
const fs       = require('fs');
const os       = require('os');
const jetpack  = require('fs-jetpack');
const { writeJson } = require('@omega.js/devkit/write-json');
const { isInside } = require('@omega.js/devkit/typed-path');

const build  = require('../build.js');
const logger   = build.logger('runner');

const RUNNER_LABELS = ['self-hosted', 'windows', 'ev-token'];

// One name, `omega-runner-<host>-<org>`, used on the GitHub side AND for the
// Startup-folder shortcut, so what you see in the org's runner list is what you
// see in the Startup folder. Capped at 64 chars — GitHub's limit on a runner name.
function ghRunnerName(org) {
  return `omega-runner-${os.hostname().toLowerCase()}-${org.toLowerCase()}`.slice(0, 64);
}
// Runner files live under %LOCALAPPDATA%\omega-runner, a per-user path, so
// nothing needs admin; OMEGA_RUNNER_HOME overrides it. The box's own config is
// `<home>\.env`, read here before anything looks at process.env, so every
// subcommand works from any directory (utils/runner-env.js).
const { resolveRunnerHome, runnerEnvFile, runnerLogFile, loadRunnerEnv, ensureRunnerConfig, reconfigureRunnerEnv, runnerEnvReport, parseRunnerOrgs, sameRunnerOrgs, isTestRun, isScratchRunnerHome, assertTestSafeRunnerHome, runnerPrivateHome, ensureRunnerPrivateHome, ensureRunnerDirEnv } = require('../utils/runner-env.js');
const { ensureRunnerJobGuard, jobGuardListFiles } = require('../utils/runner-job-guard.js');
const attachLogFile = require('../utils/attach-log-file.js');
const RUNNER_HOME = resolveRunnerHome();
loadRunnerEnv({ home: RUNNER_HOME });

// The legacy `em runner` install has the same design under other names. An
// upgraded box still has it live and picking up jobs, so `status` names it and
// `uninstall` takes it down (docs/desktop/runner.md § Upgrading from the
// electron-manager runner).
const LEGACY_RUNNER_PREFIX = 'em-runner-';

function legacyRunnerHomes(platform = process.platform, { env = process.env } = {}) {
  if (platform !== 'win32') return [];
  // Windows paths whichever OS asks (the tests ask from a Mac).
  const localAppData = env.LOCALAPPDATA || path.win32.join(os.homedir(), 'AppData', 'Local');
  const systemDrive  = env.SystemDrive || 'C:';
  // `C:\actions-runners` is a common name for a runner set up by hand, so it is
  // ours only with em runner's own registration in it; `em-runner` is ours by name.
  return [
    { dir: path.win32.join(localAppData, 'em-runner'), needsProof: false },
    { dir: path.win32.join(`${systemDrive}${path.win32.sep}`, 'actions-runners'), needsProof: true },
  ];
}

// The legacy homes actually on disk, never the current home, wherever
// OMEGA_RUNNER_HOME points it. `exists` and `isEmHome` are injected by the tests.
function listLegacyRunnerHomes(options) {
  const { platform, env, home, exists, isEmHome = isEmRunnerHome } = options || {};
  const current = String(home || RUNNER_HOME).toLowerCase();
  const isDir   = exists || ((p) => jetpack.exists(p) === 'dir');
  return legacyRunnerHomes(platform, { env })
    .filter(({ dir }) => dir.toLowerCase() !== current)
    .filter(({ dir }) => isDir(dir))
    .filter(({ dir, needsProof }) => !needsProof || isEmHome(dir))
    .map(({ dir }) => dir);
}

// Does one of the `actions-runner-*` folders in `dir` hold a registration em runner
// made? GitHub's runner writes `.runner` at registration, its `agentName` the runner's
// name, and the file can open with a byte order mark.
function isEmRunnerHome(dir) {
  return (jetpack.list(dir) || [])
    .filter((name) => /^actions-runner-.+$/i.test(name))
    .some((name) => {
      const raw = jetpack.read(path.join(dir, name, '.runner'));
      if (!raw) return false;
      let agentName;
      try {
        ({ agentName } = JSON.parse(raw.replace(/^\uFEFF/, '')));
      } catch (e) {
        return false;   // not a registration GitHub's runner wrote, so no proof
      }
      return String(agentName || '').toLowerCase().startsWith(LEGACY_RUNNER_PREFIX);
    });
}

// Every runner home this command owns: the current one and the legacy ones on disk.
// A service or process is ours only when it runs from one of these.
function ownRunnerHomes({ home, env }) {
  return [home, ...listLegacyRunnerHomes({ home, env })];
}

// Each registration writes its config files at the top of its own directory, so
// one directory per org is the architecture, not a convenience.
function orgRunnerDir(org, home) {
  return path.join(home || RUNNER_HOME, `actions-runner-${org.toLowerCase()}`);
}
const ACTIONS_RUNNER_VERSION = '2.319.1';   // pinned; bump intentionally

// The subcommands, and the one of them that runs on any platform: monitor only
// reads a log file. Every other one is the box's.
const SUBCOMMANDS = {
  'install':      install,
  'config':       configureRunner,
  'register-org': registerOrg,
  'start':        startServices,
  'restart':      restartServices,
  'stop':         stopServices,
  'status':       statusServices,
  'uninstall':    uninstall,
  'monitor':      monitor,
};
const ANY_PLATFORM_SUBCOMMANDS = new Set(['monitor']);

// The ones that CHANGE the machine: a test process may only point these at a
// scratch home. `status` and `monitor` only read.
const MUTATING_SUBCOMMANDS = new Set(['install', 'config', 'register-org', 'start', 'restart', 'stop', 'uninstall']);

module.exports = async function (options = {}) {
  const sub = (options._ && options._[1]) || 'status';

  const handler = SUBCOMMANDS[sub];
  if (!handler) {
    logger.error(`Unknown subcommand: "${sub}". Try one of: ${Object.keys(SUBCOMMANDS).join(', ')}.`);
    throw new Error(`Unknown runner subcommand: ${sub}`);
  }

  const { env, home, startupDir } = boxOf(options);

  // Before ANYTHING else, the platform gate included: a test run may not act on
  // this machine's real runner. BOTH homes are checked, because the require-time
  // loadRunnerEnv already read RUNNER_HOME's token into process.env, and BOTH
  // Startup folders, because `uninstall` sweeps that folder whatever the home.
  if (MUTATING_SUBCOMMANDS.has(sub)) assertTestSafeRunnerHome(`runner ${sub}`, home, RUNNER_HOME, startupDir, STARTUP_DIR);

  // The platform gate BEFORE the log file: off Windows every box subcommand
  // refuses, and a refusal must not leave a runner home behind in whatever
  // directory it was typed in (off Windows that home is `<cwd>/.gh-runners`).
  // Each subcommand still calls this itself — they are also called directly.
  if (!ANY_PLATFORM_SUBCOMMANDS.has(sub)) ensureWindows({ env });

  // The box's own record of every runner command. Its OWN tee, so an inner detach
  // never steals an outer verb's file. `attachInCI`: a job on the runner is
  // exactly when this record is wanted. `append`: every `sign-windows` the
  // listeners run writes the same file.
  const tee = attachLogFile.createTee();
  tee.attach(runnerLogFile(home), { env, attachInCI: true, append: true });

  try {
    return await handler(options);
  } finally {
    tee.detach();
  }
};

// ─── install ────────────────────────────────────────────────────────────────────
// `_download`, `_discoverOrgs` and `_registerOrg` are the tests' seams. A fake
// `_download` writes the template's config.cmd, or the closing `start` finds a
// bare box and comes back here.
async function install(options) {
  options = options || {};
  const { env, home } = boxOf(options);
  ensureWindows({ env });
  const { _download: download = (dir, root) => downloadActionsRunner(dir, root, { env }), _discoverOrgs: discover = () => discoverAdminOrgs({ env }), _registerOrg: register = registerOrg } = options;
  // Before the first write. The defaults act on GitHub, which no home scopes.
  if (isTestRun() && !(options._download && options._discoverOrgs && options._registerOrg)) {
    throw new Error(
      `Refusing to install into ${home}: this is a test run (OMEGA_ENVIRONMENT=testing), which must inject \`_download\`, \`_discoverOrgs\` and \`_registerOrg\`. `
      + 'The real ones download actions/runner and register every admin org against GitHub with GH_TOKEN.',
    );
  }
  // Configuration comes first, the same full walk `config` runs: a box that
  // cannot answer does not install. `adminOrgs` is the walk's own org listing,
  // so step 2 below does not pay for the same API calls twice.
  const { adminOrgs } = await reconfigureRunnerEnv({
    home, env, logger,
    prompt:         options._prompt,
    interactive:    options._interactive,
    discoverOrgs:   discover,
    registeredOrgs: readConfig(home).registeredOrgs || [],
    command:        'runner install',
  });
  // No admin anywhere in here: the runner home is per-user (%LOCALAPPDATA%\omega-runner),
  // config.cmd registers without --runasservice (so no SCM access), and the
  // Startup folder shortcut goes in the user's profile. Net: install runs in
  // the calling terminal at normal user privilege.

  // Idempotent by replacement: always tear down any prior install before starting,
  // the omega one or the legacy em-runner one an upgraded box still runs.
  logger.log('Removing any earlier runner installation first, for a clean install...');
  try {
    await uninstall({ ...options, _home: home });
  } catch (e) {
    logger.warn(`Pre-install uninstall hit an error (continuing anyway): ${e.message}`);
  }

  logger.log(`Installing omega-runner under ${home}`);
  jetpack.dir(home);

  // 1. Download actions/runner ONCE into a template dir. Per-org dirs are cloned from this.
  // Each actions-runner directory can only register against one org (it stores config files
  // at the top of the dir), so multi-org = multi-directory + multi-service.
  const templateDir = path.join(home, '_template');
  await download(templateDir, home);

  // 2. Resolve target orgs: filter list from OMEGA_RUNNER_ORGS if set, otherwise all admin orgs.
  const allAdminOrgs = adminOrgs || await discover();   // null when the question never ran
  if (allAdminOrgs.length === 0) {
    logger.warn('Your GH_TOKEN has no orgs you can admin.');
  }

  const { orgs, filter, unmatched, filtered } = selectRunnerOrgs(allAdminOrgs, env.OMEGA_RUNNER_ORGS);
  if (filtered) {
    logger.log(`OMEGA_RUNNER_ORGS filter applied: ${orgs.length} matched (out of ${allAdminOrgs.length} admin orgs)`);
    if (unmatched.length > 0) logger.warn(`OMEGA_RUNNER_ORGS lists ${unmatched.length} org(s) you don't admin: ${unmatched.join(', ')}`);
  } else {
    logger.log(`Detected ${orgs.length} admin org(s) (set OMEGA_RUNNER_ORGS in .env to install against a subset): ${orgs.join(', ')}`);
  }

  // 3. For each org: clone the template dir, run config.cmd inside it, write its
  //    Startup shortcut. The runner belongs to whoever is logged in — there is no
  //    service and no task to hand a separate account to.
  logger.log(`Runners will belong to ${os.userInfo().username} (the logged-in user).`);
  const succeeded = [];
  const failedByReason = new Map();
  for (const org of orgs) {
    try {
      await register({ ...options, _home: home, _: ['runner', 'register-org', org], _templateDir: templateDir });
      succeeded.push(org);
    } catch (e) {
      const reason = e.message || String(e);
      if (!failedByReason.has(reason)) failedByReason.set(reason, []);
      failedByReason.get(reason).push(org);
    }
  }

  // 4. No watcher service for new orgs, on purpose: a service runs in Session 0,
  // where its runners cannot see the user's cert store and its Startup shortcuts
  // land in the wrong profile. `npx omega runner start` adds a new org;
  // uninstall() still tears down an older install's watcher.

  // 5. Save install metadata.
  saveConfig({
    installedAt: new Date().toISOString(),
    actionsRunnerVersion: ACTIONS_RUNNER_VERSION,
    labels: RUNNER_LABELS,
    registeredOrgs: succeeded,
    filterUsed: filter.length > 0 ? filter : null,
  }, home);

  // 6. Summarize.
  logger.log('');
  logger.log(`────── Install summary ──────`);
  logger.log(`Successfully registered: ${succeeded.length} / ${orgs.length} org(s)`);
  if (succeeded.length > 0) logger.log(`  ✓ ${succeeded.join(', ')}`);
  if (failedByReason.size > 0) {
    logger.log(`Failed: ${orgs.length - succeeded.length} org(s)`);
    for (const [reason, failedOrgs] of failedByReason) {
      logger.log(`  ✗ ${reason}`);
      logger.log(`    affected: ${failedOrgs.join(', ')}`);
    }
  }
  logger.log('');

  if (succeeded.length === 0 && orgs.length > 0) {
    logger.error(`Install failed: 0 of ${orgs.length} orgs registered. Fix the errors above, then run 'npx omega runner install' again.`);
    return 1;
  }

  logger.log('Install complete. Auto-restart at next logon is wired up via the Startup folder shortcut.');

  // 7. Hand off to the same idempotent `start` the operator would run next, so
  // an install ends with EVERY registered org online. No TTY gate: the spawn is
  // detached and blocks nobody, so a scripted install ends online too.
  if (succeeded.length > 0) {
    logger.log('');
    logger.log(`Bringing every registered runner (${succeeded.length}) online in the background. 'npx omega runner status' shows them, 'npx omega runner monitor' tails the log.`);
    logger.log('');
    return startServices({ ...options, _home: home, _reconcileDone: true });
  }
}

// OMEGA_RUNNER_ORGS against the orgs the token actually administers: the ones
// it names (case-insensitively), plus the names no admin org answers to. A
// blank list is not a filter — it means every admin org, which is what a box
// nobody narrowed serves.
function selectRunnerOrgs(allAdminOrgs, filterRaw) {
  const filter = parseRunnerOrgs(filterRaw);
  if (filter.length === 0) return { orgs: allAdminOrgs, filter, unmatched: [], filtered: false };
  const wanted = new Set(filter.map((o) => o.toLowerCase()));
  return {
    orgs:      allAdminOrgs.filter((o) => wanted.has(o.toLowerCase())),
    filter,
    unmatched: filter.filter((f) => !allAdminOrgs.find((a) => a.toLowerCase() === f.toLowerCase())),
    filtered:  true,
  };
}

// ─── config ─────────────────────────────────────────────────────────────────────
async function configureRunner(options) {
  options = options || {};
  const { env, home } = boxOf(options);
  ensureWindows({ env });
  const log  = options._logger || logger;

  const registered = readConfig(home).registeredOrgs || [];
  const { file, orgs } = await reconfigureRunnerEnv({
    home, env,
    logger:          log,
    prompt:          options._prompt,
    interactive:     options._interactive,
    discoverOrgs:    options._discoverOrgs || (() => discoverAdminOrgs({ env })),
    registeredOrgs:  registered,
    requireTerminal: true,
    command:         'runner config',
  });
  log.log(`Saved to ${file}.`);

  // config writes the list; only install acts on it.
  if (orgs && !sameRunnerOrgs(orgs, registered)) {
    log.log(`Run \`npx omega runner install\` to re-register against the new list.`);
  }
}

// ─── register-org ───────────────────────────────────────────────────────────────
async function registerOrg(options) {
  options = options || {};
  const { env, home, startupDir } = boxOf(options);
  ensureWindows({ env });
  await ensureRunnerConfig({ home, env, logger, scopes: ['runner'], command: 'runner register-org' });
  ensureGhToken({ env });

  const org = options._?.[2] || options.org;
  if (!org) throw new Error('Usage: npx omega runner register-org <org-name>');

  const { getOctokit } = require('../utils/github.js');
  const octokit = getOctokit({ env });

  // Delete this host's stale runners on the org side: an orphan makes
  // actions/runner suffix the new runner's name (e.g. `-2872`). The host prefix
  // keeps user-created runners and other hosts' out of it. BEFORE the
  // registration token, which is one-shot and must be fresh for config.cmd.
  const hostPrefixes  = [`omega-runner-`, LEGACY_RUNNER_PREFIX].map((p) => `${p}${os.hostname().toLowerCase()}-${org.toLowerCase()}`);
  try {
    const { data: existing } = await octokit.rest.actions.listSelfHostedRunnersForOrg({ org, per_page: 100 });
    const ours = (existing.runners || []).filter((r) => hostPrefixes.some((p) => (r.name || '').toLowerCase().startsWith(p)));
    for (const r of ours) {
      try {
        await octokit.rest.actions.deleteSelfHostedRunnerFromOrg({ org, runner_id: r.id });
        logger.log(`  Deleted stale runner ${r.name} (id=${r.id}) on ${org}`);
      } catch (e) {
        logger.warn(`  Failed to delete stale runner ${r.name} (id=${r.id}): ${e.message}`);
      }
    }
  } catch (e) {
    // 403 here means GH_TOKEN can list but not delete — surface it but continue. Worst
    // case: actions/runner auto-suffixes and the user gets a working but ugly-named runner.
    logger.warn(`  Could not list/delete existing runners for ${org}: ${e.message}`);
  }

  // Fetch a runner registration token (1-hour expiry, used immediately).
  let regToken;
  try {
    const { data } = await octokit.rest.actions.createRegistrationTokenForOrg({ org });
    regToken = data.token;
  } catch (e) {
    if (e.status === 403) {
      throw new Error(`GH_TOKEN lacks admin:org scope for ${org}. Classic PATs need 'admin:org' (full) for runner registration. Re-issue at https://github.com/settings/tokens.`);
    }
    throw e;
  }

  // One dir per org (~120 MB each): every registration writes config files at the
  // top of its dir, so a shared one would clobber. Always re-cloned from
  // _template: with a prior run's .runner or .credentials left in it, config.cmd
  // refuses with "Cannot configure the runner because it is already configured."
  const runnerDir   = orgRunnerDir(org, home);
  const templateDir = options._templateDir || path.join(home, '_template');
  if (!jetpack.exists(path.join(templateDir, 'config.cmd'))) {
    throw new Error(`actions/runner template not found at ${templateDir}. Run 'npx omega runner start' first.`);
  }
  if (jetpack.exists(runnerDir)) {
    logger.log(`  Removing stale actions-runner-${org.toLowerCase()}/ before re-clone…`);
    jetpack.remove(runnerDir);
  }
  logger.log(`  Cloning actions-runner template → actions-runner-${org.toLowerCase()}/`);
  jetpack.copy(templateDir, runnerDir, { overwrite: true });

  const configCmd  = path.join(runnerDir, 'config.cmd');
  const runnerName = ghRunnerName(org);

  // Never pass --runasservice: a service-mode runner runs in Session 0 (no
  // desktop, not the user's cert store) and signtool can't see EV certs there.
  // The Startup shortcut written below brings the runner up instead.
  const args = [
    '--unattended',
    '--url',          `https://github.com/${org}`,
    '--token',        regToken,
    '--name',         runnerName,
    '--labels',       RUNNER_LABELS.join(','),
    '--replace',
  ];

  // `cmd.exe /c`, never `shell: true`: Node can't spawn a .cmd file directly, and
  // `shell: true` with an args array trips the DEP0190 warning. stdio stays
  // 'inherit' because config.cmd behaves differently with no console
  // (docs/desktop/runner.md § Piped stdio changes what `config.cmd` does).
  const { spawnSync } = require('child_process');
  logger.log(`Registering against ${org} (cwd: ${runnerDir})…`);
  const r = spawnSync('cmd.exe', ['/c', configCmd, ...args], {
    cwd:      runnerDir, env,
    stdio:    'inherit',
    timeout:  180000,                        // 3 min — config.cmd does network + service install
  });

  if (r.error) {
    throw new Error(`Could not spawn config.cmd: ${r.error.message}`);
  }
  if (r.status !== 0) {
    throw new Error(`config.cmd exited ${r.status === null ? 'null (killed)' : r.status} for ${org}. See output above.`);
  }

  // Verify config.cmd actually wrote the registration files. Without these the
  // runner can't authenticate with GH at run time.
  if (!jetpack.exists(path.join(runnerDir, '.runner')) || !jetpack.exists(path.join(runnerDir, '.credentials'))) {
    throw new Error(`config.cmd succeeded but .runner / .credentials are missing in ${runnerDir}. The runner is not configured.`);
  }

  // The private HOME (why: ensureRunnerPrivateHome in utils/runner-env.js) and
  // the job guard both travel in `<runner dir>\.env`, which the listener applies
  // to every job. The guard's actor list starts as the GH_TOKEN user; a lookup
  // that does not answer leaves the file to the operator, never fails a registration.
  const privateHome = ensureRunnerPrivateHome(home, { logger });
  let actor;
  try {
    const { data } = await octokit.rest.users.getAuthenticated();
    actor = data.login;
  } catch (e) {
    logger.warn(`  Could not read the GH_TOKEN user for the job guard's actor list: ${e.message}`);
  }
  const guard = ensureRunnerJobGuard(home, { orgs: [org], actor, logger });
  ensureRunnerDirEnv(runnerDir, { HOME: privateHome.home, ACTIONS_RUNNER_HOOK_JOB_STARTED: guard.hook });
  logger.log(`  HOME for ${org}: ${privateHome.home}`);
  logger.log(`  Job guard for ${org}: ${guard.hook}`);

  // The shortcut brings the runner up at the next logon. It is NOT spawned here:
  // install() starts every runner after its registration loop, and a bare
  // register-org leaves it down until that logon or `npx omega runner start`.
  writeRunnerStartupShortcut({ runnerName, runnerDir, startupDir });

  // Track in our config.
  const cfg = readConfig(home);
  cfg.registeredOrgs = Array.from(new Set([...(cfg.registeredOrgs || []), org]));
  saveConfig(cfg, home);

  logger.log(`✓ Registered runner '${runnerName}' for ${org} (auto-starts at logon via Startup folder)`);
}

// ─── start / stop / status ──────────────────────────────────────────────────────

// What `start` settles before it touches a listener: the box's required keys
// (asked in a terminal, refused without one), then the .env's orgs against the
// registered ones. start only ever ADDS an org; reshaping the box to the list is
// install's, so the mismatch names it.
async function startPreflight(options) {
  const { home, env = process.env, logger: log = logger, prompt, interactive, command } = options || {};
  await ensureRunnerConfig({ home, env, logger: log, prompt, interactive, command });

  // Heal the private HOME and the job guard in every registered dir before a
  // listener comes up: without the HOME line a job dies inside
  // `actions/checkout`, without the guard line the box signs for anything. This
  // path asks GitHub nothing, so `start` still works offline.
  const privateHome = ensureRunnerPrivateHome(home, { logger: log });
  const dirs = listOrgRunnerDirs(home);
  const guard = ensureRunnerJobGuard(home, { orgs: dirs.map(({ org }) => org), logger: log });
  for (const { org, dir } of dirs) {
    ensureRunnerDirEnv(dir, { HOME: privateHome.home, ACTIONS_RUNNER_HOOK_JOB_STARTED: guard.hook });
    log.log(`HOME for ${org}: ${privateHome.home}`);
    log.log(`Job guard for ${org}: ${guard.hook}`);
  }

  const named      = parseRunnerOrgs(env.OMEGA_RUNNER_ORGS);
  const registered = readConfig(home).registeredOrgs || [];
  if (named.length > 0 && !sameRunnerOrgs(named, registered)) {
    log.warn(`OMEGA_RUNNER_ORGS names ${named.join(', ')} but this install registered ${registered.join(', ') || '(none)'}. \`start\` registers a named admin org it does not serve yet and keeps the rest; \`npx omega runner install\` reshapes the box to the list.`);
  }
}

// The shortcuts a box has (omega-runner-<host>-<org>), each mapped back to its
// org and that org's runner dir. A hostname can contain dashes, so a known host
// prefix is stripped, never a split on the dash.
function runnerStartupTargets(home, startupDir) {
  const hostPrefix = `omega-runner-${os.hostname().toLowerCase()}-`;
  return listRunnerStartupShortcuts(startupDir).map((runnerName) => {
    const orgName = runnerName.toLowerCase().startsWith(hostPrefix) ? runnerName.slice(hostPrefix.length) : null;
    return { runnerName, orgName, runnerDir: orgName ? orgRunnerDir(orgName, home) : null };
  });
}

// Between the preflight and the spawns: refresh a stale actions/runner download
// IN PLACE (the registration files are never in the template, so they survive
// the copy), then register any new admin org. Neither failing stops a start.
// `_download`, `_discoverOrgs` and `_registerOrg` are the tests' seams.
async function reconcileRunnerInstall(options) {
  const { env, home } = boxOf(options);
  const log         = options._logger;
  const listen      = options._listeners;
  const download    = options._download || ((dir, root) => downloadActionsRunner(dir, root, { env }));
  const templateDir = path.join(home, '_template');

  const installed = readConfig(home).actionsRunnerVersion;
  if (installed !== ACTIONS_RUNNER_VERSION) {
    log.log(`actions/runner ${installed || '(unrecorded)'} is installed and ${ACTIONS_RUNNER_VERSION} is pinned: refreshing in place.`);
    let downloaded = true;
    try {
      await download(templateDir, home);
    } catch (e) {
      log.warn(`✗ actions/runner ${ACTIONS_RUNNER_VERSION} download failed (${e.message}): refresh skipped until the next start.`);
      downloaded = false;
    }
    if (downloaded) {
      let skipped = 0;
      for (const { org, dir } of listOrgRunnerDirs(home)) {
        if (listen(dir).length > 0) {
          log.warn(`· ${org} is running, so its actions/runner files are locked and were not refreshed. Run \`npx omega runner restart\` to refresh it.`);
          skipped++;
          continue;
        }
        try {
          jetpack.copy(templateDir, dir, { overwrite: true });
          log.log(`✓ ${org} refreshed to actions/runner ${ACTIONS_RUNNER_VERSION}`);
        } catch (e) {
          log.warn(`✗ ${org} was not refreshed (${e.message}): the next start tries again.`);
          skipped++;
        }
      }
      if (skipped === 0) saveConfig({ actionsRunnerVersion: ACTIONS_RUNNER_VERSION }, home);
    }
  }

  if (isTestRun() && !(options._discoverOrgs && options._registerOrg)) {
    log.log('Org check skipped: a test run never asks GitHub unless both _discoverOrgs and _registerOrg are injected.');
    return;
  }
  const discover = options._discoverOrgs || (() => discoverAdminOrgs({ env }));
  const register = options._registerOrg || registerOrg;
  let adminOrgs;
  try {
    adminOrgs = await discover();
  } catch (e) {
    log.warn(`Org check skipped: could not list your admin orgs (${e.message}).`);
    return;
  }
  const { orgs } = selectRunnerOrgs(adminOrgs, env.OMEGA_RUNNER_ORGS);
  const served   = new Set((readConfig(home).registeredOrgs || []).map((org) => org.toLowerCase()));
  let failed = false;
  for (const org of orgs.filter((o) => !served.has(o.toLowerCase()))) {
    log.log(`Registering ${org}: an admin org this box does not serve yet.`);
    try {
      await register({ ...options, _: ['runner', 'register-org', org], _templateDir: templateDir });
    } catch (e) {
      log.warn(`✗ register ${org}: ${e.message}`);
      failed = true;
    }
  }
  if (failed) return 1;
}

// Every registered org, brought online detached. An org already alive is skipped:
// two listeners on one registration start a takeover storm. `_preflightDone` is
// `restart`'s (it settled the config before it killed anything), `_reconcileDone`
// is install's. A bare box goes to install, whose seams a test run hands in here.
async function startServices(options) {
  options = options || {};
  const { env, home, startupDir } = boxOf(options);
  ensureWindows({ env });
  const log     = options._logger || logger;
  const spawnIt = options._spawn || ((dir, root) => spawnRunnerDetached(dir, root, { env }));
  const listen  = options._listeners || ((dir) => listRunnerListenerProcessesUnder(dir, { env }));
  if (!jetpack.exists(path.join(home, '_template', 'config.cmd'))) {
    log.log(`No runner install under ${home}: running the full install.`);
    return install(options);
  }
  if (!options._preflightDone) {
    await startPreflight({ home, env, logger: log, prompt: options._prompt, interactive: options._interactive, command: 'runner start' });
  }
  const reconciled = options._reconcileDone ? undefined : await reconcileRunnerInstall({ ...options, _home: home, _logger: log, _listeners: listen });
  const targets = runnerStartupTargets(home, startupDir);
  if (targets.length === 0) {
    log.warn('No omega-runner-* Startup shortcuts installed. Run `npx omega runner install` first.');
    return reconciled;
  }
  let offline = 0;
  for (const { runnerName, orgName, runnerDir } of targets) {
    if (!runnerDir || !jetpack.exists(runnerDir)) {
      log.warn(`✗ Could not resolve runner dir from shortcut name ${runnerName}`);
      offline++;
      continue;
    }
    // Already alive: one line naming the org and its PIDs, and on to the next.
    // Not a refusal, and not a failure either, since that org IS online.
    const existing = listen(runnerDir);
    if (existing.length > 0) {
      const detail = existing.map(({ pid, sessionId }) => `PID=${pid} session=${sessionId}`).join(', ');
      // A session-0 listener is alive but useless: it fails every job it picks
      // up. Say so loudly, and name the command that replaces it. `start` still
      // skips it, because killing a listener is `stop`'s job and never a
      // start's, and the org is not counted offline for it.
      if (existing.some(({ sessionId }) => sessionId === 0)) {
        log.warn(`⚠ ${orgName} already running in SESSION 0 (${detail}): ${SESSION_0_NOTE}. Run \`npx omega runner restart\` to replace it.`);
      } else {
        log.log(`· ${orgName} already running (${detail})`);
      }
      continue;
    }
    const r = spawnIt(runnerDir, home);
    if (r.ok) {
      log.log(`✓ start ${runnerName} (PID=${r.pid})`);
    } else {
      log.warn(`✗ start ${runnerName}: ${r.message}`);
      offline++;
    }
  }
  // The exit code a script or a logon task reads: every org online, or not.
  if (offline > 0 || reconciled) return 1;
}

// stop, then start. The config walk runs FIRST, or a box missing a required key
// is stopped and only then refused, which leaves it offline. `taskkill` returns
// before the process is gone, so each org's dir is polled until no listener
// stands in it; else `start` reads a dying listener as "already running".
async function restartServices(options) {
  options = options || {};
  const { env, home, startupDir } = boxOf(options);
  ensureWindows({ env });
  const log    = options._logger || logger;
  const listen = options._listeners || ((dir) => listRunnerListenerProcessesUnder(dir, { env }));

  await startPreflight({ home, env, logger: log, prompt: options._prompt, interactive: options._interactive, command: 'runner restart' });
  await stopServices(options);

  let standing = 0;
  for (const { orgName, runnerDir } of runnerStartupTargets(home, startupDir)) {
    if (!runnerDir || !jetpack.exists(runnerDir)) continue;
    const left = await waitForListenersGone({ runnerDir, listen, delay: options._delay });
    if (left.length === 0) continue;
    log.warn(`✗ ${orgName} still has a listener after stop (${left.map(({ pid }) => `PID=${pid}`).join(', ')}): not starting a second one against the same registration.`);
    standing++;
  }
  const started = await startServices({ ...options, _preflightDone: true });
  if (standing > 0 || started) return 1;
}

// How long `restart` waits for a killed listener to leave the process table:
// five seconds per org, polled. `delay` is the test's seam.
const STOP_POLL_ATTEMPTS    = 20;
const STOP_POLL_INTERVAL_MS = 250;

async function waitForListenersGone(options) {
  const { runnerDir, listen, delay, attempts = STOP_POLL_ATTEMPTS, intervalMs = STOP_POLL_INTERVAL_MS } = options || {};
  const wait = delay || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  let left = listen(runnerDir);
  for (let attempt = 0; left.length > 0 && attempt < attempts; attempt++) {
    await wait(intervalMs);
    left = listen(runnerDir);
  }
  return left;
}

async function stopServices(options) {
  options = options || {};
  const { env, home } = boxOf(options);
  ensureWindows({ env });
  const log  = options._logger || logger;
  // Stopping = killing all Runner.Listener.exe processes whose path lives
  // under the runner home. /T also kills any Runner.Worker.exe children mid-job.
  // Startup shortcuts are left in place so a logout/login still re-spawns;
  // for a permanent stop, run `mgr runner uninstall`.
  const rows  = runnerProcessRows(['Runner.Listener.exe'], { env });
  const procs = runnerProcessesUnder(rows, [home]).map(({ pid, path: execPath }) => ({ pid, execPath }));
  reportUnreadableRunners(rows, log);
  if (procs.length === 0) {
    log.log(`No Runner.Listener.exe processes under ${home}: already stopped.`);
  } else {
    const { spawnSync } = require('child_process');
    for (const { pid, execPath } of procs) {
      const k = spawnSync('taskkill', ['/F', '/PID', String(pid), '/T'], { encoding: 'utf8', env });
      if (k.status === 0) {
        log.log(`  ✓ Killed PID ${pid} (${execPath})`);
      } else {
        log.warn(`  ✗ taskkill ${pid} (exit ${k.status}): ${(k.stderr || '').trim().slice(0, 200)}`);
      }
    }
  }
}

async function statusServices(options) {
  options = options || {};
  const { env, home, startupDir } = boxOf(options);
  ensureWindows({ env });
  const cfg = readConfig(home);
  logger.log(`omega-runner home: ${home}`);
  // The box's configuration — names only, never a value.
  const envFile = runnerEnvFile(home);
  // The names only, and off the env: a passed `_home` names the FILE above, but the
  // values in process.env came from RUNNER_HOME's, at require time.
  const envKeys = runnerEnvReport({ env });
  logger.log(`Box config: ${envFile}${jetpack.exists(envFile) === 'file' ? '' : ' (missing — `npx omega runner install` writes the template)'}`);
  logger.log(`  set: ${envKeys.filter((k) => k.set).map((k) => k.key).join(', ') || '(none)'}`);
  const unset = envKeys.filter((k) => !k.set).map((k) => k.key);
  if (unset.length > 0) logger.warn(`  unset: ${unset.join(', ')}`);
  // The runner's private HOME and the real `.gitconfig` it exists for. A missing one
  // is what a job's checkout dies on, so it is named here rather than guessed.
  const privateHome = runnerPrivateHome(home);
  const gitconfig = path.join(privateHome, '.gitconfig');
  const hasGitconfig = jetpack.exists(gitconfig) === 'file';
  logger.log(`Runner HOME: ${privateHome}`);
  (hasGitconfig ? logger.log : logger.warn).call(logger, `  .gitconfig: ${hasGitconfig ? gitconfig : 'missing (`npx omega runner start` writes it)'}`);
  logger.log(`Installed: ${cfg.installedAt || '(not yet)'}`);
  logger.log(`Labels: ${(cfg.labels || RUNNER_LABELS).join(', ')}`);
  logger.log(`Registered orgs: ${(cfg.registeredOrgs || []).join(', ') || '(none)'}`);
  logger.log(`OMEGA_RUNNER_ORGS: ${parseRunnerOrgs(env.OMEGA_RUNNER_ORGS).join(', ') || '(blank: every admin org)'}`);
  logger.log(`Log: ${runnerLogFile(home)}`);
  logger.log('');

  // Per-org Startup shortcuts (auto-start at every logon).
  const shortcuts = listRunnerStartupShortcuts(startupDir);
  if (shortcuts.length === 0) {
    logger.warn('No omega-runner-* Startup shortcuts installed.');
    logger.warn('Run `npx omega runner install` to create them — registration alone is not enough.');
  } else {
    logger.log(`Runner Startup shortcuts (${shortcuts.length}):`);
    for (const name of shortcuts) {
      logger.log(`  · ${name}.cmd → ${runnerStartupFile(name, startupDir)}`);
    }
  }

  // Per-org state — the SAME derivation and rendering `monitor` prints, so the
  // two can never drift apart again.
  logger.log('');
  const report = orgRunnerReport({ home, startupDir, env });
  if (report.length === 0) {
    logger.warn('No orgs registered. Run `npx omega runner start`.');
  } else {
    logger.log(`Per-org runner state (${report.length}):`);
    for (const { state, lines } of report) {
      const warn = state.sessionZero || state.state === 'NOT_INSTALLED';
      for (const line of lines) (warn ? logger.warn : logger.log).call(logger, line);
    }
    if (report.some((r) => r.state.sessionZero)) {
      logger.warn(`  ⚠ Kill it ('npx omega runner stop') and re-spawn from Session 1, or it will fail every job it picks up.`);
    }
    if (report.every((r) => r.state.listeners.length === 0)) {
      logger.warn('Run `npx omega runner start` to bring every registered runner online, or log out and back in.');
    }
  }

  // Machine-wide safety net: a listener under the runner home that no registered
  // org accounts for — a directory dropped from config.json, or a hand-started
  // run.cmd. `stop` and `uninstall` both reach these; nothing else names them.
  const accounted = new Set(report.flatMap((r) => r.state.listeners.map((p) => p.pid)));
  const orphans = listRunnerListenerProcessesUnder(home, { env }).filter((p) => !accounted.has(p.pid));
  if (orphans.length > 0) {
    logger.log('');
    logger.warn(`Unaccounted Runner.Listener.exe under the runner home (${orphans.length}) — no registered org claims them:`);
    for (const { pid, sessionId, execPath } of orphans) logger.warn(`  · PID=${pid} session=${sessionId} ${execPath}`);
  }
  reportUnreadableRunners(runnerProcessRows(RUNNER_EXES, { env }), logger);

  // The legacy install (`em runner`): its home, its Startup
  // shortcuts, and any listener still running out of it. None of it answers to
  // the omega names above, so it is named here and torn down by `uninstall`.
  const legacyHomes     = listLegacyRunnerHomes({ home, env });
  const legacyShortcuts = listLegacyRunnerStartupShortcuts(startupDir);
  if (legacyHomes.length > 0 || legacyShortcuts.length > 0) {
    logger.log('');
    logger.warn(`Legacy em-runner install detected — 'npx omega runner uninstall' (or 'install', which tears down first) deregisters and removes it:`);
    for (const legacyHome of legacyHomes) {
      const orgs = listOrgRunnerDirs(legacyHome).map((d) => d.org);
      logger.warn(`  · ${legacyHome}${orgs.length > 0 ? ` (orgs: ${orgs.join(', ')})` : ''}`);
      for (const { pid, sessionId, execPath } of listRunnerListenerProcessesUnder(legacyHome, { env })) {
        logger.warn(`      PID=${pid} session=${sessionId} ${execPath}: still picking up jobs`);
      }
    }
    for (const name of legacyShortcuts) logger.warn(`  · ${runnerStartupFile(name, startupDir)}`);
  }

  // Leftover services running from one of this command's homes, so users can clean them up.
  const legacyServices = listActionsRunnerServices({ env, homes: ownRunnerHomes({ home, env }) });
  if (legacyServices.length > 0) {
    logger.log('');
    logger.warn(`Leftover actions.runner.* services in a runner home (${legacyServices.length}). Run 'npx omega runner uninstall' to remove them.`);
    for (const name of legacyServices) logger.log(`  · ${name}`);
  }

  // Surface a leftover watcher service: nothing here installs or uses one, but a
  // box can still carry it.
  const watcherState = scState(WATCHER_SERVICE_NAME, { env });
  if (watcherState !== 'NOT_INSTALLED') {
    logger.log('');
    logger.warn(`Leftover watcher service detected: ${WATCHER_SERVICE_NAME} (${watcherState}). It is unused. Run 'npx omega runner uninstall' to remove it.`);
  }
}

// ─── uninstall ──────────────────────────────────────────────────────────────────
async function uninstall(options) {
  options = options || {};
  const { env, home, startupDir } = boxOf(options);
  ensureWindows({ env });
  // No admin needed, but for the legacy cleanup (watcher service, Logon Tasks):
  // that is attempted anyway, and a failure there is a warning, never a block.

  // Delete each omega-runner-<host>-<org>.cmd file in the user's Startup folder
  // so the runner doesn't auto-spawn at next logon. Scoped by STARTUP_DIR, which
  // a test points at a scratch, so this one runs under a test like any other day.
  for (const runnerName of listRunnerStartupShortcuts(startupDir)) {
    if (removeRunnerStartupShortcut(runnerName, startupDir)) logger.log(`  ✓ Removed Startup shortcut: ${runnerName}.cmd`);
  }

  // These three sweeps are MACHINE-WIDE, scoped only by the legacy homes' fixed
  // paths, so unlike the home and the Startup folder they have no scratch twin:
  // the only safe thing a test run can do is skip them, and say so.
  if (isTestRun()) {
    logger.log('Test run: skipping the machine-wide sweeps (services, logon tasks, legacy homes).');
  } else {
    await uninstallWatcherService({ env, homes: ownRunnerHomes({ home, env }) });
    await uninstallLegacyLogonTasks({ env });
    await uninstallActionsRunnerServices({ env, homes: ownRunnerHomes({ home, env }) });
  }

  // Deregister every org-side runner, BEFORE the directories that hold the
  // registration are removed. Anything that did not come off keeps its dir.
  const { failed } = await deregisterOrgRunners({ home, env });

  // BEFORE the directory goes: a live listener's open file handles inside the
  // runner dirs fail jetpack.remove with EPERM, and one started by hand from
  // run.cmd is known to nothing else here. Another account's runner is only named.
  reportUnreadableRunners(runnerProcessRows(RUNNER_EXES, { env }), logger);
  killRunnerProcessesUnderHome(home, { env });

  // Now safe to remove disk state, minus any directory still holding a live
  // registration. Retry a few times if files are locked (services release file
  // handles asynchronously after stop).
  await removeRunnerHomeWithRetry(new Set(failed.map((f) => f.dir)), home, { env });

  // The legacy em-runner install, when this box still has one: the same
  // teardown, org by org, so its GitHub-side registrations come off too.
  const legacy = await uninstallLegacyRunnerInstalls({ env, home, startupDir });
  const stillRegistered = [...failed, ...legacy.failed];

  if (stillRegistered.length === 0) {
    logger.log('Uninstalled omega-runner.');
    return;
  }
  logger.warn(`Uninstalled omega-runner, but ${stillRegistered.length} runner(s) are STILL registered on GitHub: ${stillRegistered.map((f) => f.org).join(', ')}`);
  logger.warn(`  Their directories were kept — re-run 'npx omega runner uninstall' to retry, or delete them under each org's Settings → Actions → Runners.`);
}

// Tear down the legacy install: its `em-runner-*` Startup shortcuts, then each
// legacy home. A registration that did not come off keeps its directory, exactly
// as the omega home's does. Returns { failed: [{ org, dir, configCmd }] }.
async function uninstallLegacyRunnerInstalls({ env, home, startupDir }) {
  const failed = [];

  for (const name of listLegacyRunnerStartupShortcuts(startupDir)) {
    if (removeRunnerStartupShortcut(name, startupDir)) logger.log(`  ✓ Removed legacy Startup shortcut: ${name}.cmd`);
  }

  // The legacy homes are machine-wide too — `C:\actions-runners` and
  // `%LOCALAPPDATA%\em-runner`, neither of them a path this call can redirect —
  // so a test stops here. The `em-runner-*` shortcut sweep above rides
  // STARTUP_DIR, which a test DOES redirect, so it already ran.
  if (isTestRun()) return { failed };

  for (const legacyHome of listLegacyRunnerHomes({ home, env })) {
    logger.log(`Legacy em-runner install at ${legacyHome}: tearing it down…`);
    const result = await deregisterOrgRunners({ home: legacyHome, env });
    killRunnerProcessesUnderHome(legacyHome, { env });
    await removeRunnerHomeWithRetry(new Set(result.failed.map((f) => f.dir)), legacyHome, { env });
    failed.push(...result.failed);
  }

  return { failed };
}

async function uninstallWatcherService({ env, homes }) {
  // Quick check: does the service exist? Avoid noisy 1060 errors on a clean uninstall.
  const exists = await scQueryExists(WATCHER_SERVICE_NAME, { env });
  if (!exists) return;

  const { spawnSync } = require('child_process');

  // CRITICAL: clear the failure-action config FIRST. node-windows configures the
  // watcher with restart-on-failure, so a plain `sc stop` makes SCM respawn it.
  // Its own svc.uninstall() is not used: it can leave the service running.
  spawnSync('sc', ['failure', WATCHER_SERVICE_NAME, 'reset=', '0', 'actions='], { stdio: 'ignore', env });
  spawnSync('sc', ['stop', WATCHER_SERVICE_NAME], { stdio: 'ignore', env });

  // The watcher's wrapper executable is `emrunnerwatcher.exe` (node-windows
  // names the daemon after the service). Force-kill it, and the node.exe running
  // a runner home's watcher.js, in case SCM's stop didn't fully take.
  spawnSync('taskkill', ['/F', '/IM', 'emrunnerwatcher.exe', '/T'], { stdio: 'ignore', env });
  for (const { pid } of runnerProcessesUnder(runnerProcessRows(['node.exe'], { env }), homes)) {
    spawnSync('taskkill', ['/F', '/PID', String(pid), '/T'], { stdio: 'ignore', env });
  }

  // Now safe to delete the service definition.
  spawnSync('sc', ['delete', WATCHER_SERVICE_NAME], { stdio: 'ignore', env });
  logger.log(`  ✓ Removed legacy watcher service: ${WATCHER_SERVICE_NAME}`);
}

async function uninstallActionsRunnerServices({ env, homes }) {
  const { spawnSync } = require('child_process');
  for (const name of listActionsRunnerServices({ env, homes })) {
    logger.log(`Removing leftover service ${name}…`);
    spawnSync('sc', ['stop',   name], { stdio: 'inherit', env });
    spawnSync('sc', ['delete', name], { stdio: 'inherit', env });
  }
}

async function scQueryExists(serviceName, { env }) {
  const { spawnSync } = require('child_process');
  const r = spawnSync('sc', ['query', serviceName], { encoding: 'utf8', env });
  return r.status === 0;
}

// Remove the runner home, except any directory in `keepDirs` — those still hold
// a registration that came off GitHub, and a later uninstall needs their
// config.cmd to retry with. With nothing to keep this removes the home whole,
// which is also the only way the template and the install record go.
async function removeRunnerHomeWithRetry(keepDirs, home, { env } = {}) {
  const root = home || RUNNER_HOME;
  if (jetpack.exists(root) !== 'dir') return;

  // The box's own .env is configuration, not install state: it survives every
  // uninstall, so a re-install never asks for the PIN or the token again. So
  // does its logs dir — runner.log is the trail of this very uninstall, still
  // open by the tee while the removal runs.
  const envFile = runnerEnvFile(root);
  const logsDir = path.dirname(runnerLogFile(root));
  // The job guard's two allow lists are configuration too: a list an operator
  // narrowed by hand outlives an uninstall exactly as the `.env` does. The hook
  // SCRIPT is install state and goes with the rest.
  const guardLists = jobGuardListFiles(root);
  const keep = new Set([...(keepDirs || []), envFile, logsDir, ...guardLists]);
  const targets = (jetpack.list(root) || [])
    .map((name) => path.join(root, name))
    .filter((entry) => !keep.has(entry));

  // Nothing kept survives on disk: the home itself goes too.
  const kept = [...(keepDirs || [])].length > 0
            || jetpack.exists(envFile) === 'file'
            || jetpack.exists(logsDir) === 'dir'
            || guardLists.some((file) => jetpack.exists(file) === 'file');
  if (!kept) targets.push(root);

  for (const target of targets) {
    // Services release file handles asynchronously — give them a few seconds.
    for (let i = 0; i < 5; i++) {
      try {
        jetpack.remove(target);
        break;
      } catch (e) {
        if (i === 4) {
          logger.warn(`Could not fully remove ${target} after 5 attempts: ${e.message}`);
          // Try to name the offending process. Sysinternals handle.exe (if on PATH)
          // gives us the holder. Otherwise we tell the user how to install it for
          // next time, so failures here don't keep being "files may be locked" with
          // no actionable info.
          identifyHandleHolders(target, { env });
          break;
        }
        await new Promise((r) => setTimeout(r, 1000 * (i + 1)));
      }
    }
  }
}

// The two runner programs, matched case-blind; a cmd.exe or node.exe is told by its command line.
const RUNNER_EXES = ['Runner.Listener.exe', 'Runner.Worker.exe'];
const isRunnerExe = (name) => RUNNER_EXES.some((n) => n.toLowerCase() === String(name).toLowerCase());

// Force-kill every process running out of the runner home, its cmd.exe wrappers
// included: `taskkill /T` reaches children, never the parent cmd.exe, and that
// wrapper holds the runner dir as its cwd, so removing it fails with EPERM.
function killRunnerProcessesUnderHome(home, { env }) {
  const targets = runnerProcessesUnder(runnerProcessRows([...RUNNER_EXES, 'cmd.exe'], { env }), [home || RUNNER_HOME]);
  if (targets.length === 0) return;
  const { spawnSync } = require('child_process');
  logger.log(`Killing ${targets.length} runner-related process(es) before disk cleanup…`);
  for (const { pid, name, path: exe, commandLine } of targets) {
    const k = spawnSync('taskkill', ['/F', '/PID', String(pid), '/T'], { encoding: 'utf8', env });
    if (k.status === 0) {
      logger.log(`  ✓ Killed PID ${pid} (${name}) ${exe || commandLine}`);
    } else {
      // Non-fatal: process may already be dead from a /T tree-kill of a
      // sibling target. Only warn on truly unexpected codes.
      const msg = (k.stderr || '').trim().slice(0, 200);
      if (!/not found|There are no/.test(msg)) logger.warn(`  ✗ taskkill ${pid} failed (exit ${k.status}): ${msg}`);
    }
  }
}

// The rows to kill, of `{ pid, name, path, commandLine }` rows: a runner whose program
// sits in one of `homes` (an unreadable path is another account's, never ours), the
// cmd.exe around a home's run.cmd, and the old watcher's node.exe inside a home.
function runnerProcessesUnder(rows, homes) {
  return rows.filter(({ name, path: exe, commandLine }) => {
    const kind = String(name).toLowerCase();
    if (kind === 'cmd.exe')  return commandLineNames(commandLine, 'run.cmd', homes);
    if (kind === 'node.exe') return commandLineNames(commandLine, 'watcher.js', homes);
    return isRunnerExe(kind) && !!exe && homes.some((home) => isListenerUnder(exe, home));
  });
}

// A command line holding `word` and one of `homes` with a separator after it, so the
// home `omega-runner` never claims `omega-runner-2`.
function commandLineNames(commandLine, word, homes) {
  const line = slashed(commandLine);
  return line.includes(word) && homes.some((home) => line.includes(`${slashed(home)}/`));
}

// `stop` and `uninstall` name each runner whose path Windows will not show, and kill none.
function reportUnreadableRunners(rows, log) {
  for (const { pid } of rows.filter(({ name, path: exe }) => isRunnerExe(name) && !exe)) {
    log.log(`Left alone: PID ${pid}, a runner of another account (its path cannot be read)`);
  }
}

// The diagnostic for when removeRunnerHomeWithRetry gives up: names the processes
// holding handles inside `targetPath`, via Sysinternals handle.exe. Windows does
// not bundle it, so off PATH this prints how to get it instead.
function identifyHandleHolders(targetPath, { env }) {
  if (process.platform !== 'win32') return;
  const { spawnSync } = require('child_process');

  const probe = spawnSync('where', ['handle.exe'], { stdio: ['ignore', 'pipe', 'ignore'], env });
  if (probe.status !== 0) {
    logger.warn(`Tip: install Sysinternals handle.exe (https://learn.microsoft.com/sysinternals/downloads/handle) and add it to PATH so future failures here can name the offending process.`);
    logger.warn(`Some files may be locked. Reboot Windows and re-run install if this persists.`);
    return;
  }

  // -accepteula bypasses the one-time EULA prompt that handle.exe shows on
  // first run; -nobanner suppresses the version banner so the output is
  // straight to per-handle lines.
  const r = spawnSync('handle.exe', ['-accepteula', '-nobanner', targetPath], { encoding: 'utf8', env });
  const out = (r.stdout || '').trim();
  if (out) {
    logger.warn(`Processes holding handles under ${targetPath}:`);
    for (const line of out.split(/\r?\n/).slice(0, 30)) logger.warn(`  ${line}`);
  } else {
    logger.warn(`handle.exe ran but reported no holders for ${targetPath}. The lock may be at the directory level (e.g. another shell's cwd is set inside it) — try closing all cmd windows and re-running.`);
  }
}

// ─── helpers ────────────────────────────────────────────────────────────────────

const WATCHER_SERVICE_NAME = 'omega-runner-watcher';

function ensureWindows({ env }) {
  if (process.platform !== 'win32' && !env.OMEGA_RUNNER_FORCE) {
    throw new Error('This command only runs on Windows. Set OMEGA_RUNNER_FORCE=1 to override (testing only).');
  }
}

function ensureGhToken({ env }) {
  if (!env.GH_TOKEN) {
    throw new Error('GH_TOKEN env var required. Classic PAT needs scopes: repo + workflow + admin:org. Set it before running runner commands.');
  }
}

async function downloadActionsRunner(runnerDir, home, { env }) {
  const url = `https://github.com/actions/runner/releases/download/v${ACTIONS_RUNNER_VERSION}/actions-runner-win-x64-${ACTIONS_RUNNER_VERSION}.zip`;
  const zipPath = path.join(home || RUNNER_HOME, 'actions-runner.zip');
  jetpack.dir(runnerDir);
  logger.log(`Downloading actions/runner v${ACTIONS_RUNNER_VERSION}…`);

  // curl ships on Windows 10+ and macOS. -L follows GitHub's redirect to the S3 download URL,
  // -f fails on HTTP errors (so we don't write an HTML error page as "the zip"), -o writes
  // to disk directly (no in-memory buffering, no truncation issues with large files).
  const { spawnSync } = require('child_process');
  const dl = spawnSync('curl', ['-fL', '-o', zipPath, url], { stdio: 'inherit', env });
  if (dl.status !== 0) {
    throw new Error(`Failed to download actions-runner.zip (curl exit ${dl.status}). Check network or curl.exe availability.`);
  }

  // Sanity-check size before extracting — actions/runner zip is ~150 MB. Anything under 1 MB
  // is almost certainly an error page that slipped through.
  const stat = fs.statSync(zipPath);
  if (stat.size < 1024 * 1024) {
    const head = fs.readFileSync(zipPath, 'utf8').slice(0, 200);
    throw new Error(`Downloaded actions-runner.zip is only ${stat.size} bytes — likely an error page. First 200 bytes: ${head}`);
  }
  logger.log(`Downloaded ${(stat.size / 1024 / 1024).toFixed(1)} MB → extracting…`);

  // PowerShell's Expand-Archive, not `tar`: when PATH front-loads Git for
  // Windows' GNU tar, it reads `C:\...` as `host:path` and fails with "Cannot
  // connect to C: resolve failed".
  if (process.platform === 'win32') {
    const ps = spawnSync('powershell', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `Expand-Archive -Path '${zipPath}' -DestinationPath '${runnerDir}' -Force`,
    ], { stdio: 'inherit', env });
    if (ps.status !== 0) {
      throw new Error(`Failed to extract actions-runner.zip via PowerShell Expand-Archive (exit ${ps.status}).`);
    }
  } else {
    const t = spawnSync('tar', ['-xf', zipPath, '-C', runnerDir], { stdio: 'inherit', env });
    if (t.status !== 0) {
      throw new Error(`Failed to extract actions-runner.zip (tar exit ${t.status}).`);
    }
  }
  jetpack.remove(zipPath);
  logger.log(`Extracted actions/runner → ${runnerDir}`);
}

async function discoverAdminOrgs({ env }) {
  const { getOctokit } = require('../utils/github.js');
  const octokit = getOctokit({ env });
  if (!octokit) return [];
  const orgs = [];
  try {
    const { data } = await octokit.rest.orgs.listForAuthenticatedUser({ per_page: 100 });
    for (const org of data) {
      try {
        // membership endpoint shows our role.
        const { data: m } = await octokit.rest.orgs.getMembershipForAuthenticatedUser({ org: org.login });
        if (m.role === 'admin') orgs.push(org.login);
      } catch (e) { /* skip if can't read */ }
    }
  } catch (e) {
    logger.warn(`Could not list orgs: ${e.message}`);
  }
  return orgs;
}

// The `actions.runner.*` services, stopped ones included, whose program sits in one
// of `homes`. Any other machine runner is someone else's.
function listActionsRunnerServices({ env, homes }) {
  const rows = cimRows('Win32_Service', "Name LIKE 'actions.runner.%'", 'Name,PathName', { env });
  return runnerServicesUnder(rows.map((s) => ({ name: s.Name, path: s.PathName })), homes);
}

// The service names, of `{ name, path }` rows, whose program sits in one of `homes`.
// A PathName is the program, in quotes when it holds a space, then any arguments.
function runnerServicesUnder(rows, homes) {
  return rows
    .filter(({ path: pathName }) => {
      const program = (/^\s*"([^"]*)"/.exec(pathName || '') || [])[1] ?? String(pathName || '').trim();
      return program !== '' && homes.some((home) => isListenerUnder(program, home));
    })
    .map(({ name }) => name)
    .sort();
}

// One WMI class's rows as objects, through JSON because a command line can hold any
// separator; `@()` keeps a lone row an array. Off Windows there is nothing to ask.
function cimRows(className, filter, fields, { env }) {
  if (process.platform !== 'win32') return [];
  const ps = `ConvertTo-Json -Compress -InputObject @(Get-CimInstance ${className} -Filter "${filter}" | Select-Object ${fields})`;
  const r = require('child_process').spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', env });
  if (r.status !== 0) return [];
  return JSON.parse((r.stdout || '').trim() || '[]');
}

// The processes of these image names as `{ pid, sessionId, name, path, commandLine }`
// rows; a path or command line Windows will not show is ''.
function runnerProcessRows(names, { env }) {
  const filter = names.map((n) => `Name='${n}'`).join(' OR ');
  return cimRows('Win32_Process', filter, 'ProcessId,SessionId,Name,ExecutablePath,CommandLine', { env })
    .map((p) => ({ pid: p.ProcessId, sessionId: p.SessionId, name: p.Name, path: p.ExecutablePath || '', commandLine: p.CommandLine || '' }));
}

// Parse the current STATE from `sc query <name>`. Returns 'RUNNING' | 'STOPPED' | 'NOT_INSTALLED' | 'UNKNOWN'.
function scState(name, { env }) {
  if (process.platform !== 'win32') return 'UNKNOWN';
  const { spawnSync } = require('child_process');
  const r = spawnSync('sc', ['query', name], { encoding: 'utf8', env });
  if (r.status === 1060) return 'NOT_INSTALLED';
  if (r.status !== 0) return 'UNKNOWN';
  const out = r.stdout || '';
  const m = /STATE\s*:\s*\d+\s+(\w+)/.exec(out);
  return m ? m[1].toUpperCase() : 'UNKNOWN';
}

// ─── Startup folder runner management ─────────────────────────────────────
// The per-org runner auto-starts from a .cmd file in the user's Startup folder,
// never a Scheduled Task: Task Scheduler runs ONLOGON tasks in Session 0
// whatever the /IT flag says (docs/desktop/runner.md § Session 0 vs Session 1).

// `OMEGA_RUNNER_STARTUP_DIR` is the Startup folder's scratch seam, resolved at
// require time, so a test child sets it before it requires this module. It
// exists because no home scopes this folder: `uninstall` sweeps every
// `omega-runner-*.cmd` in it.
const STARTUP_DIR = process.env.OMEGA_RUNNER_STARTUP_DIR || (process.platform === 'win32'
  ? path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup')
  : null);

// What one command acts on. An `env` naming no home or Startup folder falls to this
// process's, never straight to the defaults: a test run points those at a scratch, and
// the defaults are the box's real ones. The home is the one `sign-windows` resolves too.
function boxOf({ env = process.env, _home: home } = {}) {
  return { env, home: home || resolveRunnerHome({ env }), startupDir: env.OMEGA_RUNNER_STARTUP_DIR || STARTUP_DIR };
}

function runnerStartupFile(runnerName, startupDir) {
  const dir = startupDir === undefined ? STARTUP_DIR : startupDir;
  if (!dir) return null;
  return path.join(dir, `${runnerName}.cmd`);
}

// The state of ONE org's runner, from the three things this design has: its
// runner dir on disk, its Startup shortcut, and any live Runner.Listener.exe
// underneath it. There is no Scheduled Task to ask.
function orgRunnerState(org, options) {
  const { home, startupDir, env, listListeners } = options || {};
  const name      = ghRunnerName(org);
  const dir       = orgRunnerDir(org, home);
  const shortcut  = runnerStartupFile(name, startupDir);
  const listeners = listListeners ? listListeners(dir) : listRunnerListenerProcessesUnder(dir, { env });
  const installed = jetpack.exists(dir) === 'dir';

  // A listener in Session 0 is WORSE than a stopped one: it picks jobs up and
  // then fails every signtool call, because Session 0 has no desktop for the
  // Token Logon dialog and its own empty certificate store.
  const sessionZero = listeners.some((p) => p.sessionId === 0);

  return {
    org,
    name,
    dir,
    shortcut,
    installed,
    autoStart: !!shortcut && jetpack.exists(shortcut) === 'file',
    listeners,
    sessionZero,
    state: listeners.length === 0
      ? (installed ? 'STOPPED' : 'NOT_INSTALLED')
      : (sessionZero ? 'SESSION_0' : 'RUNNING'),
  };
}

const RUNNER_STATE_SYMBOLS = {
  RUNNING:       '✓',
  STOPPED:       '·',
  SESSION_0:     '⚠',
  NOT_INSTALLED: '?',
};
const SESSION_0_NOTE = 'session 0: cannot see CurrentUser\\My cert store';

// The per-org block. `status` and `monitor` both print THIS, so the two can never
// disagree about what a runner is doing.
function orgRunnerStateLines(state) {
  const notes = [
    state.installed ? `dir ${state.dir}` : `no runner dir at ${state.dir}`,
    state.autoStart ? 'auto-starts at logon' : 'no Startup shortcut',
  ];
  const lines = [`  ${RUNNER_STATE_SYMBOLS[state.state] || '?'} ${state.org} — ${state.state} (${notes.join('; ')})`];

  for (const { pid, sessionId, execPath } of state.listeners) {
    const suffix = sessionId === 0 ? ` — ${SESSION_0_NOTE}` : '';
    lines.push(`      PID=${pid} session=${sessionId} ${execPath}${suffix}`);
  }

  return lines;
}

// Every registered org's state plus the lines that render it.
function orgRunnerReport(options) {
  return monitorOrgStates(options).map((state) => ({ state, lines: orgRunnerStateLines(state) }));
}

// The org roster `monitor` prints on start, one state per org.
//
// OMEGA_RUNNER_ORGS wins over config.registeredOrgs when set, because installs
// that predated the filter often left a stale full-org list in config.json.
function monitorOrgStates(options) {
  const { home, startupDir, env = process.env, listListeners } = options || {};
  const cfg = readConfig(home);
  let orgs = cfg.registeredOrgs || [];

  const filter = parseRunnerOrgs(env.OMEGA_RUNNER_ORGS);
  if (filter.length > 0) {
    const filterSet = new Set(filter.map((o) => o.toLowerCase()));
    orgs = orgs.filter((o) => filterSet.has(o.toLowerCase()));
    if (orgs.length === 0) orgs = filter;   // filter set but nothing matched in config — show the filter directly
  }

  return orgs.map((org) => orgRunnerState(org, { home, startupDir, env, listListeners }));
}

// Every per-org runner dir on disk that still holds the `config.cmd` needed to
// deregister it. Off DISK, not config.json: a half-finished install leaves dirs
// config.json never recorded, and those are the ones that strand an orphaned
// runner in the org.
function listOrgRunnerDirs(home) {
  const root = home || RUNNER_HOME;
  if (jetpack.exists(root) !== 'dir') return [];

  return (jetpack.list(root) || [])
    .filter((name) => /^actions-runner-.+$/i.test(name))
    .map((name) => name.replace(/^actions-runner-/i, ''))
    .map((org) => ({ org, dir: orgRunnerDir(org, root), configCmd: path.join(orgRunnerDir(org, root), 'config.cmd') }))
    .filter((entry) => jetpack.exists(entry.configCmd) === 'file')
    .sort((a, b) => a.org.localeCompare(b.org));
}

// Remove each registration from GitHub, using that directory's OWN config.cmd. A
// removal that failed keeps its directory: the registration files in there are
// all a later `uninstall` can retry with. `exec` and `getRemoveToken` are test
// seams. Returns { deregistered: [org], failed: [{ org, dir, configCmd }] }.
async function deregisterOrgRunners(options) {
  const { home, env = process.env, exec, getRemoveToken } = options || {};
  const targets = listOrgRunnerDirs(home);
  if (targets.length === 0) return { deregistered: [], failed: [] };

  // Neither default below is scoped by a home: a test with a roster and no seam
  // is one request away from deregistering the box's runners. `exec` alone is
  // not enough while GH_TOKEN is set, because the default `getRemoveToken` would
  // still mint a REAL removal token.
  if (isTestRun() && (!exec || (!getRemoveToken && env.GH_TOKEN))) {
    throw new Error(
      `Refusing to deregister ${targets.length} runner(s) from GitHub: this is a test run `
      + '(OMEGA_ENVIRONMENT=testing) and the call did not inject `exec`, or has GH_TOKEN set '
      + 'without `getRemoveToken`. A test run must inject both to exercise deregistration — the default '
      + "path mints a real removal token with GH_TOKEN and runs each org directory's own config.cmd.",
    );
  }

  if (!env.GH_TOKEN) {
    logger.warn(`Skipping org-side deregistration of ${targets.length} runner(s) — GH_TOKEN is not set.`);
    logger.warn(`  Their directories are kept so a later uninstall can retry. To finish now, remove them under each org's Settings → Actions → Runners: ${targets.map((t) => t.org).join(', ')}`);
    return { deregistered: [], failed: targets };
  }

  const removeToken = getRemoveToken || (async (org) => {
    const { getOctokit } = require('../utils/github.js');
    const { data } = await getOctokit({ env }).rest.actions.createRemoveTokenForOrg({ org });
    return data.token;
  });
  // `cmd.exe /c` for the same reason register-org uses it: Node's CreateProcess
  // cannot launch a .cmd file directly.
  const run = exec || ((cmd, args, cwd) => require('child_process').spawnSync(cmd, args, { cwd, env, stdio: 'inherit' }));

  const deregistered = [];
  const failed = [];
  for (const target of targets) {
    const { org, dir, configCmd } = target;
    try {
      const token = await removeToken(org);
      const result = run('cmd.exe', ['/c', configCmd, 'remove', '--token', token], dir) || {};
      if (result.error) throw result.error;
      if (result.status !== 0) {
        const code = result.status === null ? 'null (killed)' : result.status;
        logger.warn(`  ✗ ${org}: config.cmd remove exited ${code} — still registered, keeping ${dir} to retry`);
        failed.push(target);
        continue;
      }
      logger.log(`  ✓ Deregistered ${org} from GitHub`);
      deregistered.push(org);
    } catch (e) {
      logger.warn(`  ✗ ${org}: ${e.message} — still registered, keeping ${dir} to retry`);
      failed.push(target);
    }
  }
  return { deregistered, failed };
}

function writeRunnerStartupShortcut({ runnerName, runnerDir, startupDir }) {
  if (process.platform !== 'win32') return;
  const runCmd = path.join(runnerDir, 'run.cmd');
  if (!jetpack.exists(runCmd)) {
    throw new Error(`Cannot write Startup shortcut — run.cmd not found at ${runCmd}.`);
  }
  jetpack.dir(startupDir);
  const file = runnerStartupFile(runnerName, startupDir);
  // /D sets the cwd to the runner dir: actions/runner's auto-update writes its
  // `update.finished` marker to cwd, and where that is not user-writable the
  // runner reconnect-loops forever. The empty `""` is start's title argument,
  // without which it reads the quoted path as the title.
  const body = [
    '@echo off',
    `start "" /min /D "${runnerDir}" "${runCmd}"`,
    '',
  ].join('\r\n');
  jetpack.write(file, body);
  logger.log(`  ✓ Startup shortcut: ${file}`);
}

function removeRunnerStartupShortcut(runnerName, startupDir) {
  if (process.platform !== 'win32') return false;
  const file = runnerStartupFile(runnerName, startupDir);
  if (jetpack.exists(file)) {
    jetpack.remove(file);
    return true;
  }
  return false;
}

// Names of the `<prefix>*.cmd` shortcuts in the Startup folder (sans `.cmd`).
// `dir` is injected by the tests; off Windows there is no Startup folder
// to ask, so a real call answers with nothing.
function listStartupShortcuts(prefix, dir = STARTUP_DIR) {
  if (!dir || !jetpack.exists(dir)) return [];
  const lower = prefix.toLowerCase();
  return (jetpack.list(dir) || [])
    .filter((name) => /\.cmd$/i.test(name))
    .filter((name) => name.toLowerCase().startsWith(lower) && name.length > `${prefix}.cmd`.length)
    .map((name) => name.replace(/\.cmd$/i, ''))
    .sort();
}

// The omega runners' shortcuts: `omega-runner-<host>-<org>`.
function listRunnerStartupShortcuts(startupDir) {
  return listStartupShortcuts('omega-runner-', startupDir);
}

// The legacy shortcuts: `em-runner-<host>-<org>`, which `status` names
// and `uninstall` removes — never anything `start` would launch.
function listLegacyRunnerStartupShortcuts(startupDir) {
  return listStartupShortcuts(LEGACY_RUNNER_PREFIX, startupDir);
}

// Spawn the runner's run.cmd as a detached background process. Detached,
// windowsHide and ignored stdio together mean no console window flashes and the
// listener survives this command's exit. An elevated parent still spawns into
// the user's session: UAC changes the token, not the session.
function spawnRunnerDetached(runnerDir, home, { env }) {
  if (process.platform !== 'win32') {
    return { ok: false, message: 'not-windows', pid: null };
  }
  const runCmd = path.join(runnerDir, 'run.cmd');
  if (!jetpack.exists(runCmd)) {
    return { ok: false, message: `run.cmd not found at ${runCmd}`, pid: null };
  }
  const { spawn } = require('child_process');
  try {
    // cwd is the runner dir, as in the Startup shortcut: auto-update writes a
    // marker file there. The wrapper then holds that dir, which
    // killRunnerProcessesUnderHome clears at uninstall. HOME is passed here as
    // well as written to `<runner dir>\.env`, so a job never depends on one read.
    const child = spawn('cmd.exe', ['/c', runCmd], {
      cwd: runnerDir,
      env: { ...env, HOME: runnerPrivateHome(home || RUNNER_HOME) },
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
    return { ok: true, pid: child.pid };
  } catch (e) {
    return { ok: false, message: e.message, pid: null };
  }
}

// The Runner.Listener.exe processes living under `targetDir`, as
// [{ pid, sessionId, execPath }, ...]. One whose path cannot be read is another
// account's, so it is never one of them.
function listRunnerListenerProcessesUnder(targetDir, { env }) {
  return runnerProcessesUnder(runnerProcessRows(['Runner.Listener.exe'], { env }), [targetDir])
    .map(({ pid, sessionId, path: execPath }) => ({ pid, sessionId, execPath }));
}

// Does this listener live INSIDE that runner dir? Never a bare prefix match:
// `actions-runner-acme` would claim every listener under `actions-runner-acme-2`.
function isListenerUnder(execPath, targetDir) {
  const [exec, dir] = [execPath, targetDir].map(slashed);
  return exec !== dir && isInside(dir, exec);
}

// A path or command line compared case-blind with `/` separators, because the box's
// paths are Windows ones whichever OS is asking.
function slashed(text) {
  return String(text || '').replace(/[\\/]+/g, '/').replace(/\/+$/, '').toLowerCase();
}

// Idempotent cleanup of any leftover omega-runner-* Logon Tasks. Runners start
// from Startup folder shortcuts, so such a task is never ours to keep; uninstall
// prunes them without manual schtasks juggling.
async function uninstallLegacyLogonTasks({ env }) {
  if (process.platform !== 'win32') return;
  const { spawnSync } = require('child_process');
  const r = spawnSync('schtasks', ['/Query', '/FO', 'CSV', '/NH'], { encoding: 'utf8', env });
  if (r.status !== 0) return;
  const tasks = [];
  for (const rawLine of (r.stdout || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const m = /^"([^"]+)"/.exec(line);
    if (!m) continue;
    const tn = m[1].replace(/^\\/, '');
    if (/^omega-runner-/i.test(tn)) tasks.push(tn);
  }
  if (tasks.length === 0) return;
  for (const name of tasks) {
    logger.log(`Removing legacy Logon Task ${name}…`);
    spawnSync('schtasks', ['/End',    '/TN', name],          { stdio: 'ignore', env });
    const d = spawnSync('schtasks', ['/Delete', '/TN', name, '/F'], { encoding: 'utf8', env });
    if (d.status !== 0) {
      logger.warn(`  schtasks /Delete failed for ${name} (exit ${d.status}): ${(d.stderr || '').trim().slice(0, 200)}`);
    } else {
      logger.log(`  ✓ Deleted ${name}`);
    }
  }
}

function readConfig(home) {
  const file = path.join(home || RUNNER_HOME, 'config.json');
  if (!jetpack.exists(file)) return {};
  return jetpack.read(file, 'json') || {};
}

function saveConfig(data, home) {
  const file = path.join(home || RUNNER_HOME, 'config.json');
  const cur  = readConfig(home);
  writeJson(file, { ...cur, ...data });
}

// ─── monitor ────────────────────────────────────────────────────────────────────
// `npx omega runner monitor`: pretty-prints the JSONL signing event log in real
// time, the existing events first. It reads the very path `sign-windows` writes,
// through signEvents.getLogPath().
async function monitor(options) {
  options = options || {};
  const { env, home, startupDir } = boxOf(options);
  const signEvents = require('../lib/sign-helpers/sign-events.js');
  // `_home` redirects the roster below, never this path, which comes from the env:
  // `OMEGA_SIGN_LOG`, else `<OMEGA_RUNNER_HOME>\omega-signing.log`, else the
  // platform default (lib/sign-helpers/sign-events.js). Pass `file` to move it.
  const file = options.file || signEvents.getLogPath({ env });
  const followOnly = !!options['follow-only'];

  logger.log(`Watching: ${file}`);

  // List the registered orgs and the live state of each, so the user can see
  // exactly which orgs the monitor will pick up signing events from.
  const report = orgRunnerReport({ home, startupDir, env });
  if (report.length === 0) {
    logger.log('(no orgs registered yet: run `npx omega runner start` first)');
  } else {
    logger.log(`Monitoring signing requests across ${report.length} org(s):`);
    for (const { state, lines } of report) {
      for (const line of lines) (state.sessionZero ? logger.warn : logger.log).call(logger, line);
    }
    if (report.some((r) => r.state.sessionZero)) {
      logger.warn(`  ⚠ Kill it ('npx omega runner stop') and re-spawn from Session 1, or it will fail every job it picks up.`);
    }
  }

  if (!fs.existsSync(file)) {
    // Make sure the parent dir exists so events written before monitor sees the file
    // don't fail (sign-events.js handles its own write errors, but pre-creating the dir
    // avoids a confusing "waiting forever" UX when OMEGA_RUNNER_HOME hasn't been used yet).
    try {
      jetpack.dir(path.dirname(file));
    } catch (_) { /* best-effort */ }
    logger.log('(file does not exist yet — waiting for first sign event...)');
  }

  // Track byte offset so we only print new lines on each poll. Initialize to either
  // 0 (replay everything) or the file's current size (--follow-only — only show new
  // events).
  let pos = followOnly && fs.existsSync(file)
    ? fs.statSync(file).size
    : 0;

  let inFlight = false;
  let buffer = '';

  function pump() {
    if (inFlight) return;
    if (!fs.existsSync(file)) return;
    inFlight = true;
    const stream = fs.createReadStream(file, { start: pos });
    stream.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      let nl;
      while ((nl = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        if (line.trim()) renderLine(line);
        pos += Buffer.byteLength(line, 'utf8') + 1;
      }
    });
    stream.on('end', () => { inFlight = false; });
    stream.on('error', (e) => {
      inFlight = false;
      logger.warn(`monitor read failed: ${e.message}`);
    });
  }

  pump();

  // Watch for size changes. fs.watchFile polls (default 5s) which is fine here —
  // we don't need sub-second latency on a sign-monitor.
  fs.watchFile(file, { interval: 500 }, (curr, prev) => {
    // File rotated / truncated — reset.
    if (curr.size < pos) {
      pos = 0;
      buffer = '';
      logger.log('(log truncated — replaying from start)');
    }
    if (curr.size > pos) pump();
  });

  // Keep alive forever.
  await new Promise(() => {});
}

function renderLine(jsonLine) {
  let evt;
  try {
    evt = JSON.parse(jsonLine);
  } catch (_) {
    process.stdout.write(`[??] ${jsonLine}\n`);
    return;
  }

  const ts = (evt.ts || '').replace('T', ' ').replace('Z', '');
  const dur = typeof evt.duration_ms === 'number' ? ` (${formatDuration(evt.duration_ms)})` : '';
  const fmt = logger.format || {};
  const c = (col, str) => (fmt[col] ? fmt[col](str) : str);

  switch (evt.event) {
    case 'job-start':
      process.stdout.write(`\n${c('cyan', '━'.repeat(60))}\n`);
      process.stdout.write(`${c('cyan', `[${ts}] JOB START`)}`);
      // Org/repo callout: prefer GH-provided env, fall back to parsing the workspace path
      // (<runner home>\actions-runner-<org>\_work\<repo>\<repo>) when running outside
      // a GH Actions context (e.g. local smoke tests).
      let org  = evt.github_owner || null;
      let repo = evt.github_repo  || null;
      if (!org && evt.runner_workspace) {
        const m = /actions-runner-([^\\/]+)[\\/]_work[\\/]([^\\/]+)/i.exec(evt.runner_workspace);
        if (m) { org = m[1]; repo = repo || m[2]; }
      }
      if (org || repo) {
        const label = [org, repo].filter(Boolean).join('/');
        process.stdout.write(` ${c('yellow', label)}`);
      }
      if (evt.github_workflow) process.stdout.write(c('gray', ` workflow=${evt.github_workflow}`));
      if (evt.github_run_id)   process.stdout.write(c('gray', ` run=${evt.github_run_id}`));
      if (evt.runner_workspace) process.stdout.write(c('gray', ` workspace=${evt.runner_workspace}`));
      process.stdout.write('\n');
      break;
    case 'job-end':
      const ok = evt.ok ? c('green', 'OK') : c('red', 'FAILED');
      process.stdout.write(`${c('cyan', `[${ts}] JOB END ${ok}${dur}`)}\n`);
      if (evt.error) process.stdout.write(`  ${c('red', evt.error)}\n`);
      process.stdout.write(`${c('cyan', '━'.repeat(60))}\n`);
      break;
    case 'sign-start':
      process.stdout.write(`[${ts}] ${c('yellow', '→')} sign ${c('white', evt.file)}`);
      if (typeof evt.bytes === 'number') process.stdout.write(c('gray', ` (${formatBytes(evt.bytes)})`));
      process.stdout.write(c('gray', ` mode=${evt.mode}`));
      process.stdout.write('\n');
      break;
    case 'sign-attempt':
      // Only worth a line when it is not the first try — attempt 1 is the
      // sign-start line you already saw.
      if (evt.attempt > 1) {
        process.stdout.write(`[${ts}] ${c('yellow', '↻')} attempt ${evt.attempt}/${evt.of} ${c('white', evt.file)}\n`);
      }
      break;
    case 'sign-retry':
      process.stdout.write(`[${ts}] ${c('yellow', '↻')} retrying ${c('white', evt.file)} ${c('gray', `(attempt ${evt.attempt}/${evt.of} failed, waiting ${formatDuration(evt.retry_in_ms)})`)}\n`);
      if (evt.error) process.stdout.write(`  ${c('gray', evt.error)}\n`);
      break;
    case 'sign-done':
      process.stdout.write(`[${ts}] ${c('green', '✓')} signed ${c('white', evt.file)}${c('gray', dur)}\n`);
      break;
    case 'sign-fail':
      process.stdout.write(`[${ts}] ${c('red', '✗')} FAILED ${c('white', evt.file)} ${c('gray', `(phase:${evt.phase}${dur})`)}\n`);
      if (evt.error) process.stdout.write(`  ${c('red', evt.error)}\n`);
      break;
    default:
      process.stdout.write(`[${ts}] ${evt.event} ${JSON.stringify(evt)}\n`);
  }
}

function formatBytes(n) {
  if (n < 1024) return `${n}B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)}KB`;
  return `${(n / 1024 / 1024).toFixed(1)}MB`;
}

function formatDuration(ms) {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60000)}m${Math.floor((ms % 60000) / 1000)}s`;
}

// Exports for testing.
module.exports.RUNNER_LABELS = RUNNER_LABELS;
module.exports.RUNNER_HOME = RUNNER_HOME;                 // the home this process froze at require time — the suites assert it is a scratch
module.exports.STARTUP_DIR = STARTUP_DIR;                 // the Startup folder it froze at the same moment — no home scopes it, so the suites assert it too
module.exports.isScratchRunnerHome = isScratchRunnerHome;
module.exports.ACTIONS_RUNNER_VERSION = ACTIONS_RUNNER_VERSION;
module.exports.orgRunnerState = orgRunnerState;
module.exports.monitorOrgStates = monitorOrgStates;
module.exports.orgRunnerStateLines = orgRunnerStateLines;
module.exports.orgRunnerReport = orgRunnerReport;
module.exports.listOrgRunnerDirs = listOrgRunnerDirs;
module.exports.deregisterOrgRunners = deregisterOrgRunners;
module.exports.removeRunnerHomeWithRetry = removeRunnerHomeWithRetry;
module.exports.LEGACY_RUNNER_PREFIX = LEGACY_RUNNER_PREFIX;
module.exports.listLegacyRunnerHomes = listLegacyRunnerHomes;
module.exports.selectRunnerOrgs = selectRunnerOrgs;
module.exports.startPreflight = startPreflight;
module.exports.listRunnerStartupShortcuts = listRunnerStartupShortcuts;
module.exports.isListenerUnder = isListenerUnder;            // the dir-containment rule start reads a live listener with
module.exports.listLegacyRunnerStartupShortcuts = listLegacyRunnerStartupShortcuts;
module.exports.isEmRunnerHome = isEmRunnerHome;
module.exports.runnerServicesUnder = runnerServicesUnder;
module.exports.runnerProcessesUnder = runnerProcessesUnder;
module.exports.listActionsRunnerServices = listActionsRunnerServices;
module.exports.reportUnreadableRunners = reportUnreadableRunners;
