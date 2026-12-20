const BaseTest = require('./base-test');
const { writeJson } = require('@omega.js/devkit/write-json');
const { STAGED_DIR } = require('../../utils/stage-functions');

// Where firebase.json serves hosting from: the staged tree's public folder.
const HOSTING_PUBLIC = `${STAGED_DIR}/public`;

/**
 * firebase.json serves hosting and deploys functions from the staged tree. One
 * hosting object and one lone `functions` entry are healed. A list of hosting
 * sites, or several codebases, is the brand's own: it is right when one entry is
 * on the staged tree, and stops the run untouched when none is, since nothing
 * says which entry is the backend's.
 */
class HostingFolderTest extends BaseTest {
  getName() {
    return `firebase.json serves and deploys from ${STAGED_DIR}/`;
  }

  async run() {
    const { hosting, functions } = this.self.firebaseJSON || {};
    const entries = [].concat(functions || []);

    if (Array.isArray(hosting) && !hosting.some((site) => site.public === HOSTING_PUBLIC)) {
      return new Error(`firebase.json names ${hosting.length} hosting sites (from ${hosting.map((site) => `"${site.public}"`).join(', ')}); omega stages the backend's public folder in "${HOSTING_PUBLIC}". A list of hosting sites is never rewritten for you: set "public" to "${HOSTING_PUBLIC}" on the backend's site by hand.`);
    }

    const deploysStaged = entries.some((entry) => entry.source === STAGED_DIR);
    if (!deploysStaged && entries.length > 1) {
      return new Error(`firebase.json names ${entries.length} functions codebases (from ${entries.map((entry) => `"${entry.source}"`).join(', ')}); omega stages the backend in "${STAGED_DIR}". Several codebases are never rewritten for you: set "source" to "${STAGED_DIR}" on the backend's entry by hand.`);
    }

    return deploysStaged && (Array.isArray(hosting) || hosting?.public === HOSTING_PUBLIC);
  }

  // Reached only past run()'s stops: the hosting list is right and at most one entry is wrong
  async fix() {
    const { firebaseJSON, firebaseProjectPath } = this.self;
    const entries = [].concat(firebaseJSON.functions || []);

    if (!Array.isArray(firebaseJSON.hosting)) {
      firebaseJSON.hosting = { ...firebaseJSON.hosting, public: HOSTING_PUBLIC };
    }

    if (entries.length === 0) {
      firebaseJSON.functions = [{ source: STAGED_DIR }];
    } else if (entries.length === 1) {
      entries[0].source = STAGED_DIR;
    }

    writeJson(`${firebaseProjectPath}/firebase.json`, firebaseJSON);
  }
}

module.exports = HostingFolderTest;
