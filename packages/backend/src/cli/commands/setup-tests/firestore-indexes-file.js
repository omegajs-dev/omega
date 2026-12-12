const path = require('path');
const BaseTest = require('./base-test');
const jetpack = require('fs-jetpack');
const chalk = require('chalk').default;
const { TEMPLATES_DIR } = require('../../../utils/package-root.js');

/**
 * Whether the file at `filePath` reads as JSON.
 * @param {string} filePath - A file that exists
 * @returns {boolean}
 */
function parses(filePath) {
  try {
    JSON.parse(jetpack.read(filePath));
    return true;
  } catch (e) {
    return false;
  }
}

class FirestoreIndexesFileTest extends BaseTest {
  getName() {
    return 'update firestore indexes file';
  }

  async run() {
    const self = this.self;
    const filePath = `${self.firebaseProjectPath}/firestore.indexes.json`;

    if (!jetpack.exists(filePath)) {
      return false;
    }

    // A file that isn't JSON breaks every later consumer; treat it as missing
    // so the fix rewrites it.
    if (parses(filePath)) return true;
    console.log(chalk.yellow(`  ${filePath} is not valid JSON, rewriting`));
    return false;
  }

  async fix() {
    const name = 'firestore.indexes.json';
    const filePath = `${this.self.firebaseProjectPath}/${name}`;

    // A missing or poisoned file takes the template's empty shape, never the
    // live set: the checks are local-only, and pulling live indexes is
    // `npx omega indexes`' job.
    if (jetpack.exists(filePath) && parses(filePath)) return;
    console.log(chalk.yellow(`Writing new ${name} file...`));
    jetpack.copy(path.join(TEMPLATES_DIR, name), filePath, { overwrite: true });
  }
}

module.exports = FirestoreIndexesFileTest;
