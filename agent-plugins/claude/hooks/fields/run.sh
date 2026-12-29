#!/usr/bin/env bash
# omega:fields: PreToolUse (Write|Edit) hook
# Refuses a write that stores, asks for or judges a field of a document under another name
# than omega's, and says the right one. The list it reads is config's records.json, the one
# `omega test` reads too. A comment passes, a file that holds one already can still be
# edited, and no marker switches this off. Fails open on anything unexpected.

set -euo pipefail

input=$(cat)

command -v jq >/dev/null 2>&1 || exit 0

file_path=$(jq -r '.tool_input.file_path // ""' <<<"$input" 2>/dev/null || true)
[ -n "$file_path" ] || exit 0

case "${file_path##*/}" in
  firestore.rules) kind=rules ;;
  database.rules.json) kind=database ;;
  firestore.indexes.json) kind=indexes ;;
  *.js | *.mjs | *.cjs | *.jsx | *.ts | *.mts | *.cts | *.tsx) kind=script ;;
  *) exit 0 ;;
esac

here="$(dirname "${BASH_SOURCE[0]}")"
lib="$here/../lib"
{ [ -r "$lib/omega-scope.sh" ] && [ -r "$lib/omega-list.sh" ]; } || exit 0
# shellcheck source-path=SCRIPTDIR source=../lib/omega-scope.sh
. "$lib/omega-scope.sh"
# shellcheck source-path=SCRIPTDIR source=../lib/omega-list.sh
. "$lib/omega-list.sh"

omega_scope "$file_path" || exit 0

list=$(omega_list "$file_path" config/records.json)
[ -n "$list" ] || exit 0

# A name that is wrong beside an id alone is one for the reader where that id is a person's: the
# id a document stands under is known to the test run and not to a text
OMEGA_NAMES=$(jq -r '
  .fields | to_entries[] | .key as $right | .value
  | ((.insteadOf // [])[] | ["always", ., $right]), (select(.person) | (.insteadOfId // [])[] | ["id", ., $right])
  | @tsv
' "$list" 2>/dev/null) || exit 0
export OMEGA_NAMES

texts=$(omega_edit_texts <<<"$input")
[ -n "$texts" ] || exit 0

# The reader knows a comment by itself, beside code too, so the texts go in whole
fields_of() {
  jq -j ".[$1]" <<<"$texts" 2>/dev/null | LC_ALL=C awk -v KIND="$kind" -f "$here/read.awk" 2>/dev/null
}

after=$(fields_of 1) || exit 0
[ -n "$after" ] || exit 0
before=$(fields_of 0) || exit 0

# shellcheck disable=SC2016
REFUSAL='
  def rows: split("\n") | map(select(. != "") | split("\t"));

  ($before | rows) as $before | ($after | rows) as $after
  | select(($after | length) > ($before | length))
  # Another one like those the file holds leaves nothing over, so all of them are named
  | ($after - $before | if . == [] then $after else . end | unique[]) as [$wrong, $right]
  | "omega:fields: \($file) names \($wrong), which is called \($right) in every OMEGA database.", $list[0].fields[$right].holds
'

refusal=$(jq -nr --slurpfile list "$list" --arg file "$file_path" --arg before "$before" --arg after "$after" "$REFUSAL" 2>/dev/null) || exit 0
[ -n "$refusal" ] || exit 0

printf '%s\n%s\n' "$refusal" "The list: packages/config/src/records.json in omega. Docs: docs/backend/firestore.md." >&2
exit 2
