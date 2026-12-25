/**
 * @omega.js/web's defaults scaffolding: applies the package's scaffold/ tree to
 * the consumer root through devkit's shared engine. Exported standalone so the
 * framework suite exercises the REAL file map against a temp dir.
 *
 * No page copying (default pages are virtual templates served from the
 * package) and no Ruby; .gitignore is marker-merged, and AGENTS.md and
 * .gitattributes come from devkit's one builder of each.
 */
const path = require('node:path');
const { applyDefaults } = require('@omega.js/devkit/defaults-engine');
const { renderTokens } = require('@omega.js/devkit/tokens');
const { scaffoldAgentsMd } = require('@omega.js/devkit/agents-md');
const { ensureGitattributes } = require('@omega.js/devkit/gitattributes');
const { composeTargetWorkflows, renderStandaloneWorkflow } = require('@omega.js/devkit/ci-workflows');
const { composeTargetEnv, nodeVersions, resolveSeedMode } = require('@omega.js/config');
const { renderSecretsBlock } = require('@omega.js/config/env-delivery');
const { PATHS } = require('./paths.js');

// Last-match-wins, matched on the RAW scaffold-tree path (`_.gitignore`, before
// the `_.` strip). No target .env is scaffolded: the brand root's and its
// company's are the edited files (docs/web/index.md).
const FILE_MAP = {
  '**/*': { overwrite: false },
  '_.gitignore': { mergeLines: true },
  // JSON5 defaults-merge: consumer values win, new framework keys are added
  'config/omega.json5': { merge: true },
  // Scaffolded docs are generated output: the framework rewrites the Default
  // section from this source on every verb, the project's notes live under Custom.
  'test/README.md': { mergeLines: true },
  // Ruby-free CI: regenerated every setup so workflow fixes roll out
  '.github/workflows/build.yml': { overwrite: true },
  // The walkthrough page is the framework's: a page starts as a copy, `<name>.md`
  'src/pages/example.md.txt': { overwrite: true },
};

/**
 * The .gitattributes of a website used alone, which is its own project root: in
 * a brand the file is the brand root's, and the manager writes it. Recorded and
 * logged the way the defaults engine does.
 * @param {object} options
 * @param {string} options.outputDir - the project root
 * @param {{ written: string[], merged: string[], skipped: string[] }} options.result - the engine result to record into
 * @param {object} options.logger - `{ log }`
 */
function scaffoldGitattributes({ outputDir, result, logger }) {
  const verdict = ensureGitattributes(outputDir);
  if (verdict === 'present') {
    result.skipped.push('.gitattributes');
    return;
  }

  const created = verdict === 'created';
  (created ? result.written : result.merged).push('.gitattributes');
  logger.log(`${created ? 'Scaffolded' : 'Merged'} → .gitattributes`);
}

/**
 * Scaffold @omega.js/web's defaults into a consumer project.
 * @param {object} options
 * @param {string} options.outputDir - consumer project root
 * @param {string} [options.defaultsDir] - override the scaffold tree root (tests)
 * @param {object} [options.logger] - `{ log, warn, error }` passed to the engine
 * @param {object} [options.env] - the environment the workflow's key list and Node version resolve in (default: process.env)
 * @returns {{ written: string[], merged: string[], skipped: string[] }}
 */
function scaffoldDefaults(options) {
  options = options || {};

  // Layer-aware seed: inside a brand monorepo the template must not scaffold a
  // local omega.json5, whose placeholder brand id/name would shadow the brand
  // root's. The brand file's `targets.*` is the per-target home there; a
  // standalone consumer keeps the full template + JSON5 merge.
  const fileMap = { ...FILE_MAP };
  const logger = options.logger || console;

  // The CI workflow's secrets env block is GENERATED on every run, the same list
  // `omega deploy` publishes as repo secrets: the env schema's web set plus the
  // consumer's own production `.env` keys. NAMES only ever reach the workflow
  // file; no value is rendered anywhere.
  const { values: composed } = composeTargetEnv({ targetDir: options.outputDir, target: 'web', environment: 'production', env: options.env });
  const workflowTokens = {
    versions: { node: nodeVersions(options.outputDir, 'web', { env: options.env }).toolchain },
    githubSecrets: renderSecretsBlock('web', { indent: '  ', values: composed }),
  };
  fileMap['.github/workflows/build.yml'] = { ...FILE_MAP['.github/workflows/build.yml'], template: workflowTokens };

  const seed = resolveSeedMode(options.outputDir);
  const defaultsDir = options.defaultsDir || PATHS.scaffold;
  if (!seed.standalone) {
    // Say which mode applied: the branch below rewrites what setup scaffolds,
    // and a silent branch makes a missing config template and a missing
    // AGENTS.md read as a bug.
    logger.log('brand monorepo detected: no target-level config seed; the brand root config and the agent docs cover this target');
    fileMap['config/omega.json5'] = { skip: true };
    // CI: GitHub runs workflows from the REPO ROOT only, so a per-target
    // .github/workflows/ in a brand monorepo can never fire. It is composed
    // into the brand root below instead — scoped to this target's path.
    fileMap['.github/**/*'] = { skip: true };
  } else {
    logger.log('standalone project — full config template scaffolded; the per-project agent docs land here');
  }

  const result = applyDefaults({
    defaultsDir,
    outputDir: options.outputDir,
    fileMap,
    // A STANDALONE target's workflow gets devkit's mark, firewall step and empty
    // workspace flag here; the brand lane gets its own inside composeTargetWorkflows below.
    transform: renderStandaloneWorkflow,
    logger: options.logger,
  });

  // The project-root AGENTS.md, through devkit's one builder.
  scaffoldAgentsMd({ outputDir: options.outputDir, standalone: seed.standalone, result, logger });

  if (seed.standalone) {
    scaffoldGitattributes({ outputDir: options.outputDir, result, logger });
  } else {
    composeTargetWorkflows({
      sourceDir: path.join(defaultsDir, '.github', 'workflows'),
      targetDir: options.outputDir,
      brandRoot: seed.brandRoot,
      transform: (contents) => renderTokens(contents, workflowTokens),
      logger,
    });
  }

  return result;
}

module.exports = { scaffoldDefaults, FILE_MAP };
