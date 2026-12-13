#!/usr/bin/env node

/**
 * Parse-audit the framework source before the suite boots anything.
 *
 * Unloaded corners (CLI commands, setup tests, scaffold machinery) must still
 * PARSE: nothing requires them, so a SyntaxError there leaves every suite green.
 */

const path = require('path');
const { parseAuditTree } = require('@omega.js/devkit/parse-audit');

const { checked, failures } = parseAuditTree(path.join(__dirname, '..'));

if (failures.length > 0) {
  console.error(`[parse-audit] ${failures.length} file(s) fail to parse:`);
  for (const failure of failures) {
    console.error(`  ${failure.file} — ${failure.error}`);
  }
  process.exit(1);
}

console.log(`[parse-audit] ${checked} source files parse OK`);
