/**
 * The framework half of the Firestore rules, which a page suite boots its emulators under.
 * It is backend's and never ships with web, so such a suite runs only in the monorepo:
 * it declares `{ skip: RULES_SKIP || needs('firebase', 'java') }`.
 */
const fs = require('node:fs');
const path = require('node:path');

const FRAMEWORK_RULES = path.join(__dirname, '..', '..', '..', 'backend', 'templates', 'firestore.framework.rules');
const RULES_SKIP = fs.existsSync(FRAMEWORK_RULES) ? false : 'runs only in the monorepo, beside the backend package\'s Firestore rules';

/** The rules' text, for `startFirebase({ rules })` */
function frameworkRules() {
  return fs.readFileSync(FRAMEWORK_RULES, 'utf8');
}

module.exports = { RULES_SKIP, frameworkRules };
