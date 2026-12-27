# Response Headers

@omega.js/backend automatically sets `omega-properties` header with:
- `code`: HTTP status code
- `tag`: Function name and execution ID
- `usage`: the caller's limits, and in `usage.current` the counters this request read plus its own uses. The uses of requests that ran at the same moment show in the next answer ([many requests at once](usage-rate-limiting.md#many-requests-at-once))
- `schema`: Resolved schema info

The header rides every `ctx.respond()`/`ctx.report()` response (exposed via `Access-Control-Expose-Headers`) and is consumed automatically by @omega.js/client's `omega.request()`, which merges `usage.current` + `usage.limits` into the frontend `usage` bindings key — `data-omega-bind` elements refresh after every API call.
