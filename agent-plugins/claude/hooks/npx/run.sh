#!/usr/bin/env bash
# omega:npx: PreToolUse (Bash) hook
# `npx omega` with no local bin is a REGISTRY FETCH: npx downloads the public
# package named `omega` (a stranger's project) and runs it with the shell's
# environment. An agent's Bash tool has no terminal, so npx never asks first.
# So `omega`/`omg`/`mgr` through `npx` or `npm exec` is refused unless
# `node_modules/.bin/omega` resolves from the working directory up to the git
# root. The monorepo is NOT exempt. Fails open on anything unexpected.

set -euo pipefail
# The tokenizer below re-splits a command string, and a glob in it must stay
# the literal word it was written as.
set -f

input=$(cat)

command -v jq >/dev/null 2>&1 || exit 0

command_line=$(jq -r '.tool_input.command // ""' <<<"$input" 2>/dev/null || true)
[ -n "$command_line" ] || exit 0

# Does this segment RUN one of the three bins through the registry fetcher?
# `npx [flags] <bin>` and `npm exec [flags] [--] <bin>`, leading VAR=value
# assignments skipped. Word splitting is exactly the tokenization wanted here.
invokes_omega() {
  # shellcheck disable=SC2086
  set -- $1
  while [ "$#" -gt 0 ]; do
    case "$1" in
      *=*) shift ;;
      *) break ;;
    esac
  done
  case "${1:-}" in
    npx) shift ;;
    npm)
      shift
      [ "${1:-}" = "exec" ] || return 1
      shift
      ;;
    *) return 1 ;;
  esac
  # Flags (and a bare `--`) sit between the runner and the bin name.
  while [ "$#" -gt 0 ]; do
    case "$1" in
      -*) shift ;;
      *) break ;;
    esac
  done
  # A version spec rides the bin name (`npx omega@latest`), and that form is the
  # most direct registry fetch of the lot.
  case "${1:-}" in
    omega|omega@*|omg|omg@*|mgr|mgr@*) return 0 ;;
  esac
  return 1
}

# Stands for a quoted or escaped blank, so its text stays one word.
held=$'\037'

# One segment per program run, a line each: the shell's own separators split,
# the quote marks go, a comment is left out, and quoted text or a here-doc's
# body is one word but for the commands it holds. In awk, since bash is too slow
# by the character. No awk, no segments: fail open.
# shellcheck disable=SC2016
read_segments='
  function hold(c) { printf "%s", (c ~ /[ \t]/ ? held : c) }
  function leave() { context = substr(context, 1, length(context) - 1) }
  function end_line() { printf "%s", (context ~ /[dsah]$/ ? held : "\n") }

  # The line a here-doc body ends on, 0 when none does: `$((1 << 2))` is none.
  # One opened inside another body never runs past the end of that body.
  function closing(from, word, tabs,   at, text) {
    for (at = from + 1; at <= last[word] && !(at in began); at++) {
      text = line[at]
      if (tabs) sub(/^\t+/, "", text)
      if (text == word) return at
    }
    return 0
  }

  { sub(/\r$/, ""); line[NR] = $0; sub(/^\t+/, ""); last[$0] = NR }

  END {
    # What is open, innermost last. Text: d "..", s SINGLE, a $SINGLE, t a
    # here-doc body whose end word is quoted, h any other body. Commands, inside
    # d and h too: ( a group or a $(..), b a backtick pair, { a ${..}.
    context = ""
    for (row = 1; row <= NR; row++) {
      if (row in began) { context = after[began[row]]; end_line(); continue }
      if (row in opens) context = context opens[row]
      if (context ~ /t$/) continue
      count = split(line[row], ch, "")
      body = row
      before = ""
      joined = 0
      for (i = 1; i <= count; i++) {
        c = ch[i]
        top = substr(context, length(context))
        if (c == "\\" && top != "s") {
          if (i == count) joined = 1
          else hold(ch[++i])
          before = "\\"
          continue
        }
        if (top == "s" || top == "a") {
          if (c == "\047") leave()
          else hold(c)
        } else if (c == "`") {
          if (top == "b") leave()
          else context = context "b"
          printf "%s", c
        } else if (top == "d" || top == "h") {
          if (c == "\"" && top == "d") leave()
          else if (c == "(" && before == "$") { context = context "("; printf "(" }
          else hold(c)
        } else if (c == "\047") {
          context = context (before == "$" ? "a" : "s")
        } else if (c == "\"") {
          context = context "d"
        } else if (c == "#" && top != "{" && before ~ /^[ \t;&|()]?$/) {
          # A comment ends with the line, or with the backtick pair it is in.
          while (i < count && (top != "b" || ch[i + 1] != "`")) i++
        } else if (c == "<" && ch[i + 1] == "<" && ch[i + 2] == "<") {
          i += 2
          printf " "
        } else if (c == "<" && ch[i + 1] == "<" && match(substr(line[row], i + 2), /^-?[ \t]*("[^"]*"|\047[^\047]*\047|[^ \t;&|<>()]+)/)) {
          word = substr(line[row], i + 2, RLENGTH)
          i += 1 + RLENGTH
          tabs = sub(/^-/, "", word)
          sub(/^[ \t]+/, "", word)
          kind = gsub(/["\047\\]/, "", word) ? "t" : "h"
          end = closing(body, word, tabs)
          if (end) { opens[body + 1] = kind; began[end] = row; body = end }
        } else if (c ~ /[;&|]/) {
          printf "\n"
        } else {
          if (c == "(" || (c == "{" && before == "$")) context = context c
          if ((c == ")" && top == "(") || (c == "}" && top == "{")) leave()
          printf "%s", c
        }
        before = c
      }
      after[row] = context
      if (!joined) end_line()
    }
  }
'

segments=$(LC_ALL=C awk -v held="$held" "$read_segments" <<<"$command_line" 2>/dev/null || true)

# `cd <dir> &&` prefixes are read on the way past, so the walk starts where the
# command actually lands. `read` trims the blanks at both ends.
landing=""
invoked=0
while read -r segment; do
  [ -n "$segment" ] || continue
  case "$segment" in
    cd|cd\ *|cd$'\t'*)
      read -r target <<<"${segment#cd}"
      target="${target//$held/ }"
      # Only an absolute hop is resolvable from here. A relative one (or a bare
      # `cd` home) is a directory this hook cannot name: fail open.
      case "$target" in
        /*) landing="$target" ;;
        *) exit 0 ;;
      esac
      ;;
    *)
      if invokes_omega "$segment"; then
        invoked=1
        break
      fi
      ;;
  esac
done <<<"$segments"

[ "$invoked" = "1" ] || exit 0

# The working directory: where the command lands, else the one the event
# carries, else this hook's own.
dir="$landing"
[ -n "$dir" ] || dir=$(jq -r '.tool_input.cwd // .cwd // ""' <<<"$input" 2>/dev/null || true)
[ -n "$dir" ] || dir="${PWD:-}"
[ -n "$dir" ] || exit 0
# `dirname` bottoms out at "." for a relative path and stays there forever, so
# an unanchored walk never terminates. Nothing to resolve, fail open.
case "$dir" in /*) ;; *) exit 0 ;; esac
[ -d "$dir" ] || exit 0

probe="$dir"
while : ; do
  [ -e "$probe/node_modules/.bin/omega" ] && exit 0
  # The git root is the top of this project's install; above it is somebody
  # else's node_modules, which npx would never resolve for this command anyway.
  [ -e "$probe/.git" ] && break
  [ "$probe" = "/" ] && break
  next=$(dirname "$probe")
  [ "$next" = "$probe" ] && break
  probe="$next"
done

cat >&2 <<EOF
omega:npx: no framework installed here, so this would be a registry fetch.
Looked for node_modules/.bin/omega from $dir up to the git root.
Fix: run the install first, or run the package's own bin by path.
The local-install contract: docs/shared/local-dev.md.
EOF
exit 2
