/**
 * Ensure @omega.js/backend's segments exist in SendGrid with the right query_dsl.
 *
 * The segment list comes from @omega.js/backend's marketing SSOT; each one's
 * query_dsl is rebuilt from its conditions and compared against the live
 * segment (the list endpoint omits query_dsl, so present segments cost one
 * detail read each). This brand's orphaned `__temp_<brand.id>_<digits>`
 * segments (leaked by @omega.js/backend's brand-scoped campaign sends on crash)
 * are swept; another brand's, maybe mid-send, stay. Segments @omega.js/backend
 * doesn't own are never touched.
 */
const chalk = require('chalk').default;
const { emailProviderForRole } = require('@omega.js/config');
const { segmentsFor, TEMP_SEGMENT_START, isTempSegmentOf } = require('../../../lib/backend-marketing.js');
const { change } = require('../../../lib/change.js');
const { segmentsToWrite } = require('../../../lib/ensure-fields.js');
const { buildQueryDsl } = require('../lib/segment-query.js');
const { printRemoved } = require('../../../lib/removed.js');

const SENDGRID_SEGMENTS = segmentsFor(emailProviderForRole('campaigns').id);

module.exports = async function ensureSegments(context) {
  const { sendgridApi: api, brandConfig } = context;

  const existing = await api.getSegments();

  const temps = existing.filter((s) => s.name.startsWith(TEMP_SEGMENT_START));
  const orphans = temps.filter((s) => isTempSegmentOf(s.name, brandConfig.brand.id));
  printRemoved(orphans.map((s) => s.name));
  const existingByName = Object.fromEntries(
    existing.filter((s) => !temps.includes(s)).map((s) => [s.name, s]),
  );

  // Rebuild every segment's query and diff against the live detail
  const missing = [];
  const stale = [];

  for (const segment of SENDGRID_SEGMENTS) {
    const queryDsl = buildQueryDsl(segment.conditions, segment.logic);
    const sgSegment = existingByName[segment.name];

    if (!sgSegment) {
      missing.push({ ...segment, queryDsl });
      continue;
    }

    const full = await api.getSegment(sgSegment.id);
    if (full.query_dsl !== queryDsl) {
      stale.push({ ...segment, queryDsl, existingId: sgSegment.id });
    }
  }

  if (missing.length === 0 && stale.length === 0) {
    console.log(`      ${chalk.green('✓')} All ${SENDGRID_SEGMENTS.length} segments exist`);
  }

  // This brand's leaked temporary segments
  for (const orphan of orphans) {
    await change(context, {
      what: `delete the leaked temporary segment ${orphan.name}`,
      write: () => api.deleteSegment(orphan.id),
    });
  }

  const made = [];

  for (const segment of segmentsToWrite(context, stale)) {
    const updated = await change(context, {
      what: `update the segment ${segment.display} (${segment.name})`,
      write: async () => {
        try {
          return await api.updateSegment(segment.existingId, segment.name, segment.queryDsl);
        } catch (refusal) {
          // A 400 refuses the change itself, so the segment is deleted and made again. After
          // any other answer, a busy SendGrid's too, the live segment stays as it is.
          if (refusal.status !== 400) throw refusal;
          console.log(`      ${chalk.yellow('↻')} Making ${chalk.cyan(segment.display)} again ${chalk.dim(`(PATCH rejected: ${refusal.message})`)}`);
          await api.deleteSegment(segment.existingId);
          return api.createSegment(segment.name, segment.queryDsl);
        }
      },
    });
    if (updated) made.push(segment);
  }

  for (const segment of segmentsToWrite(context, missing)) {
    const created = await change(context, {
      what: `create the segment ${segment.display} (${segment.name})`,
      write: () => api.createSegment(segment.name, segment.queryDsl),
    });
    if (created) made.push(segment);
  }

  if (made.length === 0) return;

  // SendGrid's own list says what persisted
  const after = new Set((await api.getSegments()).map((s) => s.name));
  const lost = made.filter((segment) => !after.has(segment.name));
  if (lost.length > 0) {
    const reason = `${lost.length} segment(s) failed to persist: ${lost.map((s) => s.name).join(', ')}`;
    console.log(`      ${chalk.yellow('⚠')} ${reason}`);
    return { status: 'warned', reason };
  }
};
