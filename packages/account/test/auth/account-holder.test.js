/**
 * AccountHolder: the account a page, an app or a worker holds. What each read of the record
 * lands, whose landing counts, which change calls the listeners, who hears the saved account
 * before the first read, what is kept of the account and when, the date of a plan that could not
 * be read again, and a sign-in beside a sign-out. Where the reads come from, and where a copy is
 * kept, is each target's own, and in its suites.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const { stagedSession } = require('@omega.js/devkit/test/staged-session');

const { AccountHolder, User } = require('../../src/index.js');
const { stamp } = require('../../src/stamp.js');

const DAY = 24 * 60 * 60;
// The second a case with a date starts at, on a clock of its own
const NOW = 1767312000;

const ADA = { uid: 'ada', email: 'ada@brand.test' };
const BOB = { uid: 'bob', email: 'bob@brand.test' };

const plan = (id, more = {}) => ({ subscription: { product: { id }, status: 'active', ...more } });

// A value of Firestore's own, a reference: it holds the client it came from, and alone knows what it equals.
class Reference {
  constructor(path) {
    this.path = path;
    this.firestore = { ask() {} };
  }

  isEqual(other) {
    return other instanceof Reference && other.path === this.path;
  }
}

const turn = () => new Promise((resolve) => { setImmediate(resolve); });

/** A target's holder, whose one copy is `kept.text`: every target keeps it as text. */
class KeepingHolder extends AccountHolder {
  constructor(kept, options) {
    super(options);
    this.kept = kept;
  }

  _readSaved() {
    return JSON.parse(this.kept.text);
  }

  _writeSaved(saved) {
    this.kept.text = JSON.stringify(saved);
  }
}

/**
 * A holder somebody listens to.
 * @param {{text: string}} [kept] - What is kept already, nothing unless named.
 * @param {object} [options] - AccountHolder's own, such as its `logger`.
 * @returns {{holder: object, heard: object[], reads: Function}} `heard` is each state the listener was handed,
 *   and `reads(land, ...reads)` lands these one after the other.
 */
function listenedTo(kept = { text: 'null' }, options = undefined) {
  const holder = new KeepingHolder(kept, options);
  const heard = [];
  holder.listen({}, (state) => heard.push(state));

  return {
    holder,
    heard,
    async reads(land, ...given) {
      for (const read of given) await land(read);
      await turn();
    },
  };
}

/** The same, once <identity> is signed in and <document> has landed; `land` lands what is read next, `kept` is the copy. */
async function signedIn(identity, document) {
  const kept = { text: 'null' };
  const held = listenedTo(kept);
  const land = held.holder.begin(identity);
  await held.reads(land, { document });
  held.heard.length = 0;

  return { ...held, land, kept };
}

const facts = ({ user, denied, stale, saved }) => ({ uid: user.uid, plan: user.plan, denied, stale, isSaved: saved === true });

/** What a listener hears of a state, unless it says more. */
const stateOf = ({ uid }, id, more = {}) => ({ uid, plan: id, denied: false, stale: false, isSaved: false, ...more });

/** What is kept of a person whose record says nothing to this omega: what a page shows of them. */
const FOUR = ['authenticated', 'email', 'profile', 'uid'];
const partsOf = ({ text }) => Object.keys(JSON.parse(text).user).sort();
const keptPlan = ({ text }) => JSON.parse(text).user.subscription.product.id;

describe('account-holder', () => {
  // ─── Before the first account ───
  test('holds the signed-out User and no state until the first account lands, and calls nobody', async () => {
    const { holder, heard, reads } = listenedTo();
    let isSettled = false;
    holder.settled.then(() => { isSettled = true; });

    const land = holder.begin(ADA);
    await turn();
    assert.deepStrictEqual([holder.state, holder.user.authenticated, isSettled, heard.length], [null, false, false, 0]);

    await reads(land, { document: plan('pro') });
    assert.deepStrictEqual([facts(holder.state), isSettled], [stateOf(ADA, 'pro'), true]);
    assert.strictEqual(holder.state.user, holder.user);
    assert.deepStrictEqual(heard, [holder.state]);
  });

  test('listen() with or without options: a late listener catches up once, and off() ends it', async () => {
    const { holder, reads, land } = await signedIn(ADA, plan('basic'));
    const told = { late: [], left: [] };

    holder.listen(({ user }) => told.late.push(user.plan));
    const off = holder.listen({}, ({ user }) => told.left.push(user.plan));
    assert.deepStrictEqual(told.late, [], 'never inside listen() itself');
    await turn();
    off();
    await reads(land, { document: plan('pro') });

    assert.deepStrictEqual(told, { late: ['basic', 'pro'], left: ['basic'] });
  });

  test('listen({ once: true }) is refused with an error that names getUser(), and its callback hears nothing', async () => {
    const { holder, reads, land } = await signedIn(ADA, plan('basic'));
    let heard = 0;

    assert.throws(() => holder.listen({ once: true }, () => { heard += 1; }), /omega\.auth\.getUser\(\)/);
    await reads(land, { document: plan('pro') });

    assert.strictEqual(heard, 0);
  });

  // ─── The person, asked for once ───
  /** What getUser() has answered by now, in `user`: null until it has. */
  function asks(holder) {
    const answer = { user: null };
    holder.getUser().then((user) => { answer.user = user; });
    return answer;
  }

  for (const [named, identity, read, expected] of [
    ['the first person, once their record lands', ADA, { document: plan('pro') }, stateOf(ADA, 'pro')],
    ['the signed-out User where nobody is signed in', null, { document: {} }, stateOf({ uid: null }, 'basic')],
  ]) {
    test(`getUser() asked before any account has landed answers ${named}`, async () => {
      const { holder, reads } = listenedTo();
      const answer = asks(holder);

      const land = holder.begin(identity);
      await turn();
      assert.strictEqual(answer.user, null, 'and nothing before that');
      await reads(land, read);

      assert.strictEqual(answer.user, holder.user);
      assert.deepStrictEqual(facts(holder.state), expected);
    });
  }

  test('getUser() asked once another sign-in has begun answers the new person with their plan', async () => {
    const { holder, reads } = await signedIn(ADA, plan('basic'));
    const land = holder.begin(BOB);

    const answer = asks(holder);
    await turn();
    assert.strictEqual(answer.user, null, 'never the person before');
    await reads(land, { document: plan('pro') });

    assert.deepStrictEqual([answer.user.uid, answer.user.plan], ['bob', 'pro']);
  });

  test('getUser() asked while an account is read again waits for the person who takes that one\'s place, past the signed-out moment between the two', async () => {
    const { holder, reads } = await signedIn(ADA, plan('basic'));
    holder.begin(ADA);
    const answer = asks(holder);

    holder._keepOnly(BOB);
    assert.strictEqual(holder.state.user.authenticated, false, 'the premise: nobody lands in between');
    const land = holder.begin(BOB);
    await turn();
    assert.strictEqual(answer.user, null);
    await reads(land, { document: plan('pro') });

    assert.deepStrictEqual([answer.user.uid, answer.user.plan], ['bob', 'pro']);
  });

  test('getUser() answers the last known account when the record cannot be read', async () => {
    const { holder, reads } = await signedIn(ADA, plan('pro'));
    const land = holder.begin(ADA);
    const answer = asks(holder);

    await reads(land, { failed: true });

    assert.deepStrictEqual([answer.user.uid, answer.user.plan, holder.state.stale], ['ada', 'pro', true]);
  });

  // ─── The state before ───
  /** Each call of a listener set now, `[state, last]`, with listen()'s <options> where a case names some. */
  function calls(holder, ...options) {
    const made = [];
    holder.listen(...options, (state, last) => made.push([state, last]));
    return made;
  }

  /** Which call each one was handed the state of as its `last`, by its place, or what was no state. */
  const lastOf = (made) => made.map(([, last]) => last && made.findIndex(([state]) => state === last));

  test('a listener is told the state it heard before beside each new one, and null at its first', async () => {
    const { holder, reads } = listenedTo();
    const made = calls(holder);

    for (const [identity, document] of [[ADA, plan('pro')], [BOB, plan('basic')], [null, {}]]) await reads(holder.begin(identity), { document });

    assert.deepStrictEqual(made.map(([state]) => state.user.uid), ['ada', 'bob', null]);
    assert.deepStrictEqual(lastOf(made), [null, 0, 1]);
  });

  test('a listener set later starts with null, whatever the others have heard', async () => {
    const { holder, reads, land } = await signedIn(ADA, plan('basic'));
    const made = calls(holder);
    await turn();

    await reads(land, { document: plan('pro') });

    assert.deepStrictEqual(lastOf(made), [null, 0]);
  });

  test('a change of the counters alone is never the state before', async () => {
    const { holder, reads } = listenedTo();
    const made = calls(holder);
    const land = holder.begin(ADA);

    await reads(land, { document: plan('pro') }, { document: { ...plan('pro'), usage: { credits: { monthly: 7 } } } }, { document: plan('max') });

    assert.deepStrictEqual(lastOf(made), [null, 0]);
  });

  // ─── The saved account ───
  // Code that sends, pays, deletes or leads away: it hears the server's account alone.
  const ACTS = { saved: false };
  const toldOf = (made) => made.map(([state]) => facts(state));
  const PRO = stateOf(ADA, 'pro');
  const SAVED_PRO = { ...PRO, isSaved: true };

  /** The next page of a person whose <document> was read on the last one, with two listeners on it: one `draws`, one `acts`. */
  async function nextPage(identity, document) {
    const { kept } = await signedIn(identity, document);
    const page = listenedTo(kept);

    return { ...page, kept, draws: calls(page.holder), acts: calls(page.holder, ACTS) };
  }

  test('as a sign-in begins a listener is told the account that was kept of this person, and one that acts is told nothing', async () => {
    const { holder, heard, draws, acts } = await nextPage(ADA, { ...plan('pro'), roles: { editor: true } });

    holder.begin(ADA);
    await turn();

    assert.deepStrictEqual([toldOf(draws), heard.map(facts), acts], [[SAVED_PRO], [SAVED_PRO], []]);
    const [[{ user, ...state }, last]] = draws;
    assert.deepStrictEqual([state, last], [{ denied: false, stale: false, saved: true }, null]);
    assert.deepStrictEqual([user instanceof User, user.authenticated, user.email, user.roles.editor], [true, true, ADA.email, true]);
  });

  test('meanwhile the holder has nobody and no state, and neither `settled` nor getUser() has answered', async () => {
    const { holder } = await nextPage(ADA, plan('pro'));
    const answer = asks(holder);
    let isSettled = false;
    holder.settled.then(() => { isSettled = true; });

    holder.begin(ADA);
    await turn();

    assert.deepStrictEqual([holder.user.authenticated, holder.state, isSettled, answer.user], [false, null, false, null]);
  });

  test('somebody else who signs in before the kept person\'s record has landed: `settled` and getUser() wait on for them', async () => {
    const { holder, reads } = await nextPage(ADA, plan('pro'));
    const answer = asks(holder);
    let isSettled = false;
    holder.settled.then(() => { isSettled = true; });
    holder.begin(ADA);

    holder._keepOnly(BOB);
    await turn();
    assert.deepStrictEqual([isSettled, answer.user, holder.user.authenticated], [false, null, false]);
    await reads(holder.begin(BOB), { document: plan('basic') });

    assert.deepStrictEqual([isSettled, answer.user.uid], [true, 'bob']);
  });

  for (const [named, id] of [['the same as the kept one', 'pro'], ['Basic now', 'basic']]) {
    test(`the first record that lands for them is told to both, ${named}, and the one that acts never knows of the kept one`, async () => {
      const { holder, reads, draws, acts } = await nextPage(ADA, plan('pro'));
      const land = holder.begin(ADA);
      await turn();

      await reads(land, { document: plan(id) });

      assert.deepStrictEqual(toldOf(draws), [SAVED_PRO, stateOf(ADA, id)]);
      assert.deepStrictEqual(toldOf(acts), [stateOf(ADA, id)]);
      assert.deepStrictEqual([draws, acts].map((made) => made.at(-1)[0].saved), [false, false]);
      assert.deepStrictEqual([lastOf(draws), lastOf(acts)], [[null, 0], [null]]);
    });
  }

  const WHO = { authenticated: true, ...ADA, profile: { displayName: 'ada', photoURL: null } };
  for (const [named, user] of [
    ['of somebody else', { ...WHO, ...BOB, auth: BOB, ...plan('pro') }],
    ['of a sign-in whose record was never read', WHO],
    ['of an older omega, with the plan and the roles alone', { ...WHO, ...plan('pro'), roles: { editor: true }, usage: {} }],
  ]) {
    test(`a copy ${named} is told to nobody: the record is the first thing that is heard`, async () => {
      const { holder, heard, reads } = listenedTo({ text: JSON.stringify({ user }) });

      const land = holder.begin(ADA);
      await turn();
      assert.deepStrictEqual(heard, []);

      await reads(land, { document: plan('basic') });
      assert.deepStrictEqual(heard.map(facts), [stateOf(ADA, 'basic')]);
    });
  }

  test('a kept paid plan whose renewal date has passed is told as Basic', async () => {
    const { holder, draws } = await nextPage(ADA, plan('pro', { expires: stamp(NOW) }));

    holder.begin(ADA);
    await turn();

    assert.deepStrictEqual(toldOf(draws), [stateOf(ADA, 'basic', { isSaved: true })]);
    assert.strictEqual(draws[0][0].user.subscription.product.id, 'pro', 'what is stored of it stays');
  });

  test('a listener that is set while the record is on its way hears the kept account once, after listen() has returned, and one that acts hears nothing', async () => {
    const { holder } = await nextPage(ADA, plan('pro'));
    holder.begin(ADA);
    await turn();

    const [draws, acts] = [calls(holder), calls(holder, ACTS)];
    assert.deepStrictEqual(draws, [], 'never inside listen() itself');
    await turn();

    assert.deepStrictEqual([toldOf(draws), acts], [[SAVED_PRO], []]);
  });

  test('a listener that is set right before the record lands hears the record alone, and never the kept account after it', async () => {
    const { holder, reads } = await nextPage(ADA, plan('pro'));
    const land = holder.begin(ADA);
    await turn();

    const draws = calls(holder);
    await reads(land, { document: plan('basic') });

    assert.deepStrictEqual([toldOf(draws), lastOf(draws)], [[stateOf(ADA, 'basic')], [null]]);
  });

  test('somebody who signs in over another, and whose copy is there, is told as kept beside the state of the one before', async () => {
    const { holder, reads, kept } = await signedIn(ADA, plan('pro'));
    const [draws, acts] = [calls(holder), calls(holder, ACTS)];
    await turn();
    // Another tab of this browser had him signed in
    kept.text = (await signedIn(BOB, plan('max'))).kept.text;

    const land = holder.begin(BOB);
    await turn();
    assert.deepStrictEqual([toldOf(draws), lastOf(draws)], [[PRO, stateOf(BOB, 'max', { isSaved: true })], [null, 0]]);
    assert.deepStrictEqual(toldOf(acts), [PRO]);

    await reads(land, { document: plan('max') });
    assert.deepStrictEqual([toldOf(acts), lastOf(acts)], [[PRO, stateOf(BOB, 'max')], [null, 0]]);
  });

  test('a person who comes back before the one after them has landed is told again at once, to the one that acts too: getUser() waits for their record, which is no news then, and their copy holds it again', async () => {
    const document = { ...plan('pro'), notes: { created: 3 } };
    const { holder, reads, kept } = await signedIn(ADA, document);
    const [draws, acts] = [calls(holder), calls(holder, ACTS)];
    await turn();
    // Another tab of this browser had him signed in
    kept.text = (await signedIn(BOB, plan('max'))).kept.text;
    holder.begin(BOB);
    await turn();

    const land = holder.begin(ADA);
    const answer = asks(holder);
    await turn();
    assert.deepStrictEqual([toldOf(draws), lastOf(draws)], [[PRO, stateOf(BOB, 'max', { isSaved: true }), PRO], [null, 0, 1]]);
    assert.deepStrictEqual([toldOf(acts), lastOf(acts)], [[PRO, PRO], [null, 0]]);
    assert.strictEqual(answer.user, null);

    await reads(land, { document });
    assert.deepStrictEqual([draws.length, acts.length, answer.user?.uid], [3, 2, 'ada']);
    const { uid, subscription, notes } = JSON.parse(kept.text).user;
    assert.deepStrictEqual([uid, subscription?.product.id, notes], ['ada', 'pro', { created: 3 }]);
  });

  test('a sign-in that begins twice before its record lands is told as kept once', async () => {
    const { holder, reads, draws } = await nextPage(ADA, plan('pro'));

    holder.begin(ADA);
    const land = holder.begin(ADA);
    await turn();
    assert.deepStrictEqual(toldOf(draws), [SAVED_PRO]);

    await reads(land, { document: plan('pro') });
    assert.deepStrictEqual(toldOf(draws), [SAVED_PRO, PRO]);
  });

  test('no kept account is told at a sign-out, nor to a listener that has been ended', async () => {
    const { kept, holder } = await nextPage(ADA, plan('pro'));
    const out = listenedTo({ text: kept.text });
    let ended = 0;
    const end = () => holder.listen(() => { ended += 1; })();

    out.holder.begin(null);
    end();
    holder.begin(ADA);
    end();
    await turn();
    holder.begin(null);
    const late = calls(holder);
    await turn();

    assert.deepStrictEqual({ out: out.heard, ended, late }, { out: [], ended: 0, late: [] });
  });

  test('a record that cannot be read lands the whole kept account after it was told, stale, to the one that acts too', async () => {
    const { holder, reads, draws, acts } = await nextPage(ADA, { ...plan('pro'), notes: { created: 3 } });
    const land = holder.begin(ADA);
    await turn();

    await reads(land, { failed: true });

    const last = { ...PRO, stale: true };
    assert.deepStrictEqual([toldOf(draws), toldOf(acts)], [[SAVED_PRO, last], [last]]);
    assert.deepStrictEqual([acts[0][0].saved, acts[0][0].user.notes], [false, { created: 3 }]);
  });

  // ─── What the log says ───
  /** A holder of a target whose logger keeps each line in `lines`. */
  function logged() {
    const lines = [];
    const write = (...args) => lines.push(args.join(' '));

    return { ...listenedTo(undefined, { logger: { log: write, info: write, warn: write, error: write } }), lines };
  }

  test('a sign-in, another person and a sign-out write one line each, however often a record changes', async () => {
    const { holder, reads, lines } = logged();

    await reads(holder.begin(ADA), { document: plan('basic') }, { document: plan('pro') }, { failed: true }, { denied: true });
    await reads(holder.begin(ADA), { document: plan('pro') });
    await reads(holder.begin(BOB), { document: plan('basic') });
    await reads(holder.begin(null), { document: {} }, { document: {} });

    assert.deepStrictEqual(lines, ['Signed in: uid=ada', 'Signed in: uid=bob', 'Signed out: uid=bob']);
  });

  test('a start with nobody writes one line that says so, and a sign-in after it its own', async () => {
    const { holder, reads, lines } = logged();

    await reads(holder.begin(null), { document: {} }, { document: {} });
    await reads(holder.begin(null), { document: {} });
    assert.deepStrictEqual(lines, ['Nobody is signed in']);

    await reads(holder.begin(ADA), { document: plan('pro') });
    assert.deepStrictEqual(lines.slice(1), ['Signed in: uid=ada']);
  });

  // ─── What lands ───
  for (const [named, read, landed] of [
    ['a record is the account', { document: plan('pro') }, stateOf(ADA, 'pro')],
    ['an empty record is one that is not written yet', { document: {} }, stateOf(ADA, 'basic')],
    ['a read the rules refused leaves the sign-in alone, and says so', { denied: true }, stateOf(ADA, 'basic', { denied: true })],
    ['a first read with no answer, where nothing is kept, leaves the sign-in alone and is stale', { failed: true }, stateOf(ADA, 'basic', { stale: true })],
  ]) {
    test(named, async () => {
      const { holder, heard, reads } = listenedTo();

      await reads(holder.begin(ADA), read);

      assert.deepStrictEqual(heard.map(facts), [landed]);
      assert.strictEqual(holder.user.email, ADA.email);
    });
  }

  test('a read with no answer leaves the whole account this person already has, stale, which is heard once', async () => {
    // Its stamps named, since a record without them gets the moment it is read at
    const metadata = { created: stamp(NOW), updated: stamp(NOW) };
    const { holder, heard, reads, land } = await signedIn(ADA, { ...plan('pro'), notes: { created: 3 }, metadata });
    const whole = JSON.stringify(holder.user);

    await reads(land, { failed: true }, { failed: true });

    assert.deepStrictEqual(heard.map(facts), [stateOf(ADA, 'pro', { stale: true })]);
    assert.strictEqual(JSON.stringify(holder.user), whole);
    assert.strictEqual(holder.state.user, holder.user);
  });

  for (const [named, id] of [['the same as before', 'pro'], ['Basic now', 'basic']]) {
    test(`the first answer after it takes its place, ${named}, and is heard`, async () => {
      const { heard, reads, land, kept } = await signedIn(ADA, plan('pro'));

      await reads(land, { failed: true }, { document: plan(id) });

      assert.deepStrictEqual(heard.map(facts), [stateOf(ADA, 'pro', { stale: true }), stateOf(ADA, id)]);
      assert.strictEqual(keptPlan(kept), id);
    });
  }

  // ─── What is kept ───
  // Whoever starts again after <kept> was written, their first read with no answer
  const afterRestart = async (kept, identity) => {
    const { holder, reads } = listenedTo(kept);
    await reads(holder.begin(identity), { failed: true });
    return holder;
  };

  test('a first read with no answer lands what was kept of this person, stale, and writes nothing', async () => {
    const { kept } = await signedIn(ADA, { ...plan('pro'), roles: { editor: true }, usage: { credits: { monthly: 7 } } });
    const { text } = kept;

    const { state, user } = await afterRestart(kept, ADA);

    assert.deepStrictEqual(facts(state), stateOf(ADA, 'pro', { stale: true }));
    assert.deepStrictEqual([user.roles.editor, user.usage.credits.monthly], [true, 7]);
    assert.strictEqual(kept.text, text);
  });

  test('what was kept of one person never lands for another, and is replaced the moment that one is named', async () => {
    const { kept } = await signedIn(ADA, { ...plan('pro'), personal: { location: { street: '12 St James Square' } }, notes: { created: 3 } });

    const { holder, reads } = listenedTo(kept);
    const land = holder.begin(BOB);
    await turn();
    assert.deepStrictEqual([partsOf(kept), JSON.parse(kept.text).user.uid], [FOUR, 'bob']);
    assert.doesNotMatch(kept.text, /ada|St James/i);

    await reads(land, { failed: true });
    assert.deepStrictEqual(facts(holder.state), stateOf(BOB, 'basic', { stale: true }));
  });

  test('a person who comes back keeps their copy until their record has been read', async () => {
    const { kept } = await signedIn(ADA, plan('pro'));
    const { text } = kept;

    const { holder, reads } = listenedTo(kept);
    const land = holder.begin(ADA);
    await turn();
    assert.strictEqual(kept.text, text);

    await reads(land, { document: plan('max') });
    assert.strictEqual(keptPlan(kept), 'max');
  });

  test('a refusal takes the plan out of the copy, so no later read with no answer brings it back', async () => {
    const { holder, heard, reads, land, kept } = await signedIn(ADA, plan('pro'));

    await reads(land, { denied: true });
    assert.deepStrictEqual(heard.map(facts), [stateOf(ADA, 'basic', { denied: true })]);
    assert.deepStrictEqual(partsOf(kept), FOUR);

    await reads(land, { failed: true });
    assert.deepStrictEqual([holder.user.plan, holder.state.stale], ['basic', true]);
    assert.deepStrictEqual(facts((await afterRestart(kept, ADA)).state), stateOf(ADA, 'basic', { stale: true }));
  });

  test('nothing is kept of anybody once they have signed out', async () => {
    const { holder, reads, kept } = await signedIn(ADA, plan('pro'));

    await reads(holder.begin(null), { document: {} });

    assert.strictEqual(kept.text, 'null');
  });

  // ─── The date of a plan ───
  // Move the case's clock day by day, as time passes, each timer that comes due run at its own moment.
  async function passDays(t, days) {
    for (let day = 0; day < days; day += 1) {
      t.mock.timers.tick(DAY * 1000);
      await turn();
    }
  }
  const onAClock = (t) => t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: NOW * 1000 });

  test('the end of a stale plan is heard at its date, one 60 days away as well, once and not before', async (t) => {
    onAClock(t);
    const { heard, reads, land } = await signedIn(ADA, plan('pro', { expires: stamp(NOW + 60 * DAY) }));
    await reads(land, { failed: true });

    await passDays(t, 59);
    assert.deepStrictEqual(heard.map(facts), [stateOf(ADA, 'pro', { stale: true })]);

    await passDays(t, 31);
    assert.deepStrictEqual(heard.map(facts), [stateOf(ADA, 'basic', { stale: true }), stateOf(ADA, 'basic', { stale: true })]);
  });

  test('the date of a plan that was read is heard by nobody, and changes nothing', async (t) => {
    onAClock(t);
    const { holder, heard } = await signedIn(ADA, plan('pro', { expires: stamp(NOW + DAY) }));

    await passDays(t, 3);

    assert.deepStrictEqual(heard, []);
    assert.deepStrictEqual(facts(holder.state), stateOf(ADA, 'pro'));
  });

  for (const [named, next, expected] of [
    ['a record with a later date', ({ reads, land }) => reads(land, { document: plan('pro', { expires: stamp(NOW + 30 * DAY) }) }), stateOf(ADA, 'pro')],
    ['a sign-out', ({ holder, reads }) => reads(holder.begin(null), { document: {} }), stateOf({ uid: null }, 'basic')],
  ]) {
    test(`after ${named} the date from before it is heard by nobody`, async (t) => {
      onAClock(t);
      const held = await signedIn(ADA, plan('pro', { expires: stamp(NOW + DAY) }));
      await held.reads(held.land, { failed: true });
      await next(held);
      held.heard.length = 0;

      await passDays(t, 3);

      assert.deepStrictEqual(held.heard, []);
      assert.deepStrictEqual(facts(held.holder.state), expected);
    });
  }

  // ─── Whose landing counts ───
  test('a read with no answer never leaves one person with the account of the one before', async () => {
    const { holder, reads } = await signedIn(ADA, plan('pro'));

    await reads(holder.begin(BOB), { failed: true });

    assert.deepStrictEqual(facts(holder.state), stateOf(BOB, 'basic', { stale: true }));
  });

  test('what is read for an older sign-in lands nothing, before the newer one has landed and after', async () => {
    const { holder, heard, reads } = listenedTo();
    const older = holder.begin(ADA);
    const newer = holder.begin(BOB);

    await reads(older, { document: plan('pro') });
    assert.deepStrictEqual([holder.state, heard.length], [null, 0]);

    await reads(newer, { document: {} });
    await reads(older, { document: plan('pro') }, { denied: true });

    assert.deepStrictEqual(heard.map(facts), [stateOf(BOB, 'basic')]);
    assert.strictEqual(holder.user.uid, 'bob');
  });

  test('a sign-out is heard once, and the record of the person who left lands nothing after it', async () => {
    const { holder, heard, reads, land } = await signedIn(ADA, plan('pro'));

    await reads(holder.begin(null), { document: {} });
    await reads(land, { document: plan('max') });

    assert.deepStrictEqual(heard.map(facts), [stateOf({ uid: null }, 'basic')]);
    assert.strictEqual(holder.user.authenticated, false);
  });

  // ─── Who hears what ───
  for (const [named, counters, read] of [
    ['usage', { usage: { credits: { monthly: 7 } } }, (user) => user.usage.credits.monthly === 7],
    ['activity', { activity: { client: { platform: 'linux' } } }, (user) => user.activity.client.platform === 'linux'],
    ['metadata', { metadata: { updated: { timestamp: '2026-01-02T00:00:00.000Z', timestampUNIX: 1767312000 } } }, (user) => user.metadata.updated.timestampUNIX === 1767312000],
  ]) {
    test(`a change in ${named} alone is on the account, and calls no listener`, async () => {
      const { holder, heard, reads, land } = await signedIn(ADA, plan('pro'));

      await reads(land, { document: { ...plan('pro'), ...counters } });

      assert.ok(read(holder.user), JSON.stringify(holder.user[named]));
      assert.strictEqual(holder.state.user, holder.user);
      assert.deepStrictEqual(heard, []);
    });
  }

  test('a change in the counters and in anything else at once is heard once', async () => {
    const { holder, heard, reads, land } = await signedIn(ADA, plan('basic'));

    await reads(land, { document: { ...plan('pro'), usage: { credits: { monthly: 7 } } } });

    assert.deepStrictEqual(heard.map(facts), [stateOf(ADA, 'pro')]);
    assert.strictEqual(holder.user.usage.credits.monthly, 7);
  });

  test('the same record again changes nothing, its keys in another order and a value of Firestore\'s own read anew', async () => {
    const { holder, heard, reads, land } = await signedIn(ADA, {
      ...plan('pro'), loyalty: { tier: 'gold', points: 3, visits: [1, 2] }, friend: new Reference('users/bob'),
    });
    const { user } = holder;

    await reads(land, {
      document: { friend: new Reference('users/bob'), loyalty: { visits: [1, 2], points: 3, tier: 'gold' }, ...plan('pro') },
    });
    assert.strictEqual(holder.user, user);
    assert.deepStrictEqual(heard, []);

    await reads(land, {
      document: { friend: new Reference('users/eve'), loyalty: { visits: [1, 2], points: 3, tier: 'gold' }, ...plan('pro') },
    });
    assert.strictEqual(heard.length, 1, 'and another reference is a change');
  });

  test('a real change is heard on a page that made it on its own User already', async () => {
    const { holder, heard, reads, land } = await signedIn(ADA, plan('basic'));
    holder.user.subscription.product.id = 'pro';

    await reads(land, { document: plan('pro') });

    assert.deepStrictEqual(heard.map(facts), [stateOf(ADA, 'pro')]);
  });

  test('a refusal is heard once, and so is the answer after it', async () => {
    const { heard, reads, land } = await signedIn(ADA, plan('pro'));

    await reads(land, { denied: true }, { denied: true });
    assert.deepStrictEqual(heard.map(facts), [stateOf(ADA, 'basic', { denied: true })]);

    await reads(land, { document: plan('pro') });
    assert.deepStrictEqual(heard.map(facts).at(-1), stateOf(ADA, 'pro'));
    assert.strictEqual(heard.length, 2);
  });

  // ─── A read somebody asked for ───
  for (const [named, id] of [['the same as before', 'pro'], ['Basic now', 'basic']]) {
    test(`an account that is read again for somebody who waits is heard once, ${named}`, async () => {
      const { holder, heard, land } = await signedIn(ADA, plan('pro'));

      await holder._readAgain(async () => land({ document: plan(id) }));

      assert.deepStrictEqual(heard.map(facts), [stateOf(ADA, id)]);
    });
  }

  test('one that is the same is heard by nobody where the target says that it is not due', async () => {
    const { holder, heard, land } = await signedIn(ADA, plan('pro'));

    await holder._readAgain(async () => land({ document: plan('pro') }), () => holder.state.stale);

    assert.deepStrictEqual(heard, []);
  });

  // ─── A sign-out and a sign-in at once ───
  // Firebase takes its time to end a session, and nothing makes the person wait for it.
  for (const [named, fails] of [['ends the session', false], ['fails', true]]) {
    test(`a sign-in asked while a sign-out runs waits until that one ${named}, and its person stays`, async () => {
      const { holder } = await signedIn(ADA, {});
      const session = stagedSession(ADA);
      const { promise: isOver, resolve: end } = Promise.withResolvers();
      const steps = [];

      const out = holder._signOutSession(session, {
        forget: async () => { steps.push('the sign-in that waited is forgotten'); },
        async signOut(firebaseAuth) {
          await isOver;
          steps.push('out');
          if (fails) throw new Error('boom');
          firebaseAuth.currentUser = null;
        },
      }).then((user) => user.uid, (error) => error.message);
      const back = holder._signInSession(async () => {
        steps.push('in');
        session.currentUser = BOB;
        return 'signed in';
      });
      await turn();
      assert.deepStrictEqual(steps, ['the sign-in that waited is forgotten']);
      end();

      assert.deepStrictEqual([await out, await back], [fails ? 'boom' : 'ada', 'signed in']);
      assert.deepStrictEqual(steps.slice(1), ['out', 'in']);
      assert.strictEqual(session.currentUser, BOB);
    });
  }

  // Before that Firebase may still bring somebody back. After it the person has just pressed "Sign in".
  test('a sign-out with nobody signed in forgets the sign-in that waits only until the target knows that nobody is', async () => {
    const { holder, reads } = listenedTo();
    let forgotten = 0;
    const signOut = () => holder._signOutSession(stagedSession(null), { forget: async () => { forgotten += 1; }, signOut: async () => {} });

    assert.strictEqual(await signOut(), null);
    assert.strictEqual(forgotten, 1);

    await reads(holder.begin(null), { document: {} });
    await signOut();
    assert.strictEqual(forgotten, 1);
  });
});
