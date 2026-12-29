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
 * Each runs a DEPLOYED backend unless a case names another env: no other asks GitHub.
 */
const { createHash } = require('node:crypto');
const path = require('node:path');
const { mkTmp, writeTree, applyEnv, emulator } = require('@omega.js/backend/test');

const { loadConfig } = require('./_shared-config.js');
const { stagedOmegaWith } = require('./_staged-omega.js');
const { ownContext } = require('./_own-omega.js');
const { recordingResponse } = require('./_route-harness.js');
const { loadHandler } = require('../../dist/omega/libraries/load-handler.js');
const { validate } = require('../../dist/omega/helpers/schema.js');
const createPost = loadHandler(require.resolve('../../dist/omega/routes/admin/posts/post.js'));
const editPost = loadHandler(require.resolve('../../dist/omega/routes/admin/posts/put.js'));
const readPost = loadHandler(require.resolve('../../dist/omega/routes/content/posts/get.js'));
const writeContent = loadHandler(require.resolve('../../dist/omega/routes/admin/repo/content/post.js'));

/** The token of a process that has none: every CMS route asks for one. */
const STAND_IN_TOKEN = 'test-token';

// In the process of each suite that loads this file. A run's own token stays, for the live cases
if (!process.env.GH_TOKEN) applyEnv({ GH_TOKEN: STAND_IN_TOKEN });

/** The brand a case runs on unless it names another. */
const ACME = { id: 'acme', name: 'Acme', owner: 'Acme-Org' };

/** The env of a deployed backend. With a GCLOUD_PROJECT it would point the process's own console elsewhere. */
const DEPLOYED = { OMEGA_ENVIRONMENT: 'production', GCLOUD_PROJECT: undefined };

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
 * @param {object} [brand] - `{ id, owner }`, whose repo is `<owner>/<id>-omega`, and a `name`, its id unless given (default ACME). With no `owner` it declares no `repo`.
 * @param {Object<string, string|undefined>} [env] - Vars set on its own env, as stagedOmegaWith() takes them (default DEPLOYED).
 * @returns {Promise<object>} The instance.
 */
async function cmsOmega(targets, { id, owner, name = id } = ACME, env = DEPLOYED) {
  const { config } = await emulator();

  return stagedOmegaWith(config, (staged) => {
    staged.brand = { ...staged.brand, id, name };
    staged.repo = owner && { provider: 'github', owner };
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
 * @param {object} [options] - `{ now }` the request's start timestamp, `{ body }` what the caller sent, which an edit reads for the fields it names.
 * @returns {{ ctx: object, sent: object, logs: string[] }} The ctx, `{ code, body }` as the route sent it, and each line it logged.
 */
function routeContext(omega, { now, body = {} } = {}) {
  const res = recordingResponse();
  const { ctx, logs } = ownContext(omega, { req: { method: 'POST', headers: {}, query: {}, body }, res }, { functionName: 'cms-target' });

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
 * GitHub's list of one folder (`GET /git/trees/<commit>:<folder>`), the same at every commit.
 *
 * @param {string} target - The URL asked.
 * @param {object} settings - githubDouble()'s options.
 * @returns {Response} The reply.
 */
function folderList(target, { contents = {}, truncated, listRefusal }) {
  if (listRefusal) return jsonResponse(403, { message: listRefusal });

  const { pathname, searchParams } = new URL(target);
  const [, folder] = /\/git\/trees\/[^:]+:(.+)$/.exec(decodeURIComponent(pathname));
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
 * The picture at an address of the picture host: a REAL 8x8 JPEG, so the download, sharp's
 * metadata read and the base64 encode downstream are the real ones. Each address has a color
 * of its own, the same at every call.
 *
 * @param {string} address - The address, as the route asked for it.
 * @returns {Promise<Buffer>} Its bytes.
 */
async function pictureBytes(address) {
  const sharp = require('sharp');
  const [r, g, b] = createHash('sha1').update(address).digest();

  return sharp({ create: { width: 8, height: 8, channels: 3, background: { r, g, b } } }).jpeg().toBuffer();
}

/** The picture host's reply to a download of the picture at an address. */
async function pictureReply(address) {
  return new Response(await pictureBytes(address), { status: 200, headers: { 'content-type': 'image/jpeg' } });
}

/**
 * A GitHub API double: every call the CMS routes make, answered from memory and
 * RECORDED. It answers the picture host too, which is no call of the log.
 *
 * @param {object} [options] - `{ contents }` a path -> file-body map the contents API and the folder list serve, `{ truncated }` whether GitHub says it cut the list short, `{ listRefusal }` the reason it refuses the list with a 403.
 * @returns {{ fetch: Function, calls: Array<object>, pictures: string[] }} The fetch seam, the call log, and the address of each picture downloaded.
 */
function githubDouble(options) {
  const settings = options || {};
  const calls = [];
  const pictures = [];
  let blobs = 0;

  const fetchDouble = async (url, init) => {
    const call = callOf(url, init);
    const { method, url: target } = call;

    if (target.startsWith(PICTURE_HOST)) {
      pictures.push(target);
      return pictureReply(target);
    }

    calls.push(call);

    // The posts folder's list behind GET /content/posts
    if (target.includes('/git/trees/')) return folderList(target, settings);

    // The single-file read/write behind POST /admin/repo/content and the post
    // body behind GET /content/posts, the same file at every commit
    if (target.includes('/contents/')) {
      const filePath = decodeURIComponent(new URL(target).pathname.split('/contents/')[1]);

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

    // The Git Trees commit behind POST /admin/posts, on the head each branch has of its own
    if (target.includes('/git/ref/')) return jsonResponse(200, { object: { sha: `head-of-${decodeURIComponent(target).split('/git/ref/heads/')[1]}` } });
    if (target.includes('/git/commits/')) return jsonResponse(200, { tree: { sha: `tree-of-${target.split('/git/commits/')[1]}` } });
    if (target.endsWith('/git/blobs')) return jsonResponse(201, { sha: `blob-sha-${++blobs}` });
    if (target.endsWith('/git/trees')) return jsonResponse(201, { sha: 'new-tree-sha' });
    if (target.endsWith('/git/commits')) return jsonResponse(201, { sha: 'new-commit-sha' });
    if (target.includes('/git/refs/')) return jsonResponse(200, { object: { sha: 'new-commit-sha' } });

    // The publish dispatch
    if (target.includes('/actions/workflows/')) return jsonResponse(204, null);
    if (/\/repos\/[^/]+\/[^/]+$/.test(target)) return jsonResponse(200, { default_branch: 'main' });

    return jsonResponse(404, { message: `No double for ${method} ${target}` });
  };

  return { fetch: fetchDouble, calls: calls, pictures };
}

/**
 * A GitHub that answers one kind of call the case's way, and every other one as before. The log
 * holds them all.
 *
 * @param {object} github - A githubDouble() result.
 * @param {function(object): boolean} matches - A question about one entry of the log, as _github-repo.js names them.
 * @param {function(): Response} answer - The reply, as its refuse() makes one.
 * @returns {{ fetch: Function, calls: Array<object> }} The fetch seam and the same call log.
 */
function answeredAs(github, matches, answer) {
  const fetch = async (url, init) => {
    const call = callOf(url, init);
    if (!matches(call)) return github.fetch(url, init);

    github.calls.push(call);

    return answer();
  };

  return { fetch, calls: github.calls };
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
  return { sent: await readOn(await cmsOmega(targets, brand), settings, github), calls: github.calls };
}

/** Run the read route on an instance, and answer what it sent. */
async function readOn(omega, settings, github) {
  const { ctx, sent } = routeContext(omega);

  await withGithub(github, () => readPost({ ctx, omega, data: settings, analytics: { event() {} } }));

  return sent;
}

/**
 * A GitHub with the backend's own content route in front of it: an edit reads the post there, a
 * server of its own, so its answer here is the real read's, on the same instance.
 *
 * @param {object} omega - The instance.
 * @param {object} github - A githubDouble().
 * @returns {{ fetch: Function, asked: string[] }} The fetch seam, and each address the read was asked for.
 */
function withOwnRead(omega, github) {
  const asked = [];

  const fetch = async (url, init) => {
    if (!String(url).includes('/omega/content/posts')) return github.fetch(url, init);

    const query = Object.fromEntries(new URL(url).searchParams);
    asked.push(query.url);

    const { code, body } = await readOn(omega, query, github);

    return typeof body === 'string' ? new Response(body, { status: code }) : jsonResponse(code, body);
  };

  return { fetch, asked };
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
  const settings = { url: 'https://acme.com/blog/a-post', body: 'The edited body.', ...overrides };
  const { ctx, sent } = routeContext(omega, { body: settings });
  const { fetch, asked } = withOwnRead(omega, github);

  await withGithub({ fetch }, () => editPost({ ctx, omega, user, data: settings, analytics: { event() {} } }));

  return { sent, calls: github.calls, asked: asked.at(-1) };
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

/**
 * Run one CMS route on an instance, as the request pipeline does: its schema reads the request
 * first, and what the schema or the route refuses is answered with its own code. A field no
 * schema declares still reaches the route, so a case can hand it one.
 *
 * @param {object} omega - The instance.
 * @param {string} file - The route's file, as `admin/posts/get.js`, which is its schema's too.
 * @param {object} data - The request data.
 * @param {object} options - `{ github }` the repo behind it (_github-repo.js), `{ user }` the caller, `{ now }` the request's start.
 * @returns {Promise<{ sent: object, calls: Array<object>, events: Array<Array>, logs: string[] }>} What it sent, what GitHub saw of this run alone, each analytics event, and each line it logged.
 */
async function runOn(omega, file, data, { github, user = ADMIN_USER, now = NOW }) {
  // Loaded here, so a suite loads no route it does not run
  const [route, schema] = ['routes', 'schemas'].map((folder) => loadHandler(require.resolve(`../../dist/omega/${folder}/${file}`)));
  const { ctx, sent, logs } = routeContext(omega, { now, body: data });
  const earlier = github.calls.length;
  const events = [];
  const { data: declared, error } = validate(schema(), data);

  if (error) {
    ctx.respond(error, { code: 400 });
  } else {
    await withGithub(withOwnRead(omega, github), () => route({ ctx, omega, user, data: { ...data, ...declared }, analytics: { event: (...event) => events.push(event) } }))
      .catch((e) => ctx.respond(e, { code: e.code }));
  }

  return { sent, calls: github.calls.slice(earlier), events, logs };
}

/** `runOn()` for a brand with these targets, `{ brand, env }` among the options as cmsOmega() takes them. */
async function runAgainst(file, targets, data, { brand, env, ...options }) {
  return runOn(await cmsOmega(targets, brand, env), file, data, options);
}

/** `runAgainst()` for the delete of a post. */
function deleteAgainst(targets, data, options) {
  return runAgainst('admin/posts/delete.js', targets, data, options);
}

module.exports = {
  STAND_IN_TOKEN,
  PICTURE_HOST,
  pictureBytes,
  pictureReply,
  ADMIN_USER,
  BLOGGER_USER,
  ONE_WEBSITE,
  TWO_WEBSITES,
  POST_SETTINGS,
  EXISTING_POST,
  brandConfig,
  cmsOmega,
  routeContext,
  answerOf,
  jsonResponse,
  folderReply,
  callOf,
  githubDouble,
  answeredAs,
  withGithub,
  postFile,
  postsAt,
  readAgainst,
  createAgainst,
  editAgainst,
  writeAgainst,
  DEPLOYED,
  runOn,
  runAgainst,
  deleteAgainst,
};
