#!/usr/bin/env bash
# omega:address: PreToolUse (Write|Edit) hook
# Refuses a write that adds a call to a function's raw address, which goes around
# Cloudflare, and names what to use. The list it reads is devkit's
# function-addresses.json, the one the omega verbs and omega's own suite read. A
# comment passes, a file that holds one already can still be edited, and no marker
# switches this off. Fails open on anything unexpected.

set -euo pipefail

input=$(cat)

command -v jq >/dev/null 2>&1 || exit 0

file_path=$(jq -r '.tool_input.file_path // ""' <<<"$input" 2>/dev/null || true)
[ -n "$file_path" ] || exit 0

lib="$(dirname "${BASH_SOURCE[0]}")/../lib"
{ [ -r "$lib/omega-skills.sh" ] && [ -r "$lib/omega-scope.sh" ] && [ -r "$lib/omega-list.sh" ]; } || exit 0
# shellcheck source-path=SCRIPTDIR source=../lib/omega-skills.sh
. "$lib/omega-skills.sh"
# shellcheck source-path=SCRIPTDIR source=../lib/omega-scope.sh
. "$lib/omega-scope.sh"
# shellcheck source-path=SCRIPTDIR source=../lib/omega-list.sh
. "$lib/omega-list.sh"

omega_scope "$file_path" || exit 0

list=$(omega_list "$file_path" devkit/function-addresses.json)
[ -n "$list" ] || exit 0

# The path from omega's own root, or from the folder the list was found installed in,
# so a folder above the project that happens to be called `test` exempts nothing.
omega_root=$(omega_monorepo_root "$(dirname "$file_path")")
root="${omega_root:-${list%/node_modules/@omega.js/*}}"
rel="${file_path#"$root"/}"

# A test may name an address it checks
case "/$rel" in */test/*) exit 0 ;; esac
case "${rel##*/}" in *.test.*) exit 0 ;; esac

# The path from the brand's root, where the folders stand that a brand may call from
brand=$(omega_brand_root "$(dirname "$file_path")")
in_brand=""
if [ -n "$brand" ]; then in_brand="${file_path#"$brand"/}"; fi

# An exception that ends in a slash is a folder of a brand. Any other is a file of
# omega's own, so it holds in omega alone.
# shellcheck disable=SC2016
REFUSAL='
  $list[0] as $list
  | def hits: [. as $text | $list.find[] as $find | $text | match($find; "g").string];
  def excepted: . as $path | if endswith("/") then $in_brand | startswith($path) else $omega != "" and $rel == $path end;

  select($list.files | any(. as $kind | $rel | endswith($kind)))
  | select($list.allow | keys | any(excepted) | not)
  | map(hits) as [$before, $after]
  | select(($after | length) > ($before | length))
  # Another one like those the file holds leaves nothing over, so all of them are named
  | ($after - $before | if . == [] then $after else . end) as $added
  | "omega:address: \($file) would call a function by its raw address (\($added | unique | join(", "))), which goes around Cloudflare.",
    $list.instead[]
'

refusal=$(omega_edit_texts <<<"$input" | omega_drop_comments \
  | jq -r --slurpfile list "$list" --arg file "$file_path" --arg rel "$rel" --arg omega "$omega_root" --arg in_brand "$in_brand" "$REFUSAL" 2>/dev/null) || exit 0
[ -n "$refusal" ] || exit 0

printf '%s\n' "$refusal" >&2
exit 2
