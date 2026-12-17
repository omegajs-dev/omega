/**
 * The syntax-tree reads `scripts/convert-suites.js` stands on: a walk, the
 * bindings of a file and of its module scope, the scopes that rebind a name,
 * and the references a function makes to one, with `Left`, the error a file
 * the converter leaves is thrown as. Read-only; nothing here edits. Its
 * string walk, `scriptStrings`, is how the tracking-mark guard
 * (`scripts/tracking-marks.js`) reads a script's printed text.
 */

const acorn = require('acorn');

/**
 * The tree of a script's `text`, each node with its line: an ES module where a line opens with an import or an export.
 * `onComment(block, value, start, end)` hears each comment, acorn's own callback.
 */
function parseScript(text, { onComment } = {}) {
  const sourceType = /^(?:import|export)\s/m.test(text) ? 'module' : 'commonjs';
  return acorn.parse(text, { ecmaVersion: 'latest', sourceType, allowHashBang: true, locations: true, onComment });
}

/** A file the converter leaves for a hand: `why`, at the line of `node`. */
class Left extends Error {
  constructor(why, node) {
    super(why);
    this.line = node && node.loc ? node.loc.start.line : 1;
    this.at = node ? node.start : 0;
  }
}

/**
 * Each string literal and template element of a script's `text`, as `{ line, value }` (the cooked value), in reading order.
 * Comments, names and regular expressions are not strings, so none is read.
 */
function scriptStrings(text) {
  const strings = [];
  walk(parseScript(text), (node) => {
    const value = node.type === 'TemplateElement' ? node.value.cooked : node.type === 'Literal' && node.value;
    if (typeof value === 'string') strings.push({ at: node.start, line: node.loc.start.line, value });
  });
  return strings.sort((a, b) => a.at - b.at).map(({ line, value }) => ({ line, value }));
}

// Whether `node` is a `require(...)` call of a specifier `accepts` takes.
const requires = (node, accepts) => Boolean(node && node.type === 'CallExpression' && node.callee.name === 'require'
  && node.arguments[0] && accepts(String(node.arguments[0].value)));

function children(node) {
  const out = [];
  for (const key of Object.keys(node)) {
    const value = node[key];
    if (Array.isArray(value)) value.forEach((child) => child && typeof child.type === 'string' && out.push(child));
    else if (value && typeof value.type === 'string') out.push(value);
  }
  return out;
}

// Calls `visit(node, parents)` depth first; a `false` answer skips that node's children.
function walk(node, visit, parents = []) {
  if (visit(node, parents) === false) return;
  for (const child of children(node)) walk(child, visit, [...parents, node]);
}

function finds(node, test) {
  let found = false;
  walk(node, (n) => {
    if (test(n)) found = true;
    return !found;
  });
  return found;
}

// Each node's parent, for a read that climbs from a node.
function parentMap(ast) {
  const parents = new Map();
  walk(ast, (node, above) => {
    parents.set(node, above[above.length - 1]);
  });
  return parents;
}

const isFunction = (node) => /Function/.test(node.type);

// Whether a node with these ancestors sits in a loop statement, so it runs a count of times no read knows.
const inLoop = (parents) => parents.some((p) => /^(For|ForIn|ForOf|While|DoWhile)Statement$/.test(p.type));

function patternNames(pattern, out = []) {
  if (!pattern) return out;
  if (pattern.type === 'Identifier') out.push(pattern);
  else if (pattern.type === 'ObjectPattern') pattern.properties.forEach((p) => patternNames(p.type === 'RestElement' ? p.argument : p.value, out));
  else if (pattern.type === 'ArrayPattern') pattern.elements.forEach((e) => patternNames(e, out));
  else if (pattern.type === 'AssignmentPattern') patternNames(pattern.left, out);
  else if (pattern.type === 'RestElement') patternNames(pattern.argument, out);
  return out;
}

// The module scope's own bindings: its declarations and functions, by name.
function topBindings(ast) {
  return ast.body.flatMap((s) => {
    if (s.type === 'VariableDeclaration') return s.declarations.flatMap((d) => patternNames(d.id));
    return (s.type === 'FunctionDeclaration' || s.type === 'ClassDeclaration') && s.id ? [s.id] : [];
  });
}

// The module-scope function `name` names, or null.
function topFunction(ast, name) {
  for (const s of ast.body) {
    if (s.type === 'FunctionDeclaration' && s.id.name === name) return s;
    const d = s.type === 'VariableDeclaration' && s.declarations.find((x) => x.id.type === 'Identifier' && x.id.name === name);
    if (d && d.init && isFunction(d.init)) return d.init;
  }
  return null;
}

// Every binding identifier in the tree.
function bindings(ast) {
  const out = [];
  walk(ast, (node) => {
    if (node.type === 'VariableDeclarator') out.push(...patternNames(node.id));
    if (isFunction(node)) out.push(...(node.id ? [node.id] : []), ...node.params.flatMap((p) => patternNames(p)));
    if (node.type === 'ClassDeclaration' && node.id) out.push(node.id);
    if (node.type === 'CatchClause') out.push(...patternNames(node.param));
  });
  return out;
}

// Whether `node` opens a scope that binds `name` again.
function rebinds(node, name) {
  const binds = (pattern) => patternNames(pattern).some((id) => id.name === name);
  const declares = (s) => (s.type === 'VariableDeclaration' && s.declarations.some((d) => binds(d.id)))
    || ((s.type === 'FunctionDeclaration' || s.type === 'ClassDeclaration') && s.id && s.id.name === name);
  if (isFunction(node)) return node.params.some(binds) || (node.body.type === 'BlockStatement' && node.body.body.some(declares));
  if (node.type === 'BlockStatement') return node.body.some(declares);
  if (node.type === 'CatchClause') return binds(node.param);
  const head = node.type === 'ForStatement' ? node.init : /^For(In|Of)Statement$/.test(node.type) ? node.left : null;
  return Boolean(head && head.type === 'VariableDeclaration' && declares(head));
}

// The references to `name` in `fn`'s body: each with its ancestors (`fn` first) and whether a nested function holds it.
function refsOf(fn, name) {
  const refs = [];
  walk(fn.body, (node, parents) => {
    if (node !== fn.body && rebinds(node, name)) return false;
    if (node.type !== 'Identifier' || node.name !== name) return true;
    const parent = parents[parents.length - 1];
    if (parent.type === 'MemberExpression' && parent.property === node && !parent.computed) return true;
    if (parent.type === 'Property' && parent.key === node && !parent.computed) return true;
    if (parent.type === 'VariableDeclarator' && parent.id === node) return true;
    refs.push({ node, parents, nested: parents.slice(1).some(isFunction) });
    return true;
  }, [fn]);
  return refs;
}

// What statements bind in the function around them, outside any nested function: each `var`, and each
// plain function declaration, which sloppy mode binds there even from inside a block.
function liftedNames(statements) {
  const out = [];
  for (const statement of statements) {
    walk(statement, (node) => {
      if (node.type === 'FunctionDeclaration' && !node.async && !node.generator) out.push({ id: node.id, kind: 'function' });
      if (isFunction(node)) return false;
      if (node.type === 'VariableDeclaration' && node.kind === 'var') out.push(...node.declarations.flatMap((d) => patternNames(d.id)).map((id) => ({ id, kind: 'var' })));
      return true;
    });
  }
  return out;
}

// The node whose range a binding identifier's name covers: a function, a block, a loop head, a catch, or the program.
function scopeOf(id, parentOf) {
  for (let node = id, parent = parentOf.get(id); parent; node = parent, parent = parentOf.get(parent)) {
    if (isFunction(parent) && parent.params.some((p) => patternNames(p).includes(id))) return parent;
    if (isFunction(parent) && parent.id === id) return parent.type === 'FunctionDeclaration' ? parentOf.get(parent) : parent;
    if ((parent.type === 'ClassDeclaration' && parent.id === id) || (parent.type === 'CatchClause' && parent.param === node)) {
      return parent.type === 'CatchClause' ? parent : parentOf.get(parent);
    }
    if (parent.type === 'VariableDeclaration' && parent.kind !== 'var') return parentOf.get(parent);
    if (parent.type === 'VariableDeclaration') {
      let holder = parentOf.get(parent);
      while (holder.type !== 'Program' && !isFunction(holder)) holder = parentOf.get(holder);
      return holder;
    }
  }
  return null;
}

// The binding of `name`, other than the module scope's and those in `skip`, whose scope holds `node`; else null.
function shadowAt(ast, parentOf, name, node, skip) {
  return bindings(ast).find((id) => {
    if (id.name !== name || skip.has(id)) return false;
    const scope = scopeOf(id, parentOf);
    return scope && scope.type !== 'Program' && scope.start <= node.start && node.end <= scope.end;
  }) || null;
}

const ERROR_CLASSES = ['Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'EvalError', 'URIError', 'AggregateError'];

// What a name a check is handed provably holds: `class` (a built-in error class or a module-scope class
// extending one), `regex` or `string` (every binding of it that literal kind), else null.
function matcherKind(ast, name) {
  if (ERROR_CLASSES.includes(name)) return 'class';
  const own = ast.body.find((s) => s.type === 'ClassDeclaration' && s.id.name === name);
  if (own) {
    const parent = own.superClass && own.superClass.type === 'Identifier' && own.superClass.name !== name && own.superClass.name;
    return parent && matcherKind(ast, parent) === 'class' ? 'class' : null;
  }
  const declared = [];
  walk(ast, (node) => {
    if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier' && node.id.name === name) declared.push(node.init);
  });
  const kindOf = (init) => (!init ? null : init.regex ? 'regex'
    : (init.type === 'Literal' && typeof init.value === 'string') || init.type === 'TemplateLiteral' ? 'string' : null);
  const kinds = new Set(declared.map(kindOf));
  const everyBinding = bindings(ast).filter((id) => id.name === name).length;
  return declared.length > 0 && declared.length === everyBinding && kinds.size === 1 ? [...kinds][0] : null;
}

module.exports = {
  parseScript, scriptStrings, Left, requires, walk, finds, parentMap, isFunction, inLoop, patternNames, topBindings, topFunction, bindings, scopeOf, rebinds, refsOf, liftedNames, shadowAt, matcherKind,
};
