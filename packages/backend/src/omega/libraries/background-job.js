/**
 * A background job: work that takes longer than a request may. `ctx.jobs.start()` stores one in
 * `background-jobs/{id}` (services/jobs.js), and its trigger hands it to runJob(), which calls the
 * job's file and writes how it stands on that one document. failJob() is its one bad end.
 *
 * No line here holds `data`, a part, a `result` or a file: they are a person's own words.
 * docs/backend/background-jobs.md
 */
const jetpack = require('fs-jetpack');
const { levelFile } = require('@omega.js/config');
const { isPlainObject } = require('@omega.js/config/merge');
const { PART_SECONDS, readValue } = require('@omega.js/client/modules/background-job.js');
const { stamp } = require('@omega.js/client/modules/stamp.js');
const Context = require('../context.js');
const { User } = require('../helpers/account.js');
const { redactTextForLog } = require('../helpers/log-redaction.js');
const { FRAMEWORK_JOBS_DIR } = require('../framework-dirs.js');
const { inTime } = require('./in-time.js');
const { dropFiles, fetchFiles } = require('./job-files.js');
const { loadJob } = require('./load-handler.js');
const { providerPath } = require('./load-provider.js');
const { lookUp } = require('./look-up.js');
const { disabledAccountError } = require('./user-doc.js');

// Google ends a function that reacts to a document after 540 seconds, so what is left is for the end
const JOB_LIMIT_SECONDS = 530;

// The wait before a job's first part, so there is a sentence to show
const FIRST_PART_SECONDS = 1;

// Google hands a function an event of 512 KB at most. The biggest one that starts a job is that of
// a job put back after a cut: its data twice, before and after, and its last part once, since the
// sweep empties that. Both are measured as the JSON that stands in the document
const MAX_BYTES = 200 * 1000;
const PART_BYTES = 100 * 1000;

// How long a job is kept
const KEEP_DAYS = 7;

const TOOK_TOO_LONG = 'This took too long and was stopped. Please try again.';
const CUT_OFF = 'This was cut off twice and was stopped. Please try again.';

/**
 * Find a job's file: the brand's own, else omega's.
 * @param {object} omega - The Omega instance
 * @param {string} name - The job's name: lowercase letters, digits and hyphens
 * @returns {string|null} Its absolute path, null when no file has that name
 */
function findJob(omega, name) {
  let file;

  try {
    file = providerPath('', name);
  } catch (e) {
    // A name no file may have
    return null;
  }

  // No brand and no company root: this runs in the deployed function, where neither folder is
  return levelFile(file, { targetRoot: `${omega.cwd}/jobs`, frameworkRoot: FRAMEWORK_JOBS_DIR })?.path ?? null;
}

/**
 * A job's data, a part or its result as the JSON its document holds. What JSON would drop, or
 * change without a word, is an error, for it would not come back as it was.
 * @param {*} value
 * @returns {string}
 * @throws {TypeError} Naming the kind of the value, and none of its words
 */
function writeValue(value) {
  const refuse = (what) => { throw new TypeError(`JSON cannot hold ${what}`); };

  return JSON.stringify(value, function (name, held) {
    // A field that is undefined is one that is not there
    if (held === undefined && (value === undefined || Array.isArray(this))) {
      refuse('undefined');
    }

    if (['function', 'symbol'].includes(typeof held)) {
      refuse(`a ${typeof held}`);
    }

    if (typeof held === 'number' && !Number.isFinite(held)) {
      refuse(`${held}`);
    }

    if (typeof held === 'object' && held !== null && !Array.isArray(held) && !isPlainObject(held)) {
      refuse(`an instance of ${held.constructor.name}`);
    }

    return held;
  });
}

/**
 * A job as its file gets it: its document, the values read back.
 * @param {object} document
 * @returns {object}
 */
function readJob(document) {
  const { data, progress, result } = document;

  return { ...document, data: readValue(data), progress: readValue(progress), result: readValue(result) };
}

/**
 * A new job's document, in its one shape.
 * @param {object} options
 * @param {object} options.ctx - The Context whose account it belongs to
 * @param {string} options.id - The document's id
 * @param {string} options.name - The job's name
 * @param {string} options.data - What its file is called with, as writeValue() answered it
 * @param {object|null} [options.files] - What keepFiles() answered
 * @param {object|null} [options.use] - The counted use a failure gives back
 * @param {'pending'|'processing'} [options.status] - `pending` is what the trigger starts on
 * @returns {object}
 */
function newJob({ ctx, id, name, data, files = null, use = null, status = 'pending' }) {
  const { updated, tag } = ctx.metadata({ tag: `background-jobs/${name}` });

  return {
    id,
    name,
    owner: ctx.uid,
    status,
    data,
    files,
    progress: null,
    result: null,
    error: null,
    use,
    retryCount: 0,
    metadata: { created: updated, updated, completed: null, tag },
  };
}

/**
 * Run a job that is `processing` to its end. It rejects only when that end could not be stored:
 * the sweep then finds the job as it stands.
 * @param {object} options
 * @param {object} options.ctx - The Context of whoever runs it
 * @param {object} options.omega - The Omega instance
 * @param {object} options.ref - The job's document
 * @param {object} options.job - The job, as it stood when it was taken
 * @returns {Promise<void>}
 */
async function runJob({ ctx, omega, ref, job }) {
  const own = await contextOf({ ctx, job });

  if (!own) {
    await removeJob({ ctx, ref, job });
    return;
  }

  // The same answer as refusalOf(), which the sweep asks
  const refusal = disabledAccountError(own.user);

  if (refusal) {
    await failJob({ ctx: own, ref, error: refusal });
    return;
  }

  const startedAt = Date.now();
  const progress = createProgress({ ctx: own, ref });
  const lasted = () => `after ${((Date.now() - startedAt) / 1000).toFixed(1)}s, ${progress.count()} part(s) written`;

  own.log(`${titleOf(job)} started, run ${job.retryCount + 1}: ${bytesOf(job.data)} bytes, ${Object.keys(job.files ?? {}).length} file(s)`);

  try {
    const answer = await inTime(work({ ctx: own, omega, job, progress }), { limit: JOB_LIMIT_SECONDS * 1000, late: TOOK_TOO_LONG });
    const result = writeValue(answer ?? null);

    await ref.update({
      status: 'completed',
      progress: await progress.end(),
      result,
      use: null,
      'metadata.updated': stamp(),
      'metadata.completed': stamp(),
    });

    own.log(`${titleOf(job)} completed ${lasted()}: ${bytesOf(result)} bytes`);
    await letFilesGo({ ctx: own, job });
  } catch (e) {
    await progress.end();
    own.log(`${titleOf(job)} did not end well ${lasted()}`);

    if (!await failJob({ ctx: own, ref, error: e })) {
      own.warn(`${titleOf(job)} is gone or over already, so its error reaches nobody:`, redactTextForLog(e));
      await letFilesGo({ ctx: own, job });
    }
  } finally {
    // It is the memory of an instance that runs more jobs
    jetpack.remove(own.tmpdir);
  }
}

/** Call the job's file with all it gets. */
async function work({ ctx, omega, job, progress }) {
  const file = findJob(omega, job.name);

  if (!file) {
    throw new Error(`No job named ${job.name}: src/jobs/${job.name}.js does not exist`);
  }

  const { handler } = loadJob(file);
  const files = await fetchFiles({ ctx, job });

  const read = readJob(job);

  return handler({ ctx, omega, user: ctx.user, data: read.data, job: read, files, progress: progress.report });
}

/**
 * End a job as `failed`, with what its file's `failed` writes on a record of the brand's own in
 * the same write. Only the call that ends it gives the counted use back and reports the error.
 * @param {object} options
 * @param {object} options.ctx - The Context of whoever ends it
 * @param {object} options.ref - The job's document
 * @param {*} [options.error] - What ended it (default: that it was cut off twice)
 * @returns {Promise<boolean>} Whether this call ended it: false for one that is over, or gone
 */
async function failJob({ ctx, ref, error = new Error(CUT_OFF) }) {
  const { omega } = ctx;
  const found = (await ref.get()).data();

  if (!isOpen(found)) {
    return false;
  }

  const own = await contextOf({ ctx, job: found });

  if (!own) {
    await removeJob({ ctx, ref, job: found });
    return false;
  }

  const failure = error instanceof Error ? error : new Error(`${error}`);
  const end = (failed) => omega.firebase.admin.firestore().runTransaction(async (transaction) => {
    const job = (await transaction.get(ref)).data();

    if (!isOpen(job)) {
      return null;
    }

    const read = { ...readJob(job), error: failure.message };
    await failed?.({ ctx: own, omega, user: own.user, data: read.data, job: read, transaction });

    transaction.update(ref, {
      status: 'failed',
      error: failure.message,
      progress: null,
      use: null,
      'metadata.updated': stamp(),
      'metadata.completed': stamp(),
    });

    return job;
  });

  // A `failed` that throws, or writes what Firestore refuses, must not keep the job open
  const job = await end(failedOf({ ctx: own, job: found })).catch((e) => {
    own.report(e);
    return end();
  });

  if (!job) {
    return false;
  }

  own.report(failure);
  own.log(`${titleOf(job)} failed`);

  await Promise.all([giveBack({ ctx: own, use: job.use }), letFilesGo({ ctx: own, job })]);

  return true;
}

/**
 * What a job tells of its value so far: the first part after FIRST_PART_SECONDS, then one every
 * PART_SECONDS at most, always the newest, and never two at a time.
 * @param {object} options
 * @param {object} options.ctx - The job's own Context
 * @param {object} options.ref - The job's document
 * @returns {{ report: function(*): void, end: function(): Promise<string|null>, count: function(): number }}
 *   `report(value)` never waits and never throws. `end()` waits for a write under way and answers
 *   the newest part as JSON, for the last write of the job. `count()` is how many were written.
 */
function createProgress({ ctx, ref }) {
  // The value told last, and the newest one that can be stored, as JSON
  let newest;
  let isNews = false;
  let part = null;

  let timer = null;
  let writing = null;
  let written = 0;
  let hasBegun = false;
  let isOver = false;
  const warned = new Set();

  // Each trouble once: the parts of a job come every few seconds, and share it
  function warn(line) {
    if (!warned.has(line)) {
      warned.add(line);
      ctx.warn(`Background job ${ref.id}: ${line}`);
    }
  }

  function read() {
    if (!isNews) {
      return part;
    }

    isNews = false;

    try {
      const json = writeValue(newest);

      if (bytesOf(json) > PART_BYTES) {
        warn(`a part over ${PART_BYTES / 1000} KB is left out`);
      } else {
        part = json;
      }
    } catch (e) {
      // Undefined, a function, a circle
      warn('a part that is no value for JSON is left out');
    }

    return part;
  }

  async function write() {
    hasBegun = true;
    await writing;

    if (isOver) {
      return;
    }

    if (!isNews) {
      timer = null;
      return;
    }

    timer = setTimeout(write, PART_SECONDS * 1000);
    const last = part;

    if (read() === last) {
      return;
    }

    writing = ref.update({ progress: part, 'metadata.updated': stamp() }).then(() => {
      written += 1;
    }, (e) => {
      warn(`a part was not written: ${redactTextForLog(e.message)}`);
    });
  }

  return {
    report(value) {
      newest = value;
      isNews = true;

      if (!isOver) {
        timer ??= setTimeout(write, hasBegun ? 0 : FIRST_PART_SECONDS * 1000);
      }
    },

    async end() {
      isOver = true;
      clearTimeout(timer);
      await writing;

      return read();
    },

    count: () => written,
  };
}

/**
 * The Context a job runs with: its owner is the caller, a visitor is told apart by the job's id.
 * @param {object} options - `ctx`, whoever runs or ends the job, and the `job`
 * @returns {Promise<Context|null>} null when the owner's account is gone
 */
async function contextOf({ ctx, job }) {
  const { omega } = ctx;
  const options = { uid: job.owner, callerId: job.id, functionName: ctx.meta.name };

  if (!job.owner) {
    return new Context(omega, {}, options);
  }

  const ref = omega.firebase.admin.firestore().doc(`users/${job.owner}`);
  const account = (await lookUp(() => ref.get())).data();

  return account ? new Context(omega, {}, { ...options, user: new User(account, { uid: job.owner }) }) : null;
}

/**
 * Why a job is neither run nor started again: its account was turned off since it was stored.
 * @param {object} options - `ctx`, whoever asks, and the `job`
 * @returns {Promise<Error|null>} The error the job ends with, null for one that goes on
 */
async function refusalOf({ ctx, job }) {
  return disabledAccountError((await contextOf({ ctx, job }))?.user);
}

/** Remove the job of an account that is gone. */
async function removeJob({ ctx, ref, job }) {
  await ref.delete();
  await letFilesGo({ ctx, job });
  ctx.log(`${titleOf(job)} is removed: its account is gone`);
}

/** The brand's own words on a bad end, none for a file that cannot be read: that is an error of its own run. */
function failedOf({ ctx, job }) {
  try {
    return loadJob(findJob(ctx.omega, job.name)).failed;
  } catch (e) {
    ctx.warn(`${titleOf(job)} has no file to read, so its failed() is not called:`, redactTextForLog(e.message));
    return undefined;
  }
}

/** Give a counted use back, on the counter it was counted on. */
async function giveBack({ ctx, use }) {
  if (!use) {
    return;
  }

  const counter = use.uid
    ? ctx.usage.forUser(use.uid)
    : Object.assign(ctx.usage.forKey(use.key), { claimed: Boolean(use.claimed) });

  await counter.consume(use.feature, -use.amount).catch((e) => ctx.report(e));
}

/** Remove a job's files with its end. Those that cannot go now go with the daily job. */
async function letFilesGo({ ctx, job }) {
  if (job.files) {
    await dropFiles({ omega: ctx.omega, id: job.id }).catch((e) => ctx.report(e));
  }
}

const isOpen = (job) => ['pending', 'processing'].includes(job?.status);

// How a line names a job
const titleOf = (job) => `Background job ${job.name} (${job.id}) of ${job.owner || 'a visitor'}`;

const bytesOf = (json) => Buffer.byteLength(json);

module.exports = {
  MAX_BYTES,
  KEEP_DAYS,
  findJob,
  writeValue,
  newJob,
  runJob,
  refusalOf,
  failJob,
  titleOf,
  bytesOf,
};
