#!/usr/bin/env bash
# omega scope guard: sourced by the hooks that police a FILE path. One home for
# the questions "is this file inside an omega project?" (shape, quality, address, fields)
# and "is it inside omega itself?" (guard, address), so no two of them can
# disagree about what they police.
# The inject hook asks a different question (a project from a cwd, with its
# functions/ manifest joined in) and keeps its own walk.

# omega_scope <file_path>
# Succeeds only when the nearest package.json up to the git root IS or DEPENDS ON
# an @omega.js/* package. Returns 1 on a relative path, no manifest, no jq, or
# unparseable JSON, the fail-open answer for a hook.
omega_scope() {
  local file_path="$1"
  [ -n "$file_path" ] || return 1
  command -v jq >/dev/null 2>&1 || return 1

  local dir manifest omega_linked
  dir=$(dirname "$file_path")
  # A relative path never reaches "/", so the walk below would not end
  case "$dir" in /*) ;; *) return 1 ;; esac
  manifest=""
  while [ -n "$dir" ] && [ "$dir" != "/" ]; do
    if [ -f "$dir/package.json" ]; then
      manifest="$dir/package.json"
      break
    fi
    if [ -e "$dir/.git" ]; then
      break
    fi
    dir=$(dirname "$dir")
  done
  [ -n "$manifest" ] || return 1

  omega_linked=$(jq -r '
    [.name // ""] + ((.dependencies // {}) | keys) + ((.devDependencies // {}) | keys)
    | map(select(startswith("@omega.js/"))) | length
  ' "$manifest" 2>/dev/null || echo 0)
  case "$omega_linked" in
    ''|*[!0-9]*) return 1 ;;
  esac
  [ "$omega_linked" -gt 0 ] || return 1
}

# omega_monorepo_root <dir>
# Prints omega's own root when the directory is inside it, or nothing. The walk runs to
# the git root by itself, because a brand FIXTURE under brands/ answers the brand walk
# long before omega's root is reached.
omega_monorepo_root() {
  local dir="$1"
  # `dirname` bottoms out at "." for a relative path and stays there forever,
  # so an unanchored walk never terminates. Nothing to resolve, answer nothing.
  case "$dir" in /*) ;; *) return 0 ;; esac
  while [ -n "$dir" ] && [ "$dir" != "/" ]; do
    if [ -f "$dir/package.json" ] && [ -d "$dir/packages" ] \
      && [ "$(jq -r '.name // ""' "$dir/package.json" 2>/dev/null || true)" = "omega" ]; then
      printf '%s\n' "$dir"
      return 0
    fi
    [ -e "$dir/.git" ] && return 0
    dir=$(dirname "$dir")
  done
}
