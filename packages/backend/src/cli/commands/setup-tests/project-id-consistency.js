const path = require('node:path');
const BaseTest = require('./base-test');
const chalk = require('chalk').default;
const { hasOmegaConfig, loadConfig, writeConfigValues, resolveConfigPath, findBrandRoot } = require('@omega.js/config');
const { resolveServiceAccountPath, SERVICE_ACCOUNT_FILE } = require('@omega.js/devkit/service-account');
const { writeJson } = require('@omega.js/devkit/write-json');
const { loadJSON, hasContent } = require('./helpers');
const { buildDemoServiceAccount } = require('./service-account');

/**
 * The project the sources name, in the order of `resolveProjectId` (cli/utils/project-id.js), so
 * the check never holds a target to another project than its commands open.
 */
function namedProject({ bemConfig, serviceAccount, firebaserc }) {
  return bemConfig.projectId || serviceAccount.projectId || firebaserc.projectId;
}

/**
 * One projectId across the config files; a mismatch connects parts of the system
 * to different Firestore databases. The resolved omega.json5 (cloud.config) is THE
 * SOURCE OF TRUTH, and the fix runs config to derived artifacts, never back:
 * - .firebaserc (projects.default): rewritten from config
 * - service-account.json (project_id): a regenerated fake for demo-*, downloaded
 *   for a real project
 */
class ProjectIdConsistencyTest extends BaseTest {
  getName() {
    return 'project IDs are consistent across all config files';
  }

  async run() {
    const sources = this.getProjectIdSources();
    const expectedProjectId = namedProject(sources);

    if (!expectedProjectId) {
      console.error(chalk.red('No project id anywhere: set cloud.config.projectId in config/omega.json5 (demo-<id> for emulator-only)'));
      return false;
    }

    const mismatches = [];

    if (!sources.firebaserc.projectId) {
      mismatches.push({
        file: '.firebaserc',
        field: 'projects.default',
        expected: expectedProjectId,
        actual: '(missing)',
      });
    } else if (sources.firebaserc.projectId !== expectedProjectId) {
      mismatches.push({
        file: '.firebaserc',
        field: 'projects.default',
        expected: expectedProjectId,
        actual: sources.firebaserc.projectId,
      });
    }

    // The key or .firebaserc has an id and the config none: the config should own it
    if (sources.bemConfig.exists && !sources.bemConfig.projectId) {
      mismatches.push({
        file: 'config/omega.json5',
        field: 'cloud.config.projectId',
        expected: expectedProjectId,
        actual: '(missing)',
      });
    }

    // Check the service account
    if (sources.serviceAccount.exists) {
      if (sources.serviceAccount.projectId !== expectedProjectId) {
        mismatches.push({
          file: SERVICE_ACCOUNT_FILE,
          field: 'project_id',
          expected: expectedProjectId,
          actual: sources.serviceAccount.projectId || '(missing)',
        });
      }
    }

    if (mismatches.length > 0) {
      console.error(chalk.red('\nProject ID mismatches detected:'));
      console.error(chalk.gray(`  Source of truth: config cloud.config.projectId → ${expectedProjectId}\n`));

      for (const mismatch of mismatches) {
        console.error(chalk.red(`  ${mismatch.file} (${mismatch.field})`));
        console.error(chalk.gray(`    Expected: ${mismatch.expected}`));
        console.error(chalk.gray(`    Actual:   ${mismatch.actual}\n`));
      }

      return false;
    }

    return true;
  }

  getProjectIdSources() {
    const projectPath = this.self.firebaseProjectPath;

    const firebasercData = loadJSON(`${projectPath}/.firebaserc`);

    // config/omega.json5 — resolved through the loader so the projectId is
    // found wherever the hierarchy puts it (local file or brand file; a brand
    // app with no file of its own still resolves via the brand root)
    let omegaProjectId = null;
    const omegaExists = hasOmegaConfig(projectPath) || !!findBrandRoot(projectPath);
    if (omegaExists) {
      try {
        omegaProjectId = loadConfig(projectPath, 'backend', { env: this.env }).config.cloud?.config?.projectId || null;
      } catch (e) {
        // Unloadable config — the omega-config test reports it; treat as missing here
      }
    }

    // service-account.json: devkit's one lookup (target root, then the brand's
    // secrets), the same chain the stage reads; the target root when neither
    // exists, which is where a fix writes
    const serviceAccountPath = resolveServiceAccountPath(projectPath) || path.join(projectPath, SERVICE_ACCOUNT_FILE);
    const serviceAccountData = loadJSON(serviceAccountPath);

    return {
      firebaserc: {
        projectId: firebasercData.projects?.default || null,
      },
      bemConfig: {
        exists: omegaExists,
        projectId: omegaProjectId,
      },
      serviceAccount: {
        exists: hasContent(serviceAccountData),
        projectId: serviceAccountData.project_id || null,
      },
    };
  }

  async fix() {
    const projectPath = this.self.firebaseProjectPath;
    const sources = this.getProjectIdSources();
    const expectedProjectId = namedProject(sources);

    if (!expectedProjectId) {
      console.log(chalk.red('Cannot fix: no project id in config/omega.json5, the Firebase key or .firebaserc'));
      console.log(chalk.yellow('Set cloud.config.projectId in config/omega.json5 (demo-<id> for emulator-only)'));
      throw new Error('No project id configured');
    }

    // Config lacks the id: land it in config via the comment-preserving
    // editor, so the config owns it from here on. A
    // brand target has no file of its own → the value belongs in the BRAND file.
    if (sources.bemConfig.exists && !sources.bemConfig.projectId) {
      const configHome = resolveConfigPath(projectPath) ? projectPath : findBrandRoot(projectPath);
      writeConfigValues(configHome, { 'cloud.config.projectId': expectedProjectId });
      console.log(chalk.green(`Fixed: config/omega.json5 → cloud.config.projectId = ${expectedProjectId}`));
      this.restage();
    }

    // .firebaserc is DERIVED — rewrite it from config
    if (sources.firebaserc.projectId !== expectedProjectId) {
      const firebasercPath = `${projectPath}/.firebaserc`;
      const firebasercData = loadJSON(firebasercPath);
      firebasercData.projects = firebasercData.projects || {};
      firebasercData.projects.default = expectedProjectId;
      writeJson(firebasercPath, firebasercData);
      console.log(chalk.green(`Fixed: .firebaserc → projects.default = ${expectedProjectId}`));
    }

    // service-account.json: demo-* fakes regenerate; real ones must be downloaded
    if (sources.serviceAccount.exists && sources.serviceAccount.projectId !== expectedProjectId) {
      if (this.isDemoProject) {
        const saPath = path.join(projectPath, SERVICE_ACCOUNT_FILE);
        writeJson(saPath, buildDemoServiceAccount(expectedProjectId));
        this.restage();
        console.log(chalk.green(`Fixed: regenerated fake ${SERVICE_ACCOUNT_FILE} for ${expectedProjectId}`));
      } else {
        console.log(chalk.red(`\nCannot auto-fix ${SERVICE_ACCOUNT_FILE}`));
        console.log(chalk.yellow(`  Current project_id: ${sources.serviceAccount.projectId}`));
        console.log(chalk.yellow(`  Expected project_id: ${expectedProjectId}`));
        console.log(chalk.yellow(`\n  Download the correct service account from:`));
        console.log(chalk.cyan(`  https://console.firebase.google.com/project/${expectedProjectId}/settings/serviceaccounts/adminsdk`));
        throw new Error(`${SERVICE_ACCOUNT_FILE} has wrong project_id - download correct one from Firebase Console`);
      }
    }

    // Later checks read the SHARED setup context (isDemoProject gates, console
    // URLs): self.projectId was snapshotted from .firebaserc at boot, so a
    // rewrite here must refresh it or a demo-to-real swap keeps demo semantics
    // for the rest of the run.
    this.self.projectId = expectedProjectId;
    this.self.projectUrl = `https://console.firebase.google.com/project/${expectedProjectId}`;
    if (this.self.firebaseRC?.projects) {
      this.self.firebaseRC.projects.default = expectedProjectId;
    }
  }
}

module.exports = ProjectIdConsistencyTest;
