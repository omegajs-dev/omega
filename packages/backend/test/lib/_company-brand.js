/**
 * A backend target inside a brand monorepo whose brand names a COMPANY, on disk: the
 * parent brand's company/ tree holds what its brands share, and the machine registry (the
 * suite's scratch home) says where the parent is. `seedBrand` is that whole world,
 * `seedCompany` and `addBrand` put one more into it, and `watchStage` watches what a stage
 * reads for one case. `_`-prefixed: a helper, never a suite.
 */
const fs = require('node:fs');
const path = require('node:path');
const jetpack = require('fs-jetpack');
const { mkTmp, silentWatch } = require('@omega.js/backend/test');
const { watchAndStage } = require('../../dist/cli/utils/stage-functions.js');

// Where a company's folder keeps the code of the target `backend`
const SHARED = 'targets/backend/src';

// Asked for at the call: the home is the suite's own
const registry = () => path.join(process.env.OMEGA_HOME, 'brands.json');

/** The same files, each path put below `folder`. */
const under = (folder, files) => Object.fromEntries(Object.entries(files).map(([file, text]) => [`${folder}/${file}`, text]));

/** Write each file at its path from `dir`. */
function writeInto(dir, files) {
  for (const [file, text] of Object.entries(files)) jetpack.write(path.join(dir, file), text);
}

/**
 * Put a company into a world: its own brand at `<root>/<id>`, the company/ tree in there, and its line in the registry.
 * @param {string} root - The world's folder
 * @param {object} [options]
 * @param {string} [options.id] - The company's own brand id
 * @param {string} [options.env] - The `.env` its brands share
 * @param {string} [options.config] - Its config layer; no file without it
 * @param {Object<string, string>} [options.files] - More of its company/ tree, by path from there
 * @returns {string} The company/ folder
 */
function seedCompany(root, { id = 'fixture-co', env = '', config, files = {} } = {}) {
  const parentRoot = path.join(root, id);
  const companyRoot = path.join(parentRoot, 'company');

  jetpack.write(path.join(parentRoot, 'config', 'omega.json5'), JSON.stringify({
    brand: { id, name: 'Fixture Co', url: `https://${id}.test` },
    company: { id: 'self' },
  }));
  writeInto(companyRoot, { '.env': env, ...(config !== undefined && { 'config/omega.json5': config }), ...files });
  jetpack.write(registry(), { ...jetpack.read(registry(), 'json'), [id]: { root: parentRoot } });

  return companyRoot;
}

/**
 * Put a brand of `fixture-co` with one backend target into a world, at `<root>/<id>`.
 * @param {string} root - The world's folder
 * @param {object} [options] - `id`, its brand id, and `targetName`, the target's name and folder, beside:
 * @param {string} [options.brandEnv] - Its `.env`, as `targetEnv` is the target's; no file without it
 * @param {Object<string, string>} [options.brandEnvOverlays] - Each environment's name to its `.env.<environment>`
 * @param {object} [options.brandConfig] - Top-level config keys, each replacing the brand's own
 * @param {Object<string, object>} [options.brandConfigOverlays] - Each environment's name to its config overlay
 * @param {Object<string, string>} [options.targetFiles] - More files of the target, by path from its folder
 * @returns {{ brandRoot: string, targetDir: string }}
 */
function addBrand(root, { id = 'fixture', brandEnv, brandEnvOverlays = {}, brandConfig, brandConfigOverlays = {}, targetName = 'backend', targetEnv, targetFiles = {} } = {}) {
  const brandRoot = path.join(root, id);
  const targetDir = path.join(brandRoot, 'targets', targetName);

  jetpack.write(path.join(brandRoot, 'config', 'omega.json5'), JSON.stringify({
    brand: { id, name: 'Fixture Brand', url: `https://${id}.test` },
    company: { id: 'fixture-co' },
    targets: { [targetName]: { type: 'backend' } },
    ...brandConfig,
  }));
  // The config half of the same pair: `omega.<environment>.json5` beside
  // the brand file, exactly where `.env.<environment>` sits beside the .env.
  for (const [environment, contents] of Object.entries(brandConfigOverlays)) {
    jetpack.write(path.join(brandRoot, 'config', `omega.${environment}.json5`), JSON.stringify(contents));
  }
  if (brandEnv !== undefined) jetpack.write(path.join(brandRoot, '.env'), brandEnv);
  for (const [environment, contents] of Object.entries(brandEnvOverlays)) {
    jetpack.write(path.join(brandRoot, `.env.${environment}`), contents);
  }

  writeInto(targetDir, {
    'package.json': JSON.stringify({ name: 'fixture-backend', version: '0.0.0' }),
    'src/index.js': '// fixture backend entry\n',
    ...(targetEnv !== undefined && { '.env': targetEnv }),
    ...targetFiles,
  });

  return { brandRoot, targetDir };
}

/**
 * A world of its own for a case: a company and one brand of it.
 * @param {object} [options] - addBrand's, and:
 * @param {string} [options.companyEnv] - seedCompany's `env`
 * @param {string} [options.companyConfig] - seedCompany's `config`
 * @param {Object<string, string>} [options.companyFiles] - seedCompany's `files`
 * @returns {{ root: string, companyRoot: string, brandRoot: string, targetDir: string }}
 */
function seedBrand({ companyEnv, companyConfig, companyFiles, ...brand } = {}) {
  const root = fs.realpathSync(mkTmp('omega-company-brand-'));
  // A brand of the case before has the same id, and would keep its line
  jetpack.remove(registry());
  const companyRoot = seedCompany(root, { env: companyEnv, config: companyConfig, files: companyFiles });

  return { root, companyRoot, ...addBrand(root, brand) };
}

/**
 * Watch a development stage's inputs on a silent system, for the rest of the case.
 * @param {object} t - The case's context.
 * @param {string} targetDir - The target.
 * @param {object} [options] - More of watchAndStage's own.
 * @returns {string[]} What the watch says, filled as it does.
 */
function watchStage(t, targetDir, options = {}) {
  silentWatch(t);
  const lines = [];
  const watcher = watchAndStage({ projectDir: targetDir, environment: 'development', log: (line) => lines.push(line), ...options });
  t.after(() => watcher.close());
  return lines;
}

module.exports = { SHARED, under, seedCompany, addBrand, seedBrand, watchStage };
