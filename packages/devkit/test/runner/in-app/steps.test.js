// steps(): the wrapper a flow's cases share, so a failed step skips the steps
// after it. Each case writes a small suite to scratch and runs it under the
// kit's runner, since the claim is about what that run reports.

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, runKitFixture, marked } = require('@omega.js/devkit/test');

const DOOR = require.resolve('@omega.js/devkit/test');

/**
 * Run one scratch suite, `<body>` under a require of the door, through the kit's runner.
 * @param {string} body - the suite's cases
 * @returns {{status: number, output: string, lines: string[]}} the run
 */
function runFlow(body) {
  const dir = mkTmp('steps-');
  fs.writeFileSync(path.join(dir, 'flow.test.js'), `const { test, steps } = require(${JSON.stringify(DOOR)});\n${body}`);
  return runKitFixture(dir);
}

describe('steps()', () => {
  test('a failed second step skips the third with its reason, and the run is red', () => {
    const { status, output } = runFlow(`
const step = steps();
test('first', step(async () => {}));
test('second', step(async () => { throw new Error('the second step broke'); }));
test('third', step(async () => { console.log('the third step ran'); }));
`);
    assert.strictEqual(status, 1, output);
    assert.ok(marked(output, '✓', 'first'), output);
    assert.ok(marked(output, '✗', 'second'), output);
    assert.ok(marked(output, '⊘', 'third: an earlier step failed'), output);
    assert.ok(!output.includes('the third step ran'));
  });

  test('steps that all pass all run, and the run is green', () => {
    const { status, output } = runFlow(`
const step = steps();
let reached = 0;
test('first', step(async () => { reached += 1; }));
test('second', step(async () => { reached += 1; }));
test('third', step(async () => { if (reached !== 2) throw new Error('reached ' + reached); }));
`);
    assert.strictEqual(status, 0, output);
    assert.ok(marked(output, '✓', 'first'), output);
    assert.ok(marked(output, '✓', 'second'), output);
    assert.ok(marked(output, '✓', 'third'), output);
  });

  test('a step that skips itself stops the flow, each later step skipping with its reason', () => {
    const { status, output } = runFlow(`
const step = steps();
test('first', step(async () => {}));
test('second', step(async (t) => { t.skip('no card on file'); }));
test('third', step(async () => { console.log('the third step ran'); }));
`);
    assert.strictEqual(status, 0, output);
    assert.ok(marked(output, '✓', 'first'), output);
    assert.ok(marked(output, '⊘', 'second: no card on file'), output);
    assert.ok(marked(output, '⊘', 'third: no card on file'), output);
    assert.ok(!output.includes('the third step ran'));
  });

  test('a step Node ends on its timeout stops the flow', () => {
    const { status, output } = runFlow(`
const step = steps();
test('first', step(async () => {}));
test('second', { timeout: 100 }, step(async () => { await new Promise((resolve) => setTimeout(resolve, 1000)); }));
test('third', step(async () => {}));
`);
    assert.strictEqual(status, 1, output);
    assert.ok(marked(output, '✗', 'second'), output);
    assert.ok(marked(output, '⊘', 'third: an earlier step failed'), output);
  });

  test('a step whose t.after function throws stops the flow, and the run is red', () => {
    const { status, output } = runFlow(`
const step = steps();
test('first', step(async () => {}));
test('second', step(async (t) => { t.after(() => { throw new Error('the close broke'); }); }));
test('third', step(async () => {}));
`);
    assert.strictEqual(status, 1, output);
    assert.ok(marked(output, '⊘', 'third: an earlier step failed'), output);
  });

  test('a step skipped by its skip option stops nothing', () => {
    const { status, output } = runFlow(`
const step = steps();
test('first', step(async () => {}));
test('second', { skip: 'not on this machine' }, step(async () => {}));
test('third', step(async () => {}));
`);
    assert.strictEqual(status, 0, output);
    assert.ok(marked(output, '⊘', 'second: not on this machine'), output);
    assert.ok(marked(output, '✓', 'third'), output);
  });

  test('a failure under one wrapper skips none of the cases of another', () => {
    const { status, output } = runFlow(`
const checkout = steps();
const signup = steps();
test('checkout pays', checkout(async () => { throw new Error('the card was declined'); }));
test('signup opens', signup(async () => {}));
test('checkout sends the receipt', checkout(async () => {}));
test('signup confirms', signup(async () => {}));
`);
    assert.strictEqual(status, 1, output);
    assert.ok(marked(output, '✗', 'checkout pays'), output);
    assert.ok(marked(output, '✓', 'signup opens'), output);
    assert.ok(marked(output, '⊘', 'checkout sends the receipt: an earlier step failed'), output);
    assert.ok(marked(output, '✓', 'signup confirms'), output);
  });
});
