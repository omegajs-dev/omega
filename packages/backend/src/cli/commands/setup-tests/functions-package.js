const { isDeepStrictEqual } = require('node:util');
const BaseTest = require('./base-test');
const jetpack = require('fs-jetpack');
const { nodeVersions } = require('@omega.js/config');
const { stageDependencies, STAGED_DIR } = require('../../utils/stage-functions');

/**
 * The TARGET MANIFEST (target-root package.json — scripts + runtime deps; src/dist
 * pillar) is well-formed, and the STAGED dist/package.json derives from
 * it correctly (Cloud Functions reads main/engines/dependencies from the
 * staged copy).
 */
class FunctionsPackageTest extends BaseTest {
  getName() {
    return 'target package.json + staged functions manifest';
  }

  async run() {
    const manifest = this.context.package;
    if (!manifest || !manifest.dependencies || !manifest.version || manifest.private !== true) {
      return false;
    }

    // The staged derivation: main + the configured runtime + the target's runtime
    // deps, nothing else. An earlier verb's stage wrote it (test and dev run the
    // checks before their own stage), so a fresh target fails once and heals by restaging
    const staged = jetpack.read(`${this.self.firebaseProjectPath}/${STAGED_DIR}/package.json`, 'json');
    return !!staged
      && staged.main === 'index.js'
      && staged.engines?.node === String(nodeVersions(this.self.firebaseProjectPath, 'backend', { env: this.env }).runtime)
      && isDeepStrictEqual(staged.dependencies, stageDependencies(manifest.dependencies))
      && staged.scripts === undefined;
  }

  async fix() {
    // Fresh-read first: npm-driven fixes rewrote the manifest earlier in
    // this run — mutating the boot-time snapshot would clobber their work
    const manifest = this.readTargetManifest();
    manifest.dependencies = manifest.dependencies || {};
    manifest.version = manifest.version || '0.0.1';
    manifest.private = true;

    this.writeTargetManifest();
    this.restage();
  }
}

module.exports = FunctionsPackageTest;
