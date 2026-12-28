/**
 * linkApp(t, steps, options): the run's built fixture app as a person launches it, with the
 * link steps of _link-steps.js, which its own switch has it load, on a data folder of the
 * case's own. The suite reads what the app tells on stdout and launches it again beside itself.
 * `openUrlRoad` and `launchRoad` are the desktop's two roads for devkit's link trips.
 */

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { start, mkTmp, SPAWN_TIMEOUT } = require('@omega.js/desktop/test');
const { CLASSIC_PORTS } = require('../../dist/vendor/config/ports.js');
const { readRunFacts } = require('../../dist/vendor/devkit/test/run-facts.js');
const { missingApp } = require('../../dist/vendor/devkit/test/missing-app.js');
const { appEnv, electronArgs } = require('../../dist/test/runners/app-child.js');

// The bundled fixture's `brand.id`, its one link type unless a case names more.
const BRAND_ID = 'desktop-fixture';

// What the app loads, by its path: no copy of the fixture app holds it
const STEPS_FILE = path.join(__dirname, '_link-steps.js');

// What starts each line the app tells: `LINE` in _link-steps.js
const LINE = '__OMEGA_LINKS__';

/**
 * Launch the app.
 * @param {object} t - The case: its end ends every launch of the app.
 * @param {{file?: string, routes?: object[], late?: object[][], sends?: object, holds?: number, protocols?: object[], signIn?: {press?: boolean},
 *   session?: {file: string, cloud: object, token?: string, signsOut?: boolean}}} steps - What _link-steps.js, or the suite's own `file`, reads, each left out as none.
 * @param {{argv?: string[], windowless?: boolean, closed?: object}} [options] - What its start line holds after the app;
 *   whether it opens no window (the default) or makes its main window, hidden; the app of an earlier call that was closed.
 * @returns {{reached: Function, again: Function, close: Function, heard: Function, logged: Function, shown: Function, profile: string}}
 *   `reached(moment, count)` waits until the app told that moment so many times and answers the last; `again(args)` is a
 *   second launch, run to its end, and `close()` quits the app; `heard()` is each route that ran, `logged()` the lines of
 *   its runtime.log, which holds each once, and `shown()` those of the terminal, where the app's own come twice.
 */
function linkApp(t, { sends, ...steps }, { argv = [], windowless = true, closed = null } = {}) {
  const { boot } = readRunFacts();
  if (boot.error) throw new Error(boot.error);
  if (boot.skip) throw missingApp(boot.skip);

  // Inside the scratch folder, since a testing boot keeps its data in ` (Testing)` beside it.
  const profile = closed?.profile ?? path.join(mkTmp('link-app-'), 'profile');
  const runs = [];
  const launch = (args, vars) => {
    const env = appEnv({ OMEGA_TEST_HEADLESS: '1', NODE_ENV: 'test', OMEGA_TEST_FIXTURE_WINDOWLESS: windowless ? '1' : '0', ...vars });
    const run = start(boot.bin, [...electronArgs(boot.appRoot, { env, profile }), ...args], { cwd: boot.projectRoot, env, timeout: SPAWN_TIMEOUT * 2 });
    t.after(() => run.end('SIGKILL'));
    runs.push(run);
    return run;
  };

  const app = launch(argv, {
    OMEGA_TEST_FIXTURE_LINKS: JSON.stringify({
      file: STEPS_FILE, routes: [], late: [], holds: 0, ...steps, sends: { before: [], during: [], after: [], ...sends },
    }),
    ...(closed && { OMEGA_TEST_KEEP_USERDATA: '1' }),
    // Where a sign-in finds the website: a page of it is named, and none is opened
    ...(steps.signIn && { OMEGA_WEBSITE_PORT: String(CLASSIC_PORTS.website) }),
  });
  // The data folder holds the running app's lock, and a testing boot wipes it unless told.
  const again = (args) => launch(args, { OMEGA_TEST_KEEP_USERDATA: '1' }).done;

  // The last line of the stream may still be on its way, so it is left out until its end came.
  const told = () => app.stdout().split('\n').slice(0, -1).filter((line) => line.startsWith(LINE)).map((line) => JSON.parse(line.slice(LINE.length)));

  return {
    profile,
    again,
    async close() {
      await again([`${BRAND_ID}://app/quit`]);
      await app.done;
    },
    // Every suite file holds the app one at a time, so the file is this app's and its second launches'
    logged: () => fs.readFileSync(path.join(boot.projectRoot, 'logs', 'runtime.log'), 'utf8').split('\n'),
    // Each launch's, without what the steps tell: that is the suite's own, and holds a link whole
    shown: () => runs.flatMap((run) => [run.stdout(), run.stderr()]).flatMap((text) => text.split('\n')).filter((line) => !line.startsWith(LINE)),
    heard: () => told().filter((event) => event.heard).map((event) => event.heard),
    async reached(moment, count = 1) {
      const passed = () => told().filter((event) => event.moment === moment);
      await t.waitFor(() => assert.ok(passed().length >= count, `the app never reached "${moment}" (${count}):\n${app.output().slice(-2000)}`), { timeout: SPAWN_TIMEOUT });
      return passed().at(-1);
    },
  };
}

// The addresses both roads share, as devkit's link trips take them.
const addresses = {
  link: (route) => `${BRAND_ID}://${route}`,
  foreign: ['other-app://user/9', 'https://other.test/user/9'],
  own: { on: 'auth/token', to: 'auth/token?authToken=a-token' },
};

// The links of one moment, in the order the trip sends them.
const at = (links, moment) => links.filter((link) => link.at === moment).map((link) => link.url);

/**
 * macOS's road: Electron's `open-url`, sent through its own `app` at each moment.
 * @param {object} t - The case.
 * @returns {object} The road, as `playLinkTrip` takes it.
 */
function openUrlRoad(t) {
  return {
    ...addresses,
    async play({ routes, late, links }) {
      const app = linkApp(t, {
        routes, late, sends: { before: at(links, 'before'), during: at(links, 'during'), after: at(links, 'after') },
      });
      await app.reached('started');
      return { heard: app.heard(), lines: app.logged(), shown: app.shown() };
    },
  };
}

/**
 * The road of Windows and Linux, played by real launches: the app's own start line, then a
 * second launch while the first one starts, then one once it has started.
 * @param {object} t - The case.
 * @returns {object} The road, as `playLinkTrip` takes it.
 */
function launchRoad(t) {
  return {
    ...addresses,
    async play({ routes, late, links }) {
      const during = at(links, 'during');
      const app = linkApp(t, { routes, late, holds: during.length }, { argv: at(links, 'before') });
      let launches = 0;
      const send = async (url) => {
        await app.again([url]);
        launches += 1;
        await app.reached('second launch', launches);
      };

      if (during.length > 0) await app.reached('held');
      for (const url of during) await send(url);
      await app.reached('started');
      for (const url of at(links, 'after')) await send(url);
      return { heard: app.heard(), lines: app.logged(), shown: app.shown() };
    },
  };
}

module.exports = { linkApp, openUrlRoad, launchRoad, BRAND_ID };
