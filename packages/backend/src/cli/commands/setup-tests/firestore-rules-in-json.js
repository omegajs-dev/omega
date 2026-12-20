const BaseTest = require('./base-test');
const { writeJson } = require('@omega.js/devkit/write-json');
const _ = require('lodash');
const { COMPILED_RULES_FILE } = require('../../utils/compile-rules');

/**
 * firebase.json points at the COMPILED artifact, never the brand's source: one
 * path for both the emulator and `firebase deploy`. A missing key is written;
 * any other value stops the run untouched, because repointing it changes what
 * the live project enforces.
 */
class FirestoreRulesInJsonTest extends BaseTest {
  getName() {
    return 'firestore rules in JSON';
  }

  async run() {
    const target = this.self.firebaseJSON?.firestore?.rules;

    if (target === undefined) {
      return false;
    }

    if (target !== COMPILED_RULES_FILE) {
      return new Error(`firebase.json points firestore.rules at "${target}"; omega compiles and deploys ${COMPILED_RULES_FILE}. Repointing it changes what the live project enforces, so it is never done for you: point it at ${COMPILED_RULES_FILE} by hand (docs/shared/breaking-changes.md, the 2026-12-19 section).`);
    }

    return true;
  }

  async fix() {
    _.set(this.self.firebaseJSON, 'firestore.rules', COMPILED_RULES_FILE);
    writeJson(`${this.self.firebaseProjectPath}/firebase.json`, this.self.firebaseJSON);
  }
}

module.exports = FirestoreRulesInJsonTest;
