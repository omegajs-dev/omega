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

# The words of a segment behind its leading VAR=value assignments, left in
# `words`. Word splitting is exactly the tokenization wanted here.
program_words() {
  # shellcheck disable=SC2086
  set -- $1
  while [ "$#" -gt 0 ]; do
    case "$1" in
      *=*) shift ;;
      *) break ;;
    esac
  done
  words="$*"
}

# Does this segment RUN one of the three bins through the registry fetcher?
# `npx [flags] <bin>` and `npm exec [flags] [--] <bin>`.
invokes_omega() {
  program_words "$1"
  # shellcheck disable=SC2086
  set -- $words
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

# A blank, a tab and a line end inside a text, so the text stays one word on
# one line, and the mark in front of a word that is fed to stdin.
blank=$'\037'
tab=$'\036'
newline=$'\035'
fed=$'\034'

# The text a segment hands to a shell as its script, left in `script`, and that
# shell in `shell`. Fails when it hands none: another program, or a shell that
# runs a script file, whose stdin is input. So is the stdin beside a `-c`.
hands_script() {
  local from=""
  program_words "$1"
  # shellcheck disable=SC2086
  set -- $words
  shell="${1:-}"
  script=""
  case "$shell" in
    eval)
      shift
      script="$*"
      return 0
      ;;
    bash|sh|zsh|dash|*/bash|*/sh|*/zsh|*/dash) shift ;;
    *) return 1 ;;
  esac
  while [ "$#" -gt 0 ]; do
    case "$1" in
      "$fed"*) script="${1#"$fed"}" ;;
      --*) ;;
      [-+]*)
        case "$1" in
          *c*) from="option" ;;
          *s*) from="stdin" ;;
        esac
        # `-o pipefail`: the name behind the option belongs to it.
        case "$1" in *[oO]*) [ "$#" -gt 1 ] && shift ;; esac
        ;;
      *)
        if [ "$from" = "option" ]; then
          script="$1"
          return 0
        fi
        # A redirect behind the here-doc is no script file.
        case "$1" in [\<\>]*|[0-9][\<\>]*) [ -n "$script" ] && return 0 ;; esac
        [ "$from" = "stdin" ] || return 1
        ;;
    esac
    shift
  done
  [ "$from" != "option" ] && [ -n "$script" ]
}

# One segment per program run, a line each: the shell's own separators split,
# the quote marks go, a comment is left out, and quoted text or a here-doc's
# body is one word. The commands a text holds follow as segments of their own.
# In awk, since bash is too slow by the character.
# shellcheck disable=SC2016
read_segments='
  function hold(c) { return c == " " ? blank : c == "\t" ? tab : c == "\n" ? newline : c }
  function as_word(text) { gsub(/ /, blank, text); gsub(/\t/, tab, text); return text }
  function leave() { context = substr(context, 1, length(context) - 1) }

  # A command inside a text is read one level up from the segment that text is in.
  # Level 0 prints. A level above it collects pieces, which wait for that segment to end.
  function put(at, text) { if (at) piece[at, ++pieces[at]] = text; else printf "%s", text }
  # A here-doc body says nothing itself: it was said whole at its `<<`.
  function say(text) { if (context !~ /h$/) put(level, text) }
  function cut(   k) {
    say("\n")
    for (k = 1; k <= waits[level]; k++) put(level, waiting[level, k])
    waits[level] = 0
  }
  function end_line() { if (context ~ /[dqsa]$/) say(newline); else cut() }
  function end_level(   k) {
    cut()
    for (k = 1; k <= pieces[level]; k++) waiting[level - 1, ++waits[level - 1]] = piece[level, k]
    pieces[level] = 0
    level--
  }

  # A text also keeps the command it holds as it was typed, so a script is whole.
  function keep(levels, text,   at) { for (at = 0; at < levels; at++) if (holder[at] != "h") put(at, text) }

  function enter(kind, c) {
    if (top ~ /[dqh]/) holder[level++] = top
    context = context kind
    say(c)
  }
  function finish(c) {
    say(c)
    if (context ~ /[dqh][pb]$/) end_level()
    leave()
  }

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
    # What is open, innermost last. Text: d "..", q a ${..} in one, s SINGLE, a $SINGLE,
    # t a here-doc body whose end word is quoted, h any other body. Commands, inside d, q
    # and h too: p a $(..) or <(..), b a backtick pair, ( a group, { a bare ${..}.
    context = ""
    level = 0
    for (row = 1; row <= NR; row++) {
      if (row in began) {
        context = ""
        while (level > depth[began[row]]) end_level()
        context = after[began[row]]
        keep(level, as_word(line[row]) newline)
        end_line()
        continue
      }
      if (row in opens) context = context opens[row]
      if (context ~ /t$/) { keep(level, as_word(line[row]) newline); continue }
      count = split(line[row], ch, "")
      body = row
      before = ""
      joined = 0
      for (i = 1; i <= count; i++) {
        c = ch[i]
        start = i
        levels = level
        top = substr(context, length(context))
        if (c == "\\" && top != "s") {
          if (i == count) joined = 1
          else {
            c = ch[++i]
            # A backslash the shell itself would keep stays in the text.
            if (top == "a" ? c !~ /[A-Za-z0-9?"\047\\]/ : top ~ /[dqh]/ && c !~ /["`$\\]/) say("\\")
            say(top == "a" && c == "n" ? newline : top == "a" && c == "t" ? tab : hold(c))
          }
          c = "\\"
        } else if (top == "s" || top == "a") {
          if (c == "\047") leave()
          else say(hold(c))
        } else if (c == "`") {
          if (top == "b") finish(c)
          else enter("b", c)
        } else if (top ~ /[dqh]/) {
          if (c == "\"" && top == "d") leave()
          else if (c == "\"" && top == "q") context = context "d"
          else if (c == "}" && top == "q") { say(c); leave() }
          else if (c == "{" && before == "$" && top != "h") { say(c); context = context "q" }
          else if (c == "\047" && top == "q" && match(substr(line[row], i), /^\047[^\047}]*\047/)) {
            # A pair is skipped whole. One mark alone is a letter, as zsh reads it.
            for (end = i + RLENGTH; i < end; i++) say(hold(ch[i]))
            i--
          }
          else if (c == "(" && before == "$") enter("p", c)
          else say(hold(c))
        } else if (c == "\047") {
          context = context (before == "$" ? "a" : "s")
        } else if (c == "\"") {
          context = context "d"
        } else if (c == "#" && top != "{" && before ~ /^[ \t;&|()]?$/) {
          # A comment ends with the line, or with the backtick pair it is in.
          while (i < count && (top != "b" || ch[i + 1] != "`")) i++
        } else if (c == "<" && ch[i + 1] == "<" && ch[i + 2] == "<") {
          i += 2
          while (ch[i + 1] ~ /[ \t]/) i++
          say(" " fed)
        } else if (c == "<" && ch[i + 1] == "<" && match(substr(line[row], i + 2), /^-?[ \t]*("[^"]*"|\047[^\047]*\047|[^ \t;&|<>()]+)/)) {
          word = substr(line[row], i + 2, RLENGTH)
          i += 1 + RLENGTH
          tabs = sub(/^-/, "", word)
          sub(/^[ \t]+/, "", word)
          kind = gsub(/["\047\\]/, "", word) ? "t" : "h"
          end = closing(body, word, tabs)
          if (end) {
            say(" " fed)
            for (k = body + 1; k < end; k++) {
              text = line[k]
              if (tabs) sub(/^\t+/, "", text)
              say(as_word(text) newline)
            }
            say(" ")
            opens[body + 1] = kind; began[end] = row; body = end
          }
        } else if (c ~ /[;&|]/) {
          cut()
        } else if (c == "(" && before ~ /[$<>=]/) {
          enter("p", c)
        } else if (c == ")" && top == "p") {
          # Part of a word, unlike the end of a group: a # behind it is no comment.
          finish(c)
          c = "p"
        } else {
          if (c == "(" || (c == "{" && before == "$")) context = context c
          say(c)
          if ((c == ")" && top == "(") || (c == "}" && top == "{")) leave()
        }
        if (levels < level) levels = level
        for (k = start; levels && k <= i; k++) keep(levels, hold(ch[k]))
        before = c
      }
      after[row] = context
      depth[row] = level
      keep(level, newline)
      if (!joined) end_line()
    }
    # What is left open still says its commands.
    context = ""
    while (level) end_level()
    cut()
  }
'

# The run is found, and this ends the reading: refused, unless the bin resolves
# from the working directory. That is where the command lands, else the one the
# event carries, else this hook's own.
judge() {
  local dir="$landing" probe next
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
}

# Reads one text, and calls itself for each script in it, whose blanks and line
# ends `tr` puts back first. No awk, no segments: fail open.
walk() {
  local segments segment target
  segments=$(LC_ALL=C tr "$blank$tab$newline" ' \t\n' <<<"$1" 2>/dev/null \
    | LC_ALL=C awk -v blank="$blank" -v tab="$tab" -v newline="$newline" -v fed="$fed" "$read_segments" 2>/dev/null || true)

  # `cd <dir> &&` prefixes are read on the way past, so the judging starts where
  # the command actually lands. `read` trims the blanks at both ends.
  while read -r segment; do
    [ -n "$segment" ] || continue
    case "$segment" in
      cd|cd\ *|cd$'\t'*)
        read -r target <<<"${segment#cd}"
        target="${target//$blank/ }"
        # Only an absolute hop is resolvable from here. A relative one (or a bare
        # `cd` home) is a directory this hook cannot name: fail open.
        case "$target" in
          /*) landing="$target" ;;
          *) exit 0 ;;
        esac
        ;;
      *)
        if invokes_omega "$segment"; then
          judge
        elif hands_script "$segment"; then
          # `eval` runs in this shell, so its `cd` stays. Any other shell is a
          # process of its own, and its `cd` ends with it.
          if [ "$shell" = "eval" ]; then
            walk "$script"
          else
            (walk "$script") || exit $?
          fi
        fi
        ;;
    esac
  done <<<"$segments"
}

landing=""
walk "$command_line"
exit 0
