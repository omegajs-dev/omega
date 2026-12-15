const BaseTest = require('./base-test');
const { frameworkOwnedScripts } = require('../../utils/project-type');

class NpmProjectScriptsTest extends BaseTest {
  getName() {
    return 'has all @omega.js/backend project scripts';
  }

  async run() {
    // frameworkOwnedScripts is the ONE home of which keys this framework owns
    // and at what value, the same call ensure-target's scaffold makes,
    // so a check and a verb can never disagree about a target's scripts.
    const projectScripts = frameworkOwnedScripts(this.self.firebaseProjectPath, { env: this.env });
    const consumerScripts = this.context.package.scripts || {};

    for (const [name, command] of Object.entries(projectScripts)) {
      if (consumerScripts[name] !== command) {
        return false;
      }
    }

    return true;
  }

  async fix() {
    const projectScripts = frameworkOwnedScripts(this.self.firebaseProjectPath, { env: this.env });

    // Fresh-read first: npm-driven fixes rewrote the manifest earlier in
    // this run, and writing the boot-time snapshot would clobber their installs
    // (firebase-admin and firebase-functions among them)
    const manifest = this.readTargetManifest();
    manifest.scripts = manifest.scripts || {};

    for (const [name, command] of Object.entries(projectScripts)) {
      manifest.scripts[name] = command;
    }

    this.writeTargetManifest();
  }
}

module.exports = NpmProjectScriptsTest;
