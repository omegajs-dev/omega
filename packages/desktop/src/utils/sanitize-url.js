// sanitize-url: zero-trust URL gate for any string passed to `shell.openExternal`,
// `BrowserWindow.loadURL`, or any other API that resolves a URL protocol.
//
// The URL unchanged for `http:` or `https:`, and `''` for anything else (`javascript:`,
// `file:`, `data:`, ...), so a caller can no-op without a try/catch. Do NOT route a custom
// scheme like `restart-manager://` or `mailto:` through this helper.

function sanitizeURL(url) {
  if (!url || typeof url !== 'string') return '';
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return url;
  } catch (e) {
    return '';
  }
}

module.exports = sanitizeURL;
