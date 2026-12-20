// Libraries
const build = require('../build.js');
const logger = build.logger('main');
const argv = build.getArguments();
const { series, parallel } = require('gulp');
const path = require('path');
const glob = require('glob').globSync;

// Load package
const package = build.getPackage('main');
const project = build.getPackage('project');
const projectRoot = build.getRootPath('project');

// Resolve the .env cascade from the project root (shell > target > brand > company).
// `target` keeps the shared levels to the extension's keys and delivers the
// `deliverAs` renames; gulp can run outside the CLI (`npx gulp build`), so it asks here too.
require('@omega.js/config').loadEnv(projectRoot, { target: 'extension' });

// Tee all stdout/stderr to <projectRoot>/logs/<dev|build>.log for easy `tail -f` / grep / Claude
// inspection — captures gulp task output, bundle/serve output, console.log calls, the works.
// build.log for production builds (OMEGA_BUILD_MODE=true), dev.log for `npm start`.
// Disable via OMEGA_LOG_FILE=false. Override path via OMEGA_LOG_FILE=<path>.
const attachLogFile = require('../utils/attach-log-file.js');
const logFileEnv = process.env.OMEGA_LOG_FILE;
if (logFileEnv !== 'false' && logFileEnv !== '0') {
  const defaultName = build.isBuildMode() ? 'build.log' : 'dev.log';
  const logPath = (logFileEnv && logFileEnv !== 'true') ? logFileEnv : path.join(projectRoot, 'logs', defaultName);
  attachLogFile(logPath);
  logger.log(`Logs tee'd to ${logPath}`);
}

// Log
logger.log('Starting...', argv);

// Load tasks
const tasks = glob('*.js', { cwd: `${__dirname}/tasks` });

// Init global
global.tasks = {};
global.websocket = null;

// Load tasks
tasks.forEach((file) => {
  const name = file.replace('.js', '');

  // Log
  logger.log('Loading task:', name);

  // Export task
  exports[name] = require(path.join(__dirname, 'tasks', file));
});

// Set global variable to access tasks in other files
global.tasks = exports;

// Define build process
exports.build = series(
  // exports.setup,
  // exports.clean,
  // exports.themes,
  exports.defaults,
  exports.distribute,
  exports.translate,
  parallel(exports.sass, exports.bundle, exports.icons, exports.fontawesome, exports.html),
  exports.package,
  exports.audit,
  exports.publish,
);

// Compose task scheduler
exports.default = series(
  // exports.setup,
  // exports.clean,
  exports.serve,
  exports.build,
  // exports.developmentRebuild,
  // exports.watcher,
);
