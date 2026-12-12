// The runner suites' one scratch home and Startup folder. runner.js freezes both
// when it is first REQUIRED, so each runner suite requires this file before
// runner.js. Each suite file runs in its own process, with its own scratch home.
// `OMEGA_ENVIRONMENT=testing` arms the production refusal in utils/runner-env.js.

const path = require('path');
const fs   = require('fs');
const { PACKAGE_ROOT } = require('../../utils/package-root.js');

// <packages/desktop>/.temp/runner-<kind>-<pid>: fresh per run, never a real home.
const SCRATCH_HOME        = path.join(PACKAGE_ROOT, '.temp', `runner-home-${process.pid}`);
const SCRATCH_STARTUP_DIR = path.join(PACKAGE_ROOT, '.temp', `runner-startup-${process.pid}`);

process.env.OMEGA_RUNNER_HOME = SCRATCH_HOME;
process.env.OMEGA_RUNNER_STARTUP_DIR = SCRATCH_STARTUP_DIR;
process.env.OMEGA_ENVIRONMENT = 'testing';
const SCRATCH_DIRS = [SCRATCH_HOME, SCRATCH_STARTUP_DIR];
SCRATCH_DIRS.forEach((dir) => { fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true }); });
process.on('exit', () => SCRATCH_DIRS.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

// A box .env with every key the runner's config walk requires, filled.
const FILLED = { GH_TOKEN: 'ghp_from_the_box', WIN_EV_TOKEN_PATH: 'a'.repeat(40), WIN_CSC_KEY_PASSWORD: '1234', SIGNTOOL_PATH: 'C:/sdk/signtool.exe' };

module.exports = { SCRATCH_HOME, SCRATCH_STARTUP_DIR, FILLED };
