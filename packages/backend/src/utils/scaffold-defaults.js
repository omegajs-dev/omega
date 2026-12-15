// @omega.js/backend's defaults scaffolding — applies the framework's defaults tree
// (src/defaults/ → dist/defaults/ at runtime) to the consumer project root via
// the shared devkit engine. Exported standalone (rather than living inside the
// setup command) so the framework self-test can exercise the REAL file map
// against a temp dir, the same shape as @omega.js/extension's scaffoldDefaults.

const path = require('path');
const { applyDefaults } = require('@omega.js/devkit/defaults-engine');
const { renderTokens } = require('@omega.js/devkit/tokens');
const { scaffoldAgentsMd } = require('@omega.js/devkit/agents-md');
const { composeTargetWorkflows, renderInstallFirewall, renderInstallWorkspace } = require('@omega.js/devkit/ci-workflows');
const { renderSecretsBlock, renderEnvFileKeys } = require('@omega.js/config/env-delivery');
// The framework's own manifest: its pinned Cloud Functions runtime is the Node
// the deploy workflow runs on, the same one `engines.node` carries into the
// staged manifest, so the runner can never deploy from a different major.
const { PACKAGE_JSON } = require('./package-root.js');

const WORKFLOW = '.github/workflows/deploy.yml';

// Last-match-wins, matched on the RAW defaults-tree path (`_.gitignore`, before
// the `_.` strip). A default copies on first scaffold unless its entry below says
// otherwise, .gitignore marker-merges, and no target .env is scaffolded: the
// brand root's is the one edited file (docs/backend/index.md, The env cascade).
const FILE_MAP = {
  '**/*': { overwrite: false },
  '_.gitignore': { mergeLines: true },
  // Scaffolded docs are generated output: the framework rewrites the Default
  // section from this source on every verb, the project's notes live under Custom.
  'test/README.md': { mergeLines: true },
  // The deploy workflow is FRAMEWORK-owned: re-rendered on every verb so the
  // generated env block tracks the schema and the pinned node tracks the
  // framework ([#872](https://github.com/Omega-JS-Stack/omega/issues/872)).
  [WORKFLOW]: { overwrite: true },
  // The socket-free suite is FRAMEWORK-owned: re-copied on every verb so a
  // brand always runs the shipped check of the connect trap.
  'test/unit/socket-free.test.js': { overwrite: true },
};

/**
 * Scaffold @omega.js/backend's defaults into a consumer project.
 *
 * @param {object} options
 * @param {string} options.outputDir - Consumer project root (firebaseProjectPath)
 * @param {string} [options.defaultsDir] - Override the defaults tree root (tests)
 * @param {object} [options.logger] - `{ log, warn, error }` passed to the engine
 * @param {object} [options.env] - The env object naming the machine home (default `process.env`)
 * @returns {{ written: string[], merged: string[], skipped: string[] }}
 */
function scaffoldDefaults(options) {
  options = options || {};

  // In a brand the BRAND ROOT is the one doc home: per-target CHANGELOG.md and
  // docs/ never scaffold, and framework-owned copies are swept (consumer
  // content is kept). Standalone projects keep them.
  const fileMap = { ...FILE_MAP };
  const { composeTargetEnv, resolveSeedMode } = require('@omega.js/config');
  const seed = resolveSeedMode(options.outputDir);
  const defaultsDir = options.defaultsDir || path.resolve(__dirname, '../defaults');

  // The deploy workflow's env block and .env writer are GENERATED on every verb, from the
  // env schema and this brand's composed production values, which name the keys the schema
  // cannot (its CONNECTIONS_* providers, its own keys). Only NAMES ever reach the file,
  // never a value.
  const { values: composed } = composeTargetEnv({ targetDir: options.outputDir, target: 'backend', environment: 'production', env: options.env });

  fileMap[WORKFLOW] = {
    ...fileMap[WORKFLOW],
    template: {
      versions: { node: String(parseInt(PACKAGE_JSON.omega.functionsRuntime, 10)) },
      githubSecrets: renderSecretsBlock('backend', { indent: '  ', values: composed }),
      envFileKeys: renderEnvFileKeys('backend', { values: composed }),
    },
  };

  if (!seed.standalone) {
    fileMap['CHANGELOG.md'] = { retire: true };
    fileMap['docs/**/*'] = { retire: true };
    // CI (#265): GitHub runs workflows from the REPO ROOT only, so a per-target
    // .github/workflows/ in a brand monorepo can never fire. It is composed
    // into the brand root below instead, scoped to this target's path.
    fileMap['.github/**/*'] = { skip: true };
  }

  const result = applyDefaults({
    defaultsDir,
    outputDir: options.outputDir,
    fileMap,
    // The firewall step and the workspace flag are devkit's: the brand lane gets both
    // inside composeTargetWorkflows below, a STANDALONE target here, where the flag
    // renders to nothing since it declares no workspaces.
    transform: (contents) => renderInstallWorkspace(renderInstallFirewall(contents)),
    logger: options.logger,
  });

  // The project-root AGENTS.md, through devkit's one builder.
  scaffoldAgentsMd({ outputDir: options.outputDir, standalone: seed.standalone, result, logger: options.logger });

  if (!seed.standalone) {
    composeTargetWorkflows({
      sourceDir: path.join(defaultsDir, '.github', 'workflows'),
      targetDir: options.outputDir,
      brandRoot: seed.brandRoot,
      transform: (contents) => renderTokens(contents, fileMap[WORKFLOW].template),
      logger: options.logger || console,
    });
  }

  return result;
}

module.exports = { scaffoldDefaults, FILE_MAP };
