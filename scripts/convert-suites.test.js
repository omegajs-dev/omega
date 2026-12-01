// scripts/convert-suites.js: defineCases files in, suites in the new shape out.
// Each world is a scratch folder of input files; a converted world is then run
// under the kit's runner, reaching the door through a link to devkit.

const fs = require('node:fs');
const path = require('node:path');
const { describe, test, before, expect, mkTmp, run } = require('@omega.js/devkit/test');

const CONVERTER = path.join(__dirname, 'convert-suites.js');
const DEVKIT = path.join(__dirname, '..', 'packages', 'devkit');
const KIT_BIN = path.join(path.dirname(require.resolve('workkit-core/test')), '..', 'bin', 'workkit.js');

const HEAD = "const defineCases = require('@omega.js/devkit/test/define-cases');\n";

// A file appending each step it reaches to a log beside it.
const NOTE = `${HEAD}const fs = require('node:fs');
const path = require('node:path');
const note = (log, line) => fs.appendFileSync(path.join(__dirname, log), line + '\\n');
`;

const GROUP = `${HEAD}
module.exports = defineCases({
  type: 'group',
  description: 'sums',
  tests: [
    {
      name: 'zeta adds two numbers',
      run: ({ expect }) => {
        expect(1 + 2, 'the sum').toBe(3);
      },
    },
    {
      name: 'alpha compares lists',
      run: (ctx) => {
        ctx.expect(['a', 'b']).toEqual(['a', 'b']);
      },
    },
    {
      name: 'mid reads a string',
      run: async ({ expect }) => {
        expect('omega').toMatch(/meg/);
      },
    },
  ],
});
`;

const FLOW = `${HEAD}
module.exports = defineCases({
  type: 'suite',
  description: 'a signup',
  tests: [
    { name: 'open the form', run: () => {} },
    { name: 'send the form', run: ({ expect }) => { expect('sent').toBe('sent'); } },
    { name: 'close the form', run: () => {} },
  ],
});
`;

// A three-step checkout whose second step fails, as a suite or as a group.
const checkout = (type) => `${HEAD}
module.exports = defineCases({
  type: '${type}',
  description: 'a checkout',
  tests: [
    { name: 'open the cart', run: () => {} },
    { name: 'pay', run: ({ expect }) => { expect('declined', 'the payment').toBe('paid'); } },
    { name: 'send the receipt', run: () => {} },
  ],
});
`;

const HOOKS = `${NOTE}
module.exports = defineCases({
  type: 'group',
  description: 'hooks',
  setup: () => { note('hooks.log', 'setup'); },
  cleanup: () => { note('hooks.log', 'cleanup'); },
  tests: [
    { name: 'first case', run: () => { note('hooks.log', 'first case'); } },
    { name: 'second case', run: () => { note('hooks.log', 'second case'); } },
  ],
});
`;

const SKIP = `${HEAD}
module.exports = defineCases({
  type: 'group',
  description: 'skips',
  tests: [
    { name: 'needs the network', run: (ctx) => { ctx.skip('no network in this run'); } },
    { name: 'runs offline', run: () => {} },
  ],
});
`;

const AFTER = `${NOTE}
module.exports = defineCases({
  type: 'group',
  description: 'afters',
  tests: [
    {
      name: 'opens a handle',
      run: (ctx) => {
        ctx.after(() => { note('after.log', 'after'); });
        note('after.log', 'body');
      },
    },
  ],
});
`;

const STATE = `${HEAD}
module.exports = defineCases({
  type: 'group',
  description: 'state',
  tests: [
    { name: 'writes the total', run: (ctx) => { ctx.state.total = 3; } },
    { name: 'reads the total', run: ({ expect, state }) => { expect(state.total).toBe(3); } },
  ],
});
`;

// Each check in a pair that passes and one that fails, as devkit's expect read them.
const CHECKS = `${HEAD}
const declined = () => { const error = new Error('declined'); error.code = 'card'; throw error; };

module.exports = defineCases({
  type: 'group',
  description: 'checks',
  tests: [
    { name: 'equal values are equal', run: ({ expect }) => { expect({ a: 1, b: [2] }).toEqual({ a: 1, b: [2] }); } },
    { name: 'an undefined key is not a missing one', run: ({ expect }) => { expect({ a: undefined }).toEqual({}); } },
    { name: 'a validator answering true', run: ({ expect }) => { expect(declined).toThrow((error) => error.code === 'card'); } },
    { name: 'a validator answering false', run: ({ expect }) => { expect(declined).toThrow((error) => error.code === 'bank'); } },
    { name: 'an object the error matches', run: ({ expect }) => { expect(declined).toThrow({ code: 'card', message: /decl/ }); } },
    { name: 'an object the error does not match', run: ({ expect }) => { expect(declined).toThrow({ message: 'declined', code: 'bank' }); } },
    { name: 'an async function that rejects', run: async ({ expect }) => { await expect(async () => declined()).toThrow(/declined/); } },
    { name: 'an async function that resolves', run: async ({ expect }) => { await expect(async () => 'paid').toThrow(/declined/); } },
    { name: 'a list holding the value', run: ({ expect }) => { expect(['a', 'b']).toContain('b'); } },
    { name: 'a list without the value', run: ({ expect }) => { expect(['a', 'b']).toContain('c'); } },
  ],
});
`;

const WAITS = `${HEAD}
module.exports = defineCases({
  type: 'group',
  description: 'waits',
  tests: [
    {
      name: 'a condition true on a later poll',
      run: async (ctx) => {
        let polls = 0;
        await ctx.waitFor(() => { polls += 1; return polls >= 3; });
      },
    },
    { name: 'a condition never true', run: async ({ waitFor }) => { await waitFor(() => false, 300); } },
  ],
});
`;

const OPTIONS = `${HEAD}
module.exports = defineCases({
  type: 'group',
  description: 'options',
  tests: [
    { name: 'reads a card', skip: 'needs a card reader', run: () => {} },
    { name: 'outlasts its limit', timeout: 100, run: async () => { await new Promise((resolve) => setTimeout(resolve, 1000)); } },
    { name: 'runs after them', run: () => {} },
  ],
});
`;

// The case list the inventory's IIFE spread builds, in an order no sort gives.
const LOOP = `${HEAD}
module.exports = defineCases({
  type: 'group',
  description: 'words',
  tests: [
    { name: 'starts', run: () => {} },
    ...(() => {
      const cases = [];
      for (const word of ['gamma', 'alpha', 'beta']) {
        cases.push({ name: 'reads ' + word, run: ({ expect }) => { expect(typeof word).toBe('string'); } });
      }
      return cases;
    })(),
    { name: 'ends', run: () => {} },
  ],
});
`;

const HELPER = `${HEAD}
const checkTotal = (ctx, total) => { ctx.expect(total, 'the total').toBe(3); };

module.exports = defineCases({
  type: 'group',
  description: 'helpers',
  tests: [
    { name: 'a helper check that holds', run: (ctx) => { checkTotal(ctx, 3); } },
    { name: 'a helper check that fails', run: (ctx) => { checkTotal(ctx, 4); } },
  ],
});
`;

const ALIAS = `${HEAD}
module.exports = defineCases({
  type: 'group',
  description: 'alias',
  tests: [{ name: 'checks through a name', run: (ctx) => { const e = ctx.expect; e(1).toBe(1); } }],
});
`;

const HANDED = `${HEAD}const { checkSum } = require('./sum-helper');

module.exports = defineCases({
  type: 'group',
  description: 'handed',
  tests: [{ name: 'checks in another file', run: (ctx) => { checkSum(ctx.expect, 3); } }],
});
`;

const CLASH = `${HEAD}
module.exports = defineCases({
  type: 'group',
  description: 'clash',
  tests: [
    ...(() => {
      const cases = [];
      for (const state of ['open', 'closed']) {
        cases.push({ name: 'marks ' + state, run: (ctx) => { ctx.state[state] = true; } });
      }
      return cases;
    })(),
  ],
});
`;

// A top-level helper beside an IIFE case list declaring a function <inner>, each answering its own value.
const hidden = (inner) => `${HEAD}
function helper() { return 'outer'; }

module.exports = defineCases({
  type: 'group',
  description: 'hidden',
  tests: [
    { name: 'the top-level function answers outer', run: ({ expect }) => { expect(helper()).toBe('outer'); } },
    ...(() => {
      const cases = [];
      function ${inner}() { return 'inner'; }
      for (const word of ['gamma', 'alpha']) {
        cases.push({ name: 'reads ' + word, run: ({ expect }) => { expect(${inner}()).toBe('inner'); } });
      }
      return cases;
    })(),
  ],
});
`;

const TWINS = `${HEAD}
module.exports = defineCases({
  type: 'group',
  description: 'twins',
  tests: [
    ...(() => {
      const cases = [];
      function helper() { return 'first'; }
      cases.push({ name: 'reads the first', run: ({ expect }) => { expect(helper()).toBe('first'); } });
      return cases;
    })(),
    ...(() => {
      const cases = [];
      function helper() { return 'second'; }
      cases.push({ name: 'reads the second', run: ({ expect }) => { expect(helper()).toBe('second'); } });
      return cases;
    })(),
  ],
});
`;

const HOISTED = `${HEAD}
const helper = () => 'outer';

module.exports = defineCases({
  type: 'group',
  description: 'hoisted',
  tests: [
    { name: 'the top-level binding answers outer', run: ({ expect }) => { expect(helper()).toBe('outer'); } },
    ...(() => {
      const cases = [];
      var helper = () => 'inner';
      cases.push({ name: 'reads the inner one', run: ({ expect }) => { expect(helper()).toBe('inner'); } });
      return cases;
    })(),
  ],
});
`;

// A brand-target file, its door the framework's.
const NOTES = `const { defineCases } = require('@omega.js/backend/test');

module.exports = defineCases({
  type: 'group',
  description: 'notes',
  tests: [{ name: 'counts', run: ({ expect }) => { expect(1 + 1).toBe(2); } }],
});
`;

const MOVED = `const { describe, test, expect } = require('@omega.js/devkit/test');

describe('already moved', () => {
  test('adds', () => {
    expect(1 + 1).toBe(2);
  });
});
`;

// One file per key whose door comes in a later stage, each holding that key alone.
const LATER = {
  'in-app.test.js': "{ type: 'group', description: 'in app', layer: 'renderer', tests: [{ name: 'paints', run: () => {} }] }",
  'persona.test.js': "{ type: 'group', description: 'persona', tests: [{ name: 'signs in', auth: 'admin', run: () => {} }] }",
  'window.test.js': "{ type: 'group', description: 'window', view: 'main', tests: [{ name: 'shows', run: () => {} }] }",
  'page.test.js': "{ type: 'group', description: 'page', context: 'options', tests: [{ name: 'opens', run: () => {} }] }",
  'relaunch.test.js': "{ type: 'group', description: 'relaunch', secondLaunch: { afterLine: 'ready', env: {} }, tests: [{ name: 'quits', run: () => {} }] }",
};

/**
 * A scratch folder holding <files>, keyed by their path inside it.
 * @param {Object<string, string>} files
 * @returns {string} the folder
 */
function world(files) {
  const dir = mkTmp('convert-suites-');
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  return dir;
}

/** Every file under <dir> but node_modules, keyed by its path inside it, with its text. */
function snapshot(dir, prefix = '', files = {}) {
  for (const entry of fs.readdirSync(path.join(dir, prefix), { withFileTypes: true })) {
    const name = `${prefix}${entry.name}`;
    if (entry.isDirectory() && entry.name !== 'node_modules') snapshot(dir, `${name}/`, files);
    if (entry.isFile()) files[name] = fs.readFileSync(path.join(dir, name), 'utf8');
  }
  return files;
}

/** The converter over <dir>: its whole output. */
function convert(dir) {
  return run(process.execPath, [CONVERTER, dir]).output;
}

/** The `@omega.js/*` modules <text> requires: a converted file's door. */
function doorsOf(text) {
  return [...text.matchAll(/require\(['"](@omega\.js\/[^'"]+)['"]\)/g)].map((match) => match[1]);
}

/** The lines of <output> that name <file>. */
function linesNaming(output, file) {
  return output.split('\n').filter((line) => line.includes(file));
}

/**
 * The mark lines (`✓ name`, `✗ name`, `⊘ name: reason`) the kit's runner printed for <suite>, in order.
 * @param {string} output - the run's output
 * @param {string} suite - the suite's printed name
 * @returns {string[]}
 */
function marksOf(output, suite) {
  const lines = output.split('\n');
  const start = lines.indexOf(`▶ ${suite}`);
  if (start === -1) return [];
  const marks = [];
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith('▶ ') || /^\d+ passed/.test(line)) break;
    if (/^[✓✗⊘] /.test(line.trim())) marks.push(line.trim());
  }
  return marks;
}

describe('a converted folder under the kit runner', () => {
  const inputs = {
    'group.test.js': GROUP,
    'flow.test.js': FLOW,
    'checkout-suite.test.js': checkout('suite'),
    'checkout-group.test.js': checkout('group'),
    'hooks.test.js': HOOKS,
    'skip.test.js': SKIP,
    'after.test.js': AFTER,
    'state.test.js': STATE,
    'checks.test.js': CHECKS,
    'waits.test.js': WAITS,
    'options.test.js': OPTIONS,
    'loop.test.js': LOOP,
    'helper.test.js': HELPER,
    'inner.test.js': hidden('label'),
  };
  let dir;
  let said;
  let output;

  before(() => {
    dir = world(inputs);
    fs.mkdirSync(path.join(dir, 'node_modules', '@omega.js'), { recursive: true });
    fs.symlinkSync(DEVKIT, path.join(dir, 'node_modules', '@omega.js', 'devkit'), 'dir');
    said = convert(dir);
    output = `${said}\n${run(process.execPath, [KIT_BIN, 'test'], { cwd: dir, env: { ...process.env, NO_COLOR: '1' } }).output}`;
  });

  test('each converted file keeps its case names in their order, and passes', () => {
    expect(marksOf(output, 'group.test.js'), output).toEqual([
      '✓ zeta adds two numbers', '✓ alpha compares lists', '✓ mid reads a string',
    ]);
    expect(marksOf(output, 'flow.test.js'), output).toEqual([
      '✓ open the form', '✓ send the form', '✓ close the form',
    ]);
  });

  test('a suite file runs as steps: a failed second step skips the third', () => {
    expect(marksOf(output, 'checkout-suite.test.js'), output).toEqual([
      '✓ open the cart', '✗ pay', '⊘ send the receipt: an earlier step failed',
    ]);
  });

  test('a group file does not: a failed case leaves the later ones running', () => {
    expect(marksOf(output, 'checkout-group.test.js'), output).toEqual([
      '✓ open the cart', '✗ pay', '✓ send the receipt',
    ]);
  });

  test('setup runs once before the cases and cleanup once after them', () => {
    expect(marksOf(output, 'hooks.test.js'), output).toEqual(['✓ first case', '✓ second case']);
    expect(fs.readFileSync(path.join(dir, 'hooks.log'), 'utf8')).toBe('setup\nfirst case\nsecond case\ncleanup\n');
  });

  test('a case that calls ctx.skip(reason) is skipped with that reason', () => {
    expect(marksOf(output, 'skip.test.js'), output).toEqual([
      '⊘ needs the network: no network in this run', '✓ runs offline',
    ]);
  });

  test('a function a case hands ctx.after runs after the case body', () => {
    expect(marksOf(output, 'after.test.js'), output).toEqual(['✓ opens a handle']);
    expect(fs.readFileSync(path.join(dir, 'after.log'), 'utf8')).toBe('body\nafter\n');
  });

  test('ctx.state one case writes is the state the next case reads', () => {
    expect(marksOf(output, 'state.test.js'), output).toEqual(['✓ writes the total', '✓ reads the total']);
  });

  test('toEqual stays strict: an undefined key still differs from a missing one', () => {
    const marks = marksOf(output, 'checks.test.js');
    expect(marks, output).toContain('✓ equal values are equal');
    expect(marks, output).toContain('✗ an undefined key is not a missing one');
  });

  test('toThrow(validator) passes only when the validator answers true', () => {
    const marks = marksOf(output, 'checks.test.js');
    expect(marks, output).toContain('✓ a validator answering true');
    expect(marks, output).toContain('✗ a validator answering false');
  });

  test('toThrow({ ... }) passes only when each listed property matches the thrown error', () => {
    const marks = marksOf(output, 'checks.test.js');
    expect(marks, output).toContain('✓ an object the error matches');
    expect(marks, output).toContain('✗ an object the error does not match');
  });

  test('an awaited toThrow on an async function passes on a rejection and fails on a resolve', () => {
    const marks = marksOf(output, 'checks.test.js');
    expect(marks, output).toContain('✓ an async function that rejects');
    expect(marks, output).toContain('✗ an async function that resolves');
  });

  test('a check outside the three rewritten forms behaves as it did', () => {
    const marks = marksOf(output, 'checks.test.js');
    expect(marks, output).toContain('✓ a list holding the value');
    expect(marks, output).toContain('✗ a list without the value');
  });

  test('ctx.waitFor still waits: a condition true on a later poll passes, one never true fails', () => {
    expect(marksOf(output, 'waits.test.js'), output).toEqual([
      '✓ a condition true on a later poll', '✗ a condition never true',
    ]);
  });

  test('a case skip option skips with its reason, and a body outlasting its timeout fails', () => {
    expect(marksOf(output, 'options.test.js'), output).toEqual([
      '⊘ reads a card: needs a card reader', '✗ outlasts its limit', '✓ runs after them',
    ]);
  });

  test('a case list built in a loop converts with every name in order and passing', () => {
    expect(fs.readFileSync(path.join(dir, 'loop.test.js'), 'utf8'), said).not.toBe(LOOP);
    expect(marksOf(output, 'loop.test.js'), output).toEqual([
      '✓ starts', '✓ reads gamma', '✓ reads alpha', '✓ reads beta', '✓ ends',
    ]);
  });

  test('a case handing its context to a same-file helper keeps the helper checks', () => {
    expect(marksOf(output, 'helper.test.js'), output).toEqual([
      '✓ a helper check that holds', '✗ a helper check that fails',
    ]);
  });

  test('an IIFE case list declaring a function the file binds nowhere else converts, in order and passing', () => {
    expect(fs.readFileSync(path.join(dir, 'inner.test.js'), 'utf8'), said).not.toBe(hidden('label'));
    expect(marksOf(output, 'inner.test.js'), output).toEqual([
      '✓ the top-level function answers outer', '✓ reads gamma', '✓ reads alpha',
    ]);
  });
});

describe('the door a converted file names', () => {
  const inputs = {
    'package.json': JSON.stringify({ name: 'a-brand', private: true, workspaces: ['targets/*'] }),
    'targets/api/package.json': JSON.stringify({ name: 'api', dependencies: { '@omega.js/backend': '*' } }),
    'targets/api/test/notes.test.js': NOTES,
    'targets/app/package.json': JSON.stringify({ name: 'app', dependencies: { '@omega.js/backend': '*', '@omega.js/web': '*' } }),
    'targets/app/test/sums.test.js': GROUP,
    'test/e2e/flow.test.js': FLOW,
  };
  let first;
  let second;
  let afterFirst;
  let afterSecond;

  before(() => {
    const dir = world(inputs);
    first = convert(dir);
    afterFirst = snapshot(dir);
    second = convert(dir);
    afterSecond = snapshot(dir);
  });

  test('a suite under a target depending on one framework names that framework door', () => {
    expect(afterFirst['targets/api/test/notes.test.js'], first).not.toBe(NOTES);
    expect(doorsOf(afterFirst['targets/api/test/notes.test.js'])).toEqual(['@omega.js/backend/test']);
  });

  test('any other suite names devkit door', () => {
    expect(doorsOf(afterFirst['targets/app/test/sums.test.js']), first).toEqual(['@omega.js/devkit/test']);
    expect(doorsOf(afterFirst['test/e2e/flow.test.js']), first).toEqual(['@omega.js/devkit/test']);
  });

  test('a file already on a framework door is left unchanged and not listed', () => {
    expect(afterSecond['targets/api/test/notes.test.js']).toBe(afterFirst['targets/api/test/notes.test.js']);
    expect(linesNaming(second, 'notes.test.js'), second).toEqual([]);
  });
});

describe('what the converter leaves', () => {
  const inputs = {
    'group.test.js': GROUP,
    'flow.test.js': FLOW,
    'moved.test.js': MOVED,
    '_draft.test.js': GROUP,
    '_shared/kept.test.js': FLOW,
    'alias.test.js': ALIAS,
    'handed.test.js': HANDED,
    'sum-helper.js': "exports.checkSum = (expect, total) => { expect(total).toBe(3); };\n",
    'clash.test.js': CLASH,
    'hidden.test.js': hidden('helper'),
    'twins.test.js': TWINS,
    'hoisted.test.js': HOISTED,
    ...Object.fromEntries(Object.entries(LATER).map(([name, spec]) => [name, `${HEAD}\nmodule.exports = defineCases(${spec});\n`])),
  };
  let first;
  let afterFirst;
  let afterSecond;

  before(() => {
    const dir = world(inputs);
    first = convert(dir);
    afterFirst = snapshot(dir);
    convert(dir);
    afterSecond = snapshot(dir);
  });

  test('a file it cannot convert, a loop variable named state beside ctx.state, is listed and left byte for byte', () => {
    expect(afterFirst['group.test.js'], first).not.toBe(GROUP);
    expect(afterFirst['clash.test.js']).toBe(CLASH);
    expect(linesNaming(first, 'clash.test.js'), first).not.toHaveLength(0);
  });

  test('an IIFE case list declaring a function the file also binds above it is listed naming the function, and left byte for byte', () => {
    expect(afterFirst['hidden.test.js']).toBe(inputs['hidden.test.js']);
    expect(linesNaming(first, 'hidden.test.js').join('\n'), first).toMatch(/\bhelper\b/);
  });

  test('two IIFE case lists each declaring a function of one name are listed and left byte for byte', () => {
    expect(afterFirst['twins.test.js']).toBe(TWINS);
    expect(linesNaming(first, 'twins.test.js'), first).not.toHaveLength(0);
  });

  test('an IIFE case list declaring a var the file also binds above it is listed and left byte for byte', () => {
    expect(afterFirst['hoisted.test.js']).toBe(HOISTED);
    expect(linesNaming(first, 'hoisted.test.js'), first).not.toHaveLength(0);
  });

  test('a file passing the door expect beyond a same-file helper is listed and left byte for byte', () => {
    expect(afterFirst['alias.test.js']).toBe(ALIAS);
    expect(linesNaming(first, 'alias.test.js'), first).not.toHaveLength(0);
    expect(afterFirst['handed.test.js']).toBe(HANDED);
    expect(linesNaming(first, 'handed.test.js'), first).not.toHaveLength(0);
  });

  test('a file using layer, auth, view, context or secondLaunch is listed, its reason naming a later stage', () => {
    for (const name of Object.keys(LATER)) {
      expect(afterFirst[name], name).toBe(inputs[name]);
      expect(linesNaming(first, name).join('\n'), `${name} in\n${first}`).toMatch(/later stage/i);
    }
  });

  test('a second run changes nothing', () => {
    expect(afterFirst['flow.test.js'], first).not.toBe(FLOW);
    expect(afterSecond).toEqual(afterFirst);
  });

  test('a file or folder whose name starts with _ is not touched', () => {
    expect(afterFirst['_draft.test.js']).toBe(GROUP);
    expect(afterFirst['_shared/kept.test.js']).toBe(FLOW);
    expect(linesNaming(first, '_draft'), first).toEqual([]);
    expect(linesNaming(first, '_shared'), first).toEqual([]);
  });

  test('a file already in the new shape is left unchanged and not listed', () => {
    expect(afterFirst['moved.test.js']).toBe(MOVED);
    expect(linesNaming(first, 'moved.test.js'), first).toEqual([]);
  });
});
