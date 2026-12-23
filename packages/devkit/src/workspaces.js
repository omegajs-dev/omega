/**
 * workspaces: which packages an install root holds, the ONE reading of a manifest's
 * `workspaces`, for the pack step of a deploy and for `omega update` at the monorepo root.
 */

const fs = require('fs');
const path = require('path');
const jetpack = require('fs-jetpack');

/** The workspace globs a manifest declares, in either supported spelling. */
function workspaceGlobs(pkg) {
  const workspaces = (pkg || {}).workspaces;
  if (!workspaces) {
    return [];
  }

  return Array.isArray(workspaces) ? workspaces : (workspaces.packages || []);
}

/**
 * Every manifest an install of `dir` resolves: the root's, then each workspace
 * member's. Only the globs are read, never the tree: a linked package can hold a
 * link back to itself, which a walk follows until the path is too long.
 * @param {string} dir - The install root.
 * @param {object} pkg - Its parsed package.json.
 * @returns {Array<{ dir: string, file: string, pkg: object, root: boolean }>} The manifests.
 */
function collectManifests(dir, pkg) {
  const manifests = [{ dir, file: path.join(dir, 'package.json'), pkg, root: true }];

  for (const pattern of workspaceGlobs(pkg)) {
    // The folders, not their manifests: a glob steps over a linked folder it has to look
    // inside, and npm counts one as a member. A trailing slash asks it to look inside too.
    for (const folder of fs.globSync(pattern.replace(/\/$/, ''), { cwd: dir }).sort()) {
      const file = path.resolve(dir, folder, 'package.json');
      // An install never reads a manifest out of node_modules as a member
      if (file.split(path.sep).includes('node_modules') || !fs.existsSync(file)) {
        continue;
      }

      const member = jetpack.read(file, 'json');
      if (member) {
        manifests.push({ dir: path.dirname(file), file, pkg: member, root: false });
      }
    }
  }

  return manifests;
}

module.exports = { workspaceGlobs, collectManifests };
