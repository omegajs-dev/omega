const BaseTest = require('./base-test');
const jetpack = require('fs-jetpack');
const chalk = require('chalk').default;
const {
  BRAND_RULES_FILE,
  COMPILED_RULES_FILE,
  compileFirestoreRules,
  ensureBrandRulesSource,
} = require('../../utils/compile-rules');

/**
 * The brand's `firestore.rules` is SOURCE, not a managed block: seeded when it
 * is missing or empty, and never rewritten once it has content. The deployed
 * artifact is `dist/firestore.rules`, compiled by every stage and again here.
 */
class FirestoreRulesFileTest extends BaseTest {
  getName() {
    return 'compile firestore rules';
  }

  async run() {
    const self = this.self;
    const contents = jetpack.read(`${self.firebaseProjectPath}/${BRAND_RULES_FILE}`) || '';

    if (!contents.trim()) {
      return false;
    }

    // The artifact is stage output: a source-only pass still has to leave a
    // current compile behind (setup's own stage ran before this check).
    compileFirestoreRules({ projectDir: self.firebaseProjectPath });

    return jetpack.exists(`${self.firebaseProjectPath}/${COMPILED_RULES_FILE}`) === 'file';
  }

  async fix() {
    const self = this.self;

    if (ensureBrandRulesSource({ projectDir: self.firebaseProjectPath }).created) {
      console.log(chalk.yellow(`Seeded ${BRAND_RULES_FILE}: your rules, compiled with the framework half. It is yours to edit.`));
    }

    compileFirestoreRules({ projectDir: self.firebaseProjectPath });
  }
}

module.exports = FirestoreRulesFileTest;
