/**
 * loadUnderCompany(written, target): the config a brand of a company loads, from
 * real files on a machine of its own. A suite that asks whose value wins, the
 * brand's or its company's, writes one or both and reads the answer.
 */

const assert = require('node:assert/strict');
const path = require('node:path');
const { writeTree } = require('@omega.js/devkit/test');
const { loadConfig } = require('../../src/index.js');
const { ownHome } = require('./_machine-home.js');

const COMPANY = { id: 'acme-co', name: 'Acme Co', url: 'https://acme.test' };

/**
 * @param {object} [written]
 * @param {object} [written.brand] - What the brand's own file holds beside who it is and its website
 * @param {object} [written.company] - What its company says for every brand of it
 * @param {object} [written.web] - What the brand says for its website alone
 * @param {object} [written.backend] - What the brand says for its backend alone; left out, it has none
 * @param {string} [target] - The target the config is loaded for (default: the website)
 * @returns {{ config: object, errors: string[] }} The resolved config, and what the load finds wrong
 */
function readUnderCompany({ brand = {}, company = {}, web = {}, backend } = {}, target = 'web') {
  const root = writeTree({
    'parent/config/omega.json5': JSON.stringify({ brand: { id: COMPANY.id }, company: { id: 'self' } }),
    'parent/company/config/omega.json5': JSON.stringify(company),
    'brand/config/omega.json5': JSON.stringify({
      brand: { id: 'mini', name: 'MiniCo' }, company: { id: COMPANY.id }, ...brand,
      targets: { web: { type: 'web', ...web }, ...(backend && { backend: { type: 'backend', ...backend } }) },
    }),
  }, 'omega-config-under-company-');
  const { env } = ownHome({ home: path.join(root, 'home'), parent: { ...COMPANY, root: path.join(root, 'parent') } });

  return loadConfig(path.join(root, 'brand'), target, { env });
}

/** The same load's config alone, a load with any finding failing the case. */
function loadUnderCompany(written, target) {
  const { config, errors } = readUnderCompany(written, target);
  assert.deepStrictEqual(errors, []);

  return config;
}

module.exports = { loadUnderCompany, readUnderCompany };
