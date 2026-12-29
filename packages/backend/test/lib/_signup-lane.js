/**
 * A sign-up's steps, each run by itself, over a project of the case's own on the
 * emulator: the function Google calls once an account exists, the one request of the
 * browser, and the function that does the slow work. All are the real ones, wired by a
 * full boot and handed what Google sends them, so a case puts them in any order, runs
 * two at the same moment, or leaves one out, as a lost call would.
 * `_`-prefixed: a helper, never a suite.
 */
const { randomUUID } = require('node:crypto');
const assert = require('node:assert/strict');
const path = require('node:path');
const { writeTree } = require('@omega.js/backend/test');
const { stamp } = require('@omega.js/client/modules/stamp.js');
const capture = require('../../dist/test/utils/email-capture.js');
const { bootFull } = require('./_boot-omega.js');
const { serveOnce, serveTogether } = require('./_handler-cases.js');
const { ownFirestore } = require('./_own-firestore.js');

const ACTIVITY = 'omega/user/activity';

// The second every account of a case was made, unless the case names another. A minute ago:
// an account of a day or more is no new sign-up to the backend.
const CREATED = stamp(new Date(Date.now() - 60 * 1000));

// Where the browser of a case is, and what it is.
const BROWSER = { 'x-forwarded-for': '203.0.113.9', 'x-country-code': 'DE', 'user-agent': 'Mozilla/5.0 (Sign-up Lane)' };

// What the sign-up page sends once its boxes are ticked: the terms, and no mails.
const TICKS = {
  source: 'signup',
  legal: { granted: true, text: 'I agree to the Terms of Service and Privacy Policy.' },
  marketing: { granted: false, text: 'Send me product updates.' },
};

/**
 * An account as Firebase Auth holds it, made with Google unless the case says how.
 * @param {string} name - Its uid, and the start of its address
 * @param {object} [options]
 * @param {'google'|'password'|'anonymous'} [options.by] - The way it was made
 * @param {string|null} [options.displayName] - The name Google gave it
 * @param {string} [options.created] - When it was made
 * @returns {object} What `importUsers` takes
 */
function person(name, { by = 'google', displayName = null, created = CREATED.timestamp } = {}) {
  const email = `${name}@example.com`;
  const at = new Date(created).toUTCString();
  const metadata = { creationTime: at, lastSignInTime: at };
  if (by === 'anonymous') return { uid: name, metadata };

  const named = { uid: name, email, metadata, ...(displayName && { displayName }) };

  return by === 'password'
    ? { ...named, emailVerified: false, passwordHash: Buffer.from('hash'), passwordSalt: Buffer.from('salt') }
    : { ...named, emailVerified: true, providerData: [{ providerId: 'google.com', uid: `google-${name}`, email, ...(displayName && { displayName }) }] };
}

/** An unsigned token whose claims are the text `claims`, whatever it says, under `header`. */
function tokenHolding(claims, header = { alg: 'none', typ: 'JWT' }) {
  return [JSON.stringify(header), claims, ''].map((part) => Buffer.from(part).toString('base64url')).join('.');
}

/**
 * The unsigned token the emulator issues an account, for a project of the case's own.
 * @param {object} account - { uid, email }, with no email for an anonymous visitor
 * @param {string} projectId - The project it is issued for
 * @param {object} [options]
 * @param {boolean} [options.expired] - One whose hour is over
 * @param {object} [options.header] - Another header than the emulator's
 * @returns {string} The token
 */
function idTokenOf({ uid, email }, projectId, { expired = false, header } = {}) {
  const issued = Math.floor(Date.now() / 1000) - (expired ? 2 * 3600 : 0);

  return tokenHolding(JSON.stringify({
    iss: `https://securetoken.google.com/${projectId}`,
    aud: projectId,
    auth_time: issued,
    iat: issued,
    exp: issued + 3600,
    sub: uid,
    user_id: uid,
    ...(email && { email }),
    firebase: { sign_in_provider: email ? 'google.com' : 'anonymous', identities: {} },
  }), header);
}

/** The event Google sends for an account made or deleted, from the account as Auth holds it. */
function accountEvent(kind, user, projectId) {
  const { uid, email, emailVerified, displayName, photoURL, disabled, metadata, providerData } = user.toJSON();
  const payload = {
    uid, email, emailVerified, displayName, photoURL, disabled, customClaims: {}, providerData,
    metadata: { createTime: new Date(metadata.creationTime).toISOString(), lastSignInTime: new Date(metadata.lastSignInTime).toISOString() },
  };

  // Over the wire an absent field is absent, never undefined
  return JSON.parse(JSON.stringify({
    specversion: '1.0',
    id: randomUUID(),
    time: new Date().toISOString(),
    type: `google.firebase.auth.user.v2.${kind}`,
    source: `//identitytoolkit.googleapis.com/projects/${projectId}`,
    subject: `users/${uid}`,
    data: kind === 'created' ? { value: payload } : { oldValue: payload },
  }));
}

/** A stored value as a document event carries it. */
function fieldOf(value) {
  if (value === null) return { nullValue: null };
  if (typeof value === 'string') return { stringValue: value };
  if (typeof value === 'boolean') return { booleanValue: value };
  if (typeof value === 'number') return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(fieldOf) } };

  return { mapValue: { fields: fieldsOf(value) } };
}

/** Every field of a document, as its event carries them. */
function fieldsOf(data) {
  return Object.fromEntries(Object.entries(data).map(([key, value]) => [key, fieldOf(value)]));
}

/** The event Google sends as a document is written, holding `data`. */
function writtenEvent(docPath, data, projectId) {
  const place = `projects/${projectId}/databases/(default)`;
  const time = new Date().toISOString();

  return {
    specversion: '1.0',
    id: randomUUID(),
    time,
    type: 'google.cloud.firestore.document.v1.written',
    source: `//firestore.googleapis.com/${place}`,
    subject: `documents/${docPath}`,
    datacontenttype: 'application/json',
    project: projectId,
    database: '(default)',
    namespace: '(default)',
    location: 'nam5',
    document: docPath,
    data: { value: { name: `${place}/documents/${docPath}`, fields: fieldsOf(data), createTime: time, updateTime: time } },
  };
}

/** An answer's body: the object of a JSON one, the text of any other. */
function bodyOf(text) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * Open a project holding `people`, and the steps of their sign-ups.
 * @param {object} t - The case
 * @param {object} [options]
 * @param {object[]} [options.people] - Its accounts, each a `person()`
 * @param {Object<string, object>} [options.docs] - The documents it starts with, by path
 * @param {Object<string, string>} [options.files] - The brand's own files, by path in its functions folder
 * @returns {Promise<object>} The steps and the reads documented on each below, `omega`, the instance, and
 *   the project's `admin`, `all` (_own-firestore.js) and `read`, which no read fault of the case meets
 */
async function signupLane(t, { people = [person('ada')], docs = {}, files = {} } = {}) {
  const own = await ownFirestore({ docs: { 'meta/stats': { users: { total: 0 } }, ...docs }, authUsers: people });
  const { admin, projectId, all } = own;
  // The case's own looks: taken now, so no fault it lays on the client's reads later meets them
  const docOf = admin.firestore().doc.bind(admin.firestore());
  const read = async (docPath) => (await docOf(docPath).get()).data();
  const omega = bootFull(t);
  // A captured mail is written beside the functions folder, so the case has a folder of its own
  const root = writeTree(Object.fromEntries(Object.entries(files).map(([file, text]) => [`dist/${file}`, text])), 'omega-signup-');

  omega.firebase.admin = admin;
  omega.cwd = path.join(root, 'dist');
  // Never the extended lane, which delivers
  delete omega.options.env.TEST_EXTENDED_MODE;

  const accountOf = (uid) => people.find((account) => account.uid === uid) || { uid, email: `${uid}@example.com` };

  /** Several requests handed over at the same moment, each `[uid, request]`; the answers in their order. */
  async function requests(asked) {
    const answers = await serveTogether(omega.functions.omega_api, asked.map(([uid, { route = ACTIVITY, method = 'POST', body, headers = {} }]) => ({
      path: `/${route}`,
      method,
      body,
      headers: { ...BROWSER, authorization: `Bearer ${idTokenOf(accountOf(uid), projectId)}`, ...headers },
    })));

    return answers.map(({ status, text }) => ({ status, body: bodyOf(text) }));
  }

  const lane = {
    admin,
    all,
    read,
    omega,
    requests,
    /** The subject of the mail that welcomes a new account. */
    welcome: `Welcome to ${omega.config.brand.name}!`,

    /** Google tells the backend that the account exists, as `user` has it: the account now, or for a call that comes late as it was. */
    async created(uid, user) {
      await omega.functions.omega_authOnCreate(accountEvent('created', user || await admin.auth().getUser(uid), projectId));
    },

    /** The account is deleted, and Google tells the backend. */
    async deleted(uid) {
      const user = await admin.auth().getUser(uid);
      await admin.auth().deleteUser(uid);
      await omega.functions.omega_authOnDelete(accountEvent('deleted', user, projectId));
    },

    /** The event of the job that removes a deleted account's documents, as it stands. With no job Google tells nothing. */
    async erase(uid) {
      const docPath = `users-deletions/${uid}`;
      const job = await read(docPath);
      if (job) await omega.functions.omega_usersDeletionOnWrite(writtenEvent(docPath, job, projectId));
    },

    /** The browser's one request, answered 200: what it answered. */
    async browser(uid, body = { consent: TICKS }) {
      const [answer] = await requests([[uid, { body }]]);
      assert.strictEqual(answer.status, 200, `the request goes through: ${JSON.stringify(answer.body)}`);

      return answer.body;
    },

    /** The event of a job written as `job`, whatever became of it since. */
    async deliver(uid, job) {
      await omega.functions.omega_usersSignupOnWrite(writtenEvent(`users-signups/${uid}`, job, projectId));
    },

    /** The event of each account's job as it stands, one per uid named, all handed over at the same moment. */
    async work(...uids) {
      const jobs = await Promise.all(uids.map((uid) => read(`users-signups/${uid}`)));
      jobs.forEach((job, at) => assert.ok(job, `${uids[at]} has a job`));

      await Promise.all(uids.map((uid, at) => lane.deliver(uid, jobs[at])));
    },

    /** The frequent cron, as Google Scheduler calls it, waited for until it ended. */
    async cron() {
      const headers = { 'X-CloudScheduler-JobName': 'firebase-schedule-omega_cronFrequent', 'X-CloudScheduler-ScheduleTime': new Date().toISOString() };
      const { status, text } = await serveOnce(omega.functions.omega_cronFrequent, { path: '/', method: 'POST', body: {}, headers });
      assert.strictEqual(status, 200, text);
    },

    /** The account's record, or undefined. */
    record: (uid) => read(`users/${uid}`),

    /** The account's job, or undefined. */
    job: (uid) => read(`users-signups/${uid}`),

    /** Every mail made for the account so far, sent now or later, each by what names it. */
    async mails(uid) {
      const { email } = accountOf(uid);
      const sent = capture.readCaptured(omega).filter(({ to }) => to.includes(email)).map(({ subject }) => subject);
      const queued = [...await all()]
        .filter(([docPath, { settings }]) => docPath.startsWith('emails-queue/') && [uid, email].includes(settings.to))
        .map(([, { settings }]) => settings.categories.join('+'));

      return [...sent, ...queued];
    },
  };

  return lane;
}

/** That each mail was made once, the welcome among them. */
function assertMailedOnce(mails, { welcome }) {
  assert.ok(mails.includes(welcome), `the welcome mail is made: ${JSON.stringify(mails)}`);
  assert.deepStrictEqual(mails, [...new Set(mails)], 'and no mail twice');
}

module.exports = { signupLane, person, idTokenOf, tokenHolding, assertMailedOnce, TICKS, CREATED, BROWSER, ACTIVITY };
