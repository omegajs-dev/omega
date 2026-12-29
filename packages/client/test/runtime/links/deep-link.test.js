/**
 * `createDeepLink`: the one module every target hands its links to. It plays every trip of
 * devkit's one list on a road in memory, which is what a target with a road of its own,
 * a phone's included, has to give it. The desktop and the extension play the same trips on
 * their real roads. The cases after them hold the module's own words: the patterns, the
 * routes' order, what a route is handed, and what the log shows of a link.
 */
const assert = require('node:assert/strict');
const { describe, test, before } = require('../../lib/door.js');
const { LINK_TRIPS, playLinkTrip } = require('@omega.js/devkit/test/link-trips');

// Two turns: the links that wait are looked at one turn after the app is ready, and one turn
// after a route is added.
const settled = async () => {
  for (let turn = 0; turn < 2; turn += 1) await new Promise((resolve) => { setTimeout(resolve, 0); });
};

describe('deep-link', () => {
  let createDeepLink;

  before(async () => {
    ({ createDeepLink } = await import('../../../src/modules/deep-link.js'));
  });

  /**
   * An app in memory. Its config, and so its link types, is known from `start()` on, as an
   * app reads it when it starts: a link judged before that throws.
   * @param {{keep?: boolean}} [options] - Whether a link no route takes stays.
   * @returns {{deepLink: object, heard: object[], lines: string[], add: Function, start: Function, ready: Function}}
   *   `ready()` settles once the links that waited were handed out.
   */
  function appInMemory({ keep = true } = {}) {
    let config = null;
    const heard = [];
    const lines = [];
    const say = (...args) => { lines.push(args.join(' ')); };
    const deepLink = createDeepLink({
      accepts: () => ({ schemes: [config.brand.id], host: config.brand.host }),
      keep,
      logger: { log: say, info: say, warn: say, error: say, debug: say },
    });
    const start = () => { config = { brand: { id: 'acme', host: 'acme.test' } }; };

    return {
      deepLink,
      heard,
      lines,
      start,
      ready: () => { start(); deepLink.ready(); return settled(); },
      add: ({ name, on, does }) => deepLink.on(on, (ctx) => {
        heard.push({ by: name, url: ctx.url, source: ctx.source });
        if (does === 'handles') ctx.handled = true;
        if (does === 'throws') throw new Error('this route fails');
      }),
    };
  }

  const OWN = { on: 'app/own', to: 'app/own' };

  // The road in memory, as devkit's link trips take one.
  const memoryRoad = {
    link: (route) => `acme://${route}`,
    foreign: ['other-app://user/9', 'https://other.test/user/9'],
    own: OWN,
    async play({ routes, late, links }) {
      const app = appInMemory();
      const send = (moment) => links.filter(({ at }) => at === moment).forEach(({ url }) => app.deepLink.take(url, {}));
      app.deepLink.builtin(OWN.on, () => { app.heard.push({ by: 'omega' }); });
      routes.forEach(app.add);

      send('before');
      app.start();
      send('during');
      app.deepLink.ready();
      // The turn is still the same where an app's `initialize().then()` runs
      await null;
      for (const batch of late) {
        batch.forEach(app.add);
        await settled();
      }
      await settled();
      send('after');
      await settled();
      return { heard: app.heard, lines: app.lines };
    },
  };

  for (const trip of LINK_TRIPS) {
    test(trip.name, () => playLinkTrip(trip, memoryRoad));
  }

  // [pattern, link, ctx.params, or null when the pattern does not fit]
  const PATTERNS = [
    ['auth/token', 'acme://auth/token?x=1', {}],
    ['user/profile/:id', 'acme://user/profile/42', { id: '42' }],
    ['org/:slug/repo/:repo', 'acme://org/foo/repo/bar', { slug: 'foo', repo: 'bar' }],
    ['token', 'https://acme.test/token?x=1', {}],
    ['user/:id', 'https://acme.test/user/42/', { id: '42' }],
    // A testing build's site stands on a port of its own
    ['token', 'https://acme.test:4443/token', {}],
    ['auth/token/extra', 'acme://auth/token', null],
    ['user/profile/:id', 'acme://user/other/42', null],
  ];
  for (const [pattern, link, params] of PATTERNS) {
    test(`the pattern ${pattern} ${params ? 'fits' : 'does not fit'} ${link}`, async () => {
      const { deepLink, ready } = appInMemory({ keep: false });
      const seen = [];
      deepLink.on(pattern, (ctx) => { seen.push(ctx.params); });
      await ready();

      deepLink.take(link, {});

      assert.deepStrictEqual(seen, params ? [params] : []);
    });
  }

  test('dispatch() hands a route the whole link at once: its address, scheme, route, pattern, params and query, its source manual', async () => {
    const { deepLink, ready } = appInMemory();
    let ctx = null;
    deepLink.on('user/profile/:id', (given) => { ctx = { ...given }; });
    await ready();

    deepLink.dispatch('acme://user/profile/42?ref=tray');

    const { url, scheme, route, pattern, params, query, source, handled } = ctx;
    assert.deepStrictEqual({ url, scheme, route, pattern, params, query, source, handled }, {
      url: 'acme://user/profile/42?ref=tray',
      scheme: 'acme',
      route: 'user/profile/42',
      pattern: 'user/profile/:id',
      params: { id: '42' },
      query: { ref: 'tray' },
      source: 'manual',
      handled: false,
    });
  });

  test('what a road gives beside its link joins the ctx, and a link given as a function is asked once the app is ready', async () => {
    const { deepLink, ready } = appInMemory();
    const seen = [];
    let asked = 0;
    deepLink.on('user/:id', ({ url, argv, cwd }) => { seen.push({ url, argv, cwd }); });

    deepLink.take(() => { asked += 1; return 'acme://user/1'; }, { argv: ['app', 'acme://user/1'], cwd: '/home/ada' });
    assert.strictEqual(asked, 0, 'nobody asks before the app is ready');
    await ready();

    assert.deepStrictEqual(seen, [{ url: 'acme://user/1', argv: ['app', 'acme://user/1'], cwd: '/home/ada' }]);
  });

  // The links that waited are looked at a turn later, and one that comes in that turn is not ahead of them.
  test('a link that comes in the very turn the app is ready stays behind the one that waited', async () => {
    const { deepLink, heard, add, start } = appInMemory();
    add({ name: 'user', on: 'user/:id' });

    deepLink.take('acme://user/1', {});
    start();
    deepLink.ready();
    deepLink.take('acme://user/2', {});
    await settled();

    assert.deepStrictEqual(heard.map(({ url }) => url), ['acme://user/1', 'acme://user/2']);
  });

  test('a road whose start line holds no link of the app hands no route anything', async () => {
    const { deepLink, heard, add, ready } = appInMemory();
    add({ name: 'any', on: '*' });

    deepLink.take(() => null, {});
    await ready();

    assert.deepStrictEqual(heard, []);
  });

  test('routes for one link run in the order they were added, and * runs only when no other route fits', async () => {
    const { deepLink, heard, add, ready } = appInMemory();
    await ready();
    add({ name: 'any', on: '*' });
    add({ name: 'first', on: 'user/:id' });
    add({ name: 'second', on: 'user/:id' });

    deepLink.dispatch('acme://user/1');
    deepLink.dispatch('acme://nothing/here');

    assert.deepStrictEqual(heard.map(({ by }) => by), ['first', 'second', 'any']);
  });

  test('a route is taken away by off() and by the function on() answers', async () => {
    const { deepLink, ready } = appInMemory({ keep: false });
    const heard = [];
    const byOff = () => { heard.push('off'); };
    deepLink.on('user/:id', byOff);
    const stop = deepLink.on('user/:id', () => { heard.push('stop'); });
    await ready();

    deepLink.dispatch('acme://user/1');
    deepLink.off('user/:id', byOff);
    stop();
    deepLink.dispatch('acme://user/2');

    assert.deepStrictEqual(heard, ['off', 'stop']);
  });

  test('on() refuses an empty pattern and a handler that is no function', () => {
    const { deepLink } = appInMemory();

    assert.throws(() => deepLink.on('', () => {}), { message: /non-empty string/ });
    assert.throws(() => deepLink.on('x', null), { message: /must be a function/ });
  });

  test('text that is no address reaches no route, and stops no link after it', async () => {
    const { deepLink, heard, add, ready } = appInMemory();
    add({ name: 'any', on: '*' });

    deepLink.take('not a url', {});
    deepLink.take('acme://user/1', {});
    await ready();

    assert.deepStrictEqual(heard.map(({ url }) => url), ['acme://user/1']);
  });

  test('getColdStartUrl() is the first link of the app that came in before it was ready, and null when none did', async () => {
    const opened = appInMemory();
    opened.deepLink.take('acme://user/1', {});
    opened.deepLink.take('acme://user/2', {});
    await opened.ready();
    opened.deepLink.take('acme://user/3', {});

    const plain = appInMemory();
    await plain.ready();
    plain.deepLink.take('acme://user/1', {});

    assert.strictEqual(opened.deepLink.getColdStartUrl(), 'acme://user/1');
    assert.strictEqual(plain.deepLink.getColdStartUrl(), null);
  });

  // What the extension asks for: a person visits many pages that are no link to it.
  test('with keep: false a link no route takes is let go: no line in the log, and no route added later gets it', async () => {
    const { deepLink, heard, lines, add, ready } = appInMemory({ keep: false });
    await ready();
    const before = lines.length;

    deepLink.take('https://acme.test/pricing', {});
    await settled();
    const said = lines.slice(before);
    add({ name: 'late', on: 'pricing' });
    await settled();

    assert.deepStrictEqual(heard, []);
    assert.deepStrictEqual(said, []);
  });

  test('with keep: false nothing is kept of a link that came in before the app was ready and that no route takes', async () => {
    const { deepLink, heard, add, ready } = appInMemory({ keep: false });

    deepLink.take('https://acme.test/pricing?plan=premium', {});
    await ready();
    add({ name: 'late', on: 'pricing' });
    await settled();

    assert.deepStrictEqual(heard, []);
    assert.strictEqual(deepLink.getColdStartUrl(), null);
  });

  // A link can carry a token, behind its ? or its #.
  test('no line in the log holds what follows a link\'s ? or #, whether the link is handed out, waits or is dropped', async () => {
    const { deepLink, lines, add, ready } = appInMemory();
    add({ name: 'user', on: 'user/:id' });
    const links = ['acme://user/1', 'acme://waits/here', 'other-app://user/1'];
    for (const link of links) {
      deepLink.take(`${link}?token=secret-1`, {});
      deepLink.take(`${link}#token=secret-2`, {});
    }
    await ready();

    assert.deepStrictEqual(lines.filter((line) => /secret/.test(line)), []);
    assert.strictEqual(lines.some((line) => line.includes('other-app://user/1')), true, `a dropped link is named: ${lines.join('\n')}`);
  });
});
