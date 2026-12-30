/**
 * The guard of the one road to an outside service: in the manager's services, and in
 * the helpers they share, each call that writes there sits inside a `change`, and no
 * `catch` inside its `write` drops what it throws. So a refused write always reaches the run.
 * A function that only carries such a call is judged by where it is used, one handed to a
 * helper by where the helper calls it, and the API clients are left out: all they do is carry.
 * Out of its reach: a request whose method is built elsewhere.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { PACKAGES_DIR, productionFiles, parse, visit } = require('../lib/_production-source.js');

const GUARDED = /^manager\/src\/(services|lib)\//;
// `push-key-check` carries one question to Apple: its notification goes to a device that cannot exist
const CLIENT = /^manager\/src\/(services\/[^/]+\/lib\/[^/]+-api|services\/certificates\/lib\/push-key-check|services\/account\/lib\/backend-client|services\/repo\/lib\/github|lib\/(auth-admin|automation-client|firestore-rest|google-auth))\.js$/;

// ─── What writes ─────────────────────────────────────────────────────────────

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

// A client's method writes by its name: a client that reads with POST names it get, list or validate
const WRITING_NAME = /^(add|archive|authenticate|create|deactivate|delete|enable|ensure|initialize|link|move|patch|put|set|signup|star|submit|sync|undelete|update|verifySite)(?![a-z])/;

// Picks the address its client asks from then on, and asks nothing itself
const NO_REQUEST = new Set(['setRegionUrl']);

// Writes no client carries: a target's secrets to GitHub, old ones deleted there, a segment made in the browser, a message to the extension
const OTHER_WRITES = new Set(['publishTargetSecrets', 'deleteActionsSecrets', 'automateCreateSegment', 'send']);

// The word that makes a program write: `snapcraft register <name>`, `gcloud projects add-iam-policy-binding <project>`
const WRITING_WORDS = new Set(['register', 'add-iam-policy-binding']);

const FUNCTIONS = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);

/** The name a call goes by: `createRepo` for both `createRepo()` and `api.createRepo()`. */
const calledName = (node) => (node?.type === 'CallExpression' ? (node.callee.property ?? node.callee).name : undefined);

/** Whether `test` holds for a node or for any under it. */
function has(node, test) {
  let found = false;
  visit(node, (one) => { found = found || test(one); });
  return found;
}

const throwsAgain = (node) => has(node, ({ type }) => type === 'ThrowStatement');
const namesMutation = (node) => has(node, ({ type, value }) => type === 'Literal' && MUTATING.has(value));

/** The methods of the API clients that write, by name, from the clients' own `sources`. */
function writingMethods(sources) {
  const names = new Set();
  for (const source of sources) {
    visit(parse(source), (node) => {
      const isMethod = node.type === 'MethodDefinition' || (node.type === 'Property' && FUNCTIONS.has(node.value.type));
      if (isMethod && WRITING_NAME.test(node.key.name) && !NO_REQUEST.has(node.key.name)) names.add(node.key.name);
    });
  }
  return names;
}

/** Whether a call is asked for its plan alone, `{ dryRun: true }`, so it only reads. */
const isPlan = (call) => call.arguments.some((argument) => (
  argument.type === 'ObjectExpression' && argument.properties.some(({ key, value }) => key?.name === 'dryRun' && value.value === true)
));

/** Whether a call writes at an outside service: a client's writing method, a request with its method, a program's writing word, or a write no client carries. */
function writes(call, methods) {
  if (isPlan(call)) return false;

  const name = calledName(call);
  if (OTHER_WRITES.has(name) || (call.callee.type === 'MemberExpression' && methods.has(name))) return true;

  const [first] = call.arguments;
  if (call.callee.type === 'MemberExpression' && first?.type === 'Literal' && MUTATING.has(first.value)) return true;

  return call.arguments.some((argument) => (
    (argument.type === 'ObjectExpression' && argument.properties.some(({ key, value }) => key?.name === 'method' && namesMutation(value)))
    || (argument.type === 'ArrayExpression' && argument.elements.some((element) => WRITING_WORDS.has(element?.value)))
  ));
}

// ─── Where a write stands ────────────────────────────────────────────────────

const holds = (outer, inner) => outer.start <= inner.start && inner.end <= outer.end;

/** The smallest of `ranges` that holds a node, undefined when none does. */
const innermost = (ranges, node) => ranges.filter((range) => holds(range, node)).sort((a, b) => (a.end - a.start) - (b.end - b.start))[0];

/** A parameter, or a part of one, without its default. */
const bare = (node) => (node.type === 'AssignmentPattern' ? node.left : node);

/** What a call runs or hands on: its callee, its arguments, and each value of an argument that is an object. */
const handsOn = (call) => [
  call.callee,
  ...call.arguments.flatMap((argument) => (argument.type === 'ObjectExpression' ? argument.properties.map(({ value }) => value) : [argument])),
];

/** The name a `helper` has for the argument of a `call` to it that holds `node`: `make` for both `(make)` and `({ make })`. */
function nameTaken(helper, call, node) {
  const at = call.arguments.findIndex((argument) => holds(argument, node));
  const param = helper.params[at] && bare(helper.params[at]);
  if (param?.type !== 'ObjectPattern') return param?.name;

  const key = call.arguments[at].properties?.find((property) => holds(property, node))?.key?.name;
  const taken = key && param.properties.find((property) => property.key?.name === key);
  return taken && bare(taken.value).name;
}

/**
 * One source as the guard needs it: its writing calls, every call, the calls of `change`,
 * what a silent `catch` is round, each `throw`, its named functions, where it uses each
 * name, and the files it loads.
 */
function outline(source, methods) {
  const found = { writes: [], calls: [], changes: [], drops: [], throws: [], functions: [], uses: [], loads: [] };
  // A name where it is declared, exported or loaded is no use of it
  const noUse = new Set();
  const declares = (node) => visit(node, (one) => noUse.add(one));
  // A `catch` that throws again, or that makes the change another way, drops nothing
  const isSilent = (node) => !throwsAgain(node) && !has(node, (one) => one.type === 'CallExpression' && writes(one, methods));

  visit(parse(source), (node) => {
    if (node.type === 'CallExpression') {
      found.calls.push(node);
      if (writes(node, methods)) found.writes.push(node);
      if (calledName(node) === 'change') found.changes.push(node);
      if (calledName(node) === 'catch' && node.arguments.every(isSilent)) found.drops.push(node.callee.object);
    }
    if (node.type === 'TryStatement' && node.handler && isSilent(node.handler)) found.drops.push(node.block);
    if (node.type === 'ThrowStatement') found.throws.push(node);

    if (node.type === 'FunctionDeclaration') {
      declares(node.id);
      found.functions.push({ name: node.id.name, params: node.params, start: node.start, end: node.end });
    }
    if (node.type === 'VariableDeclarator') {
      if (FUNCTIONS.has(node.init?.type)) {
        declares(node.id);
        found.functions.push({ name: node.id.name, params: node.init.params, start: node.start, end: node.end });
      }
      if (calledName(node.init) === 'require') {
        declares(node.id);
        const [from] = node.init.arguments;
        // A path built while it runs, as the runner's own load of a step, names no file here
        if (typeof from.value === 'string') found.loads.push(from.value);
      }
    }
    if (node.type === 'AssignmentExpression' && /^(module\.)?exports\b/.test(source.slice(node.left.start, node.left.end))) {
      const exported = node.right.type === 'ObjectExpression' ? node.right.properties.flatMap(({ key, value }) => [key, value]) : [node.right];
      exported.filter((one) => one?.type === 'Identifier').forEach(declares);
    }
    if (node.type === 'Identifier' && !noUse.has(node)) found.uses.push(node);
  });

  return found;
}

/**
 * Each call among `sources` that writes outside a `change`, or whose refusal a `catch` drops.
 * @param {Object<string, string>} sources - Source text by its path under packages/
 * @param {Set<string>} methods - The clients' writing methods
 * @returns {Array<{ file: string, line: number }>}
 */
function strayWrites(sources, methods) {
  const outlines = Object.entries(sources).map(([file, source]) => ({ file, ...outline(source, methods) }));

  /** Whether the outline `one` can use what `home` declares: it is `home`, or it loads that file. */
  const reaches = (one, home) => one === home || one.loads.some((from) => path.posix.join(path.posix.dirname(one.file), from) === home.file);

  const usesOf = (home, owner) => outlines.filter((one) => reaches(one, home)).flatMap((one) => (
    one.uses.filter((use) => use.name === owner.name && !(one === home && holds(owner, use))).map((use) => ({ one, use }))
  ));

  /** Whether `node` sits in a function a `call` hands to a helper, which calls it only ever inside a `change`. */
  const runsInChange = (home, call, node, seen) => {
    // Met again, the call is asked about itself: it is no `change` of its own
    if (!holds(call, node) || seen.has(call)) return false;

    return outlines.filter((one) => reaches(home, one)).some((one) => one.functions.some((helper) => {
      if (helper.name !== call.callee.name) return false;

      const name = nameTaken(helper, call, node);
      const runs = one.calls.filter((run) => holds(helper, run)).flatMap(handsOn).filter((given) => given?.type === 'Identifier' && given.name === name);
      return runs.length > 0 && runs.every((given) => goesThrough(one, given, { seen: new Set([...seen, call]) }));
    }));
  };

  // A node goes through a `change` when it sits in one, when a helper runs it in one, or when the function
  // it sits in is only ever used that way. A silent `catch` on the way drops it, `dropped` from a function
  // further in, unless a `throw` stands after it, as after a loop that tries one account after another.
  const goesThrough = (home, node, { seen = new Set(), dropped = false } = {}) => {
    const door = innermost(home.changes, node) ?? home.calls.find((call) => runsInChange(home, call, node, seen));
    const owner = innermost(home.functions, node);
    const way = door ?? owner;
    if (!way) return false;

    const drop = home.drops.find((range) => holds(range, node) && holds(way, range)) ?? (dropped ? node : undefined);
    const isLost = Boolean(drop) && !home.throws.some((one) => drop.end <= one.start && holds(way, one));
    if (door) return !isLost;

    if (seen.has(owner)) return true;
    seen.add(owner);
    const uses = usesOf(home, owner);
    return uses.length > 0 && uses.every(({ one, use }) => goesThrough(one, use, { seen, dropped: isLost }));
  };

  return outlines.flatMap((one) => one.writes
    .filter((call) => !goesThrough(one, call))
    .map((call) => ({ file: one.file, line: call.loc.start.line })));
}

// ─── Sources of the guard's own cases ────────────────────────────────────────

const STEP = 'manager/src/services/repo/ensure/repo.js';
const HELPER = 'manager/src/services/repo/lib/make-repo.js';
const METHODS = writingMethods(['class RepoAPI {\n  async createRepo(slug) {}\n  async getRepo(slug) {}\n}']);

/** `change` round one call of the client. */
const changing = (call) => `await change(context, { what: 'create the repo', write: () => ${call} });`;

/** The lines the guard names in one step's text. */
const linesNamed = (...lines) => strayWrites({ [STEP]: lines.join('\n') }, METHODS).map(({ line }) => line);

describe('service-changes', () => {
  test('every call that writes at an outside service goes through `change`, and no `catch` drops what it throws', () => {
    const files = productionFiles().map((file) => path.relative(PACKAGES_DIR, file).split(path.sep).join('/')).filter((file) => GUARDED.test(file));
    const textOf = (file) => fs.readFileSync(path.join(PACKAGES_DIR, file), 'utf8');
    const methods = writingMethods(files.filter((file) => CLIENT.test(file)).map(textOf));
    assert.ok(methods.size > 0, 'no client writes, so this case would prove nothing');

    const sources = Object.fromEntries(files.filter((file) => !CLIENT.test(file)).map((file) => [file, textOf(file)]));
    const strays = strayWrites(sources, methods).map(({ file, line }) => `${file}:${line}`);

    assert.deepStrictEqual(strays, [], `make each of these changes through \`change\` (manager/src/lib/change.js), with no \`catch\` in its \`write\` that drops what it throws:\n${strays.join('\n')}`);
  });

  test('a writing call outside a `change` is named with its line, by a client\'s method, by a request or by a program, and a read is not', () => {
    assert.deepStrictEqual(linesNamed(
      'module.exports = async (context) => {',
      '  const repo = await context.api.getRepo(\'brand/site\');',
      `  ${changing('context.api.createRepo(\'brand/site\')')}`,
      '  await context.api.createRepo(\'brand/docs\');',
      '  await context.cloudflareApi.makeRequest(\'/zones\', { method: \'GET\' });',
      '  await context.cloudflareApi.makeRequest(\'/zones\', { method: repo ? \'PUT\' : \'POST\' });',
      '  await context.paypal.makeRequest(\'PATCH\', \'/v1/products\', []);',
      '  gcloud([\'projects\', \'list\']);',
      '  gcloud([\'projects\', \'add-iam-policy-binding\', \'fixture-proj\']);',
      '};',
    ), [4, 6, 7, 9]);
  });

  test('a writing call asked for its plan alone is a read, and one that may write is not', () => {
    assert.deepStrictEqual(linesNamed(
      'module.exports = async (context) => {',
      '  const plan = await context.api.createRepo(\'brand/site\', { ...context.spec, dryRun: true });',
      '  await context.api.createRepo(\'brand/site\', { dryRun: context.options.dryRun });',
      '};',
    ), [3]);
  });

  // The body of a `write`, and whether what its first try throws is lost
  for (const [what, isLost, ...body] of [
    ['is silent', true, 'try { await api.createRepo(\'site\'); } catch (error) { console.log(error.message); }'],
    ['answers null', true, 'return api.createRepo(\'site\').catch(() => null);'],
    ['throws again', false, 'try { await api.createRepo(\'site\'); } catch (error) { throw new Error(`the repo: ${error.message}`); }'],
    ['makes the change another way', false, 'try { await api.createRepo(\'site\'); } catch { await api.createRepo(\'site-2\'); }'],
    ['goes on to the next account, with a throw when none worked', false, 'for (const slug of slugs) { try { return await api.createRepo(slug); } catch { continue; } }', 'throw new Error(\'no account could\');'],
  ]) {
    test(`a \`catch\` inside a \`write\` that ${what} ${isLost ? 'is named with the line of the write' : 'drops nothing'}, in the step and in a function it calls`, () => {
      assert.deepStrictEqual(linesNamed(
        'module.exports = async ({ api, slugs }) => {',
        '  await change(context, { what: \'create the repo\', write: async () => {',
        ...body,
        '  } });',
        '};',
      ), isLost ? [3] : []);

      assert.deepStrictEqual(linesNamed(
        'const makeRepo = async (api, slugs) => {',
        ...body,
        '};',
        `module.exports = async (context) => { ${changing('makeRepo(context.api, [])')} };`,
      ), isLost ? [2] : []);
    });
  }

  test('a `catch` round a `change` is let be: a refused write never reaches it', () => {
    assert.deepStrictEqual(linesNamed(
      'module.exports = async (context) => {',
      `  try { ${changing('context.api.createRepo(\'brand/site\')')} } catch (error) { console.log(error.message); }`,
      '};',
    ), []);
  });

  test('a function that only carries a write is judged by where it is used, in its own file and in one that loads it', () => {
    const carrier = 'const makeRepo = (api, slug) => api.createRepo(slug);';
    const uses = [changing('makeRepo(context.api, \'brand/site\')'), 'await makeRepo(context.api, \'brand/docs\');'];

    for (const [use, lines] of [[uses[0], []], [uses[1], [1]]]) {
      const step = `module.exports = async (context) => {\n  ${use}\n};`;

      assert.deepStrictEqual(linesNamed(carrier, step), lines, use);
      assert.deepStrictEqual(strayWrites({
        [HELPER]: `${carrier}\nmodule.exports = { makeRepo };`,
        [STEP]: `const { makeRepo } = require('../lib/make-repo.js');\n${step}`,
      }, METHODS), lines.map((line) => ({ file: HELPER, line })), use);
    }
  });

  // What a helper does with the function it is handed as `make`, and whether a write in that function is a stray one
  for (const [what, isStray, body] of [
    ['calls it inside its own `change`', false, `if (make) ${changing('make(\'brand/site\')')}`],
    ['hands it on to a helper that throws its refusal again, inside its own `change`', false, changing('naming(make)')],
    ['calls it outside a `change`', true, 'await make(\'brand/site\');'],
    ['calls it inside a `change` and outside it', true, `${changing('make(\'brand/site\')')} await make('brand/docs');`],
    ['drops its refusal', true, changing('make(\'brand/site\').catch(() => null)')],
  ]) {
    test(`a write in a function handed to a helper that ${what} is ${isStray ? 'named' : 'let be'}`, () => {
      const naming = 'async function naming(call) { try { return await call(); } catch (error) { error.message = `the repo: ${error.message}`; throw error; } }';

      for (const [param, handed] of [
        ['{ slug, make }', '{ slug: \'brand/site\', make: (slug) => context.api.createRepo(slug) }'],
        ['make', '(slug) => context.api.createRepo(slug)'],
      ]) {
        assert.deepStrictEqual(strayWrites({
          [HELPER]: `${naming}\nasync function keepRepo(context, ${param}) { ${body} }\nmodule.exports = { keepRepo };`,
          [STEP]: `const { keepRepo } = require('../lib/make-repo.js');\nmodule.exports = async (context) => {\n  await keepRepo(context, ${handed});\n};`,
        }, METHODS), isStray ? [{ file: STEP, line: 3 }] : [], param);
      }
    });
  }
});
