#!/usr/bin/env bash
# omega lists: sourced by the hooks that hold a write to a list omega ships in one
# of its packages (address, fields), and by the guard, which judges an edit's text as they
# do. ONE home for where such a list stands, for the text before and after a write
# and for which of its lines are comments. Source omega-scope.sh first: omega_list
# asks its omega_monorepo_root.

# omega_list <file_path> <package>/<file>
# Prints the path of the list that holds for a file: omega's own source in the monorepo,
# else the copy inside a framework installed at or above the file, up to the git root.
# Prints nothing when there is none, the fail-open answer for a hook.
omega_list() {
  local dir root found
  dir=$(dirname "$1")
  # A relative path never reaches "/", so the walk below would not end
  case "$dir" in /*) ;; *) return 0 ;; esac

  root=$(omega_monorepo_root "$dir")
  if [ -n "$root" ]; then
    found="$root/packages/${2%%/*}/src/${2#*/}"
    if [ -f "$found" ]; then printf '%s\n' "$found"; fi
    return 0
  fi

  while [ -n "$dir" ] && [ "$dir" != "/" ]; do
    for found in "$dir"/node_modules/@omega.js/*/dist/vendor/"$2"; do
      if [ -f "$found" ]; then
        printf '%s\n' "$found"
        return 0
      fi
    done
    if [ -e "$dir/.git" ]; then return 0; fi
    dir=$(dirname "$dir")
  done
}

# omega_edit_texts
# Reads a Write or Edit payload from stdin and prints the file's whole text before and
# after it, as the JSON array [before, after], CRLF as LF. A jq error prints nothing.
omega_edit_texts() {
  local input file_path disk=/dev/null
  input=$(cat)
  file_path=$(jq -r '.tool_input.file_path // ""' <<<"$input" 2>/dev/null || true)
  if [ -f "$file_path" ]; then disk="$file_path"; fi

  # shellcheck disable=SC2016
  jq --rawfile disk "$disk" '
    def swap($from; $to): split($from) | join($to);
    def straight: swap("\u2018"; "\u0027") | swap("\u2019"; "\u0027") | swap("\u201c"; "\"") | swap("\u201d"; "\"");

    # As the Edit tool reads a file: a text not in it is found by its straight quotes. It
    # refuses a text found twice with no replace_all by itself, so every match counts here.
    # A text found by neither is judged by the edit alone.
    def edited($old; $new):
      if contains($old) then [., swap($old; $new)]
      elif straight | contains($old | straight) then straight | [., swap($old | straight; $new)]
      else [$old, $new] end;

    ($disk | swap("\r\n"; "\n")) as $now
    | .tool_name as $tool
    | .tool_input
    | if $tool == "Write" then [$now, .content]
      elif .old_string == "" then [$now, .new_string]
      else . as $edit | $now | edited($edit.old_string; $edit.new_string) end
    | map(swap("\r\n"; "\n"))
  ' <<<"$input" 2>/dev/null
}

# omega_drop_comments
# Reads the texts of omega_edit_texts from stdin and prints them with each line emptied
# that is a comment and nothing else, by how it opens: //, #, /*, * or <!--. A line
# with code behind the comment stays whole, and so does one with code before it.
omega_drop_comments() {
  local texts code
  texts=$(cat)
  # By sed, since jq takes seconds to go through a long file line by line
  code=(sed -E
    -e 's,^[[:space:]]*//.*,,'
    -e 's,^[[:space:]]*#([[:space:]!].*)?$,,'
    -e 's,^[[:space:]]*(/\*|\*+[[:space:]])([^*]|\*+[^*/])*(\*+(/[[:space:]]*)?)?$,,'
    -e 's,^[[:space:]]*\*+/?[[:space:]]*$,,'
    -e 's,^[[:space:]]*<!--([^-]|-[^-]|--+[^->])*(--+>[[:space:]]*|-*)$,,')

  # shellcheck disable=SC2016
  jq -n --rawfile before <(jq -j '.[0]' <<<"$texts" 2>/dev/null | "${code[@]}") \
    --rawfile after <(jq -j '.[1]' <<<"$texts" 2>/dev/null | "${code[@]}") '[$before, $after]' 2>/dev/null
}
