/**
 * GitHub operations for the seo service, over devkit's `gh` (an argv array,
 * never a shell). Kept separate from the repo service's client because parasite
 * repos need a per-item auth model: every method takes an optional `keyName`,
 * the `.env` key that holds the content item's own token, which that one call
 * acts with, falling back to the default `gh` auth.
 * Tests fake this surface method for method via context.seoApi.
 */
const { gh, ghJson, isMissingOrEmpty, isNotFound } = require('@omega.js/devkit/github-repo');

/**
 * The GitHub surface the seo service's step calls.
 *
 * @param {object} [options]
 * @param {object} [options.env] - The environment `gh` runs in (default `process.env`)
 * @returns {object} The methods below
 */
function createSeoApi({ env = process.env } = {}) {
  const read = (endpoint, keyName) => ghJson(['api', endpoint], { env, keyName });

  const readOrNull = (endpoint, keyName) => {
    try {
      return read(endpoint, keyName);
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
  };

  const write = (endpoint, method, body, keyName) => ghJson(
    ['api', endpoint, '-X', method, '--input', '-'],
    { env, keyName, input: JSON.stringify(body) },
  );

  return {
    /** Repo details, or null when it doesn't exist. */
    getRepo(slug, keyName) {
      return readOrNull(`repos/${slug}`, keyName);
    },

    /** Create a public repo with an auto-init README. */
    createRepo(slug, description, keyName) {
      gh(['repo', 'create', slug, '--public', '--add-readme', ...(description ? ['--description', description] : [])], { env, keyName });
    },

    /**
     * Flat file tree ([{ path, type }]) of `branch`, the repo's default one, which a write lands
     * on. [] is a repo with no files yet (GitHub's 404 and 409): any other failure throws, since
     * a real repo taken for an empty one would be written over.
     */
    getTree(slug, keyName, branch) {
      let answer;
      try {
        answer = read(`repos/${slug}/git/trees/${encodeURIComponent(branch)}?recursive=1`, keyName);
      } catch (error) {
        if (isMissingOrEmpty(error)) return [];
        throw error;
      }

      if (!Array.isArray(answer?.tree)) throw new Error(`GitHub gave no file list for ${slug}`);
      return answer.tree;
    },

    /** Contents-API file record ({ content: base64, sha }), or null when absent. */
    getContents(slug, path, keyName) {
      return readOrNull(`repos/${slug}/contents/${path}`, keyName);
    },

    /** Create/update a file via the Contents API (body: message, content, sha?, author?, committer?). */
    putContents(slug, path, body, keyName) {
      return write(`repos/${slug}/contents/${path}`, 'PUT', body, keyName);
    },

    /** Delete a file via the Contents API (body: message, sha, author?, committer?). */
    deleteContents(slug, path, body, keyName) {
      return write(`repos/${slug}/contents/${path}`, 'DELETE', body, keyName);
    },

    /** PATCH repo settings from a JSON body (description, homepage, ...). */
    patchRepo(slug, fields, keyName) {
      return write(`repos/${slug}`, 'PATCH', fields, keyName);
    },

    /** Current topic names. */
    getTopics(slug, keyName) {
      return read(`repos/${slug}/topics`, keyName)?.names || [];
    },

    /** Replace the topic set. */
    putTopics(slug, names, keyName) {
      return write(`repos/${slug}/topics`, 'PUT', { names }, keyName);
    },

    /** Whether the authenticated user has starred the repo: GitHub's 404 alone is a no. */
    isStarred(slug, keyName) {
      try {
        gh(['api', `user/starred/${slug}`, '-X', 'GET'], { env, keyName });
        return true;
      } catch (error) {
        if (isNotFound(error)) return false;
        throw error;
      }
    },

    /** Star the repo as the authenticated user. */
    starRepo(slug, keyName) {
      gh(['api', `user/starred/${slug}`, '-X', 'PUT'], { env, keyName });
    },
  };
}

module.exports = { createSeoApi };
