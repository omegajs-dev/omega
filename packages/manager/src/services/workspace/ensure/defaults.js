/**
 * Name the lines of the brand's omega.json5 that hold omega's own default over
 * another answer of its company. A brand's line wins, so such a line hides what the
 * company chose.
 *
 * It writes nothing, and the run does not count as warned: a line somebody typed on
 * purpose reads the same as one nobody chose, so only the owner can say which to delete.
 */
const { join } = require('node:path');
const chalk = require('chalk').default;

const { defaultsOver, FILE_NAME } = require('@omega.js/config');

const { writtenConfig } = require('../../../lib/config-write.js');

module.exports = async ({ brandRoot, companyConfig }) => {
  const written = writtenConfig(brandRoot);
  if (!written) {
    console.log(`      ${chalk.dim(`⊘ no ${join('config', FILE_NAME)} yet (the config operation reports it)`)}`);
    return null;
  }

  // The two files as written, never the resolved config: only a file says who answered
  const lines = defaultsOver(written, companyConfig);

  if (lines.length === 0) {
    console.log(`      ${chalk.green('✓')} no line of ${FILE_NAME} hides a company answer`);
  }
  for (const { path, value, company } of lines) {
    console.log(`      ${chalk.yellow('⚠')} ${FILE_NAME} holds omega's default over the company's answer: ${chalk.cyan(path)} is ${JSON.stringify(value)}, the company says ${JSON.stringify(company)}. Delete the line to use the company's.`);
  }

  return { output: { defaults: { overCompany: lines.map(({ path }) => path) } } };
};
