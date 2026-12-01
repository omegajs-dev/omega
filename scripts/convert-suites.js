/**
 * convert-suites: `node scripts/convert-suites.js <folder>` rewrites every
 * `defineCases` suite under the folder, in place, to the kit's shape: `describe`
 * and `test` from the suite's door, each case's context turned into what it now
 * imports or holds. Only the checks the kit reads differently change form. A file
 * it cannot convert safely is left byte for byte and listed with the reason; a
 * file already in the new shape is neither. Prints `converted <path> (<n> cases)`
 * or `left <path>:<line> <why>` per file, and `note <path>:<line> <what>` to check.
 */
const fs = require('node:fs');
const path = require('node:path');
const acorn = require('acorn');
const {
  walk, finds, parentMap, isFunction, patternNames, topBindings, topFunction, bindings, rebinds, refsOf, liftedNames, shadowAt, cannotThrow, plainThrowMatcher,
} = require('./convert-suites-ast.js');
const { doorFor, stageFor, LATER_KEYS, HELPERS } = require('./convert-suites-doors.js');

const DEFINE_CASES = /(^|\/)define-cases(\.js)?$/;
const OLD_IMPORT = /(^|\/)define-cases(\.js)?$|^@omega\.js\/(web|backend|desktop|extension)\/test$/;
const IMPORT_ORDER = ['describe', 'test', 'before', 'after', 'expect', 'until', 'steps'];
const SPEC_KEYS = ['type', 'description', 'tests', 'setup', 'cleanup', 'timeout', 'skip', 'stopOnFailure', 'run'];
const CASE_KEYS = ['name', 'run', 'skip', 'timeout'];

// waitFor's own default bound, kept when a call states none: until's is longer.
const WAIT_FOR_DEFAULT = '5000';

/** A file the converter leaves for a hand: `why`, at the line of `node`. */
class Left extends Error {
  constructor(why, node) {
    super(why);
    this.line = node && node.loc ? node.loc.start.line : 1;
  }
}

/** One file's text in the new shape and its case count; null when it is not a `defineCases` suite. */
function convertText(text, file) {
  const comments = [];
  const ast = acorn.parse(text, { ecmaVersion: 'latest', sourceType: 'script', allowHashBang: true, locations: true, onComment: comments });
  // Old is what a file does, `defineCases`, never which door it imports: a new-shape file takes a framework door too.
  const old = finds(ast, (node) => (node.type === 'Identifier' && node.name === 'defineCases')
    || (node.type === 'CallExpression' && node.callee.name === 'require' && node.arguments[0] && DEFINE_CASES.test(String(node.arguments[0].value))));
  if (!old) return null;

  const door = doorFor(file);
  const edits = [];
  const uses = new Set();
  const removed = new Set();
  const quasis = [];
  walk(ast, (node) => {
    if (node.type === 'TemplateElement') quasis.push(node);
  });

  // ---- text: a range rendered with the edits inside it, each line start shifted by `shift` spaces ----
  const indentAt = (pos) => text.slice(text.lastIndexOf('\n', pos - 1) + 1).match(/^ */)[0].length;
  const shiftText = (from, to, shift) => {
    let out = '';
    for (let i = from; i < to; i++) {
      out += text[i];
      if (text[i] !== '\n' || i + 1 >= to || shift === 0 || quasis.some((q) => q.start <= i && i < q.end)) continue;
      if (shift > 0 && text[i + 1] !== '\n') out += ' '.repeat(shift);
      for (let n = 0; shift < 0 && n < -shift && i + 1 < to && text[i + 1] === ' '; n++) i++;
    }
    return out;
  };
  const render = (from, to, shift) => {
    const inside = edits.filter((e) => e.start >= from && e.end <= to).sort((a, b) => a.start - b.start || b.end - a.end);
    let out = '';
    let pos = from;
    for (const edit of inside) {
      if (edit.start < pos) continue;
      out += shiftText(pos, edit.start, shift) + edit.text(shift);
      pos = edit.end;
    }
    return out + shiftText(pos, to, shift);
  };
  const replace = (node, words) => edits.push({ start: node.start, end: node.end, text: () => words });
  const commentsIn = (from, to, outside, indent) => comments
    .filter((c) => c.start >= from && c.end <= to && !outside.some((v) => c.start >= v.start && c.end <= v.end))
    .map((c) => shiftText(c.start, c.end, indent - indentAt(c.start)));

  // ---- the require line and the export ----
  const isOldRequire = (init) => init && init.type === 'CallExpression' && init.callee.name === 'require' && OLD_IMPORT.test(String((init.arguments[0] || {}).value));
  const importDecl = ast.body.find((s) => s.type === 'VariableDeclaration' && s.declarations.length === 1 && isOldRequire(s.declarations[0].init));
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

  // A file whose module scope binds an `expect` of its own (one it tests) reads the door's as `check`, or
  // `kitExpect` where the file binds a `check` too.
  const bound = new Set(bindings(ast).filter((id) => !removed.has(id)).map((id) => id.name));
  const expectAs = !topBindings(ast).some((id) => id.name === 'expect' && !removed.has(id)) ? 'expect' : bound.has('check') ? 'kitExpect' : 'check';
  walk(ast, (node, parents) => {
    const parent = parents[parents.length - 1];
    if (node.type === 'Identifier' && node.name === binding && !removed.has(node) && node !== exportCall.callee
      && !(parent.type === 'MemberExpression' && parent.property === node && !parent.computed)
      && !(parent.type === 'Property' && parent.key === node && !parent.computed)) {
      throw new Left('names defineCases outside its export', node);
    }
  });
  const spec = exportCall.arguments[0];
  if (exportCall.arguments.length !== 1 || !/^(Object|Array)Expression$/.test(spec.type)) throw new Left('a spec that is not written in place', exportStmt);

  // ---- a case or hook function: its context turned into imports, `t` and the file's own `state` ----
  const flags = { state: false, step: false };
  const converted = [];
  const doorExpects = [];
  const notes = [];

  // Each name the converted text writes inside the file, with where: no scope around that spot may bind it.
  const sites = [];
  const wrote = (name, node) => sites.push({ name, node });

  // `after` functions a converted function or helper registers, a repeat (a loop, a callback) counting two.
  const afterCounts = new Map();
  const inLoop = (parents) => parents.some((p) => /^(For|ForIn|ForOf|While|DoWhile)Statement$/.test(p.type));
  function convertFunction(fn, kind) {
    if (!isFunction(fn) || fn.generator || fn.params.length > 1) throw new Left(`a ${kind} that is not a plain function of its context`, fn);
    const param = fn.params[0];
    converted.push(fn);
    if (!param) return;
    removed.add(param);
    patternNames(param).forEach((id) => removed.add(id));
    const tSites = [];
    let afters = 0;

    // `target` reads the context's `name` (`ctx.name`, or a destructured `name`); `parents` are its ancestors.
    const mapped = (name, target, parents, nested) => {
      const parent = parents[parents.length - 1];
      if (name === 'expect') {
        uses.add('expect');
        doorExpects.push(target);
        wrote(expectAs, target);
        if (target.type === 'MemberExpression' || expectAs !== 'expect') replace(target, expectAs);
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
        mapWaitFor(target, parents);
      } else if (name in HELPERS) {
        throw new Left(`reads ${name}, whose door comes in ${stageFor(name, door, HELPERS)}`, target);
      } else if (name in LATER_KEYS) {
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

  // A case's context handed to a module-scope helper, which now gets the case's `t`: its own
  // `<param>.expect` reads become the door's, its `<param>.after(...)` calls stay as Node's.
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
        uses.add('expect');
        doorExpects.push(parent);
        wrote(expectAs, parent);
        replace(parent, expectAs);
      } else if (called) {
        afterCounts.set(helper, (afterCounts.get(helper) || 0) + (ref.nested || inLoop(ref.parents) ? 2 : 1));
      } else {
        throw new Left(`hands its context to ${call.callee.name}, which reads ${name || 'it whole'}`, ref.node);
      }
    }
    for (const node of named || []) replace(node, 't');
    converted.push(helper);
    return helper;
  }

  // The door's `expect` handed to a module-scope helper: the reads of that helper's parameter (none when
  // already followed), else null.
  const expectHelpers = new Set();
  function handedExpect(node, call) {
    if (!call || call.type !== 'CallExpression' || call.callee.type !== 'Identifier' || !call.arguments.includes(node)) return null;
    const helper = topFunction(ast, call.callee.name);
    const param = helper && helper.params[call.arguments.indexOf(node)];
    if (!param || param.type !== 'Identifier') return null;
    if (expectHelpers.has(param)) return [];
    expectHelpers.add(param);
    return refsOf(helper, param.name).map((ref) => ref.node);
  }

  // `await <waitFor>(check, ms)` as a statement, its check plain: `expect(await until(check, ms)).toBeTruthy()`.
  function mapWaitFor(target, parents) {
    const [stmt, wait, call] = parents.slice(-3);
    const [check, ms, interval] = call && call.type === 'CallExpression' ? call.arguments : [];
    const plain = check && isFunction(check) && !check.async && !finds(check.body, (n) => n.type === 'AwaitExpression');
    if (!stmt || stmt.type !== 'ExpressionStatement' || wait.type !== 'AwaitExpression' || call.callee !== target || interval || !plain) {
      throw new Left('uses waitFor in a form until does not answer the same way (its value, an async check, or a poll interval)', target);
    }
    uses.add('expect');
    uses.add('until');
    wrote(expectAs, wait);
    wrote('until', wait);
    if (!cannotThrow(check.body)) {
      notes.push(new Left('a waitFor whose check may throw: the old waitFor read a throw as not ready, the kit\'s until lets it end the case', target));
    }
    edits.push({
      start: wait.start,
      end: wait.end,
      text: (shift) => `${expectAs}(await until(${render(check.start, check.end, shift)}, ${ms ? render(ms.start, ms.end, shift) : WAIT_FOR_DEFAULT})).toBeTruthy()`,
    });
  }

  // A function's text in a case's slot: a method becomes an arrow, or a function when it reads `this`.
  const fnText = (prop, shift) => {
    const fn = prop.value;
    if (!prop.method) return render(fn.start, fn.end, shift);
    const async = fn.async ? 'async ' : '';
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
      if (key in LATER_KEYS) throw new Left(`uses ${key}, whose door comes in ${stageFor(key, door, LATER_KEYS)}`, p);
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
    convertFunction(own.run.value, 'case');
    uses.add('test');
    caseCount += 1;
    const fallbackName = `'step-${caseCount}'`;
    const shiftOf = (p) => indent - indentAt(p.start);
    return () => {
      const name = nameNode ? render(nameNode.start, nameNode.end, 0)
        : own.name ? render(own.name.value.start, own.name.value.end, shiftOf(own.name)) : fallbackName;
      const opts = [];
      if (own.skip) opts.push(`skip: ${skipText(own.skip.value, shiftOf(own.skip))}`);
      const timeout = own.timeout || props.timeout;
      if (timeout) opts.push(`timeout: ${render(timeout.value.start, timeout.value.end, shiftOf(timeout))}`);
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
    if (p.method) throw new Left(`a suite ${key} written as a method`, p);
    convertFunction(p.value, key);
    uses.add(word);
    const timeout = props.timeout ? `, { timeout: ${render(props.timeout.value.start, props.timeout.value.end, 0)} }` : '';
    hooks.push(() => `${pad}${word}(${render(p.value.start, p.value.end, indent - indentAt(p.start))}${timeout});`);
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

  // ---- the checks the kit's expect reads differently from devkit's; every other call stays as written ----
  // `toEqual` was strict: `toStrictEqual`. `toThrow` given a function (a validator) or an object becomes Node's
  // `assert.throws`, or `assert.rejects` when awaited or under `.rejects`. An awaited `toThrow` takes `.rejects`.
  const parentOf = parentMap(ast);

  // A door `expect` read any other way than called, `.fail`, or handed to a module-scope helper (each
  // followed in turn) is a check the rules cannot follow, so the file is left.
  if (kept.includes('expect')) doorExpects.push(...refsOf({ body: ast }, 'expect').map((ref) => ref.node));
  let assertUsed = false;
  for (let i = 0; i < doorExpects.length; i++) {
    const callee = doorExpects[i];
    const call = parentOf.get(callee);
    if (call.type === 'MemberExpression' && call.object === callee && !call.computed && call.property.name === 'fail') continue;
    if (call.type !== 'CallExpression' || call.callee !== callee) {
      const handed = handedExpect(callee, call);
      if (!handed) throw new Left('hands the door\'s expect on where its checks cannot be followed (an alias, another file, a computed call)', callee);
      doorExpects.push(...handed);
      continue;
    }
    const forms = [];
    let node = call;
    let member = parentOf.get(node);
    while (member && member.type === 'MemberExpression' && member.object === node && !member.computed && ['not', 'resolves', 'rejects'].includes(member.property.name)) {
      forms.push(member.property.name);
      node = member;
      member = parentOf.get(node);
    }
    const matcherCall = member && member.type === 'MemberExpression' && member.object === node ? parentOf.get(member) : null;
    if (!matcherCall || matcherCall.type !== 'CallExpression' || matcherCall.callee !== member || member.computed) continue;
    if (member.property.name === 'toEqual') replace(member.property, 'toStrictEqual');
    if (member.property.name !== 'toThrow') continue;
    const awaited = parentOf.get(matcherCall).type === 'AwaitExpression';
    const [arg] = matcherCall.arguments;
    const kind = arg && (isFunction(arg) ? 'validator' : arg.type === 'ObjectExpression' ? 'object' : null);
    const named = arg && (arg.type === 'MemberExpression' || (arg.type === 'Identifier' && !plainThrowMatcher(ast, arg.name)));
    if (named) throw new Left('a toThrow given a name not provably an error class, a string or a RegExp: the kit reads a function as a class', arg);
    if (!kind) {
      if (awaited && forms.length === 0) edits.push({ start: call.end, end: call.end, text: () => '.rejects' });
      continue;
    }
    const word = forms.length === 0 && !awaited ? 'throws' : (forms.length === 0 || forms.join('.') === 'rejects') ? 'rejects' : null;
    if (!word || call.arguments.length === 0 || (kind === 'object' && arg.properties.length === 0)) {
      throw new Left(`a toThrow given ${kind === 'object' ? 'an object' : 'a validator'}${forms.length ? ` under .${forms.join('.')}` : ''}, with no Node form that proves the same`, matcherCall);
    }
    assertUsed = true;
    wrote('assert', matcherCall);
    const [actual, message] = call.arguments;
    edits.push({
      start: matcherCall.start,
      end: matcherCall.end,
      text: (shift) => `assert.${word}(${[actual, arg, message].filter(Boolean).map((n) => render(n.start, n.end, shift)).join(', ')})`,
    });
  }
  const assertBinding = topBindings(ast).find((id) => id.name === 'assert');
  const assertDecl = assertBinding && parentOf.get(assertBinding);
  const nodeAssert = assertDecl && assertDecl.type === 'VariableDeclarator' && assertDecl.init
    && /^require\(['"](node:)?assert['"]\)$/.test(text.slice(assertDecl.init.start, assertDecl.init.end));
  if (assertUsed && assertBinding && !nodeAssert) {
    throw new Left('binds its own assert, which the converted checks need for node:assert', assertBinding);
  }

  // ---- names the converted file reads, which nothing in reach of where it reads them may bind ----
  // Every name binds at the module scope, and each spot inside the file that writes one has no scope rebinding it.
  const top = topBindings(ast).filter((id) => !removed.has(id));
  const wanted = [...IMPORT_ORDER.filter((name) => uses.has(name)), ...kept.filter((name) => !uses.has(name))];
  const outer = new Set([...top.map((id) => id.name), ...(assertUsed ? ['assert'] : [])]);
  for (const name of [...wanted, ...(flags.state ? ['state'] : []), ...(flags.step ? ['step'] : [])]) {
    const local = name === 'expect' ? expectAs : name;
    outer.add(local);
    const clash = top.find((id) => id.name === local);
    if (clash) throw new Left(`binds its own ${local}, a name the converted file needs`, clash);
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
  const imported = wanted.map((name) => (name === 'expect' && expectAs !== 'expect' ? `expect: ${expectAs}` : name));
  const assertLine = assertUsed && !assertBinding ? `\nconst assert = require('node:assert');` : '';

  edits.push({ start: importDecl.start, end: importDecl.end, text: () => `const { ${imported.join(', ')} } = require('${door}');${assertLine}` });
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
      for (const note of result.notes) lines.push(`note ${rel}:${note.line} ${note.message}`);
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
