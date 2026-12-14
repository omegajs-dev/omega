/**
 * packedBrand(files, prefix, packages): a brand root with packages of this repo
 * installed as a brand gets them, unpacked from their own tarballs, so a suite
 * sees what ships and no private package is in reach.
 */

const fs = require('node:fs');
const path = require('node:path');
const { resolvePackageDir } = require('../local.js');
const { runOk } = require('./run-ok.js');
const { writeLinkedTree } = require('./write-tree.js');

/**
 * Write the brand's files, link what the packages declare beside them, then unpack each package.
 * @param {Object<string, string>} files - Relative path to contents
 * @param {string} prefix - The scratch folder's name prefix
 * @param {string[]} packages - The packages' folders in this repo, their `dist/` prepared
 * @returns {string} The brand root, realpathed; the kit removes it at exit
 * @throws {Error} When a dependency a package declares is not installed, or a pack fails
 */
function packedBrand(files, prefix, packages) {
  const manifests = packages.map((home) => ({ home, ...JSON.parse(fs.readFileSync(path.join(home, 'package.json'), 'utf8')) }));
  const packed = manifests.map(({ name }) => name);
  const links = {};
  for (const { home, name, dependencies = {}, peerDependencies = {} } of manifests) {
    for (const dependency of Object.keys({ ...dependencies, ...peerDependencies }).filter((each) => !packed.includes(each))) {
      const installed = resolvePackageDir(dependency, home);
      if (installed) links[dependency] = installed;
      // A peer is the brand's own to install, so this repo may hold none.
      else if (dependency in dependencies) throw new Error(`packedBrand: ${name} declares ${dependency}, and it is not installed`);
    }
  }
  const root = writeLinkedTree(files, prefix, links);

  for (const { home, name } of manifests) {
    // The prepared dist is packed as it stands: the pack's own prepare would rebuild it under the other suites.
    const tarball = runOk('npm', ['pack', '--ignore-scripts', '--silent', '--pack-destination', root], { cwd: home }).trim().split('\n').pop();
    const unpacked = path.join(root, 'node_modules', name);
    fs.mkdirSync(unpacked, { recursive: true });
    runOk('tar', ['-xzf', path.join(root, tarball), '-C', unpacked, '--strip-components=1']);
  }
  return root;
}

module.exports = { packedBrand };
