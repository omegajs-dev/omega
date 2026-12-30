/**
 * What a newsletter's structure step sends of one source: its topic, then its summary and
 * takeaways, or the start of its content where it has no summary. The filter has the same words
 * checked ahead of it.
 *
 * The publication's name (`source.from`) is left out on purpose: the AI cannot put into the
 * body what it was never told.
 */

// How much of a source's content is sent
const EXCERPT_LENGTH = 1500;

/**
 * @param {object} source - A newsletter source record (id, subject, source: { subject, content }, ai: { headline, summary, takeaways })
 * @param {number} index - Its place among the sources, from 0
 * @returns {string} The source's block of the prompt
 */
function sourceText(source, index) {
  const raw = source.source || {};
  const headline = source.ai?.headline || raw.subject || source.subject || `Topic ${index + 1}`;
  const summary = source.ai?.summary || '';
  const takeaways = (source.ai?.takeaways || []).join('; ');
  const excerpt = !summary && raw.content ? raw.content.slice(0, EXCERPT_LENGTH) : '';

  return [
    `[Research ${index + 1}]`,
    `Topic: ${headline}`,
    summary ? `Summary: ${summary}` : '',
    takeaways ? `Key takeaways: ${takeaways}` : '',
    excerpt ? `Raw content (excerpt):\n${excerpt}` : '',
  ].filter(Boolean).join('\n');
}

module.exports = { sourceText };
