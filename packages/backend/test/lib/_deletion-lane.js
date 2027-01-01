/**
 * The deletion of a person, each step run by itself, over a project of the case's own on the
 * emulators: the night that ends an account that has waited, Google's word of the deleted account,
 * the job it starts, and the sweep that starts the job once more later. It stands on
 * _signup-lane.js, whose steps it has too. `_`-prefixed: a helper, never a suite.
 */
const { captureConsole } = require('@omega.js/backend/test');
const Context = require('../../dist/omega/context.js');
const { loadHandler } = require('../../dist/omega/libraries/load-handler.js');
const { deepMerge } = require('../../dist/vendor/config/merge.js');
const { MINUTE } = require('./_jobs-lane.js');
const { render } = require('./_own-omega.js');
const { signupLane, person } = require('./_signup-lane.js');

const DELETIONS = 'users-deletions';
const DELETE_USER = { route: 'omega/user', method: 'DELETE', body: {} };
const addressOf = (uid) => `${uid}@example.com`;
const isOwnJob = (docPath) => docPath.startsWith(`${DELETIONS}/`);

/** An account's record, with `data` laid over it. */
const recordOf = (uid, data = {}) => ({ owner: uid, auth: { uid, email: addressOf(uid) }, ...data });

/**
 * A project of the case's own, and the steps of a deletion in it.
 * @param {object} t - The case
 * @param {object} [options] - signupLane's own, and `records`, what the brand's config says of its collections
 * @returns {Promise<object>} signupLane's answer, `bucket`, `reported`, what Sentry heard, and the calls below
 */
async function deletionLane(t, { records = {}, people = [person('ada'), person('ben')], ...options } = {}) {
  const lane = await signupLane(t, { people, ...options });
  const { omega, admin } = lane;
  const bucket = admin.storage().bucket();
  const reported = [];
  const delivered = [];
  const written = captureConsole(t, ['log', 'warn', 'error'], { raw: true });
  let isClockMoved = false;

  omega.config.records = deepMerge(omega.config.records, records);
  omega.config.cloud = { ...omega.config.cloud, config: { ...omega.config.cloud.config, storageBucket: bucket.name } };
  // Sentry is a cloud, so a report stops here
  omega.sentry = { captureException: ({ message }) => reported.push(message), captureMessage: (message) => reported.push(message) };

  return Object.assign(lane, {
    bucket,
    reported,
    delivered,

    /** The lines of one level that hold `words`. */
    said: (level, words) => written[level].map((args) => args.map(render).join(' ')).filter((line) => line.includes(words)),

    /** The account is deleted, and its job runs: the first look. */
    async forget(uid = 'ada') {
      await lane.deleted(uid);
      await lane.erase(uid);
    },

    /** The case goes on this many minutes later. */
    later(minutes) {
      const now = Date.now() + (minutes * MINUTE);
      if (isClockMoved) t.mock.timers.setTime(now);
      else t.mock.timers.enable({ apis: ['Date'], now });
      isClockMoved = true;
    },

    /** The nightly job of the accounts that wait, alone, this many days after the last thing the case did. */
    async nightIn(days = 0) {
      if (days) lane.later(days * 24 * 60);
      const nightly = loadHandler(require.resolve('../../dist/omega/events/cron/daily/waiting-deletions.js'));
      await nightly({ ctx: new Context(omega), omega, context: {} });
    },

    /** The sweep comes by this many minutes later, and the job it starts runs. */
    async sweepIn(minutes, uid = 'ada') {
      lane.later(minutes);
      await lane.cron();
      await lane.erase(uid);
    },

    /** The second look, 66 minutes after the first. */
    lookAgain: (uid) => lane.sweepIn(66, uid),

    /** Google tells the backend of the deleted account once more. */
    async toldAgain(uid = 'ada') {
      await omega.functions.omega_authOnDelete.run({ user: { uid, email: addressOf(uid) }, context: { eventType: 'providers/firebase.auth/eventTypes/user.delete', params: {} } });
    },

    /**
     * Do `work` as production does it, whose mails go out and leave a copy in `emails`. SendGrid is
     * a cloud, so its one call is answered here, and `delivered` keeps what it was handed.
     */
    async inProduction(work) {
      const { env } = omega.options;
      const { client } = omega.require('@sendgrid/mail');
      const { mock } = t.mock.method(client, 'request', async ({ body }) => {
        delivered.push(body);
        return [{ statusCode: 202, headers: { 'x-message-id': `message-${delivered.length}` }, body: '' }, ''];
      });
      delete env.GCLOUD_PROJECT;
      Object.assign(env, { OMEGA_ENVIRONMENT: 'production', SENDGRID_API_KEY: 'SG.key-of-the-case' });

      try {
        return await work();
      } finally {
        env.OMEGA_ENVIRONMENT = 'testing';
        mock.restore();
      }
    },

    /** The deletion's own job, or undefined. */
    deletion: (uid = 'ada') => lane.read(`${DELETIONS}/${uid}`),

    /** The path of every document there is, but for the count of the accounts and the deletions' own jobs. */
    left: async () => [...(await lane.all()).keys()].filter((docPath) => docPath !== 'meta/stats' && !isOwnJob(docPath)).sort(),

    /** The path of every document that holds the person's id or address, but for the deletion's own job. */
    naming: async (uid = 'ada') => [...await lane.all()]
      .filter(([docPath, data]) => !isOwnJob(docPath) && [`"${uid}"`, addressOf(uid)].some((words) => JSON.stringify(data).includes(words)))
      .map(([docPath]) => docPath),

    /** The names of the files the bucket holds. */
    files: async () => (await bucket.getFiles())[0].map(({ name }) => name).sort(),
  });
}

/**
 * Answer the call DELETE /user makes to end every session. Any other request is real.
 * @param {object} t - The case
 * @returns {function(): number} How often the call came so far
 */
function answerSessions(t) {
  const real = globalThis.fetch;
  let calls = 0;

  t.mock.method(globalThis, 'fetch', async (address, init) => {
    // By its path alone: the client adds a query to every address
    if (new URL(address).pathname !== '/omega/user/sessions') return real(address, init);

    calls += 1;
    return Response.json({});
  });

  return () => calls;
}

module.exports = { deletionLane, answerSessions, recordOf, addressOf, DELETE_USER, DELETIONS };
