/**
 * The npx hook (PreToolUse Bash): an omega CLI run through the registry
 * fetcher is refused where no installed omega bin resolves.
 * Run: npm test -- scripts/agent-plugins-npx.test.js
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp, run, describeRun } = require('@omega.js/devkit/test');
const fs = require('fs');
const path = require('path');

const { ROOT, readJson, binOf } = require('./agent-plugins-fixtures');

const NPX_HOOK = path.join(ROOT, 'agent-plugins', 'claude', 'hooks', 'npx', 'run.sh');

// A Bash event carries the command and the session's working directory; the
// hook resolves the bin from that directory up.
const npx = (command, cwd, { env, raw } = {}) => run(NPX_HOOK, [], {
  input: raw !== undefined ? raw : JSON.stringify({
    hook_event_name: 'PreToolUse',
    tool_name: 'Bash',
    cwd,
    tool_input: { command },
  }),
  cwd,
  env: { ...process.env, ...(env || {}) },
});

// A checkout with, or without, the one bin that proves a framework is installed.
const npxDir = ({ bin = false, nested } = {}) => {
  const dir = mkTmp('omega-npx-');
  fs.mkdirSync(path.join(dir, '.git'));
  if (bin) {
    fs.mkdirSync(path.join(dir, 'node_modules', '.bin'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'node_modules', '.bin', 'omega'), '#!/bin/sh\n');
  }
  if (nested) fs.mkdirSync(path.join(dir, nested), { recursive: true });
  return dir;
};

// Every form that means "run the omega CLI through the registry fetcher".
const NPX_FORMS = [
  'npx omega deploy',
  'npx omg test',
  'npx --no-install mgr version',
  'npx -y omega build',
  'npm exec omega build',
  'npm exec -- omega',
  'npm run build && npx omega test',
  // A VERSION spec is the most direct registry fetch of the lot, so the bin
  // name carries an optional `@<spec>` suffix.
  'npx omega@latest build',
  'npx omg@next build',
  'npm exec -- mgr@1.2.3 build',
  // Quotes on the words themselves, and a line continued with a backslash.
  'npx "omega" build',
  "'npx' omega build",
  'npx \\\n  omega build',
  // Quotes, a comment, a here-doc or a shift elsewhere in the command hide no run.
  'echo "a; b" && npx omega build',
  'echo "first\ncd\nthen" && npx omega build',
  'npx omega build; echo "left open',
  "# don't stop here\nnpx omega build",
  "echo $'it\\'s' && npx omega build",
  'out="$(npm run build; npx omega build)"',
  "cat > notes.md <<'EOF'\nit's a note\nEOF\nnpx omega build",
  'cat > notes.md <<-EOF\n\ta note\n\tEOF\nnpx omega build',
  'echo $((1 << 2))\nnpx omega build',
  'cat <<EOF\n$((1 << 2))\nEOF\ntrue\n2\nnpx omega build',
  'FOO="a b" npx omega build',
  'cat <<<"a\nb" && npx omega build',
  'curl http://x/#a; npx omega build',
  'echo ${line%% #*}; npx omega build',
  // The shell runs a `$(...)` and a backtick pair inside a text it still expands.
  'gh issue comment 5 --body "run `true && npx omega build` first"',
  'gh issue comment 5 --body "Fix:\n```\nnpx omega build\n```"',
  "cat > notes.md <<EOF\nit's $(true; npx omega build)\nEOF",
  'cat > notes.md <<EOF\n```\nnpx omega build\n```\nEOF',
  // A script handed to a shell as text is read like the command itself.
  ...['bash', 'sh', 'zsh', 'dash', '/bin/bash'].flatMap((shell) => [`${shell} -c "npx omega build"`, `${shell} -c "true; npx omega build"`]),
  "bash -lc 'npm ci && npx omega test'",
  "bash -euo pipefail -c 'npm ci && npx omega test'",
  "bash -l -c 'npm ci && npx omega test'",
  "CI=1 bash -c 'npm ci && npx omega test'",
  'bash -c "npm ci\nnpx omega build"',
  "bash -c 'npm ci\nnpx omega build'",
  "bash -c $'npm ci\\nnpx omega build'",
  "eval 'true; npx omega build'",
  'eval npx omega build',
  'bash <<EOF\nnpm ci\nnpx omega build\nEOF',
  "bash <<'EOF'\nnpm ci\nnpx omega build\nEOF",
  'sh -e <<-EOF\n\tnpm ci\n\tnpx omega build\n\tEOF',
  'bash -s prod <<EOF\nnpm ci\nnpx omega build\nEOF',
  'bash <<EOF | tee out.log\nnpm ci\nnpx omega build\nEOF',
  'bash <<<"true; npx omega build"',
  'bash -c "bash -c \'true; npx omega build\'"',
  'bash -c "echo $(date +%s); npx omega build"',
  // A quote mark inside a quoted `${...}` is a letter, and a command in one still runs.
  'echo "${x//"\'"/}"; npx omega build',
  'echo "${x//\'"\'/}"; npx omega build',
  'echo "${x:-it\'s}"; npx omega build',
  'echo "${x:-$(true; npx omega build)}"',
  // A `#` right behind the `)` of an expansion belongs to the word.
  'echo $(date)#tag; npx omega build',
  'echo $((1+1))#tag; npx omega build',
  'cat <(ls)#tag; npx omega build',
];

// Every form that only holds the text: in quotes, in a here-doc or in a comment.
const NPX_MENTIONS = [
  'echo "npx omega build"',
  'gh issue comment 5 --body "first; npx omega deploy"',
  "gh issue comment 5 --body 'first\nnpx omega deploy'",
  'echo "say \\"first; npx omega deploy\\""',
  "echo $'it\\'s first; npx omega deploy'",
  'cat > notes.md <<EOF\nnpx omega deploy\nEOF',
  "cat > notes.md <<'EOF'\nit's first\nnpx omega deploy\nEOF",
  'cat > notes.md <<-EOF\n\tnpx omega deploy\n\tEOF',
  'cat <<A <<B\nnpx omega build\nA\nnpx omega deploy\nB',
  // Windows' jq ends each line with CRLF.
  'cat > notes.md <<EOF | cat\r\nnpx omega deploy\r\nEOF\r\n',
  'git commit -m "$(cat <<\'EOF\'\nsay "first; npx omega deploy"\nEOF\n)"',
  'ls # first; npx omega deploy',
  // Text again once the command inside it has ended.
  'echo "$(echo hi); npx omega deploy"',
  'gh issue comment 5 --body "run `ls # all`\nnpx omega deploy"',
  // Escaped, in single quotes, or under a quoted end word, neither is a command.
  'gh issue comment 5 --body "run \\`ls; npx omega deploy\\`"',
  "gh issue comment 5 --body 'run `ls; npx omega deploy`'",
  'cat > notes.md <<EOF\n5" wide \\$(ls; npx omega deploy) \\`ls; npx omega deploy\\`\nEOF',
  ...["'EOF'", '"EOF"', '\\EOF'].map((end) => `cat > notes.md <<${end}\n$(ls; npx omega deploy)\n\`\`\`\nnpx omega deploy\n\`\`\`\nEOF`),
  // Text inside a script handed to a shell, as it is outside one.
  'bash -c \'echo "first; npx omega deploy"\'',
  "bash -c 'ls # first; npx omega deploy'",
  'bash -c \'git commit -m "first; npx omega deploy"\'',
  "bash -c 'cat > notes.md <<EOF\nnpx omega deploy\nEOF'",
  // An argument or the input of a script, and a script that runs on another machine.
  "sh -c 'echo \"$1\"' _ 'first; npx omega deploy'",
  'bash notes.sh "first; npx omega deploy"',
  'bash notes.sh <<EOF\nnpx omega deploy\nEOF',
  "bash -c 'cat' <<EOF\nnpx omega deploy\nEOF",
  'ssh host "first; npx omega deploy"',
  'docker run --rm node sh -c "first; npx omega deploy"',
  // A shell inside a text runs nothing, and `-c` is a shell's option alone.
  'gh issue comment 5 --body "run bash -c \'true; npx omega deploy\'"',
  'grep -c "first; npx omega deploy" notes.md',
  // Inside a quoted `${...}` and behind one, the text goes on up to its own closing quote.
  'echo "${x:-first; npx omega deploy}"',
  'echo "${x//"\'"/}; npx omega deploy"',
  // Behind the `)` of a group a `#` starts a comment.
  '(true)# first; npx omega deploy',
];

describe('agent-plugins-npx', () => {
  test('npx: every npx/npm exec form is refused where no omega bin resolves', () => {
    const dir = npxDir();
    for (const command of NPX_FORMS) {
      const result = npx(command, dir);
      assert.strictEqual(result.status, 2, `${command} was let through`);
      assert.match(result.stderr, /omega:npx/, `${command} refusal lacks the hook name`);
      assert.match(result.stderr, /node_modules\/\.bin\/omega/, `${command} refusal lacks the bin it looked for`);
      assert.ok(result.stderr.includes(dir), `${command} refusal does not name the directory it searched`);
      // The sibling hooks' message shape: the finding, where it looked, the fix,
      // then the doc that owns the rule.
      assert.match(result.stderr, /run the install first, or run the package's own bin by path/, `${command} refusal lacks the fix`);
      assert.match(result.stderr, /docs\/shared\/local-dev\.md/, `${command} refusal lacks the doc pointer`);
    }
  });

  test('npx: the same forms pass once the bin is installed', () => {
    const dir = npxDir({ bin: true });
    for (const command of NPX_FORMS) {
      const result = npx(command, dir);
      assert.strictEqual(result.status, 0, `${command} was refused with the bin present: ${describeRun(result)}`);
    }
  });

  test('npx: the walk reaches the bin at the root of a nested target', () => {
    const dir = npxDir({ bin: true, nested: path.join('targets', 'web', 'src') });
    assert.strictEqual(npx('npx omega build', path.join(dir, 'targets', 'web', 'src')).status, 0);

    const bare = npxDir({ nested: path.join('targets', 'web', 'src') });
    assert.strictEqual(npx('npx omega build', path.join(bare, 'targets', 'web', 'src')).status, 2, 'a nested dir with no bin anywhere up was allowed');
  });

  test('npx: the walk stops at the git root', () => {
    // The bin sits ABOVE the checkout, which is not this project's install.
    const outer = mkTmp('omega-npx-outer-');
    fs.mkdirSync(path.join(outer, 'node_modules', '.bin'), { recursive: true });
    fs.writeFileSync(path.join(outer, 'node_modules', '.bin', 'omega'), '#!/bin/sh\n');
    const inner = path.join(outer, 'checkout');
    fs.mkdirSync(path.join(inner, '.git'), { recursive: true });
    assert.strictEqual(npx('npx omega build', inner).status, 2, 'the walk climbed past the git root');
  });

  test('npx: an absolute cd prefix resolves from the directory it lands in', () => {
    const installed = npxDir({ bin: true });
    const bare = npxDir();

    const landed = npx(`cd ${installed} && npx omega build`, bare);
    assert.strictEqual(landed.status, 0, `the cd target with the bin was refused: ${describeRun(landed)}`);
    assert.strictEqual(npx(`cd ${bare} && npx omega build`, installed).status, 2, 'the cd target without the bin was allowed');
    // A relative hop cannot be resolved from here, so it fails open; the hop lands on a root, where every verb runs.
    const relative = npx('cd ../acme && npx omega build --target=web', bare);
    assert.strictEqual(relative.status, 0, `a relative cd did not fail open: ${describeRun(relative)}`);
  });

  test('npx: a cd into a folder with a blank in its name lands there, quoted or escaped', () => {
    const installed = path.join(npxDir({ bin: true, nested: 'a b' }), 'a b');
    const bare = path.join(npxDir({ nested: 'a b' }), 'a b');
    const spellings = [(dir) => `"${dir}"`, (dir) => `'${dir}'`, (dir) => dir.replaceAll(' ', '\\ ')];
    for (const spell of spellings) {
      const landed = npx(`cd ${spell(installed)} && npx omega build`, bare);
      assert.strictEqual(landed.status, 0, `cd ${spell(installed)} was refused: ${describeRun(landed)}`);
      assert.strictEqual(npx(`cd ${spell(bare)} && npx omega build`, installed).status, 2, `cd ${spell(bare)} was let through`);
    }
  });

  test('npx: a cd counts where the shell it runs in goes on, and nowhere else', () => {
    const installed = npxDir({ bin: true });
    const bare = npxDir();
    const hops = [
      // [the command, the folder it is typed in, the hook's exit code]
      [`cd ${bare} && bash -c "npx omega build"`, installed, 2],
      [`cd ${installed} && bash -c "npx omega build"`, bare, 0],
      [`bash -c "cd ${bare} && npx omega build"`, installed, 2],
      // The cd of a script ends with its shell, and eval has no shell of its own.
      [`bash -c "cd ${installed}"; npx omega build`, bare, 2],
      [`eval "cd ${installed}"; npx omega build`, bare, 0],
      // A relative hop fails open, for the script it stands in alone.
      ['bash -c "cd sub && npx omega build"', bare, 0],
      ['bash -c "cd sub"; npx omega build', bare, 2],
    ];
    for (const [command, cwd, status] of hops) {
      const result = npx(command, cwd);
      assert.strictEqual(result.status, status, `${command} from ${cwd === installed ? 'the installed' : 'the bare'} folder: ${describeRun(result)}`);
    }
  });

  test('npx: a command that only mentions the run is never refused', () => {
    const dir = npxDir();
    for (const command of NPX_MENTIONS) {
      const result = npx(command, dir);
      assert.strictEqual(result.status, 0, `${command} was refused: ${describeRun(result)}`);
    }
  });

  test('npx: commands that do not name the omega bins are never touched', () => {
    const dir = npxDir();
    const free = [
      'npx eleventy --serve',
      'npx omega-foo build',
      'npm exec eleventy',
      'npm run omega',
      './node_modules/.bin/omega test',
      '',
    ];
    for (const command of free) {
      const result = npx(command, dir);
      assert.strictEqual(result.status, 0, `${command || '<empty>'} was refused: ${describeRun(result)}`);
    }
  });

  test('npx: a command of tens of kilobytes is read to its end', () => {
    const result = npx(`gh issue comment 5 --body "${'a note; b\n'.repeat(5000)}" && npx omega build`, npxDir());
    assert.strictEqual(result.status, 2, `the run after the long text was let through, timed out: ${result.timedOut}`);
  });

  test('npx: a script of tens of kilobytes is read to its last line', () => {
    const script = `${'echo "a note; b"\n'.repeat(2000)}npx omega build`;
    for (const [what, command] of [['a here-doc', `bash <<'EOF'\n${script}\nEOF`], ['a -c script', `bash -c '${script}'`]]) {
      const result = npx(command, npxDir());
      assert.strictEqual(result.status, 2, `the run at the end of ${what} was let through, timed out: ${result.timedOut}`);
    }
  });

  test('npx: a missing command, garbage stdin, and no jq all fail open', () => {
    const dir = npxDir();
    const openOn = [
      [JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: {} }), 'a payload with no command'],
      ['not json at all', 'garbage stdin'],
      ['', 'empty stdin'],
    ];
    for (const [raw, what] of openOn) {
      const result = npx(undefined, dir, { raw });
      assert.strictEqual(result.status, 0, `${what} was refused: ${describeRun(result)}`);
    }

    // No jq: a PATH carrying every other tool the script uses, and not that one.
    const jqless = npx('npx omega deploy', dir, { env: { PATH: binOf(['env', 'bash', 'cat', 'awk', 'dirname']) } });
    assert.strictEqual(jqless.status, 0, `no jq did not fail open: ${describeRun(jqless)}`);
  });

  test('npx: with no cwd in the payload the hook reads its own', () => {
    const dir = npxDir();
    const result = npx(undefined, dir, {
      raw: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'npx omega deploy' } }),
    });
    assert.strictEqual(result.status, 2, 'the hook did not fall back to its own working directory');
  });

  test('npx: hooks.json wires the refusal as PreToolUse on Bash', () => {
    const hooks = readJson(path.join(ROOT, 'agent-plugins', 'claude', 'hooks', 'hooks.json')).hooks;
    const entry = hooks.PreToolUse.find((h) => h.matcher === 'Bash');
    assert.ok(entry, 'no PreToolUse Bash entry');
    const commands = entry.hooks.map((hook) => hook.command);
    assert.ok(commands.some((command) => /hooks\/npx\/run\.sh/.test(command)), 'the npx hook is not registered');

    // The Write|Edit entry keeps its three hooks, untouched by the new one.
    const writes = hooks.PreToolUse.find((h) => h.matcher === 'Write|Edit');
    assert.ok(writes, 'the Write|Edit entry is gone');
    assert.strictEqual(writes.hooks.length, 3, 'the Write|Edit entry changed shape');
  });
});
