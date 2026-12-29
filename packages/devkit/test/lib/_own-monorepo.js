/**
 * ownMonorepo(): an omega monorepo of a case's own, to edit, build and pack. Devkit and the
 * root's scripts are copies of this repo's, so each finds the monorepo it stands in, and its two
 * packages are built by the prepare of this repo's own: the manager, which ships the docs, and
 * the MCP router it uses. changeTimes(dir): when each part of a package that a build writes last changed.
 */
const fs = require('node:fs');
const path = require('node:path');
const { writeTree } = require('@omega.js/devkit/test');
const { LINK_TYPE } = require('@omega.js/devkit/test/fixture-links');
const { HEAL_LOCK } = require('../../src/local.js');
const { GUARDED_PREPARE } = require('../../tools/prepare-guard.js');
const { MAP_FILE } = require('../../tools/vendor-docs.js');
const { preparePackage } = require('../../../mcp-router/package.json');

const REPO = path.resolve(__dirname, '..', '..', '..', '..');
const COPIED = ['packages/devkit/package.json', 'packages/devkit/src', 'packages/devkit/tools', 'scripts'];
const PACKAGES = { manager: '@omega.js/manager', router: '@omega.js/mcp-router' };

const CODE = 'module.exports = 1;\n';
const DOC = '# The map\n';

// A build's last step: its package's name, one line in the file `builds` at the root
const NOTES_THE_BUILD = `node -e "require('fs').appendFileSync('../../builds', require('./package.json').name + '\\n')"`;

// The installed prepare-package, but for its call to the CDN that holds the published packages, which is somebody else's server
const BUILDS_OFFLINE = `module.exports = () => require(${JSON.stringify(require.resolve('prepare-package'))})({ purge: false });\n`;

/** A package whose `dist/` is what its `src/` builds, as this repo's packages declare themselves. */
function packageFiles(name, manifest) {
  const dir = path.join('omega', 'packages', path.basename(name));
  const { hooks } = preparePackage;
  return {
    [path.join(dir, 'package.json')]: `${JSON.stringify({
      name,
      version: '0.0.0',
      main: './dist/index.js',
      scripts: { prepare: GUARDED_PREPARE },
      preparePackage: { ...preparePackage, hooks: { ...hooks, after: [...hooks.after, NOTES_THE_BUILD] } },
      ...manifest,
    }, null, 2)}\n`,
    [path.join(dir, 'src', 'index.js')]: CODE,
    [path.join(dir, 'dist', 'index.js')]: CODE,
  };
}

/**
 * Write the monorepo, both packages and the manager's docs up to date.
 * @returns {{root: string, manager: string, router: string, builds: function(): string[]}} The root and each package's
 *   folder; `builds()`, the name of the package of each build so far, in order. The kit removes it all at exit
 */
function ownMonorepo() {
  const scratch = writeTree({
    'omega/package.json': JSON.stringify({ name: 'omega', private: true, workspaces: ['packages/*'] }),
    [path.join('omega', MAP_FILE)]: DOC,
    [path.join('omega', 'packages', 'manager', MAP_FILE)]: DOC,
    'omega/node_modules/prepare-package/index.js': BUILDS_OFFLINE,
    ...packageFiles(PACKAGES.manager, { files: ['dist/', 'docs/'], dependencies: { [PACKAGES.router]: '*' } }),
    ...packageFiles(PACKAGES.router, { files: ['dist/'] }),
  }, 'omega-own-monorepo-');
  const root = path.join(scratch, 'omega');
  const dirOf = (name) => path.join(root, 'packages', path.basename(name));

  for (const part of COPIED) fs.cpSync(path.join(REPO, part), path.join(root, part), { recursive: true });

  // Its own packages are found first, and all the rest in what this repo has installed
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(scratch, 'node_modules'), LINK_TYPE);
  fs.mkdirSync(path.join(root, 'node_modules', '@omega.js'), { recursive: true });
  for (const name of ['@omega.js/devkit', ...Object.values(PACKAGES)]) {
    fs.symlinkSync(dirOf(name), path.join(root, 'node_modules', name), LINK_TYPE);
  }

  // A build came an hour after its source
  const before = new Date(Date.now() - 60 * 60 * 1000);
  for (const name of Object.values(PACKAGES)) {
    fs.utimesSync(path.join(dirOf(name), 'src', 'index.js'), before, before);
    // A package's first lock makes the folder it stands in, which stays: so only that one writes the package's own folder
    fs.mkdirSync(path.join(dirOf(name), path.dirname(HEAL_LOCK)));
  }

  const notes = path.join(root, 'builds');
  return {
    root,
    manager: dirOf(PACKAGES.manager),
    router: dirOf(PACKAGES.router),
    builds: () => (fs.existsSync(notes) ? fs.readFileSync(notes, 'utf8').split('\n').filter(Boolean) : []),
  };
}

/**
 * When a package's folder, its manifest and each part of its `dist/` last changed. That time moves with every write,
 * one of the same text too, and no program can set it back, so equal answers say that nothing there was written.
 * @param {string} dir - The package's folder.
 * @returns {Object<string, bigint>} Each path from the folder, `.` for itself, to its nanoseconds.
 */
function changeTimes(dir) {
  const built = fs.readdirSync(path.join(dir, 'dist'), { recursive: true }).map((file) => path.join('dist', file));
  return Object.fromEntries(['.', 'package.json', 'dist', ...built].map((file) => [file, fs.statSync(path.join(dir, file), { bigint: true }).ctimeNs]));
}

module.exports = { ownMonorepo, changeTimes, PACKAGES };
