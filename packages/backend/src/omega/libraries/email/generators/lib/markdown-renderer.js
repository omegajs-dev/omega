/**
 * Markdown renderer: walks the `structure` object structure.js produced, with no AI,
 * into a document for Beehiiv's block editor. The rendered HTML is one giant block
 * there, so each section is a standalone `## heading` block, and an ad can be
 * dropped between two of them.
 *
 * `structure._meta.template` picks the body shape: `field-report` reads dispatches[],
 * every other template the classic sections[].
 */
const { sponsorshipsFor, safeUrl } = require('./templates/newsletter-shared.js');

/**
 * Render a newsletter structure as markdown.
 *
 * @param {object} args
 * @param {object} args.structure - The output of generateStructure()
 * @param {object} [args.brand] - { name, url, id }
 * @param {string[]} [args.imagePaths] - Per-section image URLs (same order as sections/dispatches)
 * @param {Array<{position, eyebrowText, image, headline, body, url, ctaLabel}>} [args.sponsorships] - Optional sponsorships
 * @returns {string} Markdown document
 */
function renderMarkdown({ structure, brand, imagePaths, sponsorships }) {
  if (!structure) {
    throw new Error('markdown-renderer: structure is required');
  }

  const template = structure._meta?.template || 'clean';
  const parts = [];

  // ----- Header -----
  if (structure.subject) {
    parts.push(`# ${structure.subject}`);
  }

  if (structure.preheader) {
    parts.push(`_${structure.preheader}_`);
  }

  // Field-report-only opener: TLDR strip + dateline
  if (template === 'field-report') {
    if (structure.dateline) {
      parts.push(`**${structure.dateline.toUpperCase()} —** _Filed today_`);
    }

    if (structure.tldr) {
      parts.push(`> **TL;DR** — ${structure.tldr}`);
    }
  }

  // Classic intro
  if (structure.intro) {
    parts.push(structure.intro);
  }

  // Top sponsorships (above sections)
  for (const sp of sponsorshipsFor(sponsorships, 'top')) {
    parts.push('---');
    parts.push(renderSponsorshipMarkdown(sp));
  }

  parts.push('---');

  // ----- Body -----
  const sections = getBodySections(structure, template);

  // Middle sponsorships stand before the section the HTML templates splice them at
  const middleIdx = Math.floor(sections.length / 2);
  const middle = sponsorshipsFor(sponsorships, 'middle');

  for (let i = 0; i < sections.length; i++) {
    if (i === middleIdx) {
      pushSponsorships(parts, middle);
    }

    const block = renderSection(sections[i], i, imagePaths, template);

    if (!block) {
      continue;
    }

    parts.push(block);
    parts.push('---');
  }

  // An issue with no sections has no section for them to stand before
  if (!sections.length) {
    pushSponsorships(parts, middle);
  }

  // End sponsorships (above signoff)
  pushSponsorships(parts, sponsorshipsFor(sponsorships, 'end'));

  // ----- Footer -----
  if (structure.signoff) {
    // Signoffs are stored with literal "\n" — convert to a markdown line break.
    parts.push(structure.signoff.replace(/\n/g, '  \n'));
  }

  if (Array.isArray(structure.citations) && structure.citations.length) {
    parts.push('---');
    parts.push('## Notes');

    for (let i = 0; i < structure.citations.length; i++) {
      const c = structure.citations[i];

      if (!c?.note) {
        continue;
      }

      const src = c.source ? ` — _${c.source}_` : '';
      parts.push(`${i + 1}. ${c.note}${src}`);
    }
  }

  if (Array.isArray(structure.tags) && structure.tags.length) {
    parts.push(`_Tags: ${structure.tags.map((t) => `#${t}`).join(' ')}_`);
  }

  if (brand?.name && brand?.url) {
    parts.push(`---\n_You're receiving this because you subscribed to [${brand.name}](${brand.url})._`);
  }

  // Join with blank-line separators; collapse any accidental triple-newlines.
  return `${parts.join('\n\n').replace(/\n{3,}/g, '\n\n').trim()}\n`;
}

/**
 * Extract the "body sections" — what we'll loop over to render as ## headings.
 * The shape depends on the template.
 */
function getBodySections(structure, template) {
  if (template === 'field-report' && Array.isArray(structure.dispatches)) {
    return structure.dispatches.map((d) => ({
      kind: 'dispatch',
      title: d.headline,
      kicker: d.kicker,
      byline: d.byline,
      location: d.location,
      lede: d.lede,
      body: d.dispatch,
      dataPoints: d.dataPoints,
      image_prompt: d.image_prompt,
      cta: d.cta,  // injected post-generation (e.g. linked-article "Read more")
    }));
  }

  // Classic shape (clean, editorial)
  if (Array.isArray(structure.sections)) {
    return structure.sections.map((s) => ({
      kind: 'section',
      title: s.title,
      body: s.body,
      image_prompt: s.image_prompt,
      cta: s.cta,  // injected post-generation (e.g. linked-article "Read more")
    }));
  }

  return [];
}

/**
 * Render a single section/dispatch as a self-contained markdown block.
 * Empty sections (no title and no body) return null so the caller can skip
 * them entirely — avoids "## undefined" stubs and dangling `---` dividers.
 */
function renderSection(section, idx, imagePaths, template) {
  if (!section?.title && !section?.body) {
    return null;
  }

  const lines = [];

  // Kicker prefix (field-report only)
  if (section.kicker) {
    lines.push(`**${section.kicker.toUpperCase()}**`);
  }

  if (section.title) {
    lines.push(`## ${section.title}`);
  }

  // Byline / location bar (field-report only)
  if (section.byline || section.location) {
    const parts = [];
    if (section.location) parts.push(`**${section.location.toUpperCase()}**`);
    if (section.byline) parts.push(`_${section.byline}_`);
    lines.push(parts.join(' — '));
  }

  // Image (if hosted)
  const imageUrl = imagePaths && imagePaths[idx];

  if (imageUrl && !imageUrl.startsWith('about:')) {
    const alt = section.image_prompt || section.title || `Section ${idx + 1}`;
    lines.push(`![${alt.replace(/[\[\]]/g, '')}](${imageUrl})`);
  }

  // Lede (field-report)
  if (section.lede) {
    lines.push(`_${section.lede}_`);
  }

  // Data points (field-report)
  if (Array.isArray(section.dataPoints) && section.dataPoints.length) {
    const rows = section.dataPoints
      .map((dp) => `| **${dp.label || ''}** | ${dp.value || ''} |`)
      .join('\n');
    lines.push(`| Metric | Value |\n|---|---|\n${rows}`);
  }

  // Body
  if (section.body) {
    lines.push(section.body);
  }

  // CTA (e.g. "Read the full article →") — injected by code post-generation,
  // never authored by the AI. The MJML template renders section.cta via
  // sectionCard; this is the markdown equivalent for the Beehiiv-paste view.
  if (section.cta?.url && section.cta?.label) {
    lines.push(`[${section.cta.label} →](${section.cta.url})`);
  }

  return lines.join('\n\n');
}

/**
 * Push each sponsorship's block, each followed by a divider.
 */
function pushSponsorships(parts, list) {
  for (const sp of list) {
    parts.push(renderSponsorshipMarkdown(sp));
    parts.push('---');
  }
}

/**
 * Render a sponsorship as markdown, from the same fields sponsorshipBlock()
 * renders in the HTML. The image and the button label both link to its url.
 */
function renderSponsorshipMarkdown(sp) {
  // safeUrl() judges the scheme; its HTML escaping would leave &amp; in raw markdown
  const url = safeUrl(sp.url) && String(sp.url).trim();
  const lines = [`**${sp.eyebrowText || 'Sponsored'}**`];

  if (sp.image) {
    const alt = String(sp.headline || sp.label || 'Sponsor').replace(/[\[\]]/g, '');
    lines.push(`[![${alt}](${sp.image})](${url})`);
  }

  if (sp.headline) {
    lines.push(`### ${sp.headline}`);
  }

  if (sp.body) {
    lines.push(sp.body);
  }

  lines.push(`**[${sp.ctaLabel || 'Learn more'}](${url})**`);

  return lines.join('\n\n');
}

module.exports = {
  renderMarkdown,
};
