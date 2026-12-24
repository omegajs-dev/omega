// Strategy-aware Windows code signer (`npx omega sign-windows`). The strategy is
// config platforms.windows.signing.strategy; the strategy and cloud provider sets
// are @omega.js/config's (WINDOWS_SIGNING_STRATEGIES, WINDOWS_CLOUD_PROVIDERS).
//   self-hosted, local: signtool against the EV token (local = a developer's own box)
//   cloud: refused naming the provider, since no cloud provider signer ships yet
// Flags: --in <dir> --out <dir> (default release/ to release/signed/), --target <file>,
// --verify-only, --smoke (sign a throwaway exe to prove the box's setup).

const path    = require('path');
const fs      = require('fs');
const jetpack = require('fs-jetpack');
const { makeTempDir } = require('@omega.js/devkit/temp-dir');
const { shownFile } = require('@omega.js/devkit/typed-path');
const { execute } = require('node-powertools');
const { WINDOWS_SIGNING_STRATEGIES, WINDOWS_CLOUD_PROVIDERS } = require('@omega.js/config');

const build = require('../build.js');
const logger = build.logger('sign-windows');

// The box's own settings (`<runner home>\.env`: where signtool is, the timestamp server) are
// read into process.env before anything below looks at them, so a sign works from any
// directory; a CI-delivered value wins over the file (utils/runner-env.js). A handed `env`
// is filled by ensureRunnerConfig below. The certificate and its PIN are never in that file.
const runnerEnv = require('../utils/runner-env.js');
runnerEnv.loadRunnerEnv();
const attachLogFile = require('../utils/attach-log-file.js');

const { startAutoUnlock } = require('../lib/sign-helpers/auto-unlock.js');
const { assertConsoleUnlocked } = require('../lib/sign-helpers/console-lock.js');
const { execWithLimit } = require('../lib/sign-helpers/exec-with-limit.js');
const { writeUpdateInfo } = require('../lib/sign-helpers/update-info.js');
const signEvents = require('../lib/sign-helpers/sign-events.js');

// The certificate and its PIN come from the environment alone: the line a sign opens with,
// and the sentence each refusal over one of the two ends on.
const READING_KEYS = 'Reading WIN_EV_TOKEN_PATH and WIN_CSC_KEY_PASSWORD from the shell environment.';
const KEYS_SOURCE = 'sign-windows reads WIN_EV_TOKEN_PATH and WIN_CSC_KEY_PASSWORD from the shell environment: the windows-sign job delivers them from the brand\'s or its company\'s .env, and for a run by hand, set both in the shell first.';

module.exports = async function (options) {
  options = options || {};
  const { env = process.env } = options;

  // Off Windows a smoke run refuses first: no box setting read or asked for, no box log.
  if (options.smoke && process.platform !== 'win32') {
    throw new Error('--smoke is Windows-only (signtool is required).');
  }

  // The box's own record, the file `omega runner` writes too. Its OWN tee, so an outer
  // verb's log file survives this one's detach. `attachInCI` because the file is the
  // BOX's, not the workspace's, and the `windows-sign` job is the run it must keep;
  // `append` because the `runner start` listener that spawned this holds it too.
  const logTarget = boxLogTarget({ env });
  const tee = attachLogFile.createTee();
  if (logTarget) tee.attach(logTarget, { env, attachInCI: true, append: true });

  const jobStart = Date.now();
  // GITHUB_REPOSITORY is "<owner>/<repo>" inside a GH Actions runner — split for the
  // monitor banner. GITHUB_REPOSITORY_OWNER is the same thing as the owner half but is
  // sometimes the better source on org-vs-user runs. Both are provided automatically by
  // actions/runner; only present when invoked from a workflow job.
  const repoFull = env.GITHUB_REPOSITORY || '';
  const [ghOwner, ghRepo] = repoFull.includes('/') ? repoFull.split('/') : [env.GITHUB_REPOSITORY_OWNER || null, null];
  signEvents.emit('job-start', {
    // Never `env`: it holds every secret of the box, and this line lands in a log file
    options:        Object.fromEntries(Object.entries(options).filter(([k]) => k !== '_' && k !== 'env')),
    runner_workspace: env.RUNNER_WORKSPACE || null,
    github_run_id:    env.GITHUB_RUN_ID || null,
    github_workflow:  env.GITHUB_WORKFLOW || null,
    github_owner:     ghOwner || null,
    github_repo:      ghRepo  || null,
  }, { env });
  const eventLog = signEvents.writtenLogPath({ env });
  if (eventLog) logger.log(`Signing event log: ${eventLog}`);

  try {
    const result = await runSignCommand({ ...options, env });
    signEvents.emit('job-end', { ok: true, duration_ms: Date.now() - jobStart }, { env });
    return result;
  } catch (e) {
    signEvents.emit('job-end', { ok: false, duration_ms: Date.now() - jobStart, error: e?.message || String(e) }, { env });
    throw e;
  } finally {
    tee.detach();
  }
};

async function runSignCommand(options) {
  const { env } = options;

  // Smoke test mode: create a 1-byte .exe in a temp dir, sign it, verify it, clean up.
  // This is the fastest possible end-to-end check that the EV token, drivers, signtool,
  // and password cache are all working — no @omega.js/desktop build required.
  if (options.smoke) {
    await runnerEnv.ensureRunnerConfig({ env, logger, scopes: ['signing'], command: 'sign-windows' });
    logger.log(READING_KEYS);
    return smokeTest({ env });
  }

  const strategy = build.getWindowsSignStrategy({ env });

  const config   = build.getConfig({ env });
  const projectRoot = process.cwd();

  // Resolve --in and --out (CLI flags) → directories of unsigned / signed artifacts.
  const inDir  = options.in  ? path.resolve(projectRoot, options.in)  : path.join(projectRoot, 'release');
  const outDir = options.out ? path.resolve(projectRoot, options.out) : path.join(projectRoot, 'release', 'signed');

  // Single-target shortcut — useful for debugging a specific failure.
  let targets;
  if (options.target) {
    const t = path.resolve(projectRoot, options.target);
    if (!jetpack.exists(t)) throw new Error(`--target file does not exist: ${t}`);
    targets = [t];
  } else {
    if (!jetpack.exists(inDir)) {
      throw new Error(`Input directory does not exist: ${inDir}`);
    }
    targets = jetpack.find(inDir, { matching: ['*.exe', '*.msi'], recursive: true, files: true, directories: false });
    if (targets.length === 0) {
      logger.warn(`No .exe / .msi files found under ${inDir} — nothing to sign.`);
      return;
    }
  }

  // Signing or verifying HERE needs the box's signtool: its path is asked for in a
  // terminal, and refused without one. The cloud strategy has no such needs. After
  // the input checks on purpose: a mistyped --target fails before anyone is asked.
  const signsHere = strategy === 'self-hosted' || strategy === 'local';
  if (signsHere) {
    await runnerEnv.ensureRunnerConfig({ env, logger, scopes: ['signing'], command: 'sign-windows' });
  }

  // Verify-only mode: don't sign anything, just run signtool verify against each.
  if (options.verifyOnly) {
    return verifyOnly(targets, { env });
  }

  jetpack.dir(outDir);

  if (signsHere) logger.log(READING_KEYS);
  logger.log(`Signing ${targets.length} artifact(s): strategy=${strategy}, in=${shownFile(inDir, { env })}, out=${shownFile(outDir, { env })}`);

  if (signsHere) {
    if (strategy === 'local') {
      logger.warn('strategy=local: this command signs with signtool on this machine. Make sure your EV token is plugged in.');
    }
    await signWithSigntool(targets, inDir, outDir, { env });
    return;
  }

  if (strategy === 'cloud') {
    const provider = config.platforms?.windows?.signing?.cloud?.provider;
    if (!provider) {
      throw new Error('strategy=cloud but no provider set (config platforms.windows.signing.cloud.provider).');
    }
    if (!WINDOWS_CLOUD_PROVIDERS.includes(provider)) {
      throw new Error(`Unknown cloud signing provider "${provider}" (config platforms.windows.signing.cloud.provider). Supported: ${WINDOWS_CLOUD_PROVIDERS.join(', ')}.`);
    }
    throw new Error(`Cloud signing through "${provider}" is not built: no cloud provider signer ships yet. Sign with strategy self-hosted or local (config platforms.windows.signing.strategy).`);
  }

  throw new Error(`Unknown Windows signing strategy: ${strategy}. Supported: ${WINDOWS_SIGNING_STRATEGIES.join(', ')}.`);
}

// The runner log this run may tee to, or null: off Windows (no box home, so no
// `.gh-runners/` lands in the cwd), and from a TEST run whose home is not a scratch
// one. `env` resolves the HOME only; whether this is a test run always comes from
// process.env, never from an argument.
function boxLogTarget({ env = process.env } = {}) {
  const home = runnerEnv.boxRunnerHome({ env });
  if (!home || !runnerEnv.isTestSafeRunnerHome(home)) return null;

  return runnerEnv.runnerLogFile(home);
}

// signtool path (Windows SDK). Falls back to plain `signtool` on PATH.
function getSigntoolPath({ env = process.env } = {}) {
  if (env.SIGNTOOL_PATH) return env.SIGNTOOL_PATH;
  return 'signtool'; // assume on PATH; SDK installers add it
}

// Detect whether WIN_EV_TOKEN_PATH is a SHA1 thumbprint (40 hex chars, optional spaces)
// vs. a file path. SafeNet/eToken-managed certs live in the user store and are selected
// by thumbprint via /sha1; .pfx files are passed via /f + /p.
function isThumbprint(value) {
  if (!value) return false;
  const stripped = value.replace(/\s+/g, '');
  return /^[0-9a-fA-F]{40}$/.test(stripped);
}

// Every signtool input, resolved from the environment in one place. WIN_EV_TOKEN_PATH
// is the ONE name for the certificate reference, with no alias: two names for one key
// means two things to keep straight on a box nobody logs into.
function resolveSigntoolEnv({ env = process.env } = {}) {
  const tokenRef = env.WIN_EV_TOKEN_PATH;
  if (!tokenRef) {
    throw new Error(`WIN_EV_TOKEN_PATH is not set. ${KEYS_SOURCE}`);
  }

  const password      = env.WIN_CSC_KEY_PASSWORD;
  const useThumbprint = isThumbprint(tokenRef);

  // Thumbprint mode (SafeNet/eToken): signtool finds cert in user store, SafeNet handles auth.
  // File mode (.pfx): /f + /p, password handed to signtool directly.
  if (!useThumbprint && !password) {
    throw new Error(`WIN_CSC_KEY_PASSWORD is not set, and a .pfx needs it. ${KEYS_SOURCE}`);
  }

  return {
    tokenRef,
    password,
    useThumbprint,
    signtool:     getSigntoolPath({ env }),
    timestampUrl: env.WIN_TIMESTAMP_URL || 'http://timestamp.sectigo.com',
  };
}

// The `signtool sign` command line. Pure, so both cert modes are provable without a
// Windows box. It ends in `2>&1` because signtool writes its diagnosis to stderr and
// the retry classifier below reads `e.message`: without the redirect a wrong PIN can
// arrive as a bare exit code and get retried three times.
function buildSignCommand({ signtool, tokenRef, password, timestampUrl, outPath }) {
  const certArgs = isThumbprint(tokenRef)
    ? [`/sha1 ${tokenRef.replace(/\s+/g, '')}`]
    : [`/f "${tokenRef}"`, `/p "${password}"`];

  return [
    `"${signtool}"`,
    'sign',
    ...certArgs,
    `/tr "${timestampUrl}"`,
    '/td sha256',
    '/fd sha256',
    `"${outPath}"`,
    '2>&1',
  ].join(' ');
}

// The `signtool verify` command line. Local-only, so it stays single-shot.
function buildVerifyCommand({ signtool, outPath }) {
  return `"${signtool}" verify /pa "${outPath}"`;
}

// The sign call reaches a THIRD PARTY — the timestamp server — and that is the
// one part of signing that fails and then works seconds later (rate limit, 502,
// a dropped connection mid-handshake). So the sign call gets three attempts with
// a short backoff; verify is local and never retries.
const SIGN_ATTEMPTS       = 3;
const SIGN_RETRY_DELAY_MS = 5000;

// A healthy sign takes ~18s. One still running minutes later waits on something that
// never comes (a PIN typed at a locked console, a dialog nobody can see), and would
// hold the job until GitHub's six-hour default cancels it. Past this limit the
// signtool process tree is terminated and the attempt fails.
const SIGN_TIME_LIMIT_MS  = 3 * 60 * 1000;

// Failures signtool NAMES as permanent, matched on its own words in `e.message`.
// These stop on the first attempt: retrying a wrong PIN walks the EV token toward a
// lockout. Anything else, a bare exit code included, is retried, because a lost
// timestamp round trip looks exactly like that.
const NON_TRANSIENT_SIGN_FAILURES = [
  /No certificates were found/i,
  /password is not correct/i,
  /token .{0,20}locked/i,
  /hash on the file is malformed/i,
];

function isTransientSignFailure(error) {
  const message = String(error?.message || error || '');
  return !NON_TRANSIENT_SIGN_FAILURES.some((re) => re.test(message));
}

// Run `cmd` with the retry policy above; throws the last error when it gives up.
// `startUnlock` runs PER ATTEMPT: SafeNet raises its "Token Logon" dialog on every
// signtool call and the watcher returns once it has typed, so one watcher around the
// whole loop would leave attempts 2 and 3 facing the dialog unattended.
async function signWithRetry(cmd, options) {
  options = options || {};
  const {
    file,
    env,
    attempts    = SIGN_ATTEMPTS,
    delayMs     = SIGN_RETRY_DELAY_MS,
    exec        = (c) => execWithLimit(c, { limitMs: SIGN_TIME_LIMIT_MS, label: 'signtool', env }),
    sleep       = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    emit        = (event, data) => signEvents.emit(event, data, { env }),
    startUnlock = () => ({ stop: () => {} }),
  } = options;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    emit('sign-attempt', { file, attempt, of: attempts });

    const unlock = startUnlock();
    let failure;
    try {
      return await exec(cmd);
    } catch (e) {
      failure = e;
    } finally {
      // Stopped before the verdict and the backoff — nothing polls the desktop
      // while we are only waiting.
      unlock.stop();
    }

    if (attempt === attempts || !isTransientSignFailure(failure)) throw failure;
    emit('sign-retry', {
      file,
      attempt,
      of:          attempts,
      retry_in_ms: delayMs,
      error:       failure?.message || String(failure),
    });
    await sleep(delayMs);
  }

  // Unreachable: the loop returns on success and throws on the last attempt.
  throw new Error(`signWithRetry exhausted ${attempts} attempts without a verdict`);
}

// The signing loop, its inputs read from `env`. Its shell-outs and its output sit behind
// two seams (`exec`, `logger`), so the ORDER that makes the proof line true (sign, verify,
// THEN the line) is provable without a Windows box. Production passes neither seam; the
// real end-to-end sign is test/build/signing/windows-e2e.test.js.
async function signWithSigntool(targets, inDir, outDir, { env = process.env, exec, logger: log = logger } = {}) {
  const runVerify = exec || ((command) => execute(command, { log: false, config: { env } }));
  const emit = (event, data) => signEvents.emit(event, data, { env });

  const { tokenRef, password, useThumbprint, signtool, timestampUrl } = resolveSigntoolEnv({ env });

  // Track which signed installers are NSIS-style .exe so we can write latest.yml
  // for them after the signing loop. .msi targets use Windows Installer's own
  // update mechanism (not electron-updater) and don't need a yml.
  const signedExes = [];

  // The PIN is typed into the Token Logon dialog on the interactive desktop.
  // Behind a lock screen it never arrives and signtool waits forever, so a
  // locked console is refused before the first call (console-lock.js).
  if (useThumbprint && password) await assertConsoleUnlocked({ env });

  for (const target of targets) {
    const rel = path.relative(inDir, target);
    const outPath = path.join(outDir, rel);
    jetpack.dir(path.dirname(outPath));

    // Copy first, sign in place at the output location (signtool modifies in-place).
    jetpack.copy(target, outPath, { overwrite: true });

    const cmd = buildSignCommand({ signtool, tokenRef, password, timestampUrl, outPath });

    log.log(`Signing ${shownFile(outPath, { env })}${useThumbprint ? ' (thumbprint mode)' : ''}...`);

    const fileBytes = (() => { try { return fs.statSync(outPath).size; } catch (_) { return null; } })();
    emit('sign-start', {
      file: path.basename(outPath),
      out_path: outPath,
      bytes: fileBytes,
      mode:  useThumbprint ? 'thumbprint' : 'pfx',
    });

    // In thumbprint mode against a SafeNet/eToken cert, signtool triggers a
    // "Token Logon" dialog. signWithRetry starts one watcher per attempt to type
    // the password into it, and stops each when that attempt ends.
    const fileStart = Date.now();
    try {
      await signWithRetry(cmd, {
        file: path.basename(outPath),
        env,
        exec,
        startUnlock: () => (useThumbprint ? startAutoUnlock({ password, logger }) : { stop: () => {} }),
      });
    } catch (e) {
      emit('sign-fail', {
        file: path.basename(outPath),
        duration_ms: Date.now() - fileStart,
        phase: 'signtool',
        error: e?.message || String(e),
      });
      throw e;
    }

    // Verify is a local check with no third party in it — one shot.
    const verifyCmd = buildVerifyCommand({ signtool, outPath });
    try {
      await runVerify(verifyCmd);
    } catch (e) {
      emit('sign-fail', {
        file: path.basename(outPath),
        duration_ms: Date.now() - fileStart,
        phase: 'verify',
        error: e?.message || String(e),
      });
      throw e;
    }
    emit('sign-done', {
      file: path.basename(outPath),
      duration_ms: Date.now() - fileStart,
    });
    // The proof line, in the mac lane's shape (hooks/notarize.js): the verify
    // above aborts the job on a failure, so this line names the check that ran
    // rather than claiming a signature nobody checked.
    log.log(`Signed and verified: signtool verify /pa accepts ${path.basename(outPath)}.`);

    if (outPath.toLowerCase().endsWith('.exe')) {
      signedExes.push({ filePath: outPath, urlName: path.basename(outPath) });
    }
  }

  // Generate latest.yml + per-exe .blockmap for the signed NSIS installers. Without
  // this, electron-updater on Windows clients has no way to discover the new release
  // (mac/linux equivalents are produced by electron-builder during their publish step,
  // but Windows is split into a post-build sign job so we have to write the yml here).
  if (signedExes.length > 0) {
    const pkg = build.getPackage('project') || {};
    const version = pkg.version;
    if (!version) {
      log.warn('Could not determine version from package.json; skipping latest.yml generation.');
    } else {
      log.log(`Generating Windows auto-updater feed (latest.yml) for ${signedExes.length} installer(s)...`);
      try {
        await writeUpdateInfo({
          signedExes,
          outDir,
          version,
          logger,
          env,
        });
      } catch (e) {
        // Don't fail the whole sign step if yml generation hits something unexpected —
        // the signed exe is still valid + uploadable. But this IS a real problem
        // because auto-updates won't work, so log loudly.
        log.error(`latest.yml generation failed: ${e.message}`);
        log.error('  Signed binary is OK but Windows auto-updater will not see this release.');
      }
    }
  }
}

// Verify-only: run signtool verify /pa against each target, report whether it's signed.
// Doesn't fail if some are unsigned — reports each.
async function verifyOnly(targets, { env = process.env } = {}) {
  const signtool = getSigntoolPath({ env });
  let signed = 0;
  let unsigned = 0;
  let errored = 0;

  for (const t of targets) {
    try {
      const out = await execute(`"${signtool}" verify /pa /v "${t}"`, { log: false, config: { env } });
      const trimmed = String(out || '').trim();
      // signtool prints things like "Successfully verified" or details about the chain.
      if (/Successfully verified/i.test(trimmed)) {
        logger.log(logger.format.green(`✓ Signed: ${t}`));
        // Pull the subject CN out for visibility.
        const cn = trimmed.match(/Issued to:\s*(.+)/i)?.[1];
        if (cn) logger.log(`  Subject: ${cn.trim()}`);
        signed += 1;
      } else {
        logger.warn(`? Unclear verify output for: ${t}`);
        logger.log(trimmed.split('\n').slice(0, 5).join('\n'));
        errored += 1;
      }
    } catch (e) {
      // signtool exits non-zero on unsigned files.
      logger.warn(`✗ Unsigned or invalid: ${t}`);
      const msg = String(e?.message || e).split('\n').slice(0, 3).join(' ');
      logger.log(`  ${msg}`);
      unsigned += 1;
    }
  }

  logger.log(`Verify summary: ${signed} signed, ${unsigned} unsigned, ${errored} unclear (of ${targets.length} total).`);
  return { signed, unsigned, errored, total: targets.length };
}

// A real PE/COFF .exe to sign when there is no build to sign: %WINDIR%\System32\where.exe
// (small, always present, and copying it is fine). One home for that choice, so the smoke
// test and the Windows-gated end-to-end suite sign the same thing.
function copySampleExe(destPath, { env = process.env } = {}) {
  const sourceExe = path.join(env.WINDIR || 'C:\\Windows', 'System32', 'where.exe');
  if (!jetpack.exists(sourceExe)) {
    throw new Error(`Could not find a sample .exe to sign at ${sourceExe}. Pass --target <path> instead.`);
  }
  jetpack.copy(sourceExe, destPath, { overwrite: true });

  return destPath;
}

// Smoke test: write a 1-byte .exe to %TEMP%, run the full self-hosted signing flow against it.
// Validates that EV token, SafeNet drivers, signtool, and the password cache are all functional
// without needing an actual @omega.js/desktop build. Cleans up after itself.
async function smokeTest({ env }) {
  const { tokenRef, useThumbprint } = resolveSigntoolEnv({ env });

  const tmp    = makeTempDir('omega-desktop-smoke-');
  const target = copySampleExe(tmp.path('desktop-smoke-test.exe'), { env });

  logger.log(`Smoke test: signing a temp copy of where.exe at ${target}`);
  logger.log(`Cert ref: ${tokenRef}${useThumbprint ? ' (thumbprint mode — SafeNet handles auth)' : ' (file mode)'}`);

  try {
    await signWithSigntool([target], path.dirname(target), path.dirname(target), { env });
    logger.log(logger.format.green('✓ Smoke test passed — EV token + signtool + password cache all working.'));
  } catch (e) {
    logger.error(`Smoke test FAILED: ${e.message}`);
    logger.log('Most common causes:');
    logger.log('  • EV token not plugged in or not detected by SafeNet');
    logger.log('  • SafeNet driver not installed');
    logger.log('  • WIN_CSC_KEY_PASSWORD wrong or token locked (check tray icon)');
    logger.log('  • signtool.exe not on PATH (Windows SDK or VS Build Tools required)');
    throw e;
  } finally {
    tmp.remove();
  }
}

// Exports for testing — the pure halves of the signer: what the command line
// looks like, which env keys feed it, and when a failure is worth retrying.
module.exports.isThumbprint           = isThumbprint;
module.exports.boxLogTarget           = boxLogTarget;
module.exports.resolveSigntoolEnv     = resolveSigntoolEnv;
module.exports.buildSignCommand       = buildSignCommand;
module.exports.buildVerifyCommand     = buildVerifyCommand;
module.exports.signWithRetry          = signWithRetry;
module.exports.isTransientSignFailure = isTransientSignFailure;
module.exports.SIGN_ATTEMPTS          = SIGN_ATTEMPTS;
module.exports.SIGN_RETRY_DELAY_MS    = SIGN_RETRY_DELAY_MS;
module.exports.SIGN_TIME_LIMIT_MS     = SIGN_TIME_LIMIT_MS;

// Exports for the Windows-gated end-to-end suite: the halves that shell out to
// signtool for real. They only run where signtool and the EV token are
// (test/build/signing/windows-e2e.test.js gates on exactly that).
module.exports.signWithSigntool       = signWithSigntool;
module.exports.verifyOnly             = verifyOnly;
module.exports.copySampleExe          = copySampleExe;
