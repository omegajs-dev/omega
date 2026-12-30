/**
 * After a commit of omega, every brand of this computer is searched for what the commit changed
 * for brands: the notes of docs/shared/breaking-changes.md, each by its `Look for:` line. workkit
 * runs it after each commit it makes (`.workkit/settings.json`), and it ends with 1 while a brand
 * is open. It changes no file of a brand.
 *
 *   node scripts/brand-check.js
 *   node scripts/brand-check.js --done <brand> "<what was done>"
 *   node scripts/brand-check.js --leave <brand> "<why it stays as it is>"
 *
 * How a red run is worked off: docs/shared/local-dev.md.
 */

// Libraries
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { isMonorepoRoot, resolveLinkedMonorepo } = require('@omega.js/devkit/local');
const { replaceJson } = require('@omega.js/devkit/write-json');
const { registryFile, registryIn, brokenRegistry, liveRoot } = require('../packages/config/src/company.js');
const { registerNotes } = require('../packages/manager/src/lib/breaking-changes.js');
const { resolveFrameworkPackage } = require('../packages/manager/src/lib/framework-bin.js');

// Constants
const ROOT = path.join(__dirname, '..');
const NOTES_FILE = 'docs/shared/breaking-changes.md';
// By brand id: `commit`, where it was last done, `why`, the words of its last --done, and
// `left`, the commit and the words of a --leave
const RECORD_FILE = path.join('.omega', 'brand-check.json');

const LOOK_FOR = /^(?:- )?Look for:/;
// The four forms: texts, a look by hand, both, or nothing
const LOOK_LINE = /^- Look for: (?:nothing|by hand, [^`]+|(?:`[^`]{4,}`)(?:, `[^`]{4,}`)*(?:; by hand, [^`]+)?)\.$/;
const LONGEST_TEXT = 160;
// History may name an old name, and a line of an env file would print a key
const NEVER_SEARCHED = ['**/CHANGELOG.md', '**/.env', '**/.env.*'];

const COMMAND = 'node scripts/brand-check.js';
const DONE = '--done';
const LEAVE = '--leave';
// Each call with the words it takes
const CALLS = { [DONE]: '<what was done>', [LEAVE]: '<why it stays as it is>' };

/**
 * The first line of a note below its heading.
 * @param {{ body: string }} note
 * @returns {string}
 */
function firstLineOf(note) {
  return note.body.trimStart().split('\n', 1)[0].trimEnd();
}

/**
 * What a note says to look for.
 * @param {{ heading: string, body: string }} note - One of registerNotes().
 * @returns {{ texts: string[], byHand: string|null }|null} null for a note with no such line;
 *   no text and no words for `Look for: nothing.`
 * @throws {Error} When the line is none of the four forms.
 */
function lookOf(note) {
  const line = firstLineOf(note);
  if (!LOOK_FOR.test(line)) return null;
  if (!LOOK_LINE.test(line)) {
    throw new Error(`"${line}" is none of the four forms the head of ${NOTES_FILE} lists. It stands under: ${note.heading}`);
  }

  const byHand = /[:;] by hand, ([^`]+)\.$/.exec(line);
  return { texts: [...line.matchAll(/`([^`]+)`/g)].map((match) => match[1]), byHand: byHand ? byHand[1] : null };
}

/**
 * The notes that are new since an older copy of the file: with a line, and with a heading or a
 * line that did not stand there.
 * @param {object[]} now - registerNotes() of the newer copy.
 * @param {object[]} before - registerNotes() of the older one; none is every note with a line.
 * @returns {object[]} In the order of `now`.
 */
function owedNotes(now, before) {
  const stood = (note) => before.some((old) => old.heading === note.heading && firstLineOf(old) === firstLineOf(note));
  return now.filter((note) => lookOf(note) !== null && !stood(note));
}

/**
 * Whether a note asks a brand for anything: `Look for: nothing.` does not.
 * @param {object} note - A note with a line.
 * @returns {boolean}
 */
function asks(note) {
  const { texts, byHand } = lookOf(note);
  return texts.length > 0 || byHand !== null;
}

/**
 * A commit's id as it is printed.
 * @param {string} sha
 * @returns {string}
 */
function shortOf(sha) {
  return sha.slice(0, 7);
}

/**
 * Run git in a folder.
 * @param {string} folder
 * @param {string[]} args
 * @param {object} env - The environment git runs in and is found on.
 * @returns {{ status: number|null, signal: string|null, stdout: string, fault: string|undefined }}
 *   `fault` is git's first line on something it could not do or read; it can say one and end
 *   with the code of a run that went well. `status` is null for one that a signal ended.
 */
function git(folder, args, env) {
  // A search of a whole brand can print more than spawnSync holds by default. Its lines are read
  // here, so git speaks English whatever the person's own language is
  const { error, status, signal, stdout, stderr } = spawnSync('git', ['-C', folder, ...args], { encoding: 'utf8', env: { ...env, LC_ALL: 'C' }, maxBuffer: Infinity });
  if (error) throw error;
  return { status, signal, stdout, fault: stderr.split('\n').find((line) => /^(?:error: |fatal: |warning: could not open )/.test(line)) };
}

/**
 * Every line of a repo that holds one of the texts, in the files git tracks or would track.
 * @param {string} root - The repo's folder.
 * @param {string[]} texts - Each searched as it stands, its capitals too.
 * @param {object} env - Git's environment.
 * @returns {{ found: Array<{ file: string, line: number, text: string }>, failure: string|null }}
 *   `text` is the whole line. `failure` is git's own line when it could not search all of the
 *   repo; what it did find stands beside it.
 */
function linesWith(root, texts, env) {
  if (texts.length === 0) return { found: [], failure: null };

  // -z ends the file name and the line number with a NUL, so a name with a colon reads right. The
  // three --no words win over a person's own git settings
  const words = ['grep', '-n', '-I', '-F', '--untracked', '--no-recurse-submodules', '--no-color', '--no-column', '-z', ...texts.flatMap((text) => ['-e', text])];
  const { status, signal, stdout, fault } = git(root, [...words, '--', ...NEVER_SEARCHED.map((glob) => `:(exclude,glob)${glob}`)], env);
  // 1 is git's code for a search that found nothing
  const hasEndedWell = status === 0 || status === 1;

  return {
    found: [...stdout.matchAll(/([^\0]+)\0(\d+)\0([^\n]*)\n/g)].map(([, file, line, text]) => ({ file, line: Number(line), text })),
    failure: fault ?? (hasEndedWell ? null : `git grep ended with ${status ?? signal}`),
  };
}

/**
 * A place as it is printed: its line trimmed and cut.
 * @param {{ file: string, line: number, text: string }} place - One of linesWith().
 * @returns {{ file: string, line: number, text: string }}
 */
function cutPlace({ file, line, text }) {
  return { file, line, text: text.trim().slice(0, LONGEST_TEXT) };
}

/**
 * The places of a repo that hold one of the texts.
 * @param {string} root - The repo's folder.
 * @param {string[]} texts
 * @param {object} [options]
 * @param {object} [options.env] - Git's environment (default: process.env).
 * @returns {Array<{ file: string, line: number, text: string }>} `text` is the line, trimmed and cut.
 * @throws {Error} With git's own line, when it could not search.
 */
function placesIn(root, texts, { env = process.env } = {}) {
  const { found, failure } = linesWith(root, texts, env);
  if (failure !== null) throw new Error(failure);

  return found.map(cutPlace);
}

/**
 * The brands the check asks: each of the computer's list whose folder is there, but for one
 * inside a copy of omega's repo, which changes in the same commit as omega.
 * @param {object} registry - The computer's list, by brand id.
 * @param {object} env
 * @returns {Array<{ id: string, folder: string }>}
 */
function brandsOf(registry, env) {
  return Object.entries(registry)
    .map(([id, line]) => ({ id, folder: liveRoot(line) }))
    .filter(({ folder }) => folder !== null)
    .filter(({ folder }) => {
      const top = git(folder, ['rev-parse', '--show-toplevel'], env);
      return top.status !== 0 || !isMonorepoRoot(top.stdout.trim());
    });
}

/**
 * Why a call is refused, before anything is written.
 * @param {string[]} argv - The arguments, at least one.
 * @param {Array<{ id: string }>} brands - brandsOf().
 * @returns {string|null} The line that says it, null for a right call.
 */
function refusalOf(argv, brands) {
  const [flag, id, words, ...more] = argv;
  if (!Object.hasOwn(CALLS, flag)) return `${flag} is no call of this script. It takes ${DONE} or ${LEAVE}, a brand and its words.`;

  const ids = brands.map((brand) => brand.id);
  const named = argv.filter((word) => ids.includes(word));
  const right = `${COMMAND} ${flag} <brand> "${CALLS[flag]}"`;
  if (named.length > 1) return `${flag} takes one brand, and this call names ${named.join(' and ')}: ${right}`;
  if (id === undefined) return `${flag} needs a brand: ${right}`;
  if (!ids.includes(id)) return `${id} is no brand this check asks on this computer. It asks ${ids.join(', ') || 'none'}.`;
  if (!words || words.trim() === '') return `${flag} ${id} needs its words: ${right}`;
  if (more.length > 0) return `${flag} ${id} takes its words between one pair of quotes: ${right}`;
  return null;
}

/**
 * Which omega a brand runs, when it is not this checkout.
 * @param {string} folder - The brand's folder.
 * @param {string} root - This checkout.
 * @returns {string} What stands behind the brand's folder; empty for this checkout, or no omega.
 */
function otherOmega(folder, root) {
  const linked = resolveLinkedMonorepo(folder);
  if (linked) return linked === fs.realpathSync(root) ? '' : ` (omega from ${linked})`;

  const installed = resolveFrameworkPackage(folder, '@omega.js/manager');
  return installed ? ` (omega ${installed.pkg.version} from npm)` : '';
}

/**
 * The record as it stands on disk.
 * @param {string} root - This checkout.
 * @returns {object} By brand id; empty when no brand has an entry yet.
 */
function recordIn(root) {
  const file = path.join(root, RECORD_FILE);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
}

/**
 * Change one brand's entry in the record, the one way anything is written there. The file is
 * read right before the write, so what another call wrote for its brand since then stands.
 * @param {string} root - This checkout.
 * @param {string} id - The brand's id.
 * @param {function(object): object} change - Its entry in, empty for none, and the new one out.
 */
function changeEntry(root, id, change) {
  const record = recordIn(root);
  record[id] = change(record[id] ?? {});
  replaceJson(path.join(root, RECORD_FILE), record);
}

/**
 * The notes of omega at a commit, each commit read once.
 * @param {string} root - This checkout.
 * @param {object} env
 * @returns {function(string): object[]|null} registerNotes() of a commit, null when this repo does not hold it.
 */
function notesReader(root, env) {
  const read = new Map();
  return (commit) => {
    if (!read.has(commit)) {
      const { status, stdout } = git(root, ['show', `${commit}:${NOTES_FILE}`], env);
      read.set(commit, status === 0 ? registerNotes(stdout) : null);
    }
    return read.get(commit);
  };
}

/**
 * What one brand owes: the notes that are new since the commit it was last done at.
 * @param {{ id: string, folder: string }} brand
 * @param {{ commit?: string, left?: { commit: string, why: string } }} [entry] - Its record.
 * @param {object} options
 * @param {object[]} options.now - The notes of the checked commit.
 * @param {function(string): object[]|null} options.notesAt - notesReader().
 * @param {function(string): void} options.write
 * @returns {object} The brand with `owed`, its `left`, and `later`: the notes that are new since
 *   its --leave.
 */
function owing(brand, { commit, left } = {}, { now, notesAt, write }) {
  const lost = [...new Set([commit, left?.commit])].filter((at) => at && notesAt(at) === null);
  if (lost.length > 0) {
    write(`${brand.id}: its record names ${lost.map(shortOf).join(' and ')}, which this repo does not hold, so that counts as no record.`);
  }

  const askedSince = (at) => owedNotes(now, (at && notesAt(at)) || []).filter(asks);
  return { ...brand, owed: askedSince(commit), left, later: left ? askedSince(left.commit) : [] };
}

/**
 * The notes that at least one of these brands owes, in the order of the file.
 * @param {object[]} now - The notes of the checked commit.
 * @param {Array<{ owed: object[] }>} brands
 * @returns {object[]}
 */
function owedByAny(now, brands) {
  return now.filter((note) => brands.some((brand) => brand.owed.includes(note)));
}

/**
 * Search one brand for what it owes. One that was left out is open again once a later note finds
 * something in it, or asks for a look by hand.
 * @param {{ folder: string, owed: object[], left?: object, later: object[] }} brand - owing().
 * @param {object} env
 * @returns {object} The brand with its `places`, git's line as `failure` when it could not
 *   search, its notes `byHand`, and its `state`: `done`, `left` or `open`.
 */
function searched(brand, env) {
  const byHand = brand.owed.filter((note) => lookOf(note).byHand !== null);
  const { found, failure } = linesWith(brand.folder, [...new Set(brand.owed.flatMap((note) => lookOf(note).texts))], env);

  const isSettled = found.length === 0 && byHand.length === 0 && failure === null;
  const isAskedAgain = brand.later.map(lookOf)
    .some((look) => look.byHand !== null || look.texts.some((text) => found.some((place) => place.text.includes(text))));
  const unsettled = brand.left && !isAskedAgain ? 'left' : 'open';
  return { ...brand, places: found.map(cutPlace), failure, byHand, state: isSettled ? 'done' : unsettled };
}

/**
 * The line of a brand that is left out, with git's line behind its reason when it could not search.
 * @param {object} brand - searched().
 * @returns {string}
 */
function leftLineOf({ id, folder, owed, left, failure }) {
  const reason = failure === null ? left.why : `${left.why} (git could not search ${folder}: ${failure})`;
  return `Left out: ${id}, ${owed.length} notes behind: ${reason}`;
}

/**
 * The lines of one open brand: its folder, or git's line when it could not search there, then
 * each place and each note a person has to look at.
 * @param {object} brand - searched().
 * @param {string} root - This checkout.
 * @returns {string[]}
 */
function linesOf({ id, folder, places, failure, byHand }, root) {
  return [
    failure === null ? `${id}: ${folder}${otherOmega(folder, root)}` : `${id}: git could not search ${folder}: ${failure}`,
    ...places.map(({ file, line, text }) => `  ${file}:${line}: ${text}`),
    ...byHand.map((note) => `  by hand, ${lookOf(note).byHand}: ${note.date}: ${note.title}`),
  ];
}

/**
 * The lines that end a red run.
 * @param {string} root - This checkout.
 * @returns {string[]}
 */
function nextSteps(root) {
  return [
    `Next: change each place as its note says: ${path.join(root, NOTES_FILE)}`,
    `Then run it again: ${COMMAND}`,
    `A step by hand that is done, or a place that is no old shape: ${COMMAND} ${DONE} <brand> "${CALLS[DONE]}"`,
    `A brand that stays as it is: ${COMMAND} ${LEAVE} <brand> "${CALLS[LEAVE]}"`,
  ];
}

/**
 * What a `--done` closes, as it is printed: everything that still stands in the brand.
 * @param {object} brand - searched().
 * @param {string} sha - The commit it is closed up to.
 * @param {string} root - This checkout.
 * @returns {string[]}
 */
function closingLines(brand, sha, root) {
  const closed = `${brand.id} is done at ${shortOf(sha)}.`;
  return brand.state === 'done' ? [closed] : [`${closed} That closes:`, ...linesOf(brand, root)];
}

/**
 * The run: write down a `--done` or a `--leave`, then check every brand and write down each that
 * is done.
 * @param {string[]} argv - The arguments: none, or one of the two calls.
 * @param {object} [options]
 * @param {string} [options.root] - omega's checkout, whose newest commit is checked.
 * @param {object} [options.env] - The environment with the computer's list and git.
 * @param {function(string): void} [options.write] - Writes one line.
 * @returns {number} The exit code: 0 with no brand open, else 1.
 */
function brandCheck(argv, { root = ROOT, env = process.env, write = console.log } = {}) {
  const registry = registryIn(registryFile({ env }));
  if (registry === null) {
    write(brokenRegistry(registryFile({ env }), 'no brand checked'));
    return 1;
  }

  const brands = brandsOf(registry, env);
  const refusal = argv.length > 0 ? refusalOf(argv, brands) : null;
  if (refusal !== null) {
    write(refusal);
    return 1;
  }

  const sha = git(root, ['rev-parse', 'HEAD'], env).stdout.trim();
  const notesAt = notesReader(root, env);
  const now = notesAt(sha);
  if (now === null) throw new Error(`${root} has no commit that holds ${NOTES_FILE}`);

  const [flag, id, why] = argv;
  if (flag === DONE) {
    const brand = searched(owing(brands.find((each) => each.id === id), recordIn(root)[id], { now, notesAt, write }), env);
    changeEntry(root, id, () => ({ commit: sha, why }));
    closingLines(brand, sha, root).forEach((line) => write(line));
  }
  if (flag === LEAVE) changeEntry(root, id, (entry) => ({ ...entry, left: { commit: sha, why } }));

  const record = recordIn(root);
  const asked = brands.map((brand) => owing(brand, record[brand.id], { now, notesAt, write }));
  const owed = owedByAny(now, asked);
  if (owed.length === 0) {
    write(`No brand has to change for ${shortOf(sha)}.`);
    return 0;
  }

  const { open = [], left = [], done = [] } = Object.groupBy(asked.map((brand) => searched(brand, env)), (brand) => brand.state);
  done.forEach((brand) => changeEntry(root, brand.id, ({ left: _, ...entry }) => ({ ...entry, commit: sha })));

  if (done.length === brands.length) {
    write(`All ${brands.length} brands are up to ${shortOf(sha)}: nothing old is left of ${owed.length} new notes.`);
    return 0;
  }

  [
    `${open.length} of ${brands.length} brands are open at ${shortOf(sha)}.`,
    ...owedByAny(now, open).map((note) => `${note.date}: ${note.title}`),
    ...open.flatMap((brand) => linesOf(brand, root)),
    ...left.map(leftLineOf),
    ...(open.length > 0 ? nextSteps(root) : []),
  ].forEach((line) => write(line));
  return open.length > 0 ? 1 : 0;
}

if (require.main === module) process.exitCode = brandCheck(process.argv.slice(2));

module.exports = { lookOf, placesIn, brandCheck };
