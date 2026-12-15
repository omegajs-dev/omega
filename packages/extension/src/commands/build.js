// Libraries
const { runProgram } = require('@omega.js/devkit/start-program');
const build = require('../build.js');
const logger = build.logger('build');
const { ensureTarget } = require('./lib/ensure-target.js');

// The consumer's `build` script is `omega build`, so this verb must never shell
// back to it: that would recurse. `npm run gulp -- <task>` is the safe way out,
// since the consumer's `gulp` script is bare `gulp`. The gulp `build` series
// cleans nothing, so the verb owns that step too.
function plan(options = {}) {
  return {
    env: { OMEGA_BUILD_MODE: 'true' },
    steps: [
      { type: 'clean' },
      // `--cached-only` rides to the gulp lane, whose translate task reads it
      { type: 'gulp', task: 'build', args: options.cachedOnly ? ['--cached-only'] : [] },
    ],
  };
}

function gulpCommand(task, args = []) {
  return `npm run gulp -- ${[task, ...args].join(' ')}`;
}

// Step implementations — the seam runPlan takes as an argument, so a test can
// record the order without running a real gulp build.
const RUNNERS = {
  clean: (options) => require('./clean.js')(options),
  gulp: (options, step) => runProgram(gulpCommand(step.task, step.args), { env: options.env }),
};

/**
 * Run a plan's steps in order.
 * @param {{env?: object, steps: object[]}} plan - The plan; its `env` is written into the run's.
 * @param {object} [options] - The verb's, handed to every step.
 * @param {object} [options.env] - The environment of the run (default: process.env).
 * @param {object} [runners] - Step implementations (tests).
 */
async function runPlan(plan, options, runners) {
  const env = options?.env || process.env;
  options = { ...options, env };
  runners = runners || RUNNERS;

  // Set in place so every child (gulp → esbuild → the packager) inherits them.
  Object.assign(env, plan.env);

  for (const step of plan.steps) {
    const runner = runners[step.type];

    // The plan is authored in this file alongside the runner table — an unknown
    // step type is a programmer error, never consumer input.
    if (!runner) {
      throw new Error(`Unknown pipeline step type: ${step.type}`);
    }

    await runner(options, step);
  }
}

module.exports = async function (options = {}) {
  // Log
  logger.log('Running production build...');

  // The local scaffold BEFORE the pipeline (#675): the gulp `defaults` task
  // ensures too, but gulp itself is one of the peer deps the ensure installs,
  // so a fresh consumer outside any node_modules hoist never reaches it.
  await ensureTarget({ log: (line) => logger.log(line), warn: (line) => logger.warn(line), env: options.env });

  await runPlan(plan(options), options);
};

module.exports.plan = plan;
module.exports.runPlan = runPlan;
module.exports.gulpCommand = gulpCommand;
module.exports.RUNNERS = RUNNERS;
