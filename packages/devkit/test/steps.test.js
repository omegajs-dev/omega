// steps(): the wrapper a flow's cases share, so a failed step skips the steps
// after it. Each case writes a small suite to scratch and runs it under the
// kit's runner, since the claim is about what that run reports.

const fs = require('node:fs');
const path = require('node:path');
const { describe, test, expect, mkTmp, run } = require('@omega.js/devkit/test');

const DOOR = require.resolve('@omega.js/devkit/test');
const KIT_BIN = path.join(path.dirname(require.resolve('workkit-core/test')), '..', 'bin', 'workkit.js');

/**
 * Run one scratch suite, `<body>` under a require of the door, through the kit's runner.
 * @param {string} body - the suite's cases
 * @returns {{status: number, output: string, lines: string[]}} the run, each line trimmed
 */
function runFlow(body) {
  const dir = mkTmp('steps-');
  fs.writeFileSync(path.join(dir, 'flow.test.js'), `const { test, steps } = require(${JSON.stringify(DOOR)});\n${body}`);
  const { status, output } = run(process.execPath, [KIT_BIN, 'test'], { cwd: dir, env: { ...process.env, NO_COLOR: '1' } });
  return { status, output, lines: output.split('\n').map((line) => line.trim()) };
}

describe('steps()', () => {
  test('a failed second step skips the third with its reason, and the run is red', () => {
    const { status, output, lines } = runFlow(`
const step = steps();
test('first', step(async () => {}));
test('second', step(async () => { throw new Error('the second step broke'); }));
test('third', step(async () => { console.log('the third step ran'); }));
`);
    expect(status, output).toBe(1);
    expect(lines, output).toContain('✓ first');
    expect(lines, output).toContain('✗ second');
    expect(lines, output).toContain('⊘ third: an earlier step failed');
    expect(output).not.toContain('the third step ran');
  });

  test('steps that all pass all run, and the run is green', () => {
    const { status, output, lines } = runFlow(`
const step = steps();
let reached = 0;
test('first', step(async () => { reached += 1; }));
test('second', step(async () => { reached += 1; }));
test('third', step(async () => { if (reached !== 2) throw new Error('reached ' + reached); }));
`);
    expect(status, output).toBe(0);
    expect(lines, output).toContain('✓ first');
    expect(lines, output).toContain('✓ second');
    expect(lines, output).toContain('✓ third');
  });

  test('a step that skips itself stops the flow, each later step skipping with its reason', () => {
    const { status, output, lines } = runFlow(`
const step = steps();
test('first', step(async () => {}));
test('second', step(async (t) => { t.skip('no card on file'); }));
test('third', step(async () => { console.log('the third step ran'); }));
`);
    expect(status, output).toBe(0);
    expect(lines, output).toContain('✓ first');
    expect(lines, output).toContain('⊘ second: no card on file');
    expect(lines, output).toContain('⊘ third: no card on file');
    expect(output).not.toContain('the third step ran');
  });

  test('a step Node ends on its timeout stops the flow', () => {
    const { status, output, lines } = runFlow(`
const step = steps();
test('first', step(async () => {}));
test('second', { timeout: 100 }, step(async () => { await new Promise((resolve) => setTimeout(resolve, 1000)); }));
test('third', step(async () => {}));
`);
    expect(status, output).toBe(1);
    expect(lines, output).toContain('✗ second');
    expect(lines, output).toContain('⊘ third: an earlier step failed');
  });

  test('a step whose t.after function throws stops the flow, and the run is red', () => {
    const { status, output, lines } = runFlow(`
const step = steps();
test('first', step(async () => {}));
test('second', step(async (t) => { t.after(() => { throw new Error('the close broke'); }); }));
test('third', step(async () => {}));
`);
    expect(status, output).toBe(1);
    expect(lines, output).toContain('⊘ third: an earlier step failed');
  });

  test('a step skipped by its skip option stops nothing', () => {
    const { status, output, lines } = runFlow(`
const step = steps();
test('first', step(async () => {}));
test('second', { skip: 'not on this machine' }, step(async () => {}));
test('third', step(async () => {}));
`);
    expect(status, output).toBe(0);
    expect(lines, output).toContain('⊘ second: not on this machine');
    expect(lines, output).toContain('✓ third');
  });

  test('a failure under one wrapper skips none of the cases of another', () => {
    const { status, output, lines } = runFlow(`
const checkout = steps();
const signup = steps();
test('checkout pays', checkout(async () => { throw new Error('the card was declined'); }));
test('signup opens', signup(async () => {}));
test('checkout sends the receipt', checkout(async () => {}));
test('signup confirms', signup(async () => {}));
`);
    expect(status, output).toBe(1);
    expect(lines, output).toContain('✗ checkout pays');
    expect(lines, output).toContain('✓ signup opens');
    expect(lines, output).toContain('⊘ checkout sends the receipt: an earlier step failed');
    expect(lines, output).toContain('✓ signup confirms');
  });
});
