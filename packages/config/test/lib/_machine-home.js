/**
 * ownHome(where, vars): the one way a config suite points the machine home at a
 * case's own folder, so the brand registry it reads and writes is the case's
 * alone, and records the parent brand's line there when the case has one.
 */

const { ownEnv } = require('@omega.js/devkit/test');

// The process's own home is a temp one too, so a call that misses its env never
// writes the developer's real registry.
require('@omega.js/devkit/test/temp-home');

const { recordBrand } = require('../../src/index.js');

/**
 * <where> with an env of its own: OMEGA_HOME at <where.home> and <vars> applied
 * as `ownEnv` takes them. <where.parent> is recorded there when given: the
 * registry line a parent brand's own run would have written, which the company
 * layer resolves from.
 * @param {{ home: string, parent?: { id: string, root: string, name: string, url: string } }} where
 * @param {Object<string, string|undefined>} [vars]
 * @returns {object} <where> and its `env`, the `env` option of the calls under test
 */
function ownHome(where, vars) {
  const env = ownEnv({ ...vars, OMEGA_HOME: where.home });
  if (where.parent) recordBrand(where.parent, { env });
  return { ...where, env };
}

module.exports = { ownHome };
