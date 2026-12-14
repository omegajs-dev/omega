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

// Default step implementations — required lazily so requiring a plan never
// loads the whole command surface.
//
// There is no `setup` step any more (#675): the local half runs inside the gulp
// `defaults` task, which is the first step of every gulp build. There is no
// `certs` copy step either ([#891](https://github.com/Omega-JS-Stack/omega/issues/891)):
// signing material is READ IN PLACE from the signing tree, and the env load
// derives the paths to it once (utils/load-env.js).
const RUNNERS = {
  clean: (options) => require('../commands/clean.js')(options),
  // The credentials the brand's DECLARED formats cannot ship without (#867),
  // refused before a minute of build time. Publish declares this step; a bare
  // build does not, because a build puts nothing in front of users.
  'ship-keys': () => require('./ship-keys.js').assertShipKeys(),
  // `strict` rides the STEP: publish declares it (#891), a bare verb does not.
  'validate-certs': (options, step) => require('../commands/validate-certs.js')({ ...options, strict: step.strict === true || options.strict === true }),
  // Never `ownGroup`: `omega cdp quit` finds the command that started an app through the app's process group.
  // Publishing starts none, and a release already uploading is not cut short.
  gulp: (options, step) => runProgram(gulpCommand(step.task, step.args), { finishes: step.task === 'publish' }),
};

async function runPipeline(plan, options, runners) {
  options = options || {};
  runners = runners || RUNNERS;

  // Set in-process so every child (gulp → esbuild → electron-builder) inherits them.
  Object.entries(plan.env || {}).forEach(([key, value]) => {
    process.env[key] = value;
  });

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
