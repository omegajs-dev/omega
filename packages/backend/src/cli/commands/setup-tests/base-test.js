const { isDemoProject } = require('@omega.js/config');
const { writeJson } = require('@omega.js/devkit/write-json');

/**
 * Base class for all setup tests
 * Each test should extend this class and implement the `run()` method
 */
class BaseTest {
  constructor(context) {
    // None is enumerable: a printed check must show no env value, its own or the command's
    Object.defineProperty(this, 'context', { value: context });
    Object.defineProperty(this, 'self', { value: context.main });
    // What a check reads and runs its programs in: the command's own
    Object.defineProperty(this, 'env', { value: context.main.env || process.env });
  }

  /**
   * demo-* project ids are EMULATOR-ONLY by convention: no live project, and a
   * generated service account that authenticates nowhere.
   * @returns {boolean}
   */
  get isDemoProject() {
    return isDemoProject(this.self.projectId);
  }

  /**
   * Re-stage functions/ from the authored tree. Fixes that write STAGED
   * INPUTS (the target manifest, .env, .nvmrc, service-account.json, config)
   * call this so the already-staged tree reflects the fix within the same
   * setup run — idempotent and cheap (src/dist pillar).
   */
  restage() {
    const { stageFunctions } = require('../../utils/stage-functions');
    stageFunctions({ projectDir: this.self.firebaseProjectPath, env: this.env });
  }

  /**
   * Reload the TARGET MANIFEST from disk into the SHARED in-memory object
   * (self.package === context.package — one object, every check reads it).
   * npm-driven fixes rewrite the file mid-run, so any fix that WRITES the
   * manifest must start from disk truth: writing the stale snapshot erases
   * the deps npm just added.
   *
   * @returns {Object} The live manifest object (same identity as self.package)
   */
  readTargetManifest() {
    const jetpack = require('fs-jetpack');
    const fresh = jetpack.read(`${this.self.firebaseProjectPath}/package.json`, 'json') || {};
    const target = this.self.package;
    for (const key of Object.keys(target)) {
      delete target[key];
    }
    Object.assign(target, fresh);
    return target;
  }

  /**
   * Persist the target manifest (call after readTargetManifest() + mutation).
   */
  writeTargetManifest() {
    writeJson(`${this.self.firebaseProjectPath}/package.json`, this.self.package);
  }

  /**
   * Override this method in each test
   * @returns {Promise<boolean>} True if test passes, false if it fails
   */
  async run() {
    throw new Error('Test must implement run() method');
  }

  /**
   * Override this method to provide a fix for failed tests
   * @returns {Promise<void>}
   */
  async fix() {
    throw new Error('No automatic fix available for this test');
  }

  /**
   * Override to provide warning details when run() returns 'warn'.
   * @returns {string[]}
   */
  getWarning() {
    return [];
  }

  /**
   * Get the test name (used for logging)
   * @returns {string}
   */
  getName() {
    return this.constructor.name.replace(/Test$/, '').replace(/([A-Z])/g, ' $1').trim().toLowerCase();
  }
}

module.exports = BaseTest;
