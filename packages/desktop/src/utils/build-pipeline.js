// The pipeline shared by the `build`, `package`, `publish` and `dev` verbs.
//
// The CLI verbs are canonical and the synced projectScripts are thin
// `omega <verb>` aliases, so a verb must run the pipeline ITSELF and never
// shell back to `npm run build` / `npm run publish` — that would recurse. Each
// verb declares its plan as data (env flags + ordered steps) and this runner
// executes it; `npm run gulp -- <task>` is the one safe shell-out (the consumer's
// `gulp` script is bare `gulp`, so there's no alias to recurse through).

// Libraries
const { runProgram } = require('@omega.js/devkit/start-program');

function gulpCommand(task, args = []) {
  return `npm run gulp -- ${[task, ...args].join(' ')}`;
}

// Default step implementations, required lazily so requiring a plan never loads the whole
// command surface. The local scaffold is not a step here: the gulp `defaults` task runs it.
// Nor is a certs copy: signing material is READ IN PLACE (utils/load-env.js).
const RUNNERS = {
  clean: (options) => require('../commands/clean.js')(options),
  // The credentials the brand's DECLARED formats cannot ship without (#867),
  // refused before a minute of build time. Publish declares this step; a bare
  // build does not, because a build puts nothing in front of users.
  'ship-keys': ({ env }) => require('./ship-keys.js').assertShipKeys({ env }),
  // `strict` rides the STEP: publish declares it (#891), a bare verb does not.
  'validate-certs': (options, step) => require('../commands/validate-certs.js')({ ...options, strict: step.strict === true || options.strict === true }),
  // Never `ownGroup`: `omega cdp quit` finds the command that started an app through the app's process group.
  // Publishing starts none, and a release already uploading is not cut short.
  gulp: ({ env }, step) => runProgram(gulpCommand(step.task, step.args), { finishes: step.task === 'publish', env }),
};

async function runPipeline(plan, options, runners) {
  options = { ...options, env: options?.env || process.env };
  runners = runners || RUNNERS;

  // Set on the run's env, which every child (gulp → esbuild → electron-builder) starts with.
  Object.assign(options.env, plan.env);

  for (const step of plan.steps) {
    const runner = runners[step.type];

    // Plans are authored in this package alongside the runner table — an
    // unknown type is a programmer error, never consumer input.
    if (!runner) {
      throw new Error(`Unknown pipeline step type: ${step.type}`);
    }

    await runner(options, step);
  }
}

module.exports = { runPipeline, gulpCommand, RUNNERS };
