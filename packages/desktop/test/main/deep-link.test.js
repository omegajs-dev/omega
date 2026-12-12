// Main-process tests for lib/deep-link.js: pattern matching, dispatch pipeline, built-ins, override semantics.

const { spawn } = require('child_process');
const { app } = require('electron');
const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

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

// The second-instance event a duplicate with this pid sends the holder
function forward(pid) {
  app.emit('second-instance', {}, ['/bin/app'], '/x', { argv: ['/bin/app'], cwd: '/x', pid });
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

// The next turn of the event loop, after the second-instance event's own turn
const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

// The plain fields of a handler's ctx a case reads back.
const ctxFacts = (c) => c && {
  url: c.url, scheme: c.scheme, route: c.route, pattern: c.pattern, params: c.params,
  query: c.query, source: c.source, argv: c.argv, cwd: c.cwd,
};

describe('deep-link (main)', () => {
  inApp('main', ({ test, after, steps, waitFor, thrownBy, omega }) => {
    const step = steps();
    after(() => {
      // Drop all consumer handlers we registered. Built-ins stay (they're idempotent).
      omega.deepLink._handlers = omega.deepLink._handlers.filter((h) => h.builtin);
    });

    test('initialize ran during boot', step(() => {
      return omega.deepLink._initialized;
    }), (value) => assert.strictEqual(value, true));

    test('built-in handlers are registered for auth/token, app/show, app/quit', step(() => {
      const patterns = omega.deepLink.getHandlers().map((h) => h.pattern);
      return { patterns };
    }), ({ patterns }) => {
      assert.ok(patterns.includes('auth/token'), `expected ${JSON.stringify(patterns)} to include ${JSON.stringify('auth/token')}`);
      assert.ok(patterns.includes('app/show'), `expected ${JSON.stringify(patterns)} to include ${JSON.stringify('app/show')}`);
      assert.ok(patterns.includes('app/quit'), `expected ${JSON.stringify(patterns)} to include ${JSON.stringify('app/quit')}`);
    });

    test('_parseUrl extracts scheme, route, query for a flat path', step(() => {
      const parsed = omega.deepLink._parseUrl('myapp://auth/token?token=abc&x=1');
      return { parsed };
    }), ({ parsed }) => {
      assert.strictEqual(parsed.scheme, 'myapp');
      assert.strictEqual(parsed.route, 'auth/token');
      assert.deepStrictEqual(parsed.query, { token: 'abc', x: '1' });
    });

    test('_parseUrl handles nested paths', step(() => {
      const parsed = omega.deepLink._parseUrl('myapp://user/profile/42');
      return parsed.route;
    }), (value) => assert.strictEqual(value, 'user/profile/42'));

    test('_parseUrl returns null for malformed urls', step(() => {
      return omega.deepLink._parseUrl('not a url');
    }), (value) => assert.strictEqual(value, null));

    test('_matchPattern: exact match returns empty params', step(() => {
      return omega.deepLink._matchPattern('auth/token', 'auth/token');
    }), (value) => assert.deepStrictEqual(value, {}));

    test('_matchPattern: param match returns named params', step(() => ({
      one: omega.deepLink._matchPattern('user/profile/42', 'user/profile/:id'),
      two: omega.deepLink._matchPattern('org/foo/repo/bar', 'org/:slug/repo/:repo'),
    })), ({ one, two }) => {
      assert.deepStrictEqual(one, { id: '42' });
      assert.deepStrictEqual(two, { slug: 'foo', repo: 'bar' });
    });

    test('_matchPattern: mismatched length or static segment returns null', step(() => ({
      length: omega.deepLink._matchPattern('auth/token', 'auth/token/extra'),
      segment: omega.deepLink._matchPattern('user/x/42', 'user/profile/:id'),
    })), ({ length, segment }) => {
      assert.strictEqual(length, null);
      assert.strictEqual(segment, null);
    });

    test('_matchPattern: wildcard always matches', step(() => {
      return omega.deepLink._matchPattern('anything/at/all', '*');
    }), (value) => assert.deepStrictEqual(value, {}));

    test('on() registers a handler and returns an unsubscribe fn', step(() => {
      const before = omega.deepLink.getHandlers().length;
      const off = omega.deepLink.on('test/route', () => {});
      const registered = omega.deepLink.getHandlers().length;
      off();
      return { before, registered, unsubscribed: omega.deepLink.getHandlers().length };
    }), ({ before, registered, unsubscribed }) => {
      assert.strictEqual(registered, before + 1);
      assert.strictEqual(unsubscribed, before);
    });

    test('on() validates inputs', step(() => ({
      emptyPattern: thrownBy(() => omega.deepLink.on('', () => {})),
      nullHandler: thrownBy(() => omega.deepLink.on('x', null)),
    })), ({ emptyPattern, nullHandler }) => {
      assert.match(emptyPattern, /non-empty string/);
      assert.match(nullHandler, /must be a function/);
    });

    test('dispatch() fires the matching handler with parsed ctx', step(() => {
      let received;
      const off = omega.deepLink.on('user/profile/:id', (c) => { received = ctxFacts(c); });
      omega.deepLink.dispatch('myapp://user/profile/42?ref=tray');
      off();

      return { received };
    }), ({ received }) => {
      assert.ok(received);
      assert.strictEqual(received.url, 'myapp://user/profile/42?ref=tray');
      assert.strictEqual(received.scheme, 'myapp');
      assert.strictEqual(received.route, 'user/profile/42');
      assert.strictEqual(received.pattern, 'user/profile/:id');
      assert.deepStrictEqual(received.params, { id: '42' });
      assert.deepStrictEqual(received.query, { ref: 'tray' });
      assert.strictEqual(received.source, 'manual');
    });

    test('multiple handlers for the same route fire in order', step(() => {
      const calls = [];
      const off1 = omega.deepLink.on('foo/bar', () => { calls.push('a'); });
      const off2 = omega.deepLink.on('foo/bar', () => { calls.push('b'); });
      omega.deepLink.dispatch('myapp://foo/bar');
      off1(); off2();
      return calls;
    }), (value) => assert.deepStrictEqual(value, ['a', 'b']));

    test('consumer handler runs BEFORE built-in for the same route', step(() => {
      const calls = [];
      const off = omega.deepLink.on('app/show', () => { calls.push('consumer'); });
      // Built-in for app/show calls omega.windows.show: temporarily stub to record the call.
      const origShow = omega.windows.show;
      omega.windows.show = () => { calls.push('builtin'); };

      try {
        omega.deepLink.dispatch('myapp://app/show');
        return calls;
      } finally {
        omega.windows.show = origShow;
        off();
      }
    }), (calls) => assert.deepStrictEqual(calls, ['consumer', 'builtin']));

    test('ctx.handled = true suppresses subsequent handlers (including built-ins)', step(() => {
      const calls = [];
      const off = omega.deepLink.on('app/show', (c) => {
        calls.push('consumer');
        c.handled = true;
      });
      const origShow = omega.windows.show;
      omega.windows.show = () => { calls.push('builtin'); };

      try {
        omega.deepLink.dispatch('myapp://app/show');
        return calls;
      } finally {
        omega.windows.show = origShow;
        off();
      }
    }), (calls) => assert.deepStrictEqual(calls, ['consumer']));

    test('wildcard handler runs only when no concrete handler matched', step(() => {
      const calls = [];
      const offWild     = omega.deepLink.on('*', () => { calls.push('wild'); });
      const offConcrete = omega.deepLink.on('foo/bar', () => { calls.push('concrete'); });

      // Concrete match → wildcard does NOT fire.
      omega.deepLink.dispatch('myapp://foo/bar');

      // No concrete match → wildcard fires.
      omega.deepLink.dispatch('myapp://nothing/here');

      offWild(); offConcrete();

      return calls;
    }), (value) => assert.deepStrictEqual(value, ['concrete', 'wild']));

    test('built-in app/show calls omega.windows.show with query.window', step(() => {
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
    }), ({ named, unnamed }) => {
      assert.strictEqual(named, 'settings');
      assert.strictEqual(unnamed, 'main');
    });

    test('built-in auth/token calls auth.handleToken when available', step(() => {
      let receivedToken = null;
      const origHandler = omega.auth.handleToken;
      omega.auth.handleToken = (token) => { receivedToken = token; };

      try {
        omega.deepLink.dispatch('myapp://auth/token?authToken=abc123');
        return receivedToken;
      } finally {
        omega.auth.handleToken = origHandler;
      }
    }), (receivedToken) => assert.strictEqual(receivedToken, 'abc123'));

    // MODERN shape only: ?authToken= (what the website's token page sends).
    // Older formats (?token=, ?payload=) are ignored.
    test('built-in auth/token reads ONLY ?authToken= (legacy ?token=/?payload= ignored)', step(() => {
      let called = false;
      const origHandler = omega.auth.handleToken;
      omega.auth.handleToken = () => { called = true; };

      try {
        omega.deepLink.dispatch('myapp://auth/token?token=legacy1');
        const payload = encodeURIComponent(JSON.stringify({ token: 'legacy2' }));
        omega.deepLink.dispatch(`myapp://auth/token?payload=${payload}`);
        return called;
      } finally {
        omega.auth.handleToken = origHandler;
      }
    }), (called) => assert.strictEqual(called, false));

    test('_extractUrlFromArgv finds the url in argv', step(() => {
      const argv = ['/path/to/electron', 'main.js', '--flag', 'myapp://auth/token?token=x'];
      return omega.deepLink._extractUrlFromArgv(argv);
    }), (value) => assert.strictEqual(value, 'myapp://auth/token?token=x'));

    test('_extractUrlFromArgv returns null when no scheme matches', step(() => {
      const argv = ['/path/to/electron', 'main.js', '--flag', 'https://example.com'];
      return omega.deepLink._extractUrlFromArgv(argv);
    }), (value) => assert.strictEqual(value, null));

    // A cold-start auth/token must wait for auth to boot Firebase, or the token is dropped.
    test('dispatches before markOmegaReady() are queued and drained on it', step(() => {
      const dl = omega.deepLink;
      const calls = [];
      const off = dl.on('queued/route', (c) => calls.push(c.query.v));
      const origReady = dl._omegaReady;
      try {
        dl._omegaReady = false;
        dl._handle('myapp://queued/route?v=early', 'cold-start');
        const held = { calls: [...calls], queued: dl._bootQueue.length };

        dl.markOmegaReady();
        return { held, drained: { calls, queued: dl._bootQueue.length, ready: dl._omegaReady } };
      } finally {
        dl._omegaReady = origReady;
        off();
      }
    }), ({ held, drained }) => {
      assert.deepStrictEqual(held.calls, []);            // held, not dispatched
      assert.strictEqual(held.queued, 1);
      assert.deepStrictEqual(drained.calls, ['early']);  // drained in order
      assert.strictEqual(drained.queued, 0);
      assert.strictEqual(drained.ready, true);
    });

    // Ahead of every second-instance case here; app.quit is stubbed, as the real one would end the harness.
    test('omega.quit() outside a second-instance event quits at once', step(() => {
      const realQuit = app.quit;
      const allowQuit = omega._allowQuit;
      let quits = 0;
      app.quit = () => { quits += 1; };

      try {
        omega.quit();
        return quits;
      } finally {
        app.quit = realQuit;
        omega._allowQuit = allowQuit;
      }
    }), (quits) => assert.strictEqual(quits, 1));

    // Electron re-serializes the duplicate's command line before second-instance fires
    // (switches first, values detached at the end), so the duplicate's REAL argv rides
    // along in additionalData. The event list below carries no url on purpose, so the
    // case can only pass by reading the fourth argument.
    test('second-instance reads argv/cwd from additionalData when it rides along', step(() => {
      const brandId = omega.config.brand.id;
      const url = `${brandId}://dup/launch?k=v`;
      let received;
      const off = omega.deepLink.on('dup/launch', (c) => { received = ctxFacts(c); });

      try {
        omega.protocol._electron.app.emit(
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
    }), ({ received, url }) => {
      assert.ok(received);
      assert.strictEqual(received.url, url);
      assert.strictEqual(received.route, 'dup/launch');
      assert.deepStrictEqual(received.query, { k: 'v' });
      assert.strictEqual(received.source, 'warm-start');
      assert.deepStrictEqual(received.argv, ['/bin/app', '--title', 'B', url]);
      assert.strictEqual(received.cwd, '/y');
    });

    // A duplicate that passes no additionalData object still dispatches from the event's own argv.
    test('second-instance falls back to the event argv when no additionalData rides along', step(() => {
      const brandId = omega.config.brand.id;
      const url = `${brandId}://dup/fallback?k=v`;
      let received;
      const off = omega.deepLink.on('dup/fallback', (c) => { received = ctxFacts(c); });

      try {
        omega.protocol._electron.app.emit('second-instance', {}, ['/bin/app', url], '/z');

        return { received, url };
      } finally {
        off();
      }
    }), ({ received, url }) => {
      assert.ok(received);
      assert.strictEqual(received.url, url);
      assert.deepStrictEqual(received.argv, ['/bin/app', url]);
      assert.strictEqual(received.cwd, '/z');
    });

    // The harness registers its brand listener before the framework module loads.
    test('the framework hears second-instance before a brand listener registered ahead of it', step(() => {
      const order = global.__omegaTestSecondInstanceOrder;
      const url = `${omega.config.brand.id}://dup/order`;
      const off = omega.deepLink.on('dup/order', () => { order.push('framework'); });

      try {
        order.length = 0;
        omega.protocol._electron.app.emit('second-instance', {}, ['/bin/app', url], '/x', { argv: ['/bin/app', url], cwd: '/x' });
        return [...order];
      } finally {
        off();
      }
    }), (order) => assert.deepStrictEqual(order, ['framework', 'brand']));

    // The fake schedule runs each look at once and adds up the time it was asked to wait.
    test('a held quit whose forwarded launch never exits quits anyway at the 5 s limit, logging one line', step(async () => {
      const launch = await forwardedLaunch();
      // The app door hands no captureConsole, so the warning is caught by hand and handed back.
      const realWarn = console.warn;
      const warnings = [];
      console.warn = (...args) => { warnings.push(args.join(' ')); };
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
          protocolWarnings: warnings.filter((line) => line.includes('[@omega.js/desktop:protocol]')).length,
        };
      } finally {
        console.warn = realWarn;
        await launch.end();
      }
    }), ({ quitAt, alive, protocolWarnings }) => {
      assert.strictEqual(quitAt !== null && quitAt >= 5000, true);
      assert.strictEqual(alive, true);
      assert.strictEqual(protocolWarnings, 1);
    });

    test('a quit asked while the forwarded launch is alive is held, and runs once it has exited', step(async () => {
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
    }), (heldQuits) => assert.strictEqual(heldQuits, 0));

    test('omega.relaunch() asked while the forwarded launch is alive is held the same way', step(async () => {
      const launch = await forwardedLaunch();
      return withAppCounts(['quit', 'relaunch'], async (counts) => {
        forward(launch.pid);
        await nextTurn();
        omega.relaunch();
        await nextTurn();
        const held = { ...counts };

        await launch.end();
        await waitFor(() => counts.quit === 1, { timeout: 2000 });
        return { held, relaunches: counts.relaunch };
      });
    }), ({ held, relaunches }) => {
      assert.deepStrictEqual(held, { quit: 0, relaunch: 0 });
      assert.strictEqual(relaunches, 1);
    });

    test('handler errors do not stop subsequent handlers', step(() => {
      const calls = [];
      const off1 = omega.deepLink.on('error/route', () => { throw new Error('boom'); });
      const off2 = omega.deepLink.on('error/route', () => { calls.push('after-error'); });

      // Should not throw to the caller.
      omega.deepLink.dispatch('myapp://error/route');
      off1(); off2();

      return calls;
    }), (value) => assert.deepStrictEqual(value, ['after-error']));
  });
});
