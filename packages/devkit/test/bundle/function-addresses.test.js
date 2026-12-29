/**
 * function-addresses: the check every verb of a target runs. It names each place
 * in the target's sources that calls a function by its raw address, then the
 * calls to use, once. Never an error.
 */
const assert = require('node:assert/strict');
const { describe, test, writeTree } = require('@omega.js/devkit/test');
const path = require('node:path');

const { collectFunctionAddresses, nudgeFunctionAddresses } = require('../../src/function-addresses.js');
const { instead: INSTEAD } = require('../../src/function-addresses.json');

const RAW = "fetch('https://us-central1-acme.cloudfunctions.net/essays');\n";
const OWN = "omega.request('/essays');\n";

const target = (files) => writeTree(files, 'devkit-function-addresses-');

/** What the check answers for a target, and every line it printed. */
function check(root) {
  const printed = [];
  const findings = nudgeFunctionAddresses({ root, warn: (text) => printed.push(...text.split('\n')) });

  return { findings, printed };
}

describe('function-addresses: the check of a target', () => {
  test('a raw address in a script and the helper in a page are each named with file and line, the calls to use once under them', () => {
    const script = path.join('src', 'a.js');
    const page = path.join('src', 'pages', 'b.html');

    const { findings, printed } = check(target({
      'src/a.js': `${OWN}\n${RAW}`,
      'src/pages/b.html': '<script>fetch(omega.getFunctionsUrl())</script>\n',
    }));

    assert.deepStrictEqual(findings, [
      { file: script, line: 3, found: '.cloudfunctions.net' },
      { file: page, line: 1, found: 'getFunctionsUrl' },
    ]);
    assert.deepStrictEqual(printed, [
      `${script}:3: calls a function by its raw address (.cloudfunctions.net), which goes around Cloudflare`,
      `${page}:1: calls a function by its raw address (getFunctionsUrl), which goes around Cloudflare`,
      ...INSTEAD,
    ]);
  });

  test('a raw address in a build hook of the target is found', () => {
    const root = target({ 'hooks/build/pre.js': RAW });

    assert.deepStrictEqual(collectFunctionAddresses(root), [
      { file: path.join('hooks', 'build', 'pre.js'), line: 1, found: '.cloudfunctions.net' },
    ]);
  });

  test('a removed name, a callable and an address put together from a config are each found', () => {
    const root = target({
      'src/a.js': [
        'fetch(`${omega.project.functionsUrl}/essays`);',
        'fetch(`${process.env.OMEGA_FUNCTIONS_URL}/essays`);',
        "httpsCallable(getFunctions(app), 'essays')();",
        'httpsCallableFromURL(getFunctions(app), url)();',
        "fetch(`https://${config.get('projectId')}.web.app/omega/essays`);",
        '',
      ].join('\n'),
    });

    assert.deepStrictEqual(collectFunctionAddresses(root).map(({ line }) => line), [1, 2, 3, 4, 5]);
  });

  test('a raw address in a comment, in a test or in a built file prints nothing', () => {
    const { findings, printed } = check(target({
      'src/commented.js': `// ${RAW}/*\n * ${RAW} */\n${OWN}`,
      'src/pages/commented.html': '<!-- getFunctionsUrl() is gone -->\n',
      'src/essays.test.js': RAW,
      'src/test/essays.js': RAW,
      'src/dist/essays.js': RAW,
      'test/essays.js': RAW,
      'dist/essays.js': RAW,
    }));

    assert.deepStrictEqual({ findings, printed }, { findings: [], printed: [] });
  });

  test('a target that calls its backend the right way prints nothing, not even the calls to use', () => {
    const { findings, printed } = check(target({
      'src/a.js': `${OWN}const url = omega.getApiUrl();\n`,
      'src/pages/b.html': '<a href="https://acme.test/essays">Essays</a>\n',
    }));

    assert.deepStrictEqual({ findings, printed }, { findings: [], printed: [] });
  });
});
