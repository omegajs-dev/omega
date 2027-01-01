/**
 * codemod.js: walk a consumer's src/ and apply the migration rules (rules.js),
 * in order over each file's full text. THREE walks, one per file shape:
 * - templates: the Liquid-bearing sources, assets skipped.
 * - scripts: every .js, assets included. Template rules never run here, where
 *   `page.title` is an object property, not a frontmatter read.
 * - descriptors: every .json, assets included, with the exact-token rules only
 *   (JSON_RULES): a section descriptor declares client bindings as DATA, and
 *   skipping it leaves a half-rename.
 * The last two pass over HANDED_OUT, whose templates are pages like any other. Asset
 * deletions and the scss package reference live in consumer-assets.js.
 */
const fs = require('node:fs');
const path = require('node:path');
const { collectScriptFiles: collectFiles } = require('@omega.js/devkit/bare-requires');
const { RULES, JS_RULES, JSON_RULES } = require('./rules.js');
const { pageData, TEMPLATE_EXTENSIONS } = require('./page-data.js');

// The folders at the top of `src/` whose scripts and `.json` files the website hands out as they stand
const HANDED_OUT = ['data'];

/**
 * Collect the template files under a consumer's src/ dir, no `assets` folder's.
 * @param {string} srcDir
 * @returns {string[]} absolute paths
 */
function collectTemplateFiles(srcDir) {
  return collectFiles(srcDir, TEMPLATE_EXTENSIONS)
    .filter((file) => !path.relative(srcDir, path.dirname(file)).split(path.sep).includes('assets'));
}

/**
 * Collect the consumer JS files under a consumer's src/ dir, its assets included.
 * @param {string} srcDir
 * @returns {string[]} absolute paths
 */
function collectScriptFiles(srcDir) {
  return collectFiles(srcDir, ['.js'], HANDED_OUT);
}

/**
 * Collect the JSON descriptors under a consumer's src/ dir, its assets included.
 * @param {string} srcDir
 * @returns {string[]} absolute paths
 */
function collectJsonFiles(srcDir) {
  return collectFiles(srcDir, ['.json'], HANDED_OUT);
}

/**
 * Run one rule table over a file's text.
 * @param {object[]} rules
 * @param {string} text
 * @param {string} filePath - relative to the target, for the report and for `site`
 * @param {object} [site] - pageData's answer. Without it a rule judges the text alone
 * @returns {{ text: string, edits: object[], findings: object[] }}
 */
function applyRuleTable(rules, text, filePath, site) {
  let current = text;
  const edits = [];
  const findings = [];
  for (const rule of rules) {
    const result = rule.apply(current, { filePath, ...site });
    current = result.text;
    edits.push(...result.edits);
    findings.push(...result.findings.map((finding) => ({ ...finding, file: filePath })));
  }
  return { text: current, edits, findings };
}

/**
 * Run every TEMPLATE rule over one file's text.
 * @param {string} text
 * @param {string} filePath - as applyRuleTable takes it
 * @param {object} [site] - as applyRuleTable takes it
 * @returns {{ text: string, edits: object[], findings: object[] }}
 */
function applyRules(text, filePath, site) {
  return applyRuleTable(RULES, text, filePath, site);
}

/**
 * Run every consumer-JS rule over one file's text.
 * @param {string} text
 * @param {string} filePath - as applyRuleTable takes it
 * @param {object} [site] - as applyRuleTable takes it
 * @returns {{ text: string, edits: object[], findings: object[] }}
 */
function applyJsRules(text, filePath, site) {
  return applyRuleTable(JS_RULES, text, filePath, site);
}

/**
 * Run every JSON-descriptor rule over one file's text.
 * @param {string} text
 * @param {string} filePath - as applyRuleTable takes it
 * @param {object} [site] - as applyRuleTable takes it
 * @returns {{ text: string, edits: object[], findings: object[] }}
 */
function applyJsonRules(text, filePath, site) {
  return applyRuleTable(JSON_RULES, text, filePath, site);
}

/**
 * Apply the codemod across a consumer's src/ tree.
 * @param {string} root - consumer project root
 * @param {object} [options]
 * @param {boolean} [options.execute] - write changed files (false = report only)
 * @returns {{ files: object[], findings: object[], totalEdits: number }}
 */
function runCodemod(root, options = {}) {
  const srcDir = path.join(root, 'src');
  // One look at the whole website, before the first write changes what a file says
  const { broken, ...site } = pageData(srcDir);
  const results = [];
  const findings = broken.map((file) => ({
    check: 'page-data', file, line: 1, severity: 'error',
    message: 'this data file does not parse, so no read it may set the name of was changed: mend it, and run the command again once it reads',
  }));
  let totalEdits = 0;

  const passes = [
    [collectTemplateFiles(srcDir), applyRules],
    [collectScriptFiles(srcDir), applyJsRules],
    [collectJsonFiles(srcDir), applyJsonRules],
  ];

  for (const [filePaths, apply] of passes) {
    for (const filePath of filePaths) {
      const original = fs.readFileSync(filePath, 'utf8');
      const { text, edits, findings: fileFindings } = apply(original, path.relative(root, filePath), site);
      findings.push(...fileFindings);
      // The WRITE answers to the text, not to the bookkeeping: a rule that
      // changes a file and reports no edit still has to reach the disk, or the
      // run prints a repair it never made.
      if (options.execute && text !== original) fs.writeFileSync(filePath, text);
      if (edits.length === 0) continue;
      totalEdits += edits.length;
      results.push({ path: path.relative(root, filePath), edits });
    }
  }

  return { files: results, findings, totalEdits };
}

module.exports = { runCodemod, applyRules, applyJsRules, applyJsonRules, collectTemplateFiles, collectScriptFiles, HANDED_OUT };
