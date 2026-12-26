/**
 * sign-in-trips: the trips a sign-in makes out of an app and back, one list for every target, and
 * `playTrip(trip, app)`, which plays one and checks who was signed in and what the log shows. `app`:
 *   site, comesTo   where the brand's website stands, and the address an answer comes to
 *   press({ ago })  press "Sign in", `ago` ms before now, and answer the address that opened
 *   bring(address)  bring an address in; it settles once the app has judged it
 *   restart()       stop the app and start it again, `signOut()` a person's own sign-out in it
 *   signedIn()      the token of each sign-in Firebase took, in order; `lines()` what the app logged
 *   refusal         what Firebase says to REFUSED_TOKEN, as the log has it
 * `answerOf` is the website's half, the address its /token page sends a person back to.
 */

const assert = require('node:assert/strict');

const MINUTE = 60 * 1000;

// A token that each target's stand-in for Firebase refuses.
const REFUSED_TOKEN = 'a-refused-token';

// What an app says while a sign-in waits and nobody is signed in.
const WAITING_LINE = 'You\'re not signed in yet. Finish on the website, or press Sign in again.';

/**
 * The trips. Their steps: `press` opens a page and names it, `minutesAgo` before now; `answer` is what
 * comes back from the page of that name with `token`, `state` in place of its value or null for none;
 * `unasked` is a token on an address nobody asked for; `says` is what the log then tells of it.
 * `signedIn` is every token that signs somebody in; `opens` checks the address of the page as well.
 */
const SIGN_IN_TRIPS = [
  {
    name: 'the answer of a sign-in the app started signs it in once, with that answer\'s token',
    steps: [{ press: 'page' }, { answer: 'page', token: 'token-1' }],
    signedIn: ['token-1'],
  },
  {
    name: 'an address with a token signs nobody in where the app started nothing, and the log says so',
    steps: [{ unasked: 'token-1', says: /\bsign-?in\b/i }],
    signedIn: [],
  },
  {
    name: 'an answer with another value or with none signs nobody in, and the real one after them does',
    steps: [
      { press: 'page' },
      { answer: 'page', token: 'token-1', state: 'another-value' },
      { answer: 'page', token: 'token-2', state: null },
      { answer: 'page', token: 'token-3' },
    ],
    signedIn: ['token-3'],
  },
  {
    name: 'an answer that was taken signs nobody in again, not even while the next sign-in waits',
    steps: [
      { press: 'first' },
      { answer: 'first', token: 'token-1' },
      { answer: 'first', token: 'token-1' },
      { press: 'second' },
      { answer: 'first', token: 'token-1' },
      { answer: 'second', token: 'token-2' },
    ],
    signedIn: ['token-1', 'token-2'],
  },
  {
    name: 'the answer of a sign-in started 59 minutes ago signs in',
    steps: [{ press: 'page', minutesAgo: 59 }, { answer: 'page', token: 'token-1' }],
    signedIn: ['token-1'],
  },
  {
    name: 'the answer of a sign-in started 61 minutes ago signs nobody in, not even while the next one waits',
    steps: [
      { press: 'late', minutesAgo: 61 },
      { answer: 'late', token: 'token-1' },
      { press: 'next' },
      { answer: 'late', token: 'token-2' },
      { answer: 'next', token: 'token-3' },
    ],
    signedIn: ['token-3'],
  },
  {
    name: 'the answer still signs in once the app was stopped and started again',
    steps: [{ press: 'page' }, { restart: true }, { answer: 'page', token: 'token-1' }],
    signedIn: ['token-1'],
  },
  {
    name: 'with "Sign in" pressed twice the first page\'s answer signs in, and the second\'s after it does not',
    steps: [
      { press: 'first' },
      { press: 'second' },
      { answer: 'first', token: 'token-1' },
      { answer: 'second', token: 'token-2' },
    ],
    signedIn: ['token-1'],
  },
  {
    name: 'with "Sign in" pressed twice the second page\'s answer signs in, and the first\'s after it does not',
    steps: [
      { press: 'first' },
      { press: 'second' },
      { answer: 'second', token: 'token-2' },
      { answer: 'first', token: 'token-1' },
    ],
    signedIn: ['token-2'],
  },
  {
    name: 'a sign-out of the signed-in app ends the sign-in that waits',
    steps: [
      { press: 'first' },
      { answer: 'first', token: 'token-1' },
      { press: 'second' },
      { signOut: true },
      { answer: 'second', token: 'token-2' },
    ],
    signedIn: ['token-1'],
  },
  {
    name: 'an answer from a browser where somebody else is signed in signs the app in as them',
    steps: [
      { press: 'mine' },
      { answer: 'mine', token: 'token-of-a' },
      { press: 'taken elsewhere' },
      { answer: 'taken elsewhere', token: 'token-of-b' },
    ],
    signedIn: ['token-of-a', 'token-of-b'],
  },
  {
    name: 'a token Firebase refuses signs nobody in, the log has the reason, and "Sign in" works again',
    steps: [
      { press: 'first' },
      { answer: 'first', token: REFUSED_TOKEN, says: 'refusal' },
      { press: 'second' },
      { answer: 'second', token: 'token-2' },
    ],
    signedIn: ['token-2'],
  },
  {
    name: 'the page that opens is /signin, which leads to the whole /token address, and the value is on the answer',
    opens: true,
    steps: [{ press: 'page' }, { answer: 'page', token: 'token-1' }],
    signedIn: ['token-1'],
  },
];

/**
 * The address the website's /token page sends a person to once they pressed "Allow": the one the
 * opened page names, or /token's own where it names none, with `authToken` added and the rest left alone.
 * @param {string} opened - The address the app opened.
 * @param {{token?: string, state?: string|null}} [answer] - The token, and a value in place of the real one, null for none.
 * @returns {string}
 */
function answerOf(opened, { token, state } = {}) {
  const page = new URL(new URL(opened).searchParams.get('returnUrl'));
  const answer = new URL(page.searchParams.get('returnUrl') ?? page.href);
  if (token !== undefined) answer.searchParams.set('authToken', token);
  if (state === null) answer.searchParams.delete('state');
  else if (state !== undefined) answer.searchParams.set('state', state);
  return answer.href;
}

/**
 * The one-time value of a sign-in, as its answer brings it back.
 * @param {string} opened - The address the app opened.
 * @returns {string|null}
 */
function valueOf(opened) {
  return new URL(answerOf(opened)).searchParams.get('state');
}

// An address without what stands behind its `?`.
const placeOf = (address) => {
  const { origin, pathname } = new URL(address);
  return `${origin}${pathname}`;
};

/**
 * Play one trip on a target and check it.
 * @param {object} trip - One of SIGN_IN_TRIPS.
 * @param {{site: string, comesTo: string, press: Function, bring: Function, restart: Function, signOut: Function, signedIn: Function, lines: Function, refusal: string}} app -
 *   The target; each function may answer at once or later.
 * @returns {Promise<void>}
 */
async function playTrip(trip, app) {
  const pages = {};
  const secrets = new Set();

  for (const step of trip.steps) {
    const before = (await app.lines()).length;

    if (step.press) {
      pages[step.press] = await app.press({ ago: (step.minutesAgo ?? 0) * MINUTE });
      const value = valueOf(pages[step.press]);
      assert.ok(value, `the address that opened brings no value back: ${pages[step.press]}`);
      secrets.add(value);
    }
    if (step.answer) await app.bring(answerOf(pages[step.answer], step));
    if (step.unasked) await app.bring(`${app.comesTo}?authToken=${step.unasked}`);
    if (step.restart) await app.restart();
    if (step.signOut) await app.signOut();

    if (step.token) secrets.add(step.token);
    if (step.unasked) secrets.add(step.unasked);
    if (step.says) {
      const said = (await app.lines()).slice(before);
      const tells = (line) => (step.says === 'refusal' ? line.includes(app.refusal) : step.says.test(line));
      assert.ok(said.some(tells), `the log says why nobody was signed in: ${JSON.stringify(said)}`);
    }
  }

  assert.deepStrictEqual(await app.signedIn(), trip.signedIn, 'the tokens that signed somebody in, in order');

  if (trip.opens) {
    for (const opened of Object.values(pages)) {
      assert.strictEqual(placeOf(opened), `${app.site}/signin`);
      assert.strictEqual(placeOf(new URL(opened).searchParams.get('returnUrl')), `${app.site}/token`);
    }
  }

  const shown = (await app.lines()).filter((line) => [...secrets].some((secret) => line.includes(secret)));
  assert.deepStrictEqual(shown, [], 'no line of the log holds a token or a one-time value');
}

module.exports = { SIGN_IN_TRIPS, playTrip, answerOf, valueOf, REFUSED_TOKEN, WAITING_LINE };
