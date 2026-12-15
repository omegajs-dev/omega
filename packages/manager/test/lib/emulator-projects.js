/**
 * Google's Firestore and Auth for one suite file, from devkit's emulators.
 *
 * Production runs whole, from a service-account file on: its clients keep their own
 * addresses, and the global `fetch` takes Google's hosts to the emulators. Each case asks
 * for a `project()`, so no case sees another's documents or accounts.
 */
const { generateKeyPairSync } = require('node:crypto');
const { join } = require('node:path');
const assert = require('node:assert/strict');
const jetpack = require('fs-jetpack');
const { encodeFields, decodeFields } = require('@omega.js/devkit/firestore-values');
const { startEmulator, OWNER, ask, seed } = require('@omega.js/devkit/test/firebase-emulator');

const { GOOGLE_TOKEN_URL } = require('../../src/lib/google-token.js');
const { realFetch, routedFetch } = require('./routed-fetch.js');

const FIRESTORE_HOST = 'firestore.googleapis.com';
const AUTH_HOST = 'identitytoolkit.googleapis.com';

// The calls that change nothing; any other counts as a write
const LOOKS = new Set(['GET', 'runQuery', 'runAggregationQuery', 'accounts:lookup', 'accounts:signInWithPassword', 'accounts:signInWithCustomToken']);

/**
 * Start the emulators and take Google's addresses to them until `stop()`.
 *
 * @param {string} name - The suite's own name: its projects are `demo-omega-<name>-<n>`
 * @returns {Promise<{ project: () => object, site: typeof fetch|null, stop: () => Promise<void> }>} A case sets
 *   `site` to answer the hosts that are not Google's (live-site.js); while it is null they reject
 */
async function startProjects(name) {
  const projectId = `demo-omega-${name}`;
  const emulator = await startEmulator({ projectId, prefix: `omega-${name}-emulator` });
  const authUrl = `http://127.0.0.1:${emulator.authPort}/${AUTH_HOST}`;
  const route = routedFetch({ [FIRESTORE_HOST]: `http://127.0.0.1:${emulator.firestorePort}`, [AUTH_HOST]: authUrl });

  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
  const projects = new Map();

  const google = {
    site: null,

    /** A project of the case's own: production reaches it by `keyFile`, the case by the rest. */
    project() {
      const id = `${projectId}-${projects.size + 1}`;
      const calls = [];

      const serviceAccount = { project_id: id, client_email: `suite@${id}.iam.gserviceaccount.com`, private_key: privateKey };
      const keyFile = join(emulator.dir, `${id}.json`);
      jetpack.write(keyFile, serviceAccount);

      const documentsUrl = emulator.documentsUrl(id);

      const project = {
        serviceAccount,
        keyFile,
        // Google reads a project off its web key; here the key is the project's id
        apiKey: id,
        // Set to a message, Firestore refuses every write with it: an outage no emulator has on demand
        refuseWrites: null,

        /** Every call production made, in order: `{ call, path, query }`. */
        calls,
        /** The documents production read, in order, a query as `runQuery`. */
        reads: () => calls.filter(({ call }) => call === 'GET' || call === 'runQuery').map(({ path }) => path),
        /** What production changed, in order: a document's path, or the Auth call. */
        writes: () => calls.filter(({ call }) => !LOOKS.has(call)).map(({ path }) => path),

        /** Put a whole document in place. */
        seed: (docPath, data) => seed(documentsUrl, docPath, data),
        /** Put many documents in place in one commit, `docs` a data per path. */
        seedAll: (docs) => ask(`${documentsUrl}:commit`, {
          method: 'POST',
          body: { writes: Object.entries(docs).map(([docPath, data]) => ({ update: { name: `projects/${id}/databases/(default)/documents/${docPath}`, fields: encodeFields(data) } })) },
        }),
        /** A document as it stands, null when there is none. */
        async read(docPath) {
          const doc = await ask(`${documentsUrl}/${docPath}`);
          return doc ? decodeFields(doc.fields || {}) : null;
        },
        /** When the server last changed a document. */
        updateTime: async (docPath) => (await ask(`${documentsUrl}/${docPath}`)).updateTime,

        /** An account with a password, and the Google provider when `google` says so. */
        async addUser({ uid, email, password, google: linked = false, createdAt = new Date().toISOString() }) {
          const providerUserInfo = linked ? [{ providerId: 'google.com', rawId: uid }] : [];
          const user = { localId: uid, email, rawPassword: password, providerUserInfo, createdAt: String(Date.parse(createdAt)) };
          const { error = [] } = await ask(`${authUrl}/v1/projects/${id}/accounts:batchCreate`, { method: 'POST', body: { users: [user] } });
          assert.deepStrictEqual(error, []);
        },
        /** The uid a sign-in with this password answers, null when Auth refuses it. */
        async signIn(email, password) {
          const response = await realFetch(`${authUrl}/v1/accounts:signInWithPassword`, { method: 'POST', headers: OWNER, body: JSON.stringify({ email, password, targetProjectId: id }) });
          return response.ok ? (await response.json()).localId : null;
        },
      };

      projects.set(id, project);
      return project;
    },

    async stop() {
      globalThis.fetch = realFetch;
      await emulator.stop();
    },
  };

  // The clients take no `fetch`, so only the process can hold this one
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input);

    // The exchange is Google's own, with no emulator behind it
    if (url.href === GOOGLE_TOKEN_URL) return Response.json({ access_token: 'owner', expires_in: 3600 });

    if (url.host === FIRESTORE_HOST) {
      const [, id, path] = url.pathname.match(/^\/v1\/projects\/([^/]+)\/databases\/\(default\)\/documents[/:](.*)$/);
      const { calls, refuseWrites } = projects.get(id);
      const call = init.method === 'POST' ? path : init.method;
      calls.push({ call, path, query: Object.fromEntries(url.searchParams) });
      if (refuseWrites && !LOOKS.has(call)) return Response.json({ error: { message: refuseWrites } }, { status: 503 });
      return route(url, init);
    }

    if (url.host === AUTH_HOST) {
      const key = url.searchParams.get('key');
      const [, ofPath, call] = url.pathname.match(/^\/v1\/(?:projects\/([^/]+)\/)?(.*)$/);
      projects.get(ofPath || key).calls.push({ call, path: call, query: {} });
      // The emulator reads no project off a web key, so the call names it the way an owner's does
      if (!ofPath) return route(url, { ...init, headers: OWNER, body: JSON.stringify({ ...JSON.parse(init.body), targetProjectId: key }) });
      return route(url, init);
    }

    // A server of the case's own
    if (url.hostname === '127.0.0.1') return realFetch(input, init);
    // With no site set, the route refuses a host it does not name
    return (google.site || route)(input, init);
  };

  return google;
}

module.exports = { startProjects };
