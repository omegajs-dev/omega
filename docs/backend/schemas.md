# Schemas

A route's schema declares the input the route accepts. The request pipeline validates the request against it and hands the route the result as `data`.

- **Where**: `src/schemas/{name}/{method}.js`. The settings service (`src/omega/services/settings.js`) loads the method-specific file first (`get.js` / `post.js` / ...) and falls back to `{name}/index.js`. The name defaults to the route name (`omega.routes.run('items', { req, res })` loads `src/schemas/items/`); the `schema` pipeline option names another one.
- **What**: a schema file is an ES module whose default export is a function of the request, returning a PLAIN field declaration. It loads through the one handler loader, so a CommonJS schema (`module.exports = ...`) is refused by name ([routes.md](routes.md#new-route-consumer-project)).
- **No top-level `await`**: the file is loaded by `require()`, which refuses an async module. An `await` goes inside the default export.
- **How**: ONE adapter, `src/omega/helpers/schema.js`, turns that declaration into a zod schema and validates with it. zod is the only validator underneath, and the declaration stays a plain object until the adapter runs, so the function can change any field on any request fact before zod sees it.

## The schema function

The function receives the request's raw parts by name and returns the declaration:

| Key | What it is |
|---|---|
| `user` | The caller, a `User` from `@omega.js/account` (a signed-out `User` when nobody is signed in): read `user.plan`, `user.authenticated`, `user.roles.admin`, never the raw subscription |
| `body` | The raw request body |
| `query` | The raw query string |
| `path` | The request path (`/items/abc`) |
| `method` | The HTTP method (`POST`) |
| `headers` | The request headers |
| `geolocation` | `{ ip, continent, country, region, city, latitude, longitude }`. `ip` is the address the platform names: the brand's Cloudflare zone, else Google ([the edge key](../manager/edge.md#the-edge-key)), and `null` with none. The country comes from Cloudflare, else from Firebase Hosting; the rest is known through Cloudflare alone |

The route receives the VALIDATED merge of `body` and `query` as `data`; the schema reads the raw parts.

## The full example

Every field option, and every split kind:

```javascript
// src/schemas/items/post.js
export default ({ user, body, query, path, method, headers, geolocation }) => {
  const fields = {
    name:    { type: 'string', required: true, clean: /[<>]/g, max: 80 },
    limit:   { type: 'number', default: 10, min: 1, max: 100 },
    tags:    { type: 'array', of: { type: 'string', max: 20 }, default: [], max: 5 },
    address: { type: 'object', default: {}, fields: {
      city: { type: 'string', default: '' },
      zip:  { type: 'string', pattern: /^\d{5}$/ },
    } },
    mode:    { type: 'string', enum: ['quick', 'full'], default: 'quick' },
    id:      { type: 'string', path: true },       // filled from /items/:id
    total:   { type: 'number', value: 0 },         // forced, the caller cannot set it
  };

  // Split on the caller
  if (user.plan === 'pro') { fields.limit.max = 200; }
  if (user.plan === 'max') { fields.limit.max = 500; }

  // Split on the request
  if (query.bulk === 'true') { fields.tags.max = 50; }
  if (path.endsWith('/admin')) { fields.total = { type: 'number', default: 0 }; }

  // Split on the input
  if (body.mode === 'full') { fields.address.fields.zip.required = true; }

  return fields;
};
```

What a `POST /items/abc` resolves to, for a `basic` caller sending `{ name: 'a<b>', limit: 500, tags: ['x'], total: 9 }`:

```json
{ "name": "ab", "limit": 100, "tags": ["x"], "address": { "city": "", "zip": "" }, "mode": "quick", "id": "abc", "total": 0 }
```

The same body from a `pro` caller resolves `limit` to 200. A body with `mode: 'full'` and no `address.zip` is refused: `400 Required key {address.zip} is missing in settings`.

## The three split kinds

A split is ordinary code in the function: it edits the declaration before the function returns it. The schema provides the declaration; the split is how one schema serves every case.

- **The caller** (`user`): the plan, the roles, the account. `if (user.plan === 'pro') { fields.limit.max = 200; }`. A premium-only field is a field the function adds only for that plan.
- **The request** (`query`, `path`, `method`, `headers`, `geolocation`): `if (query.bulk === 'true') { fields.tags.max = 50; }`.
- **The input** (`body`): a field that depends on another field the caller sent. `if (body.mode === 'full') { fields.address.fields.zip.required = true; }`. The same kind picks a whole nested group by a `type` the caller sent:

```javascript
export default ({ body }) => {
  const fields = {
    name: { type: 'string', required: true },
    type: { type: 'string', required: true, enum: ['url', 'text'] },
  };

  if (body.type === 'url') {
    fields.options = { type: 'object', fields: { url: { type: 'string', required: true } } };
  } else if (body.type === 'text') {
    fields.options = { type: 'object', fields: { text: { type: 'string', required: true } } };
  }

  return fields;
};
```

## The field vocabulary

| Key | What it does |
|---|---|
| `type` | One of `string`, `number`, `boolean`, `array`, `object`, `any`, or a LIST of them (`type: ['string', 'number']`). A SENT value of another type is refused, bar the legal string forms below ([How a value resolves](#how-a-value-resolves)) |
| `required` | A boolean, computed in the function when it depends on the request. A key counts as missing when it is `undefined` or `''` (null, 0 and false pass). Never paired with `default` (see the footgun below) |
| `default` | The value when the caller sends none; a value or a function (`default: () => Date.now()`), cloned per request |
| `min` / `max` | Numbers clamp to the range. Strings and arrays truncate at `max`; one shorter than `min` is REFUSED, sent or defaulted. Enforced only when declared: a declared `0` is a real bound |
| `enum` | The allowed values. Judges only a value the caller SENT |
| `pattern` | A RegExp a sent string must match. Judges only a value the caller SENT |
| `clean` | A RegExp (matched characters removed) or a function `(value) => cleaned` |
| `of` | The declaration every item of a `type: 'array'` passes through |
| `fields` | The nested declaration of a `type: 'object'`. Without `fields`, an object passes through whole (an open object) |
| `path` | `true` on a top-level field: filled from the request path (see below), never from the input |
| `value` | A forced value: it wins over the input and the default, so the caller cannot set the field, and what the caller sends there is never judged |
| `trim` | `false` keeps every text in the field as it was sent, spaces and line ends too (see [sanitization.md](sanitization.md#a-field-whose-text-stays-as-it-was-sent)) |
| `sanitize` | `false` keeps the field's HTML when the route opts in to the pipeline's HTML strip (see [sanitization.md](sanitization.md)) |
| `description` | A string saying what the field is. Validation ignores it; an MCP tool's inputs carry it (see below) |

A malformed field throws at the request, naming its dot-path:

- a field or a `fields` group that is not a plain object, an unknown key (a typo such as `types` or `requried`), a `type` outside the list;
- a `required` that is not a boolean, `required` paired with `default`, `of` on a non-array, `fields` on a non-object;
- a `path` that is not `true` or sits below the top level, a `description` that is not a string.

## How a value resolves

A value the caller SENT is kept, converted from a legal form or refused by its type; the author's default coerces and is never judged. For each field, in order:

1. `required` reads the RAW input, before any default.
2. The type step, skipped by a field with a forced `value`: it ignores what the caller sent, so a sent value of the wrong type is never refused there. A field counts as sent when the raw input carries its key with a value other than `undefined`.
   - A sent value is kept when it is of the declared type, converted when it is one of that type's legal forms (the strings a query string or a form carries), and otherwise refused:

     | Declared type | Kept as sent | Legal conversion | Refused |
     |---|---|---|---|
     | `string` | a string | a finite number, to its text (`5` to `'5'`) | a boolean, `null`, an object, a list, a non-finite number |
     | `number` | a finite number | plain decimal text once trimmed: an optional minus, digits, an optional decimal part (`'42'`, `'-1'`, `' 2.5 '`, `'.5'`) | `''`, `'abc'`, `'5px'`, `'1e3'`, `'+5'`, `'5.'`, `'0x10'`, `'Infinity'`, a boolean, `null`, an object, a list, a non-finite number |
     | `boolean` | a boolean | `'true'` and `'1'` to `true`, `'false'` and `'0'` to `false` | any other string, a number, `null`, an object, a list |
     | `array` | a list | a string, split on commas, each entry trimmed, empty ones dropped (`'a, b,,c'` to `['a', 'b', 'c']`, `''` to `[]`) | a number, a boolean, `null`, an object |
     | `object` with `fields` | a plain object | none | anything else, `null` and a list included |
     | `object` (open) | whatever `typeof` calls an object: a plain object, a list, `null` | none | a string, a number, a boolean |
     | `any` | anything | none | nothing |
     | a type list | a value one member keeps as sent | else the first member, in declared order, whose conversion applies (`'true'` on `['boolean', 'object']` to `true`) | a value no member keeps or converts |

   - The refusal answers `Invalid settings {<field>}: must be a string` (`a number`, `a boolean`, `an array`, `an object`), or `must be one of the types [string, number]` for a type list, before the route runs. An item of an `of` list and a key of a `fields` object are judged the same way and named by their path (`{rows.1}`, `{address.zip}`).
   - A field left out takes its default, else its type's empty value, forced to a single `type` and never judged (`{ type: 'string', default: null }` resolves to `''`); a type list's default is kept as written.
3. Numbers clamp to `min` / `max`; strings and arrays truncate at `max`.
4. A forced `value` wins, whatever the caller sent.
5. `clean` runs.
6. The refusals: an `enum` miss or a `pattern` miss on a sent value, a string or array shorter than `min`, and a sent value passed through whole that holds an empty-string key at any depth.
   - Passed through whole is an open object, an `array` with no `of`, `any`, or a type list's value of one of those. Firestore cannot store an empty key, so no route ever hands it one.
   - The refusal names the object holding the key, a list item by its index: `Invalid settings {data.content}: holds an empty key`, `Invalid settings {whitelist.0}: holds an empty key`.
   - A declared `fields` object strips an empty key as it strips any unknown one.

Nested `fields` resolve the same way, level by level, and unknown keys strip at every level. A refusal answers 400 with one message: `Required key {x} is missing in settings`, or `Invalid settings {x}: <why>` (`must be a number`, `must be one of [quick, full]`, `must match /^\d{5}$/`, `must be at least 1 character`, `must have at least 1 item`, `holds an empty key`).

### The `required` and `default` footgun

`required` is checked against the ORIGINAL request value, before defaults apply, so a default on a required field could never be used: the pair throws when the declaration is read. For a field that must be non-empty but has a default, use `min: 1` instead: it refuses an empty value with a 400 AFTER the default applies.

## ID generation (POST, create)

IDs are generated in the **schema**, never in the route. A forced `value` computed in the function is a fresh id per request, and the route reads `data.id`:

```javascript
import omega from '@omega.js/backend';

export default () => ({
  id: { type: 'string', value: omega.utilities.randomId() },
  name: { type: 'string', required: true },
});
```

`omega.utilities.randomId()` is a 14-character nanoid over a 62-character alphabet (no `-` or `_`).

## IDs from the path (GET, PUT, DELETE)

A `path: true` field reads the request path's segments that follow the route path, in declaration order: `/items/abc` under the route `items` fills the first `path` field with `abc` (`/omega/items/abc` too). A request with no id in the path resolves the field to `''`.

```javascript
export default () => ({
  id: { type: 'string', path: true, min: 1, max: 128 },
});
```

`min: 1` is a real guard: a request with no id is refused with `400 Invalid settings {id}: must be at least 1 character` before the route runs, so a handler never reads or writes the wrong document. A GET that lists when no id is given omits it:

```javascript
export default () => ({
  id: { type: 'string', path: true },
  limit: { type: 'number', default: 20, min: 1, max: 100 },
  startAfter: { type: 'string', default: '' },
});
```

## Edits: the fields the caller sent

- The adapter fills every declared field the caller left out (its `default`, or its type's empty value), so a route handed `data` cannot tell "left out" from "sent empty".
- An edit route needs exactly that, and reads it from ONE helper beside the adapter, `sentFields(data, raw)` in `src/omega/helpers/schema.js`, never from its own reading of the raw request:

```javascript
import { sentFields } from '../../helpers/schema.js';

const edits = sentFields(data, ctx.request.data);
```

- It returns each entry of `data` whose key `raw` carries with a value other than `undefined`, the adapter's own test of a sent value: a field sent empty counts as sent, a key carried as `undefined` does not, and a key the schema stripped stays stripped.
- A sent value of the wrong type never reaches it: the request is refused 400 before the route runs.
- A `raw` that is not a plain object is a programmer error and throws.
- Its users: the campaign PUT ([marketing-campaigns.md](marketing-campaigns.md)) and the verts PUT ([verts.md](verts.md)).

## As an MCP tool's inputs

- An MCP tool that points at a route offers exactly what that route takes by reading the route's schema, never a list typed beside it, whether it is a built-in tool or a brand's own in `src/mcp.js` ([mcp.md](mcp.md#consumer-mcp-tools)).
- `toJsonSchema(declaration)` in `src/omega/helpers/schema.js` turns a declaration into JSON Schema, the adapter's second reader of the one field vocabulary. It throws on a malformed declaration as validation does.
  - Each field keeps its declared `type` (a list stays a list, `any` gives none), never its legal string forms: a tool sends JSON, and those forms exist for a query string or a form.
  - `null` joins the type exactly where a sent `null` is kept ([the type step](#how-a-value-resolves)): an open `object` and a type list holding `object`, so a tool offers the null that clears a recurrence. One predicate, `keepsAsSent()`, answers both the adapter and this offer, so the two never disagree.
  - It also keeps its `description`, `enum`, `pattern` (as its source) and a `default` that is not a function. A default read off the request or the environment is a function default (`default: () => user.uid`, `default: () => env.get('OMEGA_NAMESPACE')`), so it is computed per request and no tool offers it: a tool listing never shows a caller's value or a secret.
  - A `pattern` with flags (`/^a/i`) throws naming the field: JSON Schema has no flags, and dropping them would offer a stricter rule than the route enforces.
  - A bound is stated only where the route refuses past it: `min` on a single-type `string` becomes `minLength`, on a single-type `array` `minItems`. `max`, and `min` on a number, are left out, since the route clamps or cuts there and never refuses.
  - `of` becomes `items`, and `fields` nested `properties`. A `required: true` field joins its level's `required`.
  - A `value` or `path` field is left out, since the caller cannot set it through the body; so are `clean`, `trim` and `sanitize`.
- `routeInputSchema(tool, { cwd })` in `src/mcp/utils.js` takes a tool's `method` (`GET`) and served `path` (`/omega/admin/firestore`), and names the schema with the router's own `resolveRoutePath()` (`framework-dirs.js`), unless the tool's `schema` names it.
  - `schemasDirOf(path, cwd)`, beside it, picks the folder: the framework's schemas under `/omega` or `/omega_api`, else the brand's `<cwd>/schemas`. Under `/omega/company/` it is the brand's too, where the build puts [the company's schemas](../manager/company.md#backend-code).
  - It reads the schema through `Settings.declarationOf()`, the loader `Settings.resolve()` uses (`<method>.js`, else `index.js`), with a signed-out user and empty request parts, and converts it.
  - A route with no schema file throws (`No schema for GET request`).
- `withRouteInputs(tools, { cwd, label })`, beside it, gives every tool with a `path` its `inputSchema`, in a new object. A route tool that types its own `inputSchema`, or also has a `handler`, throws there, naming the tool.
  - `src/mcp/tools/index.js` exports the built-in list it assembles, and `loadConsumerTools(cwd)` answers a brand's.
- Each schema file behind a tool opens with a line saying its descriptions are also the tool's, and every field it declares carries a `description`; an open object or list names the keys the route reads in its `description`.

## Webhook routes

Webhook routes (`payments/webhook`, `marketing/webhook`, ...) keep an empty declaration by design (`export default () => ({})`): the body is the raw provider payload, which the route reads off `ctx.request`.

## Reference implementation

The schema exercising every field option and a plan split: [`src/omega/schemas/test/schema/post.js`](../../packages/backend/src/omega/schemas/test/schema/post.js). `test/pipeline/settings.test.js` pins its resolved output, one case per split kind, and every refusal.

## Field sanitization

The pipeline trims whitespace on string fields, but for one declared `trim: false`. HTML stripping is **opt-in per route** (`omega.routes.run('my-route', { req, res }, { sanitize: true })`), and a field opts back out with `sanitize: false`. See [sanitization.md](sanitization.md).

## See also

- [routes.md](routes.md): the routes reading `data`, and the pipeline options
- [sanitization.md](sanitization.md): trim versus HTML strip
- [test-framework.md](test-framework.md): schema tests (`test/routes/test/schema.test.js`)
