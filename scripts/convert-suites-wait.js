/**
 * The waitFor form, for `scripts/convert-suites.js`: a case's
 * `await <waitFor>(check, ms?, interval?)` as a statement, or its answer
 * checked truthy, becomes the case's own `t.waitFor` on a check whose every
 * answer asserts. Both look again on a throw and reject on a timeout.
 */
const { Left, walk, isFunction } = require('./convert-suites-ast.js');
const { par } = require('./convert-suites-checks.js');

const booleanish = (n) => /^(Identifier|MemberExpression|Literal)$/.test(n.type) || (n.type === 'UnaryExpression' && n.operator === '!')
  || (n.type === 'BinaryExpression' && /^([<>]=?|[!=]==?|in|instanceof)$/.test(n.operator))
  || (n.type === 'LogicalExpression' && booleanish(n.left) && booleanish(n.right));

/**
 * Rewrites one read of the context's `waitFor`, or throws a `Left` for a form `t.waitFor` answers differently.
 * @param {object} target - The read: `ctx.waitFor`, or a destructured `waitFor`.
 * @param {object[]} parents - Its ancestors, nearest last.
 * @param {Function} isExpect - Whether a node is the context's own `expect` as a callee.
 * @param {object} o - `edit(node, fn)`, `wrote(name, node)`, `uses` (the names the file imports), `waitDone` (expect callees this took).
 */
function mapWaitFor(target, parents, isExpect, { edit, wrote, uses, waitDone }) {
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

module.exports = { mapWaitFor };
