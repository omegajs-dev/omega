// Build-layer test for `omega deploy --direct`: the local lane is a FLAG, never a
// detection (a linked brand with a `file:` @omega.js spec packs its frameworks into
// the snapshot the runner installs, and keeps the CI lane). `--direct` is how a
// human asks for the build-and-store-publish-from-here lane instead.

const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const { describe, test, steps, mkTmp, stubModule, captureConsole } = require('@omega.js/extension/test');
const attachLogFile = require('../../../../dist/vendor/devkit/attach-log-file.js');
const { projectScripts } = require('../../../../dist/vendor/devkit/verb-scripts.js');

const DIST = path.join(__dirname, '..', '..', '..', '..', 'dist');
const COMMANDS = path.join(DIST, 'commands');
const DEPLOY = path.join(COMMANDS, 'deploy.js');
const WORKFLOW = path.join(DIST, 'defaults', '.github', 'workflows', 'publish.yml');

// The scripts every target gets from the scaffold, derived the one way the
// scaffold derives them: expanding a command through THESE is what makes a second
// publish visible.
const SCRIPTS = projectScripts(require(path.join(DIST, '..', 'package.json')));

const { deployDirect } = require(DEPLOY);

/**
 * The CI lane, read from the workflow the scaffold writes: the publish flag its
 * env carries and the ONE command its build step runs. `--direct` runs exactly
 * this, so the test takes both from the file instead of repeating them.
 *
 * @returns {{ flag: boolean, command: string }} The flag and the command CI runs.
 */
function ciPublishLane() {
  const lines = fs.readFileSync(WORKFLOW, 'utf8').split('\n').map((line) => line.trim());

  return {
    flag: lines.includes(`OMEGA_IS_PUBLISH: 'true'`),
    // `- name: <step>` then `run: |` then the command.
    command: lines[lines.indexOf('- name: Build and publish extension') + 2],
  };
}

/**
 * How many times a command ENTERS the gulp publish task, expanded through the
 * target's real scripts. `omega build` ends in that task (`gulp/main.js`'s
 * `exports.build` closes with `exports.publish`) and the `publish` script IS
 * that task, so `npm run build && npm run publish` would enter it twice: a local
 * deploy publishing the same version to every store twice over.
 *
 * @param {string} command - What the lane hands the shell.
 * @returns {number} entries into the publish task
 */
function publishEntries(command) {
  return command.split('&&').reduce((count, piece) => {
    // Leading `KEY=value` assignments are env, not the command.
    const part = piece.trim().replace(/^(\S+=\S+\s+)+/, '');

    if (part.endsWith('gulp -- publish')) return count + 1;
    if (part === 'omega build' || part.endsWith('gulp -- build')) return count + 1;

    const script = SCRIPTS[(part.match(/^npm run (\S+)$/) || [])[1]];

    return script ? count + publishEntries(script) : count;
  }, 0);
}

/**
 * Run the lane from a throwaway cwd: a real run stamps the brand's deploy
 * record, and a test must never write one into the brand it happens to be
 * standing in. The lane reads the project from the process' one cwd and takes
 * no root in its place, so the cwd is borrowed and handed back.
 */
function inTempDir(run) {
  const previous = process.cwd();
  const tmp = mkTmp('extension-deploy-direct-');

  process.chdir(tmp);
  try {
    return run();
  } finally {
    process.chdir(previous);
  }
}

/** The same, for a lane that awaits: the cwd goes back only once it is DONE. */
async function inTempDirAsync(run) {
  const previous = process.cwd();
  const tmp = mkTmp('extension-deploy-direct-');

  // A target, not a bare directory: the verb runs the consumer's
  // `hooks/deploy/pre.js` on the way past, and the package task that loads hooks reads the project from cwd.
  fs.writeFileSync(path.join(tmp, 'package.json'), '{"name":"extension-deploy-direct-test"}');

  process.chdir(tmp);
  try {
    return await run();
  } finally {
    process.chdir(previous);
  }
}

describe('deploy --direct: the local build + store publish, on request', () => {
  const step = steps();

  test('--direct runs the ONE command CI runs, so the publish task is entered ONCE', step(() => {
    const ran = [];
    inTempDir(() => deployDirect({ exec: (command, options) => ran.push({ command, env: (options || {}).env || {} }) }));
    const ci = ciPublishLane();

    // The two lanes are ONE command: the workflow's own build step, with the
    // publish flag set the way the workflow sets it (an env var on the one
    // process, never a second `npm run publish` behind it).
    assert.strictEqual(ci.flag, true);
    assert.strictEqual(publishEntries(ran[0].command), 1);
    assert.deepStrictEqual(ran.map((entry) => entry.command), [ci.command]);
    assert.strictEqual(ran[0].env.OMEGA_IS_PUBLISH, 'true');
  }));

  test('a dry run prints the plan and runs nothing', step((t) => {
    const ran = [];
    const lines = captureConsole(t, ['log', 'info', 'warn']);
    inTempDir(() => deployDirect({ dryRun: true, exec: (command) => ran.push(command) }));

    assert.deepStrictEqual(ran, []);
    assert.strictEqual(lines.filter((line) => /⊘ Dry run: would run .*npm run build.* on this computer/.test(line)).length, 1, lines.join('\n'));
  }));

  test('--direct never runs the NETWORK precheck: a local deploy publishes no secrets', step(async () => {
    const ran = [];
    const restores = [
      stubModule(path.join(COMMANDS, 'lib', 'ensure-target.js'), { ensureTarget: async () => ran.push('ensure-target') }),
      stubModule(path.join(COMMANDS, 'lib', 'deploy-precheck.js'), { deployPrecheck: async () => ran.push('precheck') }),
    ];
    const resolved = require.resolve(DEPLOY);
    const cached = require.cache[resolved];
    delete require.cache[resolved];
    const restoreTee = attachLogFile.mark();

    try {
      const deploy = require(resolved);
      await inTempDirAsync(() => deploy({ direct: true, exec: (command) => ran.push(command) }));

      // The precheck publishes this target's store credentials to the repo's
      // Actions secrets over a `gh` session, and a local deploy asks CI for
      // nothing, so it must never run here.
      assert.deepStrictEqual(ran, ['ensure-target', 'npm run build']);
    } finally {
      // The verb tees this process' writers: hand them back.
      restoreTee();
      for (const restore of restores) restore();
      if (cached) require.cache[resolved] = cached;
      else delete require.cache[resolved];
    }
  }));
});
