/**
 * inHome(where, fn): the one way a config suite points the machine home at a
 * case's own folder, so the brand registry it reads and writes is the case's
 * alone, and records the parent brand's line there when the case has one.
 */

const { withEnv } = require('@omega.js/devkit/test');

const { recordBrand } = require('../../src/index.js');

/**
 * Run <fn> with OMEGA_HOME at <where.home>, recording <where.parent> first when
 * given: the registry line a parent brand's own run would have written, which
 * the company layer resolves from. <fn> gets <where>; the home is put back after.
 * @param {{ home: string, parent?: { id: string, root: string, name: string, url: string } }} where
 * @param {Function} fn
 * @returns {*} What <fn> returns
 */
function inHome(where, fn) {
  return withEnv({ OMEGA_HOME: where.home }, () => {
    if (where.parent) recordBrand(where.parent);
    return fn(where);
  });
}

module.exports = { inHome };
