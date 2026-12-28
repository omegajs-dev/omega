// `npx omega launch [app-path] [--args="--foo=bar --baz"]`: open a packaged
// Electron app with ELECTRON_RUN_AS_NODE stripped. With no path it finds the app
// under release/<platform>-<arch>/.
//
// A plain `open MyApp.app` from a shell that inherited that variable (VS Code's
// extension host sets it) runs the app as plain Node: no window, exit code 0, no
// error. `--args` is quoted so the CLI parse does not eat the app's own flags.

const path     = require('path');
const fs       = require('fs');
const jetpack  = require('fs-jetpack');
const { spawn } = require('child_process');
const { shownPath, shownFile } = require('@omega.js/devkit/typed-path');
const { shownArgv } = require('../utils/shown-argv.js');

const build = require('../build.js');
const logger  = build.logger('launch');

module.exports = async function (options) {
  options = options || {};
  options._ = options._ || [];
  const { env = process.env } = options;

  // `omega launch ./foo.app` parses to options._ = ['launch', './foo.app'].
  let appPath = options._[1] ? path.resolve(process.cwd(), options._[1]) : null;
  if (!appPath) {
    appPath = autoDiscoverApp();
    if (!appPath) {
      throw new Error(`No app path supplied and could not auto-discover a packaged app. Tried ${shownPath('release', { env })}/<platform>-<arch>/. Pass an explicit path: \`npx omega launch ${shownPath('release', { env })}/...\``);
    }
    logger.log(`auto-discovered: ${shownFile(appPath, { env })}`);
  }

  if (!jetpack.exists(appPath)) {
    throw new Error(`App not found: ${appPath}`);
  }

  // Strip ELECTRON_RUN_AS_NODE from the env we hand to the child. (The CLI entry already
  // strips it from this process — we strip again at spawn time as defense-in-depth in case
  // some intermediate code re-set it.)
  const childEnv = { ...env };
  delete childEnv.ELECTRON_RUN_AS_NODE;

  // Forward extra argv to the app via `--args`. The parse puts every unmatched
  // token in options._; everything after the app path goes through.
  const extraArgs = options._.slice(2);
  // Also accept --args as an explicit array/string.
  if (typeof options.args === 'string') extraArgs.push(...options.args.split(/\s+/).filter(Boolean));
  else if (Array.isArray(options.args)) extraArgs.push(...options.args);

  // Only arguments need the config, which names the private ones: a launch without any reads none
  const shownArgs = extraArgs.length ? ` ${shownArgv(extraArgs, build.getConfig({ env }))}` : '';

  const platform = process.platform;
  let cmd;
  let args;
  let logHint;

  if (platform === 'darwin' && appPath.endsWith('.app')) {
    // macOS .app — use `open -n` (new instance, LaunchServices-aware so dock-click
    // routes to this instance for activate events). Pass extra argv via --args.
    cmd = 'open';
    args = ['-n', appPath, ...(extraArgs.length ? ['--args', ...extraArgs] : [])];
    logHint = `open -n ${shellEscape(appPath)}${shownArgs && ` --args${shownArgs}`}`;
  } else {
    // Direct binary launch — Windows .exe, Linux binary, or running the .app's MacOS
    // binary directly (rare, a way past LaunchServices for diagnosis).
    cmd = appPath;
    if (platform === 'darwin' && appPath.endsWith('.app')) {
      cmd = path.join(appPath, 'Contents', 'MacOS', path.basename(appPath, '.app'));
    }
    args = extraArgs;
    logHint = `${shellEscape(cmd)}${shownArgs}`;
  }

  logger.log(`launching with clean env (ELECTRON_RUN_AS_NODE stripped)...`);
  logger.log(`  ${logHint}`);

  // Detached so the launched app outlives the mgr process. Inherit stdio so any
  // immediate-exit error (e.g. a crash in main.bundle.js) shows up in the user's
  // terminal — defeats the whole "silent exit" symptom we're trying to make easy
  // to debug.
  const child = spawn(cmd, args, {
    env:      childEnv,
    detached: true,
    stdio:    'inherit',
  });
  // A start that fails still ends the command, without the arguments Node lists on its error,
  // a private value too: the line above has them as a log may
  child.once('error', (error) => {
    delete error.spawnargs;
    throw error;
  });
  child.unref();

  // Give the child ~500ms to print any immediate failure before we return.
  await new Promise((resolve) => setTimeout(resolve, 500));

  logger.log('launched.');
};

// electron-builder's own output-dir words, keyed by OMEGA's. This is the
// ONE place the release dir's spelling is translated: `release/win-<arch>` is
// electron-builder's name for the directory, not a platform OMEGA calls `win`.
const RELEASE_DIRS = { mac: 'mac', windows: 'win', linux: 'linux' };

// Auto-discover a packaged app under release/<platform>-<arch>/ — matches the output
// directory of `mgr package:quick` for the host platform/arch.
function autoDiscoverApp() {
  const projectRoot = process.cwd();
  const platform    = RELEASE_DIRS[require('../utils/platform.js').desktopPlatform()] || 'linux';
  const arch        = process.arch;
  const releaseDir  = path.join(projectRoot, 'release', `${platform}-${arch}`);

  if (!jetpack.exists(releaseDir)) return null;

  // mac: look for *.app
  if (platform === 'mac') {
    const apps = jetpack.find(releaseDir, { matching: '*.app', recursive: false, files: false, directories: true });
    if (apps.length > 0) return apps[0];
  }
  // win: look for *.exe at the root (electron-builder --dir output is `win-unpacked/<App>.exe`)
  if (platform === 'win') {
    const exes = jetpack.find(releaseDir, { matching: '*.exe', recursive: false, files: true });
    if (exes.length > 0) return exes[0];
  }
  // linux: look for the binary (no extension) inside linux-unpacked/
  if (platform === 'linux') {
    const dirs = jetpack.list(releaseDir) || [];
    for (const d of dirs) {
      const full = path.join(releaseDir, d);
      if (jetpack.exists(full) === 'dir') return full;
    }
  }

  return null;
}

// Minimal shell-escape for log readability. Not used for actual exec (spawn args bypass shell).
function shellEscape(s) {
  if (!/[\s'"\\$]/.test(s)) return s;
  return `"${s.replace(/(["\\$])/g, '\\$1')}"`;
}
