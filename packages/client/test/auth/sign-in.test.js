/**
 * `createSignIn`: the one library every app starts a sign-in with, waits on it and finishes it. It
 * plays every trip of devkit's one list on a target written here, two adapters and a store in memory,
 * which is all a target of its own, a phone's included, has to give it. The desktop and the extension
 * play the same trips on their real roads. The cases after them hold the library's own words.
 */
const assert = require('node:assert/strict');
const { describe, test, before, captureConsole } = require('../lib/door.js');
const { SIGN_IN_TRIPS, playTrip, answerOf, valueOf, REFUSED_TOKEN } = require('@omega.js/devkit/test/sign-in-trips');

const NOW = Date.UTC(2030, 0, 1, 12);
const MINUTE = 60 * 1000;
const REFUSAL = 'the token is not valid';

// The two ways an answer reaches a target: a link of its own, or the address of /token itself, which
// it watches. Between them they hold a store that answers at once and one that answers later, and a
// site at the root of its host and one under a path.
const TARGETS = {
  'a target its answer comes back to by a link of its own': {
    site: 'https://acme.test',
    comesTo: 'acme://auth/token',
    returnUrl: () => 'acme://auth/token',
    later: (answer) => answer(),
  },
  'a target whose answer stays on /token': {
    site: 'https://owner.github.io/acme',
    comesTo: 'https://owner.github.io/acme/token',
    later: async (answer) => answer(),
  },
};
const [BY_LINK] = Object.values(TARGETS);

describe('sign-in', () => {
  let createSignIn;

  before(async () => {
    ({ createSignIn } = await import('../../src/modules/sign-in.js'));
  });

  /**
   * A target in memory, on a clock of the case's own.
   * @param {object} t - The case.
   * @param {object} [target] - One of TARGETS.
   * @returns {object} `signIn`, the library built on it, and `app`, the target as `playTrip` takes it; `opened`,
   *   `tokens`, `told` and `lines`, what each adapter and the log were handed; `kept`, what the store holds;
   *   `browser.fails`, set to have no page open.
   */
  function targetInMemory(t, { site, comesTo, returnUrl, later } = BY_LINK) {
    const [opened, tokens, told, kept] = [[], [], [], new Map()];
    const browser = { fails: false };
    const lines = captureConsole(t, ['log', 'info', 'warn', 'error', 'debug']);
    t.mock.timers.enable({ apis: ['Date'], now: NOW });

    // An app that starts again builds its library anew, on the store it had
    const build = () => createSignIn({
      site: () => site,
      open: async (url) => {
        if (browser.fails) throw new Error('no browser opens');
        opened.push({ url, kept: structuredClone(kept.get('signIn')) });
      },
      ...(returnUrl && { returnUrl }),
      store: {
        get: (key) => later(() => structuredClone(kept.get(key))),
        set: (key, value) => later(() => { kept.set(key, structuredClone(value)); }),
      },
      signIn: async (token) => {
        if (token === REFUSED_TOKEN) throw new Error(REFUSAL);
        tokens.push(token);
      },
      waits: (value) => { told.push(value); },
    });
    const target = { signIn: build(), browser, opened, tokens, told, kept, lines };

    target.app = {
      site,
      comesTo,
      refusal: REFUSAL,
      async press({ ago = 0 } = {}) {
        t.mock.timers.setTime(NOW - ago);
        const address = await target.signIn.start();
        t.mock.timers.setTime(NOW);
        return address;
      },
      bring: (address) => target.signIn.finish(address),
      restart: () => { target.signIn = build(); },
      signOut: () => target.signIn.cancel(),
      signedIn: () => tokens,
      lines: () => lines,
    };
    return target;
  }

  for (const [which, target] of Object.entries(TARGETS)) {
    describe(which, () => {
      for (const trip of SIGN_IN_TRIPS) {
        test(trip.name, (t) => playTrip(trip, targetInMemory(t, target).app));
      }
    });
  }

  // A page that opens can bring its answer back before `open` has settled.
  test('start() keeps { state, expires } under `signIn` before the page opens, and answers the address it opened', async (t) => {
    const { signIn, opened } = targetInMemory(t);

    const address = await signIn.start();

    const [{ url, kept }] = opened;
    assert.strictEqual(address, url);
    assert.deepStrictEqual(Object.keys(kept).sort(), ['expires', 'state']);
    assert.strictEqual(kept.state, valueOf(address));
  });

  // Nobody can finish on a page that is not there.
  test('start() rejects when no page opens, and nothing waits then', async (t) => {
    const { signIn, browser, told } = targetInMemory(t);
    browser.fails = true;

    await assert.rejects(signIn.start(), /no browser opens/);

    assert.deepStrictEqual({ waiting: await signIn.waiting(), told }, { waiting: false, told: [true, false] });
  });

  test('a second press that opens no page leaves the first page\'s sign-in waiting', async (t) => {
    const { signIn, browser, tokens } = targetInMemory(t);
    const first = await signIn.start();
    browser.fails = true;

    await assert.rejects(signIn.start(), /no browser opens/);
    await signIn.finish(answerOf(first, { token: 'token-1' }));

    assert.deepStrictEqual(tokens, ['token-1']);
  });

  // A sign-out runs on while the person presses "Sign in", which is a new sign-in.
  test('cancel() ends the sign-in that waited when it was called, never one started after it', async (t) => {
    const { signIn, tokens } = targetInMemory(t);
    const before = await signIn.start();

    const cancelled = signIn.cancel();
    const after = await signIn.start();
    await cancelled;

    assert.strictEqual(await signIn.finish(answerOf(before, { token: 'token-1' })), false);
    assert.strictEqual(await signIn.finish(answerOf(after, { token: 'token-2' })), true);
    assert.deepStrictEqual(tokens, ['token-2']);
  });

  // A browser can tell of one page twice, and the store answers both before either has forgotten the value.
  test('the same answer brought twice at one moment signs in once', async (t) => {
    const { signIn, tokens } = targetInMemory(t);
    const answer = answerOf(await signIn.start(), { token: 'token-1' });

    const answers = await Promise.all([signIn.finish(answer), signIn.finish(answer)]);

    assert.deepStrictEqual(tokens, ['token-1']);
    assert.deepStrictEqual(answers.sort(), [false, true]);
  });

  test('an address with no `authToken` is no answer: it signs nobody in, and the sign-in goes on waiting', async (t) => {
    const { signIn, tokens } = targetInMemory(t);
    const address = await signIn.start();

    const noAnswers = [answerOf(address), `${answerOf(address)}&token=token-1`, BY_LINK.comesTo, 'no address at all'];
    for (const none of noAnswers) assert.strictEqual(await signIn.finish(none), false, none);

    assert.deepStrictEqual(tokens, []);
    assert.strictEqual(await signIn.finish(answerOf(address, { token: 'token-2' })), true);
  });

  test('finish() answers false, and never throws, for a value it does not wait for and for a token Firebase refuses', async (t) => {
    const { signIn } = targetInMemory(t);
    const address = await signIn.start();

    assert.strictEqual(await signIn.finish(answerOf(address, { token: 'token-1', state: 'another-value' })), false);
    assert.strictEqual(await signIn.finish(answerOf(address, { token: REFUSED_TOKEN })), false);
  });

  // What ends a wait, by what the app does after `start()`.
  const ENDS = {
    'its answer': ({ signIn }, address) => signIn.finish(answerOf(address, { token: 'token-1' })),
    'cancel()': ({ signIn }) => signIn.cancel(),
  };
  for (const [what, end] of Object.entries(ENDS)) {
    test(`waiting() holds from start() until ${what}, and \`waits\` is told both`, async (t) => {
      const target = targetInMemory(t);
      assert.strictEqual(await target.signIn.waiting(), false, 'nothing was started');

      const address = await target.signIn.start();
      const started = { waiting: await target.signIn.waiting(), told: target.told.at(-1) };
      await end(target, address);

      assert.deepStrictEqual(started, { waiting: true, told: true });
      assert.deepStrictEqual({ waiting: await target.signIn.waiting(), told: target.told.at(-1) }, { waiting: false, told: false });
    });
  }

  test('waiting() holds for the hour a sign-in can be answered, and no longer', async (t) => {
    const { signIn } = targetInMemory(t);
    await signIn.start();

    const seen = [];
    for (const minutes of [59, 61]) {
      t.mock.timers.setTime(NOW + minutes * MINUTE);
      seen.push(await signIn.waiting());
    }

    assert.deepStrictEqual(seen, [true, false]);
  });

  test('"Sign in" pressed again gives the sign-in that waits a whole hour more', async (t) => {
    const { signIn, tokens } = targetInMemory(t);
    const first = await signIn.start();

    t.mock.timers.setTime(NOW + 50 * MINUTE);
    await signIn.start();
    t.mock.timers.setTime(NOW + 100 * MINUTE);
    await signIn.finish(answerOf(first, { token: 'token-1' }));

    assert.deepStrictEqual(tokens, ['token-1']);
  });
});
