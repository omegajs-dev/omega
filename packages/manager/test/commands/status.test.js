/**
 * `omega status` through the real bin: `--json` prints the folder's state as
 * one JSON object and nothing else on stdout, the plain form ends on the one
 * next command. Folders with nothing installed, so the manager answers as the
 * bin's own CLI.
 */
const assert = require('node:assert/strict');
const { describe, test, run, describeRun } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');
const JSON5 = require('json5');

// Before the source loads: no real npm install, dev stack or GitHub call
const { folder, quietly } = require('../lib/onboard-seams.js');

const { ENV_SCHEMA } = require('@omega.js/config');
const { commandOnPath } = require('@omega.js/devkit/command-path');
const { MACHINE_TOOLS } = require('@omega.js/devkit/machine-tools');
const { recordTools, NO_RECORDED_TOOLS } = require('@omega.js/devkit/test/recorded-tools');
const { runOnboard } = require('../../src/onboard.js');
const { stageTemplate } = require('../lib/brand-template.js');
const { install } = require('../lib/brand-install.js');
const { toolProbe } = require('../lib/tool-probe.js');

const BIN = path.join(__dirname, '..', '..', 'bin', 'omega');
const FIELDS = ['brand', 'brandRoot', 'inTarget', 'missing', 'next', 'pushKeys', 'state', 'targets'];
const OPERATOR_ONLY_KEYS = ['SLAPFORM_SERVICE_ACCOUNT', 'CHATSY_SERVICE_ACCOUNT', 'REPLYIFY_SERVICE_ACCOUNT', 'SERVER_SERVICE_ACCOUNT'];

/** Run `omega status` with `args` in `cwd`, the freshness heal held off, no schema key in its env, `overrides` on top. */
function status(cwd, args = [], overrides = {}) {
  const env = { ...process.env, OMEGA_SKIP_FRESHNESS: '1', ...overrides };
  for (const { name } of ENV_SCHEMA) if (name) delete env[name];
  return run(process.execPath, [BIN, 'status', ...args], { cwd, env });
}

/** A finished website-alone brand: onboarded with flags and no terminal, installed, its .env empty; the case <t> captures its output. */
async function websiteBrand(t) {
  const root = folder('acme');
  await quietly(t, () => runOnboard(root, { id: 'acme', name: 'Acme', url: 'https://acme.test', manage: false, dev: false, targets: 'web' }));
  fs.writeFileSync(path.join(root, '.env'), '');
  return install(root);
}

/** A finished brand with a website and a backend, onboarded as websiteBrand is, every machine tool found, so none of this machine's own is probed. */
async function backendBrand(t) {
  const root = folder('acme');
  const flags = { id: 'acme', name: 'Acme', url: 'https://acme.test', manage: false, dev: false, targets: 'web,backend' };
  await quietly(t, () => runOnboard(root, { ...flags, execFn: toolProbe() }));
  return install(root);
}

/** The lines `omega status` printed from its Machine tools header on. */
function machineToolLines(out) {
  const lines = out.stdout.split('\n');
  const header = lines.findIndex((line) => line.includes('Machine tools'));
  assert.notStrictEqual(header, -1, `a Machine tools gap is printed:\n${describeRun(out)}`);
  return lines.slice(header);
}

/** A PATH holding only node and git, so every machine-tool probe the bin runs finds nothing. */
function pathWithoutMachineTools() {
  const bin = folder('bin');
  fs.symlinkSync(process.execPath, path.join(bin, 'node'));
  fs.symlinkSync(commandOnPath('git'), path.join(bin, 'git'));
  return bin;
}

describe('status-command', () => {
  test('--json prints one JSON object with the report\'s fields, and nothing else on stdout', () => {
    const out = status(stageTemplate(folder('acme-omega')), ['--json']);

    let report;
    assert.doesNotThrow(() => { report = JSON.parse(out.stdout); }, `all of stdout is one JSON value:\n${out.stdout}\n${out.stderr}`);
    assert.strictEqual(typeof report, 'object');
    assert.deepStrictEqual(Object.keys(report).sort(), FIELDS);
    assert.strictEqual(report.state, 'template');
    assert.strictEqual(report.next, 'npm start');

    const empty = status(folder('empty'), ['--json']);
    assert.strictEqual(JSON.parse(empty.stdout).state, 'empty', `${empty.stdout}\n${empty.stderr}`);
  });

  test('status: the plain report names the state and ends on the one next command', () => {
    const out = status(stageTemplate(folder('acme-omega')));

    assert.strictEqual(out.status, 0, describeRun(out));
    assert.match(out.stdout, /template/);
    const last = out.stdout.trim().split('\n').pop();
    assert.match(last, /npm start/, `the last line is the next command: ${out.stdout}`);
  });

  test('status: a finished brand with missing keys names npm run manage once for going live, prints the operator-only keys as optional, and ends on npm start', async (t) => {
    const root = await websiteBrand(t);

    const out = status(root);
    assert.strictEqual(out.status, 0, describeRun(out));
    const lines = out.stdout.trim().split('\n');
    assert.strictEqual(lines.filter((line) => line.includes('npm run manage')).length, 1, `one line names npm run manage:\n${out.stdout}`);
    assert.match(lines[lines.length - 1], /npm start/, `the last line is the next command:\n${out.stdout}`);
    const optionalAt = out.stdout.indexOf('optional, for later');
    assert.notStrictEqual(optionalAt, -1, `an optional line is printed:\n${out.stdout}`);
    for (const key of OPERATOR_ONLY_KEYS) {
      assert.ok(out.stdout.indexOf(key) > optionalAt, `${key} is printed under the optional line:\n${out.stdout}`);
    }

    const report = JSON.parse(status(root, ['--json']).stdout);
    assert.strictEqual(report.state, 'brand');
    assert.strictEqual(report.next, 'npm start');
    const optional = report.missing.env.filter((entry) => entry.optional === true).map((entry) => entry.key);
    assert.deepStrictEqual(OPERATOR_ONLY_KEYS.filter((key) => !optional.includes(key)), []);
  });

  test('status: a brand missing only optional keys prints no going-live header, only the optional line', async (t) => {
    const root = await websiteBrand(t);
    const owed = JSON.parse(status(root, ['--json']).stdout).missing.env.filter((entry) => !entry.optional);
    assert.notStrictEqual(owed.length, 0, 'the fixture starts owing a going-live key');
    fs.writeFileSync(path.join(root, '.env'), owed.map(({ key }) => `${key}="placeholder"\n`).join(''));

    const report = JSON.parse(status(root, ['--json']).stdout);
    assert.deepStrictEqual(report.missing.env.filter((entry) => !entry.optional), [], 'only optional keys are left missing');

    const out = status(root);
    assert.strictEqual(out.status, 0, describeRun(out));
    assert.doesNotMatch(out.stdout, /Env keys for going live/, `no going-live header:\n${out.stdout}`);
    const optionalLine = out.stdout.split('\n').find((line) => line.includes('optional, for later'));
    assert.ok(optionalLine, `an optional line is printed:\n${out.stdout}`);
    assert.match(optionalLine, /SLAPFORM_SERVICE_ACCOUNT/);
  });

  test('status: a brand whose only retired key sits in a target entry is legacy, and its next command is npx omega migrate', async (t) => {
    const root = await websiteBrand(t);
    const file = path.join(root, 'config', 'omega.json5');
    const config = JSON5.parse(fs.readFileSync(file, 'utf8'));
    assert.strictEqual(config.targets.web.type, 'web', 'the fixture\'s web entry names its framework');
    config.targets.web.cloudflare = { zone: 'abc' };
    fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);

    const report = JSON.parse(status(root, ['--json']).stdout);

    assert.strictEqual(report.state, 'legacy');
    assert.strictEqual(report.next, 'npx omega migrate');
  });

  // A script of the brand's own asks here for the key it sends with
  test('--json names each push key the brand\'s apps ask for: its id, its team and its file, null while the file is not there', async (t) => {
    const root = await websiteBrand(t);
    const file = path.join(root, 'config', 'omega.json5');
    const config = JSON5.parse(fs.readFileSync(file, 'utf8'));
    const pushKeys = (apps) => {
      config.certificates = { providers: { apple: { apps } } };
      fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
      return JSON.parse(status(root, ['--json']).stdout).pushKeys;
    };
    fs.writeFileSync(path.join(root, '.env'), 'APPLE_TEAM_ID="TEAMTEST12"\nAPPLE_PUSH_KEY_ID_SANDBOX="ABC123DEFG"\n');

    assert.deepStrictEqual(pushKeys([{ bundleId: 'com.acme.phone' }]), []);

    const phone = { bundleId: 'com.acme.phone', push: ['sandbox'] };
    assert.deepStrictEqual(pushKeys([phone]).map(({ environment, path: found }) => ({ environment, path: found })), [{ environment: 'sandbox', path: null }]);

    const key = path.join(root, '.omega', 'certificates', 'apple', 'AuthKey_ABC123DEFG.p8');
    fs.mkdirSync(path.dirname(key), { recursive: true });
    fs.writeFileSync(key, 'a key status only finds');
    assert.deepStrictEqual(pushKeys([phone]), [{ environment: 'sandbox', keyId: 'ABC123DEFG', teamId: 'TEAMTEST12', path: key }]);
  });

  test('on a brand whose backend misses the Firebase CLI, status lists it under Machine tools', async (t) => {
    const root = await backendBrand(t);
    const firebase = MACHINE_TOOLS.backend.find((tool) => tool.name === 'firebase');
    const env = { PATH: pathWithoutMachineTools() };

    const out = status(root, [], env);
    assert.strictEqual(out.status, 0, describeRun(out));
    assert.ok(machineToolLines(out).some((line) => line.includes(firebase.name)), `firebase is listed under it:\n${out.stdout}`);

    const report = JSON.parse(status(root, ['--json'], env).stdout);
    const names = report.missing.tools.map((tool) => (typeof tool === 'string' ? tool : tool.name));
    assert.ok(names.includes(firebase.name), JSON.stringify(report.missing.tools));
  });

  test('a brand with one backend of each kind misses Java and the Firebase CLI for the Firebase one alone, the server\'s folder not made yet', async (t) => {
    const root = await backendBrand(t);
    const file = path.join(root, 'config', 'omega.json5');
    const config = JSON5.parse(fs.readFileSync(file, 'utf8'));
    config.targets.server = { type: 'backend', projectType: 'custom' };
    fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);

    const report = JSON.parse(status(root, ['--json'], { PATH: pathWithoutMachineTools() }).stdout);

    assert.deepStrictEqual(report.missing.tools.map(({ target, name }) => `${target}: ${name}`), ['backend: java', 'backend: firebase']);
  });

  test('a backend that its own file makes a server misses no machine tool', async (t) => {
    const root = await backendBrand(t);
    const own = path.join(root, 'targets', 'backend', 'config', 'omega.json5');
    fs.mkdirSync(path.dirname(own), { recursive: true });
    fs.writeFileSync(own, "{ projectType: 'custom' }\n");

    const report = JSON.parse(status(root, ['--json'], { PATH: pathWithoutMachineTools() }).stdout);

    assert.deepStrictEqual(report.targets.map(({ type }) => type).sort(), ['backend', 'web'], 'the brand was read');
    assert.deepStrictEqual(report.missing.tools, []);
  });

  test('a Firebase CLI too old for omega is listed as too old, with its version', { skip: NO_RECORDED_TOOLS }, async (t) => {
    const root = await backendBrand(t);
    const { env } = recordTools({ java: {}, firebase: { '--version': { stdout: '15.22.4\n' } } });

    const out = status(root, [], { PATH: env.PATH });

    assert.strictEqual(out.status, 0, describeRun(out));
    const line = machineToolLines(out).find((text) => text.includes('firebase'));
    assert.ok(line?.includes('15.22.4') && /too old/i.test(line), describeRun(out));
  });
});
