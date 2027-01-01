/**
 * What a range of omega's commits changed for the brands, read from git alone: the parts a brand
 * can use, each with what a brand writes for it, and the words of omega's that are gone. PARTS,
 * SURFACES and HOLDINGS say what counts as a part, and nothing else does.
 *
 * scripts/brand-check.js searches the brands for it. The rules: docs/shared/local-dev.md § The
 * brands on this computer after a commit.
 */

// Libraries
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { planMerge } = require('@omega.js/config');
const { camelCase } = require('@omega.js/devkit/camel-case');
const { TARGET_ORDER } = require('@omega.js/devkit/verbs');
const { isRouteFile } = require('../packages/backend/src/omega/framework-dirs.js');
const { permalinkOf } = require('../packages/web/src/consumer-scan.js');
const { parseScript, walk, isFunction, requires, patternNames } = require('./convert-suites-ast.js');

// Constants
// The git paths a brand receives. The converters of `omega migrate` hold old names on purpose
const SHIPS = [
  ':(glob)packages/*/src/**',
  ':(glob)packages/*/templates/**',
  ':(glob)packages/*/package.json',
  ...['core', 'themes', 'defaults', 'scaffold', 'runtime', 'sw', 'translations'].map((folder) => `packages/web/${folder}`),
  ':(exclude)packages/mcp-router',
  ':(exclude,glob)packages/*/src/migrate/**',
];
// A release is the version of each package and the changelog alone
const RELEASE = /^chore\(release\): \d+\.\d+\.\d+/;
// Where a word of omega's can stand. The notes keep each old name for good
const SPOKEN = [...SHIPS, 'docs', ':(exclude)docs/shared/breaking-changes.md'];

const NAME = '[A-Za-z_$][\\w$]*';
// Each shape a name of omega's has, wherever it stands. A link to omega's repo holds no route,
// and neither does the path of one of its files
const WORD = new RegExp([
  '@omega\\.js/[a-z-]+/[\\w-]+(?:[./][\\w-]+)*',
  '(?<!omegajs-dev|src|dist)/omega/[a-z][\\w-]*(?:/[\\w-]+)*',
  `(?<![\\w@-])omega(?:\\.${NAME}){1,2}`,
  `(?<![\\w-])ctx\\.(?!omega\\b)${NAME}`,
  '(?<![\\w-])omega_\\w+',
  '(?<![\\w-])(?:--|data-)?omega-[a-z]\\w*(?:-\\w+)*',
  `(?<![\\w-])(?:resolved|site)\\.${NAME}`,
].join('|'), 'g');
// A line with a word holds one of these
const WORD_ANCHORS = ['omega', 'ctx.', 'resolved.', 'site.'];

const SCRIPT = /\.m?js$/;
// A file whose text a part is read from
const READABLE = /\.(?:m?js|json|md|html)$/;
// The packages a brand imports from, by the names of their own `exports` maps
const DOOR_PACKAGES = ['client', 'web', 'backend', 'desktop', 'extension', 'manager'];
const TAGS_FILE = 'packages/template-kit/src/tags/index.js';
// What omega writes anew in a target, merges into or never puts into a brand: nobody has to follow
const REWRITTEN = /^(?:\.github\/|\.gitignore$|CHANGELOG\.md$|docs\/|config\/omega\.json5$|src\/pages\/example\.md\.txt$|test\/unit\/socket-free\.test\.js$)|(?:^|\/)README\.md$/;

const quoted = (word, id) => [`${word} "${id}"`, `${word} '${id}'`];

const WEB = () => ['web'];
const OWN_TYPE = ([, type]) => [type];

// Each kind of part that is read off a path. `of` holds its places in omega, a pattern each. `name`
// takes the match and treeOf(), and answers null for a file of no part, or a list for one of more.
// `texts` are what a brand writes, the name alone in a row without them, and `types` the kinds of
// target it reaches, all of them in a row without them.
const PARTS = [
  { kind: 'route', of: [/^packages\/backend\/src\/omega\/routes\/(.+)\/[^/]+$/, /^packages\/backend\/src\/omega\/schemas\/(.+)\/[^/]+$/],
    name: ([, folder], { paths }) => routeAt(folder, paths), texts: (name) => [`/omega/${name}`] },
  { kind: 'section', of: [/^packages\/web\/themes\/[^/]+\/_sections\/(.+)\/[^/]+$/],
    name: ([, id]) => id, texts: (name) => quoted('section', name), types: WEB },
  { kind: 'component', of: [/^packages\/web\/themes\/[^/]+\/_components\/(.+)\/[^/]+$/],
    name: ([, id]) => id, texts: (name) => quoted('component', name), types: WEB },
  { kind: 'layout', of: [/^packages\/web\/core\/_layouts\/(.+)\.(?:html|md)$/, /^packages\/web\/themes\/[^/]+\/_layouts\/(.+)\.(?:html|md)$/],
    name: ([, id]) => id, texts: (name) => [`layout: ${name}`, ...quoted('layout:', name)], types: WEB },
  { kind: 'include', of: [/^packages\/web\/core\/_includes\/(.+)$/, /^packages\/web\/themes\/[^/]+\/_includes\/(.+)$/],
    name: ([, file]) => file, texts: (name) => [`include ${name}`], types: WEB },
  { kind: 'tag', of: [/^packages\/template-kit\/src\/tags\/[^/]+\.js$/], name: ([file], { tagsIn }) => tagsIn(file), types: WEB },
  { kind: 'module', of: [/^packages\/web\/core\/(js\/.+\.m?js)$/], name: ([, file]) => `__main_assets__/${file}` },
  // A name a brand imports, whose file it is or which hands it on
  { kind: 'module', of: [/^packages\/.+\.m?js$/], name: ([file], { doorsTo }) => doorsTo(file) },
  // A file the brand can have too: `texts` are its places in the target
  { kind: 'file', of: [/^packages\/(web)\/core\/(.+)$/], name: ([, , file]) => layerPlace(file), types: OWN_TYPE },
  { kind: 'file', of: [/^packages\/(web)\/(themes\/[^/_][^/]*)\/(.+)$/],
    name: ([, , , file]) => layerPlace(file), texts: (name, [, , theme, file]) => [name, `src/${theme}/${file}`], types: OWN_TYPE },
  { kind: 'file', of: [/^packages\/(web)\/scaffold\/(.+)$/, /^packages\/(backend)\/src\/defaults\/(.+)$/,
    /^packages\/(desktop)\/src\/defaults\/(.+)$/, /^packages\/(extension)\/src\/defaults\/(.+)$/],
    name: ([, , file]) => scaffoldPlace(file.replace(/(^|\/)_\./g, '$1.')), types: OWN_TYPE },
  { kind: 'file', of: [/^packages\/(backend)\/templates\/(.+)$/],
    name: ([, , file]) => scaffoldPlace(/^(?:index\.js$|public\/)/.test(file) ? `src/${file}` : file), types: OWN_TYPE },
  // One of the website's own pages, by the address at which a page of the brand takes its place
  { kind: 'page', of: [/^packages\/web\/defaults\/pages\/.+\.(?:md|html)$/], name: ([file], { textOf }) => permalinkOf(textOf(file), file), types: WEB },
];

const CLIENT_ENTRY = 'packages/client/src/index.js';
const CLIENT_MODULES = ['packages/client/src/modules', 'packages/account/src'];
const BACKEND = 'packages/backend/src/omega';
const BACKEND_SERVICES = [`${BACKEND}/services`];
// Where a function of `omega` and `ctx` is written, by the kind of target that runs it: `entries`
// make the object itself, and each file of `modules` is one thing on it
const SURFACES = [
  { type: 'web', holder: 'omega', entries: [CLIENT_ENTRY, 'packages/web/runtime/omega.js'], modules: [...CLIENT_MODULES, 'packages/web/core/js/core'] },
  { type: 'desktop', holder: 'omega', modules: [...CLIENT_MODULES, 'packages/desktop/src/lib'],
    entries: [CLIENT_ENTRY, ...['main', 'renderer', 'preload', 'lib/_environment-mixin', 'lib/_lifecycle-mixin'].map((file) => `packages/desktop/src/${file}.js`)] },
  { type: 'extension', holder: 'omega', modules: [...CLIENT_MODULES, 'packages/extension/src/lib'],
    entries: [CLIENT_ENTRY, ...['omega', 'page-context', 'background', 'content', 'offscreen'].map((file) => `packages/extension/src/${file}.js`)] },
  { type: 'backend', holder: 'omega', entries: [`${BACKEND}/index.js`], modules: BACKEND_SERVICES },
  // `ctx.user` is the account's
  { type: 'backend', holder: 'ctx', entries: [`${BACKEND}/context.js`, `${BACKEND}/context`], modules: [...BACKEND_SERVICES, 'packages/account/src'] },
];
const MODES = 'getEnvironment isDevelopment isProduction isTesting';
// What `omega` and `ctx` only hand on, each with the code behind it, by the kinds of target that have
// it. A change anywhere in that code counts for all of it, whichever of its functions a brand calls
const HOLDINGS = [
  { types: ['backend'], holds: {
    ai: [`${BACKEND}/libraries/ai`],
    email: [`${BACKEND}/libraries/email`],
    push: [`${BACKEND}/libraries/push.js`],
    env: [`${BACKEND}/libraries/env.js`],
    createAccount: [`${BACKEND}/libraries/create-account.js`],
    metadata: [`${BACKEND}/services/metadata.js`],
    storage: [`${BACKEND}/services/storage.js`],
    authenticate: [`${BACKEND}/context/authenticate.js`, `${BACKEND}/libraries/auth-user.js`],
    'log info debug warn error notice critical emergency': [`${BACKEND}/context/logging.js`],
    routes: [`${BACKEND}/pipeline.js`],
    events: [`${BACKEND}/events.js`],
    server: [`${BACKEND}/server.js`],
    logger: [`${BACKEND}/context.js`, `${BACKEND}/context`],
    request: [`${BACKEND}/context.js`, `${BACKEND}/context/client-info.js`, `${BACKEND}/context/parse.js`],
    data: [`${BACKEND}/services/settings.js`, `${BACKEND}/helpers/schema.js`],
    'config.resolved': [`${BACKEND}/helpers/resolved-config.js`],
    sentry: ['packages/monitoring/src'],
  } },
  { types: ['web', 'desktop', 'extension'], holds: {
    request: ['packages/client/src/modules/request.js'],
    getApiUrl: ['packages/client/src/modules/api-address.js', 'packages/client/src/modules/dev-ports.js'],
    'loadFirebaseFirestore loadFirebaseMessaging': ['packages/client/src/modules/firebase-services.js'],
  } },
  { types: ['web'], holds: { 'getTrackingConsent onTrackingConsentChange': ['packages/web/core/js/libs/tracking-consent.js'] } },
  ...['desktop', 'extension'].map((type) => ({ types: [type], holds: {
    [`${MODES} getVersion`]: [`packages/${type}/src/utils/mode-helpers.js`],
    'getApiUrl getWebsiteUrl': [`packages/${type}/src/utils/url-helpers.js`],
  } })),
  { types: ['web', 'desktop', 'extension', 'backend'], holds: {
    [MODES]: ['packages/config/src/environment.js'],
    'getApiUrl getParentApiUrl': ['packages/config/src/api-address.js'],
  } },
];
const FILTERS = 'packages/template-kit/src';
const FILTER = /^omega(?=[A-Z])/;

// The three homes whose values are compared, and the packages they are loaded with
const DEFAULTS_FILE = 'packages/config/src/index.js';
const COMMANDS_FILE = 'packages/devkit/src/verbs.js';
const FIELDS_FILE = 'packages/account/src/index.js';
const VALUE_PACKAGES = ['packages/config', 'packages/devkit', 'packages/account'];
// The scratch folder of an older commit's files, inside the checkout so they find its node_modules
const UNPACKED = path.join('.omega', 'brand-check');

/**
 * Run git in a folder.
 * @param {string} folder
 * @param {string[]} args
 * @param {object} env - The environment git runs in and is found on.
 * @param {object} [options]
 * @param {string} [options.input] - What git reads on its stdin.
 * @param {string} [options.encoding] - 'buffer' for a stdout that is no text.
 * @returns {{ status: number|null, signal: string|null, stdout: string|Buffer, fault: string|undefined }}
 *   `fault` is git's first line on something it could not do or read; it can say one and end
 *   with the code of a run that went well. `status` is null for one that a signal ended.
 */
function git(folder, args, env, { input = '', encoding = 'utf8' } = {}) {
  // What git prints can be more than spawnSync holds by default. Its lines are read here, so git
  // speaks English whatever the person's own language is, and it leaves a brand's index as it is
  const { error, status, signal, stdout, stderr } = spawnSync('git', ['--no-optional-locks', '-C', folder, ...args], {
    input: Buffer.from(input), encoding, env: { ...env, LC_ALL: 'C' }, maxBuffer: Infinity,
  });
  if (error) throw error;
  return { status, signal, stdout, fault: String(stderr).split('\n').find((line) => /^(?:error: |fatal: |warning: could not open )/.test(line)) };
}

/**
 * What git prints about omega's own history, which it always can read.
 * @param {string} root - omega's checkout.
 * @param {string[]} args
 * @param {object} env
 * @param {object} [options] - git()'s own.
 * @returns {string|Buffer}
 * @throws {Error} With git's own line, when it could not.
 */
function readGit(root, args, env, options) {
  const { status, signal, stdout, fault } = git(root, args, env, options);
  // 1 is git's code for a search that found nothing
  if (status !== 0 && !(status === 1 && args[0] === 'grep')) throw new Error(`git ${args[0]} in ${root} ended with ${status ?? signal}: ${fault}`);
  return stdout;
}

const rangeOf = (from, to) => (from === null ? to : `${from}..${to}`);
const listOf = (output) => output.split('\0').filter(Boolean);
const isIn = (file, places) => places.some((place) => file === place || file.startsWith(`${place}/`));

/**
 * A function that makes each answer once, by its one argument.
 * @param {function(*): *} make
 * @returns {function(*): *}
 */
function once(make) {
  const made = new Map();
  return (key) => {
    if (!made.has(key)) made.set(key, make(key));
    return made.get(key);
  };
}

/**
 * When a range last changed something a brand receives.
 * @param {string} root - omega's checkout.
 * @param {string|null} from - The older commit, not of the range itself; null for all of the history.
 * @param {string} to - The newer commit.
 * @param {object} env - Git's environment.
 * @returns {string|null} The time of the newest such commit but for a release, as git's `%cI`.
 */
function lastShipped(root, from, to, env) {
  const commits = readGit(root, ['log', '--format=%cI %s', rangeOf(from, to), '--', ...SHIPS], env).split('\n').filter(Boolean);
  const [time] = commits.map((line) => /^(\S+) (.*)$/.exec(line)).filter(([, , subject]) => !RELEASE.test(subject)).map(([, at]) => at);
  return time ?? null;
}

/**
 * The words of omega's in a text.
 * @param {string} text
 * @returns {string[]} In their order; `omega.auth?.listen` reads as `omega.auth.listen`.
 */
function wordsIn(text) {
  return text.replaceAll('?.', '.').match(WORD) ?? [];
}

/** What a word hangs on: `omega.auth` of `omega.auth.listen`, and any other word itself. */
function holderOf(word) {
  return word.replace(/^(omega\.[^.]+)\..*$/, '$1');
}

/**
 * The words of omega's that a range took out and that stand nowhere in it now.
 * @param {string} root - omega's checkout.
 * @param {string|null} from - The older commit, not of the range itself.
 * @param {string} to - The newer commit.
 * @param {object} env - Git's environment.
 * @returns {string[]} Sorted.
 */
function goneWords(root, from, to, env) {
  const log = readGit(root, ['log', '-p', '-U0', '--no-renames', '--no-color', '--no-ext-diff', '--no-textconv', '--format=', rangeOf(from, to), '--', ...SPOKEN], env);
  const removed = new Set();
  // `--- a/<file>` heads a file's diff, and `---omega-ink` is a removed line
  for (const [, line] of log.matchAll(/^-(?!-- )(.*)$/gm)) wordsIn(line).forEach((word) => removed.add(word));
  if (removed.size === 0) return [];

  const standing = new Set(wordsIn(readGit(root, ['grep', '-h', '-I', '-F', '--no-color', ...WORD_ANCHORS.flatMap((text) => ['-e', text]), to, '--', ...SPOKEN], env)));
  // `omega.auth` stands as long as `omega.auth.listen` does
  for (const word of [...standing]) standing.add(holderOf(word));

  return [...removed].filter((word) => !standing.has(word)).sort();
}

/**
 * The gone words a line of a brand still writes.
 * @param {string} line
 * @param {Set<string>} gone - Of goneWords().
 * @returns {string[]} Each once. `omega.dom.ready` counts for `omega.dom` too, which is gone only
 *   when nothing below it stands.
 */
function goneIn(line, gone) {
  const read = wordsIn(line).map((word) => [word, holderOf(word)].find((each) => gone.has(each)));
  return [...new Set(read)].filter((word) => word !== undefined);
}

/**
 * Texts of files at a commit, all of them in one call of git.
 * @param {string} root - omega's checkout.
 * @param {string} commit
 * @param {string[]} files
 * @param {object} env
 * @returns {Map<string, string>} By file, without the ones the commit does not hold.
 */
function textsAt(root, commit, files, env) {
  const output = readGit(root, ['cat-file', '--batch'], env, { input: files.map((file) => `${commit}:${file}\n`).join(''), encoding: 'buffer' });

  const texts = new Map();
  let at = 0;
  for (const file of files) {
    const start = output.indexOf('\n', at) + 1;
    const blob = / blob (\d+)$/.exec(output.toString('utf8', at, start - 1));
    // A file that is not there has its one line, `<commit>:<file> missing`
    const end = blob ? start + Number(blob[1]) : start;
    if (blob) texts.set(file, output.toString('utf8', start, end));
    at = blob ? end + 1 : end;
  }
  return texts;
}

// The name and the function's own code of each way a script gives a function a name
const NAMED = {
  FunctionDeclaration: (node) => [node.id, node],
  FunctionExpression: (node) => [node.id, node],
  VariableDeclarator: (node) => [node.id, node.init],
  MethodDefinition: (node) => [node.computed || node.kind === 'constructor' ? null : node.key, node.value],
  PropertyDefinition: (node) => [node.computed ? null : node.key, node.value],
  Property: (node) => [node.computed ? null : node.key, node.value],
  AssignmentExpression: (node) => [node.left.type === 'MemberExpression' && !node.left.computed ? node.left.property : null, node.right],
};

/**
 * What a script holds. A comment or a space changes none of it.
 * @param {string} text
 * @returns {object} `code` is the whole script, `functions` a Map of each function's code by its name,
 *   `routes.run` for one in an object set on `this`, `getters` a Set of the ones that are read and not
 *   called, `members` one of the names set on `this`, read by a getter or answered in an object,
 *   `imported` a Map of what it loads by the name it has here, and `handsOn` what its exports come from.
 */
function readScript(text) {
  const comments = [];
  const functions = new Map();
  const getters = new Set();
  const members = new Set();
  const imported = new Map();

  let tree;
  try {
    tree = parseScript(text, { onComment: (block, value, start, end) => comments.push({ start, end }) });
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    // A template with places to fill is no script yet: any change of it counts
    return { code: text, functions, getters, members, imported, handsOn: [] };
  }

  const bare = comments.reduce((rest, { start, end }) => rest.slice(0, start) + ' '.repeat(end - start) + rest.slice(end), text);
  const codeOf = (node) => bare.slice(node.start, node.end).replace(/\s+/g, '');

  // `routes` for a function of `this.routes = { run() {} }`
  const holderIn = (parents) => {
    const [assigned, object] = parents.slice(-2);
    return object?.type === 'ObjectExpression' && assigned.type === 'AssignmentExpression' && assigned.left.object?.type === 'ThisExpression'
      ? assigned.left.property.name
      : undefined;
  };

  walk(tree, (node, parents) => {
    const [id, value] = NAMED[node.type]?.(node) ?? [];
    // A `#name` is the class's own, and no brand can write it
    const own = id?.type === 'PrivateIdentifier' ? undefined : id?.name ?? id?.value;
    const holder = holderIn(parents);
    const name = own && holder ? `${holder}.${own}` : own;
    if (name && value && isFunction(value)) {
      functions.set(name, `${functions.get(name) ?? ''}${codeOf(node)}`);
      if (node.kind === 'get') getters.add(name);
    }

    if (node.type === 'AssignmentExpression' && node.left.object?.type === 'ThisExpression') members.add(name);
    if (node.type === 'MethodDefinition' && node.kind === 'get') members.add(name);
    if (node.type === 'ReturnStatement' && node.argument?.type === 'ObjectExpression') {
      node.argument.properties.forEach((property) => members.add(property.key?.name));
    }

    if (node.type === 'ImportDeclaration') node.specifiers.forEach(({ local }) => imported.set(local.name, node.source.value));
    if (node.type === 'VariableDeclarator' && requires(node.init, (source) => /^(?:\.|@omega\.js\/)/.test(source))) {
      patternNames(node.id).forEach((local) => imported.set(local.name, node.init.arguments[0].value));
    }
  });
  members.delete(undefined);

  const handsOn = tree.body.flatMap((statement) => {
    if (statement.source && statement.type !== 'ImportDeclaration') return [statement.source.value];
    const isHandingOn = /^Export/.test(statement.type) || /^(?:module\.)?exports\b/.test(bare.slice(statement.start));
    const names = [];
    // The body of a function or a class is the script's own
    if (isHandingOn) walk(statement, (node) => !isFunction(node) && !node.type.startsWith('Class') && (node.type !== 'Identifier' || names.push(node.name)));
    return names.filter((name) => imported.has(name)).map((name) => imported.get(name));
  });
  return { code: codeOf(tree), functions, getters, members, imported, handsOn: [...new Set(handsOn)] };
}

/** The route a file of a route's folder belongs to: the nearest folder above it that answers a request. */
function routeAt(folder, paths) {
  const answers = (route) => ['routes', 'schemas'].some((tree) => paths.some((file) => {
    const place = `packages/backend/src/omega/${tree}/${route}/`;
    return file.startsWith(place) && isRouteFile(file.slice(place.length));
  }));
  for (let route = folder; route !== '.'; route = path.posix.dirname(route)) {
    if (answers(route)) return route;
  }
  return null;
}

/** Where a website has a file of omega's core or of one of its themes. */
function layerPlace(file) {
  return file.startsWith('_') ? `src/${file}` : `src/assets/${file}`;
}

/** Where a target has a file of its scaffold, null for one that asks nobody to follow. */
function scaffoldPlace(file) {
  return REWRITTEN.test(file) ? null : file;
}

/**
 * The names a package gives a brand to import, each with the file of omega's behind it.
 * @param {string} name - The package's own name, `web` for `@omega.js/web`.
 * @param {function(string): string} textOf - The reader of a file's text.
 * @returns {Array<{ name: string, file: string }>} Both hold a `*` where its `exports` map does.
 */
function doorsOf(name, textOf) {
  const { exports: doors = {} } = JSON.parse(textOf(`packages/${name}/package.json`) || '{}');
  return Object.entries(doors).map(([door, target]) => ({
    name: `@omega.js/${name}${door.slice(1)}`,
    // What stands in dist/ is made from src/, a vendored package's from its own
    file: path.posix.join('packages', name, target.default ?? target)
      .replace(/^packages\/[^/]+\/dist\/vendor\/([^/]+)\//, 'packages/$1/src/').replace(/^(packages\/[^/]+)\/dist\//, '$1/src/'),
  }));
}

/**
 * What the rows of PARTS ask of omega's files in a range.
 * @param {string[]} paths - Every path of the range.
 * @param {function(string): string} textOf - The reader of a file's text, empty for one that is not there.
 * @returns {object} `paths` and `textOf` as given, `doorsTo(file)`, the names a brand imports whose
 *   script hands on what the file holds, and `tagsIn(file)`, the page tags that are written there.
 */
function treeOf(paths, textOf) {
  const scriptOf = once((file) => readScript(textOf(file)));
  const doorsIn = once((name) => doorsOf(name, textOf));
  const loadedBy = (file, source) => {
    if (source.startsWith('.')) return path.posix.join(path.posix.dirname(file), source).replace(/(?<!\.m?js)$/, '.js');
    const [, name] = /^@omega\.js\/([^/]+)/.exec(source) ?? [];
    return name && doorsIn(name).find((door) => door.name === source)?.file;
  };
  const behind = (file, seen = new Set()) => {
    if (file === undefined || seen.has(file)) return seen;
    seen.add(file);
    scriptOf(file).handsOn.forEach((source) => behind(loadedBy(file, source), seen));
    return seen;
  };
  const reached = once(() => DOOR_PACKAGES.flatMap(doorsIn).filter(({ file }) => SCRIPT.test(file) && !file.includes('*')).map(({ name, file }) => ({ name, files: behind(file) })));

  return {
    paths, textOf,
    doorsTo: (file) => [
      ...DOOR_PACKAGES.flatMap(doorsIn).filter((door) => door.file.includes('*')).flatMap((door) => {
        const [before, after] = door.file.split('*');
        return file.startsWith(before) && file.endsWith(after) ? [door.name.replace('*', file.slice(before.length, file.length - after.length))] : [];
      }),
      ...reached().filter(({ files }) => files.has(file)).map(({ name }) => name),
    ],
    tagsIn: (file) => [.../\bTAGS = \{([^}]*)\}/.exec(textOf(TAGS_FILE))?.[1].matchAll(/(\w+)(?:: (\w+))?,/g) ?? []]
      .filter(([, tag, name = tag]) => loadedBy(TAGS_FILE, scriptOf(TAGS_FILE).imported.get(name) ?? '') === file).map(([, tag]) => tag),
  };
}

/** What a module file is called on `omega`: `service-worker.js` is `serviceWorker`, `restart-manager/index.js` is `restartManager`. */
function calledBy(file) {
  return camelCase(path.posix.basename(file.replace(/\/index(?=\.m?js$)/, '')).replace(SCRIPT, ''));
}

/**
 * The functions of `omega` and `ctx` whose own code changed or is gone, and the filters of a page.
 * @param {string[]} files - The changed scripts.
 * @param {Map<string, object>} before - readScript() of each at the older commit, by file.
 * @param {Map<string, object>} now - readScript() of each file of SURFACES and each changed script at the newer one.
 * @returns {object[]} As changedParts().
 */
function functionParts(files, before, now) {
  const all = [...new Set([...now.keys(), ...before.keys()])];
  const held = (file) => [now.get(file), before.get(file)].filter(Boolean);
  const defines = (file, name) => held(file).some((script) => script.functions.has(name));
  const modulesOf = new Map(SURFACES.map((surface) => [surface, all.filter((file) => isIn(file, surface.modules))]));
  const things = new Set([
    ...[...modulesOf.values()].flat().map(calledBy),
    ...all.filter((file) => SURFACES.some(({ entries }) => isIn(file, entries))).flatMap((file) => held(file).flatMap(({ members }) => [...members])),
  ]);

  // `omega.<thing>.<name>(` is the file's own when it is called so, or when no file called so has that function
  const textsOn = (surface, file, name) => {
    const written = `${name}${held(file).some(({ getters }) => getters.has(name)) ? '' : '('}`;
    const texts = isIn(file, surface.entries) ? [`${surface.holder}.${written}`] : [];
    if (!isIn(file, surface.modules)) return texts;

    const own = calledBy(file);
    const others = new Set(modulesOf.get(surface).filter((module) => defines(module, name)).map(calledBy));
    const here = [own, ...[...things].filter((thing) => thing !== own && !others.has(thing))];
    return [...texts, ...here.map((thing) => `${surface.holder}.${thing}.${written}`)];
  };

  return files.flatMap((file) => [...before.get(file)?.functions ?? []]
    .filter(([name, code]) => !name.startsWith('_') && now.get(file)?.functions.get(name) !== code)
    .flatMap(([name]) => {
      if (isIn(file, [FILTERS])) {
        const filter = name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
        return FILTER.test(name) ? [{ kind: 'filter', name: filter, file, texts: [filter], types: null }] : [];
      }

      const uses = SURFACES.map((surface) => ({ type: surface.type, texts: textsOn(surface, file, name) })).filter(({ texts }) => texts.length > 0);
      const byType = Object.entries(Object.groupBy(uses, ({ type }) => type)).map(([type, held]) => ({ type, texts: held.flatMap(({ texts }) => texts) }));
      return Object.values(Object.groupBy(byType, ({ texts }) => texts.join())).map((same) => (
        { kind: 'function', name, file, texts: same[0].texts, types: same.map(({ type }) => type) }
      ));
    }));
}

/**
 * The parts of HOLDINGS with a changed file behind them.
 * @param {string[]} files - The changed scripts.
 * @returns {object[]} As changedParts().
 */
function heldParts(files) {
  return files.flatMap((file) => HOLDINGS.flatMap(({ types, holds }) => Object.entries(holds)
    .filter(([, places]) => isIn(file, places))
    .flatMap(([names]) => names.split(' ').map((name) => ({ kind: 'module', name, file, texts: [`ctx.${name}`, `omega.${name}`], types })))));
}

/** Each field of the account by its dotted path. A `$` key says how a part is read, and is no field. */
function fieldsOf(node, at = []) {
  const fields = typeof node === 'object' && typeof node.type !== 'string' ? Object.keys(node).filter((key) => !key.startsWith('$')) : [];
  return fields.length === 0 ? [at.join('.')] : fields.flatMap((key) => fieldsOf(node[key], [...at, key]));
}

/**
 * The defaults, the commands and the fields of the account at a commit, loaded from its own files.
 * @param {string} root - omega's checkout.
 * @param {string} commit
 * @param {object} env
 * @returns {{ defaults: object|null, commands: string[]|null, fields: string[]|null }} Null where the
 *   commit has no such file; `defaults` by kind of target.
 */
function valuesAt(root, commit, env) {
  const places = VALUE_PACKAGES.flatMap((folder) => [`${folder}/package.json`, `${folder}/src`]);
  const held = listOf(readGit(root, ['ls-tree', '-z', '--name-only', commit, '--', ...places], env));
  if (held.length === 0) return { defaults: null, commands: null, fields: null };

  // A folder of its own for each run, since two runs may read one commit at the same time
  const scratch = path.join(root, UNPACKED);
  fs.mkdirSync(scratch, { recursive: true });
  const folder = fs.mkdtempSync(path.join(scratch, `${commit.slice(0, 7)}-`));
  try {
    const packed = readGit(root, ['archive', '--format=tar', commit, '--', ...held], env, { encoding: 'buffer' });
    const { error, status, stderr } = spawnSync('tar', ['-xf', '-', '-C', folder], { input: packed, env });
    if (error || status !== 0) throw error ?? new Error(`tar could not unpack ${commit} into ${folder}: ${stderr}`);

    // The commit's own packages find each other, and everything else is the checkout's
    fs.mkdirSync(path.join(folder, 'node_modules', '@omega.js'), { recursive: true });
    for (const name of fs.readdirSync(path.join(folder, 'packages'))) {
      fs.symlinkSync(path.join(folder, 'packages', name), path.join(folder, 'node_modules', '@omega.js', name), 'junction');
    }

    const load = (file, read) => {
      if (!fs.existsSync(path.join(folder, file))) return null;
      try {
        return read(require(path.join(folder, file)));
      } catch (error) {
        throw Object.assign(new Error(`${file} of ${commit.slice(0, 7)} does not load: ${error.message}`, { cause: error }), { unloaded: commit });
      }
    };
    return {
      defaults: load(DEFAULTS_FILE, ({ schemaDefaults }) => Object.fromEntries(TARGET_ORDER.map((type) => [type, schemaDefaults(type)]))),
      commands: load(COMMANDS_FILE, ({ VERBS }) => VERBS.map(({ name }) => name)),
      fields: load(FIELDS_FILE, ({ USER_SCHEMA }) => fieldsOf(USER_SCHEMA)),
    };
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

/**
 * Whether a range changed a file the defaults, the commands or the account's fields are loaded from.
 * @param {string} root - omega's checkout.
 * @param {string} from - The older commit.
 * @param {string} to - The newer commit.
 * @param {object} env - Git's environment.
 * @returns {boolean}
 */
function mayChangeValues(root, from, to, env) {
  return readGit(root, ['diff', '--name-only', from, to, '--', ...VALUE_PACKAGES.map((folder) => `${folder}/src`)], env) !== '';
}

/**
 * Each default with another value, and each command and field of the account that is gone.
 * @param {string} root - omega's checkout.
 * @param {string} from - The older commit.
 * @param {string} to - The newer commit.
 * @param {object} env - Git's environment.
 * @returns {object[]} As changedParts(); a default has its `old` and its `new` value too.
 * @throws {Error} With the commit as `unloaded`, when its own code does not load.
 */
function changedValues(root, from, to, env) {
  const [before, now] = [from, to].map((commit) => valuesAt(root, commit, env));
  const changed = !before.defaults || !now.defaults ? [] : TARGET_ORDER
    .flatMap((type) => planMerge(before.defaults[type], now.defaults[type]).kept.map((kept) => ({ ...kept, type })));
  const defaults = Object.values(Object.groupBy(changed, ({ path: name, incoming, value }) => JSON.stringify([name, incoming, value]))).map((same) => ({
    kind: 'default', name: same[0].path, file: DEFAULTS_FILE, texts: [], old: same[0].incoming, new: same[0].value,
    types: same.length === TARGET_ORDER.length ? null : same.map(({ type }) => type),
  }));

  const gone = (key) => (!before[key] || !now[key] ? [] : before[key].filter((name) => !now[key].includes(name)));
  return [
    ...defaults,
    ...gone('commands').map((name) => ({ kind: 'command', name, file: COMMANDS_FILE, texts: [`omega ${name}`], types: null })),
    ...gone('fields').map((name) => ({ kind: 'field', name, file: 'packages/account/src/schema.js', texts: [name], types: null })),
  ];
}

/**
 * The parts of omega that differ between two commits, as a brand uses them, but for changedValues().
 * @param {string} root - omega's checkout.
 * @param {string} from - The older commit.
 * @param {string} to - The newer commit.
 * @param {object} env - Git's environment.
 * @returns {Array<{ kind: string, name: string, file: string, texts: string[], types: string[]|null }>}
 *   `file` is where it lies in omega, `texts` what a brand writes for it, a `file`'s places in the
 *   target and a `page`'s address, and `types` the kinds of target it reaches, null for all.
 */
function changedParts(root, from, to, env) {
  const changed = listOf(readGit(root, ['diff', '--name-only', '--no-renames', '-z', from, to, '--', ...SHIPS], env));
  if (changed.length === 0) return [];

  const scripts = changed.filter((file) => SCRIPT.test(file));
  const surfaces = SURFACES.flatMap(({ entries, modules }) => [...entries, ...modules]);
  const paths = [...new Set([...listOf(readGit(root, ['ls-tree', '-r', '-z', '--name-only', to, '--', 'packages'], env)), ...changed])];
  const older = textsAt(root, from, changed.filter((file) => READABLE.test(file)), env);
  const newer = textsAt(root, to, paths.filter((file) => SCRIPT.test(file) || file.endsWith('/package.json') || (READABLE.test(file) && changed.includes(file))), env);
  const read = (texts, files) => new Map(files.filter((file) => texts.has(file)).map((file) => [file, readScript(texts.get(file))]));
  const before = read(older, scripts);
  const now = read(newer, paths.filter((file) => scripts.includes(file) || (SCRIPT.test(file) && isIn(file, surfaces))));
  // As the older commit has it, which is what a brand was made for, else as the newer one does
  const tree = treeOf(paths, (file) => older.get(file) ?? newer.get(file) ?? '');

  const differs = (file) => !before.has(file) || before.get(file).code !== now.get(file)?.code;
  const pathParts = changed.filter(differs).flatMap((file) => PARTS.flatMap(({ kind, of, name: nameOf, texts, types }) => {
    const match = of.map((place) => place.exec(file)).find(Boolean);
    const names = match === undefined ? [] : [nameOf(match, tree)].flat().filter(Boolean);
    return names.map((name) => ({ kind, name, file, texts: texts ? texts(name, match) : [name], types: types ? types(match) : null }));
  }));

  return [...pathParts, ...heldParts(scripts.filter(differs)), ...functionParts(scripts, before, now)];
}

/** Whether a line holds a text as a whole: `/omega/user` is not in `/omega/user/token`. */
function holdsWhole(line, text) {
  for (let at = line.indexOf(text); at !== -1; at = line.indexOf(text, at + 1)) {
    const isCutBefore = /^\w/.test(text) && /\w$/.test(line.slice(0, at));
    const isCutAfter = /\w$/.test(text) && /^(?:[\w-]|\/\w)/.test(line.slice(at + text.length));
    if (!isCutBefore && !isCutAfter) return true;
  }
  return false;
}

/**
 * The search for some parts in what a brand writes.
 * @param {object[]} parts - Of changedParts().
 * @returns {function(string): object[]} The parts one line names, `omega.auth?.listen(` read as `omega.auth.listen(`.
 */
function partsReader(parts) {
  // Each text by its last word, so a line is asked for the texts of its own words alone
  const byWord = Map.groupBy(parts.flatMap((part) => part.texts.map((text) => ({ part, text }))), ({ text }) => text.match(/\w+/g).at(-1));

  return (line) => {
    const plain = line.replaceAll('?.', '.');
    const near = [...new Set(plain.match(/\w+/g))].flatMap((word) => byWord.get(word) ?? []);
    return [...new Set(near.filter(({ text }) => holdsWhole(plain, text)).map(({ part }) => part))];
  };
}

module.exports = { PARTS, SURFACES, HOLDINGS, DOOR_PACKAGES, doorsOf, git, once, lastShipped, goneWords, goneIn, changedParts, mayChangeValues, changedValues, partsReader };
