/**
 * convert-suites: `node scripts/convert-suites.js <folder>` rewrites every
 * `defineCases` suite under the folder, in place, to the kit's shape: `describe`
 * and `test` from the suite's door, each case's context turned into what it now
 * imports or holds, each `expect` check its `node:assert/strict` call. A
 * new-shape file taking `expect` from a door gets the checks pass alone. A file
 * it cannot convert safely is left byte for byte and listed with the reason.
 * Prints `converted <path> (<n> cases)` or `left <path>:<line> <why>` per file,
 * and `note <path>:<line> <what>` to check.
 */
const fs = require('node:fs');
const path = require('node:path');
const acorn = require('acorn');
const {
  Left, requires, walk, finds, parentMap, isFunction, patternNames, topBindings, topFunction, rebinds, refsOf, liftedNames, shadowAt,
} = require('./convert-suites-ast.js');
const {
  doorFor, stageFor, backendOnly, LATER_KEYS, HELPERS, FRAMEWORK_DOORS, BACKEND_DOOR, EMULATOR, DEFINE_CASES,
} = require('./convert-suites-doors.js');
const {
  mapChecks, convertDoorChecks, strictAssert, expectRequires, strayExpectRequire, moduleRefs, par, GONE,
} = require('./convert-suites-checks.js');
const {
  personaOf, checkHttp, emulatorLines, openOnEmulator, unwrapScratchHome,
} = require('./convert-suites-emulator.js');
const { editor } = require('./convert-suites-editor.js');

const isDefineCases = (spec) => DEFINE_CASES.test(spec);
// The old shape's require: devkit's define-cases module, or a framework door.
const isOldImport = (spec) => isDefineCases(spec) || FRAMEWORK_DOORS.includes(spec);
const IMPORT_ORDER = ['describe', 'test', 'before', 'after', 'emulator', 'assertSuccess', 'assertError', 'SPAWN_DEADLINE', 'steps'];
// A `timeout` key is read and dropped: a converted case or hook takes the kit's own case deadline.
const SPEC_KEYS = ['type', 'description', 'tests', 'setup', 'cleanup', 'timeout', 'skip', 'stopOnFailure', 'run', 'auth'];
const CASE_KEYS = ['name', 'run', 'skip', 'timeout', 'auth'];

/** One file's text in the new shape and its case count; null when it is neither a `defineCases` suite nor takes `expect` from a door. */
function convertText(text, file) {
  const comments = [];
  const ast = acorn.parse(text, { ecmaVersion: 'latest', sourceType: 'script', allowHashBang: true, locations: true, onComment: comments });
  // Old is what a file does, `defineCases`, never which door it imports: a new-shape file takes a framework door too.
  const old = finds(ast, (node) => (node.type === 'Identifier' && node.name === 'defineCases')
    || requires(node, isDefineCases));
  if (!old) return convertDoorChecks(text, ast, editor(text, ast));

  const door = doorFor(file);
  const uses = new Set();
  const removed = new Set();
  const { edits, indentAt, shiftText, render, edit, drop } = editor(text, ast);
  const replace = (node, words) => edits.push({ start: node.start, end: node.end, text: () => words });
  const commentsIn = (from, to, outside, indent) => comments
    .filter((c) => c.start >= from && c.end <= to && !outside.some((v) => c.start >= v.start && c.end <= v.end))
    .map((c) => shiftText(c.start, c.end, indent - indentAt(c.start)));

  // ---- the require line and the export ----
  const importDecl = ast.body.find((s) => s.type === 'VariableDeclaration' && s.declarations.length === 1 && requires(s.declarations[0].init, isOldImport));
  if (!importDecl) throw new Left('no `require` of defineCases to replace', ast);
  const importId = importDecl.declarations[0].id;
  const kept = [];
  let binding = importId.type === 'Identifier' ? importId.name : null;
  for (const p of importId.type === 'ObjectPattern' ? importId.properties : []) {
    if (p.type !== 'Property' || p.computed || p.value.type !== 'Identifier') throw new Left('a door import this converter cannot read', p);
    if (p.key.name === 'defineCases') binding = p.value.name;
    else if (p.shorthand) kept.push(p.key.name);
    else throw new Left(`renames ${p.key.name} from its door`, p);
  }
  patternNames(importId).forEach((id) => removed.add(id));
  const exportStmt = ast.body.find((s) => s.type === 'ExpressionStatement' && s.expression.type === 'AssignmentExpression'
    && text.slice(s.expression.left.start, s.expression.left.end) === 'module.exports'
    && s.expression.right.type === 'CallExpression' && s.expression.right.callee.name === binding);
  if (!binding || !exportStmt) throw new Left('no `module.exports = defineCases(...)` to rewrite', importDecl);
  const exportCall = exportStmt.expression.right;

  walk(ast, (node, parents) => {
    const parent = parents[parents.length - 1];
    if (node.type === 'Identifier' && node.name === binding && !removed.has(node) && node !== exportCall.callee
      && !(parent.type === 'MemberExpression' && parent.property === node && !parent.computed)
      && !(parent.type === 'Property' && parent.key === node && !parent.computed)) {
      throw new Left('names defineCases outside its export', node);
    }
  });
  const scratch = exportCall.arguments.length === 1
    && unwrapScratchHome({ ast, call: exportCall.arguments[0], defineCasesFrom: String(importDecl.declarations[0].init.arguments[0].value) });
  if (scratch) {
    removed.add(scratch.id);
    replace(scratch.decl, scratch.line);
  }
  const spec = scratch ? scratch.spec : exportCall.arguments[0];
  if (exportCall.arguments.length !== 1 || !/^(Object|Array)Expression$/.test(spec.type)) throw new Left('a spec that is not written in place', exportStmt);

  // ---- a case or hook function: its context turned into imports, `t` and the file's own `state` ----
  const flags = { state: false, step: false, wait: false };
  const converted = [];
  const doorExpects = [];
  const notes = [];

  // Each name the converted text writes inside the file, with where: no scope around that spot may bind it.
  const sites = [];
  const wrote = (name, node) => sites.push({ name, node });

  // `after` functions a converted function or helper registers, a repeat (a loop, a callback) counting two.
  const afterCounts = new Map();
  const inLoop = (parents) => parents.some((p) => /^(For|ForIn|ForOf|While|DoWhile)Statement$/.test(p.type));
  // A method that now awaits emulator(): fnText writes its async word.
  const madeAsync = new Set();
  // `persona` signs in the `http` it reads; `method` is whether it is written as a method.
  function convertFunction(fn, kind, { persona, method }) {
    if (!isFunction(fn) || fn.generator || fn.params.length > 1) throw new Left(`a ${kind} that is not a plain function of its context`, fn);
    const param = fn.params[0];
    converted.push(fn);
    if (!param) return;
    removed.add(param);
    patternNames(param).forEach((id) => removed.add(id));
    const tSites = [];
    const helperReads = [];
    let afters = 0;
    // The context's own `expect` as a callee: `ctx.expect`, or a destructured `expect`.
    const isExpect = (n) => (param.type === 'Identifier'
      ? n.type === 'MemberExpression' && !n.computed && n.object.type === 'Identifier' && n.object.name === param.name && n.property.name === 'expect'
      : n.type === 'Identifier' && n.name === 'expect' && patternNames(param).some((id) => id.name === 'expect'));

    // `target` reads the context's `name` (`ctx.name`, or a destructured `name`); `parents` are its ancestors.
    const mapped = (name, target, parents, nested) => {
      const parent = parents[parents.length - 1];
      if (name === 'expect') {
        doorExpects.push(target);
      } else if (name === 'state') {
        flags.state = true;
        wrote('state', target);
        if (target.type === 'MemberExpression') replace(target, 'state');
      } else if (name === 'after') {
        if (kind !== 'case') throw new Left(`calls after in a suite ${kind}`, target);
        if (parent.type !== 'CallExpression' || parent.callee !== target) throw new Left('hands after on uncalled, where t.after would lose its test', target);
        tSites.push(target);
        afters += nested || inLoop(parents) ? 2 : 1;
        replace(target, 't.after');
      } else if (name === 'skip') {
        const holder = parents[parents.length - 2];
        if (kind !== 'case') throw new Left(`calls skip in a suite ${kind}`, target);
        if (nested || parent.type !== 'CallExpression' || parent.callee !== target) throw new Left('calls skip where t.skip would not end the case', target);
        tSites.push(target);
        if (holder.type === 'ExpressionStatement' && holder.start === target.start) replace(target, 'return t.skip');
        else if (holder.type === 'ReturnStatement' || holder === fn) replace(target, 't.skip');
        else throw new Left('calls skip where t.skip would not end the case', target);
      } else if (name === 'waitFor') {
        if (kind !== 'case') throw new Left(`waits in a suite ${kind}, where Node's before and after have no t.waitFor`, target);
        tSites.push(target);
        mapWaitFor(target, parents, isExpect);
      } else if (EMULATOR.includes(name) && door === BACKEND_DOOR) {
        helperReads.push({ name, target, parents });
      } else if (name in HELPERS) {
        throw new Left(`reads ${name}, whose door comes in ${stageFor(name, door, HELPERS)}`, target);
      } else if (EMULATOR.includes(name)) {
        throw new Left(backendOnly(`reads ${name}`), target);
      } else if (name in LATER_KEYS && stageFor(name, door, LATER_KEYS)) {
        throw new Left(`reads ${name}, whose door comes in ${stageFor(name, door, LATER_KEYS)}`, target);
      } else {
        throw new Left(`reads ${name} from its context, which has no mapped form`, target);
      }
    };

    if (param.type === 'Identifier') {
      for (const ref of refsOf(fn, param.name)) {
        const parent = ref.parents[ref.parents.length - 1];
        const helper = kind === 'case' && handedToHelper(ref.node, parent);
        if (helper) {
          tSites.push(ref.node);
          afters += (afterCounts.get(helper) || 0) * (ref.nested || inLoop(ref.parents) ? 2 : 1);
          replace(ref.node, 't');
          continue;
        }
        if (parent.type !== 'MemberExpression' || parent.object !== ref.node || parent.computed) throw new Left(`hands its ${param.name} on whole`, ref.node);
        mapped(parent.property.name, parent, ref.parents.slice(0, -1), ref.nested);
      }
    } else if (param.type === 'ObjectPattern') {
      for (const p of param.properties) {
        if (p.type !== 'Property' || !p.shorthand || p.value.type !== 'Identifier') throw new Left('destructures its context in a form this converter cannot read', p);
        const name = p.key.name;
        if (['after', 'skip', 'waitFor', 'expect', 'state'].includes(name)) {
          for (const ref of refsOf(fn, name)) mapped(name, ref.node, ref.parents, ref.nested);
        } else {
          mapped(name, p, [], false);
        }
      }
    } else {
      throw new Left('a context parameter this converter cannot read', param);
    }
    if (helperReads.length > 0) emulatorReads(fn, param, helperReads, { persona, method });

    // `t` must reach each place it is written: no free `t` in the body, and no nested scope of its own around one.
    const shadows = [];
    walk(fn.body, (node) => {
      if (node !== fn.body && rebinds(node, 't')) shadows.push(node);
    });
    if (tSites.length > 0 && (refsOf(fn, 't').length > 0 || tSites.some((site) => shadows.some((s) => site.start >= s.start && site.end <= s.end)))) {
      throw new Left('needs t where the case names its own t', fn);
    }
    if (afters >= 2) notes.push(new Left('a case that registers two or more after functions, which Node runs in the order registered (the old runner ran the newest first): check the order', fn));
    const parens = text.slice(fn.start, param.start).includes('(');
    const words = tSites.length > 0 ? 't' : '';
    edits.push({ start: param.start, end: param.end, text: () => (parens ? words : `(${words})`) });
  }

  // A function's reads of the emulator's helpers, each now a name its body binds first from emulator():
  // that name must reach each read, and no read outside the context may already mean another.
  function emulatorReads(fn, param, reads, { persona, method }) {
    const names = [...new Set(reads.map((r) => r.name))];
    const member = param.type === 'Identifier';
    for (const name of names) {
      wrote(name, fn.body);
      if (member && name !== param.name && refsOf(fn, name).length > 0) throw new Left(`reads ${name} from its context and from outside it, which emulator()'s ${name} would hide`, fn);
    }
    const around = ({ node, target, parents }) => ({ node: node || target, parent: parents[parents.length - 1], grand: parents[parents.length - 2] });
    if (names.includes('http')) checkHttp((member ? reads.filter((r) => r.name === 'http') : refsOf(fn, 'http')).map(around), persona);
    for (const { name, target } of member ? reads : []) {
      wrote(name, target);
      replace(target, name);
    }
    if (method) madeAsync.add(fn);
    uses.add('emulator');
    wrote('emulator', fn.body);
    openOnEmulator({
      fn, method, lines: emulatorLines(names, persona), text, edits, indentAt,
    });
  }

  // A case's context handed to a module-scope helper, which now gets the case's `t`: its own
  // `<param>.expect` reads become Node's checks, its `<param>.after(...)` calls stay as Node's.
  const helpersDone = new Set();
  function handedToHelper(node, call) {
    if (call.type !== 'CallExpression' || call.callee.type !== 'Identifier' || !call.arguments.includes(node)) return null;
    const helper = topFunction(ast, call.callee.name);
    const param = helper && helper.params[call.arguments.indexOf(node)];
    if (!param || param.type !== 'Identifier') return null;
    const key = `${helper.start}:${param.name}`;
    if (helpersDone.has(key)) return helper;
    helpersDone.add(key);
    // The parameter now holds Node's `t`, so it takes that name unless the helper names a `t` of its own.
    const named = param.name === 't' || finds(helper.body, (n) => n.type === 'Identifier' && n.name === 't') ? null : [param];
    for (const ref of refsOf(helper, param.name)) {
      const parent = ref.parents[ref.parents.length - 1];
      const inner = handedToHelper(ref.node, parent);
      if (named && !(parent.type === 'MemberExpression' && parent.property.name === 'expect')) named.push(ref.node);
      if (inner) {
        afterCounts.set(helper, (afterCounts.get(helper) || 0) + (afterCounts.get(inner) || 0));
        continue;
      }
      const name = parent.type === 'MemberExpression' && parent.object === ref.node && !parent.computed ? parent.property.name : null;
      const called = name === 'after' && ref.parents[ref.parents.length - 2].type === 'CallExpression';
      if (name === 'expect') {
        doorExpects.push(parent);
      } else if (called) {
        afterCounts.set(helper, (afterCounts.get(helper) || 0) + (ref.nested || inLoop(ref.parents) ? 2 : 1));
      } else {
        throw new Left(`hands its context to ${call.callee.name}, which reads ${name || 'it whole'}`, ref.node);
      }
    }
    for (const n of named || []) replace(n, 't');
    converted.push(helper);
    return helper;
  }

  // `await <waitFor>(check, ms?, interval?)` as a statement, or its answer checked truthy: the case's own
  // `t.waitFor` on a check whose every answer asserts. Both look again on a throw and reject on a timeout.
  const waitDone = new Set();
  const booleanish = (n) => /^(Identifier|MemberExpression|Literal)$/.test(n.type) || (n.type === 'UnaryExpression' && n.operator === '!')
    || (n.type === 'BinaryExpression' && /^([<>]=?|[!=]==?|in|instanceof)$/.test(n.operator))
    || (n.type === 'LogicalExpression' && booleanish(n.left) && booleanish(n.right));
  function mapWaitFor(target, parents, isExpect) {
    const [stmt, matcherCall, member, expectCall, wait, call] = [null, null, null, null, ...parents].slice(-6);
    const [check, ms, interval, extra] = call.type === 'CallExpression' && call.callee === target ? call.arguments : [];
    const fnCheck = check && /^(ArrowFunction|Function)Expression$/.test(check.type) && !check.generator && check.params.length === 0 ? check : null;
    // A block's answers are its returns, the last statement one of them, so no path ends without answering;
    // a `try` in it could catch the assert a return became, so a block holding one is no form.
    const returns = [];
    let caught = false;
    if (fnCheck && !fnCheck.expression) {
      walk(fnCheck.body, (n) => {
        if (n.type === 'ReturnStatement') returns.push(n);
        if (n.type === 'TryStatement') caught = true;
        return !isFunction(n);
      });
    }
    const block = fnCheck && !fnCheck.expression ? fnCheck.body.body : [];
    const lastReturn = block[block.length - 1];
    const answers = !fnCheck ? [] : fnCheck.expression ? [fnCheck.body] : returns.map((r) => r.argument);
    const body = fnCheck && !caught && (fnCheck.expression || (lastReturn && lastReturn.type === 'ReturnStatement' && answers.every(Boolean))) ? fnCheck : null;
    // Only `.toBeTruthy()`: the old waitFor answered its first truthy value, which `.toBe(true)` failed unless it was `true`.
    const truthy = matcherCall && matcherCall.type === 'CallExpression' && member.type === 'MemberExpression' && matcherCall.callee === member && !member.computed
      && member.property.name === 'toBeTruthy' && matcherCall.arguments.length === 0;
    const checked = truthy && expectCall.type === 'CallExpression' && member.object === expectCall && isExpect(expectCall.callee)
      && expectCall.arguments[0] === wait && expectCall.arguments.length <= 2 && stmt.type === 'ExpressionStatement';
    const statement = parents[parents.length - 3];
    if (!body || extra || (ms && /^(ObjectExpression|SpreadElement)$/.test(ms.type)) || (interval && interval.type === 'SpreadElement')
      || wait.type !== 'AwaitExpression' || !(checked || statement.type === 'ExpressionStatement')) {
      throw new Left('uses waitFor in a form t.waitFor does not answer the same way (its value read or checked other than truthy, '
        + 'a named or parameterized check, a block holding a try or not ending on its answer)', target);
    }
    const whole = checked ? matcherCall : wait;
    const message = checked ? expectCall.arguments[1] : null;
    if (checked) waitDone.add(expectCall.callee);
    // An answer that may be a promise is awaited, as the old waitFor awaited it.
    const awaits = (n) => !booleanish(n);
    const asserted = (n, s) => `assert.ok(${[awaits(n) ? `await ${par(n, s)}` : s(n), ...(message ? [s(message)] : [])].join(', ')})`;
    const asyncWord = !body.async && answers.some(awaits) ? 'async ' : '';
    for (const r of returns) edit(r, (s) => (r === lastReturn ? `${asserted(r.argument, s)};` : `return ${asserted(r.argument, s)};`));
    flags.wait = true;
    wrote('assert', whole);
    if (!ms) {
      uses.add('SPAWN_DEADLINE');
      wrote('SPAWN_DEADLINE', whole);
    }
    edit(whole, (s) => {
      const condition = body.expression ? `${body.async ? 'async ' : asyncWord}() => ${asserted(body.body, s)}` : `${asyncWord}${s(body)}`;
      const options = [`timeout: ${ms ? s(ms) : 'SPAWN_DEADLINE'}`, ...(interval ? [`interval: ${s(interval)}`] : [])].join(', ');
      return `await t.waitFor(${condition}, { ${options} })`;
    });
  }

  // A function's text in a case's slot: a method becomes an arrow, or a function when it reads `this`.
  const fnText = (prop, shift) => {
    const fn = prop.value;
    if (!prop.method) return render(fn.start, fn.end, shift);
    const async = fn.async || madeAsync.has(fn) ? 'async ' : '';
    if (finds(fn.body, (n) => n.type === 'ThisExpression' || (n.type === 'Identifier' && n.name === 'arguments'))) return `${async}function ${render(fn.start, fn.end, shift)}`;
    return `${async}${render(fn.start, fn.body.start, shift)}=> ${render(fn.body.start, fn.body.end, shift)}`;
  };

  // A `skip` value as Node reads it: false or the reason, never another falsy value.
  const skipText = (node, shift) => {
    const boolean = (n) => (n.type === 'UnaryExpression' && n.operator === '!') || (n.type === 'BinaryExpression' && /^([<>]=?|[!=]==?|in|instanceof)$/.test(n.operator));
    const plain = (n) => (n.type === 'Literal' && ['string', 'boolean'].includes(typeof n.value)) || n.type === 'TemplateLiteral' || boolean(n)
      || (n.type === 'ConditionalExpression' && plain(n.consequent) && plain(n.alternate))
      || (n.type === 'LogicalExpression' && n.operator === '&&' && boolean(n.left) && plain(n.right));
    const source = render(node.start, node.end, shift);
    if (plain(node)) return source;
    return /^(Identifier|MemberExpression|CallExpression)$/.test(node.type) ? `${source} || false` : `(${source}) || false`;
  };

  const keysOf = (obj, allowed, what) => {
    const out = {};
    for (const p of obj.properties) {
      if (p.type !== 'Property' || p.computed) throw new Left(`a ${what} key this converter cannot read`, p);
      const key = p.key.name || p.key.value;
      if (what === 'case' && key === 'cleanup') throw new Left('a case-level cleanup, which ran only after a pass: no mapped form', p);
      if (key === 'auth' && door !== BACKEND_DOOR) throw new Left(backendOnly('uses auth'), p);
      const later = key in LATER_KEYS && stageFor(key, door, LATER_KEYS);
      if (later) throw new Left(`uses ${key}, whose door comes in ${later}`, p);
      if (!allowed.includes(key)) throw new Left(`a ${what} key ${key} with no mapped form`, p);
      out[key] = p;
    }
    return out;
  };

  // ---- the spec ----
  const props = spec.type === 'ObjectExpression' ? keysOf(spec, SPEC_KEYS, 'spec') : {};
  const typeValue = props.type && props.type.value.value;
  if (props.type && !['suite', 'group'].includes(typeValue)) throw new Left('a spec type this converter cannot read', props.type);
  if (props.stopOnFailure && typeof props.stopOnFailure.value.value !== 'boolean') throw new Left('a stopOnFailure that is not a literal', props.stopOnFailure);
  const standalone = spec.type === 'ObjectExpression' && !props.tests;
  if (standalone && !props.run) throw new Left('a standalone spec with no run', spec);
  const tests = spec.type === 'ArrayExpression' ? spec : props.tests && props.tests.value;
  if (tests && tests.type !== 'ArrayExpression') throw new Left('builds its case list in code', tests);
  const suiteType = spec.type === 'ArrayExpression' ? 'group' : (typeValue || 'suite');
  flags.step = !standalone && suiteType === 'suite' && !(props.stopOnFailure && props.stopOnFailure.value.value === false);

  // ---- one case as a `test(...)` call, its first line at column `indent` ----
  let caseCount = 0;
  function caseCall(obj, indent, own = keysOf(obj, CASE_KEYS, 'case'), nameNode = null) {
    if (!own.run) throw new Left('a case with no run', obj);
    convertFunction(own.run.value, 'case', { persona: personaOf(own.auth, props.auth), method: own.run.method });
    uses.add('test');
    caseCount += 1;
    const fallbackName = `'step-${caseCount}'`;
    const shiftOf = (p) => indent - indentAt(p.start);
    return () => {
      const name = nameNode ? render(nameNode.start, nameNode.end, 0)
        : own.name ? render(own.name.value.start, own.name.value.end, shiftOf(own.name)) : fallbackName;
      const opts = [];
      if (own.skip) opts.push(`skip: ${skipText(own.skip.value, shiftOf(own.skip))}`);
      const body = fnText(own.run, shiftOf(own.run));
      const lead = commentsIn(obj.start, obj.end, Object.values(own).map((p) => p.value), indent);
      const call = `test(${name}, ${opts.length > 0 ? `{ ${opts.join(', ')} }, ` : ''}${flags.step ? `step(${body})` : body});`;
      return [...lead, call].join(`\n${' '.repeat(indent)}`);
    };
  }

  // A case list an IIFE builds by pushing object literals: the IIFE's body as a block, each push a `test(...)`.
  const iifeBodies = [];
  function loopBlock(spread, indent) {
    const call = spread.argument;
    const fn = call.type === 'CallExpression' ? call.callee : null;
    const body = fn && isFunction(fn) && fn.body.type === 'BlockStatement' ? fn.body.body : [];
    const [first, last] = [body[0], body[body.length - 1]];
    const decl = first && first.type === 'VariableDeclaration' && first.declarations.length === 1 ? first.declarations[0] : null;
    const list = decl && decl.id.type === 'Identifier' && decl.init && decl.init.type === 'ArrayExpression' && decl.init.elements.length === 0 ? decl.id.name : null;
    if (!list || fn.params.length > 0 || call.arguments.length > 0 || body.length < 3 || last.type !== 'ReturnStatement' || !last.argument || last.argument.name !== list) {
      throw new Left('builds its case list in code, in a form this converter cannot read', spread);
    }
    // A body that declares at its own level keeps a block, so its names stay its own.
    const scoped = body.slice(1, -1).some((s) => (s.type === 'VariableDeclaration' && s.kind !== 'var') || /^(Function|Class)Declaration$/.test(s.type));
    iifeBodies.push(body.slice(1, -1));
    const shift = indent + (scoped ? 2 : 0) - indentAt(body[1].start);
    for (const ref of refsOf(fn, list)) {
      if (ref.node === last.argument) continue;
      const [stmt, push, member] = ref.parents.slice(-3);
      if (ref.nested || member.type !== 'MemberExpression' || member.property.name !== 'push' || push.type !== 'CallExpression'
        || stmt.type !== 'ExpressionStatement' || push.arguments.length !== 1 || push.arguments[0].type !== 'ObjectExpression') {
        throw new Left('builds its case list in code, in a form this converter cannot read', ref.node);
      }
      const make = caseCall(push.arguments[0], indentAt(stmt.start) + shift);
      wrote('test', stmt);
      if (flags.step) wrote('step', stmt);
      edits.push({ start: stmt.start, end: stmt.end, text: () => make() });
    }
    const statements = () => render(body[1].start, body[body.length - 2].end, shift);
    return scoped ? () => `{\n${' '.repeat(indent + 2)}${statements()}\n${' '.repeat(indent)}}` : statements;
  }

  // ---- the pieces: hooks, then the cases in order ----
  const indent = standalone ? 0 : 2;
  const pad = ' '.repeat(indent);
  const specComments = spec.type === 'ObjectExpression' ? commentsIn(spec.start, spec.end, Object.values(props).map((p) => p.value), indent) : [];
  const hooks = [];
  for (const [key, word] of [['setup', 'before'], ['cleanup', 'after']]) {
    const p = props[key];
    if (!p) continue;
    convertFunction(p.value, key, { persona: personaOf(props.auth), method: p.method });
    uses.add(word);
    hooks.push(() => `${pad}${word}(${fnText(p, indent - indentAt(p.start))});`);
  }
  const pieces = [];
  if (standalone) {
    const own = Object.fromEntries(['run', 'skip', 'timeout'].filter((key) => props[key]).map((key) => [key, props[key]]));
    pieces.push({ lead: [], make: caseCall(spec, 0, own, props.description && props.description.value) });
  } else {
    uses.add('describe');
    let from = tests.start + 1;
    for (const element of tests.elements) {
      const lead = commentsIn(from, element.start, [], indent).map((c) => pad + c);
      if (element.type === 'ObjectExpression') pieces.push({ lead, make: caseCall(element, indent) });
      else if (element.type === 'SpreadElement') pieces.push({ lead, make: loopBlock(element, indent) });
      else throw new Left('builds its case list in code', element);
      from = element.end;
    }
    pieces.push({ lead: commentsIn(from, tests.end, [], indent).map((c) => pad + c), make: null });
  }
  if (flags.step) uses.add('steps');

  // ---- the checks: each `expect` call its `node:assert/strict` call, a door's or devkit's `expect` the module reads among them ----
  const parentOf = parentMap(ast);
  if (kept.includes('expect')) doorExpects.push(...moduleRefs(ast, 'expect', importDecl));
  const strayExpect = strayExpectRequire(ast);
  if (strayExpect) throw new Left('requires devkit expect in a form whose checks this converter cannot follow', strayExpect);
  for (const s of expectRequires(ast)) {
    doorExpects.push(...moduleRefs(ast, s.declarations[0].id.name, s));
    removed.add(s.declarations[0].id);
    drop(s, '');
  }
  const leave = (why, node) => {
    throw new Left(why, node);
  };
  const reads = mapChecks({
    text, ast, parentOf, callees: doorExpects, skip: removed, done: waitDone, edit, hand: leave, note: (why, node) => notes.push(new Left(why, node)),
  });
  reads.forEach((name) => name !== 'assert' && uses.add(name));
  const assertUsed = reads.has('assert') || flags.wait;
  const assertLine = strictAssert({
    ast, parentOf, used: assertUsed, edit, note: (why, node) => notes.push(new Left(why, node)),
  });

  // ---- names the converted file reads, which nothing in reach of where it reads them may bind ----
  // Every name binds at the module scope, and each spot inside the file that writes one has no scope rebinding it.
  const top = topBindings(ast).filter((id) => !removed.has(id));
  const wanted = [...IMPORT_ORDER.filter((name) => uses.has(name)), ...kept.filter((name) => !uses.has(name) && !GONE.includes(name))];
  const outer = new Set([...top.map((id) => id.name), ...(assertUsed ? ['assert'] : [])]);
  for (const name of [...wanted, ...(flags.state ? ['state'] : []), ...(flags.step ? ['step'] : [])]) {
    outer.add(name);
    const clash = top.find((id) => id.name === name);
    if (clash) throw new Left(`binds its own ${name}, a name the converted file needs`, clash);
  }
  for (const { name, node } of sites) {
    const clash = shadowAt(ast, parentOf, name, node, removed);
    if (clash) throw new Left(`binds its own ${name} where the converted file writes it`, clash);
  }
  // A former IIFE body's `var` and plain function bind in the describe callback, where the IIFE kept them private.
  const lifted = new Map();
  for (const statements of iifeBodies) {
    for (const { id, kind } of liftedNames(statements)) {
      if (outer.has(id.name)) throw new Left(`declares ${kind} ${id.name} in a case-list IIFE, whose block would hide the ${id.name} bound outside it`, id);
      if (lifted.has(id.name) && lifted.get(id.name) !== statements) throw new Left(`declares ${kind} ${id.name} in two case-list IIFEs, whose blocks would share one ${id.name}`, id);
      lifted.set(id.name, statements);
    }
  }

  edits.push({ start: importDecl.start, end: importDecl.end, text: () => `${assertLine}const { ${wanted.join(', ')} } = require('${door}');` });
  edits.push({
    start: exportStmt.start,
    end: exportStmt.end,
    text: () => {
      const state = flags.state ? [`${pad}const state = {};`] : [];
      if (standalone) return [...state, ...pieces[0].lead, pieces[0].make()].join('\n');
      const name = props.description ? render(props.description.value.start, props.description.value.end, 0) : `'${path.basename(file, '.test.js')}'`;
      const opts = props.skip ? `{ skip: ${skipText(props.skip.value, 0)} }, ` : '';
      const head = [...specComments.map((c) => pad + c), ...state, ...(flags.step ? [`${pad}const step = steps();`] : []), ...hooks.map((make) => make())];
      const blocks = pieces.filter((p) => p.make).map((p) => [...p.lead, pad + p.make()].join('\n'));
      const sections = [head.join('\n'), blocks.join('\n\n'), pieces[pieces.length - 1].lead.join('\n')].filter(Boolean);
      return `describe(${name}, ${opts}() => {\n${sections.join('\n\n')}\n});`;
    },
  });
  return { text: render(0, text.length, 0), cases: caseCount, notes };
}

/** Every `*.test.js` under `dir` (or `dir` itself), sorted, past `_` and `.` names and `node_modules`. */
function suiteFiles(dir) {
  if (fs.statSync(dir).isFile()) return [dir];
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter((entry) => !entry.name.startsWith('_') && !entry.name.startsWith('.') && entry.name !== 'node_modules')
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) return suiteFiles(full);
      return entry.isFile() && entry.name.endsWith('.test.js') ? [full] : [];
    });
}

/** Convert every suite under `folder`; returns the lines to print, one per converted or left file. */
function convertFolder(folder, { cwd = process.cwd() } = {}) {
  const lines = [];
  for (const file of suiteFiles(path.resolve(cwd, folder))) {
    const rel = path.relative(cwd, file).split(path.sep).join('/');
    try {
      const result = convertText(fs.readFileSync(file, 'utf8'), file);
      if (!result) continue;
      fs.writeFileSync(file, result.text);
      lines.push(`converted ${rel} (${result.cases} case${result.cases === 1 ? '' : 's'})`);
      for (const note of [...result.notes].sort((a, b) => a.line - b.line)) lines.push(`note ${rel}:${note.line} ${note.message}`);
    } catch (error) {
      if (error instanceof Left) lines.push(`left ${rel}:${error.line} ${error.message}`);
      else if (error instanceof SyntaxError) lines.push(`left ${rel}:${error.loc ? error.loc.line : 1} does not parse: ${error.message}`);
      else throw error;
    }
  }
  return lines;
}

function main(args) {
  if (args.length !== 1) {
    console.error('usage: node scripts/convert-suites.js <folder>');
    process.exitCode = 2;
    return;
  }
  if (!fs.existsSync(path.resolve(args[0]))) {
    console.error(`No folder ${args[0]}`);
    process.exitCode = 1;
    return;
  }
  for (const line of convertFolder(args[0])) console.log(line);
}

if (require.main === module) main(process.argv.slice(2));

module.exports = { convertText, convertFolder, doorFor };
