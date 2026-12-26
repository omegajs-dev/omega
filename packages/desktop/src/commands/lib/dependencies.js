/**
 * @omega.js/desktop's half of the shared dependency checks. The logic is
 * `@omega.js/devkit/target-dependencies` (one copy for every framework); this
 * file is the DATA: which peer deps install as devDependencies, and the
 * framework's own `safeInstall`. ensure-target.js runs the check on every verb.
 */
const shared = require('@omega.js/devkit/target-dependencies');
const { safeInstall } = require('../../utils/safe-install');

// Peer-dep install location overrides
const DEPENDENCY_MAP = {
  gulp: 'dev',
  electron: 'dev',
  'electron-builder': 'dev',
};

const readProject = shared.readProject;

/** See `@omega.js/devkit/target-dependencies` — bound to desktop's map + installer. */
function ensurePeerDependencies(input) {
  return shared.ensurePeerDependencies({ ...input, dependencyMap: DEPENDENCY_MAP, safeInstall });
}

module.exports = { ensurePeerDependencies, readProject, DEPENDENCY_MAP };
