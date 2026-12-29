/**
 * The throwaway projects and hook runners the agent-plugins suites share:
 * agent-plugins.test.js (the plugin itself) and one agent-plugins-<hook>.test.js
 * per hook, the subagent suite being the inject hook's SubagentStart mode.
 */
const fs = require('fs');
const path = require('path');
const { mkTmp, run, runOk } = require('@omega.js/devkit/test');

const ROOT = path.join(__dirname, '..');
const PLUGIN_ROOT = path.join(ROOT, 'agent-plugins', 'claude');
const INJECT_HOOK = path.join(PLUGIN_ROOT, 'hooks', 'inject', 'run.sh');
const GATE_HOOK = path.join(PLUGIN_ROOT, 'hooks', 'gate', 'run.sh');

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

// A project fixture: a directory with its own .git, so the hook's walk up to
// the git root stops here instead of wandering out of the temp dir.
const project = (manifest) => {
  const dir = mkTmp('omega-inject-');
  fs.mkdirSync(path.join(dir, '.git'));
  if (manifest !== null) {
    const body = typeof manifest === 'string' ? manifest : JSON.stringify(manifest);
    fs.writeFileSync(path.join(dir, 'package.json'), body);
  }
  return dir;
};

// A session id is unique per run: the hook's markers outlive the test process.
let sessions = 0;
const inject = (dir, session) => runOk(INJECT_HOOK, [], {
  input: JSON.stringify({ session_id: session || `test-${process.pid}-${++sessions}`, cwd: dir, prompt: 'hello' }),
});

// A brand fixture: the root manifest carries @omega.js/manager, config/omega.json5
// declares the targets, and each targets/<dir> carries its own manifest, the
// shape the hook has to read past the root manifest to see.
const brand = ({ config, targets } = {}) => {
  const dir = mkTmp('omega-brand-');
  fs.mkdirSync(path.join(dir, '.git'));
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'a-brand', dependencies: { '@omega.js/manager': '^1.0.0' } }),
  );
  fs.mkdirSync(path.join(dir, 'config'));
  fs.writeFileSync(
    path.join(dir, 'config', 'omega.json5'),
    config === undefined ? "{\n  brand: { name: 'A Brand' },\n  targets: {\n    web: { type: 'web' },\n    backend: { type: 'backend' },\n  },\n}\n" : config,
  );
  for (const [name, manifest] of Object.entries(targets || {})) {
    const target = path.join(dir, 'targets', name);
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, 'package.json'), JSON.stringify(manifest));
  }
  return dir;
};

const doneWhenBrand = () => brand({
  targets: {
    web: { name: 'a-brand-web', dependencies: { '@omega.js/web': '^1.0.0' } },
    backend: { name: 'a-brand-backend', dependencies: { '@omega.js/backend': '^1.0.0' } },
  },
});

// The monorepo fixture: packages/<pkg> whose manifest IS @omega.js/<pkg>.
const monorepo = () => {
  const dir = mkTmp('omega-mono-');
  fs.mkdirSync(path.join(dir, '.git'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'omega' }));
  for (const pkg of ['web', 'backend', 'client', 'devkit', 'config']) {
    fs.mkdirSync(path.join(dir, 'packages', pkg), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'packages', pkg, 'package.json'),
      JSON.stringify({ name: `@omega.js/${pkg}` }),
    );
  }
  return dir;
};

// Write <body> to <rel> under <dir>, its folders made, and answer the file's path.
const write = (dir, rel, body) => {
  const file = path.join(dir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
  return file;
};

// The LIVE install a hook reads: node_modules/@omega.js/<framework> under a
// brand's root or a target's own folder, exactly where a real brand keeps it.
const install = (dir, framework, files) => {
  for (const [rel, body] of Object.entries(files)) {
    write(dir, path.join('node_modules', '@omega.js', framework, rel), body);
  }
};

// Run a PreToolUse Write|Edit <hook> on one call to <filePath>: a Write of
// <content>, else an Edit (`edit`: its old_string, new_string and replace_all).
const onWrite = (hook, filePath, { content, edit, env, cwd } = {}) => run(hook, [], {
  input: JSON.stringify({
    hook_event_name: 'PreToolUse',
    tool_name: content === undefined ? 'Edit' : 'Write',
    tool_input: content === undefined
      ? { file_path: filePath, ...edit }
      : { file_path: filePath, content },
  }),
  env: { ...process.env, ...(env || {}) },
  cwd,
});

const gate = (filePath, session) => run(GATE_HOOK, [], {
  input: JSON.stringify({
    hook_event_name: 'PreToolUse',
    session_id: session,
    tool_name: 'Write',
    tool_input: { file_path: filePath },
  }),
});

// A PATH folder holding only <tools>, each a link to the real one: a hook run
// under it finds every tool it uses but the one left out.
const binOf = (tools) => {
  const bin = mkTmp('omega-bin-');
  for (const tool of tools) {
    const found = runOk('/bin/bash', ['-c', `command -v ${tool}`]);
    fs.symlinkSync(found.trim(), path.join(bin, tool));
  }
  return bin;
};

module.exports = {
  ROOT,
  PLUGIN_ROOT,
  INJECT_HOOK,
  GATE_HOOK,
  readJson,
  project,
  inject,
  brand,
  doneWhenBrand,
  monorepo,
  write,
  install,
  onWrite,
  gate,
  binOf,
};
