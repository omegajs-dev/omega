/**
 * The one workspace step behind every marked file at a root (.gitignore,
 * .gitattributes): ensure the file of each root, print a line for each, and
 * answer the operation's output. A dry run prints the plan and writes nothing.
 */
const chalk = require('chalk').default;
const { ensureMarkedFile } = require('@omega.js/devkit/marked-file');

const { dryRunPlan } = require('./run-gates.js');

const LABELS = {
  present: 'has the omega entries',
  created: 'created with the omega entries',
  healed: 'healed: the Default section is current, your Custom section kept',
  converged: 'converged to the marker sections: the omega entries under Default, your lines under Custom',
};

const PLANS = { created: 'create', healed: 'heal', converged: 'converge' };

/**
 * Heal one marked file across its roots.
 *
 * @param {object} input
 * @param {string} input.fileName - The file's name (e.g. `.gitignore`); without its dot, the output's key
 * @param {Array<{ label: string, root: string, template: string }>} input.roots - Each root, its word in the lines, and its marked template
 * @param {object} input.options - The run options (may carry `dryRun`)
 * @returns {{ output: object }|null} The verdict of each root by its label, `planned` in a dry run; null when every file was current
 */
function healMarkedFile({ fileName, roots, options }) {
  const summary = {};
  for (const { label, root, template } of roots) {
    const verdict = ensureMarkedFile(root, fileName, template, { dryRun: options.dryRun });
    if (verdict !== 'present' && options.dryRun) {
      dryRunPlan(`${PLANS[verdict]} the ${label} ${fileName}`);
      summary[label] = 'planned';
      continue;
    }
    console.log(`      ${chalk.green('✓')} ${label} ${fileName} ${LABELS[verdict]}`);
    summary[label] = verdict;
  }

  if (Object.values(summary).every((verdict) => verdict === 'present')) {
    return null;
  }
  return { output: { [fileName.slice(1)]: summary } };
}

module.exports = { healMarkedFile };
