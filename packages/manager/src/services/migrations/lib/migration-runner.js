/**
 * Migration runner: takes a collection page by page, fixes and validates each doc, saves it
 * before and after to .omega/migrations/{collection}/{timestamp}/, and only then writes the
 * page. An AUDIT unless `--execute`, so nobody mutates a collection by forgetting a flag.
 *
 * A fix gets (data, doc, db): the plain document, mutated in place as fixes
 * apply; its { id, createTime, updateTime }; { getDoc }, which reads another
 * document, and whose failure ends the migration. It returns a dot-notation update
 * map, null for a no-op, or { __delete__: true, reason } to delete the document. The map
 * may hold `__logs__`, log lines, and `__notices__`, texts for a person to act on.
 */
const { join } = require('node:path');
const chalk = require('chalk').default;
const { writeJson } = require('@omega.js/devkit/write-json');
const { isPlainObject } = require('@omega.js/config/merge');

const { change, tellFailure, firstLine } = require('../../../lib/change.js');

// The most documents one page, and so one change, holds
const PAGE_SIZE = 500;

// How many refused documents a change's reason names; the `--ids` line names them all
const SHOWN_IDS = 10;

// Field-deletion sentinel, in place of firebase-admin's FieldValue.delete().
// In a REST patch, a path in the updateMask with no value in the body IS the
// delete, so the sentinel only has to be identity-comparable.
const DELETE = Symbol('FieldValue.delete');
const FieldValue = { delete: () => DELETE };

// The words of a document's own lines, by what became of its fixes
const OUTCOMES = {
  made: { mark: '✓', color: chalk.green, fix: 'Fixed', remove: 'Deleted document' },
  planned: { mark: '~', color: chalk.yellow, fix: 'Would fix', remove: 'Would delete document' },
  refused: { mark: '❌', color: chalk.red, fix: 'Not fixed', remove: 'Not deleted' },
};

/**
 * Whether a run writes: `--execute`, unless the manage-wide `--dry-run` vetoes
 * it (passing both means "don't write"). The one home of the rule, read by the
 * runner and by a fix that words its own `__logs__` lines.
 *
 * @param {Object} context - Handler context (its `options`)
 * @returns {boolean} True when the run writes
 */
function isExecute(context) {
  return (context.options?.execute && !context.options?.dryRun) || false;
}

/**
 * Read a collection page by page, or the documents of `--ids` cut into the same pages.
 *
 * @param {Object} firestore - FirestoreREST client
 * @param {string} collection - Collection to read
 * @param {string[]|null} options.ids - The documents to read, null for the whole collection
 * @param {number} options.pageSize - The most documents one page holds
 * @param {boolean} options.onePage - Whether to end after the first page (`--limit`)
 * @returns {AsyncGenerator<{ docs: Array, total: number }>} Each page that holds a document
 */
async function* readPages(firestore, collection, { ids, pageSize, onePage }) {
  if (ids) {
    let docs = [];
    for (const id of ids) {
      const doc = await firestore.getDocWithMeta(`${collection}/${id}`);
      if (!doc) {
        console.log(`    ${chalk.yellow('⚠')} ${chalk.yellow(`Document not found: ${id}`)}`);
        continue;
      }

      docs.push(doc);
      if (docs.length === pageSize) {
        yield { docs, total: ids.length };
        if (onePage) return;
        docs = [];
      }
    }
    if (docs.length > 0) yield { docs, total: ids.length };
    return;
  }

  const total = await firestore.countDocs(collection);
  console.log(`      ${chalk.dim('→')} ${chalk.cyan(total)} documents in ${chalk.cyan(collection)}`);

  let batch = 0;
  let pageToken = null;
  do {
    const page = await firestore.listDocs(collection, { pageSize, pageToken });
    batch++;
    console.log(chalk.dim(`      Batch ${chalk.cyan(batch)}: ${chalk.cyan(page.docs.length)} documents`));
    if (page.docs.length === 0) return;

    yield { docs: page.docs, total };
    pageToken = page.nextPageToken;
  } while (pageToken && !onePage);
}

/**
 * Apply one fix's updates to the local document, for the fixes after it and the validation
 */
function applyUpdates(data, updates) {
  for (const [key, value] of Object.entries(updates)) {
    const parts = key.split('.');
    const last = parts.pop();
    let target = data;
    for (const part of parts) {
      if (target[part] === undefined) {
        target[part] = {};
      }
      target = target[part];
    }
    if (value === DELETE) {
      delete target[last];
    } else {
      target[last] = value;
    }
  }
}

/**
 * Merge the overlapping paths of a document's updates, in place. Firestore rejects an update
 * naming one field twice (`metadata.created` + `metadata.created.timestamp`), so a descendant
 * merges into its ancestor's object value, the shortest ancestor first.
 */
function mergeOverlaps(updates) {
  const ancestorKeys = Object.keys(updates)
    .filter((key) => updates[key] !== DELETE && isPlainObject(updates[key]))
    .sort((a, b) => a.split('.').length - b.split('.').length);

  for (const ancestorKey of ancestorKeys) {
    if (!(ancestorKey in updates)) {
      continue;
    }

    const descendantKeys = Object.keys(updates).filter((key) => key.startsWith(`${ancestorKey}.`));
    for (const descKey of descendantKeys) {
      // A delete can't be nested inside a set object, so there the key is only dropped
      applyUpdates(updates[ancestorKey], { [descKey.substring(ancestorKey.length + 1)]: updates[descKey] });
      delete updates[descKey];
    }
  }
}

/**
 * Split a merged dot-notation update map into the REST patch pieces: the
 * updateMask field paths (sets AND deletes) and the nested body object
 * (sets only: a masked path absent from the body is a delete).
 */
function buildPatch(mergedUpdates) {
  const sets = Object.entries(mergedUpdates).filter(([, value]) => value !== DELETE);
  const body = {};
  applyUpdates(body, Object.fromEntries(sets));

  return { fieldPaths: Object.keys(mergedUpdates), sets: body };
}

/**
 * Work out what the fixes make of one document and whether it is valid then, and save it
 * before and after. It writes nothing to the database, so the file with a document as it was
 * is there before the page is written.
 *
 * @param {{ id: string, data: Object }} doc - The document as read; its data is mutated
 * @param {Object} migration - `{ firestore, fixes, validate, snapshotDir }`
 * @returns {Promise<Object>} `{ doc, before, notes, notices, errors, deleted, patch, validation }`:
 *   `patch` null with nothing to write, `errors` what a fix could not judge, `notices` what a person
 *   has to act on, `notes` a line each, or `{ notice }`, or `{ fix }` and `{ remove }`, whose words wait
 *   for the outcome. `{ doc, unread }` alone, the error, when a fix could not read another document
 */
async function judgeDocument(doc, { firestore, fixes, validate, snapshotDir }) {
  const { data } = doc;
  const before = JSON.parse(JSON.stringify(data));
  const notes = [];
  const notices = [];
  const errors = [];
  const updates = {};
  let deleted = false;

  // A read that failed is told from a fix that broke: the first ends the migration
  let unread = null;
  const db = {
    getDoc: (docPath) => firestore.getDoc(docPath).catch((error) => {
      unread = error;
      throw error;
    }),
  };

  // One after the other: fixes depend on each other
  for (const fix of fixes) {
    try {
      const found = await fix(data, doc, db);
      if (!found) {
        continue;
      }

      if (found.__delete__) {
        deleted = true;
        notes.push({ remove: found.reason || 'unknown' });
        break;
      }

      const { __logs__: lines, __notices__: told, ...fields } = found;
      notes.push(...(lines || []), ...(told || []).map((notice) => ({ notice })));
      notices.push(...(told || []));

      const names = Object.keys(fields);
      if (names.length === 0) {
        continue;
      }
      notes.push({
        fix: [
          ...names.filter((name) => fields[name] !== DELETE).map((name) => `+${name}`),
          ...names.filter((name) => fields[name] === DELETE).map((name) => `-${name}`),
        ].join(', '),
      });
      // A field set whole holds what an earlier fix wrote inside it, so that one is out of date
      for (const older of Object.keys(updates).filter((key) => names.some((name) => key.startsWith(`${name}.`)))) {
        delete updates[older];
      }
      Object.assign(updates, fields);
      applyUpdates(data, fields);
    } catch (error) {
      if (unread) return { doc, unread };
      errors.push(`Fix failed: ${error.message}`);
      notes.push(`        ${chalk.red('❌')} ${chalk.red('Fix failed')}${chalk.dim(`: ${error.message}`)}`);
    }
  }

  const snapshot = (value) => writeJson(join(snapshotDir, `${doc.id}.json`), { before, ...value });
  if (deleted) {
    snapshot({ after: null, deleted: true });
    return { doc, before, notes, notices, errors, deleted, patch: null, validation: null };
  }

  mergeOverlaps(updates);
  const fixed = Object.keys(updates).length > 0;
  const validation = validate ? await validate(data, doc.id) : null;
  snapshot({ after: data, fixed, valid: validation ? validation.valid : null });

  return { doc, before, notes, notices, errors, deleted, patch: fixed ? buildPatch(updates) : null, validation };
}

/**
 * Write one page, as one change: each document in one write of its own, whatever becomes of
 * the others. One that changed since the page was read is refused, or a payment that landed
 * in between would be undone. A refused one gets its `refusal`, and the reason names it.
 *
 * @param {Object} context - Handler context
 * @param {Object[]} entries - The page's judgeDocument() results
 * @param {{ collection: string, page: number }} where - For the words, which hold no content
 */
async function writePage(context, entries, { collection, page }) {
  const { firestore, options } = context;
  const work = entries.filter(({ deleted, patch }) => deleted || patch);
  if (work.length === 0) {
    return;
  }

  const removed = work.filter(({ deleted }) => deleted).length;
  const counts = [
    ...(work.length > removed ? [`fix ${work.length - removed}`] : []),
    ...(removed > 0 ? [`delete ${removed}`] : []),
  ];

  // An audit is a dry run to `change`
  await change({ ...context, options: { ...options, dryRun: !isExecute(context) } }, {
    what: `${counts.join(' and ')} of the ${entries.length} documents on page ${page} of ${collection}`,
    write: async () => {
      const answers = await Promise.allSettled(work.map(({ doc, deleted, patch }) => (deleted
        ? firestore.deleteDoc(`${collection}/${doc.id}`, { updateTime: doc.updateTime })
        : firestore.patchDoc(`${collection}/${doc.id}`, patch.sets, patch.fieldPaths, { updateTime: doc.updateTime }))));

      const refused = work.filter((entry, index) => {
        entry.refusal = answers[index].reason;
        // What was judged valid or not was never written, so nothing is said of it
        if (entry.refusal) entry.validation = null;
        return entry.refusal;
      });
      if (refused.length > 0) {
        const names = refused.slice(0, SHOWN_IDS).map(({ doc }) => doc.id).join(', ');
        const more = refused.length > SHOWN_IDS ? ` and ${refused.length - SHOWN_IDS} more` : '';
        throw new Error(`${refused.length} refused, ${names}${more}: ${firstLine(refused[0].refusal)}`);
      }
    },
  });
}

/**
 * The lines of one document: what each fix did, a refused write, and what is still invalid
 */
function documentLines({ notes, refusal, validation }, execute) {
  const planned = execute ? 'made' : 'planned';
  const words = OUTCOMES[refusal ? 'refused' : planned];
  const lines = notes.map((note) => {
    if (typeof note === 'string') {
      return note;
    }
    if (note.notice) {
      return `          ${chalk.yellow('⚠')} ${chalk.yellow(note.notice)}`;
    }
    const act = note.remove ? `${words.remove} (${chalk.cyan(note.remove)})` : `${words.fix} (${chalk.cyan(note.fix)})`;
    return `        ${words.color(words.mark)} ${words.color(act)}`;
  });

  if (refusal) {
    lines.push(`        ${chalk.red('❌')} ${chalk.red('Write failed')}${chalk.dim(`: ${refusal.message}`)}`);
  }
  if (validation?.valid) {
    lines.push(`        ${chalk.green('✓')} ${chalk.green('Valid')}`);
  }
  for (const error of validation && !validation.valid ? validation.errors : []) {
    lines.push(`        ${chalk.red('❌')} ${chalk.red(error.field)}${chalk.dim(`: ${error.message}`)}`);
  }

  return lines;
}

/**
 * Run a migration over a collection.
 *
 * @param {Object} context - Handler context (brandId, brandRoot, firestore, options, changes)
 * @param {Object} options - Migration options
 * @param {string} options.collection - Collection path to iterate
 * @param {Array<Function>} options.fixes - Fix functions: (data, doc, db) => updates object or null
 * @param {Function} options.validate - Validate function: (data, docId) => { valid, errors }
 * @param {number} options.batchSize - Batch size (default: 500)
 * @returns {Object} { output: { [collection]: stats }, status?, reason?, error? }: `error` for a
 *   read that failed. A refused document is on `context.changes`
 */
async function runMigration(context, options) {
  const { brandRoot, firestore } = context;
  const { collection, fixes = [], validate } = options;
  const execute = isExecute(context);
  const verbose = context.options?.verbose || false;
  // A CLI value arrives as a STRING, and `--limit 0` means "no limit": the bare
  // read takes "0" as truthy and caps the batch at zero documents.
  const limit = Number(context.options?.limit) || 0;
  // An id typed twice is one document, and one write
  const ids = context.options?.ids ? [...new Set(String(context.options.ids).split(',').map((id) => id.trim()))] : null;
  const pageSize = Math.min(options.batchSize || PAGE_SIZE, limit || Infinity);

  const vetoed = context.options?.execute && context.options?.dryRun;
  const modeLabel = execute
    ? chalk.red(' [EXECUTE]')
    : chalk.yellow(vetoed ? ' [AUDIT: --dry-run vetoes --execute]' : ' [AUDIT: pass --execute to write]');
  const limitLabel = limit ? chalk.dim(` (limit: ${chalk.cyan(limit)})`) : '';
  const idsLabel = ids ? chalk.dim(` (${chalk.cyan(ids.length)} specific IDs)`) : '';
  console.log(`    ${chalk.dim('→')} Processing ${chalk.cyan(collection)} for ${chalk.cyan(firestore.projectId)}...${modeLabel}${limitLabel}${idsLabel}`);

  // Track stats
  const stats = {
    totalDocs: 0,
    validDocs: 0,
    invalidDocs: 0,
    docsFixed: 0,
    docsDeleted: 0,
    errors: 0,
    invalidDocIds: [],
    errorDocIds: [],
    noticeDocIds: [],
  };
  let unjudged = 0;

  // To the millisecond: two migrations may take one collection in the same second, and the
  // second one's files would replace each document as it was before the first
  const snapshotDir = join(brandRoot, '.omega', 'migrations', collection, new Date().toISOString().replace(/[:.]/g, '-'));

  const pages = readPages(firestore, collection, { ids, pageSize, onePage: limit > 0 });
  let readError = null;

  for (let page = 1; ; page++) {
    let next;
    try {
      next = await pages.next();
    } catch (error) {
      readError = tellFailure(error, `read ${collection}`);
      break;
    }
    if (next.done) {
      break;
    }

    const { docs, total } = next.value;
    const entries = await Promise.all(docs.map((doc) => judgeDocument(doc, { firestore, fixes, validate, snapshotDir })));
    const stuck = entries.find(({ unread }) => unread);
    if (stuck) {
      readError = tellFailure(stuck.unread, `read a document that ${collection}/${stuck.doc.id} points to`);
      break;
    }
    await writePage(context, entries, { collection, page });

    // Flush logs and update stats
    for (const entry of entries) {
      const { doc, before, notices, deleted, patch, refusal, validation } = entry;
      const errors = [...entry.errors, ...(refusal ? [`Write failed: ${refusal.message}`] : [])];
      stats.totalDocs++;

      // Only log docs with fixes, errors, deletions, or invalid: skip "Valid" only docs unless verbose
      if (patch || deleted || errors.length > 0 || validation?.valid === false || verbose) {
        console.log(chalk.cyan(`      [${stats.totalDocs}/${total}] ${doc.id}`));
        if (verbose) {
          console.log(chalk.dim(JSON.stringify(before, null, 2).split('\n').map((l) => `        ${l}`).join('\n')));
        }
        for (const line of documentLines(entry, execute)) {
          console.log(line);
        }
      }

      unjudged += entry.errors.length;
      stats.errors += errors.length;
      if (errors.length > 0) {
        stats.errorDocIds.push({ id: doc.id, errors });
      }
      // Nothing came of a refused document, and the run that does it names it then
      if (notices.length > 0 && !refusal) {
        stats.noticeDocIds.push({ id: doc.id, notices });
      }
      if (deleted && !refusal) {
        stats.docsDeleted++;
      } else if (patch && !refusal) {
        stats.docsFixed++;
      }
      if (validation?.valid === true) {
        stats.validDocs++;
      } else if (validation?.valid === false) {
        stats.invalidDocs++;
        stats.invalidDocIds.push(doc.id);
      }
    }

    // Progress log every batch
    console.log(chalk.dim(`      Processed ${chalk.cyan(`${stats.totalDocs}/${total}`)} documents...`));
  }

  const counts = {
    totalDocs: stats.totalDocs,
    validDocs: validate ? stats.validDocs : undefined,
    invalidDocs: validate ? stats.invalidDocs : undefined,
    docsFixed: fixes.length > 0 ? stats.docsFixed : undefined,
    docsDeleted: stats.docsDeleted > 0 ? stats.docsDeleted : undefined,
    errors: stats.errors > 0 ? stats.errors : undefined,
  };
  const named = {
    errorDocIds: stats.errorDocIds.length > 0 ? stats.errorDocIds : undefined,
    invalidDocIds: stats.invalidDocIds.length > 0 ? stats.invalidDocIds : undefined,
    noticeDocIds: stats.noticeDocIds.length > 0 ? stats.noticeDocIds : undefined,
  };

  // Save summary.json
  const summaryPath = join(snapshotDir, '_summary.json');
  writeJson(summaryPath, {
    collection,
    brandId: context.brandId,
    projectId: firestore.projectId,
    execute,
    timestamp: new Date().toISOString(),
    stats: counts,
    ...named,
    readError: readError ?? undefined,
  });

  // Console summary
  const parts = [`${chalk.bold(stats.totalDocs)} total`];
  if (stats.docsFixed > 0) {
    parts.push(`${chalk.green(chalk.bold(stats.docsFixed))} fixed`);
  }
  if (stats.docsDeleted > 0) {
    parts.push(`${chalk.red(chalk.bold(stats.docsDeleted))} deleted`);
  }
  if (validate) {
    parts.push(`${chalk.green(chalk.bold(stats.validDocs))} valid`);
  }
  if (stats.invalidDocs > 0) {
    parts.push(`${chalk.red(chalk.bold(stats.invalidDocs))} invalid`);
  }
  if (stats.errors > 0) {
    parts.push(`${chalk.red(chalk.bold(stats.errors))} errors`);
  }

  const hasIssues = readError || stats.errors > 0 || stats.invalidDocs > 0;
  const icon = hasIssues ? chalk.yellow('⚠') : chalk.green('✓');
  console.log(`    ${icon} ${parts.join(', ')}`);
  console.log(`    ${chalk.dim(`Log: ${summaryPath}`)}`);

  // Show retry hint if there are errors
  if (stats.errorDocIds.length > 0) {
    const errorIds = stats.errorDocIds.map((e) => e.id).join(',');
    console.log(`    ${chalk.yellow('Retry failed:')} --ids=${errorIds}`);
  }
  if (stats.invalidDocIds.length > 0) {
    const invalidIds = stats.invalidDocIds.join(',');
    console.log(`    ${chalk.yellow('Review invalid:')} --ids=${invalidIds}`);
  }
  if (stats.noticeDocIds.length > 0) {
    const noticeIds = stats.noticeDocIds.map(({ id }) => id).join(',');
    console.log(`    ${chalk.yellow('Settle by hand:')} --ids=${noticeIds}`);
  }
  console.log('');

  const output = { [collection]: { ...counts, ...named } };
  if (readError) {
    return { output, status: 'error', error: readError };
  }

  // A document no fix could judge, or that is still invalid, is for a person to look at
  if (unjudged > 0 || stats.invalidDocs > 0) {
    return { output, status: 'warned', reason: `${unjudged} doc(s) errored, ${stats.invalidDocs} invalid` };
  }
  return { output };
}

/**
 * Run one migration over several collections, one after another. A read that failed is
 * credentials or permissions, which every collection after it would hit too, so it ends the
 * run. A refused document stops none of them.
 *
 * @param {Object} context - Handler context, as runMigration takes it
 * @param {Array<Object>} migrations - runMigration's options, one per collection
 * @param {Object} [options]
 * @param {string} [options.prefix] - Goes before each collection's name in the output, for a
 *   collection that another migration of the same walk takes too: all outputs land in one flat map
 * @returns {Object} As runMigration, `output` with one stats block per collection
 */
async function runMigrations(context, migrations, { prefix = '' } = {}) {
  const output = {};
  const warnings = [];

  for (const migration of migrations) {
    const result = await runMigration(context, migration);

    for (const [name, stats] of Object.entries(result.output)) {
      output[`${prefix}${name}`] = stats;
    }

    if (result.status === 'error') {
      return { ...result, output };
    }

    if (result.status === 'warned') {
      warnings.push(`${migration.collection}: ${result.reason}`);
    }
  }

  return warnings.length > 0 ? { output, status: 'warned', reason: warnings.join('; ') } : { output };
}

module.exports = { runMigration, runMigrations, isExecute, FieldValue };
