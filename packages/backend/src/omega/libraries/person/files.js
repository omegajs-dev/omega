/**
 * The files omega keeps for a person. Each stands in their own folder of the project's bucket,
 * `owner/<uid>/`, which goes with the account (erase.js). Nobody but the backend reads one
 * there: the person gets a link that ends after some minutes. docs/backend/personal-data.md
 */
const http = require('node:http');
const https = require('node:https');
const { bucketOf, needBucket, storeError } = require('../bucket.js');

// How long a link opens its file
const LINK_MINUTES = 15;

/**
 * A person's own folder.
 * @param {string} uid - The person
 * @returns {string} Its whole path, with the slash at its end
 */
function personFolder(uid) {
  return `owner/${uid}/`;
}

const copyPath = (uid, requestId) => `${personFolder(uid)}data-requests/${requestId}.json`;

/**
 * The file of a data request: the copy of the person's data (copy.js).
 * @param {object} options
 * @param {object} options.omega - The Omega instance
 * @param {string} options.uid - Whose request it is
 * @param {string} options.requestId - Its document in `data-requests`
 * @returns {object} The storage file, there or not
 * @throws {Error} When the project has no bucket
 */
function copyFile({ omega, uid, requestId }) {
  return needBucket(omega).file(copyPath(uid, requestId));
}

/**
 * Remove the file of a data request. There may be none.
 * @param {object} options - What copyFile() takes
 * @returns {Promise<void>}
 */
async function dropCopy({ omega, uid, requestId }) {
  await bucketOf(omega)?.file(copyPath(uid, requestId)).delete({ ignoreNotFound: true });
}

/**
 * Write a file as its content comes. It is there once it is whole, and one that fails leaves nothing.
 * @param {object} file - The storage file
 * @param {function(object): Promise<*>} write - Gets the stream, and ends it or destroys it
 * @returns {Promise<*>} What `write` answered
 * @throws {Error} Its own error, or that `omega manage` has not made the project's bucket yet
 */
async function writeFile(file, write) {
  // Google's library leaves the connection of an upload that was given up open, for minutes.
  // This one has an agent of its own, so it can be closed
  const { protocol } = new URL(file.storage.apiEndpoint);
  const agent = new (protocol === 'https:' ? https : http).Agent();
  file.interceptors.push({ request: (options) => ({ ...options, agent }) });

  try {
    return await write(file.createWriteStream());
  } catch (e) {
    throw storeError(e);
  } finally {
    agent.destroy();
  }
}

/**
 * A link to a file, for whoever holds it: a browser that opens it saves the file.
 * @param {object} options
 * @param {object} options.file - The storage file
 * @param {string} options.name - What the saved file is called
 * @returns {Promise<string>} It opens that one file, and on a live backend ends after LINK_MINUTES
 */
async function fileLink({ file, name }) {
  const saved = `attachment; filename="${name}"`;

  // A local run has no key to sign with. Its emulator hands a file to whoever knows the address,
  // and reads how it is saved off the file alone
  if (file.storage.apiEndpoint === process.env.STORAGE_EMULATOR_HOST) {
    await file.setMetadata({ contentDisposition: saved });

    return file.publicUrl();
  }

  const [url] = await file.getSignedUrl({
    version: 'v4',
    action: 'read',
    expires: Date.now() + (LINK_MINUTES * 60 * 1000),
    responseDisposition: saved,
  });

  return url;
}

module.exports = { personFolder, copyFile, dropCopy, writeFile, fileLink };
