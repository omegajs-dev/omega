/**
 * Classic newsletter content schema, shared by `clean` and `editorial`. A template
 * with a different content shape (field-report) declares its own.
 *
 * CTAs / outbound links are intentionally NOT part of the schema: the AI cannot
 * browse the brand's site, so any URL it authored would be invented.
 */
const CLASSIC_SCHEMA = {
  required: ['intro', 'sections'],
  properties: {
    intro: { type: 'string' },
    sections: {
      type: 'array',
      minItems: 2,
      maxItems: 6,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'body', 'image_prompt'],
        properties: {
          title: { type: 'string' },
          body:  { type: 'string' },
          image_prompt: { type: 'string' },
        },
      },
    },
  },
};

/**
 * Normalize a classic structure post-AI-call. Ensures every section has the
 * fields the templates expect, even when the AI omits an optional.
 */
function normalizeClassic(structure) {
  if (!Array.isArray(structure.sections)) {
    structure.sections = [];
  }

  structure.sections = structure.sections.map((s, i) => ({
    title:        s.title || `Section ${i + 1}`,
    body:         s.body || '',
    image_prompt: s.image_prompt || '',
  }));

  structure.intro = structure.intro || '';
}

module.exports = { CLASSIC_SCHEMA, normalizeClassic };
