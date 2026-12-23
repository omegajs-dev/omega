// The release workflow's job graph. The workflow runs NO tests: they run on the
// developer's machine and the commit gate runs the battery at ship, so CI is
// dispatch-only and BUILDS, as web's and the extension's release workflows do.
// There is no Test job, and no `needs` on one.
//
// The scaffolded copy is what a consumer's CI executes, so the graph is read
// off a real `copyDefaults` render rather than off the template's tokens.

const path = require('path');
const jetpack = require('fs-jetpack');
const yaml = require('js-yaml');

const { copyDefaults } = require('../../../../dist/commands/lib/ensure-target.js');
const { composeWorkflow } = require('../../../../dist/vendor/devkit/ci-workflows.js');
const assert = require('node:assert/strict');
const { describe, test, steps, mkTmp, ownEnv, runOk, writeLinkedTree } = require('@omega.js/desktop/test');

const PKG = path.join(__dirname, '..', '..', '..', '..');

// GitHub takes `needs` as a string or as a list; the graph question is the same.
const needsOf = (job) => [].concat(job.needs || []);

/**
 * The jobs of the workflow a scaffold writes.
 * @returns {Promise<object>} Each job by its key.
 */
async function scaffoldedJobs() {
  const tmp = mkTmp('desktop-workflow-releases-');
  await copyDefaults(tmp);
  return yaml.load(jetpack.read(path.join(tmp, '.github', 'workflows', 'build.yml'))).jobs;
}

/**
 * A project the framework is installed in, with this releases switch.
 * @param {object|boolean} releases - The desktop target's `releases`.
 * @returns {string} The project's folder.
 */
function projectWith(releases) {
  return writeLinkedTree({
    'package.json': '{ "name": "acme-desktop", "version": "1.0.0" }',
    'config/omega.json5': JSON.stringify({
      brand: { id: 'acme', name: 'Acme' },
      repo: { provider: 'github', owner: 'Acme-Org' },
      targets: { desktop: { type: 'desktop', releases } },
    }),
  }, 'desktop-workflow-project-', { '@omega.js/desktop': PKG });
}

/**
 * Run a step's own script in a project, in the bash a hosted runner gives it.
 * @param {object} step - The step, out of the workflow.
 * @param {string} project - The checkout it runs in.
 * @returns {object} The outputs it wrote, by name; a line GitHub would refuse throws.
 */
function outputsOf(step, project) {
  const file = path.join(mkTmp('desktop-workflow-output-'), 'output');
  jetpack.write(file, '');
  runOk('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', step.run], { cwd: project, env: ownEnv({ GITHUB_OUTPUT: file }) });

  return Object.fromEntries(jetpack.read(file).split('\n').filter(Boolean).map((line) => {
    assert.match(line, /^[\w-]+=/, 'an output is name=value');
    return [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)];
  }));
}

/**
 * Answer an `if:` as GitHub does while no step has failed. Its operators are JavaScript's own;
 * only a name with a dash in it needs its brackets.
 * @param {string} [condition] - The step's `if`; none runs it.
 * @param {object} contexts - `matrix`, `runner`, `steps` and `needs`, as the run holds them.
 * @returns {boolean} Whether the step runs.
 */
function runs(condition, contexts) {
  if (condition === undefined) return true;

  const world = { success: () => true, always: () => true, failure: () => false, cancelled: () => false, ...contexts };
  const source = condition.replace(/^\$\{\{|\}\}$/g, '').replace(/\.(\w+(?:-\w+)+)/g, "['$1']");
  return Boolean(new Function(...Object.keys(world), `return (${source});`)(...Object.values(world)));
}

/** The upload steps that keep installers, never the one-day `windows-unsigned` hand-over. */
const keepsInstallers = (step) => String(step.uses || '').startsWith('actions/upload-artifact@') && String(step.with.name).startsWith('installers-');

/** The name the run's page lists an upload under. */
const artifactName = (step, contexts) => step.with.name.replace(/\$\{\{\s*runner\.os\s*\}\}/, contexts.runner.os);

/**
 * Walk one leg of the build job in order, as a run of it does.
 * @param {object[]} jobSteps - The build job's steps.
 * @param {string} image - The leg's `matrix.os`.
 * @param {string} project - The checkout.
 * @returns {{ on: string|undefined, did: string[] }} What the switch step answered, and each
 *   release build and kept artifact, in order.
 */
function walkBuildLeg(jobSteps, image, project) {
  const os = { 'macos-latest': 'macOS', 'ubuntu-latest': 'Linux', 'windows-latest': 'Windows' }[image];
  const contexts = { matrix: { os: image }, runner: { os }, steps: { releases: { outputs: {} } } };
  const did = [];

  for (const step of jobSteps) {
    if (step.id === 'releases' && runs(step.if, contexts)) contexts.steps.releases.outputs = outputsOf(step, project);
    if (step.run === 'npm run release:local' && runs(step.if, contexts)) did.push('built');
    if (keepsInstallers(step) && runs(step.if, contexts)) did.push(artifactName(step, contexts));
  }

  return { on: contexts.steps.releases.outputs.on, did };
}

/**
 * Walk the signing job in order, on the answer the strategy job gives in this project.
 * @param {object} jobs - The workflow's jobs.
 * @param {string} project - The checkout.
 * @returns {string[]} The signing and each kept artifact, in order.
 */
function walkSigning(jobs, project) {
  const strategy = jobs['windows-strategy'];
  assert.ok(strategy.outputs.releases, 'the strategy job answers whether releases are on');
  const [, id, name] = /steps\.([\w-]+)\.outputs\.([\w-]+)/.exec(strategy.outputs.releases);
  const releases = outputsOf(strategy.steps.find((step) => step.id === id), project)[name];
  const contexts = { runner: { os: 'Windows' }, needs: { 'windows-strategy': { outputs: { releases } } } };
  const did = [];

  for (const step of jobs['windows-sign'].steps) {
    if (/ sign-windows\b/.test(step.run || '')) did.push('signed');
    if (keepsInstallers(step) && runs(step.if, contexts)) did.push(artifactName(step, contexts));
  }

  return did;
}

describe('release workflow job graph: a build-only workflow, no test job', () => {
  const step = steps();

  test('there is no Test job, and nothing waits on one', step(async () => {
    const tmp = mkTmp('desktop-workflow-jobs-');
    await copyDefaults(tmp);
    const { jobs } = yaml.load(jetpack.read(path.join(tmp, '.github', 'workflows', 'build.yml')));

    assert.ok(!Object.keys(jobs).includes('test'), `expected ${JSON.stringify(Object.keys(jobs))} not to include ${JSON.stringify('test')}`);
    for (const job of Object.values(jobs)) {
      assert.ok(!needsOf(job).includes('test'), `expected ${JSON.stringify(needsOf(job))} not to include ${JSON.stringify('test')}`);
    }

    assert.deepStrictEqual(needsOf(jobs.build), ['setup']);
    assert.deepStrictEqual(needsOf(jobs.finalize), ['setup', 'build', 'windows-sign']);
    // finalize runs under `always()`, so a job that FAILED or was skipped
    // still reaches its `if`: the gate has to name the result it wants.
    assert.ok(!jobs.finalize.if.includes('needs.test.result'), `expected ${JSON.stringify(jobs.finalize.if)} not to include ${JSON.stringify('needs.test.result')}`);
    assert.ok(jobs.finalize.if.includes("needs.build.result == 'success'"), `expected ${JSON.stringify(jobs.finalize.if)} to include ${JSON.stringify("needs.build.result == 'success'")}`);

    // Signing still hangs off the artifact Build uploads, nothing else.
    assert.ok(needsOf(jobs['windows-sign']).includes('build'), `expected ${JSON.stringify(needsOf(jobs['windows-sign']))} to include ${JSON.stringify('build')}`);
    assert.ok(needsOf(jobs['windows-strategy']).includes('build'), `expected ${JSON.stringify(needsOf(jobs['windows-strategy']))} to include ${JSON.stringify('build')}`);
  }));

  // The Windows legs force `shell: cmd`, and cmd cannot execute the
  // extension-less `sfw` Socket's action caches on Windows. devkit renders the
  // shim that copies it to `sfw.exe` beside the action step, so the check is on
  // the WRITTEN file, standalone and composed alike.
  test('every job that runs sfw carries the Windows cmd shim, standalone and composed', step(async () => {
    const tmp = mkTmp('desktop-workflow-firewall-');
    await copyDefaults(tmp);
    const scaffolded = jetpack.read(path.join(tmp, '.github', 'workflows', 'build.yml'));

    for (const workflow of [scaffolded, composeWorkflow(scaffolded, { targetPath: 'targets/desktop', targetName: 'desktop' })]) {
      // A step the shim broke would not parse at all, so the parse IS an assertion
      const { jobs } = yaml.load(workflow);

      for (const job of Object.values(jobs)) {
        const steps = job.steps || [];
        const install = steps.findIndex((step) => /\bsfw npm(?:\.cmd)? (ci|install)\b/.test(String(step.run || '')));
        if (install === -1) {
          continue;
        }

        const firewall = steps.findIndex((step) => String(step.uses || '').startsWith('SocketDev/action@'));
        const shim = steps.findIndex((step) => String(step.run || '').includes('firewall-path-binary'));

        assert.notStrictEqual(firewall, -1);
        assert.notStrictEqual(shim, -1);
        assert.strictEqual(firewall < shim && shim < install, true);
        assert.strictEqual(steps[shim].shell, 'cmd');
        assert.ok(steps[shim].if.includes('Windows'), `expected ${JSON.stringify(steps[shim].if)} to include ${JSON.stringify('Windows')}`);
      }
    }
  }));

  // The workflow env carries the mac credentials as the base64 secrets, and only
  // the mac job decodes them to disk. A leg that never signs for mac must not
  // hold them: electron-builder would sign with the cert, and the precheck would
  // be handed a .p8 no filesystem can answer for.
  test('the mac credentials are blanked on the linux and windows legs, and gated on mac', step(async () => {
    const tmp = mkTmp('desktop-workflow-creds-');
    await copyDefaults(tmp);
    const { jobs } = yaml.load(jetpack.read(path.join(tmp, '.github', 'workflows', 'build.yml')));
    const steps = jobs.build.steps;

    const stepOn = (os_, command) => steps.find((step) => String(step.if || '').includes(os_) && String(step.run || '').includes(command));

    const linux = stepOn('ubuntu-latest', 'npm run release:local');
    assert.strictEqual(linux.env.CSC_LINK, '');
    assert.strictEqual(linux.env.APPLE_API_KEY, '');

    const windows = stepOn('windows-latest', 'npm run package');
    assert.strictEqual(windows.env.CSC_LINK, '');
    assert.strictEqual(windows.env.APPLE_API_KEY, '');

    // The mac leg decodes them, pointing at each file only when that secret
    // EXISTS: decoding an empty secret writes an empty file, and `security
    // import` of one dies with "parameters not valid". A MISSING one exits 1: a
    // mac build this framework ships is signed, and the message names the fix.
    const decode = stepOn('macos-latest', 'base64 --decode');
    assert.ok(decode.run.includes('if [ -n "${{ secrets.CSC_LINK }}" ]; then'), `expected ${JSON.stringify(decode.run)} to include ${JSON.stringify('if [ -n "${{ secrets.CSC_LINK }}" ]; then')}`);
    assert.ok(decode.run.includes('if [ -n "${{ secrets.APPLE_API_KEY }}" ]; then'), `expected ${JSON.stringify(decode.run)} to include ${JSON.stringify('if [ -n "${{ secrets.APPLE_API_KEY }}" ]; then')}`);
    // There is no standalone secrets verb: the deploy precheck pushes them.
    assert.ok(decode.run.includes('No CSC_LINK secret: run omega deploy at the brand root'), `expected ${JSON.stringify(decode.run)} to include ${JSON.stringify('No CSC_LINK secret: run omega deploy at the brand root')}`);
    assert.ok(decode.run.includes('No APPLE_API_KEY secret: run omega deploy at the brand root'), `expected ${JSON.stringify(decode.run)} to include ${JSON.stringify('No APPLE_API_KEY secret: run omega deploy at the brand root')}`);
    assert.ok(!decode.run.includes('push-secrets'), `expected ${JSON.stringify(decode.run)} not to include ${JSON.stringify('push-secrets')}`);
    assert.strictEqual(decode.run.match(/exit 1/g).length, 2);
    assert.ok(!decode.run.includes('this build will not be signed'), `expected ${JSON.stringify(decode.run)} not to include ${JSON.stringify('this build will not be signed')}`);

    const mac = stepOn('macos-latest', 'npm run release:local');
    assert.strictEqual(mac.env.CSC_LINK, "${{ secrets.CSC_LINK != '' && 'config/certs/dev-id.p12' || '' }}");
    assert.strictEqual(mac.env.APPLE_API_KEY, "${{ secrets.APPLE_API_KEY != '' && 'config/certs/AuthKey.p8' || '' }}");
  }));

  // The firewall spawns the command it is given LITERALLY on Windows, with no
  // PATHEXT resolution, and the only `npm` on a Windows runner's PATH is
  // `npm.cmd`: under cmd, bare `npm` is "Command 'npm' not found in PATH".
  test('every cmd-shelled install names npm.cmd, every other one stays bare npm', step(async () => {
    const tmp = mkTmp('desktop-workflow-npmcmd-');
    await copyDefaults(tmp);
    const { jobs } = yaml.load(jetpack.read(path.join(tmp, '.github', 'workflows', 'build.yml')));

    for (const job of Object.values(jobs)) {
      const jobShell = job.defaults?.run?.shell;

      for (const step of job.steps || []) {
        const run = String(step.run || '');
        if (!run.includes('sfw npm')) {
          continue;
        }

        const underCmd = (step.shell || jobShell) === 'cmd';
        assert.strictEqual(run.includes('sfw npm.cmd '), underCmd);
      }
    }

    // And the two legs that DO run under cmd are still there to be checked.
    assert.strictEqual(jobs.build.steps.some((step) => step.shell === 'cmd' && String(step.run || '').includes('sfw npm.cmd ci')), true);
    assert.strictEqual(jobs['windows-sign'].defaults.run.shell, 'cmd');
    // The self-hosted signer installs WITHOUT the firewall: its network does
    // not reach Socket's API and the firewall fails closed, while the lockfile it
    // installs was screened by the hosted build jobs of the same run.
    assert.strictEqual(jobs['windows-sign'].steps.some((step) => String(step.run || '').trim() === 'npm.cmd ci'), true);
    assert.strictEqual(jobs['windows-sign'].steps.some((step) => String(step.run || '').includes('sfw ')), false);
    assert.strictEqual(jobs['windows-sign'].steps.some((step) => String(step.uses || '').startsWith('SocketDev/action@')), false);
  }));

  // The trigger half of the signer guard: the box that holds the EV token is
  // reachable by a DISPATCH and nothing else, so a `push` or `pull_request`
  // trigger added to this file has to SKIP the sign job, never sign with it.
  test('the sign job runs on a dispatch only, and a skipped sign job still reaches finalize', step(async () => {
    const tmp = mkTmp('desktop-workflow-signer-guard-');
    await copyDefaults(tmp);
    const { jobs } = yaml.load(jetpack.read(path.join(tmp, '.github', 'workflows', 'build.yml')));

    const gate = jobs['windows-sign'].if;
    // The ONE trusted event, ANDed onto the rest so the strategy and
    // platform gates still hold on a dispatch.
    assert.ok(gate.includes("&& github.event_name == 'workflow_dispatch'"), `expected ${JSON.stringify(gate)} to include ${JSON.stringify("&& github.event_name == 'workflow_dispatch'")}`);
    assert.ok(!gate.includes('repository_dispatch'), `expected ${JSON.stringify(gate)} not to include ${JSON.stringify('repository_dispatch')}`);
    assert.ok(gate.includes("needs.windows-strategy.outputs.strategy != 'local'"), `expected ${JSON.stringify(gate)} to include ${JSON.stringify("needs.windows-strategy.outputs.strategy != 'local'")}`);

    // A SKIP, never a failure: finalize reaches its `if` through `always()`
    // and gates on the BUILD's result, so the unsigned Windows artifact the
    // build job uploaded still finishes the run.
    assert.ok(jobs.finalize.if.includes('always()'), `expected ${JSON.stringify(jobs.finalize.if)} to include ${JSON.stringify('always()')}`);
    assert.ok(jobs.finalize.if.includes("needs.build.result == 'success'"), `expected ${JSON.stringify(jobs.finalize.if)} to include ${JSON.stringify("needs.build.result == 'success'")}`);
    assert.ok(!jobs.finalize.if.includes('needs.windows-sign.result'), `expected ${JSON.stringify(jobs.finalize.if)} not to include ${JSON.stringify('needs.windows-sign.result')}`);
  }));

  // The template matches its three siblings in shape: the same header, the
  // same one dispatch trigger, a version log, and a bound on every job. Read
  // off the scaffolded render, like every case above.
  test('the scaffolded workflow carries the sibling header, the one dispatch trigger, a version log and a timeout per job', step(async () => {
    const tmp = mkTmp('desktop-workflow-shape-');
    await copyDefaults(tmp);
    const scaffolded = jetpack.read(path.join(tmp, '.github', 'workflows', 'build.yml'));
    const doc = yaml.load(scaffolded);

    // The header sits right under the standalone generation mark, above `name:`, the way backend's does.
    assert.strictEqual(scaffolded.split('\n')[1].startsWith('# Deliberate deploys:'), true);
    assert.ok(scaffolded.includes("Regenerated by every verb's ensureTarget"), `expected ${JSON.stringify(scaffolded)} to include ${JSON.stringify("Regenerated by every verb's ensureTarget")}`);

    // The one dispatch trigger, carrying the `platforms` input.
    // js-yaml 4 keeps `on` a plain string key (YAML 1.2 drops the
    // `on`/`off` booleans YAML 1.1 had), so `doc.on` is the trigger map.
    assert.deepStrictEqual(Object.keys(doc.on), ['workflow_dispatch']);
    assert.ok(doc.on.workflow_dispatch.inputs != null && 'platforms' in Object(doc.on.workflow_dispatch.inputs));

    // ONE version log for all three legs of the build matrix, under an
    // explicit `shell: bash` (the cmd forcing is for npm, this step reads).
    const log = doc.jobs.build.steps.find((step) => step.name === 'Log versions');
    assert.notStrictEqual(log, undefined);
    assert.strictEqual(log.shell, 'bash');
    for (const command of ['node -v', 'npm -v', 'node "${{ github.workspace }}/node_modules/@omega.js/desktop/bin/omega" version']) {
      assert.ok(log.run.includes(command), `expected ${JSON.stringify(log.run)} to include ${JSON.stringify(command)}`);
    }

    // No job holds a runner for GitHub's six-hour default.
    const unbounded = Object.entries(doc.jobs)
      .filter(([, job]) => typeof job['timeout-minutes'] !== 'number')
      .map(([name]) => name);
    assert.deepStrictEqual(unbounded, []);
  }));
});

// With no release to hold them, the run itself is the installers' only home.
const WINDOWS = process.platform === 'win32' && 'the steps run in the bash of a hosted Linux or Mac runner';

describe('release workflow: the installers stay on the run when releases are off', { skip: WINDOWS }, () => {
  test('releases off: the switch step answers on=false, and the mac and Linux legs keep their installers once built', async () => {
    const { build } = await scaffoldedJobs();
    const project = projectWith(false);

    assert.deepStrictEqual(walkBuildLeg(build.steps, 'macos-latest', project), { on: 'false', did: ['built', 'installers-macOS'] });
    assert.deepStrictEqual(walkBuildLeg(build.steps, 'ubuntu-latest', project), { on: 'false', did: ['built', 'installers-Linux'] });
  });

  test('releases on: the switch step answers on=true, and the mac and Linux legs keep nothing on the run', async () => {
    const { build } = await scaffoldedJobs();
    const project = projectWith({});

    assert.deepStrictEqual(walkBuildLeg(build.steps, 'macos-latest', project), { on: 'true', did: ['built'] });
    assert.deepStrictEqual(walkBuildLeg(build.steps, 'ubuntu-latest', project), { on: 'true', did: ['built'] });
  });

  // One run refuses a second artifact of the same name, so the unsigned build must not take it
  test('releases off: the signing job keeps the signed installers, and the unsigned Windows build does not take their name', async () => {
    const jobs = await scaffoldedJobs();
    const project = projectWith(false);

    assert.deepStrictEqual(walkSigning(jobs, project), ['signed', 'installers-Windows']);
    assert.deepStrictEqual(walkBuildLeg(jobs.build.steps, 'windows-latest', project).did, []);
  });

  test('releases on: the signing job signs and keeps nothing on the run', async () => {
    assert.deepStrictEqual(walkSigning(await scaffoldedJobs(), projectWith({})), ['signed']);
  });

  test('every installer a run makes is among the kept files, for 7 days', async () => {
    const jobs = await scaffoldedJobs();
    const made = {
      build: ['release/Acme-mac-dmg.dmg', 'release/Acme-linux-deb.deb', 'release/Acme-linux-appimage.AppImage', 'release/acme_1.0.0_amd64.snap'],
      'windows-sign': ['release/signed/Acme-windows-nsis.exe'],
    };

    for (const [job, files] of Object.entries(made)) {
      const upload = jobs[job].steps.find(keepsInstallers);
      assert.ok(upload, `the ${job} job keeps installers`);

      const globs = upload.with.path.trim().split('\n').map((glob) => glob.trim());
      assert.deepStrictEqual(files.filter((file) => !globs.some((glob) => path.matchesGlob(file, glob))), [], `${job}: installers left behind`);
      assert.strictEqual(upload.with['retention-days'], 7);
    }
  });
});
