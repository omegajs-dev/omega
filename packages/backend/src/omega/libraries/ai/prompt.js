/**
 * Prompt-segment resolution for the unified AI library.
 *
 * `normalizePrompt` reads the two `options.prompt` forms, for the normalize point and
 * every provider. `loadContent` reads a prompt file and fills its placeholders, for the
 * normalize point alone: filled twice, a user's own text would be read as a template.
 * `stringifyContent` reads the text of a turn, for all of them and the check of a text.
 */
const jetpack = require('fs-jetpack');
const _ = require('lodash');
const powertools = require('node-powertools');

// Roles permitted in the `options.prompt` array. Order is canonical per the
// OpenAI Model Spec authority hierarchy (system > developer > user > ctx).
const VALID_PROMPT_ROLES = new Set(['system', 'developer', 'user', 'assistant']);

// Normalize the `options.prompt` input (one object, or an array of segments) into
// [{ role, path, content, settings }, ...]. Nothing given is []; an omitted role
// is 'system'; an invalid role throws.
function normalizePrompt(input) {
  const segments = Array.isArray(input)
    ? input
    : (input && (input.path || input.content || input.settings)) ? [input] : [];

  return segments.map((segment) => {
    const role = segment.role || 'system';

    if (!VALID_PROMPT_ROLES.has(role)) {
      throw new Error(`Invalid prompt role: ${role}. Valid roles: ${[...VALID_PROMPT_ROLES].join(', ')}`);
    }

    return {
      role: role,
      path: segment.path || '',
      content: segment.content || '',
      settings: segment.settings || {},
    };
  });
}

function loadContent(input) {
  let content = '';

  // Load content
  if (input.path) {
    // Convert to array if not already
    const pathArray = Array.isArray(input.path) ? input.path : [input.path];

    // Load and concatenate all files
    for (const path of pathArray) {
      const exists = jetpack.exists(path);

      if (!exists) {
        return new Error(`Path ${path} not found`);
      } else if (exists === 'dir') {
        return new Error(`Path ${path} is a directory`);
      }

      try {
        const fileContent = jetpack.read(path);
        content += (content ? '\n' : '') + fileContent;
      } catch (e) {
        return new Error(`Error reading file ${path}: ${e}`);
      }
    }
  } else {
    content = input.content;
  }

  // No settings, no template: even an empty object would fill `{constructor}`
  return (_.isEmpty(input.settings) ? content : powertools.template(content, input.settings)).trim();
}

// The text of a turn, whose content is a text or a list of blocks. The one reader, so the
// check of a text never sees another one than the AI
function stringifyContent(content) {
  if (Array.isArray(content)) {
    return content
      .filter((c) => c?.type === 'input_text' || c?.type === 'text')
      .map((c) => c.text || '')
      .join('\n');
  }

  return String(content || '');
}

module.exports = {
  VALID_PROMPT_ROLES,
  normalizePrompt,
  loadContent,
  stringifyContent,
};
