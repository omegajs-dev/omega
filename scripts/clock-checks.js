/**
 * clockChecks(text): the lines of a suite whose assertion checks how long
 * something took, the guard clock-checks.test.js runs over the repo.
 *
 * A reading is what the clock said, as it came or only scaled (`/ 1000`,
 * `Math.floor`); a duration is the difference of two, or a reading compared with
 * one moved on (`Date.now() < started + 2000`). Each value is followed through
 * the variable, object or same-file function that holds it, never by its name, so
 * a date read back from anywhere else is no reading.
 */
const { parseScript, walk, parentMap, isFunction, bindings, scopeOf } = require('./convert-suites-ast.js');

const CLOCK = /(?:^|\.)(?:Date\.now|performance\.now|hrtime(?:\.bigint)?)$/;
// What hands back the number it was given, rounded or made another number type.
const SAME_NUMBER = /^(?:Math\.\w+|Number|BigInt|parseInt)$/;
const HOOKS = /^(?:before|beforeEach)$/;
const COMPARISONS = ['<', '<=', '>', '>=', '==', '===', '!=', '!=='];
// The assertions that take one value to check; every other takes two. What follows is the message.
const ONE_VALUE = /^assert(?:\.ok)?$/;
// A property whose name is only known as the suite runs.
const ANY = Symbol('any property');

/** What a value may be: `reading`, `duration`, the functions it may call and the objects (name to value) it may hold. */
const value = () => ({ reading: false, duration: false, functions: new Set(), objects: new Set() });

/** Add all `from` may be to `to`. */
function merge(from, to) {
  to.reading ||= from.reading;
  to.duration ||= from.duration;
  from.functions.forEach((one) => to.functions.add(one));
  from.objects.forEach((one) => to.objects.add(one));
  return to;
}

/** How much a value may be: it only ever grows. */
const sizeOf = (one) => Number(one.reading) + Number(one.duration) + one.functions.size + one.objects.size;

/** The property a member or an object's key names. */
function keyOf(node, computed) {
  if (node.type === 'Literal') return String(node.value);
  return computed ? ANY : node.name;
}

/** The nearest function around a node, null at the module's top. */
function functionAround(node, parentOf) {
  let at = parentOf.get(node);
  while (at && !isFunction(at)) at = parentOf.get(at);
  return at || null;
}

/** The functions whose `Date.now()` is the case's own clock: each that turns on `mock.timers`, or whose hook does. */
function ownClocks(ast, parentOf, source) {
  const out = new Set();
  walk(ast, (node) => {
    if (node.type !== 'CallExpression' || !/\btimers\.enable$/.test(source(node.callee))) return;
    const apis = node.arguments[0]?.properties?.find((p) => p.key?.name === 'apis');
    if (apis && !/\bDate\b/.test(source(apis.value))) return;
    const own = functionAround(node, parentOf);
    const call = own && parentOf.get(own);
    out.add(call?.type === 'CallExpression' && HOOKS.test(source(call.callee)) ? functionAround(call, parentOf) : own);
  });
  return out;
}

/** The binding an identifier reads: of those of its name, the one whose scope is the closest around it. */
function binder(ast, parentOf) {
  const byName = new Map();
  for (const id of bindings(ast)) {
    const scope = scopeOf(id, parentOf);
    if (scope) byName.set(id.name, [...(byName.get(id.name) || []), { id, scope }]);
  }
  return (node) => (byName.get(node.name) || [])
    .filter(({ scope }) => scope.start <= node.start && node.end <= scope.end)
    .sort((a, b) => (a.scope.end - a.scope.start) - (b.scope.end - b.scope.start))[0]?.id || null;
}

/** Each line of `text` whose assertion checks a measured duration. */
function clockChecks(text) {
  if (!/\b(?:Date\.now|performance\.now|hrtime)\b/.test(text)) return [];
  const ast = parseScript(text);
  const source = (node) => text.slice(node.start, node.end);
  const parentOf = parentMap(ast);
  const bindingOf = binder(ast, parentOf);
  const mocked = ownClocks(ast, parentOf, source);

  // What each variable, function answer and literal may be, filled until a pass over the file adds nothing.
  const known = new Map();
  let grew = true;
  const at = (key, made = value) => {
    if (!known.has(key)) known.set(key, made());
    return known.get(key);
  };
  const pour = (from, to) => {
    const before = sizeOf(to);
    merge(from, to);
    if (sizeOf(to) > before) grew = true;
  };
  const anyOf = (values) => values.reduce((all, one) => merge(one, all), value());
  const literal = (node) => ({ ...value(), objects: new Set([at(node, () => new Map())]) });
  const slot = (object, key) => {
    if (!object.has(key)) object.set(key, value());
    return object.get(key);
  };
  const read = (object, key) => (key === ANY ? [...object.values()] : [object.get(key), object.get(ANY)].filter(Boolean));
  const answerOf = (node) => anyOf([...valueOf(node).functions].map((fn) => at(`answer ${fn.start}`)));

  function clockCall(node) {
    if (!CLOCK.test(source(node.callee))) return null;
    if (/Date\.now$/.test(source(node.callee))) {
      for (let fn = functionAround(node, parentOf); ; fn = functionAround(fn, parentOf)) {
        if (mocked.has(fn)) return value();
        if (fn === null) break;
      }
    }
    // `process.hrtime(start)` is a difference in itself.
    return node.arguments.length > 0 ? { ...value(), duration: true } : { ...value(), reading: true };
  }

  function binary({ left, right, operator }) {
    const [a, b] = [valueOf(left), valueOf(right)];
    const moved = (node) => node.type === 'BinaryExpression' && ['+', '-'].includes(node.operator)
      && (valueOf(node.left).reading || valueOf(node.right).reading);
    if (a.duration || b.duration || (operator === '-' && a.reading && b.reading)) return { ...value(), duration: true };
    if (COMPARISONS.includes(operator)) return { ...value(), duration: (a.reading && moved(right)) || (b.reading && moved(left)) };
    // A reading moved by an amount is a date the suite chose, never one the clock said.
    return { ...value(), reading: !['+', '-'].includes(operator) && (a.reading || b.reading) };
  }

  function valueOf(node) {
    if (isFunction(node)) return { ...value(), functions: new Set([node]) };
    switch (node.type) {
      case 'Identifier': return bindingOf(node) ? at(bindingOf(node)) : value();
      case 'MemberExpression': {
        const held = valueOf(node.object);
        // An element of an `hrtime` pair is the same duration.
        return anyOf([{ ...value(), duration: node.computed && held.duration }, ...[...held.objects].flatMap((object) => read(object, keyOf(node.property, node.computed)))]);
      }
      case 'ObjectExpression':
      case 'ArrayExpression': return literal(node);
      case 'BinaryExpression': return binary(node);
      case 'LogicalExpression': return anyOf([valueOf(node.left), valueOf(node.right)]);
      case 'ConditionalExpression': return anyOf([valueOf(node.consequent), valueOf(node.alternate)]);
      case 'AssignmentExpression': return valueOf(node.right);
      case 'AwaitExpression': return valueOf(node.argument);
      case 'UnaryExpression': return node.operator === 'typeof' ? value() : valueOf(node.argument);
      case 'ChainExpression': return valueOf(node.expression);
      case 'CallExpression':
        if (SAME_NUMBER.test(source(node.callee))) return anyOf(node.arguments.map(valueOf));
        return clockCall(node) || answerOf(node.callee);
      default: return value();
    }
  }

  /** Give `from` to what a pattern names: a variable, a property, or each part of a destructuring. */
  function give(target, from) {
    if (target.type === 'Identifier' && bindingOf(target)) pour(from, at(bindingOf(target)));
    if (target.type === 'AssignmentPattern') give(target.left, from);
    if (target.type === 'MemberExpression') {
      for (const object of valueOf(target.object).objects) pour(from, slot(object, keyOf(target.property, target.computed)));
    }
    const parts = target.type === 'ObjectPattern' ? target.properties.filter((p) => p.type === 'Property').map((p) => [keyOf(p.key, p.computed), p.value])
      : target.type === 'ArrayPattern' ? target.elements.map((element, index) => [String(index), element]) : [];
    for (const [key, part] of parts) {
      if (part) give(part, anyOf([...from.objects].flatMap((object) => read(object, key))));
    }
  }

  function learn(node) {
    if (node.type === 'VariableDeclarator' && node.init) give(node.id, valueOf(node.init));
    if (node.type === 'AssignmentExpression') give(node.left, valueOf(node.right));
    if (node.type === 'FunctionDeclaration') give(node.id, valueOf(node));
    if (node.type === 'ArrowFunctionExpression' && node.expression) pour(valueOf(node.body), at(`answer ${node.start}`));
    if (node.type === 'ReturnStatement' && node.argument && functionAround(node, parentOf)) {
      pour(valueOf(node.argument), at(`answer ${functionAround(node, parentOf).start}`));
    }
    if (node.type === 'ObjectExpression') {
      const object = at(node, () => new Map());
      for (const p of node.properties) {
        if (p.type === 'Property') pour(valueOf(p.value), slot(object, keyOf(p.key, p.computed)));
      }
    }
    if (node.type === 'ArrayExpression') {
      const object = at(node, () => new Map());
      node.elements.forEach((element, index) => element && pour(valueOf(element), slot(object, String(index))));
    }
    if (node.type !== 'CallExpression') return;
    for (const fn of valueOf(node.callee).functions) {
      fn.params.forEach((param, index) => node.arguments[index] && give(param, valueOf(node.arguments[index])));
    }
    // An in-app case: its check, the last argument, is handed what the run before it answered.
    const [run, check] = node.arguments.slice(-2);
    if (check && isFunction(check) && check.params[0]) {
      const ran = [run, ...(run.arguments || [])].filter(isFunction);
      give(check.params[0], anyOf(ran.map(answerOf)));
    }
  }

  while (grew) {
    grew = false;
    walk(ast, learn);
  }

  const checksDuration = (node) => {
    const parts = { ObjectExpression: node.properties, ArrayExpression: node.elements }[node.type];
    return parts ? parts.some((part) => part && checksDuration(part.value && part.type === 'Property' ? part.value : part)) : valueOf(node).duration;
  };
  const lines = [];
  walk(ast, (node) => {
    if (node.type !== 'CallExpression' || !/^assert(?:\.\w+)?$/.test(source(node.callee))) return;
    const checked = node.arguments.slice(0, ONE_VALUE.test(source(node.callee)) ? 1 : 2);
    if (checked.some(checksDuration)) lines.push(node.loc.start.line);
  });
  return lines;
}

module.exports = { clockChecks };
