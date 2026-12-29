/**
 * The address hook (PreToolUse Write|Edit): it refuses a write that brings a
 * call to a function by its raw address into a brand, or into omega itself.
 * Run: npm test -- scripts/agent-plugins-address.test.js
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp, describeRun } = require('@omega.js/devkit/test');
const fs = require('fs');
const path = require('path');

const { ROOT, readJson, project, brand, monorepo, write, install, onWrite, binOf } = require('./agent-plugins-fixtures');

const HOOKS = path.join(ROOT, 'agent-plugins', 'claude', 'hooks');
const ADDRESS_HOOK = path.join(HOOKS, 'address', 'run.sh');

// The SHIPPED list, so a change to omega's own reaches the hook here, and where a
// framework's build leaves its copy.
const LIST = path.join(ROOT, 'packages', 'devkit', 'src', 'function-addresses.json');
const INSTALLED_LIST = 'dist/vendor/devkit/function-addresses.json';

const PAGE = 'targets/web/src/assets/js/pages/essays.js';
const RAW = "const essays = await fetch('https://us-central1-acme.cloudfunctions.net/essays');\n";
const OWN = "const essays = await omega.request('/essays');\n";

const address = (filePath, options) => onWrite(ADDRESS_HOOK, filePath, options);

/** A brand with a website, nothing installed. */
const bareBrand = () => brand({
  targets: { web: { name: 'a-brand-web', dependencies: { '@omega.js/web': '^1.0.0' } } },
});

/** That brand with the framework installed under `at`, its list with it. */
const addressBrand = (at = '.') => {
  const dir = bareBrand();
  install(path.join(dir, at), 'web', { [INSTALLED_LIST]: fs.readFileSync(LIST) });
  return dir;
};

const refuses = (result, what) => assert.strictEqual(result.status, 2, `${what} was let through: ${describeRun(result)}`);
const passes = (result, what) => assert.strictEqual(result.status, 0, `${what} was refused: ${describeRun(result)}`);

describe('agent-plugins-address', () => {
  test('address: a Write that brings a raw address into a page script is refused, naming the file, the address and the call to use', () => {
    const result = address(path.join(addressBrand(), PAGE), { content: RAW });

    refuses(result, 'the raw address');
    for (const named of ['omega:address', 'src/assets/js/pages/essays.js', '.cloudfunctions.net', "omega.request('/route')"]) {
      assert.ok(result.stderr.includes(named), `the refusal does not name ${named}: ${result.stderr}`);
    }
  });

  test('address: an Edit that brings in a removed name, a callable, a v2 address or a hosting address of the project is refused', () => {
    const file = write(addressBrand(), PAGE, OWN);
    for (const call of [
      'fetch(`${omega.getFunctionsUrl()}/essays`)',
      'fetch(`${omega.project.functionsUrl}/essays`)',
      'fetch(`${process.env.OMEGA_FUNCTIONS_URL}/essays`)',
      "httpsCallable(getFunctions(app), 'essays')()",
      'httpsCallableFromURL(getFunctions(app), url)()',
      "fetch('https://x-uc.a.run.app/')",
      "fetch('https://x-123.europe-west1.run.app/')",
      "fetch('https://acme.web.app/omega/essays')",
      "fetch(`https://${config.get('projectId')}.web.app/omega/essays`)",
      "fetch('https://acme.firebaseapp.com/omega/essays')",
    ]) {
      refuses(address(file, { edit: { old_string: "omega.request('/essays')", new_string: call } }), call);
    }
  });

  test("address: the refusal of an outside service's address says that it stands in the .env", () => {
    const result = address(path.join(addressBrand(), PAGE), { content: "await fetch('https://widgets-uc.a.run.app/v1/prices');\n" });

    refuses(result, "an outside service's address");
    assert.ok(result.stderr.includes('.env'), `the refusal does not name the .env: ${result.stderr}`);
  });

  test('address: a line that is a comment and nothing else passes, and the call on the line under it is refused', () => {
    const dir = addressBrand();
    const comment = '// getFunctionsUrl() is gone\n';

    passes(address(path.join(dir, PAGE), { content: `/**\n * ${RAW} */\n${comment}${OWN}` }), 'a comment of a script');
    passes(address(path.join(dir, 'targets/web/src/pages/essays.html'), { content: '<!-- getFunctionsUrl() is gone -->\n' }), 'a comment of a page');
    refuses(address(path.join(dir, PAGE), { content: `${comment}const url = omega.getFunctionsUrl();\n` }), 'the call under a comment');
  });

  test("address: a Worker of the brand's own passes, and the same line in a route is refused", () => {
    const dir = addressBrand();

    passes(address(path.join(dir, 'workers/essays-proxy.js'), { content: RAW }), 'a Worker');
    refuses(address(path.join(dir, 'targets/backend/src/routes/essays/get.js'), { content: RAW }), 'a route');
  });

  test('address: a file that holds one can still be changed, by an Edit or a whole Write that adds none or takes it out', () => {
    const file = write(addressBrand(), PAGE, RAW);

    passes(address(file, { edit: { old_string: RAW, new_string: RAW.replace("/essays'", "/stories'") } }), 'an Edit of the line that holds it');
    passes(address(file, { edit: { old_string: RAW, new_string: OWN } }), 'an Edit that takes it out');
    passes(address(file, { content: `${RAW}omega.dom.ready();\n` }), 'a Write that keeps it');
    passes(address(file, { content: OWN }), 'a Write that takes it out');
  });

  test('address: a second one beside the first is refused, by an Edit and by a whole Write', () => {
    const file = write(addressBrand(), PAGE, RAW);
    const twice = `${RAW}${RAW.replaceAll('essays', 'stories')}`;

    refuses(address(file, { edit: { old_string: RAW, new_string: twice } }), 'an Edit that adds a second');
    refuses(address(file, { content: twice }), 'a Write that adds a second');
  });

  test('address: the calls to use, a Google API host and a sign-in setting pass', () => {
    const file = path.join(addressBrand(), PAGE);
    for (const content of [
      'const url = omega.getApiUrl();\n',
      OWN,
      "const host = 'cloudfunctions.googleapis.com';\n",
      "const config = { authDomain: 'acme.firebaseapp.com' };\n",
    ]) {
      passes(address(file, { content }), content.trim());
    }
  });

  test('address: a suite, a file under test/ and a Markdown file pass', () => {
    const dir = addressBrand();
    for (const rel of [
      'targets/web/src/assets/js/pages/essays.test.js',
      'targets/web/test/lib/essays.js',
      'targets/web/src/pages/essays.md',
    ]) {
      passes(address(path.join(dir, rel), { content: RAW }), rel);
    }
  });

  test("address: omega's own source is held to it, but for each file on the list's allow, whose neighbor is refused", () => {
    const allowed = Object.keys(readJson(LIST).allow).filter((rel) => rel.startsWith('packages/'));
    assert.ok(allowed.includes('packages/config/src/api-address.js'), `the list allows ${allowed.join(', ')}`);

    const dir = monorepo();
    write(dir, 'packages/devkit/src/function-addresses.json', fs.readFileSync(LIST));
    write(dir, 'packages/manager/package.json', JSON.stringify({ name: '@omega.js/manager' }));

    refuses(address(path.join(dir, 'packages/client/src/index.js'), { content: RAW }), "omega's own client");
    for (const rel of allowed) {
      passes(address(path.join(dir, rel), { content: RAW }), rel);
      refuses(address(path.join(dir, path.dirname(rel), 'neighbor.js'), { content: RAW }), `a file beside ${rel}`);
    }
  });

  test("address: the list is found in a framework installed at the brand's root and in the target's own folder", () => {
    for (const at of ['.', 'targets/web']) {
      refuses(address(path.join(addressBrand(at), PAGE), { content: RAW }), `a raw address with the framework installed at ${at}`);
    }
  });

  test('address: a project without omega, a brand with nothing installed, an omega with no list, a relative path and a missing jq fail open', () => {
    const plain = project({ name: 'somebody-else', dependencies: { react: '^19.0.0' } });
    passes(address(path.join(plain, 'src/essays.js'), { content: RAW }), 'a project without omega');

    passes(address(path.join(bareBrand(), PAGE), { content: RAW }), 'a brand with nothing installed');

    const older = bareBrand();
    install(older, 'web', { 'package.json': '{ "name": "@omega.js/web", "version": "0.1.0" }\n', 'dist/vendor/devkit/logger.js': '// an older shape\n' });
    passes(address(path.join(older, PAGE), { content: RAW }), 'an omega with no such list');

    // No manifest and no .git where it runs: a walk up from a relative path ends nowhere
    passes(address('src/essays.js', { content: RAW, cwd: mkTmp('omega-address-bare-') }), 'a relative path');

    // A PATH carrying every other tool a hook uses, and not jq
    const env = { PATH: binOf(['env', 'bash', 'cat', 'dirname', 'basename', 'head', 'grep', 'sed', 'awk', 'tr', 'wc']) };
    passes(address(path.join(addressBrand(), PAGE), { content: RAW, env }), 'a machine without jq');
  });

  test('address: hooks.json runs the hook before a Write or an Edit', () => {
    const { PreToolUse } = readJson(path.join(HOOKS, 'hooks.json')).hooks;
    const commands = PreToolUse.find(({ matcher }) => matcher === 'Write|Edit').hooks.map(({ command }) => command);

    assert.ok(commands.some((command) => command.endsWith('/hooks/address/run.sh')), `the hook is not registered: ${commands.join(', ')}`);
  });
});
