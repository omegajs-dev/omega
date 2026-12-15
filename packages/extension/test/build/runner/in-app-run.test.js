/**
 * In-app files on a scratch extension target, run once by the real `omega test`:
 * the background, view and boot-with-view drivers each carry their cases'
 * events to the kit by name, a Node check fails with Node's message, a value
 * that is not plain JSON fails naming its path, and an app that ends early fails
 * every case it had not reported. The fixtures sit in `_in-app/`; beside them run
 * an `.mjs` and a `.cjs` suite per harness layer, written here.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {
  describe, test, before, marked, fileBlock, VERB_TIMEOUT, VERB_CASE_TIMEOUT,
} = require('@omega.js/extension/test');
const { extensionTarget, runVerb } = require('../../lib/_extension-target.js');

const FIXTURES = path.join(__dirname, '..', '..', '_in-app');
const NAMES = fs.readdirSync(FIXTURES).filter((name) => name.endsWith('.test.js'));

// How a suite of each module form takes assert and the door.
const LOADS = {
  mjs: 'import assert from \'node:assert/strict\';\nimport { inApp } from \'@omega.js/extension/test\';',
  cjs: 'const assert = require(\'node:assert/strict\');\nconst { inApp } = require(\'@omega.js/extension/test\');',
};
// One suite per module form and harness layer: its file, its one case's name and its text.
const FORMS = ['background', 'view'].flatMap((layer) => Object.entries(LOADS).map(([ext, loads]) => {
  const name = `${layer} runs from a .${ext} suite`;
  return {
    file: `${layer}-form.test.${ext}`,
    name,
    source: `${loads}

inApp('${layer}', ({ test }) => {
  test('${name}', () => chrome.runtime.id, (id) => assert.match(id, /^[a-z]{32}$/));
});
`,
  };
}));

describe('in-app files on an extension target', () => {
  let run = null;

  before(async () => {
    const files = Object.fromEntries([
      ...NAMES.map((name) => [`test/${name}`, fs.readFileSync(path.join(FIXTURES, name), 'utf8')]),
      ...FORMS.map(({ file, source }) => [`test/${file}`, source]),
    ]);
    const dir = extensionTarget(files, { built: true });
    run = await runVerb(dir, Object.keys(files), { timeout: VERB_TIMEOUT });
  }, { timeout: VERB_CASE_TIMEOUT });

  // The block the kit printed for one fixture, from a run that ended on its own.
  const block = (name) => {
    assert.strictEqual(run.timedOut, false, run.output);
    return fileBlock(run.output, `test/${name}`);
  };

  test('a background case shows in the kit output by its name', () => {
    assert.ok(marked(block('background.test.js'), '✓', 'background reads the worker id'), run.output);
  });

  test('a view case shows in the kit output by its name', () => {
    assert.ok(marked(block('view.test.js'), '✓', 'view hands page as the window of popup.html'), run.output);
  });

  test('a boot case naming a view shows in the kit output by its name', () => {
    assert.ok(marked(block('boot-view.test.js'), '✓', 'boot hands page as the window of the built popup view'), run.output);
  });

  for (const { file, name } of FORMS) {
    test(`${file} lists its case, runs it in Chrome and checks its value in Node`, () => {
      assert.ok(marked(block(file), '✓', name), run.output);
    });
  }

  test('a failing Node check fails its case with Node\'s assertion message and diff', () => {
    const text = block('background.test.js');

    assert.strictEqual(run.status, 1, run.output);
    assert.ok(marked(text, '✗', 'background checks a wrong total'), run.output);
    assert.ok(text.includes('Expected values to be strictly deep-equal:'), run.output);
    assert.ok(text.includes('+ actual - expected'), run.output);
  });

  test('a value that is not plain JSON fails its case naming the path', () => {
    const text = block('background.test.js');

    assert.ok(marked(text, '✗', 'background returns a map'), run.output);
    assert.ok(text.includes('value.found'), run.output);
  });

  test('fn reaches what it is handed and no name of its file', () => {
    const text = block('background.test.js');

    assert.ok(marked(text, '✓', 'background reaches no name of its file'), run.output);
    assert.ok(marked(text, '✓', 'background reads what its before hook seeded'), run.output);
  });

  test('a worker that ends early fails every case it had not reported, naming the worker', () => {
    const text = block('background-ends.test.js');

    assert.ok(marked(text, '✓', 'worker reports before it ends'), run.output);
    assert.ok(marked(text, '✗', 'worker uninstalls itself mid-case'), run.output);
    assert.ok(marked(text, '✗', 'worker case after the end'), run.output);
    assert.match(text, /service worker for [a-z]{32} is not active/, run.output);
  });

  test('a page that ends early fails every case it had not reported', () => {
    const text = block('view-ends.test.js');

    assert.ok(marked(text, '✓', 'page reports before it ends'), run.output);
    assert.ok(marked(text, '✗', 'page closes its own tab mid-case'), run.output);
    assert.ok(marked(text, '✗', 'page case after the end'), run.output);
  });

  test('a boot file naming a view the target never built fails every case naming the view', () => {
    const text = block('boot-unbuilt-view.test.js');

    assert.ok(marked(text, '✗', 'unbuilt view first case'), run.output);
    assert.ok(marked(text, '✗', 'unbuilt view second case'), run.output);
    assert.ok(text.includes('sidepanel'), run.output);
  });
});
