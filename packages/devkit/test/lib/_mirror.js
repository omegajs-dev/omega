/**
 * The GitHub stand-in of the push suites: a real bare repo in the case's own
 * folder, an exec that sends real git to it in place of github.com, and GitHub's
 * git data routes answered from it, so a push and a re-root move the same refs.
 */
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { execFileSync } = require('node:child_process');
const { runOk } = require('@omega.js/devkit/test');

const TOKEN = 'ghp_fixture_token';

/**
 * The bare repo that stands in for the one on GitHub. It answers a fetch that
 * leaves the file contents out, as GitHub does.
 * @param {string} base - The case's own folder.
 * @returns {string} The bare repo's path.
 */
function bareMirror(base) {
  const bare = path.join(base, 'mirror.git');
  runOk('git', ['init', '-q', '--bare', bare], { cwd: base });
  for (const [key, value] of [
    // The identity the git data double commits a re-rooted copy under
    ['user.email', 'mirror@example.com'],
    ['user.name', 'Mirror API'],
    ['uploadpack.allowFilter', 'true'],
  ]) runOk('git', ['config', key, value], { cwd: bare });
  return bare;
}

/**
 * An exec that runs REAL git, with the GitHub remote swapped for the bare repo:
 * the only thing a test cannot have is the network. A URL stands for a URL, since
 * git keeps no filtered fetch of a remote named by a path.
 * @param {string} bare - The bare repo standing in for the mirror.
 * @param {Array} calls - Collects every call.
 * @returns {Function} The exec to inject.
 */
function localRemote(bare, calls) {
  const remote = pathToFileURL(bare).href;
  return (file, args, options) => {
    calls.push({ file, args, options });
    const rewritten = args.map((arg) => (String(arg).startsWith('https://github.com/') ? remote : arg));
    return execFileSync(file, rewritten, { encoding: 'utf8', ...options });
  };
}

/**
 * GitHub's git data routes for one ref, answered from the bare mirror: a re-root
 * it accepts moves the real ref the real fetch and push then see.
 * @param {string} bare - The bare repo standing in for the mirror.
 * @param {object} [options] - `refuse`: the write (`create` or `patch`) answered with a 403 whose body echoes the token;
 *   `empty`: a missing ref answers the 409 of a repo with no commits, in place of the 404;
 *   `lag`: how many ref reads after a PATCH still answer the old tip, as GitHub's replicas trail a write.
 * @returns {{ fetchFn: Function, calls: object[], created: string[] }} The double.
 */
function mirrorApi(bare, { refuse = null, empty = false, lag = 0 } = {}) {
  const calls = [];
  const created = [];
  let stale = null;
  let staleReads = 0;
  const answer = (status, body) => ({
    ok: status >= 200 && status < 300,
    status,
    statusText: String(status),
    json: async () => body,
    text: async () => JSON.stringify(body),
  });
  const refused = () => answer(403, { message: `Resource not accessible by integration (${TOKEN})` });
  const git = (args) => runOk('git', args, { cwd: bare }).trim();

  const fetchFn = async (url, init = {}) => {
    const route = String(url).replace(/^https:\/\/api\.github\.com\/repos\/[^/]+\/[^/]+/, '');
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ method, route, body });

    const refRead = route.match(/^\/git\/ref\/heads\/(.+)$/);
    if (method === 'GET' && refRead) {
      let sha = null;
      try {
        sha = git(['rev-parse', '--verify', '--quiet', `refs/heads/${refRead[1]}`]);
      } catch {
        return empty ? answer(409, { message: 'Git Repository is empty.' }) : answer(404, { message: 'Not Found' });
      }
      if (staleReads > 0) {
        staleReads -= 1;
        sha = stale;
      }
      return answer(200, { ref: `refs/heads/${refRead[1]}`, object: { type: 'commit', sha } });
    }
    const commitRead = route.match(/^\/git\/commits\/([0-9a-f]{40})$/);
    if (method === 'GET' && commitRead) {
      const [tree, parents, ...message] = git(['log', '-1', '--format=%T%n%P%n%B', commitRead[1]]).split('\n');
      return answer(200, { sha: commitRead[1], tree: { sha: tree }, message: message.join('\n'), parents: parents.split(' ').filter(Boolean).map((sha) => ({ sha })) });
    }
    if (method === 'POST' && route === '/git/commits') {
      if (refuse === 'create') return refused();
      const sha = git(['commit-tree', body.tree, ...body.parents.flatMap((parent) => ['-p', parent]), '-m', body.message]);
      created.push(sha);
      return answer(201, { sha, tree: { sha: body.tree }, parents: body.parents.map((parent) => ({ sha: parent })) });
    }
    const refPatch = route.match(/^\/git\/refs\/heads\/(.+)$/);
    if (method === 'PATCH' && refPatch) {
      if (refuse === 'patch') return refused();
      stale = git(['rev-parse', `refs/heads/${refPatch[1]}`]);
      staleReads = lag;
      git(['update-ref', `refs/heads/${refPatch[1]}`, body.sha]);
      return answer(200, { ref: `refs/heads/${refPatch[1]}`, object: { type: 'commit', sha: body.sha } });
    }

    throw new Error(`the mirror API was asked for ${method} ${route}`);
  };

  return { fetchFn, calls, created };
}

/** A rev resolved in the bare repo: a ref, or `<ref>^` for its parent. */
function revOf(bare, rev) {
  return runOk('git', ['rev-parse', rev], { cwd: bare }).trim();
}

/** How many commits a ref's history holds. */
function countOf(bare, ref) {
  return runOk('git', ['rev-list', '--count', ref], { cwd: bare }).trim();
}

/** The paths a ref's tree carries, sorted. */
function treeOf(bare, ref) {
  return runOk('git', ['ls-tree', '-r', '--name-only', ref], { cwd: bare }).trim().split('\n').sort();
}

/**
 * Another push's commit, landed on the ref on top of <tip>, with <tip>'s own files.
 * @returns {string} Its sha.
 */
function landForeign(bare, ref, tip) {
  const foreign = runOk('git', ['commit-tree', `${tip}^{tree}`, '-p', tip, '-m', 'foreign'], { cwd: bare }).trim();
  runOk('git', ['update-ref', `refs/heads/${ref}`, foreign], { cwd: bare });
  return foreign;
}

/** The recorded git calls that ran `verb`. */
function gitCalls(calls, verb) {
  return calls.filter((call) => call.args.includes(verb));
}

/** Whether any recorded push spelled a force, as a flag or a `+` refspec. */
function forcedPush(calls) {
  return gitCalls(calls, 'push')
    .some((call) => call.args.some((arg) => /^(--force|-f$)/.test(String(arg)) || String(arg).startsWith('+')));
}

module.exports = { TOKEN, bareMirror, localRemote, mirrorApi, revOf, countOf, treeOf, landForeign, gitCalls, forcedPush };
