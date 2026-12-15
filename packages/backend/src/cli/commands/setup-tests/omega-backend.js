const path = require('path');
const BaseTest = require('./base-test');
const chalk = require('chalk').default;
const jetpack = require('fs-jetpack');
const wonderfulVersion = require('wonderful-version');
const powertools = require('node-powertools');
const { getLatestVersion } = require('@omega.js/devkit/npm-registry');
const { resolvePackageRealDir, isLocalCheckout, isMonorepoRoot } = require('@omega.js/devkit/local');
const { PACKAGE_JSON } = require('../../../utils/package-root.js');

const PKG = PACKAGE_JSON.name;

/**
 * The @omega.js/backend this target RESOLVES vs the npm latest, never what its
 * manifest pins: hoisting and file: links both count (docs/shared/local-dev.md).
 * A checkout inside a monorepo passes, being the working tree. A registry copy
 * passes at or above latest, and a major gap passes with a red line, since majors
 * are installed by hand. Behind latest, or unresolved, is a WARN naming `npx omega
 * update` (docs/shared/updates.md): this check never installs and never exits.
 */
class OmegaBackendTest extends BaseTest {
  getName() {
    return `using updated ${PKG}`;
  }

  async run() {
    this._warning = null;
    const realDir = resolvePackageRealDir(PKG, this.self.firebaseProjectPath);

    // Nothing resolves from the target: report it, installing is not this check's job
    if (!realDir) {
      this._warning = `${PKG} does not resolve from this target. Run ${chalk.bold('npx omega update')}.`;
      return 'warn';
    }

    // <root>/packages/backend of a monorepo checkout: the working tree is the version
    if (isLocalCheckout(realDir) && isMonorepoRoot(path.dirname(path.dirname(realDir)))) {
      return true;
    }

    const resolved = jetpack.read(path.join(realDir, 'package.json'), 'json').version;
    const latest = await this.getPkgVersion(PKG);

    if (wonderfulVersion.is(resolved, '>=', latest)) {
      return true;
    }

    // A major jump is a breaking upgrade: flag it, never block on it
    if (wonderfulVersion.levelDifference(latest, resolved) === 'major') {
      console.log(chalk.red(`Version ${chalk.bold(latest)} of ${chalk.bold(PKG)} available but you must install this manually because it is a major update.`));
      return true;
    }

    this._warning = `${PKG} ${resolved} resolves here but ${latest} is the latest. Run ${chalk.bold('npx omega update')}.`;
    return 'warn';
  }

  getWarning() {
    return this._warning ? [this._warning] : [];
  }

  async getPkgVersion(packageName) {
    return (await getLatestVersion(packageName, { env: this.env })) || '0.0.0';
  }
}

module.exports = OmegaBackendTest;
