/**
 * The project's own storage bucket, whoever keeps a file there: a background job
 * (job-files.js), or omega and a brand for a person, under `owner/<uid>/` (person/files.js,
 * docs/backend/personal-data.md).
 */

const NO_BUCKET = 'The project has no storage bucket: run npx omega manage';

/**
 * The project's bucket, for whoever removes files: with no bucket there are none.
 * @param {object} omega - The Omega instance
 * @returns {object|null} null for a brand that names none
 */
function bucketOf(omega) {
  const name = omega.config.cloud?.config?.storageBucket;

  return name ? omega.firebase.admin.storage().bucket(name) : null;
}

/**
 * The project's bucket, for whoever needs one.
 * @param {object} omega - The Omega instance
 * @returns {object}
 * @throws {Error} For a brand that names none
 */
function needBucket(omega) {
  const bucket = bucketOf(omega);

  if (!bucket) {
    throw new Error(NO_BUCKET);
  }

  return bucket;
}

/**
 * Why a file could not be stored.
 * @param {Error} error - What the storage said
 * @returns {Error} For a bucket that is named and not made yet the command that makes it, else the same
 */
function storeError(error) {
  return isNoBucket(error) ? new Error(NO_BUCKET, { cause: error }) : error;
}

/**
 * A brand's config names its bucket before `omega manage` has made it. There is no file in it
 * then, and nothing to remove.
 */
function unlessNoBucket(error) {
  if (!isNoBucket(error)) {
    throw error;
  }
}

// Google's answer about a bucket that is not there. An upload from a stream says it as `status` alone
const isNoBucket = (error) => error.code === 404 || error.status === 404;

/**
 * Remove every file of a folder. There may be none.
 * @param {object} omega - The Omega instance
 * @param {string} folder - Its whole path, with the slash at its end
 * @returns {Promise<void>}
 */
async function dropFolder(omega, folder) {
  await bucketOf(omega)?.deleteFiles({ prefix: folder }).catch(unlessNoBucket);
}

module.exports = { bucketOf, needBucket, storeError, unlessNoBucket, dropFolder };
