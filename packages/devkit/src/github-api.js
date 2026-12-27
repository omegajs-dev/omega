/**
 * github-api: how devkit talks to GitHub's REST API over fetch. The base, the
 * headers, the fetch a stop ends, the text of a failure, the git data call shape and
 * the short sha, in a leaf file every deploy module can import. The repo settings go
 * through the `gh` CLI instead (`github-repo.js`).
 */

const { envSchemaEntry } = require('@omega.js/config/env-schema');

const { scrubToken } = require('./git-auth.js');
const { stopError } = require('./stop-signals.js');

const API_BASE = 'https://api.github.com';
// The one line for a run that needs a GitHub token and has none.
const NO_TOKEN = `No GitHub token: set GH_TOKEN in .env, or sign in with \`${envSchemaEntry('GH_TOKEN').signIn.run}\``;

/** The headers every GitHub REST call here carries. */
function ghHeaders(token) {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'omega-deploy',
  };
}

/**
 * The fetch of a run that can be asked to stop: an ask ends every call under way, answered or
 * not, and no other starts.
 * @param {object} [stop] - The run's hearStop; without one the fetch is answered as it is.
 * @param {Function} [fetchFn] - Injectable fetch (tests).
 * @returns {Function} A fetch that throws stopError's for a stop.
 */
function fetchUntilStop(stop, fetchFn = fetch) {
  if (!stop) return fetchFn;

  const end = new AbortController();
  const stopped = stop.asked.then(({ signal }) => {
    end.abort(stopError(signal));
    throw end.signal.reason;
  });
  // A run may hold no call at the ask
  stopped.catch(() => {});

  return async (url, init) => {
    await stop.throwIfAsked();
    return Promise.race([fetchFn(url, { ...init, signal: end.signal }), stopped]);
  };
}

/**
 * A failed GitHub call's status and response body, the body being where GitHub
 * says why (a token without admin scope explains itself there).
 *
 * @param {Response} response - The failed response.
 * @returns {Promise<string>} `(<status>): <body>`.
 */
async function failureDetail(response) {
  const body = await response.text().catch(() => '');
  return `(${response.status}): ${body || response.statusText || 'unknown error'}`;
}

/**
 * The git data API call shape every call here shares, bound to one repo and token.
 * @param {object} options - Options.
 * @param {string} options.owner - The repo's owner.
 * @param {string} options.repo - The repo's bare name.
 * @param {string} options.token - The GitHub token, scrubbed from a failure.
 * @param {Function} [options.fetchFn] - Injectable fetch (tests).
 * @returns {object} `call(route, init)` answers the response; `read(response, expected, what)` its
 *   json, null for an accepted non-2xx, else throws `<what> on <owner>/<repo> failed`; `fail(response,
 *   compose)` the scrubbed Error `compose(detail)` words; `refHead(name)` the branch's sha or null.
 */
function gitData({ owner, repo, token, fetchFn = fetch }) {
  const call = (route, init) => fetchFn(`${API_BASE}/repos/${owner}/${repo}${route}`, { headers: ghHeaders(token), ...init });
  const fail = async (response, compose) => new Error(scrubToken(compose(await failureDetail(response)), token));
  const read = async (response, expected, what) => {
    if (!expected.includes(response.status)) {
      throw await fail(response, (detail) => `${what} on ${owner}/${repo} failed ${detail}`);
    }
    // Every ACCEPTED non-2xx reads as "not there": a 404 for a file the branch
    // does not hold, a 409 for a repo with no commits at all.
    return response.status < 300 ? response.json() : null;
  };

  // A repo with no such branch answers 404, and a freshly created one 409 `Git
  // Repository is empty.`: both are no head.
  const refHead = async (name) => {
    const ref = await read(await call(`/git/ref/heads/${encodeURIComponent(name)}`), [200, 404, 409], `Reading ${name}`);
    return ref ? ref.object.sha : null;
  };

  return { call, read, fail, refHead };
}

/**
 * A sha as every GitHub surface shows it: the first seven characters, so a snapshot
 * sha reads the same in a dispatch line, a follow line and a brand root's log.
 *
 * @param {string} sha - The full commit sha.
 * @returns {string} its short form
 */
function shortSha(sha) {
  return String(sha).slice(0, 7);
}

module.exports = { API_BASE, NO_TOKEN, ghHeaders, fetchUntilStop, failureDetail, gitData, shortSha };
