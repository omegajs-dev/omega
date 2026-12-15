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
const jetpack = require('fs-jetpack');
const { mkTmp, writeTree, applyEnv, emulator } = require('@omega.js/backend/test');

const { loadConfig } = require('./_shared-config.js');
const { stagedOmegaWith } = require('./_staged-omega.js');
const { recordingResponse } = require('./_route-harness.js');
const Context = require('../../dist/omega/context.js');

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

  return loadConfig(root, 'backend', { record: false }).config;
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
 * A GitHub API double: every call the CMS routes make, answered from memory and
 * RECORDED.
 *
 * @param {object} [options] - `{ searchItems }` the code-search hits to answer with, `{ contents }` a path -> file-body map the contents API serves.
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

    // The code search behind GET /content/post
    if (target.includes('/search/code')) {
      const items = settings.searchItems || [];
      return jsonResponse(200, { total_count: items.length, items: items });
    }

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
 * A `wonderful-fetch` stand-in for the post route's image downloader: it writes
 * a REAL 8x8 JPEG at the requested destination, so sharp's metadata read and
 * the base64 encode downstream are the real ones.
 *
 * @returns {Function} The downloader.
 */
function imageDownloader() {
  const sharp = require('sharp');

  return async (url, options) => {
    const destination = `${options.download}.jpg`;
    const buffer = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#ffffff' } }).jpeg().toBuffer();

    jetpack.write(destination, buffer);

    return { path: destination };
  };
}

/** An admin user the CMS routes accept. */
const ADMIN_USER = { authenticated: true, roles: { admin: true, blogger: false } };

module.exports = {
  ADMIN_USER,
  brandConfig,
  cmsOmega,
  routeContext,
  jsonResponse,
  githubDouble,
  withGithub,
  imageDownloader,
};
