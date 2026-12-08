/**
 * The test-child stdout guard (#321, shared from devkit in #356): inside a
 * `node --test` child, the pipe that carries the runner's v8 frames carries
 * NOTHING else — console output goes to stderr instead. Outside a runner child
 * the guard is inert, and a second load leaves the first application alone.
 *
 * Run: node --test test/stdout-guard.test.js
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const GUARD = path.join(__dirname, '..', 'src', 'test', 'stdout-guard.js');

// A frame-shaped Buffer (the reporter's own writes) plus the kind of line the
// manage walk prints — box drawing is what makes the parser's signed length
// negative when it lands behind a frame.
const SCRIPT = `
  console.log('─── [1/2] website ───');
  process.stdout.write('  → a direct write\\n');
  process.stdout.write(Buffer.from([0xff, 0x0f, 0x00, 0x01]));
`;

/** Run SCRIPT under the guard with the given env, capturing both streams raw; `assert` is the one the case hands in. */
function run(env) {
  const result = spawnSync(process.execPath, ['--require', GUARD, '-e', SCRIPT], {
    env: { ...process.env, ...env },
  });
  assert.strictEqual(result.status, 0, result.stderr?.toString());
  return result;
}

describe('stdout-guard', () => {
  test('stdout-guard: in a runner child, stdout carries the frame bytes alone', () => {
    const { stdout, stderr } = run({ NODE_TEST_CONTEXT: 'child-v8' });

    assert.deepStrictEqual([...stdout], [0xff, 0x0f, 0x00, 0x01]);
    assert.match(stderr.toString(), /─── \[1\/2\] website ───/);
    assert.match(stderr.toString(), /→ a direct write/);
  });

  test('stdout-guard: a spawned child inherits stderr in place of the frame pipe', () => {
    // `stdio: 'inherit'` would hand the grandchild our fd 1 — output this process
    // cannot patch, landing straight in the frames.
    const spawner = `
    const { spawnSync } = require('node:child_process');
    spawnSync(process.execPath, ['-e', "process.stdout.write('grandchild ─ line\\\\n')"], { stdio: 'inherit' });
    process.stdout.write(Buffer.from([0xff, 0x0f]));
  `;
    const result = spawnSync(process.execPath, ['--require', GUARD, '-e', spawner], {
      env: { ...process.env, NODE_TEST_CONTEXT: 'child-v8' },
    });

    assert.strictEqual(result.status, 0, result.stderr.toString());
    assert.deepStrictEqual([...result.stdout], [0xff, 0x0f]);
    assert.match(result.stderr.toString(), /grandchild ─ line/);
  });

  test('stdout-guard: outside a runner child it leaves stdout alone', () => {
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const result = spawnSync(process.execPath, ['--require', GUARD, '-e', SCRIPT], { env });

    assert.strictEqual(result.status, 0, result.stderr.toString());
    assert.match(result.stdout.toString(), /─── \[1\/2\] website ───/);
    assert.strictEqual(result.stderr.toString(), '');
  });

  test('stdout-guard: loading it twice re-applies nothing', () => {
    // Every wired package preloads the same file, but a suite can reach the guard
    // a second way (its own require, a vendored copy) — the second application
    // would wrap the ALREADY guarded stdout.write, stacking a layer per load.
    const reload = `
    const first = process.stdout.write;
    delete require.cache[require.resolve(${JSON.stringify(GUARD)})];
    require(${JSON.stringify(GUARD)});
    process.stderr.write(String(process.stdout.write === first) + '\\n');
    process.stdout.write(Buffer.from([0xff, 0x0f]));
  `;
    const result = spawnSync(process.execPath, ['--require', GUARD, '-e', reload], {
      env: { ...process.env, NODE_TEST_CONTEXT: 'child-v8' },
    });

    assert.strictEqual(result.status, 0, result.stderr.toString());
    assert.match(result.stderr.toString(), /^true$/m);
    assert.deepStrictEqual([...result.stdout], [0xff, 0x0f]);
  });
});
