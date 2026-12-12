/**
 * linkFixtureDeps: a framework's bundled fixture resolves the framework and its
 * deps through the require climb from its own folder. Where that climb cannot
 * reach one (a fixture staged outside any install), it is linked into the
 * fixture's node_modules. Where it can (a fixture inside the package), nothing
 * is linked: a link back to the package is a cycle a recursive walk loops on.
 */
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');

const LINK_TYPE = process.platform === 'win32' ? 'junction' : 'dir';

/**
 * Link each of the framework and its deps the project's climb cannot reach.
 * @param {{project: string, framework: {name: string, root: string}, deps: string[], warn: function(string): void}} options -
 *   The project the climb starts from; the framework's package name and root; the deps' names, each
 *   linked to the folder the framework's own climb finds it in; and where a link that fails is told.
 * @returns {() => void} The undo: removes the links and the folders made for them, newest first, and nothing else.
 */
function linkFixtureDeps({ project, framework, deps, warn }) {
  const targets = [[framework.name, framework.root], ...deps.map((name) => [name, installDir(name, framework.root)])];
  const made = [];

  for (const [name, target] of targets) {
    if (installDir(name, project) !== null || target === null) continue;
    const linkPath = path.join(project, 'node_modules', name);
    try {
      const firstMade = fs.mkdirSync(path.dirname(linkPath), { recursive: true });
      if (firstMade) made.push(...dirsBetween(firstMade, path.dirname(linkPath)));
      fs.symlinkSync(target, linkPath, LINK_TYPE);
      made.push(linkPath);
    } catch (e) {
      warn(`could not link ${name}: ${e.message}`);
    }
  }

  return () => {
    for (const each of made.reverse()) {
      try {
        fs.unlinkSync(each);
      } catch (_) {
        // A folder made for a link, or a Windows junction; one still holding anything else stays.
        try { fs.rmdirSync(each); } catch (__) { /* not empty: not ours alone */ }
      }
    }
  };
}

// The folder the require climb from `root` finds package `name` in, or null.
// Read off the climb's own lookup folders, never require.resolve: that answers
// a self-reference from the caller's own package, whatever folder it is given.
function installDir(name, root) {
  const lookups = createRequire(path.join(root, 'package.json')).resolve.paths(name) || [];
  const found = lookups.map((dir) => path.join(dir, name)).find((dir) => fs.existsSync(dir));
  return found || null;
}

// Every folder from `top` down to `bottom`, top first: what one recursive mkdir made.
function dirsBetween(top, bottom) {
  const dirs = [bottom];
  while (dirs[0] !== top) dirs.unshift(path.dirname(dirs[0]));
  return dirs;
}

module.exports = { linkFixtureDeps, LINK_TYPE };
