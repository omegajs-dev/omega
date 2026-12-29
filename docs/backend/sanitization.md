# Sanitization (XSS Prevention)

The @omega.js/backend request pipeline **trims** whitespace on incoming string fields (via `omega.utilities.trim()`), but for a field that opts out. HTML sanitization is **opt-in**: it does not run by default because it mangles legitimate input like URL query strings (`&` → `&amp;`) and Markdown.

The expectation is that you sanitize at the **HTML-insertion site** (in the template, in the email body, etc.), not at the request boundary.

## How It Works

1. **Trimming**: Every string in `data` is whitespace-trimmed by the pipeline's `trim` step (objects and arrays walked recursively). On for every route.
2. **HTML sanitization**: Off by default. Opt in per route with the `sanitize: true` pipeline option.
3. **Schemas** can mark individual fields with `trim: false` to keep their text as it was sent, and with `sanitize: false` to skip the HTML strip for that field when route-level sanitize is enabled (for fields that legitimately need raw HTML: rich-text editors, email templates).

## Route-Level Opt-In

```javascript
// In src/index.js: enable the HTML strip for a specific function
const { https } = omega.firebase.functions;

omega.functions.myRoute = https.onRequest(
  (req, res) => omega.routes.run('my-route', { req, res }, { sanitize: true }),
);
```

When enabled, every string in `data` is run through `sanitize-html` (strip all tags) unless the schema marks the field with `sanitize: false`.

## Schema Field Opt-Out (when route-level sanitize is on)

```javascript
export default () => ({
  // This field will NOT be sanitized: raw HTML is preserved
  htmlContent: { type: 'string', default: '', sanitize: false },
  // This field IS sanitized when route-level sanitize is enabled
  name: { type: 'string', default: '' },
});
```

A nested object's own `fields` carry `sanitize: false` the same way.

## A Field Whose Text Stays As It Was Sent

```javascript
export default () => ({
  // A file's text: the line end at its last line stays
  content: { type: 'string', required: true, trim: false },
  // Trimmed, as every field that says nothing
  path: { type: 'string', required: true },
});
```

- `trim: false` holds for every text in the field, one in a nested object or list too. A nested object's own `fields` carry it the same way.
- On a route with `{ sanitize: true }`, the HTML strip trims each text it strips too. A field that must keep its spaces there takes both, `trim: false` and `sanitize: false`.
- omega declares it where a whole record or file is sent: `document` of `POST /admin/firestore` and `POST /admin/database`, `before` beside it on the first, `content` of `POST /admin/repo/content`, and `data` of `POST /background-jobs`, whose own schema then trims it.

## Manual Sanitization (Recommended)

For most use cases (particularly anywhere you insert user-supplied content into HTML), call `omega.utilities.sanitize()` directly at the insertion site:

```javascript
export default async ({ ctx, omega, data }) => {
  const safeHtml = omega.utilities.sanitize(data.body);
};
```

Accepts any data type: strings, objects, arrays, primitives. Walks objects and arrays recursively, strips HTML from strings, passes everything else through unchanged.

## Why HTML Sanitization Is Not the Pipeline Default

Stripping HTML from every incoming string at the request boundary is too aggressive; it corrupts legitimate input:

- URL query strings: `https://example.com/?a=1&b=2` becomes `https://example.com/?a=1&amp;b=2`
- Markdown / code snippets with `<`, `>`, `&` characters get mangled
- API payloads round-tripped through the system get silently rewritten

Stored XSS comes from rendering, not from receiving. Sanitize at the render site (where you know the output context: HTML body, attribute, URL, JSON) instead of at the front door.

## Route Handler Context

```javascript
export default async ({ ctx, omega, user, data, usage, analytics }) => {
  // data             whitespace-trimmed by the pipeline, but for a `trim: false` field; HTML preserved unless the route opts in with { sanitize: true }
  // omega.utilities  the process service for a manual sanitize() / trim()
};
```
