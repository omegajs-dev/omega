# Bindings (`data-omega-bind`)

The `data-omega-bind` attribute declaratively binds DOM elements to state data (auth, plan, roles, usage, custom state) managed by `omega.bindings`. **Always prefer omega-bindings over manual JS class toggling** for anything based on user/auth state: if an element's visibility or content depends on the user object, use `data-omega-bind` in HTML, not `classList.toggle('d-none', ...)` or `.hidden` from JS.

## HTML Syntax

```html
<element data-omega-bind="@action path.to.data"></element>
```

### Multiple Bindings: MUST Use Commas

Multiple bindings are **comma-separated**. The parser splits by comma first, then parses each part as `@action expression`.

```html
<!-- CORRECT: comma-separated -->
<element data-omega-bind="@show auth.user.authenticated, @attr src auth.user.profile.photoURL"></element>

<!-- WRONG: space-separated, parsed as ONE binding with action=@show, expression="auth.user.authenticated @attr src auth.user.profile.photoURL" -->
<element data-omega-bind="@show auth.user.authenticated @attr src auth.user.profile.photoURL"></element>
```

**Why this matters:** The parser splits on `,` then finds the first space within each part to separate `@action` from `expression`. Without commas, everything after the first `@action` is treated as a single expression string, producing broken behavior with no error.

## Supported Actions

| Action | Syntax | Description |
|--------|--------|-------------|
| `@text` | `@text path` | Set text content |
| `@value` | `@value path` | Set input/textarea value |
| `@show` | `@show condition` | Show element if truthy |
| `@hide` | `@hide condition` | Hide element if truthy |
| `@attr` | `@attr name path` | Set HTML attribute value |
| `@style` | `@style property path` | Set CSS property or CSS variable |

## Condition Operators

```html
<!-- Truthy check -->
<div data-omega-bind="@show auth.user.authenticated">Visible when logged in</div>

<!-- Negation (!) -->
<div data-omega-bind="@show !auth.user.authenticated">Visible when NOT logged in</div>

<!-- Comparisons (===, !==, ==, !=, >, <, >=, <=) -->
<div data-omega-bind="@show auth.user.plan === 'premium'">Premium only</div>
<div data-omega-bind="@show checkout.errorCount > 0">Has errors</div>
```

No logic operators (`&&`, `||`) in conditions — keep conditions simple. Right-side comparison values are auto-parsed: quoted strings, numbers, booleans, null.

## Common Auth Patterns

```html
<!-- Show for anonymous users -->
<div data-omega-bind="@show !auth.user.authenticated">
  <a href="/signup">Create free account</a>
</div>

<!-- Show on the free plan (a signed-out User's plan is basic too) -->
<div data-omega-bind="@show auth.user.plan === 'basic'">
  <a href="/pricing">Upgrade your plan</a>
</div>

<!-- Paid users -->
<div data-omega-bind="@show auth.user.active">Thanks for supporting us</div>

<!-- Admin-only elements -->
<div data-omega-bind="@show auth.user.roles.admin">Admin panel</div>

<!-- User data binding -->
<img data-omega-bind="@show auth.user.authenticated, @attr src auth.user.profile.photoURL, @attr alt auth.user.profile.displayName">
<span data-omega-bind="@text auth.user.profile.displayName">Loading...</span>
<input data-omega-bind="@value auth.user.email">
```

## Available State Paths

### Auth paths (automatically populated by @omega.js/client)

ONE root, `auth.user`: the live `User` (`omega.auth.user`), never null, so every path below resolves on a signed-out page too. `auth.user` itself is always truthy: test `auth.user.authenticated`.

```
auth.user.authenticated          # Boolean: true when signed in
auth.user.uid                    # User ID (null when signed out)
auth.user.email                  # Email
auth.user.plan                   # Effective plan ID (e.g. 'basic', 'premium')
auth.user.active                 # Boolean: a paid plan is active (trialing and cancelling included)
auth.user.trialing               # Boolean
auth.user.cancelling             # Boolean
auth.user.everPaid               # Boolean
auth.user.roles.admin            # Boolean (any stored field reads by its path)
auth.user.roles.betaTester       # Boolean
auth.user.subscription.status    # The stored subscription fields
auth.user.profile.displayName    # Display name (from the sign-in)
auth.user.profile.photoURL       # Avatar URL
auth.user.profile.emailVerified  # Boolean
```

### Usage paths (server usage — auto-populated by @omega.js/client)

```
usage.{feature}.monthly              # Current monthly usage count
usage.{feature}.daily                # Current daily usage count
usage.{feature}.limit                # Plan limit for this feature
```

Example: `usage.credits.monthly`, `usage.credits.limit`

Seeded on auth settle from `auth.user.usage` + the site's payment plan config. Refreshed after every `omega.request()` call from the `omega-properties` response header: the backend attaches fresh usage counters to every response, so bound elements stay current automatically.

### Device paths (local stats — auto-populated on initialize)

```
device.installed                     # First-seen timestamp (ms)
device.session.count                 # Session count on this device
device.version.current               # App version currently running
device.version.isNew                 # True on the first run after an update
device.duration.total.days           # Time since install (also: session.*, other units)
```

From the `device` module (localStorage / extension storage) — LOCAL device stats, deliberately a different key than the server-derived `usage` above.

### Custom state (set via JS)

Any custom paths set via `omega.bindings.update(stateObject)`.

## JavaScript API

```javascript
// Update bindings with state data
omega.bindings.update({
  checkout: {
    product: { name: 'Pro Plan' },
    error: { show: false, message: '' },
  },
});

// Get current binding context
const context = omega.bindings.getContext();

// Clear all bindings
omega.bindings.clear();
```

## Skeleton Loaders

### How Skeletons Work

The `omega-binding-skeleton` class shows a shimmer animation until data loads. Skeletons resolve **only when at least one of the element's bindings is actually processed** — meaning the binding's root key must be in the `updatedKeys` for that `update()` call.

When `_updateBindings` processes an element:

1. Executes each binding action (`@text`, `@show`, `@attr`, etc.)
2. Each action returns `true` (processed) or `false` (skipped because root key wasn't updated)
3. **Only if at least one action was processed:** adds `omega-bound` class (triggers CSS fade-out transition)
4. After 300ms, removes `omega-binding-skeleton` class (shimmer disappears)

**Root key scoping matters for skeletons.** If an element is bound to `checkout.pricing.total` and `update({ auth: ... })` fires, that element's skeleton is NOT resolved — the binding is skipped entirely because `checkout` is not in `updatedKeys`.

```html
<!-- Skeleton resolves when 'auth' key is updated -->
<span class="omega-binding-skeleton" data-omega-bind="@text auth.user.profile.displayName">&nbsp;</span>

<!-- Skeleton resolves when 'checkout' key is updated (NOT when 'auth' updates) -->
<span class="omega-binding-skeleton" data-omega-bind="@text checkout.pricing.total">&nbsp;</span>
```

### Multi-phase binding example (e.g., checkout page)

When bindings fire in phases, skeletons resolve independently per root key:

```javascript
// Phase 1: Global auth bindings fire
omega.bindings.update({ auth: { user } });
// → Only elements bound to 'auth.*' resolve their skeletons
// → Elements bound to 'checkout.*' keep their skeletons

// Phase 2: After API fetches complete
omega.bindings.update({ checkout: { pricing: {...} } });
// → Now elements bound to 'checkout.*' resolve their skeletons
```

This prevents checkout skeletons from disappearing prematurely when global auth bindings fire before checkout data is available.

### Skeleton Pattern

Use `&nbsp;` as placeholder content (prevents zero-width collapse so the shimmer is visible):

```html
<span class="omega-binding-skeleton" data-omega-bind="@text auth.user.profile.displayName">&nbsp;</span>
```

**Do NOT use text like "Loading..." as placeholder** — it flashes visible text before the shimmer kicks in. Use `&nbsp;` for a clean shimmer-only experience.

### Composite Text in Skeletons

For composite text (e.g., "$0.00 due today"), do NOT mix static text with a binding span inside a skeleton div. Instead, create a dedicated pre-formatted value in the state and bind with a single `@text`:

```javascript
// CORRECT: compose the text in JS, bind as single value
omega.bindings.update({
  checkout: {
    totalDueText: `${formatCurrency(prices.total)} due today`,
  },
});
```

```html
<!-- CORRECT: single binding for composite text -->
<span class="omega-binding-skeleton" data-omega-bind="@text checkout.totalDueText">&nbsp;</span>

<!-- WRONG: mixing static text with binding inside skeleton -->
<span class="omega-binding-skeleton">
  <span data-omega-bind="@text checkout.pricing.total"></span> due today
</span>
```

## Implementation Notes

- Uses the `hidden` attribute for show/hide (`[hidden] { display: none !important; }`)
- Queries `[data-omega-bind]` on each `update()` call — handles dynamic elements
- Auth bindings are auto-populated on every landed auth state (`{ auth: { user } }`, beside `usage`)
- When `updatedKeys` is `null` (e.g., from `clear()`), ALL bindings fire

### Root Key Update Filtering

`_shouldUpdatePath` checks the **root key** (first segment before `.`) of each binding's expression path against the `updatedKeys` from the `update()` call. A binding only fires when its root key was updated.

```javascript
// This update ONLY triggers bindings whose expression starts with 'checkout'
omega.bindings.update({
  checkout: { pricing: { total: 9.99 } },
});
// Fires: @text checkout.pricing.total, @show checkout.active
// Skips: @text auth.user.profile.displayName (root key is 'auth', not updated)
```

A condition is read for the path on its left, so `@show !auth.user.authenticated` fires when `auth` is updated, and `@show count >= 5` when `count` is.

## See also

- [modules.md](modules.md) — quick reference for all nine modules
- [architecture.md](architecture.md) — module dependency graph
- `src/modules/bindings.js` — the implementation
