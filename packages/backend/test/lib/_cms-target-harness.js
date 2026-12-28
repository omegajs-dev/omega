/**
 * Shared harness for the CMS target-path cases.
 *
 * The REAL route handlers run on a REAL Omega booted on the brand's own config (staged
 * on disk and read back through the backend loader) and a real Context, with only the
 * external sinks doubled: the `res` the route answers on, and GitHub's API.
 *
 * GitHub is doubled at `globalThis.fetch`, the seam Octokit resolves per call, and the
 * double RECORDS every call, so the request Octokit would have sent is the assertion.
 * A live case hands the same helpers the real GitHub and the live brand (_live-repo.js).
 * `_`-prefixed, so the runner never discovers it as a suite.
 */
const path = require('node:path');
const { mkTmp, writeTree, applyEnv, emulator } = require('@omega.js/backend/test');

const { loadConfig } = require('./_shared-config.js');
const { stagedOmegaWith } = require('./_staged-omega.js');
const { ownContext } = require('./_own-omega.js');
const { recordingResponse } = require('./_route-harness.js');
const { loadHandler } = require('../../dist/omega/libraries/load-handler.js');
const { validate } = require('../../dist/omega/helpers/schema.js');
const createPost = loadHandler(require.resolve('../../dist/omega/routes/admin/post/post.js'));
const editPost = loadHandler(require.resolve('../../dist/omega/routes/admin/post/put.js'));
const readPost = loadHandler(require.resolve('../../dist/omega/routes/content/post/get.js'));
const writeContent = loadHandler(require.resolve('../../dist/omega/routes/admin/repo/content/post.js'));

/** The token of a process that has none: every CMS route asks for one. */
const STAND_IN_TOKEN = 'test-token';

// In the process of each suite that loads this file. A run's own token stays, for the live cases
if (!process.env.GH_TOKEN) applyEnv({ GH_TOKEN: STAND_IN_TOKEN });

/** The brand a case runs on unless it names another. */
const ACME = { id: 'acme', name: 'Acme', owner: 'Acme-Org' };

/**
 * A real brand config on disk, composed through the real backend loader.
 *
 * @param {object} targets - The `targets` map, e.g. `{ web: { type: 'web' }, backend: { type: 'backend' } }`.
 * @returns {object} The composed config a route receives as `omega.config`.
 */
function brandConfig(targets) {
  const root = writeTree({
    'config/omega.json5': `{
    brand: { id: '${ACME.id}', name: '${ACME.name}' },
    repo: { provider: 'github', owner: '${ACME.owner}' },
    targets: ${JSON.stringify(targets)},
  }`,
  }, 'cms-target-');

  return loadConfig(root, 'backend').config;
}

/**
 * A real Omega on the run's staged project, its brand and its `targets` the case's: what a
 * deployed backend of that brand boots.
 *
 * @param {object} targets - The `targets` map, as brandConfig() takes it.
 * @param {object} [brand] - `{ id, owner }`, whose repo is `<owner>/<id>-omega`, and a `name`, its id unless given (default ACME).
 * @param {Object<string, string|undefined>} [env] - Vars set on its own env, as stagedOmegaWith() takes them.
 * @returns {Promise<object>} The instance.
 */
async function cmsOmega(targets, { id, owner, name = id } = ACME, env) {
  const { config } = await emulator();

  return stagedOmegaWith(config, (staged) => {
    staged.brand = { ...staged.brand, id, name };
    staged.repo = { provider: 'github', owner };
    staged.targets = targets;
    // A production instance reports its boot to the brand's own Google Analytics
    staged.analytics = {};
  }, env);
}

/**
 * A real Context a CMS route answers on, over the recording `res` of the
 * direct-call harness (_route-harness.js).
 *
 * @param {object} omega - The instance.
 * @param {object} [options] - `{ now }` the request's start timestamp.
 * @returns {{ ctx: object, sent: object, logs: string[] }} The ctx, `{ code, body }` as the route sent it, and each line it logged.
 */
function routeContext(omega, { now } = {}) {
  const res = recordingResponse();
  const { ctx, logs } = ownContext(omega, { req: { method: 'POST', headers: {}, query: {}, body: {} }, res }, { functionName: 'cms-target' });

  ctx.tmpdir = mkTmp('cms-target-tmp-');
  if (now) ctx.meta.startTime.timestamp = now;

  return { ctx, sent: res.sent, logs };
}

/**
 * What the caller is told: a body as the wire carries it, a refusal without the tag of its
 * own request.
 *
 * @param {object} run - What a run of a route answered.
 * @returns {{ code: number, body: object|string }} The answer.
 */
function answerOf({ sent: { code, body } }) {
  return { code, body: typeof body === 'string' ? body.replace(/ \(cms-target\/[^)]*\)$/, '') : JSON.parse(JSON.stringify(body)) };
}

/**
 * A JSON reply in the shape Octokit's fetch seam expects.
 * @param {number} status - HTTP status.
 * @param {object} body - The payload.
 * @returns {Response} The reply.
 */
function jsonResponse(status, body) {
  return new Response(status === 204 ? null : JSON.stringify(body), {
    status: status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

/**
 * GitHub's list of one folder: each file and each folder in it, named from it and in the
 * order of their names, what a subfolder holds only when asked for, and a 404 for a folder
 * no file is in.
 *
 * @param {Object<string, { sha: string, size: number }>} blobs - Every file of the repo, by its path.
 * @param {string} folder - The folder.
 * @param {object} options - `{ recursive }` whether a subfolder's files are asked for, `{ truncated }` whether GitHub says it cut the list short.
 * @returns {Response} The reply.
 */
function folderReply(blobs, folder, { recursive, truncated = false }) {
  const files = Object.keys(blobs)
    .filter((filePath) => filePath.startsWith(`${folder}/`))
    .map((filePath) => filePath.slice(folder.length + 1));

  if (!files.length) return jsonResponse(404, { message: 'Not Found' });

  // `2026/guest/a.md` is in two folders, `2026` and `2026/guest`
  const folders = files.flatMap((file) => file.split('/').slice(0, -1).map((name, depth, names) => names.slice(0, depth + 1).join('/')));
  const tree = [
    ...[...new Set(folders)].map((name) => ({ path: name, type: 'tree' })),
    ...files.map((name) => ({ path: name, type: 'blob', ...blobs[`${folder}/${name}`] })),
  ]
    .filter((entry) => recursive || !entry.path.includes('/'))
    .sort((a, b) => (a.path < b.path ? -1 : 1));

  return jsonResponse(200, { sha: 'folder-tree-sha', tree, truncated });
}

/**
 * GitHub's list of one folder on the default branch (`GET /git/trees/HEAD:<folder>`).
 *
 * @param {string} target - The URL asked.
 * @param {object} settings - githubDouble()'s options.
 * @returns {Response} The reply.
 */
function folderList(target, { contents = {}, truncated, listRefusal }) {
  if (listRefusal) return jsonResponse(403, { message: listRefusal });

  const { pathname, searchParams } = new URL(target);
  const [, folder] = decodeURIComponent(pathname).split('/git/trees/HEAD:');
  const blobs = Object.fromEntries(Object.entries(contents).map(([filePath, file]) => [filePath, { sha: 'file-sha', size: Buffer.byteLength(file) }]));

  return folderReply(blobs, folder, { recursive: searchParams.has('recursive'), truncated });
}

/**
 * One request as a call log keeps it.
 *
 * @param {string} url - The address, as a fetch takes it.
 * @param {object} [init] - The fetch's options.
 * @returns {{ method: string, url: string, body: object|null }} The entry.
 */
function callOf(url, init) {
  const { method = 'GET', body } = init || {};

  return { method: method.toUpperCase(), url: String(url), body: body ? JSON.parse(body) : null };
}

/** The host of POST_SETTINGS' header image: somebody else's, asked at the same fetch seam. */
const PICTURE_HOST = 'https://images.unsplash.com/';

/**
 * The picture host's reply to the post route's download: a REAL 8x8 JPEG, so the
 * download, sharp's metadata read and the base64 encode downstream are the real ones.
 *
 * @returns {Promise<Response>} The reply.
 */
async function imageResponse() {
  const sharp = require('sharp');
  const buffer = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#ffffff' } }).jpeg().toBuffer();

  return new Response(buffer, { status: 200, headers: { 'content-type': 'image/jpeg' } });
}

/**
 * A GitHub API double: every call the CMS routes make, answered from memory and
 * RECORDED. It answers the picture host too, which is no call of the log.
 *
 * @param {object} [options] - `{ contents }` a path -> file-body map the contents API and the folder list serve, `{ truncated }` whether GitHub says it cut the list short, `{ listRefusal }` the reason it refuses the list with a 403.
 * @returns {{ fetch: Function, calls: Array<object> }} The fetch seam and the call log.
 */
function githubDouble(options) {
  const settings = options || {};
  const calls = [];
  let blobs = 0;

  const fetchDouble = async (url, init) => {
    const call = callOf(url, init);
    const { method, url: target } = call;

    if (target.startsWith(PICTURE_HOST)) return imageResponse();

    calls.push(call);

    // The posts folder's list behind GET /content/post
    if (target.includes('/git/trees/')) return folderList(target, settings);

    // The single-file read/write behind POST /admin/repo/content and the post
    // body behind GET /content/post
    if (target.includes('/contents/')) {
      const filePath = decodeURIComponent(target.split('/contents/')[1]);

      if (method === 'GET') {
        const file = (settings.contents || {})[filePath];
        if (file === undefined) return jsonResponse(404, { message: 'Not Found' });

        return jsonResponse(200, {
          name: path.basename(filePath),
          path: filePath,
          size: file.length,
          sha: 'file-sha',
          content: Buffer.from(file).toString('base64'),
        });
      }

      return jsonResponse(200, { content: { path: filePath } });
    }

    // The Git Trees commit behind POST /admin/post
    if (target.includes('/git/ref/')) return jsonResponse(200, { ref: 'refs/heads/master', object: { sha: 'base-commit-sha' } });
    if (target.includes('/git/commits/')) return jsonResponse(200, { tree: { sha: 'base-tree-sha' } });
    if (target.endsWith('/git/blobs')) return jsonResponse(201, { sha: `blob-sha-${++blobs}` });
    if (target.endsWith('/git/trees')) return jsonResponse(201, { sha: 'new-tree-sha' });
    if (target.endsWith('/git/commits')) return jsonResponse(201, { sha: 'new-commit-sha' });
    if (target.includes('/git/refs/')) return jsonResponse(200, { object: { sha: 'new-commit-sha' } });

    // The publish dispatch
    if (target.includes('/actions/workflows/')) return jsonResponse(204, null);
    if (/\/repos\/[^/]+\/[^/]+$/.test(target)) return jsonResponse(200, { default_branch: 'main' });

    return jsonResponse(404, { message: `No double for ${method} ${target}` });
  };

  return { fetch: fetchDouble, calls: calls };
}

/**
 * Run the thunk on this GitHub, restoring the fetch after.
 *
 * @param {object} github - A githubDouble() result, or seedLiveRepo()'s `github`.
 * @param {Function} fn - The thunk.
 * @returns {Promise<*>} Whatever the thunk returns.
 */
async function withGithub(github, fn) {
  const originalFetch = globalThis.fetch;

  globalThis.fetch = github.fetch;

  try {
    return await fn();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

/** The two callers the CMS routes accept. */
const ADMIN_USER = { authenticated: true, roles: { admin: true, blogger: false } };
const BLOGGER_USER = { authenticated: true, roles: { admin: false, blogger: true } };

/** The `targets` of a brand with one website, and of one with two. */
const ONE_WEBSITE = { web: { type: 'web' }, backend: { type: 'backend' } };
const TWO_WEBSITES = { web: { type: 'web' }, community: { type: 'web' }, backend: { type: 'backend' } };

// Fixed, so the composed year is the same everywhere the case runs
const NOW = '2026-01-15T12:00:00.000Z';

const POST_SETTINGS = {
  title: 'A Post',
  url: 'a-post',
  description: 'A post about posting',
  headerImageURL: `${PICTURE_HOST}photo-1`,
  body: 'The body of the post.',
  postPath: 'guest',
  id: 1234,
};

/**
 * What a post's file holds.
 *
 * @param {object} [post] - Its `title` and its `id`, each as YAML spells it, quotes included.
 * @returns {string} The text.
 */
function postFile({ title = 'A Post', id = 1234 } = {}) {
  return [
    '---',
    'post:',
    `  title: ${title}`,
    '  description: A post about posting',
    '  author: guest',
    `  id: ${id}`,
    '  tags: []',
    '  categories: []',
    '---',
    '',
    'The body of the post.',
  ].join('\n');
}

/** The path of a post already in the brand's one website. */
const EXISTING_POST = 'targets/web/src/_posts/2025/guest/2025-12-30-a-post.md';

/**
 * The `contents` of a repo holding a post at each of these paths.
 *
 * @param {...string} filePaths - The paths.
 * @returns {object} The path -> file-body map githubDouble() serves.
 */
function postsAt(...filePaths) {
  return Object.fromEntries(filePaths.map((filePath) => [filePath, postFile()]));
}

/**
 * Run the read route for a brand with these targets.
 *
 * @param {object} targets - The `targets` map, as brandConfig() takes it.
 * @param {object} settings - The request data.
 * @param {object} github - A githubDouble().
 * @param {object} [brand] - As cmsOmega() takes it.
 * @returns {Promise<{ sent: object, calls: Array<object> }>} What it sent and what GitHub saw.
 */
async function readAgainst(targets, settings, github, brand) {
  const omega = await cmsOmega(targets, brand);
  const { ctx, sent } = routeContext(omega);

  await withGithub(github, () => readPost({ ctx, omega, data: settings, analytics: { event() {} } }));

  return { sent, calls: github.calls };
}

/**
 * Run the create route for a brand with these targets.
 *
 * @param {object} targets - The `targets` map, as brandConfig() takes it.
 * @param {object} [overrides] - Request data laid on POST_SETTINGS.
 * @param {object} [options] - `{ now }` the request's start, `{ user }` the caller, `{ brand }` as cmsOmega() takes it, `{ github }` a githubDouble() of the case's own, to read when the route throws.
 * @returns {Promise<{ sent: object, calls: Array<object>, settings: object }>} What it sent, what GitHub saw, and the data as the route left it.
 */
async function createAgainst(targets, overrides, { now = NOW, user = ADMIN_USER, brand, github = githubDouble() } = {}) {
  const omega = await cmsOmega(targets, brand);
  const { ctx, sent } = routeContext(omega, { now });
  const settings = { ...POST_SETTINGS, ...overrides };

  await withGithub(github, () => createPost({ ctx, omega, user, data: settings, analytics: { event() {} } }));

  return { sent, calls: github.calls, settings: settings };
}

/**
 * Run the edit route on a one-website brand.
 *
 * @param {string} existing - The path of the one post the website holds, as EXISTING_POST.
 * @param {object} [overrides] - Request data laid on the edit's own.
 * @param {object} [options] - `{ user, brand, github }`, as createAgainst() takes them.
 * @returns {Promise<{ sent: object, calls: Array<object>, asked: string }>} What it sent, what GitHub saw, and the address it asked the read for.
 */
async function editAgainst(existing, overrides, { user = ADMIN_USER, brand, github = githubDouble({ contents: postsAt(existing) }) } = {}) {
  const omega = await cmsOmega(ONE_WEBSITE, brand);
  const { ctx, sent } = routeContext(omega);
  let asked;

  // The route reads the post through the backend's own content route, a server of its own:
  // its answer here is the real read's, over the same GitHub
  const fetch = async (url, init) => {
    if (!String(url).includes('/omega/content/post')) return github.fetch(url, init);

    const query = Object.fromEntries(new URL(url).searchParams);
    asked = query.url;

    const { sent: read } = await readAgainst(ONE_WEBSITE, query, github, brand);

    return typeof read.body === 'string' ? new Response(read.body, { status: read.code }) : jsonResponse(read.code, read.body);
  };

  await withGithub({ fetch }, () => editPost({ ctx, omega, user, data: { url: 'https://acme.com/blog/a-post', body: 'The edited body.', ...overrides }, analytics: { event() {} } }));

  return { sent, calls: github.calls, asked };
}

/**
 * Run the repo-content route on an instance.
 *
 * @param {object} omega - The instance.
 * @param {object} settings - The request data.
 * @param {object} [options] - `{ user, github }`, as createAgainst() takes them.
 * @returns {Promise<{ sent: object, calls: Array<object>, settings: object }>} What it sent, what GitHub saw, and the data as the route left it.
 */
async function writeAgainst(omega, settings, { user = ADMIN_USER, github = githubDouble() } = {}) {
  const { ctx, sent } = routeContext(omega);

  await withGithub(github, () => writeContent({ ctx, omega, user, data: settings, analytics: { event() {} } }));

  return { sent, calls: github.calls, settings: settings };
}

/** The env of a deployed backend. With a GCLOUD_PROJECT it would point the process's own console elsewhere. */
const DEPLOYED = { OMEGA_ENVIRONMENT: 'production', GCLOUD_PROJECT: undefined };

/**
 * Run one CMS route for a brand with these targets, as the request pipeline does: its schema
 * reads the request first, and what the schema or the route refuses is answered with its own
 * code. A field no schema declares still reaches the route, so a case can hand it one.
 *
 * @param {string} file - The route's file, as `admin/post/get.js`, which is its schema's too.
 * @param {object} targets - The `targets` map, as brandConfig() takes it.
 * @param {object} data - The request data.
 * @param {object} options - `{ github }` the repo behind it (_github-repo.js), `{ user }` the caller, `{ brand, env }` as cmsOmega() takes them.
 * @returns {Promise<{ sent: object, calls: Array<object>, events: Array<Array>, logs: string[] }>} What it sent, what GitHub saw of this run alone, each analytics event, and each line it logged.
 */
async function runAgainst(file, targets, data, { github, user = ADMIN_USER, brand, env }) {
  // Loaded here, so a suite loads no route it does not run
  const [route, schema] = ['routes', 'schemas'].map((folder) => loadHandler(require.resolve(`../../dist/omega/${folder}/${file}`)));
  const omega = await cmsOmega(targets, brand, env);
  const { ctx, sent, logs } = routeContext(omega);
  const earlier = github.calls.length;
  const events = [];
  const { data: declared, error } = validate(schema(), data);

  if (error) {
    ctx.respond(error, { code: 400 });
  } else {
    await withGithub(github, () => route({ ctx, omega, user, data: { ...data, ...declared }, analytics: { event: (...event) => events.push(event) } }))
      .catch((e) => ctx.respond(e, { code: e.code }));
  }

  return { sent, calls: github.calls.slice(earlier), events, logs };
}

/** `runAgainst()` for the delete of a post, on a deployed backend unless a case names another env: it deletes on no other. */
function deleteAgainst(targets, data, options) {
  return runAgainst('admin/post/delete.js', targets, data, { env: DEPLOYED, ...options });
}

module.exports = {
  STAND_IN_TOKEN,
  ADMIN_USER,
  BLOGGER_USER,
  ONE_WEBSITE,
  TWO_WEBSITES,
  EXISTING_POST,
  brandConfig,
  cmsOmega,
  answerOf,
  jsonResponse,
  folderReply,
  callOf,
  githubDouble,
  postFile,
  postsAt,
  readAgainst,
  createAgainst,
  editAgainst,
  writeAgainst,
  DEPLOYED,
  runAgainst,
  deleteAgainst,
};
