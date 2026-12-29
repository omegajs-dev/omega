/**
 * Background jobs of a case's own, over a project of its own on the emulator: a real instance
 * whose `jobs/` folder holds the case's files, the start as a route makes it, the event of a
 * job's document, and the two crons that look after jobs. No function of the run answers its
 * documents, so a case decides when a job runs, and how often.
 * A job's file is really found and loaded; what it does is a function of the case's (`jobFile`).
 * `_`-prefixed: a helper, never a suite.
 */
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { emulator, writeTree } = require('@omega.js/backend/test');
const { stamp } = require('@omega.js/client/modules/stamp.js');
const Context = require('../../dist/omega/context.js');
const events = require('../../dist/omega/events.js');
const { loadHandler } = require('../../dist/omega/libraries/load-handler.js');
const { failWrites } = require('./_firestore-faults.js');
const { ownFirestore } = require('./_own-firestore.js');
const { ownOmega, ownContext } = require('./_own-omega.js');

const JOBS = 'background-jobs';
const EVENTS = path.join(__dirname, '..', '..', 'dist', 'omega', 'events');
const MINUTE = 60 * 1000;

// Four essays and a thousand words a month, on the plan everybody here is on
const CONFIG = {
  features: {
    essays: { name: 'Essays', usage: { pace: false } },
    words: { name: 'Words', usage: { pace: false } },
  },
  payment: { products: [{ id: 'basic', name: 'Basic', type: 'subscription', features: { essays: 4, words: 1000 } }] },
};

/** An account's record, with `data` laid over it. */
const personOf = (uid, data = {}) => ({
  auth: { uid, email: `${uid}@example.com` },
  subscription: { product: { id: 'basic' }, status: 'active' },
  usage: {},
  ...data,
});

/** A feature's stored numbers after `times` uses this month. */
const usedTimes = (feature, times) => ({ usage: { [feature]: { monthly: times, daily: times, total: times, last: stamp() } } });

/** The three numbers a feature stands at, 0 for one nobody has used. */
const numbersOf = ({ monthly = 0, daily = 0, total = 0 } = {}) => [monthly, daily, total];

/**
 * The text of a job's file, whose work is the case's own function of that name (`lane.work`).
 * @param {string} name - The job's name.
 * @param {object} [says] - `failed`, whether it exports one, the case's `work.failed`, and its `fromPage`.
 * @returns {string}
 */
function jobFile(name, { failed = false, fromPage } = {}) {
  return [
    `export default (job) => job.omega.work[${JSON.stringify(name)}](job);`,
    ...(failed ? ['export const failed = (job) => job.omega.work.failed(job);'] : []),
    ...(fromPage ? [`export const fromPage = ${JSON.stringify(fromPage)};`] : []),
    '',
  ].join('\n');
}

/** The headers of a visitor's request, as Google names their address. */
const from = (address) => ({ 'x-forwarded-for': address });

/** A value as a job's document holds it: as JSON, or null for none. */
const asStored = (value) => (value === null ? null : JSON.stringify(value));

/** What a job's document says, each value read back as its writer had it. */
const readBack = (job) => job && { ...job, data: JSON.parse(job.data), progress: JSON.parse(job.progress), result: JSON.parse(job.result) };

/** A job of Ada's as its start stored it, `fields` laid over it: `data`, `progress` and `result` as the values they are. */
const jobDoc = (id, { data = { topic: 'Bees' }, progress = null, result = null, ...fields } = {}) => ({
  id,
  name: 'essay',
  owner: 'ada',
  status: 'pending',
  data: asStored(data),
  files: null,
  progress: asStored(progress),
  result: asStored(result),
  error: null,
  use: { feature: 'essays', amount: 1, uid: 'ada', key: null },
  retryCount: 0,
  metadata: { created: stamp(), updated: stamp(), completed: null, tag: 'the-start' },
  ...fields,
});

/**
 * What Google's event of a write of a job does, waited for.
 * @param {object} omega - The instance whose function it calls
 * @param {object} after - The job's document as the write left it, a snapshot
 * @returns {Promise<void>}
 */
const runEvent = (omega, after) => events.run(omega, path.join(EVENTS, 'firestore', 'background-jobs', 'on-write.js'), {
  change: { before: { data: () => undefined }, after }, context: { params: { id: after.id } },
});

/**
 * Open the project, and the instance over it.
 * @param {object} t - The case
 * @param {object} [options] - `docs`, the documents beside the accounts of `people`, by path; `config`, more
 *   top-level config keys; `env`, vars of the instance; `bucket`, whether the project has one of the case's own
 * @param {Object<string, Function>} [options.work] - What each job does, by its name, and `failed`
 * @param {Object<string, string>} [options.files] - The brand's files, by path in its functions folder
 * @returns {Promise<object>} ownFirestore's answer, `omega`, `work`, `reported` (what Sentry heard), and the
 *   calls documented on each below
 */
async function jobsLane(t, { work = {}, files = { 'jobs/essay.js': jobFile('essay') }, docs = {}, people = ['ada'], config = {}, env, bucket = false } = {}) {
  const records = { ...Object.fromEntries(people.map((uid) => [`users/${uid}`, personOf(uid)])), ...docs };
  const own = await ownFirestore({ docs: records, authUids: people });
  const { admin } = own;
  const { admin: root } = await emulator();
  const storageBucket = bucket ? `jobs-${randomUUID()}.appspot.com` : undefined;
  const tree = writeTree(Object.fromEntries(Object.entries(files).map(([file, text]) => [`dist/${file}`, text])), 'omega-jobs-');
  const omega = ownOmega({
    admin,
    env,
    cwd: path.join(tree, 'dist'),
    config: { ...CONFIG, cloud: { provider: 'firebase', config: { projectId: own.projectId, storageBucket } }, ...config },
  });
  const reported = [];
  // The case's own looks: taken now, so no fault it lays on the client later meets them
  const docOf = admin.firestore().doc.bind(admin.firestore());
  const read = async (docPath) => (await docOf(docPath).get()).data();

  admin.storage = () => root.storage();
  omega.work = work;
  // Sentry is a cloud, so a report stops here
  omega.sentry = { captureException: (error) => reported.push(error.message) };
  if (bucket) t.after(() => root.storage().bucket(storageBucket).deleteFiles({ force: true }));

  const lane = {
    ...own,
    omega,
    work,
    reported,
    read,

    /** The ctx of whoever asks: the person `uid`, a visitor by the `headers` of their request, or with neither a job nobody asked for. */
    asker({ uid, headers = uid && from('203.0.113.9') } = {}) {
      return ownContext(omega, headers ? { req: { method: 'POST', headers, query: {}, body: {} } } : undefined, { user: uid && records[`users/${uid}`] }).ctx;
    },

    /** Ada starts a job: its id. */
    start: (name = 'essay', data = { topic: 'Bees' }, options = {}) => lane.asker({ uid: 'ada' }).jobs.start(name, data, options),

    /** The visitor these headers name starts one, counted on their address: its id. */
    startAsVisitor(headers) {
      const ctx = lane.asker({ headers });

      return ctx.jobs.start('essay', { topic: 'Bees' }, { feature: 'essays', usage: ctx.usage.forKey(ctx.request.geolocation.ip) });
    },

    /** A job as it stands, each value read back, or undefined. */
    job: async (id) => readBack(await read(`${JOBS}/${id}`)),

    /** A job as its document holds it. */
    stored: (id) => read(`${JOBS}/${id}`),

    /** How many bytes Google's own form of a job's document has, in the JSON that carries it over the web. */
    async sizeOf(id) {
      const answer = await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/v1/projects/${own.projectId}/databases/(default)/documents/${JOBS}/${id}`, { headers: { authorization: 'Bearer owner' } });

      return Buffer.byteLength(JSON.stringify(await answer.json()));
    },

    /** Every job there is, each value read back. */
    jobs: async () => [...await own.all()].filter(([docPath]) => docPath.startsWith(`${JOBS}/`)).map(([, job]) => readBack(job)),

    /** A document of the project, with the times of its writes. */
    snapshot: (docPath) => docOf(docPath).get(),

    /** Google tells the backend of a write of the job as it stands, and waits for the function. */
    deliver: async (id) => runEvent(omega, await lane.snapshot(`${JOBS}/${id}`)),

    /** A job started by Ada and run to its end, counted as an essay: how it stands then. */
    async run(data, options = { feature: 'essays' }) {
      const id = await lane.start('essay', data, options);
      await lane.deliver(id);

      return lane.job(id);
    },

    /** One run of the sweep that starts stopped jobs again. */
    sweep: () => loadHandler(path.join(EVENTS, 'cron', 'frequent', 'sweep-jobs.js'))({ omega, ctx: new Context(omega), context: {} }),

    /** One run of the nightly job that removes old ones. */
    prune: () => loadHandler(path.join(EVENTS, 'cron', 'daily', 'prune-jobs.js'))({ omega, ctx: new Context(omega), context: {} }),

    /** What an account has used of a feature: the month, the day, in all. */
    used: async (uid = 'ada', feature = 'essays') => numbersOf((await read(`users/${uid}`)).usage[feature]),

    /** What each visitor's record says of a feature, by the key it is counted under. */
    usedByVisitors: async (feature = 'essays') => Object.fromEntries([...await own.all()]
      .filter(([docPath]) => docPath.startsWith('usage/') && !docPath.startsWith('usage/signed-out-'))
      .map(([docPath, record]) => [docPath.slice('usage/'.length), numbersOf(record[feature])])),

    /**
     * Every write to a job from now on, each still made: when, and what it set. A `status` tells the
     * write of a start, of a run or of an end from the one of a part.
     */
    writesOf(id) {
      const writes = [];
      failWrites(admin, (docPath, data) => {
        if (docPath === `${JOBS}/${id}`) writes.push({ at: Date.now(), ...data });

        return false;
      });

      return writes;
    },

    /** How many uses everybody who is not signed in has together, today. */
    usedByAll: async () => [...await own.all()].filter(([docPath]) => docPath.startsWith('usage/signed-out-')).reduce((sum, [, { daily }]) => sum + daily, 0),

    /** The names of the files the bucket holds. */
    kept: async () => (await root.storage().bucket(storageBucket).getFiles())[0].map(({ name }) => name),
    bucket: () => root.storage().bucket(storageBucket),
  };

  return lane;
}

module.exports = { jobsLane, jobFile, jobDoc, readBack, runEvent, from, personOf, usedTimes, numbersOf, CONFIG, JOBS, MINUTE };
