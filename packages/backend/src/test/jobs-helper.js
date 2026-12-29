/**
 * The `jobs` ctx extra of the backend `emulator` layer: runs one background job in the suite's
 * own process, so what the suite puts in the place of a model's server counts for it too.
 */
const { JOBS, shownJob } = require('@omega.js/client/modules/background-job.js');

/**
 * Create the jobs helper for running background jobs
 * @param {object} omega - The run's instance
 * @param {object} ctx - A Context on it
 * @returns {object} The helper
 */
function createJobsHelper(omega, ctx) {
  return {
    /**
     * Run a job's file to its end, once. It counts no use
     * @param {string} name - The job's name (e.g., 'essay')
     * @param {object} data - What its file is called with
     * @param {object} options - `uid`, whose job it is (default: a visitor's), and `files`, as `ctx.jobs.start()` takes them
     * @returns {Promise<{id: string, status: string, progress: *, result: *, error: string|null}>} What a page would get
     * @throws {Error} When no file has that name, or no account that uid
     */
    async run(name, data = {}, { uid = null, files = null } = {}) {
      // Loaded here: a suite that runs no job needs none of it
      const { findJob, writeValue, newJob, runJob } = require('../omega/libraries/background-job.js');
      const { keepFiles } = require('../omega/libraries/job-files.js');

      if (!findJob(omega, name)) {
        throw new Error(`No job named ${name}: src/jobs/${name}.js does not exist`);
      }

      const ref = omega.firebase.admin.firestore().collection(JOBS).doc();
      const { id } = ref;
      const kept = files ? await keepFiles({ omega, id, files }) : null;
      const owner = ctx.forUser(uid);

      // The emulator's own trigger starts on `pending` alone
      const job = newJob({ ctx: owner, id, name, data: writeValue(data), files: kept, status: 'processing' });

      await ref.set(job);
      await runJob({ ctx: owner, omega, ref, job });

      const ended = (await ref.get()).data();

      if (!ended) {
        throw new Error(`The job ${name} did not run: there is no account users/${uid}`);
      }

      return shownJob(ended);
    },
  };
}

module.exports = { createJobsHelper };
