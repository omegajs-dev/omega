// format-fetch-error: flatten a fetch/network error into one short, log-safe line.
//
// wonderful-fetch uses the ENTIRE response body as `error.message`, so a missing brand-site
// endpoint would put a whole HTML 404 page in the log on every poll.

const MAX_LENGTH = 200;

function formatFetchError(error, maxLength) {
  const max = maxLength || MAX_LENGTH;
  const status = (error && typeof error.status === 'number') ? `HTTP ${error.status}: ` : '';

  // Flatten to one line — embedded newlines break grep and bury adjacent log lines.
  let message = String((error && error.message) || error || 'Unknown error')
    .replace(/\s+/g, ' ')
    .trim();

  // An HTML page in the message is pure noise — name it instead of printing it.
  if (/^<!doctype\b|^<html\b/i.test(message)) {
    message = 'response was an HTML page, not the expected resource';
  }

  if (message.length > max) {
    message = `${message.slice(0, max)}… [truncated]`;
  }

  return `${status}${message}`;
}

module.exports = formatFetchError;
