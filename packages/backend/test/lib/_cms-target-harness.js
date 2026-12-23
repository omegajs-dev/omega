/**
 * Shared harness for the CMS target-path cases.
 *
 * The REAL route handlers run on a REAL Omega booted on the brand's own config (staged
 * on disk and read back through the backend loader) and a real Context, with only the
 * external sinks doubled: the `res` the route answers on, and GitHub's API.
 *
 * GitHub is doubled at `globalThis.fetch`, the seam Octokit resolves per call, and the
 * double RECORDS every call, so the request Octokit would have sent is the assertion.
 *
 * `_`-prefixed, so the runner never discovers it as a suite.
 */
const path = require('node:path');
const { mkTmp, writeTree, applyEnv, emulator } = require('@omega.js/backend/test');

const { loadConfig } = require('./_shared-config.js');
const { stagedOmegaWith } = require('./_staged-omega.js');
const { recordingResponse } = require('./_route-harness.js');
const Context = require('../../dist/omega/context.js');
const { loadHandler } = require('../../dist/omega/libraries/load-handler.js');
const createPost = loadHandler(require.resolve('../../dist/omega/routes/admin/post/post.js'));
const editPost = loadHandler(require.resolve('../../dist/omega/routes/admin/post/put.js'));
const readPost = loadHandler(require.resolve('../../dist/omega/routes/content/post/get.js'));
const writeContent = loadHandler(require.resolve('../../dist/omega/routes/admin/repo/content/post.js'));

// The token every CMS route asks for, in the process of each suite that loads this file.
applyEnv({ GH_TOKEN: 'test-token' });

/**
 * A real brand config on disk, composed through the real backend loader.
 *
 * @param {object} targets - The `targets` map, e.g. `{ web: { type: 'web' }, backend: { type: 'backend' } }`.
 * @returns {object} The composed config a route receives as `omega.config`.
 */
function brandConfig(targets) {
  const root = writeTree({
    'config/omega.json5': `{
    brand: { id: 'acme', name: 'Acme' },
    repo: { provider: 'github', owner: 'Acme-Org' },
    targets: ${JSON.stringify(targets)},
  }`,
  }, 'cms-target-');

  return loadConfig(root, 'backend').config;
}

/**
 * A real Omega on the run's staged project, its brand this suite's and its `targets` the
 * case's: what a deployed backend of that brand boots.
 *
 * @param {object} targets - The `targets` map, as brandConfig() takes it.
 * @returns {Promise<object>} The instance.
 */
async function cmsOmega(targets) {
  const { config } = await emulator();

  return stagedOmegaWith(config, (staged) => {
    staged.brand = { ...staged.brand, id: 'acme', name: 'Acme' };
    staged.repo = { provider: 'github', owner: 'Acme-Org' };
    staged.targets = targets;
  });
}

/**
 * A real Context a CMS route answers on, over the recording `res` of the
 * direct-call harness (_route-harness.js).
 *
 * @param {object} omega - The instance.
 * @param {object} [options] - `{ now }` the request's start timestamp.
 * @returns {{ ctx: object, sent: object }} The ctx, and `{ code, body }` as the route sent it.
 */
function routeContext(omega, { now } = {}) {
  const res = recordingResponse();
  const ctx = new Context(omega, { req: { method: 'POST', headers: {}, query: {}, body: {} }, res }, { functionName: 'cms-target' });

  ctx.tmpdir = mkTmp('cms-target-tmp-');
  if (now) ctx.meta.startTime.timestamp = now;

  return { ctx, sent: res.sent };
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
 * GitHub's list of one folder on the default branch (`GET /git/trees/HEAD:<folder>`): each
 * file and each folder in it, named from it and in the order of their names, what a
 * subfolder holds only with `recursive`, and a 404 for a folder no file is in.
 *
 * @param {string} target - The URL asked.
 * @param {object} settings - githubDouble()'s options.
 * @returns {Response} The reply.
 */
function folderList(target, { contents = {}, truncated = false, listRefusal }) {
  if (listRefusal) return jsonResponse(403, { message: listRefusal });

  const { pathname, searchParams } = new URL(target);
  const [, folder] = decodeURIComponent(pathname).split('/git/trees/HEAD:');
  const files = Object.keys(contents)
    .filter((filePath) => filePath.startsWith(`${folder}/`))
    .map((filePath) => filePath.slice(folder.length + 1));

  if (!files.length) return jsonResponse(404, { message: 'Not Found' });

  // `2026/guest/a.md` is in two folders, `2026` and `2026/guest`
  const folders = files.flatMap((file) => file.split('/').slice(0, -1).map((name, depth, names) => names.slice(0, depth + 1).join('/')));
  const tree = [
    ...[...new Set(folders)].map((name) => ({ path: name, type: 'tree' })),
    ...files.map((name) => ({ path: name, type: 'blob' })),
  ]
    .filter((entry) => searchParams.has('recursive') || !entry.path.includes('/'))
    .sort((a, b) => (a.path < b.path ? -1 : 1));

  return jsonResponse(200, { sha: 'folder-tree-sha', tree, truncated });
}

/**
 * A GitHub API double: every call the CMS routes make, answered from memory and
 * RECORDED.
 *
 * @param {object} [options] - `{ contents }` a path -> file-body map the contents API and the folder list serve, `{ truncated }` whether GitHub says it cut the list short, `{ listRefusal }` the reason it refuses the list with a 403.
 * @returns {{ fetch: Function, calls: Array<object> }} The fetch seam and the call log.
 */
function githubDouble(options) {
  const settings = options || {};
  const calls = [];
  let blobs = 0;

  const fetchDouble = async (url, init) => {
    const method = ((init || {}).method || 'GET').toUpperCase();
    const body = (init || {}).body ? JSON.parse(init.body) : null;
    const target = String(url);
    calls.push({ method: method, url: target, body: body });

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
 * Run the thunk with GitHub doubled, restoring the fetch after.
 *
 * @param {object} github - A githubDouble() result.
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

/**
 * The image host's reply to the post route's download: a REAL 8x8 JPEG, so the
 * download, sharp's metadata read and the base64 encode downstream are the real ones.
 *
 * @returns {Promise<Response>} The reply.
 */
async function imageResponse() {
  const sharp = require('sharp');
  const buffer = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#ffffff' } }).jpeg().toBuffer();

  return new Response(buffer, { status: 200, headers: { 'content-type': 'image/jpeg' } });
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
  headerImageURL: 'https://images.unsplash.com/photo-1',
  body: 'The body of the post.',
  postPath: 'guest',
  id: 1234,
};

/** What a post's file holds. */
const POST_FILE = [
  '---',
  'post:',
  '  title: A Post',
  '  description: A post about posting',
  '  author: guest',
  '  id: 1234',
  '  tags: []',
  '  categories: []',
  '---',
  '',
  'The body of the post.',
].join('\n');

/** The path of a post already in the brand's one website. */
const EXISTING_POST = 'targets/web/src/_posts/2025/guest/2025-12-30-a-post.md';

/**
 * The `contents` of a repo holding a post at each of these paths.
 *
 * @param {...string} filePaths - The paths.
 * @returns {object} The path -> file-body map githubDouble() serves.
 */
function postsAt(...filePaths) {
  return Object.fromEntries(filePaths.map((filePath) => [filePath, POST_FILE]));
}

/**
 * Run the read route for a brand with these targets.
 *
 * @param {object} targets - The `targets` map, as brandConfig() takes it.
 * @param {object} settings - The request data.
 * @param {object} github - A githubDouble().
 * @returns {Promise<{ sent: object, calls: Array<object> }>} What it sent and what GitHub saw.
 */
async function readAgainst(targets, settings, github) {
  const omega = await cmsOmega(targets);
  const { ctx, sent } = routeContext(omega);

  await withGithub(github, () => readPost({ ctx, omega, data: settings, analytics: { event() {} } }));

  return { sent, calls: github.calls };
}

/**
 * Run the create route for a brand with these targets.
 *
 * @param {object} targets - The `targets` map, as brandConfig() takes it.
 * @param {object} [overrides] - Request data laid on POST_SETTINGS.
 * @param {object} [options] - `{ now }` the request's start, `{ user }` the caller, `{ github }` a githubDouble() of the case's own, to read when the route throws.
 * @returns {Promise<{ sent: object, calls: Array<object>, settings: object }>} What it sent, what GitHub saw, and the data as the route left it.
 */
async function createAgainst(targets, overrides, { now = NOW, user = ADMIN_USER, github = githubDouble() } = {}) {
  const omega = await cmsOmega(targets);
  const { ctx, sent } = routeContext(omega, { now });
  const settings = { ...POST_SETTINGS, ...overrides };

  // The header image sits on somebody else's host, answered at the same fetch seam
  const fetch = (url, init) => (String(url).startsWith(settings.headerImageURL) ? imageResponse() : github.fetch(url, init));

  await withGithub({ fetch }, () => createPost({ ctx, omega, user, data: settings, analytics: { event() {} } }));

  return { sent, calls: github.calls, settings: settings };
}

/**
 * Run the edit route on a one-website brand.
 *
 * @param {string} existing - The path of the one post the website holds, as EXISTING_POST.
 * @param {object} [overrides] - Request data laid on the edit's own.
 * @param {object} [options] - `{ user }`, as createAgainst() takes it.
 * @returns {Promise<{ sent: object, calls: Array<object>, asked: string }>} What it sent, what GitHub saw, and the address it asked the read for.
 */
async function editAgainst(existing, overrides, { user = ADMIN_USER } = {}) {
  const github = githubDouble({ contents: postsAt(existing) });
  const omega = await cmsOmega(ONE_WEBSITE);
  const { ctx, sent } = routeContext(omega);
  let asked;

  // The route reads the post through the backend's own content route, a server of its own:
  // its answer here is the real read's, over the same GitHub
  const fetch = async (url, init) => {
    if (!String(url).includes('/omega/content/post')) return github.fetch(url, init);

    const query = Object.fromEntries(new URL(url).searchParams);
    asked = query.url;

    const { sent: read } = await readAgainst(ONE_WEBSITE, query, github);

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

module.exports = {
  ADMIN_USER,
  BLOGGER_USER,
  ONE_WEBSITE,
  TWO_WEBSITES,
  EXISTING_POST,
  brandConfig,
  cmsOmega,
  githubDouble,
  postsAt,
  readAgainst,
  createAgainst,
  editAgainst,
  writeAgainst,
};
