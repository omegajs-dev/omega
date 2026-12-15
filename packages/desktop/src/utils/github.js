// The Octokit factory for the release pipeline (uploads, the draft flip).
//
// WHICH repo a verb addresses is not decided here, and never from a git remote: a nested
// brand would resolve to the ENCLOSING repo. It is @omega.js/config's `sourceRepo` and
// `releasesRepo`. CREATING one is `@omega.js/devkit/github-repo`'s ensureRepo.
//
// Null without GH_TOKEN, so a caller chooses to no-op or to bail with a friendly message.

// silent: true — pass a no-op logger so transient 404s during polling (e.g. fetching
// in-progress job logs) don't spam the console. Errors still surface via thrown rejections.
function getOctokit({ silent = false, env = process.env } = {}) {
  const token = env.GH_TOKEN;
  if (!token) return null;
  const { Octokit } = require('@octokit/rest');
  const config = { auth: token };
  if (silent) {
    const noop = () => {};
    config.log = { debug: noop, info: noop, warn: noop, error: noop };
  }
  return new Octokit(config);
}

module.exports = {
  getOctokit,
};
