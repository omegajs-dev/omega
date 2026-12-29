/**
 * Context request parsing — tolerant JSON5 body/query parsing, request-URL
 * reconstruction, and multipart/form-data uploads (busboy).
 */

const fs = require('fs');
const path = require('path');
const { pipeline } = require('stream/promises');
const busboy = require('busboy');
const jetpack = require('fs-jetpack');
const JSON5 = require('json5');

// Tolerant parse: JSON5 when it parses, the raw input otherwise
function tryParse(input) {
  try {
    return JSON5.parse(input);
  } catch (e) {
    return input;
  }
}

// Reconstruct the request's public URL. "req.originalUrl" does NOT carry the
// path in all cases (like a function called by its own address, whose name it leaves out)
function tryUrl(self, req) {
  try {
    const omega = self.omega;
    const projectType = omega.options.projectType;
    const protocol = req.protocol;
    const host = req.get('host');
    const forwardedHost = req.get('x-forwarded-host');
    const reqPath = req.path;

    if (projectType === 'firebase') {
      // Non-production (development OR testing): the functions emulator serves a
      // function under its project and region; production at the root of its host.
      if (!self.isProduction()) {
        return forwardedHost
          ? `${protocol}://${forwardedHost}${reqPath}`
          : `${protocol}://${host}/${omega.project.projectId}/${omega.project.resourceZone}/${self.meta.name}`;
      } else {
        return forwardedHost
          ? `${protocol}://${forwardedHost}${reqPath}`
          : `${protocol}://${host}/${self.meta.name}`;
      }
    } else if (projectType === 'custom') {
      return `${protocol}://${host}${reqPath}`;
    }

    return '';
  } catch (e) {
    return '';
  }
}

/**
 * Save one uploaded file in the request's own folder.
 * @param {string} folder - The request's folder. os.tmpdir() is an in-memory file system
 *   on GCF, so what is in it must fit in the instance's memory.
 * @param {Readable} file - The parser's stream of the file.
 * @param {string} filename - Its name, as sent.
 * @returns {Promise<string>} Its path, once it is written.
 */
async function saveUpload(folder, file, filename) {
  // The parser ends the file of a broken body with its own error, which it reports itself.
  // Unheard here, it would end the process when the lines below never reach pipeline()
  file.on('error', () => {});

  const filepath = path.join(folder, filename);
  jetpack.dir(folder);
  await pipeline(file, fs.createWriteStream(filepath));

  return filepath;
}

const methods = {
  /**
   * Parses a 'multipart/form-data' upload request
   * https://cloud.google.com/functions/docs/writing/http#multipart_data
   * Rejects on a body that is cut off or broken, and on a file that cannot be written.
   */
  parseMultipart(options) {
    const self = this;
    return new Promise(function (resolve, reject) {
      const existingData = self.request.multipart;
      const getFields = existingData?.fields || {};
      const getFiles = existingData?.files || {};

      // If there are already fields or files, return them
      if (Object.keys(getFields).length + Object.keys(getFiles).length > 0) {
        return resolve(existingData);
      }

      // Set options
      options = options || {};

      // Set headers
      const req = self.req;

      options.headers = options.headers || req.headers;
      options.limits = options.limits || {};

      // https://github.com/mscdex/busboy
      const bb = busboy({
        headers: options.headers,
        limits: options.limits,
      });

      // This object will accumulate all the fields, keyed by their name
      const fields = {};

      // Each uploaded file as its write ends: [the field's name, the file's path]
      const fileWrites = [];

      // This code will process each non-file field in the form.
      bb.on('field', (fieldname, val) => {
        fields[fieldname] = val;
      });

      // This code will process each file uploaded.
      // Note: GCF may not persist saved files across invocations.
      // Persistent files must be kept in other locations
      // (such as Cloud Storage buckets).
      bb.on('file', (fieldname, file, info) => {
        const write = saveUpload(self.tmpdir, file, info.filename).then((filepath) => [fieldname, filepath]);

        // The parser waits until each file is read, so one that cannot be written has to stop it
        write.catch((error) => bb.destroy(error));
        fileWrites.push(write);
      });

      // Every failure ends here, once each file's write has ended: their folder goes
      // with the answer. One that nobody hears ends the process.
      bb.on('error', (error) => Promise.allSettled(fileWrites).then(() => reject(error)));

      // Triggered once all uploaded files are processed by Busboy.
      // We still need to wait for the disk writes (saves) to complete.
      bb.on('finish', () => Promise.all(fileWrites).then((files) => {
        self.request.multipart = {
          fields: fields,
          files: Object.fromEntries(files),
        };

        resolve(self.request.multipart);
      }, reject));

      // rawBody is present on GCF/Firebase requests; piping covers custom servers
      if (req.rawBody) {
        return bb.end(req.rawBody);
      }

      // The parser stops reading at its error, and a caller still sending would never get the answer
      bb.on('error', () => req.resume());

      // A caller who hangs up mid-way never ends the body, so the parser is told
      req.once('close', () => {
        if (!req.complete) {
          bb.destroy();
        }
      });

      return req.pipe(bb);
    });
  },
};

module.exports = { methods, tryParse, tryUrl };
