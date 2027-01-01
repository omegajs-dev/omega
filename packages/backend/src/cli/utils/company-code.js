/**
 * A company's backend code in a brand's build: the four shared folders of its
 * `targets/<name>/src/`, run by the backend of each of its brands as its own. A stage copies
 * each file the brand has none of, lists the company's routes for the router, and stops for a
 * package the brand's backend does not have. The contract: docs/manager/company.md.
 */
const path = require('path');
const { globSync } = require('glob');
const { COMPANY_CODE_FOLDERS, companyCodeDir, findBrandRoot, levelFile, resolveCompanyRoot, targetNameFromDir } = require('@omega.js/config');
const { collectBareRequires } = require('@omega.js/devkit/bare-requires');
const { isEnvFile } = require('@omega.js/devkit/env-file');
const { refusal } = require('@omega.js/devkit/scaffold-guard');
const { writeJson } = require('@omega.js/devkit/write-json');
const { COMPANY_ROUTES_FILE, BRAND_ROUTES_FILE, isRouteFile } = require('../../omega/framework-dirs.js');
const { PACKAGE_ROOT } = require('../../utils/package-root.js');
const { copyIntoStage } = require('./copy-into-stage');

/**
 * The files of a src/ that a glob takes, those behind a link too.
 * @param {string} src - The folder; one that is not there holds none.
 * @param {string} pattern - The glob, from that folder.
 * @returns {string[]} Each path from the folder, with `/` between its parts, sorted.
 */
function filesOf(src, pattern) {
  return globSync(pattern, { cwd: src, nodir: true, dot: true, follow: true, posix: true }).sort();
}

/**
 * The routes of a src/: each folder below its routes/ that holds a file which answers requests.
 * @param {string} src - The folder.
 * @returns {string[]} Their names, such as `articles/publish`, sorted.
 */
function routeNames(src) {
  const folders = filesOf(src, 'routes/*/**/*.js')
    .filter((file) => isRouteFile(path.posix.basename(file)))
    .map((file) => path.posix.dirname(file).slice('routes/'.length));

  return [...new Set(folders)].sort();
}

/**
 * Whether a company's file would answer in place of the brand's own code, or at an address no route
 * of a company has. A request is matched to `post.js` before `index.js`, for the route and for its
 * schema alike, so two paths that differ can still be one route.
 * @param {string} file - The company's file, from its src/.
 * @param {string} srcDir - The brand's src/.
 * @returns {boolean} Its route files alone; a helper never does.
 */
function standsInTheWay(file, srcDir) {
  const [folder, ...parts] = file.split('/');
  const base = parts.at(-1);
  const name = parts.slice(0, -1).join('/');
  const brandHas = (...paths) => Boolean(levelFile(paths, { targetRoot: srcDir, companyRoot: null }));

  if (!isRouteFile(base)) return false;
  // The file at the root of routes/ has no name, so it would answer at `/`
  if (folder === 'routes') return name === '' || brandHas(`routes/${name}/index.js`);
  if (folder === 'schemas') return brandHas(`schemas/${name}/index.js`) && brandHas(`routes/${name}/${base}`, `routes/${name}/index.js`);

  return false;
}

/**
 * Where the company of a backend target keeps the code it shares with that target.
 * @param {string} projectDir - The target root, or that of a project used alone.
 * @param {object} [options]
 * @param {object} [options.env] - The environment the company is resolved in (default: process.env).
 * @returns {string|null} The absolute `<company>/targets/<name>/src`, there or not yet. Null with no
 *   company, or none on this machine.
 */
function companySource(projectDir, { env = process.env } = {}) {
  // A project used alone names its company in its own config, as the loader reads it
  const companyRoot = resolveCompanyRoot(findBrandRoot(projectDir) || projectDir, { env });

  return companyRoot && path.join(companyRoot, companyCodeDir(targetNameFromDir(projectDir) || 'backend'));
}

/**
 * Copy into the stage each shared file the brand has none of and that takes nothing over from the
 * brand's own code, and write the company's routes down.
 * @param {object} options
 * @param {string} options.stageDir - The stage, the brand's own src/ in it already.
 * @param {string} options.srcDir - The brand's src/.
 * @param {string} options.companySrc - companySource()'s answer.
 * @returns {string[]} The copied paths from either folder, with `/` between their parts.
 */
function stageCompanyCode({ stageDir, srcDir, companySrc }) {
  // An env file stays where it is, as it does when a deploy carries these folders
  const files = filesOf(companySrc, `{${COMPANY_CODE_FOLDERS.join(',')}}/**`)
    .filter((file) => !file.split('/').some(isEnvFile));
  if (files.length === 0) return [];

  // A link that leads nowhere is held by no level: it goes to the copy, which stops on it by name
  const copied = files
    .filter((file) => levelFile(file, { targetRoot: srcDir, companyRoot: companySrc })?.level !== 'target')
    .filter((file) => !standsInTheWay(file, srcDir));
  copied.forEach((file) => copyIntoStage(path.join(companySrc, file), path.join(stageDir, file)));

  const names = routeNames(companySrc);
  writeJson(path.join(stageDir, COMPANY_ROUTES_FILE), names);

  // The two routes of one name are one folder in the stage, where nothing says the brand has one
  const brandNames = routeNames(srcDir).filter((name) => names.includes(name));
  if (brandNames.length > 0) writeJson(path.join(stageDir, BRAND_ROUTES_FILE), brandNames);

  return copied;
}

/**
 * Stop the build for a company file that loads a package the brand's backend does not have: it
 * would load by luck on this machine, or fail on the first request.
 * @param {object} options
 * @param {string} options.projectDir - As companySource() takes it, whose package.json the error names.
 * @param {string} options.stageDir - The stage, its package.json written.
 * @param {string} options.companySrc - companySource()'s answer.
 * @param {string[]} options.files - What stageCompanyCode() copied.
 * @throws {Error} The refusal, with each file, its line and the package.
 */
function assertCompanyPackages({ projectDir, stageDir, companySrc, files }) {
  const missing = collectBareRequires(stageDir, { srcDir: '.', frameworkRoot: PACKAGE_ROOT })
    .filter(({ file }) => files.includes(file.replaceAll(path.sep, '/')));
  if (missing.length === 0) return;

  // A project used alone has no target folder: its one package.json stands at its own root
  const target = targetNameFromDir(projectDir);
  const [manifest, root] = target ? [`targets/${target}/package.json`, 'brand root'] : ['package.json', 'project root'];
  const lines = missing.map(({ file, line, module: name, framework }) => {
    const fix = `Add it to "dependencies" in ${manifest} and run npm install at the ${root}`;
    const door = framework ? `, or load omega's copy with omega.require('${name}')` : '';

    return `${path.join(companySrc, file)}:${line}: "${name}". ${fix}${door}`;
  });

  throw refusal(['The company\'s backend code needs a package this backend does not have.', ...lines].join('\n'));
}

module.exports = { companySource, stageCompanyCode, assertCompanyPackages };
