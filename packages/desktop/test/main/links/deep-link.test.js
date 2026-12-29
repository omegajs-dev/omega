// Main-process tests for lib/deep-link.js: omega's own routes, what a second launch hands a
// route and shows in the log, the main window a link brings up, and a quit held for a forwarded launch. The
// patterns, the order and the wait are the client's (test/runtime/links/deep-link.test.js there);
// a link into the real built app is test/boot/launch/link-launch.test.js.

const { spawn } = require('child_process');
const { app } = require('electron');
const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');
const { heldQuit } = require('../../lib/_held-quit.js');

// A real process standing in for a forwarded launch: alive until `end()`, which
// closes its stdin and resolves once it has exited.
async function forwardedLaunch() {
  const child = spawn(process.execPath, ['-e', 'process.stdin.on("end", () => process.exit(0)); process.stdin.resume();'], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    stdio: ['pipe', 'ignore', 'ignore'],
  });
  await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
  const exited = new Promise((resolve) => { child.once('exit', resolve); });
  return { pid: child.pid, alive: () => child.exitCode === null, end: () => { child.stdin.end(); return exited; } };
}

// The second-instance event of a launch with this start line and these fields beside it
function secondLaunch(argv, beside = {}) {
  app.emit('second-instance', {}, argv, '/x', { argv, cwd: '/x', ...beside });
}

// The second-instance event a duplicate with this pid sends the holder
function forward(pid) {
  secondLaunch(['/bin/app'], { pid });
}

// Swap app methods for counters for the length of `fn`: the real ones would end the harness.
async function withAppCounts(names, fn) {
  const real = Object.fromEntries(names.map((name) => [name, app[name]]));
  const counts = Object.fromEntries(names.map((name) => [name, 0]));
  names.forEach((name) => { app[name] = () => { counts[name] += 1; }; });
  try {
    return await fn(counts);
  } finally {
    names.forEach((name) => { app[name] = real[name]; });
  }
}

// Every line console[method] is given from here on, until `end()`: the app door hands no captureConsole.
function caughtLines(method) {
  const real = console[method];
  const lines = [];
  console[method] = (...args) => { lines.push(args.join(' ')); };
  return { lines, end: () => { console[method] = real; } };
}

// The next turn of the event loop, after the second-instance event's own turn
const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

// The plain fields of a handler's ctx a case reads back.
const ctxFacts = (c) => c && {
  url: c.url, scheme: c.scheme, route: c.route, pattern: c.pattern, params: c.params,
  query: c.query, source: c.source, argv: c.argv, cwd: c.cwd,
};

// How a link, or a launch with none, reaches an app that is open.
const ARRIVALS = {
  'an open-url': (url) => app.emit('open-url', { preventDefault() {} }, url),
  'a second launch with a link': (url) => secondLaunch(['/bin/app', url]),
  'a second launch without a link': () => secondLaunch(['/bin/app']),
};

describe('deep-link (main)', () => {
  inApp('main', ({ test, waitFor, omega }) => {
    test('omega\'s own app/show calls omega.windows.show with query.window', () => {
      let shownName = null;
      const orig = omega.windows.show;
      omega.windows.show = (name) => { shownName = name; };

      try {
        omega.deepLink.dispatch('myapp://app/show?window=settings');
        const named = shownName;

        shownName = null;
        omega.deepLink.dispatch('myapp://app/show');
        return { named, unnamed: shownName };
      } finally {
        omega.windows.show = orig;
      }
    }, ({ named, unnamed }) => {
      assert.strictEqual(named, 'settings');
      assert.strictEqual(unnamed, 'main');
    });

    // app.quit is stubbed, as the real one would end the harness.
    test('omega\'s own app/quit quits the app', () => {
      const allowQuit = omega._allowQuit;
      return withAppCounts(['quit'], (counts) => {
        omega.deepLink.dispatch('myapp://app/quit');
        omega._allowQuit = allowQuit;
        return { ...counts };
      });
    }, (counts) => assert.deepStrictEqual(counts, { quit: 1 }));

    // What a sign-in makes of an address is its own suite's (main/auth/sign-in.test.js).
    test('omega\'s own auth/token hands the whole address to auth.finishSignIn, once', () => {
      const handed = [];
      const { finishSignIn } = omega.auth;
      omega.auth.finishSignIn = async (url) => {
        handed.push(url);
        return false;
      };

      try {
        omega.deepLink.dispatch('myapp://auth/token?state=a-value&authToken=abc123');
        return handed;
      } finally {
        omega.auth.finishSignIn = finishSignIn;
      }
    }, (handed) => assert.deepStrictEqual(handed, ['myapp://auth/token?state=a-value&authToken=abc123']));

    // Ahead of every second-instance case here; app.quit is stubbed, as the real one would end the harness.
    test('omega.quit() outside a second-instance event quits at once', () => {
      const allowQuit = omega._allowQuit;
      return withAppCounts(['quit'], (counts) => {
        omega.quit();
        omega._allowQuit = allowQuit;
        return counts.quit;
      });
    }, (quits) => assert.strictEqual(quits, 1));

    // The person comes back from the browser, or clicks the app's icon again: the app shows itself.
    for (const [how, arrive] of Object.entries(ARRIVALS)) {
      test(`${how} brings the hidden main window up`, async () => {
        const win = await omega.windows.create('main', { show: false });
        const off = omega.deepLink.on('window/up', () => {});
        try {
          const before = win.isVisible();
          arrive(`${omega.config.brand.id}://window/up`);
          return { before, after: await waitFor(() => win.isVisible()) };
        } finally {
          off();
          win.destroy();
        }
      }, (visible) => assert.deepStrictEqual(visible, { before: false, after: true }));
    }

    // Electron re-serializes the duplicate's command line before second-instance fires
    // (switches first, values detached at the end), so the duplicate's REAL argv rides
    // along in additionalData. The event list below carries no url on purpose, so the
    // case can only pass by reading the fourth argument.
    test('second-instance reads argv/cwd from additionalData when it rides along', () => {
      const brandId = omega.config.brand.id;
      const url = `${brandId}://dup/launch?k=v`;
      let received;
      const off = omega.deepLink.on('dup/launch', (c) => { received = ctxFacts(c); });

      try {
        app.emit(
          'second-instance',
          {},
          ['/bin/app', '--title', '--message', '--allow-file-access-from-files', 'B', 'two'],
          '/x',
          { argv: ['/bin/app', '--title', 'B', url], cwd: '/y' },
        );

        return { received, url };
      } finally {
        off();
      }
    }, ({ received, url }) => {
      assert.ok(received);
      assert.strictEqual(received.url, url);
      assert.strictEqual(received.route, 'dup/launch');
      assert.deepStrictEqual(received.query, { k: 'v' });
      assert.strictEqual(received.source, 'warm-start');
      assert.deepStrictEqual(received.argv, ['/bin/app', '--title', 'B', url]);
      assert.strictEqual(received.cwd, '/y');
    });

    // A duplicate that passes no additionalData object still dispatches from the event's own argv.
    test('second-instance falls back to the event argv when no additionalData rides along', () => {
      const brandId = omega.config.brand.id;
      const url = `${brandId}://dup/fallback?k=v`;
      let received;
      const off = omega.deepLink.on('dup/fallback', (c) => { received = ctxFacts(c); });

      try {
        app.emit('second-instance', {}, ['/bin/app', url], '/z');

        return { received, url };
      } finally {
        off();
      }
    }, ({ received, url }) => {
      assert.ok(received);
      assert.strictEqual(received.url, url);
      assert.deepStrictEqual(received.argv, ['/bin/app', url]);
      assert.strictEqual(received.cwd, '/z');
    });

    // Chromium's list has the value away from its flag, so what it holds is known by the real start line alone.
    test('the line of a second launch hides a private flag\'s value in both its lists, and the route still gets the arguments whole', () => {
      const url = `${omega.config.brand.id}://dup/private`;
      const real = ['/bin/app', '--pair', 'CODE', url];
      let received = null;
      const off = omega.deepLink.on('dup/private', (c) => { received = c.argv; });
      // The harness has one config: the case names its flag on a copy, and the real section goes back
      const { startup } = omega.config;
      omega.config.startup = { ...startup, privateFlags: ['--pair'] };
      const logged = caughtLines('log');
      try {
        app.emit('second-instance', {}, ['/bin/app', '--pair', '--allow-file-access-from-files', 'CODE', url], '/x', { argv: real, cwd: '/x' });
      } finally {
        logged.end();
        omega.config.startup = startup;
        off();
      }
      const [, argv, eventArgv] = logged.lines.join('\n').match(/second-instance argv=(\[.*\]) eventArgv=(\[.*\]) cwd=/);
      return { argv: JSON.parse(argv), eventArgv: JSON.parse(eventArgv), received, url };
    }, ({ argv, eventArgv, received, url }) => {
      assert.deepStrictEqual(argv, ['/bin/app', '--pair', '***', url]);
      assert.deepStrictEqual(eventArgv, ['/bin/app', '--pair', '--allow-file-access-from-files', '***', url]);
      assert.deepStrictEqual(received, ['/bin/app', '--pair', 'CODE', url]);
    });

    // The harness registers its brand listener before the framework module loads.
    test('the framework hears second-instance before a brand listener registered ahead of it', () => {
      const order = global.__omegaTestSecondInstanceOrder;
      const url = `${omega.config.brand.id}://dup/order`;
      const off = omega.deepLink.on('dup/order', () => { order.push('framework'); });

      try {
        order.length = 0;
        secondLaunch(['/bin/app', url]);
        return [...order];
      } finally {
        off();
      }
    }, (order) => assert.deepStrictEqual(order, ['framework', 'brand']));

    // The fake schedule runs each look at once and adds up the time it was asked to wait.
    test('a held quit whose forwarded launch never exits quits anyway at the 5 s limit, logging one line', async () => {
      const launch = await forwardedLaunch();
      const warned = caughtLines('warn');
      try {
        forward(launch.pid);
        let waited = 0;
        let quitAt = null;
        const looks = [];
        omega.protocol.afterForwardedExit(() => { quitAt = waited; }, {
          schedule: (look, ms) => { looks.push({ look, ms }); },
        });
        while (quitAt === null && looks.length > 0) {
          const { look, ms } = looks.shift();
          waited += ms;
          look();
        }

        return {
          quitAt,
          alive: launch.alive(),
          protocolWarnings: warned.lines.filter((line) => line.includes('[@omega.js/desktop:protocol]')).length,
        };
      } finally {
        warned.end();
        await launch.end();
      }
    }, ({ quitAt, alive, protocolWarnings }) => {
      assert.strictEqual(quitAt !== null && quitAt >= 5000, true);
      assert.strictEqual(alive, true);
      assert.strictEqual(protocolWarnings, 1);
    });

    test('a quit asked while the forwarded launch is alive is held, and runs once it has exited', async () => {
      const launch = await forwardedLaunch();
      return withAppCounts(['quit'], async (counts) => {
        forward(launch.pid);
        await nextTurn();
        omega.quit();
        await nextTurn();
        const heldQuits = counts.quit;

        await launch.end();
        // Well under the 5 s limit, so only the launch's exit can release it.
        await waitFor(() => counts.quit === 1, { timeout: 2000 });
        return heldQuits;
      });
    }, (heldQuits) => assert.strictEqual(heldQuits, 0));

    test('omega.relaunch() asked while the forwarded launch is alive is held the same way', async () => {
      const launch = await forwardedLaunch();
      forward(launch.pid);
      await nextTurn();
      return heldQuit(omega, () => omega.relaunch(), async (ends, starts) => {
        await nextTurn();
        const held = { isQuitting: omega._isQuitting, starts: starts.length };

        await launch.end();
        await waitFor(() => ends.length > 0, { timeout: 2000 });
        return { held, starts: starts.length };
      });
    }, ({ held, starts }) => {
      assert.deepStrictEqual(held, { isQuitting: false, starts: 0 });
      assert.strictEqual(starts, 1);
    });

    // Windows and Linux put the link that starts the app on its start line, which the next start would open again.
    for (const [road, relaunch] of Object.entries({
      'omega.relaunch()': () => omega.relaunch(),
      'the menu\'s Relaunch': () => omega.menu.find('main/relaunch').click(),
    })) {
      test(`${road} starts the app again with its start line, but for the app's own links`, async () => {
        // A process has one start line: the case has its own there until the app is gone, and the real one goes back
        const { argv } = process;
        process.argv = ['/bin/app', '.', '--flag', `${omega.config.brand.id}://user/9`, 'https://other.test/user/9'];
        try {
          return await heldQuit(omega, relaunch, async (ends, starts) => {
            await waitFor(() => ends.length > 0);
            return starts;
          });
        } finally {
          process.argv = argv;
        }
      }, (starts) => assert.deepStrictEqual(starts, [{ args: ['.', '--flag', 'https://other.test/user/9'] }]));
    }
  });
});
