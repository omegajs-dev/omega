/**
 * Generate the wordmark and combomark SVGs from the brandmark, the brand name and
 * `brand.font` into the brand's own `assets/logo/`. Missing-only: one the brand or
 * its company holds, possibly hand-tuned, is never generated over.
 *
 * No `brand.font` is fine, since a brand with hand-made logos never needs one. A
 * font that is configured but not found is an error: the config intent failed.
 */
const { join } = require('node:path');
const chalk = require('chalk').default;
const jetpack = require('fs-jetpack');
const { levelFile } = require('@omega.js/config');
const { PROCESSING_RULES } = require('../lib/assets-config.js');
const { loadFont } = require('../lib/font-loader.js');
const { generateWordmark, generateCombomark } = require('../lib/svg-logo-generator.js');
const { dryRunPlan } = require('../../../lib/run-gates.js');

module.exports = async function ensureLogoGen(context) {
  const { brandConfig, brandRoot, companyRoot, brandmarkPath, options } = context;
  const dryRun = options?.dryRun || false;

  const brandName = brandConfig.brand.name;
  const fontName = brandConfig.brand.font;

  const missing = ['wordmark', 'combomark']
    .map((name) => [name, PROCESSING_RULES[name].source])
    .filter(([, source]) => !levelFile(source, { brandRoot, companyRoot, env: options?.env }));

  if (missing.length === 0) {
    console.log(`      ${chalk.green('✓')} Logo sources ${chalk.dim('(wordmark + combomark)')} in sync`);
    return { output: { logos: { synced: true } } };
  }

  if (!fontName) {
    console.log(`      ${chalk.dim(`⊘ No brand.font configured: ${missing.map(([name]) => name).join(' + ')} not generated (set brand.font + a font file in assets/fonts/, or add the SVGs by hand)`)}`);
    return { output: { logos: { skipped: 'no brand.font' } } };
  }

  if (dryRun) {
    return dryRunPlan(
      `generate ${missing.map(([name]) => `${name}.svg`).join(' + ')}`,
      { output: { logos: { planned: missing.map(([name]) => name) } } },
    );
  }

  const loaded = loadFont(fontName, brandRoot, { companyRoot, env: options?.env });
  if (!loaded) {
    console.log(`      ${chalk.red('✗')} Font ${chalk.cyan(fontName)} not found in the brand's or the company's ${chalk.dim('assets/fonts/')} or the system font dirs`);
    return { status: 'error', error: `font "${fontName}" not found` };
  }

  const generated = [];

  for (const [name, source] of missing) {
    // An unusable outline throws and the runner turns that into a
    // service error: a wordmark carrying NaN is never written
    const svg = name === 'wordmark'
      ? generateWordmark(brandName, loaded.font, loaded.fontPath)
      : generateCombomark(brandName, jetpack.read(brandmarkPath), loaded.font, loaded.fontPath);
    jetpack.write(join(brandRoot, source), svg);
    console.log(`      ${chalk.green('✓')} Generated ${chalk.cyan(`${name}.svg`)}`);
    generated.push(name);
  }

  return { output: { logos: { generated } } };
};
