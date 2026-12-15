/**
 * GitHub operations for the seo service, over devkit's `gh` (an argv array,
 * never a shell). Kept separate from the repo service's client because parasite
 * repos need a per-item auth model: every method takes an optional token (the
 * content item's author identity, a GH_TOKEN override for that one call),
 * falling back to the default `gh` auth.
 * Tests fake this surface method for method via context.seoApi.
 */
const { gh, ghJson, isNotFound } = require('@omega.js/devkit/github-repo');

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

    /** Flat file tree of the main branch ([{ path, type }]); [] when unreadable (e.g. empty repo). */
    getTree(slug, token) {
      try {
        return read(`repos/${slug}/git/trees/main?recursive=1`, token)?.tree || [];
      } catch {
        return [];
      }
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

    /** Whether the authenticated (token) user has starred the repo. */
    isStarred(slug, token) {
      try {
        gh(['api', `user/starred/${slug}`, '-X', 'GET'], optionsFor(token));
        return true;
      } catch {
        return false;
      }
    },

    /** Star the repo as the authenticated (token) user. */
    starRepo(slug, token) {
      gh(['api', `user/starred/${slug}`, '-X', 'PUT'], optionsFor(token));
    },
  };
}

module.exports = { createSeoApi };
