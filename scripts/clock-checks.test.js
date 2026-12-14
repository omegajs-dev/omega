/**
 * clock-checks: no suite passes or fails by how long something took
 * (docs/shared/testing.md § Mirrored suite shape). The planted lines say what
 * clock-checks.js catches and what it lets pass; the last case reads the repo.
 *
 * Run: npm test -- scripts/clock-checks.test.js
 */
const assert = require('node:assert/strict');
const { describe, test, trackedFiles } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');
const { clockChecks } = require('./clock-checks.js');

const ROOT = path.join(__dirname, '..');

// Each shape, and the suite text that holds it: the assertion to catch is the last line.
const CAUGHT = {
  'a difference in the assertion': ['const started = Date.now();', 'assert.ok(Date.now() - started < 2000);'],
  'a difference kept under a name': ['const started = performance.now();', 'const took = (performance.now() - started) / 1000;', 'assert.strictEqual(took >= 150, true);'],
  'a difference in an object the assertion compares': ['const started = Date.now();', 'assert.deepStrictEqual({ status, quick: Date.now() - started < 2000 }, { status: 0, quick: true });'],
  'a difference a helper makes from its parameter': ['const since = (at) => Date.now() - at;', 'const started = Date.now();', 'assert.ok(since(started) < 2000);'],
  'a difference a helper answers in an object': [
    'async function timed(run) { const at = Date.now(); await run(); return { took: Date.now() - at }; }',
    'test("a", async () => { const result = await timed(work);',
    'assert.ok(result.took < 900); });',
  ],
  'a difference an in-app run hands its check': ['test("flush", step(async () => { const at = Date.now(); return { took: Date.now() - at }; }), ({ took }) => {', 'assert.ok(took < 1250); });'],
  'readings a listener kept': ['const at = {};', 'const note = (name) => { at[name] = Date.now(); };', 'assert.ok(at.end - at.start < 3000);'],
  'a deadline in the assertion': ['const started = Date.now();', 'assert.ok(Date.now() < started + 2000);'],
  'an hrtime difference': ['const started = process.hrtime.bigint();', 'assert(process.hrtime.bigint() - started < 5n);'],
  'an hrtime pair': ['const started = process.hrtime();', 'assert.equal(process.hrtime(started)[0], 0);'],
  'a real clock beside a case that moves its own': [
    'test("a", (t) => { t.mock.timers.enable({ apis: ["Date"] }); });',
    'test("b", (t) => { t.mock.timers.enable({ apis: ["setTimeout"] }); const at = Date.now();',
    'assert.ok(Date.now() - at < 50); });',
  ],
};

const FAIR = {
  'a wait loop\'s own limit and a time printed for a person': [
    'const started = Date.now();',
    'while (!ready() && Date.now() - started < 5000) look();',
    'assert.ok(ready(), `not ready after ${Date.now() - started}ms`);',
    'assert.equal(typeof (Date.now() - started), "number");',
  ],
  'a due date the suite seeded, read back against now': [
    'const now = Math.floor(Date.now() / 1000);',
    'save({ sendAt: now + 86400, created: { timestampUNIX: now } });',
    'const saved = load();',
    'assert.ok(saved.sendAt - now >= 23 * 3600);',
    'assert.ok(saved.created.timestampUNIX - Math.floor(Date.now() / 1000) < 60);',
  ],
  'a due date the suite holds, read against now': [
    'const seed = { expires: Date.now() + 86400000 };',
    'assert.ok(seed.expires > Date.now());',
    'assert.ok(seed.expires - Date.now() > 0);',
  ],
  'a difference on the clock the case moves': [
    'test("a", (t) => { t.mock.timers.enable({ apis: ["Date"] }); const at = Date.now(); t.mock.timers.tick(50);',
    'assert.equal(Date.now() - at, 50); });',
    'describe("b", () => { beforeEach(() => mock.timers.enable()); test("c", () => { const at = Date.now();',
    'assert.equal(Date.now() - at, 0); }); });',
  ],
  'another value under a timing variable\'s name': [
    'test("a", () => { const started = Date.now(); const took = Date.now() - started; console.log(took); });',
    'test("b", () => { const { started, took } = totals(); assert.ok(took < 5); assert.ok(row.started - row.took > 0); });',
    'assert.equal(session.took, 3);',
  ],
};

describe('clock-checks', () => {
  for (const [what, lines] of Object.entries(CAUGHT)) {
    test(`fails, naming its line: ${what}`, () => {
      assert.deepStrictEqual(clockChecks(lines.join('\n')), [lines.length]);
    });
  }

  for (const [what, lines] of Object.entries(FAIR)) {
    test(`passes: ${what}`, () => {
      assert.deepStrictEqual(clockChecks(lines.join('\n')), []);
    });
  }

  test('no suite in the repo checks how long something took', () => {
    const suites = trackedFiles(ROOT, [':(glob)**/*.test.[cm]js', ':(glob)**/*.test.js']).filter((file) => fs.existsSync(path.join(ROOT, file)));
    const found = suites.flatMap((file) => clockChecks(fs.readFileSync(path.join(ROOT, file), 'utf8')).map((line) => `${file}:${line}`));

    assert.ok(suites.length > 0, 'the listing found the suites');
    assert.deepStrictEqual(found, [], 'an assertion checks a measured time: prove which limit, signal or order ended the wait instead');
  });
});
