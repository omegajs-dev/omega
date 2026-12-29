let sanitizeHtml;

const _ = require('lodash');
const nanoId = require('nanoid');
const { projectUserForLog, keyNames } = require('../helpers/log-redaction.js');
const { User } = require('../helpers/account.js');
const { slugify } = require('@omega.js/client/modules/slugify.js');
const { mapStrings } = require('@omega.js/config/map-strings');
const { errorWithCode } = require('@omega.js/client/modules/error-with-code.js');

// The sizes a page of a list may have
const PAGE_SIZE = { min: 1, max: 100 };

// A query from a record on. Firestore refuses a record without the field the query sorts by,
// and such a record is on no page of it, so the answer is null
function pageAfter(query, record) {
  try {
    return query.startAfter(record);
  } catch (e) {
    return null;
  }
}

/**
 * Utilities: the process service of shared helpers (`omega.utilities`), built
 * with the instance: Firestore and Auth iteration, the owner-user document read,
 * the cached document read, a list's page and one record or a 404, id minting, and
 * the slug, sanitize and trim passes the request pipeline and the routes share.
 */
class Utilities {
  /**
   * @param {object} omega - the Omega instance (Firestore and Auth through `omega.firebase.admin`).
   */
  constructor(omega) {
    // Cache
    this.cache = {};

    this.omega = omega;
  }

  iterateCollection(callback, options) {
    const self = this;

    return new Promise(function(resolve, reject) {
      // Libraries
      const admin = self.omega.firebase.admin;

      // Set counters
      let batch = -1;
      let collectionCount = 0;
      const callbackResults = [];

      // Set defaults
      options = options || {};
      options.collection = options.collection || '';
      options.batchSize = options.batchSize || 1000;
      options.maxBatches = options.maxBatches || Infinity;
      options.where = options.where || [];
      options.orderBy = options.orderBy || null;
      options.startAt = options.startAt || null;
      options.startAfter = options.startAfter || null;
      options.prefetchCursor = typeof options.prefetchCursor === 'undefined'
        ? (!!options.startAt || !!options.startAfter) && !options.orderBy
        : options.prefetchCursor;
      options.log = options.log;

      // List all documents in a collection
      async function iterate(nextPageToken) {
        let query = admin.firestore().collection(options.collection);

        // Insert where clauses
        options.where
        .forEach(clause => {
          query = query.where(clause.field, clause.operator, clause.value);
        });

        // Insert orderBy
        if (typeof options.orderBy === 'string') {
          query = query.orderBy(options.orderBy);
        } else if (options.orderBy && typeof options.orderBy === 'object') {
          query = query.orderBy(options.orderBy.field, options.orderBy.direction);
        }

        // Process the first batch differently
        if (batch === -1) {
          let prefetchedCursor = null;

          // Prefetch the cursor
          if (options.prefetchCursor) {
            prefetchedCursor = await admin.firestore().doc(`${options.collection}/${options.startAt || options.startAfter}`)
            .get()
            .catch(e => e);

            if (prefetchedCursor instanceof Error) {
              return reject(prefetchedCursor);
            }
          }

          // Insert startAt or startAfter
          if (options.startAt) {
            query = query.startAt(prefetchedCursor || options.startAt);
          } else if (options.startAfter) {
            query = query.startAfter(prefetchedCursor || options.startAfter);
          }

          // Calculate count
          const collectionCountResult = await query.count().get()
          .then((r) => r.data().count)
          .catch((e) => e);

          // Check for errors
          if (collectionCountResult instanceof Error) {
            return reject(collectionCountResult);
          }

          // Set collection count
          collectionCount = collectionCountResult;

          // Log
          if (options.log) {
            console.log('iterateCollection(): Total count', collectionCount);
          }
        }

        // Start at next page
        if (nextPageToken) {
          query = query.startAfter(nextPageToken);
        }

        // Limit by batch size
        query = query.limit(options.batchSize);

        // Get
        query.get()
          .then(async (snap) => {
            const lastVisible = snap.docs[snap.docs.length - 1];

            // Increment batch
            batch++;

            // If no documents, resolve
            if (snap.docs.length === 0) {
              return resolve(callbackResults);
            }

            // Log
            if (options.log) {
              console.log(`iterateCollection(): Processing batch #${batch + 1}/${options.maxBatches}`);
            }

            // Callback
            callback(
              {
                snap: snap,
                docs: snap.docs.map(x => x),
              },
              batch,
              collectionCount,
            )
            .then((r) => {
              // Append to result
              callbackResults.push(r);

              // Construct a new query starting at this document (unless we've reached the end)
              if (lastVisible && batch + 1 < options.maxBatches) {
                iterate(lastVisible)
              } else {
                return resolve(callbackResults);
              }
            })
            .catch((e) => {
            // Log
              if (options.log) {
                console.error('iterateCollection(): Callback failed', e);
              }

              // Reject
              return reject(e);
            });

          })
          .catch((e) => {
            // Log
            if (options.log) {
              console.error('iterateCollection(): Query failed', e);
            }

            // Reject
            return reject(e);
          });
      }

      // Run
      iterate();
    });
  }

  iterateUsers(callback, options) {
    const self = this;

    return new Promise(function(resolve, reject) {
      // Libraries
      const admin = self.omega.firebase.admin;

      // Set counters
      let batch = -1;
      const callbackResults = [];

      // Set defaults
      options = options || {};
      options.batchSize = options.batchSize || 1000;
      options.maxBatches = options.maxBatches || Infinity;
      options.log = options.log;
      options.pageToken = options.pageToken;

      // List all users
      function iterate(nextPageToken) {
        // List batch of users, 1000 at a time.
        admin.auth()
          .listUsers(options.batchSize, nextPageToken)
          .then(async (listUsersResult) => {
            // Increment batch
            batch++;

            // If no users, resolve
            if (listUsersResult.users.length === 0) {
              return resolve(callbackResults);
            }

            // Log
            if (options.log) {
              console.log(`iterateUsers(): Processing batch #${batch + 1}/${options.maxBatches}`);
            }

            // Callback
            callback({
              snap: listUsersResult,
              users: listUsersResult.users,
              pageToken: listUsersResult.pageToken,
            }, batch)
              .then((r) => {
                // Append to result
                callbackResults.push(r);

                // Construct a new query starting at this document (unless we've reached the end)
                if (listUsersResult.pageToken && batch + 1 < options.maxBatches) {
                  iterate(listUsersResult.pageToken);
                } else {
                  return resolve(callbackResults);
                }
              })
              .catch((e) => {
                // Log
                if (options.log) {
                  console.error('iterateUsers(): Callback failed', e);
                }

                // Reject
                return reject(e)
              });
          })
          .catch((e) => {
            // Log
            if (options.log) {
              console.error('iterateUsers(): Query failed', e);
            }

            // Reject
            return reject(e)
          });
      }

      // Run
      iterate(options.pageToken);
    });
  }

  getDocumentWithOwnerUser(path, options) {
    const self = this;

    return new Promise(async function(resolve, reject) {
      // Libraries
      const admin = self.omega.firebase.admin;

      // Set options
      path = path || '';

      // Set defaults
      options = options || {};
      options.owner = options.owner || 'owner';
      options.log = typeof options.log === 'undefined' ? false : options.log;

      // Set resolve/schema options
      options.resolve = options.resolve || {};
      options.resolve.schema = options.resolve.schema || '';
      options.resolve.ctx = options.resolve.ctx;

      // If no doc is provided, throw an error
      if (!path) {
        return reject(new Error('No document provided'));
      }

      // Get document
      const document = await admin.firestore().doc(path)
        .get()
        .then((doc) => {
          const data = doc.data();

          // If the document doesn't exist, throw an error
          if (!doc.exists) {
            return reject(new Error(`Document {${path}} not found`));
          }

          // Return
          return data;
        })
        .catch((e) => e);

      // Check for errors
      if (document instanceof Error) {
        return reject(document);
      }

      // Log the document by its fields: it can hold a person's name and address
      if (options.log) {
        console.log(`Document: ${path}, fields: ${keyNames(document)}`);
        self.omega.logger.debug(`Document: ${path}`, document);
      }

      // Resolve owner UID
      const ownerUID = _.get(document, options.owner);

      // Get the owner user
      const user = await admin.firestore().doc(`users/${ownerUID}`)
        .get()
        .then((doc) => {
          const data = doc.data();

          // If the user doesn't exist, throw an error
          if (!doc.exists) {
            return reject(new Error(`User {${ownerUID}} not found`));
          }

          // Return
          return data;
        })
        .catch((e) => e);

      // Check for errors
      if (user instanceof Error) {
        return reject(user);
      }

      // Create the resolved user
      const userResolved = new User(user);

      // Log the user — the allow-listed projection on both, never the document:
      // it carries api.privateKey
      if (options.log) {
        console.log('User:', projectUserForLog(user));
        console.log('User (resolved):', projectUserForLog(userResolved));
      }

      // Resolve with schema
      if (options.resolve.schema) {
        // Heavy (it brings the schema checker), and only a resolved document needs it
        const Settings = require('./settings.js');
        const documentResolved = new Settings(options.resolve.ctx).resolve({
          schema: options.resolve.schema,
          input: document,
          user: userResolved,
        });

        // Log the resolved document the same way
        if (options.log) {
          console.log(`Document (resolved): ${path}, fields: ${keyNames(documentResolved)}`);
          self.omega.logger.debug(`Document (resolved): ${path}`, documentResolved);
        }

        // Return
        return resolve({
          document: documentResolved,
          user: userResolved,
        });
      }

      // Return without schema resolution
      return resolve({
        document: document,
        user: userResolved,
      });
    });
  }

  randomId(options) {
    const self = this;

    // Set defaults
    options = options || {};
    options.size = options.size || 14;

    // Custom alphabet
    const alphabet = nanoId.customAlphabet(
      nanoId.urlAlphabet.replace(/_|-/g, ''),
      options.size,
    )

    // Return
    return alphabet();
  }

  get(docPath, options) {
    const self = this;

    return new Promise(function(resolve, reject) {
      // Libraries
      const admin = self.omega.firebase.admin;

      // Set defaults
      options = options || {};
      options.maxAge = options.maxAge || (1000 * 60 * 5); // 5 minutes
      options.readTime = typeof options.readTime === 'undefined' ? null : options.readTime;
      options.log = typeof options.log === 'undefined' ? false : options.log;
      options.format = typeof options.format === 'undefined' ? 'raw' : options.format;

      // Check cache
      const item = _.get(self.cache, docPath, null)
      const age = item ? Date.now() - item.time : null;

      // Format
      function _format(doc) {
        if (options.format === 'raw') {
          return doc;
        } else if (options.format === 'data') {
          return doc.data();
        }
      }

      // Log
      if (options.readTime) {
        const time = Math.round(new Date(options.readTime).getTime() / 1000 / 60);
        const timeLog = new Date(time * 1000 * 60);

        // Log
        if (options.log) {
          console.log('Read time:', timeLog);
        }

        // Heavy (it brings Firestore's client), and only a read in the past needs it
        const { Timestamp } = require('firebase-admin/firestore');

        // Loop docs
        admin.firestore().runTransaction(
          updateFunction => updateFunction.get(admin.firestore().doc(docPath)),
          {readOnly: true, readTime: new Timestamp(time * 60, 0)}
        )
        .then((snap) => resolve(_format(snap)))
        .catch((e) => reject(e));
      } else if (item && age && age < options.maxAge) {
        return resolve(_format(item.doc));
      } else {
        admin.firestore().doc(docPath)
          .get()
          .then(async (doc) => {
            const data = doc.data();

            // Set cache
            if (data) {
              _.set(self.cache, docPath, {
                doc: doc,
                time: Date.now(),
              })
            }

            // Return
            return resolve(_format(doc));
          })
          .catch((e) => reject(e));
      }
    });
  }

  /**
   * One page of a collection, for a route that lists records.
   *
   * @param {string} collection - The collection's name.
   * @param {object} [options]
   * @param {function(object): object} [options.query] - Filters and sorts the collection it is given. Without it the records come in the order of their ids.
   * @param {number} [options.limit] - The page's size: a whole number from 1 to 100, the nearest one for any other.
   * @param {string} [options.startAfter] - The `nextCursor` of the page before; empty for the first page.
   * @returns {Promise<{ docs: Array<object>, nextCursor: string|null }>} Each record as `{ ...data, id }`. The cursor is the last record's id on a full page, so a list whose last page is full has an empty one after it.
   * @throws {Error} A `code: 400` error when `startAfter` names no record of the list.
   */
  async listDocs(collection, { query = (records) => records, limit = PAGE_SIZE.max, startAfter } = {}) {
    const size = _.clamp(Math.trunc(limit), PAGE_SIZE.min, PAGE_SIZE.max);
    let page = query(this.omega.firebase.admin.firestore().collection(collection)).limit(size);

    if (startAfter) {
      const cursor = await this.getRecord(collection, startAfter);

      page = cursor && pageAfter(page, cursor);

      // Starting over at the first page would never end for a caller that reads on to the last
      if (!page) {
        throw errorWithCode(`startAfter names no record: ${startAfter}`, 400);
      }
    }

    const { docs } = await page.get();

    return {
      // The document's own id wins: a person can write a field named `id` on their record
      docs: docs.map((doc) => ({ ...doc.data(), id: doc.id })),
      nextCursor: docs.length === size ? docs.at(-1).id : null,
    };
  }

  /**
   * The two fields every list takes, for its route's schema: `...omega.utilities.listFields({ limit: 20 })`.
   *
   * @param {object} options
   * @param {number} options.limit - The page's size when the caller sends none.
   * @returns {{ limit: object, startAfter: object }} The fields, as listDocs() takes them.
   */
  listFields({ limit }) {
    return {
      limit: { type: 'number', default: limit, ...PAGE_SIZE, clean: Math.trunc, description: `Page size, clamped to ${PAGE_SIZE.min} through ${PAGE_SIZE.max}` },
      startAfter: { type: 'string', default: '', description: 'The nextCursor of the page before, to read the one after it' },
    };
  }

  /**
   * A record by its id, as a caller names it.
   *
   * @param {string} collection - The collection's name.
   * @param {string} id - The id. One that holds a slash names no record: it would read a document below another.
   * @returns {Promise<object|null>} Its snapshot, or null when there is none.
   */
  async getRecord(collection, id) {
    const ref = this.documentRef(`${collection}/${id}`);
    const doc = ref?.id === id ? await ref.get() : null;

    return doc?.exists ? doc : null;
  }

  /**
   * getRecord(), or the 404 a route answers when there is none.
   *
   * @param {string} collection - The collection's name, such as `verts`.
   * @param {string} id - The id, as getRecord() takes it.
   * @param {string} name - What the record is called in the refusal, such as `Vert`.
   * @returns {Promise<object>} Its snapshot, with the reference to write to in `ref`.
   * @throws {Error} A `code: 404` error, `<name> not found`.
   */
  async getExisting(collection, id, name) {
    const doc = await this.getRecord(collection, id);

    if (!doc) {
      throw errorWithCode(`${name} not found`, 404);
    }

    return doc;
  }

  /**
   * The reference to a document.
   *
   * @param {string} path - A document's path, such as `feedback/<id>`.
   * @returns {object|null} The reference, or null for a path that names no document, such as `feedback`.
   */
  documentRef(path) {
    const firestore = this.omega.firebase.admin.firestore();

    try {
      return firestore.doc(path);
    } catch (e) {
      return null;
    }
  }

  /**
   * Convert a string into a URL-safe slug with @omega.js/client's one slugifier,
   * so a backend-built post URL matches the one the web editor and the manager
   * devlog build. admin/posts and the newsletter's article CTA read it.
   *
   * @param {*} input - The text to slug (stringified)
   * @returns {string} URL-safe slug
   */
  slugify(input) {
    return slugify(input);
  }

  /**
   * Sanitize input by stripping HTML tags and trimming strings.
   * Accepts any data type — walks objects/arrays recursively.
   *
   * @param {*} input - The data to sanitize (string, object, array, or primitive)
   * @returns {*} Sanitized copy (objects/arrays) or sanitized value (strings)
   */
  sanitize(input) {
    return mapStrings(input, (text) => {
      // Heavy (it brings postcss and htmlparser2): loaded on the first text sanitized alone
      sanitizeHtml = sanitizeHtml
        ? sanitizeHtml
        : require('sanitize-html');
      return sanitizeHtml(text, { allowedTags: [], allowedAttributes: {} }).trim();
    });
  }

  /**
   * Trim whitespace from all strings in input. Walks objects/arrays recursively.
   * Does NOT strip HTML — use sanitize() for that.
   *
   * @param {*} input - The data to trim (string, object, array, or primitive)
   * @returns {*} Trimmed copy (objects/arrays) or trimmed value (strings)
   */
  trim(input) {
    return mapStrings(input, (text) => text.trim());
  }
}

module.exports = Utilities;
