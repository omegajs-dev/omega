/**
 * The backend's forms, for `scripts/convert-suites.js`: a case or suite hook
 * that read the emulator's helpers from its context takes them from the backend
 * door's `emulator()` at the top of its body, its `http` signed in as its
 * persona through `http.as`; and a spec wrapped in `withScratchHome` unwraps,
 * the file taking devkit's `temp-home` for its own process in its place.
 */
const { Left, refsOf } = require('./convert-suites-ast.js');
const { EMULATOR, DEFINE_CASES } = require('./convert-suites-doors.js');

// The requests a signed client, `http.as(persona)`, answers.
const REQUESTS = ['get', 'post', 'put', 'delete'];
const SCRATCH_HOME = /(^|\/)_scratch-home(\.js)?$/;

/**
 * The persona a function's `http` signs in as: the first `auth` key given (the case's, then its
 * spec's), else `none`.
 * @param {...object} keys - `auth` properties, or nothing.
 * @returns {string}
 */
function personaOf(...keys) {
  const key = keys.find(Boolean);
  if (!key) return 'none';
  if (key.value.type !== 'Literal' || typeof key.value.value !== 'string') {
    throw new Left('an auth persona that is not a string written in place, which http.as needs', key);
  }
  return key.value.value;
}

/**
 * Checks each read of `http` against the persona: the one client a file shares never has its auth
 * set, and a signed client answers only the four requests. Throws a `Left` at the first that breaks.
 * @param {Array<{node: object, parent: object, grand: object}>} reads - Each read and its two nearest ancestors.
 * @param {string} persona - The persona its `http` signs in as; `none` is the unsigned client.
 */
function checkHttp(reads, persona) {
  for (const { node, parent, grand } of reads) {
    const member = parent.type === 'MemberExpression' && parent.object === node && !parent.computed ? parent.property.name : null;
    if (member === 'setAuth') throw new Left('sets the auth of http, which the one client of the file would carry into the next case', node);
    if (persona !== 'none' && (!REQUESTS.includes(member) || grand.type !== 'CallExpression' || grand.callee !== parent)) {
      throw new Left(`reads http other than as a request, where http.as('${persona}') answers only get, post, put and delete`, node);
    }
  }
}

/**
 * The lines that bind `names` from `emulator()`, `http` signed in as `persona`.
 * @param {string[]} names - The helpers a function reads, each one of `EMULATOR`.
 * @param {string} persona - The persona its `http` signs in as; `none` is the unsigned client.
 * @returns {string[]} One destructure of the plain helpers, and one line for a signed `http`; each when needed.
 */
function emulatorLines(names, persona) {
  const signed = persona !== 'none' && names.includes('http');
  const plain = EMULATOR.filter((name) => names.includes(name) && !(signed && name === 'http'));
  return [
    ...(plain.length > 0 ? [`const { ${plain.join(', ')} } = await emulator();`] : []),
    ...(signed ? [`const http = (await emulator()).http.as('${persona.replace(/[\\']/g, '\\$&')}');`] : []),
  ];
}

/**
 * The edits that open `fn` on `lines`: a block body gains them first, an expression body becomes a
 * block returning it, and the function turns async (a method's async word is the caller's to write).
 * Throws a `Left` for an arrow body in parentheses.
 * @param {object} o
 * @param {object} o.fn - The function node.
 * @param {boolean} o.method - Whether it is written as a method.
 * @param {string[]} o.lines - The lines `emulatorLines` answered.
 * @param {string} o.text - The file's text.
 * @param {object[]} o.edits - The editor's edits, which this pushes onto.
 * @param {Function} o.indentAt - The editor's indent of the line holding a position.
 */
function openOnEmulator({ fn, method, lines, text, edits, indentAt }) {
  if (!fn.async && !method) edits.push({ start: fn.start, end: fn.start, text: () => 'async ' });
  const { body } = fn;
  if (body.type !== 'BlockStatement') {
    if (/\(\s*$/.test(text.slice(text.lastIndexOf('=>', body.start) + 2, body.start))) {
      throw new Left('an arrow body in parentheses, which this converter cannot open on emulator()', fn);
    }
    edits.push({ start: body.start, end: body.start, text: () => `{ ${lines.join(' ')} return ` }, { start: body.end, end: body.end, text: () => '; }' });
    return;
  }
  const first = body.start + 1 + text.slice(body.start + 1).match(/^\s*/)[0].length;
  const ownLine = text.slice(body.start + 1, first).includes('\n');
  edits.push({
    start: body.start + 1,
    end: body.start + 1,
    text: (shift) => (ownLine ? lines.map((line) => `\n${' '.repeat(indentAt(first) + shift)}${line}`).join('') : ` ${lines.join(' ')}`),
  });
}

/**
 * A spec `call` wrapping in the backend suites' `withScratchHome`, which took a scratch home around
 * the suite. The kit runs each file in its own process, so devkit's `temp-home`, a scratch home for
 * the process, takes the wrapper's require's place.
 * @param {object} o - `ast`, `call`, and `defineCasesFrom`, the specifier the file took defineCases from.
 * @returns {object|null} `{ spec, decl, id, line }`: the spec inside, the require statement, its binding and the line replacing it; null when `call` is no such wrapper.
 */
function unwrapScratchHome({ ast, call, defineCasesFrom }) {
  if (call.type !== 'CallExpression' || call.callee.type !== 'Identifier' || call.callee.name !== 'withScratchHome') return null;
  const decl = ast.body.find((s) => s.type === 'VariableDeclaration' && s.declarations.length === 1 && s.declarations[0].init
    && s.declarations[0].init.type === 'CallExpression' && s.declarations[0].init.callee.name === 'require'
    && SCRATCH_HOME.test(String(s.declarations[0].init.arguments[0] && s.declarations[0].init.arguments[0].value)));
  const pattern = decl && decl.declarations[0].id;
  const [only] = pattern && pattern.type === 'ObjectPattern' ? pattern.properties : [];
  if (!only || pattern.properties.length !== 1 || !only.shorthand || only.key.name !== 'withScratchHome') return null;
  if (call.arguments.length !== 1 || call.arguments[0].type !== 'ObjectExpression') throw new Left('a withScratchHome given other than a spec written in place', call);
  if (refsOf({ body: ast }, 'withScratchHome').filter((ref) => ref.node.start >= decl.end || ref.node.end <= decl.start).length !== 1) throw new Left('reads withScratchHome other than as the wrapper of its spec', call);
  if (!DEFINE_CASES.test(defineCasesFrom)) throw new Left('a withScratchHome in a file whose devkit this converter cannot name for temp-home', call);
  const quote = decl.declarations[0].init.arguments[0].raw[0];
  const line = `require(${quote}${defineCasesFrom.replace(DEFINE_CASES, '$1temp-home$2')}${quote});`;
  return { spec: call.arguments[0], decl, id: only.value, line };
}

module.exports = {
  personaOf, checkHttp, emulatorLines, openOnEmulator, unwrapScratchHome,
};
