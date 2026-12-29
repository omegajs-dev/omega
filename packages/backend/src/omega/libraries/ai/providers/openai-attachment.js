/**
 * One attachment of a message, as OpenAI's APIs take it: a web address as it is, and a file of
 * this machine as a base64 data URL.
 */
const jetpack = require('fs-jetpack');
const mimeTypes = require('mime-types');

/**
 * Load an attachment.
 * @param {string} type - What the caller says it is, for the trace
 * @param {string} content - A web address, a data URL or a path on this machine
 * @param {function(...*): void} _log - Traces the load
 * @returns {{ contentType: 'url'|'base64', data: string }|null} null for none
 * @throws {Error} When the file cannot be read
 */
function loadAttachment(type, content, _log) {
  if (!content) {
    return null;
  }

  _log('Loading attachment:', type, content.substring(0, 100));

  // Handle remote URLs (https://, http://)
  if (content.startsWith('http://') || content.startsWith('https://')) {
    _log('Remote URL detected:', content);
    return {
      contentType: 'url',
      data: content
    };
  }

  // Handle base64 data URLs (data:image/png;base64,...)
  if (content.startsWith('data:')) {
    _log('Base64 data URL detected');
    return {
      contentType: 'base64',
      data: content
    };
  }

  // Handle local file paths - need to read and convert to base64
  try {
    const exists = jetpack.exists(content);
    if (!exists) {
      throw new Error(`File not found: ${content}`);
    }
    if (exists === 'dir') {
      throw new Error(`Path is a directory: ${content}`);
    }

    _log('Local file detected, reading:', content);

    // Read file as buffer
    const fileBuffer = jetpack.read(content, 'buffer');
    if (!fileBuffer) {
      throw new Error(`Failed to read file: ${content}`);
    }

    // Get MIME type from file extension
    const mimeType = mimeTypes.lookup(content) || 'application/octet-stream';
    _log('Detected MIME type:', mimeType);

    // Convert to base64 data URL
    const base64Data = fileBuffer.toString('base64');
    const dataUrl = `data:${mimeType};base64,${base64Data}`;

    _log('Converted to base64 data URL, length:', dataUrl.length);
    return {
      contentType: 'base64',
      data: dataUrl
    };

  } catch (error) {
    _log('Error loading attachment:', error.message);
    throw new Error(`Failed to load attachment: ${error.message}`);
  }
}

module.exports = { loadAttachment };
