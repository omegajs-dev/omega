const { isDeepStrictEqual } = require('node:util');
const BaseCommand = require('./base-command');
const chalk = require('chalk').default;
const jetpack = require('fs-jetpack');
const powertools = require('node-powertools');

class IndexesCommand extends BaseCommand {
  async get() {
    const self = this.main;
    
    return new Promise(async (resolve, reject) => {
      const finalPath = `${self.firebaseProjectPath}/firestore.indexes.json`;
      // Read, not require: the live pull below rewrites this same path, and require would cache it.
      // A broken local file is what the pull replaces, so it compares as no file.
      let existingIndexes = null;
      try {
        existingIndexes = jetpack.read(finalPath, 'json');
      } catch (e) {
        console.error('Failed to read existing local indexes', e);
      }

      // Run the command
      await powertools.execute(`firebase firestore:indexes > ${finalPath}`, { log: true, config: { env: this.env } })
        .then((output) => {
          const newIndexes = jetpack.read(finalPath, 'json');

          this.logSuccess(`Saving indexes to: ${finalPath}`);

          // Check if the indexes are different
          if (!isDeepStrictEqual(newIndexes, existingIndexes)) {
            this.logError(`The live and local index files did not match and have been overwritten by the ${chalk.bold('live indexes')}`);
          }

          // Return
          return resolve(newIndexes);
        })
        .catch((e) => {
          // Return
          return reject(e);
        });
    });
  }
}

module.exports = IndexesCommand;
