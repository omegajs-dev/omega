/**
 * Firestore REST client authenticated with a Google service account, with no SDK
 * dependency. Documents cross the API as plain JS objects; the typed-value
 * encoding is internal.
 *
 * A service that writes into another product's Firestore names the account by
 * an env var holding a file path, absolute, or relative to the brand root or the
 * company's folder.
 */
const fs = require('node:fs');

const { typedFile, shownValue } = require('@omega.js/config');
const { encodeFields, decodeFields } = require('@omega.js/devkit/firestore-values');
const { createTokenProvider } = require('@omega.js/devkit/google-token');

const FIRESTORE_API_BASE = 'https://firestore.googleapis.com/v1';
const SCOPE = 'https://www.googleapis.com/auth/datastore';

/**
 * Quote each key of a dotted path the way Firestore reads it: a key that is no
 * plain word (`api-calls`) goes in backticks, or the write is refused.
 *
 * @param {string} path - Dotted field path
 * @returns {string} The path as `updateMask` takes it
 */
function quoteFieldPath(path) {
  return path.split('.')
    .map((key) => (/^[A-Za-z_]\w*$/.test(key) ? key : `\`${key.replace(/[\\`]/g, '\\$&')}\``))
    .join('.');
}

/**
 * Load and validate a service-account JSON. An absolute path is read as it is; a
 * relative one is the brand's own file, else its company's, and never climbs out.
 *
 * @param {string} file - Path to the JSON, from an env var or a constant
 * @param {Object} roots
 * @param {string} roots.brandRoot - Brand monorepo root
 * @param {string|null} [roots.companyRoot] - The company tree, as typedFile takes it (null: the brand's alone)
 * @returns {Object} Parsed service-account credentials
 */
function loadServiceAccount(file, { brandRoot, companyRoot }) {
  const { path, places } = typedFile(file, { brandRoot, companyRoot });

  if (!path) {
    // The JSON itself may be pasted where its path goes, and a key is never printed
    const shown = shownValue(file);
    throw new Error(`Service-account file not found: ${shown === file ? `looked in ${places.join(' and ')}` : shown}`);
  }

  let serviceAccount;
  try {
    serviceAccount = JSON.parse(fs.readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Error(`Service-account file at ${path} is not valid JSON: ${error.message}`);
  }

  if (!serviceAccount.project_id || !serviceAccount.client_email || !serviceAccount.private_key) {
    throw new Error(`Service-account file at ${path} is missing project_id/client_email/private_key`);
  }

  return serviceAccount;
}

class FirestoreREST {
  constructor(serviceAccount) {
    this.serviceAccount = serviceAccount;
    this.projectId = serviceAccount.project_id;
    this.tokenProvider = createTokenProvider(serviceAccount, SCOPE);
  }

  /**
   * Access token for the datastore scope (cached by the shared provider).
   */
  getAccessToken() {
    return this.tokenProvider.getAccessToken();
  }

  /**
   * One call on a document or a collection.
   *
   * @param {string} method - HTTP method
   * @param {string} docPath - e.g. 'users/uid123'
   * @param {Object} [options.query] - Query params, `options.body` the JSON body
   * @returns {Promise<Object|null>} Google's answer, null for a read of what is not there
   * @throws {Error} Any other refusal, a write Google answers with 404 included
   */
  async request(method, docPath, { query, body } = {}) {
    const token = await this.getAccessToken();
    const url = new URL(`${FIRESTORE_API_BASE}/projects/${this.projectId}/databases/(default)/documents/${docPath}`);

    for (const [key, values] of Object.entries(query || {})) {
      for (const value of [].concat(values)) {
        url.searchParams.append(key, value);
      }
    }

    const response = await fetch(url, {
      method,
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30000),
    });

    if (response.status === 404 && method === 'GET') {
      return null;
    }

    const data = await response.json();

    if (!response.ok) {
      throw new Error(`Firestore API error: ${data.error?.message || JSON.stringify(data)}`);
    }

    return data;
  }

  /**
   * POST to a colon method on the documents root (documents:runQuery,
   * documents:runAggregationQuery, documents:commit): those can't go through
   * request()'s docPath URL builder. A refusal's error carries Google's `status`.
   */
  async rootRequest(method, body) {
    const token = await this.getAccessToken();
    const url = `${FIRESTORE_API_BASE}/projects/${this.projectId}/databases/(default)/documents:${method}`;

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30000),
    });

    const data = await response.json();

    if (!response.ok) {
      const error = new Error(`Firestore API error: ${data.error?.message || JSON.stringify(data)}`);
      error.status = data.error?.status;
      throw error;
    }

    return data;
  }

  /**
   * Write a document only while it is as it was read. The time goes in the body of a commit:
   * the Firestore emulator reads none off the address of a single write.
   *
   * @param {Object} write - One write of a commit, `{ update, updateMask }` or `{ delete }`
   * @param {string} updateTime - The document's, as it was read
   * @throws {Error} When it was written or deleted since, or for any other refusal
   */
  async writeAsRead(write, updateTime) {
    try {
      await this.rootRequest('commit', { writes: [{ ...write, currentDocument: { updateTime } }] });
    } catch (error) {
      // Google says so in versions and paths
      if (['FAILED_PRECONDITION', 'NOT_FOUND'].includes(error.status)) {
        throw new Error('it changed since it was read');
      }
      throw error;
    }
  }

  /** The full name of a document, as a commit takes it. */
  documentName(docPath) {
    return `projects/${this.projectId}/databases/(default)/documents/${docPath}`;
  }

  /**
   * Read a document as a plain JS object. Missing document → null.
   *
   * @param {string} docPath - e.g. 'forms/abc123'
   */
  async getDoc(docPath) {
    const doc = await this.request('GET', docPath);
    return doc ? decodeFields(doc.fields || {}) : null;
  }

  /**
   * Read a document with its server metadata — the REST stand-in for the
   * admin SDK's DocumentSnapshot (create/update times are ISO strings).
   * Missing document → null.
   *
   * @param {string} docPath - e.g. 'users/uid123'
   * @returns {Promise<{ id, createTime, updateTime, data }|null>}
   */
  async getDocWithMeta(docPath) {
    const doc = await this.request('GET', docPath);
    if (!doc) {
      return null;
    }
    return {
      id: doc.name.split('/').pop(),
      createTime: doc.createTime,
      updateTime: doc.updateTime,
      data: decodeFields(doc.fields || {}),
    };
  }

  /**
   * List one page of a collection's documents (ordered by name — Firestore's
   * listDocuments default), with server metadata like getDocWithMeta.
   *
   * @param {string} collectionPath - e.g. 'users'
   * @param {Object} [options]
   * @param {number} [options.pageSize=500]
   * @param {string} [options.pageToken] - From the previous page's nextPageToken
   * @returns {Promise<{ docs: Array<{ id, createTime, updateTime, data }>, nextPageToken: string|null }>}
   */
  async listDocs(collectionPath, { pageSize = 500, pageToken } = {}) {
    const query = { pageSize };
    if (pageToken) {
      query.pageToken = pageToken;
    }

    const data = (await this.request('GET', collectionPath, { query })) || {};

    return {
      docs: (data.documents || []).map((doc) => ({
        id: doc.name.split('/').pop(),
        createTime: doc.createTime,
        updateTime: doc.updateTime,
        data: decodeFields(doc.fields || {}),
      })),
      nextPageToken: data.nextPageToken || null,
    };
  }

  /**
   * Count a collection's documents server-side (aggregation query — no
   * document reads billed beyond the aggregation).
   *
   * @param {string} collectionId - Top-level collection id, e.g. 'users'
   * @returns {Promise<number>}
   */
  async countDocs(collectionId) {
    const data = await this.rootRequest('runAggregationQuery', {
      structuredAggregationQuery: {
        structuredQuery: { from: [{ collectionId }] },
        aggregations: [{ alias: 'count', count: {} }],
      },
    });

    const entry = (data || []).find((e) => e.result);
    return entry ? parseInt(entry.result.aggregateFields.count.integerValue, 10) : 0;
  }

  /**
   * Delete a document. Deleting a missing document is a no-op (Firestore
   * returns success either way), but for one with an `updateTime`.
   *
   * @param {string} docPath - e.g. 'users/uid123'
   * @param {Object} [options]
   * @param {string} [options.updateTime] - The document's, as it was read: refused when it changed since
   */
  async deleteDoc(docPath, { updateTime } = {}) {
    if (updateTime) return this.writeAsRead({ delete: this.documentName(docPath) }, updateTime);
    return this.request('DELETE', docPath);
  }

  /**
   * Merge-write specific fields of a document (created if missing) — the
   * REST equivalent of the admin SDK's `set(data, { merge: true })`:
   * updateMask carries the LEAF field paths so sibling fields the caller
   * doesn't mention survive untouched.
   *
   * @param {string} docPath - e.g. 'users/uid123'
   * @param {Object} data - Plain nested object with the desired values
   * @param {string[]} fieldPaths - Dotted leaf paths to write (the updateMask)
   * @param {Object} [options]
   * @param {string} [options.updateTime] - The document's, as it was read: refused when it changed since
   */
  async patchDoc(docPath, data, fieldPaths, { updateTime } = {}) {
    const fields = encodeFields(data);
    const mask = fieldPaths.map(quoteFieldPath);

    if (updateTime) {
      return this.writeAsRead({ update: { name: this.documentName(docPath), fields }, updateMask: { fieldPaths: mask } }, updateTime);
    }
    return this.request('PATCH', docPath, { query: { 'updateMask.fieldPaths': mask }, body: { fields } });
  }

  /**
   * Replace-write a whole document (created if missing) — the REST
   * equivalent of the admin SDK's `set(data, { merge: false })`: no
   * updateMask, so fields absent from `data` are removed from the document.
   *
   * @param {string} docPath - e.g. 'brands/my-brand'
   * @param {Object} data - Plain nested object; becomes the ENTIRE document
   */
  async setDoc(docPath, data) {
    return this.request('PATCH', docPath, {
      body: { fields: encodeFields(data) },
    });
  }

  /**
   * Run a structured query and return matching documents as plain objects.
   *
   * @param {Object} structuredQuery - Firestore StructuredQuery, e.g.
   *   { from: [{ collectionId: 'users' }], where: { fieldFilter: ... } }
   * @returns {Promise<Array<{ id: string, data: Object }>>}
   */
  async runQuery(structuredQuery) {
    const data = await this.rootRequest('runQuery', { structuredQuery });

    // Streamed response: one entry per result, some carry only readTime
    return data
      .filter((entry) => entry.document)
      .map((entry) => ({
        id: entry.document.name.split('/').pop(),
        data: decodeFields(entry.document.fields || {}),
      }));
  }
}

module.exports = { FirestoreREST, loadServiceAccount };
