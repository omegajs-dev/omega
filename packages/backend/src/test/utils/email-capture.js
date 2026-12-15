/**
 * Testing-mode email capture: the sink `Transactional.send()` writes to instead of
 * handing an email to SendGrid, and the TEST helpers that read it back
 * (docs/backend/email-system.md § The testing-mode capture).
 *
 * The store is a FILE, `<projectDir>/.temp/test-emails.jsonl`, because the emulator's
 * worker and the test runner are two processes, and a plain-node case has no Firestore.
 */
const path = require('path');
const jetpack = require('fs-jetpack');

const { TEMP_DIR_NAME } = require('./test-mode-file.js');

const CAPTURE_FILENAME = 'test-emails.jsonl';

// The rendered email's visible text, trimmed to what a test reads it for: the
// order template puts its SUMMARY rows (the product name, the totals) in the first
// few hundred characters, above the fold of every variant.
const SUMMARY_LIMIT = 1000;

// One record must stay inside PIPE_BUF (4096) so the append is atomic against
// another process's. Measured in BYTES, which is what the write syscall counts —
// a summary of emoji and accented characters is longer on disk than in characters.
// Only the summary is trimmable, so it absorbs the overflow.
const LINE_LIMIT = 4000;

/**
 * Resolve the absolute path to the capture file for a given consumer project.
 *
 * @param {string} projectDir - Consumer project root (the directory that contains
 *                              `firebase.json` and the staged `dist/`).
 * @returns {string} Absolute path to `<projectDir>/.temp/test-emails.jsonl`.
 */
function getCaptureFilePath(projectDir) {
  return path.join(projectDir, TEMP_DIR_NAME, CAPTURE_FILENAME);
}

/**
 * Resolve the consumer project root from a booted Omega instance.
 *
 * `omega.cwd` is the staged tree the process booted with, `<projectDir>/dist`
 * in BOTH processes: a test run's runner host boots there
 * (src/test/runner-host.js), and so do the emulator's function workers. So the
 * parent is the project root either way, as the test-mode watcher resolves it.
 * @param {object} omega - A booted Omega instance
 * @returns {string} The consumer project root
 */
function resolveProjectDir(omega) {
  // An Omega instance that never booted has no project, and a capture written to the
  // wrong directory is worse than none: the reader would see an empty store and
  // report a missing email.
  if (!omega || !omega.cwd) {
    throw new Error('email-capture: omega.cwd is unset — cannot resolve the project the capture store lives under');
  }

  return path.dirname(omega.cwd);
}

/**
 * Reduce rendered email HTML to the visible text a test asserts against.
 *
 * Drops <style>/<head> content, strips tags, decodes the entities the templates
 * emit (`&#128512;`, `&amp;`, `&ndash;`, …) and collapses whitespace — so the
 * product name a template printed as `<strong>Brand Premium</strong>` reads back as
 * `Brand Premium`.
 *
 * @param {string} html - The rendered email body
 * @returns {string} Collapsed visible text, capped at SUMMARY_LIMIT
 */
function summarize(html) {
  if (!html || typeof html !== 'string') {
    return '';
  }

  const text = html
    .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#(\d+);/g, (match, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (match, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&nbsp;/g, ' ')
    .replace(/&ndash;/g, '–')
    .replace(/&mdash;/g, '—')
    .replace(/&minus;/g, '−')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, '\'')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();

  return text.slice(0, SUMMARY_LIMIT);
}

/**
 * Record one captured email. Called by the mailer's seam, never by a test.
 *
 * @param {object} omega - The booted Omega instance whose project owns the store
 * @param {object} options
 * @param {object[]} options.to - The built email's `to` list (`[{ email, name }]`)
 * @param {string} options.template - The template that rendered it (post legacy-name resolution)
 * @param {string} options.subject - The subject line
 * @param {string} options.html - The rendered body, reduced to `summary`
 * @param {number|null} [options.sendAt] - The scheduled UNIX second, or null for "now"
 * @returns {object} The record as written
 */
function recordCaptured(omega, { to, template, subject, html, sendAt }) {
  const record = {
    to: (to || []).map((entry) => entry.email).filter(Boolean),
    template: template || null,
    subject: subject || null,
    summary: summarize(html),
    sendAt: sendAt || null,
  };

  let line = JSON.stringify(record);

  // Trim the summary — the only growable field — until the line fits the atomic
  // append bound, measured in the bytes the append actually writes.
  while (Buffer.byteLength(line) > LINE_LIMIT && record.summary.length > 0) {
    const excess = Buffer.byteLength(line) - LINE_LIMIT;

    record.summary = record.summary.slice(0, record.summary.length - Math.max(1, Math.min(record.summary.length, excess)));
    line = JSON.stringify(record);
  }

  // Nothing left to trim and still over: the record is over the bound on its
  // envelope alone (a recipient list long enough to fill it). Appending it anyway
  // would tear a concurrent process's line and lose BOTH records, so this is the
  // point to fail at — loudly, naming the send.
  if (Buffer.byteLength(line) > LINE_LIMIT) {
    throw new Error(`email-capture: record for "${record.subject}" is ${Buffer.byteLength(line)} bytes with nothing left to trim, over the ${LINE_LIMIT}-byte atomic-append bound (${record.to.length} recipients)`);
  }

  jetpack.append(getCaptureFilePath(resolveProjectDir(omega)), `${line}\n`);

  return record;
}

/**
 * Read every captured email, in the order it was sent.
 *
 * @param {object} omega - The booted Omega instance whose project owns the store
 * @returns {object[]} `[{ to, template, subject, summary, sendAt }]` — empty when nothing was captured
 */
function readCaptured(omega) {
  const filePath = getCaptureFilePath(resolveProjectDir(omega));
  const contents = jetpack.read(filePath, 'utf8');

  if (!contents) {
    return [];
  }

  return contents
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch (e) {
        // A torn line means the atomic-append bound above was breached, which no
        // record can do by construction — so it is a defect here, not bad input.
        throw new Error(`email-capture: unparseable record in ${filePath} — ${e.message}`);
      }
    });
}

/**
 * Delete the capture store. A test clears BEFORE the act it is proving, so the
 * records it reads back are its own.
 *
 * @param {object} omega - The booted Omega instance whose project owns the store
 */
function clearCaptured(omega) {
  jetpack.remove(getCaptureFilePath(resolveProjectDir(omega)));
}

module.exports = {
  CAPTURE_FILENAME,
  SUMMARY_LIMIT,
  LINE_LIMIT,
  getCaptureFilePath,
  resolveProjectDir,
  summarize,
  recordCaptured,
  readCaptured,
  clearCaptured,
};
