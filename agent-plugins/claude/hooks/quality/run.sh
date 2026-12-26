#!/usr/bin/env bash
# omega:quality: PostToolUse (Write|Edit) hook
# A write to a surface in the table below asks for the skills that own it, once
# per session per skill. It never holds back a reply.
# Fails open on anything unexpected, and only polices projects that depend on
# (or are) @omega.js/*.

set -euo pipefail

input=$(cat)

command -v jq >/dev/null 2>&1 || exit 0

session_id=$(jq -r '.session_id // ""' <<<"$input" 2>/dev/null || true)

state_dir="${TMPDIR:-/tmp}/omega-quality"
safe_session="${session_id//[^a-zA-Z0-9]/_}"

file_path=$(jq -r '.tool_input.file_path // ""' <<<"$input" 2>/dev/null || true)
[ -n "$file_path" ] || exit 0

# The surface table: a path pattern → the skills that own that surface. Rows
# accumulate, so head.html matches both its include row and its seo row.
matched=()
while read -r pattern skills; do
  [ -n "$pattern" ] || continue
  # The unquoted pattern is the point — case globs it.
  # shellcheck disable=SC2254
  case "$file_path" in
    $pattern) matched+=("$skills") ;;
  esac
done <<'MAP'
*/pages/*.html omega:seo,omega:accessibility
*/pages/*.md omega:seo,omega:accessibility
*/_layouts/* omega:seo,omega:accessibility
*.liquid omega:seo,omega:accessibility
*/_includes/core/head.html omega:seo
*/_includes/core/foot.html omega:seo
*/_includes/*.html omega:accessibility
*/sections/*.html omega:accessibility
*/components/*.html omega:accessibility
*/assets/js/*.js omega:accessibility
*/core/js/*.js omega:accessibility
*.scss omega:accessibility,omega:brandcheck
*.css omega:accessibility,omega:brandcheck
*/omega.json5 omega:brandcheck
*/_includes/*.json omega:brandcheck
*/sections/*.json5 omega:brandcheck
*/core/js/pages/* omega:analytics
*/core/js/libs/auth/* omega:analytics
*/routes/payments/* omega:analytics
*/events/firestore/payments-webhooks/* omega:analytics
*/events/auth/* omega:analytics
*/packages/analytics/* omega:analytics
MAP

[ "${#matched[@]}" -gt 0 ] || exit 0

# Scope guard: only police projects that depend on (or are) @omega.js/*.
scope_lib="$(dirname "${BASH_SOURCE[0]}")/../lib/omega-scope.sh"
[ -r "$scope_lib" ] || exit 0
# shellcheck source-path=SCRIPTDIR source=../lib/omega-scope.sh
. "$scope_lib"
omega_scope "$file_path" || exit 0

owners=$(printf '%s\n' "${matched[@]}" | tr ',' '\n' | sort -u | paste -sd, -)

# The reminder is once per session per skill, the same rule the inject hook follows.
mkdir -p "$state_dir" 2>/dev/null || true
fresh=()
for skill in $(printf '%s' "$owners" | tr ',' '\n'); do
  marker="$state_dir/${safe_session}__${skill//[:\/]/_}.asked"
  [ -f "$marker" ] && continue
  : > "$marker" 2>/dev/null || true
  fresh+=("$skill")
done
[ "${#fresh[@]}" -gt 0 ] || exit 0

skill_list=$(printf ', %s' "${fresh[@]}")
skill_list="${skill_list:2}"

jq -n --arg ctx "omega:quality: web surface edited ($file_path): invoke ${skill_list} via the Skill tool and hold this work to the checklists you find there. (Named once per session per skill.)" '{
  "hookSpecificOutput": {
    "hookEventName": "PostToolUse",
    "additionalContext": $ctx
  }
}'
exit 0
