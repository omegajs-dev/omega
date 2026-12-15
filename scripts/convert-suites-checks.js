/**
 * The check mapping `scripts/convert-suites.js` stands on: each
 * `expect(actual[, message]).<matcher>(...)` it is handed becomes its
 * `node:assert/strict` call, the message kept as the last argument, by the
 * kit's own mapping table. A form with no Node twin that proves the same is
 * handed back as a hand line. A new-shape file taking `expect` from a door
 * gets this pass alone, its door import cut to match.
 */
const { escapeRegex } = require('@omega.js/devkit/escape-regex');
const {
  Left, requires, walk, parentMap, isFunction, inLoop, patternNames, topBindings, refsOf, topFunction, shadowAt, matcherKind,
} = require('./convert-suites-ast.js');
const { DOORS, EXPECT_MODULE } = require('./convert-suites-doors.js');

// Names the kit's door lacks: `expect` maps to Node's checks, each read of the rest is a hand line.
const GONE = ['expect', 'until', 'elapsedUntil', 'hasLaunchd'];
const ASSERT_LINE = 'const assert = require(\'node:assert/strict\');';
const NODE_ASSERTS = ['assert', 'node:assert', 'assert/strict', 'node:assert/strict'];
// The loose module's own methods, which read differently under strict.
const LOOSE_METHODS = ['equal', 'notEqual', 'deepEqual', 'notDeepEqual'];
const RELATIONS = { toBeGreaterThan: '>', toBeGreaterThanOrEqual: '>=', toBeLessThan: '<', toBeLessThanOrEqual: '<=' };
const PRIMARY = /^(Identifier|MemberExpression|CallExpression|Literal|ThisExpression|TemplateLiteral|ArrayExpression)$/;

const isExpectModule = (spec) => EXPECT_MODULE.test(spec);

/** The module scope's `const <name> = require('<...>/devkit/test/expect')` statements: devkit's `expect`, taken whole. */
function expectRequires(ast) {
  return ast.body.filter((s) => s.type === 'VariableDeclaration' && s.declarations.length === 1
    && s.declarations[0].id.type === 'Identifier' && requires(s.declarations[0].init, isExpectModule));
}

/**
 * A require of devkit's `expect` that `expectRequires` does not take (inside a function, destructured,
 * handed on), whose checks the rewrite cannot follow.
 * @param {object} ast - The file's tree.
 * @returns {object|null} The first such `require(...)` call, or null.
 */
function strayExpectRequire(ast) {
  const taken = new Set(expectRequires(ast).map((s) => s.declarations[0].init));
  let stray = null;
  walk(ast, (node) => {
    if (!stray && requires(node, isExpectModule) && !taken.has(node)) stray = node;
    return !stray;
  });
  return stray;
}

/** The reads of the module-scope binding `name` outside `decl`, the statement that binds it. */
function moduleRefs(ast, name, decl) {
  return refsOf({ body: ast }, name).map((ref) => ref.node).filter((n) => n.start >= decl.end || n.end <= decl.start);
}

/**
 * A converted file's `assert` made Node's strict one: a loose `require` of it rewritten to strict, or
 * noted when the file calls a loose method. Throws when `used` and the module binds an `assert` of its own.
 * @returns {string} The line to add above the door require: empty when the module binds one.
 */
function strictAssert({ ast, parentOf, used, edit, note }) {
  const id = topBindings(ast).find((b) => b.name === 'assert');
  if (!id) return used ? `${ASSERT_LINE}\n` : '';
  const decl = parentOf.get(id);
  const init = decl.type === 'VariableDeclarator' && decl.id === id ? decl.init : null;
  if (!requires(init, (spec) => NODE_ASSERTS.includes(spec))) {
    if (used) throw new Left('binds its own assert, which the converted checks need for node:assert', id);
    return '';
  }
  const spec = init.arguments[0];
  if (spec.value.endsWith('/strict')) return '';
  const loose = [];
  walk(ast, (n) => {
    if (n.type === 'MemberExpression' && !n.computed && n.object.name === 'assert' && LOOSE_METHODS.includes(n.property.name)) loose.push(n);
  });
  if (loose.length > 0) note(`calls the loose assert.${loose[0].property.name}, so its require stays node:assert: make it strict by hand`, loose[0]);
  else edit(spec, () => `${spec.raw[0]}node:assert/strict${spec.raw[0]}`);
  return '';
}

// A node's text where an operator or a member read follows it: parenthesized unless it binds tighter
// (a number literal too, whose `.` would read as its decimal point) or is written as a bare name.
const par = (node, s) => {
  const text = s(node);
  return (PRIMARY.test(node.type) && typeof node.value !== 'number') || /^[A-Za-z_$][\w$]*$/.test(text) ? text : `(${text})`;
};

// A value read twice in one check is safe only when reading it changes nothing: a name, a member chain,
// or a literal (an object or array of such values) written twice builds the same value twice.
const simple = (n) => Boolean(n) && (/^(Identifier|ThisExpression|Literal)$/.test(n.type)
  || (n.type === 'TemplateLiteral' && n.expressions.length === 0)
  || (n.type === 'ArrayExpression' && n.elements.every(simple))
  || (n.type === 'ObjectExpression' && n.properties.every((p) => p.type === 'Property' && !p.computed && p.kind === 'init' && simple(p.value)))
  || (n.type === 'MemberExpression' && simple(n.object) && (!n.computed || /^(Literal|Identifier)$/.test(n.property.type))));

const isString = (n) => (n.type === 'Literal' && typeof n.value === 'string') || (n.type === 'TemplateLiteral' && n.expressions.length === 0);
const stringOf = (n) => (n.type === 'Literal' ? n.value : n.quasis[0].value.cooked);

// A string as the regex literal that finds it: a RegExp's own text escapes the slash and spells the line ends.
const regexOf = (value) => String(new RegExp(escapeRegex(value)));

const SIDE_EFFECT_NOTE = 'a toContain on a value read with side effects reads it once, so its failure names no value: give its assert.ok a message by hand';

/**
 * An includes check as `assert.ok`, its failure naming the value it read, after the expect's own message.
 * The form is `named`, holding its message; a value whose reading changes something is read once, the form `noted`.
 * @returns {Function} `(s) => ['ok', condition, message?]`.
 */
function includesForm(a, w, not, message) {
  const cond = (s) => `${not ? '!' : ''}${par(a, s)}.includes(${s(w)})`;
  if (!simple(a) || !simple(w)) return Object.assign((s) => ['ok', cond(s)], { noted: SIDE_EFFECT_NOTE });
  const said = (s) => `expected \${JSON.stringify(${s(a)})} ${not ? 'not ' : ''}to include \${JSON.stringify(${s(w)})}`;
  const lead = (s) => (message ? `\${${s(message)}}: ` : '');
  return Object.assign((s) => ['ok', cond(s), `\`${lead(s)}${said(s)}\``], { named: true });
}

/**
 * One `expect(a[, message]).<name>(...args)` matcher, `.not` or not, as `(s) => [assert function, ...argument texts]`.
 * @returns {Function|string} The form, or why it has none.
 */
function plainForm(name, not, a, args, ast, message) {
  const [w] = args;
  const arity = args.length;
  const pick = (yes, no) => (not ? no : yes);
  // `called`: the condition is one call, which `!` reads whole without parentheses.
  const ok = (cond, called) => (s) => ['ok', !not ? cond(s) : called ? `!${cond(s)}` : `!(${cond(s)})`];
  const textKind = w && (isString(w) ? 'string' : w.regex ? 'regex' : w.type === 'Identifier' ? matcherKind(ast, w.name) : null);
  if (name === 'toBe' && arity === 1) return (s) => [pick('strictEqual', 'notStrictEqual'), s(a), s(w)];
  if ((name === 'toEqual' || name === 'toStrictEqual') && arity === 1) return (s) => [pick('deepStrictEqual', 'notDeepStrictEqual'), s(a), s(w)];
  if (arity === 0) {
    // A truth check on a strict equality compares its two sides, so Node shows them.
    const truth = name === 'toBeTruthy' || name === 'toBeFalsy';
    if (truth && a.type === 'BinaryExpression' && (a.operator === '===' || a.operator === '!==')) {
      const equal = (a.operator === '===') === ((name === 'toBeTruthy') !== not);
      return (s) => [equal ? 'strictEqual' : 'notStrictEqual', s(a.left), s(a.right)];
    }
    if (name === 'toBeNull') return (s) => [pick('strictEqual', 'notStrictEqual'), s(a), 'null'];
    if (name === 'toBeUndefined') return (s) => [pick('strictEqual', 'notStrictEqual'), s(a), 'undefined'];
    if (name === 'toBeDefined') return (s) => [pick('notStrictEqual', 'strictEqual'), s(a), 'undefined'];
    if (name === 'toBeTruthy') return (s) => ['ok', not ? `!${par(a, s)}` : s(a)];
    if (name === 'toBeFalsy') return (s) => ['ok', not ? s(a) : `!${par(a, s)}`];
  }
  if (arity !== 1) return `a ${name} given ${arity} arguments, with no Node form`;
  if (name === 'toHaveLength') return (s) => [pick('strictEqual', 'notStrictEqual'), `${par(a, s)}.length`, s(w)];
  if (name === 'toBeTypeOf' && isString(w) && stringOf(w) === 'array') return ok((s) => `Array.isArray(${s(a)})`, true);
  if (name === 'toBeTypeOf' && isString(w)) return (s) => [pick('strictEqual', 'notStrictEqual'), `typeof ${par(a, s)}`, s(w)];
  if (name === 'toBeInstanceOf') return ok((s) => `${par(a, s)} instanceof ${par(w, s)}`);
  if (name in RELATIONS) return ok((s) => `${par(a, s)} ${RELATIONS[name]} ${par(w, s)}`);
  if (name === 'toContain') return includesForm(a, w, not, message);
  if (name === 'toMatch' && textKind === 'regex') return (s) => [pick('match', 'doesNotMatch'), s(a), s(w)];
  if (name === 'toMatch' && textKind === 'string') return includesForm(a, w, not, message);
  const plainKey = w.type === 'Literal' && ((typeof w.value === 'string' && !/[.[]/.test(w.value)) || Number.isInteger(w.value));
  if (name === 'toHaveProperty' && plainKey && simple(a)) return ok((s) => `${s(a)} != null && ${s(w)} in Object(${s(a)})`);
  if (name === 'toBeTypeOf' || name === 'toMatch') return `a ${name} given a value this converter cannot read as text or a RegExp`;
  if (name === 'toHaveProperty') return 'a toHaveProperty given a dotted path, a non-literal key or a value read with side effects';
  return `a ${name} matcher with no Node form`;
}

/**
 * The argument a `toThrow` hands Node: `(s) => text`, null for none, or why it has no Node form.
 * A string is `throws`' failure message, so it becomes the regex that finds it. Node tests a bare
 * regex on the error as text, `Name: message`, so text and a regex check `message` alone.
 */
function throwMatcher(arg, ast) {
  if (!arg || (isString(arg) && stringOf(arg) === '')) return null;
  if (isString(arg)) return () => `{ message: ${regexOf(stringOf(arg))} }`;
  const kind = arg.type === 'Identifier' && matcherKind(ast, arg.name);
  if (arg.regex || kind === 'regex') return (s) => `{ message: ${s(arg)} }`;
  if (isFunction(arg) || (arg.type === 'ObjectExpression' && arg.properties.length > 0)) return (s) => s(arg);
  if (kind === 'class') return (s) => s(arg);
  if (kind === 'string') return 'a toThrow given a name bound to text, which throws reads as its failure message';
  return 'a toThrow given a value not provably an error class, a string, a RegExp, a validator or an object';
}

// The range of `text` that cuts `list[i]` from a comma list, with the comma beside it.
function listCut(text, list, i) {
  if (i + 1 < list.length) return { start: list[i].start, end: list[i + 1].start };
  if (i > 0) return { start: list[i - 1].end, end: list[i].end };
  return { start: list[i].start, end: list[i].end + text.slice(list[i].end).match(/^\s*,?/)[0].length };
}

/**
 * Rewrites each check the `callees` reach: an `expect` called, its `.fail` read, or one handed to a
 * module-scope helper (followed, the helper's parameter and each call's handed value both cut).
 * @param {object} o - `text`, `ast`, `parentOf`, `callees`; `skip`, bindings the shadow check passes over;
 *   `done`, callees another rewrite already took; `edit(node, text)`, `text` a `(s) => string` with
 *   `s(node)` the node's own rendered text; `hand(why, node)` and `note(why, node)`.
 * @returns {Set<string>} The names the rewritten checks read: `assert`, `assertSuccess`, `assertError`.
 */
function mapChecks({ text, ast, parentOf, callees, skip, done, edit, hand, note }) {
  const names = new Set();
  const followed = new Set();
  const cut = new Set();
  const helpers = [];
  let equalNoted = false;
  const writes = (name, node) => {
    const clash = shadowAt(ast, parentOf, name, node, skip);
    if (clash) hand(`binds its own ${name} where the converted check reads it`, clash);
    else names.add(name);
    return !clash;
  };
  const queue = [...callees];
  for (let i = 0; i < queue.length; i++) {
    const callee = queue[i];
    if (done.has(callee)) continue;
    const parent = parentOf.get(callee);
    if (parent.type === 'CallExpression' && parent.arguments.includes(callee)) {
      const index = parent.arguments.indexOf(callee);
      const helper = parent.callee.type === 'Identifier' && topFunction(ast, parent.callee.name);
      const param = helper && helper.params[index];
      if (!param || param.type !== 'Identifier') {
        hand('hands expect on where its checks cannot be followed (an alias, another file, a computed call)', callee);
        continue;
      }
      // The helper's checks read the file's own assert, so expect leaves the call and the helper both.
      cut.add(callee);
      edit(listCut(text, parent.arguments, index), () => '');
      if (followed.has(param)) continue;
      followed.add(param);
      skip.add(param);
      const bare = helper.params.length === 1 && !text.slice(helper.start, param.start).includes('(');
      edit(bare ? param : listCut(text, helper.params, index), () => (bare ? '()' : ''));
      helpers.push({ helper, name: parent.callee.name, index });
      queue.push(...refsOf(helper, param.name).map((ref) => ref.node));
      continue;
    }
    const fail = parent.type === 'MemberExpression' && parent.object === callee && !parent.computed && parent.property.name === 'fail';
    if (fail && parentOf.get(parent).callee === parent) {
      if (writes('assert', parent)) edit(parent, () => 'assert.fail');
      continue;
    }
    if (parent.type !== 'CallExpression' || parent.callee !== callee) {
      hand('reads expect in a form with no Node check (an alias, a computed call, another file)', callee);
      continue;
    }
    const form = checkForm(parent, parentOf, ast);
    if (typeof form === 'string') {
      hand(form, parent);
      continue;
    }
    if (!writes(form.reads, form.node)) continue;
    if (form.name === 'toEqual' && !equalNoted) {
      equalNoted = true;
      note('toEqual becomes deepStrictEqual and not.toEqual notDeepStrictEqual, which hold Node\'s stricter equality (an undefined key, a prototype): '
        + 'read each check that now fails, and each negated one that now passes where two values differ only that way', form.node);
    }
    if (form.noted) note(form.noted, form.node);
    edit(form.node, form.text);
  }
  // A cut parameter is cut at every call: a read of the helper other than a call handing it expect there is a hand line.
  for (const { helper, name, index } of helpers) {
    const stray = moduleRefs(ast, name, helper).find((ref) => {
      const call = parentOf.get(ref);
      return call.type !== 'CallExpression' || call.callee !== ref || !cut.has(call.arguments[index]);
    });
    if (stray) hand(`reads ${name} other than as a call handing it expect, where its expect parameter is cut`, stray);
  }
  return names;
}

/**
 * The Node form of one `expect(...)` call `call` and the matcher chain after it.
 * @returns {object|string} `{ node, name, reads, text }`, the range to replace and its text, or why it has none.
 */
function checkForm(call, parentOf, ast) {
  const [actual, message, extra] = call.arguments;
  if (!actual || extra || call.arguments.some((n) => n.type === 'SpreadElement')) return 'an expect given other than a value and a message';
  const forms = [];
  let node = call;
  let member = parentOf.get(node);
  while (member.type === 'MemberExpression' && member.object === node && !member.computed && ['not', 'resolves', 'rejects'].includes(member.property.name)) {
    forms.push(member.property.name);
    node = member;
    member = parentOf.get(node);
  }
  const matcherCall = member.type === 'MemberExpression' && member.object === node && !member.computed ? parentOf.get(member) : null;
  if (!matcherCall || matcherCall.type !== 'CallExpression' || matcherCall.callee !== member) return 'an expect with no matcher';
  const name = member.property.name;
  const args = matcherCall.arguments;
  if (args.some((n) => n.type === 'SpreadElement')) return `a ${name} given a spread`;
  const how = forms.join('.');
  const holder = parentOf.get(matcherCall);
  // Only an await holds the check's promise in its case: a return or an arrow body may hand it to a caller that drops it.
  const settled = holder.type === 'AwaitExpression';
  const assertCall = (fn, parts) => (s) => `${fn}(${[...parts(s), ...(message ? [s(message)] : [])].join(', ')})`;
  const out = (fn, parts, reads = 'assert') => ({ node: matcherCall, name, reads, text: assertCall(reads === 'assert' ? `assert.${fn}` : fn, parts) });

  if (name === 'toBeSuccess' || name === 'toBeError') {
    if (how !== '' || args.length > (name === 'toBeError' ? 1 : 0)) return `a ${name}${how ? ` under .${how}` : ''} with no Node form`;
    const status = args[0] ? (s) => [s(args[0])] : () => (message && name === 'toBeError' ? ['undefined'] : []);
    const fn = name === 'toBeSuccess' ? 'assertSuccess' : 'assertError';
    return out(fn, (s) => [s(actual), ...status(s)], fn);
  }
  if (name !== 'toThrow') {
    if (how !== '' && how !== 'not') return `a ${name} under .${how}, with no Node form`;
    const form = plainForm(name, how === 'not', actual, args, ast, message);
    if (typeof form === 'string') return form;
    return { node: matcherCall, name, reads: 'assert', noted: form.noted, text: (s) => {
      const [fn, ...parts] = form(s);
      return form.named ? `assert.${fn}(${parts.join(', ')})` : assertCall(`assert.${fn}`, () => parts)(s);
    } };
  }

  if (args.length > 1) return 'a toThrow given more than one matcher';
  const matcher = throwMatcher(args[0], ast);
  if (typeof matcher === 'string') return matcher;
  if (!matcher && ['', 'rejects'].includes(how)) return 'a toThrow with no matcher: name the error it expects';
  const asyncLiteral = isFunction(actual) && actual.async;
  const callable = isFunction(actual) && !actual.generator;
  // A function's toThrow awaited: Node's rejects reads a sync throw as a rejection only from an async function.
  const asyncFn = (s) => (asyncLiteral ? s(actual) : `async ${s(actual)}`);
  if (how === '' && settled) {
    if (!callable) return 'an awaited toThrow on a named function: assert.rejects needs a function written in place';
    return out('rejects', (s) => [asyncFn(s), matcher(s)]);
  }
  if (how === '') return asyncLiteral ? 'a toThrow on an async function that nothing awaits' : out('throws', (s) => [s(actual), matcher(s)]);
  if (how === 'not' && args.length === 0) {
    if (!settled) return asyncLiteral ? 'a not.toThrow on an async function that nothing awaits' : out('doesNotThrow', (s) => [s(actual)]);
    return callable ? out('doesNotReject', (s) => [asyncFn(s)]) : 'an awaited not.toThrow on a named function: assert.doesNotReject needs a function written in place';
  }
  if (how === 'not') return 'a not.toThrow given a matcher: Node\'s doesNotThrow rethrows any other error, where expect passed';
  if (!settled) return `a .${how}.toThrow that nothing awaits`;
  if (how === 'rejects') return out('rejects', (s) => [s(actual), matcher(s)]);
  if (how === 'resolves.not' && args.length === 0) return out('doesNotReject', (s) => [s(actual)]);
  return `a toThrow under .${how}, with no Node form`;
}

// The name a call starts from: `test` for `test(...)` and for `test.skip(...)`.
const calledName = ({ callee }) => (callee.type === 'MemberExpression' ? callee.object : callee).name;

// Whether a case call with these ancestors runs a count of times no read knows: in a loop, or in a
// function (a callback, a helper) other than one handed to `describe`, which runs once.
const runsUncounted = (parents) => inLoop(parents)
  || parents.some((p, i) => isFunction(p) && !(parents[i - 1].type === 'CallExpression' && calledName(parents[i - 1]) === 'describe'));

/**
 * A new-shape file's checks rewritten as `node:assert/strict` calls, its door import cut to match.
 * @param {object} editor - The conversion's edits: `edits`, `render(from, to, shift)`, `edit(node, fn)`, `drop(statement, words)`.
 * @returns {object|null} `{ text, cases, notes }`, `cases` null when a loop, a callback or a helper calls a case;
 *   null when its door gives it none of `GONE` and it requires no devkit `expect`.
 */
function convertDoorChecks(text, ast, {
  edits, render, edit, drop, indentAt,
}) {
  const decl = ast.body.find((s) => s.type === 'VariableDeclaration' && s.declarations.length === 1
    && s.declarations[0].id.type === 'ObjectPattern' && requires(s.declarations[0].init, (spec) => DOORS.includes(spec)));
  const props = decl ? decl.declarations[0].id.properties : [];
  const gone = (p) => p.type === 'Property' && !p.computed && GONE.includes(p.key.name);
  const direct = expectRequires(ast);
  if (!props.some(gone) && direct.length === 0) return null;

  const parentOf = parentMap(ast);
  const notes = [];
  const callees = direct.flatMap((s) => moduleRefs(ast, s.declarations[0].id.name, s));
  for (const p of props.filter(gone)) {
    if (p.value.type !== 'Identifier') throw new Left('a door import this converter cannot read', p);
    const refs = moduleRefs(ast, p.value.name, decl);
    if (p.key.name === 'expect') callees.push(...refs);
    else refs.forEach((n) => notes.push(new Left(`reads ${p.key.name}, which the kit's door lacks: by hand`, n)));
  }
  const hand = (why, node) => notes.push(new Left(why, node));
  const reads = mapChecks({ text, ast, parentOf, callees, skip: new Set(), done: new Set(), edit, hand, note: hand });
  const assertLine = strictAssert({ ast, parentOf, used: reads.has('assert'), edit, note: hand });
  const imported = decl ? patternNames(decl.declarations[0].id) : [];
  const added = ['assertSuccess', 'assertError'].filter((name) => reads.has(name) && !props.some((p) => p.type === 'Property' && p.key.name === name));
  const clash = topBindings(ast).find((id) => added.includes(id.name) && !imported.includes(id));
  if (clash) throw new Left(`binds its own ${clash.name}, a name the converted file needs`, clash);
  if (added.length > 0 && !decl) throw new Left(`reads ${added[0]} with no door to take it from`, direct[0]);

  // ---- the requires: devkit's expect dropped, each run of door names it lacks cut with its comma, the added names last ----
  direct.forEach((s, i) => drop(s, i === 0 && !decl ? assertLine : ''));
  const keptProps = props.filter((p) => !gone(p));
  // A destructure written one name per line keeps that layout for the names it gains.
  const multiline = decl && text.slice(decl.declarations[0].id.start, decl.declarations[0].id.end).includes('\n');
  const sep = multiline ? `,\n${' '.repeat(indentAt(props[0].start))}` : ', ';
  const addText = added.join(sep);
  if (decl && keptProps.length === 0 && !addText) {
    drop(decl, assertLine);
  } else if (decl) {
    if (assertLine) edits.push({ start: decl.start, end: decl.start, text: () => assertLine });
    let tail = keptProps.length === 0;
    if (tail) edits.push({ start: props[0].start, end: props[props.length - 1].end, text: () => addText });
    for (let i = 0; i < props.length && keptProps.length > 0; i++) {
      if (!gone(props[i])) continue;
      let j = i;
      while (j + 1 < props.length && gone(props[j + 1])) j++;
      if (j + 1 < props.length) edits.push({ start: props[i].start, end: props[j + 1].start, text: () => '' });
      else edits.push({ start: props[i - 1].end, end: props[j].end, text: () => (addText ? `${sep}${addText}` : '') });
      tail = tail || j + 1 === props.length;
      i = j;
    }
    if (addText && !tail) edits.push({ start: props[props.length - 1].end, end: props[props.length - 1].end, text: () => `${sep}${addText}` });
  }

  const tests = topBindings(ast).map((id) => id.name).filter((name) => name === 'test' || name === 'it');
  let cases = 0;
  walk(ast, (n, parents) => {
    if (cases === null || n.type !== 'CallExpression' || !tests.includes(calledName(n))) return;
    cases = runsUncounted(parents) ? null : cases + 1;
  });
  // A hand line is fixed in the written file, so its note names that file's line.
  for (const note of notes) note.line = render(0, note.at, 0).split('\n').length;
  return { text: render(0, text.length, 0), cases, notes };
}

module.exports = {
  mapChecks, convertDoorChecks, strictAssert, expectRequires, strayExpectRequire, moduleRefs, par, GONE,
};
