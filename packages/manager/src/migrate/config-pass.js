/**
 * The config pass of `omega migrate`: the ONE place a brand's authored omega
 * files are judged, the same files the loader validates. Each one gets the
 * retired rows (a `convert` row moves its value, never over one already
 * authored), the undeclared objects those rows left empty go with them, then
 * every key the strict schema still refuses that no row covers is a by-hand
 * line. Writes only under `execute`.
 */
const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const JSON5 = require('json5');

const { ENV_ENVIRONMENTS, FILE_NAME, overlayPath, seoSidecarPath, companyDir, TARGETS, CUSTOM_TARGET_TYPE, applyConfigEdits, applyConfigRemovals, removeConfigFileValues, writeConfigFileValues, undeclaredAuthoredPaths, getAtPath, keyPath, pathSteps, spellSteps } = require('@omega.js/config');
const { isPlainObject } = require('@omega.js/config/merge');
const { AGAIN } = require('@omega.js/devkit/migrate-move');
const { findRetiredKeys, targetTypes, replacementPath, ownValue } = require('./retired-keys.js');
const { ConvertRefused } = require('./converters.js');

/**
 * One layer's omega files, present or not: its base, then one overlay per environment.
 * @param {string} dir - The layer's config/ dir.
 * @returns {string[]}
 */
function layerFiles(dir) {
  const base = path.join(dir, FILE_NAME);
  return [base, ...ENV_ENVIRONMENTS.map((environment) => overlayPath(base, environment))];
}

/**
 * Every authored omega file of a brand: its base file and the environment
 * overlays beside it, the `config/seo.json5` sidecar (its root is the `seo`
 * section), the base and overlays of the company tree the brand root holds,
 * then each framework target's own file and overlays. An overlay and a company
 * file write target entries with no `type`, so each carries the brand's types;
 * a target's own file is that target's entry, so it carries the target's name
 * and its own type.
 * @param {string} baseFile - The brand's config/omega.json5.
 * @param {Array<object>} targets - discoverTargets entries.
 * @returns {Array<{ file: string, target?: string, name?: string, section?: string, types?: object }>}
 */
function authoredConfigFiles(baseFile, targets) {
  const layer = (dir) => layerFiles(dir)
    .filter((file) => fs.existsSync(file))
    .map((file) => ({ file }));
  const seoFile = seoSidecarPath(baseFile);
  const company = companyDir(path.dirname(path.dirname(baseFile)));
  const types = Object.fromEntries(targets.filter((entry) => entry.target || entry.custom).map((entry) => [entry.name, entry.custom ? CUSTOM_TARGET_TYPE : entry.target]));
  const typed = (authored) => (authored.file === baseFile ? authored : { ...authored, types });
  const own = (entry) => (authored) => ({ ...authored, target: entry.target, name: entry.name, types: { [entry.name]: entry.target } });

  return [
    ...layer(path.dirname(baseFile)).map(typed),
    ...(fs.existsSync(seoFile) ? [{ file: seoFile, section: 'seo' }] : []),
    ...(company ? layer(path.join(company, 'config')).map(typed) : []),
    ...targets.filter((entry) => TARGETS.includes(entry.target)).flatMap((entry) => layer(path.join(entry.path, 'config')).map(own(entry))),
  ];
}

/**
 * One authored file read and parsed from the config's root (parseAuthoredConfig).
 * @param {{ file: string, section?: string, types?: object }} authored - An authoredConfigFiles entry.
 * @returns {object}
 */
function readAuthoredConfig(authored) {
  return parseAuthoredConfig(fs.readFileSync(authored.file, 'utf8'), authored);
}

/**
 * One authored file's text parsed from the config's root: a section file's own
 * root is that section, so its keys sit under it. With `types`, each target
 * entry that writes no `type` takes the brand's type for that name, else the
 * name when it is a framework type, on the parsed copy only.
 * @param {string} source - The file's text.
 * @param {{ section?: string, types?: object }} authored - Its authoredConfigFiles entry.
 * @returns {object}
 */
function parseAuthoredConfig(source, { section, types }) {
  const parsed = JSON5.parse(source);
  const config = section ? { [section]: parsed } : parsed;
  if (!types || !isPlainObject(config.targets)) return config;

  const untyped = untypedNames(config);
  const targets = Object.fromEntries(Object.entries(config.targets).map(([name, entry]) => {
    const type = ownValue(types, name) || (TARGETS.includes(name) ? name : null);
    return [name, untyped.includes(name) && type ? { type, ...entry } : entry];
  }));

  return { ...config, targets };
}

/**
 * The target entries of a parsed file that write no type: every object entry
 * the walk's own targetTypes gives no type.
 * @param {object} config - A parsed config.
 * @returns {string[]} The entry names.
 */
function untypedNames(config) {
  const typed = targetTypes(config);
  return Object.entries(isPlainObject(config.targets) ? config.targets : {})
    .filter(([name, entry]) => isPlainObject(entry) && !Object.hasOwn(typed, name))
    .map(([name]) => name);
}

/**
 * What the pass judges in one parsed file, the answer `omega status` reads
 * too: each retired key once, in file order, and with `types` one by-hand
 * line per entry no type was found for, nothing inside it judged.
 * @param {object} config - A readAuthoredConfig answer.
 * @param {{ types?: object, name?: string }} [file] - The target types the file was
 *   read with, and the target name whose own file it is (its root is that target's entry).
 * @returns {{ findings: Array<object>, unjudged: string[] }}
 */
function judgeAuthoredConfig(config, { types, name } = {}) {
  const entries = types ? untypedNames(config).map((untyped) => keyPath('targets', untyped)) : [];
  const judged = (spelled) => !entries.some((entry) => within(spelled, entry));

  // A key that is both a retired NAME and a retired PATH is one property to delete either way
  const findings = [];
  for (const finding of findRetiredKeys(config, { own: name, types }).filter((entry) => judged(entry.path))) {
    if (!findings.some((seen) => seen.path === finding.path)) findings.push(finding);
  }

  return { findings, unjudged: entries.map((entry) => `${entry} names no target type here, so it was not judged; check it by hand`) };
}

/**
 * The pass over one file, as the line lists every migrate block answers with.
 * Paths are judged and reported from the config's root, so a section file's
 * own root is that section.
 * @param {{ file: string, target?: string, name?: string, section?: string, types?: object }} authored - The
 *   file, the type and name of the target whose own file it is (that target's
 *   entry), the section a sidecar's root is, and the target types its untyped
 *   entries are read with.
 * @param {boolean} execute
 * @returns {{ due: string[], changed: string[], errors: string[], undeclared: number }}
 */
function migrateConfigFile({ file, target, name, section, types }, execute) {
  const result = { due: [], changed: [], errors: [], undeclared: 0 };
  const parse = (text) => parseAuthoredConfig(text, { section, types });
  const inFile = (spelled) => (section ? spellSteps(pathSteps(spelled).slice(1)) : spelled);
  let writing = execute;
  const say = (verb, done, line) => (writing ? result.changed : result.due).push(`${writing ? done : verb} ${line}`);
  let source;
  let config;

  try {
    source = fs.readFileSync(file, 'utf8');
    config = parse(source);
  } catch (e) {
    result.errors.push(`does not parse, fix the syntax first: ${e.message}`);
    return result;
  }

  const { findings, unjudged } = judgeAuthoredConfig(config, { types, name });
  result.due.push(...unjudged);

  const plan = planFindings(config, findings, { target, name, types, section });
  result.errors.push(...plan.refusals);

  // The plan runs through config's editor in memory too, so a bare run prints every line --execute would
  const edits = Object.fromEntries(plan.writes.map((write) => [inFile(write.path), write.value]));
  let planned = null;
  try {
    planned = emptiedParents(applyConfigRemovals(applyConfigEdits(source, edits), plan.removals.map(inFile)), { parse, inFile, target }, plan.removals);
  } catch (e) {
    // The editor refuses an edit whose output it cannot verify, so the file stays as written and its lines stay due
    writing = false;
    result.errors.push(`config's editor cannot apply the lines above to this file, nothing written: ${e.message}`);
  }

  for (const { finding, write } of plan.steps) {
    if (finding) say('remove', 'removed', `${finding.path} → ${finding.replacement}: ${finding.why}`);
    else if (write.from.length) say('move', 'moved', `${write.from.join(' and ')} → ${write.path} = ${JSON.stringify(write.value)}: ${write.why}`);
    else say('add', 'added', `${write.path} = ${JSON.stringify(write.value)}`);
  }

  if (planned) {
    for (const spelled of planned.emptied) say('remove', 'removed', `${spelled}: left empty by the lines above`);
  }

  if (planned && execute) {
    // Conversions FIRST: the new key is written while the old one is still there
    if (plan.writes.length) writeConfigFileValues(file, edits);
    removeConfigFileValues(file, [...plan.removals, ...planned.emptied].map(inFile));
  }

  // Judged after converting, so the residue is what the brand still owes; a
  // path a refused or held row covers is that row's line, never a second one.
  // A file the editor cannot rewrite is judged as written, each finding its own line.
  const owed = !planned ? config : (execute ? readAuthoredConfig({ file, section, types }) : planned.after);
  const covered = planned ? plan.held : findings;
  const residue = undeclaredAuthoredPaths(owed, { target })
    .filter((spelled) => !covered.some((finding) => within(spelled, finding.path)));
  result.due.push(...residue.map((spelled) => `config.${spelled} is not a key the schema declares; remove it by hand`));
  result.undeclared = residue.length;

  return result;
}

/**
 * What one file's findings do. A convert answers its writes, refused when a
 * write lands on a different value already authored (unless a finding retires
 * that path) or when two findings move different values to one path; equal
 * writes merge into one. A refused finding holds every finding inside it, and
 * a kept finding no write lands on or over is removed.
 * @param {object} config - The parsed file.
 * @param {object[]} findings - judgeAuthoredConfig's, in file order.
 * @param {{ target?: string, name?: string, types?: object, section?: string }} kind - The file's kind, handed to every converter.
 * @returns {{ writes: object[], removals: string[], refusals: string[], held: object[], steps: object[] }}
 *   `steps` is the line order: `{ finding }` for a removal, `{ write }` for a write.
 */
function planFindings(config, findings, { target, name, types, section }) {
  const refusals = new Set();
  const holds = [];
  const refuse = (line, root) => {
    refusals.add(line);
    holds.push(root);
  };
  const retired = (spelled) => findings.some((finding) => within(spelled, finding.path));
  const produced = new Map();

  for (const finding of findings.filter((entry) => typeof entry.convert === 'function')) {
    let writes;
    try {
      writes = finding.convert(getAtPath(config, finding.path), { config, path: finding.path, to: convertedPath(finding), target, name, types, section });
    } catch (e) {
      if (!(e instanceof ConvertRefused)) throw e;
      refuse(`refused ${e.path || finding.path}: ${e.message}`, e.holds || finding.path);
      continue;
    }

    // A brand that started the move by hand carries both keys: the row is
    // refused whole, so the converted old setting never replaces the new one.
    const clash = writes.find((write) => getAtPath(config, write.path) !== undefined && !isDeepStrictEqual(getAtPath(config, write.path), write.value) && !retired(write.path));
    if (clash) {
      refuse(`refused ${finding.path} → ${clash.path}: ${clash.path} is already authored here = ${JSON.stringify(getAtPath(config, clash.path))}; both settings are in this file: delete one of the two by hand, ${AGAIN}`, finding.path);
      continue;
    }
    produced.set(finding, writes);
  }

  // One key, one value: every finding moving a different value to a path another moves to is refused
  const twins = [...produced].flatMap(([finding, writes]) => writes.flatMap((write) => {
    const others = [...produced].filter(([other, theirs]) => other !== finding && theirs.some((their) => their.path === write.path && !isDeepStrictEqual(their.value, write.value)));
    return others.length ? [{ finding, line: `refused ${finding.path} → ${write.path}: ${others.map(([other]) => other.path).join(' and ')} in this file moves a different value to ${write.path}; keep one of the two by hand, ${AGAIN}` }] : [];
  }));
  for (const { finding, line } of twins) refuse(line, finding.path);

  const held = findings.filter((finding) => holds.some((root) => within(finding.path, root)));
  const writes = [];
  const steps = [];
  for (const finding of findings.filter((entry) => !held.includes(entry))) {
    // A finding none of its own writes moves or replaces is a removal line, a converting one too
    const own = produced.get(finding) || [];
    if (!own.some((write) => (write.from || []).includes(finding.path) || within(write.path, finding.path))) steps.push({ finding });
    for (const write of own) {
      const same = writes.find((entry) => entry.path === write.path);
      if (same) {
        same.from = [...new Set([...same.from, ...(write.from || [])])];
        continue;
      }
      const entry = { ...write, from: write.from || [], why: finding.why };
      writes.push(entry);
      steps.push({ write: entry });
    }
  }

  // A finding whose own path takes a write is replaced, never deleted after it
  const removals = findings.filter((finding) => !held.includes(finding) && !writes.some((write) => within(finding.path, write.path))).map((finding) => finding.path);

  return { writes, removals, refusals: [...refusals], held, steps };
}

/**
 * The objects the plan left empty that the strict schema does not declare and
 * that held a path it moved or removed, each cut from the planned text by
 * config's editor as it is found, so a parent emptied in turn follows.
 * @param {string} source - The file's text with the plan applied.
 * @param {{ parse: Function, inFile: Function, target?: string }} file - Its text
 *   to the config's root, a root path to its own spelling, and the type whose own file it is.
 * @param {string[]} gone - The paths the plan moved or removed.
 * @returns {{ emptied: string[], after: object }} The paths, and the file parsed once they are gone.
 */
function emptiedParents(source, { parse, inFile, target }, gone) {
  const emptied = [];
  for (let text = source; ;) {
    const after = parse(text);
    const next = undeclaredAuthoredPaths(after, { target }).find((spelled) => {
      const node = getAtPath(after, spelled);
      return isPlainObject(node) && Object.keys(node).length === 0 && [...gone, ...emptied].some((path) => path !== spelled && within(path, spelled));
    });
    if (!next) return { emptied, after };

    text = applyConfigRemovals(text, [inFile(next)]);
    emptied.push(next);
  }
}

/**
 * A path is the root or sits inside it.
 * @param {string} spelled
 * @param {string} root
 * @returns {boolean}
 */
function within(spelled, root) {
  return spelled === root || spelled.startsWith(`${root}.`) || spelled.startsWith(`${root}[`);
}

/**
 * Where a converted setting lands: the replacement's key path, which inside a
 * framework target entry already names that entry. Each `[]` in it takes the
 * list position the finding's own path holds at that depth.
 * @param {{ path: string, replacement: string }} finding
 * @returns {string}
 */
function convertedPath(finding) {
  const word = replacementPath(finding.replacement);
  if (!word) throw new Error(`${finding.path}: a converting row's replacement starts with a key path, not "${finding.replacement}"`);

  const own = pathSteps(finding.path);
  const steps = word.split('.').flatMap((segment) => {
    const [key, ...lists] = segment.split('[');
    return [key, ...lists.map(() => null)];
  });

  return spellSteps(steps.map((step, depth) => {
    if (step !== null) return step;
    if (typeof own[depth] !== 'number') throw new Error(`${finding.path}: holds no list position where ${word} has one`);
    return own[depth];
  }));
}

module.exports = { layerFiles, authoredConfigFiles, readAuthoredConfig, judgeAuthoredConfig, migrateConfigFile };
