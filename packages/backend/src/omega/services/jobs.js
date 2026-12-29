/**
 * Jobs: the request service that starts background jobs (`ctx.jobs`), for work that takes longer
 * than the 60 seconds a request has:
 *
 *   const job = await ctx.jobs.start('essay', { topic: data.topic }, { feature: 'essays' });
 *
 * It stores the job and answers its id at once. A Firestore trigger then runs its file,
 * `src/jobs/essay.js` (libraries/background-job.js). docs/backend/background-jobs.md
 */
const { JOBS } = require('@omega.js/client/modules/background-job.js');
const { MAX_BYTES, findJob, writeValue, newJob, titleOf, bytesOf } = require('../libraries/background-job.js');
const { keepFiles, dropFiles } = require('../libraries/job-files.js');

const NEEDS_FUNCTIONS = 'Background jobs need Cloud Functions: this backend runs as a server';
const THIRD_PERSON = 'A job\'s use is counted on its owner or on a visitor\'s address, not on another account';
const TOO_LARGE = `This is too large to start: a job takes ${MAX_BYTES / 1000} KB at most`;

/**
 * The background jobs of the account its context names.
 */
class Jobs {
  /**
   * @param {object} ctx - The Context: its account, `ctx.uid`, is the owner of each job, or nobody
   */
  constructor(ctx) {
    this.ctx = ctx;
  }

  /**
   * Start a job. When it cannot be stored, nothing is, and the use is given back.
   * @param {string} name - Its file in the brand's `src/jobs/`, else in omega's own
   * @param {object} [data] - What the file is called with, 200 KB of JSON at most. The page can read it
   * @param {object} [options] - `feature` is the counted feature it uses, `amount` times (default 1)
   * @param {object} [options.usage] - The counter (default `ctx.usage`): the owner's or a visitor's
   * @param {function(object, string): *} [options.store] - Writes a record of the brand's own with the
   *   job's id, in the same transaction. It may run twice, so it does nothing else
   * @param {Object<string, string|Buffer>} [options.files] - Bigger things, by name: a path or what is in it
   * @returns {Promise<string>} The job's id
   */
  async start(name, data = {}, { feature, amount = 1, usage = this.ctx.usage, store, files } = {}) {
    const { ctx } = this;
    const { omega } = ctx;

    if (omega.options.projectType === 'custom') {
      throw new Error(NEEDS_FUNCTIONS);
    }

    if (!findJob(omega, name)) {
      throw new Error(`No job named ${name}: src/jobs/${name}.js does not exist`);
    }

    const json = writeValue(data);

    if (bytesOf(json) > MAX_BYTES) {
      throw ctx.report(TOO_LARGE, { code: 413 });
    }

    const use = feature ? this.#useOf({ feature, amount, usage }) : null;

    if (use) {
      await usage.consume(feature, amount);
    }

    const firestore = omega.firebase.admin.firestore();
    const ref = firestore.collection(JOBS).doc();
    const { id } = ref;
    const hasFiles = Object.keys(files ?? {}).length > 0;

    try {
      const kept = hasFiles ? await keepFiles({ omega, id, files }) : null;
      const job = newJob({ ctx, id, name, data: json, files: kept, use });

      await firestore.runTransaction(async (transaction) => {
        await store?.(transaction, id);
        transaction.create(ref, job);
      });

      ctx.log(`${titleOf(job)} is stored: ${bytesOf(json)} bytes, ${Object.keys(kept ?? {}).length} file(s)`);
    } catch (e) {
      // Neither may hide why the job did not start
      await Promise.all([
        hasFiles && dropFiles({ omega, id }).catch((error) => ctx.report(error)),
        use && usage.consume(feature, -amount).catch((error) => ctx.report(error)),
      ]);

      throw e;
    }

    return id;
  }

  // What the job's document says of its counted use, for a failure to give it back
  #useOf({ feature, amount, usage }) {
    if (usage.key) {
      return { feature, amount, uid: null, key: usage.key, ...(usage.claimed && { claimed: true }) };
    }

    if ((usage.uid || usage.ctx.user.auth.uid) !== this.ctx.uid) {
      throw new Error(THIRD_PERSON);
    }

    return { feature, amount, uid: this.ctx.uid, key: null };
  }
}

module.exports = Jobs;
