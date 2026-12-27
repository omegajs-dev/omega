/**
 * file-accept: whether a file is one a field takes, for a file that is dropped on a form
 * (modules/form-manager.js). The browser asks its `accept` in its own dialog alone.
 */

// What a file is by its name, for a browser that gives it no type
const CATEGORY_OF_EXTENSION = {
  '.jpg': 'image/', '.jpeg': 'image/', '.png': 'image/', '.gif': 'image/',
  '.webp': 'image/', '.svg': 'image/', '.bmp': 'image/', '.ico': 'image/',
  '.pdf': 'application/pdf',
};

/**
 * @param {File} file
 * @param {string} accept - the field's `accept`, such as "image/*,.pdf"
 * @returns {boolean}
 */
export function matchesAccept(file, accept) {
  const fileName = file.name.toLowerCase();
  const fileType = (file.type || '').toLowerCase();

  return accept.split(',').map((type) => type.trim().toLowerCase()).some((type) => {
    // Extension match (e.g., ".pdf")
    if (type.startsWith('.')) {
      return fileName.endsWith(type);
    }

    // Wildcard MIME match (e.g., "image/*")
    if (type.endsWith('/*')) {
      const kind = fileType || CATEGORY_OF_EXTENSION[`.${fileName.split('.').pop()}`] || '';

      return kind.startsWith(type.slice(0, -1));
    }

    // Exact MIME match (e.g., "application/pdf")
    return fileType === type;
  });
}
