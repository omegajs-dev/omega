/**
 * `omega company init`: the ONE command that creates a company's shared tree,
 * the `company/` folder INSIDE the brand that IS the company (`company: { id:
 * 'self' }`). Another brand joins with its own `company: { id }` key and runs
 * nothing. What the tree holds: docs/manager/company.md.
 *
 * Idempotent: a rerun fills gaps only, existing files are never touched.
 */

const path = require('node:path');
const chalk = require('chalk').default;
const jetpack = require('fs-jetpack');

const { resolveCompany, COMPANY_DIR, COMPANY_SELF } = require('@omega.js/config');
const { ENV_FILE } = require('@omega.js/devkit/env-file');
const { dryRunLine } = require('@omega.js/devkit/dry-run');

const { resolveBrandRoot } = require('./lib/brand.js');
const { applyScaffoldPlan, printPlanResults } = require('./lib/scaffold.js');
const { COMPANY_DIRS, buildCompanyScaffoldPlan } = require('./lib/company-scaffold.js');

/**
 * Create the directories the tree owns (the signing tree, the shared
 * templates). Empty dirs carry no bytes, so this is a no-op on every rerun.
 *
 * @param {string} companyDir - The `company/` dir.
 * @param {object} options - `dryRun`: the same answer, nothing created.
 * @returns {string[]} The dirs that did not exist yet.
 */
function ensureCompanyDirs(companyDir, { dryRun }) {
  const missing = COMPANY_DIRS.filter((relative) => !jetpack.exists(path.join(companyDir, relative)));
  if (!dryRun) missing.forEach((relative) => jetpack.dir(path.join(companyDir, relative)));

  return missing;
}

/**
 * Scaffold the `company/` tree inside the brand containing `cwd`.
 *
 * @param {string} cwd - Where the command ran (any dir inside the brand).
 * @param {object} [options] - `dryRun`: name what it would create, and create nothing; `env`: what names the
 *   machine's brand registry (default: process.env).
 * @returns {{ brandRoot: string, companyDir: string, created: string[], kept: string[], planned: string[], dirs: string[] }}
 */
function runCompanyInit(cwd, { dryRun = false, env = process.env } = {}) {
  const brandRoot = resolveBrandRoot(cwd);
  if (!brandRoot) {
    throw new Error(
      `No brand found at or above ${cwd}: expected a config/omega.json5 at the brand root (see docs/shared/config.md).`,
    );
  }

  // Only the company brand itself owns a company tree: every other brand
  // JOINS one by naming it, and a tree in a child would never be read.
  const company = resolveCompany(brandRoot, undefined, { env });
  if (company.id !== COMPANY_SELF) {
    throw new Error(
      `${brandRoot} is not the company brand. Set company: { id: "${COMPANY_SELF}" } in config/omega.json5 first`,
    );
  }

  const companyDir = path.join(brandRoot, COMPANY_DIR);
  const name = company.name || path.basename(brandRoot);

  console.log(chalk.bold.cyan('OMEGA Manager: Company tree'));
  console.log('');
  console.log(`${chalk.dim('→')} ${chalk.cyan(companyDir)}`);
  console.log('');

  const results = applyScaffoldPlan(companyDir, buildCompanyScaffoldPlan(name), { dryRun });
  printPlanResults(results);

  const dirs = ensureCompanyDirs(companyDir, { dryRun });
  for (const relative of dirs) {
    console.log(`  ${dryRun ? chalk.dim(dryRunLine(`create ${relative}/`)) : `${chalk.green('✓')} created ${chalk.cyan(`${relative}/`)}`}`);
  }

  if (dryRun) return { brandRoot, companyDir, ...results, dirs };

  console.log('');
  console.log(chalk.bold('Next steps'));
  console.log(`  ${chalk.dim('1.')} Fill in ${chalk.cyan(path.join(COMPANY_DIR, 'config', 'omega.json5'))} ${chalk.dim('(every key there is a default its brands inherit)')}`);
  console.log(`  ${chalk.dim('2.')} Put the shared secrets in ${chalk.cyan(path.join(COMPANY_DIR, ENV_FILE))} ${chalk.dim('(it loads under every brand\'s own)')}`);
  console.log(`  ${chalk.dim('3.')} In each brand of the company: ${chalk.cyan('company: { id: "<this brand\'s brand.id>" }')} ${chalk.dim('in its own config/omega.json5')}`);
  console.log('');

  return { brandRoot, companyDir, ...results, dirs };
}

module.exports = { runCompanyInit };
