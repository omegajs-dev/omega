/**
 * The in-app forms, for `scripts/convert-suites.js`: a suite's `layer`, `view`,
 * `context` and `secondLaunch` keys read against its framework's layer rows,
 * and a suite on a desktop or extension app layer written as its door's
 * `inApp(layer, [options], fn)` frame. The context's helpers become names `fn`
 * destructures, its state a `let` at the top of `fn`, and each check lifts to
 * the case's Node check by the two mechanical rules; every other check stays
 * in its run, mapped, and is listed as a hand line with its reason.
 */
const vm = require('node:vm');
const acorn = require('acorn');
const {
  Left, walk, parentMap, isFunction, topBindings, shadowAt,
} = require('./convert-suites-ast.js');
const { HELPERS, unhanded } = require('./convert-suites-doors.js');

// What each app layer's frame hands its function, beside the frame's own words: each framework's
// drivers, the one home of the `helpers` lists and of the `viewHelpers` a call with a view gets in their place.
const HANDED = {
  desktop: require('../packages/desktop/src/test/drivers.js'),
  extension: require('../packages/extension/src/test/drivers.js'),
};
// Each framework's layer rows in the old suite shape, in run order: a suite naming no layer ran on the first.
const LAYERS = {
  desktop: ['build', 'main', 'renderer', 'boot'],
  extension: ['build', 'background', 'view', 'boot'],
  web: ['build'],
  backend: ['emulator'],
  node: ['node'],
};
const FRAME_WORDS = ['test', 'before', 'after', 'steps', 'waitFor', 'thrownBy'];
// The language's own globals, the same in the app and in Node: a check may read them.
const LANGUAGE_GLOBALS = new Set(vm.runInNewContext('Object.getOwnPropertyNames(globalThis)'));
// A hand line's place in the written text, cut out once the file is rendered.
const MARK = /\u0000(\d+)\u0000/g;

const INSIDE = 'a check that is no statement of its run (inside a block, a callback, a try or an arrow body): return its facts and check them in Node by hand';
const BETWEEN = 'a check between two actions: make its actual a const at that spot and return it';
const EARLY = 'a case that returns early, where a lifted check gets no value';
const OUTSIDE = 'a check outside a case run (a hook or a helper), which runs in the app with no Node check';
const BESIDE = 'kept in place beside its case\'s hand line';
const IDENTITY = 'an identity check (toBe) between two app values, which their JSON copies never keep: return the identity as a named boolean';
const SPREAD = 'a waitFor handed a spread, which has no place in its { timeout, interval }: write those by hand';

const keyOf = (p) => p.type === 'Property' && !p.computed && (p.key.name || p.key.value);

/**
 * The layer keys of a spec, read against its framework's rows.
 * @param {object} o - `spec`, `door`, `text`, `ast`, `editor` (the conversion's), `wrote(name, node)`, `note(left)`.
 * @returns {{ taken: Set<object>, layer: string, frame: object|null }} The key properties the spec keys pass
 *   over, the layer the suite runs on, and its frame when that layer runs in an app. Throws a `Left` for a form refused.
 */
function inAppOf({ spec, door, text, ast, editor, wrote, note }) {
  const named = door.match(/@omega\.js\/(\w+)\//)[1];
  const framework = ['devkit', 'manager'].includes(named) ? 'node' : named;
  const props = spec.type === 'ObjectExpression' ? spec.properties : [];
  const [layerProp, view, context, second] = ['layer', 'view', 'context', 'secondLaunch'].map((key) => props.find((p) => keyOf(p) === key));
  const taken = new Set([layerProp, view, context, second].filter(Boolean));
  const rows = LAYERS[framework];
  if (!rows) throw new Error(`Unknown test framework "${framework}" (known: ${Object.keys(LAYERS).join(', ')})`);
  if (layerProp && !(layerProp.value.type === 'Literal' && rows.includes(layerProp.value.value))) {
    throw new Left(`a layer that is not one of the ${framework} rows (${rows.join(', ')}) written in place`, layerProp);
  }
  const layer = layerProp ? layerProp.value.value : rows[0];
  if (view && layer !== 'boot') throw new Left(`uses view, which applies only to layer: 'boot', and this spec declares ${layerProp ? `layer: '${layer}'` : 'no layer'}`, view);
  if (second && framework === 'desktop' && layer === 'boot') throw new Left('uses secondLaunch, a boot suite run in Node over two launches: it becomes a Node helper, written by hand', second);
  if (framework === 'extension' && layer === 'boot' && !view) throw new Left('a boot suite with no view, run in Node on puppeteer handles: it becomes a Node helper, written by hand', layerProp);
  const options = view || (framework === 'extension' && layer === 'view' ? context : null);
  for (const p of [context, second]) {
    if (p && p !== options) note(new Left(`uses ${keyOf(p)}, which the ${layer} layer of ${framework} never reads: dropped`, p));
  }
  const driver = (HANDED[framework] || {})[layer];
  if (!driver) return { taken, layer, frame: null };
  const helpers = view ? driver.viewHelpers : driver.helpers;
  return {
    taken,
    layer,
    frame: makeFrame({
      layer, layerProp, options, helpers, spec, text, ast, editor, wrote,
    }),
  };
}

/** The frame of one in-app suite: what its conversion hands, lifts and lists, through the steps `convertText` calls. */
function makeFrame({ layer, layerProp, options, helpers, spec, text, ast, editor, wrote }) {
  const { edits, edit, render, shiftText, indentAt } = editor;
  const used = new Set();
  const lets = [];
  const stateNodes = new Map();
  const skips = new Set();
  const runs = [];
  const checks = [];
  const lifted = new Map();
  const hands = [];
  let handed = [];

  // The context's `waitFor(check, ms, interval)` in the handed waitFor's call form, the kit's `(check, { timeout, interval })`.
  // A spread argument has no place in that object: the call is a hand line.
  function waitOptions(call) {
    if (call && call.arguments.some((arg) => arg.type === 'SpreadElement')) {
      checks.push({ node: call, fn: null, why: SPREAD });
      return;
    }
    const [, ms, interval] = call ? call.arguments : [];
    if (!ms) return;
    const insert = (at, words) => edits.push({ start: at, end: at, text: () => words });
    insert(ms.start, '{ timeout: ');
    if (interval) insert(interval.start, 'interval: ');
    insert((interval || ms).end, ' }');
  }

  // A check left in its run: its mapped form in place, its line listed.
  const keep = (c, why) => {
    if (c.fn) edit(c.node, c.fn);
    const mark = `\u0000${hands.length}\u0000`;
    edits.push({ start: c.node.start, end: c.node.start, text: () => mark });
    hands.push({ why });
  };

  // <fn>'s checks kept as hand lines, its body first throwing their reasons, so it fails in every realm, even
  // one where a kept assert would pass, until a hand finishes it. Pushed ahead of the marks, so each mark stays on its check's line.
  function keepAll(fn, list, whys) {
    const reasons = list.map((c, i) => c.why || whys[i]);
    const words = [...new Set(reasons.filter((why) => why !== BESIDE))].join('; ').replace(/[\\']/g, '\\$&');
    const line = `throw new Error('hand line: ${words}');`;
    const insert = (at, text) => edits.push({ start: at, end: at, text });
    if (fn.body.type === 'BlockStatement') {
      const lead = fn.body.body[0];
      const own = text.slice(fn.body.start, lead.start).includes('\n');
      insert(lead.start, (shift) => `${line}${own ? `\n${' '.repeat(indentAt(lead.start) + shift)}` : ' '}`);
    } else {
      insert(text.indexOf('=>', fn.params.length > 0 ? fn.params[fn.params.length - 1].end : fn.start) + 2, () => ` { ${line} return`);
      insert(fn.end, () => '; }');
    }
    list.forEach((c, i) => keep(c, reasons[i]));
  }

  // The outermost function holding a check outside every case run (a hook, a helper), past any function holding
  // a run (a case-list IIFE, a wrapper of the spec), or null.
  function homeOf(node, parentOf) {
    let home = null;
    for (let n = parentOf.get(node); n; n = parentOf.get(n)) {
      if (isFunction(n) && !runs.some((r) => n.start <= r.start && r.end <= n.end)) home = n;
    }
    return home;
  }

  // The names `nodes` read, each with whether Node holds it (a module binding or a language global); `fn` when they hold a function.
  function readsOf(nodes, parentOf) {
    const out = { names: [], fn: false };
    const topNames = new Set(topBindings(ast).map((id) => id.name));
    for (const node of nodes) {
      walk(node, (n) => {
        if (stateNodes.has(n)) {
          out.names.push({ name: stateNodes.get(n), nodeSide: false });
          return false;
        }
        if (isFunction(n)) {
          out.fn = true;
          return false;
        }
        if (n.type !== 'Identifier') return true;
        const parent = parentOf.get(n);
        if ((parent.type === 'MemberExpression' && parent.property === n && !parent.computed) || (parent.type === 'Property' && parent.key === n && !parent.computed)) return true;
        const local = shadowAt(ast, parentOf, n.name, n, new Set());
        out.names.push({ name: n.name, nodeSide: !local && (topNames.has(n.name) || LANGUAGE_GLOBALS.has(n.name)) });
        return true;
      });
    }
    return out;
  }

  // Whether <node> reads <name> where no binding in the file shadows it.
  function readsFree(node, name) {
    const parentOf = parentMap(ast);
    let found = false;
    walk(node, (n) => {
      if (n.type !== 'Identifier' || n.name !== name) return !found;
      const parent = parentOf.get(n);
      const key = (parent.type === 'MemberExpression' && parent.property === n && !parent.computed) || (parent.type === 'Property' && parent.key === n && !parent.computed);
      if (!key && !shadowAt(ast, parentOf, name, n, new Set())) found = true;
      return !found;
    });
    return found;
  }

  const matcherOf = (node) => {
    if (node.type !== 'CallExpression') return null;
    const forms = [];
    let n = node.callee.object;
    for (; n.type === 'MemberExpression'; n = n.object) forms.push(n.property.name);
    return { name: node.callee.property.name, not: forms.includes('not'), forms, actual: n.arguments[0], rest: [...n.arguments.slice(1), ...node.arguments] };
  };

  // Why a check's matcher has no lift in either rule, or null.
  const unliftable = (m) => {
    if (!m) return 'an expect.fail, which has no value to return';
    if (m.name === 'toThrow' || m.forms.includes('resolves') || m.forms.includes('rejects')) return 'a toThrow: return thrownBy(fn) from the app, the message or null, and assert.match it in Node';
    if (m.name === 'toBeInstanceOf') return 'a toBeInstanceOf, whose live object never crosses: return typeof or a named boolean';
    return null;
  };

  // Rule one: the case returns the actual, and its check asserts on `value`.
  function liftOne(fn, c, stmt, parentOf) {
    const m = matcherOf(c.node);
    const why = unliftable(m);
    if (why) return why;
    const wanted = m.rest[0];
    const wantsUndefined = ['toBe', 'toEqual', 'toStrictEqual'].includes(m.name) && wanted && wanted.type === 'Identifier' && wanted.name === 'undefined';
    const passesOnUndefined = m.not ? ['toBeDefined', 'toBeTruthy'].includes(m.name) : ['toBeUndefined', 'toBeFalsy'].includes(m.name) || wantsUndefined;
    if (passesOnUndefined) return 'a check that passes on undefined, which no returned value carries';
    const reads = readsOf(m.rest, parentOf);
    if (reads.fn) return 'a check handing a function, whose names this converter cannot follow';
    const off = reads.names.find((r) => r.name === 'value' || !r.nodeSide);
    if (off) return off.name === 'value' ? 'a check reading value, the name of its Node check\'s parameter' : `a check whose wanted value reads ${off.name}, which lives in the app: return it beside the actual`;
    let split = false;
    c.fn((n) => {
      split = split || (n !== m.actual && n.start >= m.actual.start && n.end <= m.actual.end);
      return '';
    });
    if (split) return 'a check whose Node form reads its actual in parts';
    edit(stmt, (s) => `return ${s(m.actual)};`);
    lifted.set(fn, (indent) => {
      const shift = indent + 2 - indentAt(stmt.start);
      return `(value) => ${c.fn((n) => (n === m.actual ? 'value' : render(n.start, n.end, shift)))}`;
    });
    return null;
  }

  // Rule two: every actual a local name or a member path on one; the case returns those names, its check destructures them.
  function liftMany(fn, list, stmts, parentOf) {
    const roots = [];
    for (const c of list) {
      const m = matcherOf(c.node);
      const why = unliftable(m);
      if (why) return { c, why };
      let n = m.actual;
      while (n.type === 'MemberExpression' && !stateNodes.has(n) && (!n.computed || n.property.type === 'Literal')) n = n.object;
      const id = n.type === 'Identifier' && shadowAt(ast, parentOf, n.name, n, new Set());
      const local = stateNodes.has(n) || (id && id.start >= fn.body.start && id.end <= fn.body.end);
      if (!local) return { c, why: 'several checks, and this actual is no local name or member path on one' };
      const name = stateNodes.has(n) ? stateNodes.get(n) : n.name;
      if (!roots.includes(name)) roots.push(name);
    }
    for (const c of list) {
      const m = matcherOf(c.node);
      const reads = readsOf([m.actual, ...m.rest], parentOf);
      if (reads.fn) return { c, why: 'a check handing a function, whose names this converter cannot follow' };
      // Every actual here is an app value, so a wanted one too makes the check an identity across the realm.
      if (m.name === 'toBe' && readsOf(m.rest, parentOf).names.some((r) => !r.nodeSide)) return { c, why: IDENTITY };
      const off = reads.names.find((r) => !r.nodeSide && !roots.includes(r.name));
      if (off) return { c, why: `a check whose wanted value reads ${off.name}, which lives in the app: return it beside the actual` };
    }
    const [first, last] = [stmts[0], stmts[stmts.length - 1]];
    // Comment lines above the first check lead its assert, and move with it.
    const statements = fn.body.body;
    const from = statements.indexOf(first) > 0 ? statements[statements.indexOf(first) - 1].end : fn.body.start + 1;
    const gap = text.slice(from, first.start);
    const below = gap.indexOf('\n') < 0 ? -1 : gap.slice(gap.indexOf('\n')).search(/\S/);
    const start = below < 0 ? first.start : from + gap.indexOf('\n') + below;
    list.forEach((c) => edit(c.node, c.fn));
    edits.push({ start, end: last.end, text: () => `return { ${roots.join(', ')} };` });
    lifted.set(fn, (indent) => {
      const shift = indent + 2 - indentAt(first.start);
      const body = shiftText(start, first.start, shift)
        + stmts.map((st, i) => (i === 0 ? '' : shiftText(stmts[i - 1].end, st.start, shift)) + render(st.start, st.end, shift)).join('');
      return `({ ${roots.join(', ')} }) => {\n${' '.repeat(indent + 2)}${body}\n${' '.repeat(indent)}}`;
    });
    return null;
  }

  function liftCase(fn, list, parentOf) {
    list.sort((a, b) => a.node.start - b.node.start);
    const statements = fn.body.type === 'BlockStatement' ? fn.body.body : [];
    const stmts = list.map((c) => {
      const above = parentOf.get(c.node);
      const stmt = above.type === 'AwaitExpression' ? parentOf.get(above) : above;
      return stmt.type === 'ExpressionStatement' && statements.includes(stmt) ? stmt : null;
    });
    const tail = statements.slice(statements.length - list.length);
    const blocked = list.map((c, i) => c.why || (!stmts[i] ? INSIDE : stmts[i] !== tail[i] ? BETWEEN : null));
    let early = false;
    walk(fn.body, (n) => {
      if (n.type === 'ReturnStatement' && !(n.argument && n.argument.type === 'CallExpression' && skips.has(n.argument.callee))) early = true;
      return !isFunction(n);
    });
    if (blocked.some(Boolean) || early) {
      keepAll(fn, list, list.map((c, i) => blocked[i] || (early ? EARLY : BESIDE)));
      return;
    }
    if (list.length === 1) {
      const why = liftOne(fn, list[0], stmts[0], parentOf);
      if (why) keepAll(fn, list, [why]);
      return;
    }
    const failed = liftMany(fn, list, stmts, parentOf);
    if (failed) keepAll(fn, list, list.map((c) => (c === failed.c ? failed.why : BESIDE)));
  }

  return {
    /** Handles one context read `name` at `target`; false leaves it to the plain conversion. */
    maps(name, target, parents) {
      const parent = parents[parents.length - 1];
      if (name === 'skip') {
        skips.add(target);
        return false;
      }
      if (name === 'state') {
        if (!parent || parent.type !== 'MemberExpression' || parent.object !== target || parent.computed) throw new Left('reads state other than as state.<name>, which has no in-app form', target);
        const key = parent.property.name;
        if (!lets.includes(key)) lets.push(key);
        stateNodes.set(parent, key);
        wrote(key, parent);
        edits.push({ start: parent.start, end: parent.end, text: () => key });
        return true;
      }
      if (name === 'waitFor' || helpers.includes(name)) {
        used.add(name);
        wrote(name, target);
        if (target.type === 'MemberExpression') edits.push({ start: target.start, end: target.end, text: () => name });
        if (name === 'waitFor') waitOptions(parent && parent.type === 'CallExpression' && parent.callee === target ? parent : null);
        return true;
      }
      if (HELPERS.includes(name)) throw new Left(unhanded(name, layer), target);
      return false;
    },
    run: (fn) => runs.push(fn),
    // mapChecks' edit and hand: a check is held for the lift, any other edit goes through.
    edit: (node, fn) => (node.type === 'CallExpression' || node.type === 'MemberExpression' ? checks.push({ node, fn }) : edit(node, fn)),
    hand: (why, node) => checks.push({ node, fn: null, why }),
    lift() {
      const parentOf = parentMap(ast);
      const byRun = new Map(runs.map((fn) => [fn, []]));
      const byHome = new Map();
      for (const c of checks) {
        const fn = runs.find((r) => r.start <= c.node.start && c.node.end <= r.end);
        const home = fn ? null : homeOf(c.node, parentOf);
        if (fn) byRun.get(fn).push(c);
        else if (home) byHome.set(home, [...(byHome.get(home) || []), c]);
        else keep(c, c.why || OUTSIDE);
      }
      for (const [fn, list] of byHome) keepAll(fn, list, list.map(() => OUTSIDE));
      for (const [fn, list] of byRun) if (list.length > 0) liftCase(fn, list, parentOf);
    },
    checkFor: (fn, indent) => (lifted.has(fn) ? `, ${lifted.get(fn)(indent)}` : ''),
    state: lets,
    lets: (pad) => lets.map((key) => `${pad}let ${key};`),
    names(uses, kept, standalone) {
      // A layer that hands Node's `require` saw it as a global in the old bodies: a bare read in the spec takes it.
      if (helpers.includes('require') && readsFree(spec, 'require')) used.add('require');
      handed = [...FRAME_WORDS.filter((w) => uses.has(w) || used.has(w)), ...helpers.filter((h) => used.has(h))];
      return { imports: [...(standalone ? [] : ['describe']), 'inApp', ...kept], handed };
    },
    wrap(body, pad) {
      const slice = (n) => text.slice(n.start, n.end);
      const opts = options ? `, { ${keyOf(options)}: ${slice(options.value)} }` : '';
      return `${pad}inApp(${slice(layerProp.value)}${opts}, ({ ${handed.join(', ')} }) => {\n${body}\n${pad}});`;
    },
    finish: (result) => finish(result, hands, ast),
  };
}

// The checks a tree holds: each assert call, each matcher called on an expect, each expect.fail.
function checkCount(tree) {
  let count = 0;
  const expectCall = (n) => n.type === 'CallExpression' && (n.callee.name === 'expect' || (n.callee.type === 'MemberExpression' && n.callee.property.name === 'expect'));
  walk(tree, (n) => {
    if (n.type !== 'CallExpression') return true;
    const callee = n.callee.type === 'MemberExpression' ? n.callee : null;
    let base = callee && callee.object;
    while (base && base.type === 'MemberExpression' && ['not', 'resolves', 'rejects'].includes(base.property.name)) base = base.object;
    if (n.callee.name === 'assert' || (callee && callee.object.name === 'assert') || (base && expectCall(base))
      || (callee && callee.property.name === 'fail' && callee.object.type === 'MemberExpression' && callee.object.property.name === 'expect')) count += 1;
    return true;
  });
  return count;
}

/**
 * The written file with each hand line's mark cut out and its line listed, under the two gates: no check is
 * lost, and every assert or expect left in a case run is a listed hand line. A gate that fails is this converter's bug.
 * @returns {{ text: string, cases: number|null, notes: object[], hands: Array<{line: number, why: string}> }}
 */
function finish({ text, cases, notes }, hands, ast) {
  const lines = new Map();
  const clean = text.replace(MARK, (whole, index, offset) => {
    lines.set(Number(index), text.slice(0, offset).split('\n').length);
    return '';
  });
  const listed = hands.map((hand, index) => {
    if (!lines.has(index)) throw new Error(`convert-suites-inapp: hand line ${index} (${hand.why}) has no place in the written file`);
    return { line: lines.get(index), why: hand.why };
  });
  const tree = acorn.parse(clean, { ecmaVersion: 'latest', sourceType: 'script', allowHashBang: true, locations: true });
  const [written, read] = [checkCount(tree), checkCount(ast)];
  if (written < read) throw new Error(`convert-suites-inapp: the written file holds ${written} checks of ${read}`);
  const handLines = new Set(listed.map((hand) => hand.line));
  walk(tree, (n) => {
    if (n.type !== 'CallExpression' || n.callee.name !== 'test') return true;
    const rest = n.arguments.slice(1);
    const run = rest[0] && rest[0].type === 'ObjectExpression' ? rest[1] : rest[0];
    walk(run, (m) => {
      if (m.type === 'Identifier' && (m.name === 'assert' || m.name === 'expect') && !handLines.has(m.loc.start.line)) {
        throw new Error(`convert-suites-inapp: line ${m.loc.start.line} checks inside a case run with no hand line`);
      }
      return true;
    });
    return false;
  });
  return {
    text: clean, cases, notes, hands: listed,
  };
}

module.exports = { inAppOf };
