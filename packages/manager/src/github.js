/**
 * The door a brand's own publisher takes to GitHub (`@omega.js/manager/github`):
 * the helpers every OMEGA deploy uses, so a brand that publishes folders to other
 * repos holds no copy of them. `ensureRepo` makes and reconciles a repo,
 * `pushFolder` puts a folder on one of its branches.
 * How to use it: docs/manager/brand.md.
 */
const { ensureRepo } = require('@omega.js/devkit/github-repo');
const { pushFolder } = require('@omega.js/devkit/push-folder');

module.exports = { ensureRepo, pushFolder };
