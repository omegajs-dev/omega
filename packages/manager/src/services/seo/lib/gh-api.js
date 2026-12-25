/**
 * GitHub operations for the seo service, over devkit's `gh` (an argv array,
 * never a shell). Kept separate from the repo service's client because parasite
 * repos need a per-item auth model: every method takes an optional token (the
 * content item's author identity, a GH_TOKEN override for that one call),
 * falling back to the default `gh` auth.
 * Tests fake this surface method for method via context.seoApi.
 */
const { gh, ghJson, httpStatus, isNotFound } = require('@omega.js/devkit/github-repo');

// What GitHub answers for the files of a repo that has none: no such branch yet, an empty repo
const NO_FILES = [404, 409];

/**
 * The GitHub surface the seo service's step calls.
 *
 * @param {object} [options]
 * @param {object} [options.env] - The environment `gh` runs in (default `process.env`)
 * @returns {object} The methods below
 */
function createSeoApi({ env = process.env } = {}) {
  const optionsFor = (token) => ({ env: token ? { ...env, GH_TOKEN: token } : env });

  const read = (endpoint, token) => ghJson(['api', endpoint], optionsFor(token));

  const readOrNull = (endpoint, token) => {
    try {
      return read(endpoint, token);
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
  };

  const write = (endpoint, method, body, token) => ghJson(
    ['api', endpoint, '-X', method, '--input', '-'],
    { ...optionsFor(token), input: JSON.stringify(body) },
  );

  return {
    /** Repo details, or null when it doesn't exist. */
    getRepo(slug, token) {
      return readOrNull(`repos/${slug}`, token);
    },

    /** Create a public repo with an auto-init README. */
    createRepo(slug, description, token) {
      gh(['repo', 'create', slug, '--public', '--add-readme', ...(description ? ['--description', description] : [])], optionsFor(token));
    },

    /**
     * Flat file tree ([{ path, type }]) of `branch`, the repo's default one, which a write lands
     * on. [] is a repo with no files yet (GitHub's 404 and 409): any other failure throws, since
     * a real repo taken for an empty one would be written over.
     */
    getTree(slug, token, branch) {
      let answer;
      try {
        answer = read(`repos/${slug}/git/trees/${encodeURIComponent(branch)}?recursive=1`, token);
      } catch (error) {
        if (NO_FILES.includes(httpStatus(error))) return [];
        throw error;
      }

      if (!Array.isArray(answer?.tree)) throw new Error(`GitHub gave no file list for ${slug}`);
      return answer.tree;
    },

    /** Contents-API file record ({ content: base64, sha }), or null when absent. */
    getContents(slug, path, token) {
      return readOrNull(`repos/${slug}/contents/${path}`, token);
    },

    /** Create/update a file via the Contents API (body: message, content, sha?, author?, committer?). */
    putContents(slug, path, body, token) {
      return write(`repos/${slug}/contents/${path}`, 'PUT', body, token);
    },

    /** Delete a file via the Contents API (body: message, sha, author?, committer?). */
    deleteContents(slug, path, body, token) {
      return write(`repos/${slug}/contents/${path}`, 'DELETE', body, token);
    },

    /** PATCH repo settings from a JSON body (description, homepage, ...). */
    patchRepo(slug, fields, token) {
      return write(`repos/${slug}`, 'PATCH', fields, token);
    },

    /** Current topic names. */
    getTopics(slug, token) {
      return read(`repos/${slug}/topics`, token)?.names || [];
    },

    /** Replace the topic set. */
    putTopics(slug, names, token) {
      return write(`repos/${slug}/topics`, 'PUT', { names }, token);
    },

    /** Whether the authenticated (token) user has starred the repo: GitHub's 404 alone is a no. */
    isStarred(slug, token) {
      try {
        gh(['api', `user/starred/${slug}`, '-X', 'GET'], optionsFor(token));
        return true;
      } catch (error) {
        if (isNotFound(error)) return false;
        throw error;
      }
    },

    /** Star the repo as the authenticated (token) user. */
    starRepo(slug, token) {
      gh(['api', `user/starred/${slug}`, '-X', 'PUT'], optionsFor(token));
    },
  };
}

module.exports = { createSeoApi };
