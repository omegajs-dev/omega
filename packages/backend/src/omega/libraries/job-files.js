/**
 * The files of a background job: what is too big for its document stands in the project's own
 * storage, `background-jobs/<id>/<name>`, until the job has ended. The daily job removes
 * whatever is left there (events/cron/daily/prune-jobs.js).
 */
const path = require('path');
const { stat } = require('node:fs/promises');
const jetpack = require('fs-jetpack');
const { JOBS } = require('@omega.js/client/modules/background-job.js');
const { bucketOf, needBucket, storeError, unlessNoBucket, dropFolder } = require('./bucket.js');

// No job runs a day after it came in: a second run begins within the hour
const FILE_HOURS = 24;

const folderOf = (id) => `${JOBS}/${id}/`;

/**
 * Store a job's files.
 * @param {object} options
 * @param {object} options.omega - The Omega instance
 * @param {string} options.id - The job's id
 * @param {Object<string, string|Buffer>} options.files - Each file by its name: a path, or what is in it
 * @returns {Promise<Object<string, { size: number }>>} What the job's document says of them
 * @throws {Error} When the project has no bucket, or a file cannot be read or stored
 */
async function keepFiles({ omega, id, files }) {
  const bucket = needBucket(omega);

  // Each is waited for, so whoever removes them after a failure finds them all
  const kept = await Promise.allSettled(Object.entries(files).map(async ([name, file]) => {
    const destination = `${folderOf(id)}${name}`;

    if (Buffer.isBuffer(file)) {
      await bucket.file(destination).save(file, { resumable: false });

      return [name, { size: file.length }];
    }

    // The ending says what is in a file, and the name of an uploaded one has none
    const metadata = { metadata: { extension: path.extname(file) } };
    const { size } = await stat(file);
    await bucket.upload(file, { destination, resumable: false, metadata });

    return [name, { size }];
  }));

  const failure = kept.find(({ status }) => status === 'rejected')?.reason;

  if (failure) {
    throw storeError(failure);
  }

  return Object.fromEntries(kept.map(({ value }) => value));
}

/**
 * Fetch a job's files into the folder of its run.
 * @param {object} options
 * @param {object} options.ctx - The run's own Context
 * @param {object} options.job - The job
 * @returns {Promise<Object<string, string>>} The path of each on this machine, by its name
 */
async function fetchFiles({ ctx, job }) {
  if (!job.files) {
    return {};
  }

  const bucket = needBucket(ctx.omega);
  jetpack.dir(ctx.tmpdir);

  const fetched = await Promise.all(Object.keys(job.files).map(async (name, index) => {
    const file = bucket.file(`${folderOf(job.id)}${name}`);
    const [{ metadata }] = await file.getMetadata();

    // A form's sender names its fields, so no such name may lead out of the folder
    const local = `${index}-${name}${metadata?.extension ?? ''}`.replace(/[^\w.-]/g, '_');
    const destination = path.join(ctx.tmpdir, local);
    await file.download({ destination });

    return [name, destination];
  }));

  return Object.fromEntries(fetched);
}

/**
 * Remove a job's files. There may be none.
 * @param {object} options
 * @param {object} options.omega - The Omega instance
 * @param {string} options.id - The job's id
 * @returns {Promise<void>}
 */
async function dropFiles({ omega, id }) {
  await dropFolder(omega, folderOf(id));
}

/**
 * Remove the files of every job that came in more than FILE_HOURS ago.
 * @param {object} omega - The Omega instance
 * @returns {Promise<number>} How many were removed
 */
async function dropOldFiles(omega) {
  const bucket = bucketOf(omega);

  if (!bucket) {
    return 0;
  }

  const [files] = await bucket.getFiles({ prefix: `${JOBS}/` }).catch(unlessNoBucket) ?? [[]];
  const oldest = Date.now() - (FILE_HOURS * 60 * 60 * 1000);
  const old = files.filter(({ metadata }) => Date.parse(metadata.timeCreated) < oldest);

  await Promise.all(old.map((file) => file.delete({ ignoreNotFound: true })));

  return old.length;
}

module.exports = { FILE_HOURS, keepFiles, fetchFiles, dropFiles, dropOldFiles };
