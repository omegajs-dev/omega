#!/usr/bin/env bash
# omega:guard: PreToolUse (Write|Edit) hook, the upstream-first boundary
# Inside a CONSUMER BRAND an edit to a framework-owned file is refused:
#   1. generated or vendored (node_modules, dist, a generated header, omega's
#      block in database.rules.json): no escape hatch.
#   2. a shadow copy of a file the installed framework ships through its OVERRIDE
#      LAYER. Two exits: the in-file `omega:consumer-override:` marker, or
#      OMEGA_CONSUMER_OVERRIDE=1.
# The monorepo itself is exempt. Fails open on anything unexpected.

set -euo pipefail

input=$(cat)

command -v jq >/dev/null 2>&1 || exit 0

file_path=$(jq -r '.tool_input.file_path // ""' <<<"$input" 2>/dev/null || true)
[ -n "$file_path" ] || exit 0
# Only a Write carries content — which is the only thing a brand-new shadow
# path can be judged on, since there is no file to read the marker out of yet.
content=$(jq -r 'select(.tool_name == "Write") | .tool_input.content // ""' <<<"$input" 2>/dev/null || true)

skills_lib="$(dirname "${BASH_SOURCE[0]}")/../lib/omega-skills.sh"
[ -r "$skills_lib" ] || exit 0
# shellcheck source-path=SCRIPTDIR source=../lib/omega-skills.sh
. "$skills_lib"

# --- scope: a consumer brand, and never this monorepo ----------------------
# The monorepo walk runs to the git root on its own, because a brand FIXTURE
# under brands/ answers the brand walk long before the monorepo root is reached.
in_monorepo() {
  local dir="$1"
  # `dirname` bottoms out at "." for a relative path and stays there forever,
  # so an unanchored walk never terminates. Nothing to resolve, fail open.
  case "$dir" in /*) ;; *) return 1 ;; esac
  while [ -n "$dir" ] && [ "$dir" != "/" ]; do
    if [ -f "$dir/package.json" ] && [ -d "$dir/packages" ] \
      && [ "$(jq -r '.name // ""' "$dir/package.json" 2>/dev/null || true)" = "omega" ]; then
      return 0
    fi
    [ -e "$dir/.git" ] && return 1
    dir=$(dirname "$dir")
  done
  return 1
}

in_monorepo "$(dirname "$file_path")" && exit 0

brand=$(omega_brand_root "$(dirname "$file_path")")
[ -n "$brand" ] || exit 0
[ -f "$brand/package.json" ] || [ -f "$brand/config/omega.json5" ] || exit 0

rel="${file_path#"$brand"/}"

refuse() {
  cat >&2
  exit 2
}

# --- class 1: generated or vendored, no escape hatch -----------------------
case "$file_path" in
  */node_modules/*)
    refuse <<EOF
omega:guard — $rel is inside node_modules (an installed @omega.js package).
A dependency bug is fixed UPSTREAM: change it in the Omega monorepo and re-link
(\`omega i local\`), or file an issue on omegajs-dev/omega. Patching an
install in place is erased by the next npm install and ships to nobody.
EOF
    ;;
esac

case "$rel" in
  dist/*|*/dist/*)
    refuse <<EOF
omega:guard — $rel is build output (a dist/ tree).
Edit the SOURCE it is built from and re-run the target's build (\`npx omega build\`).
A hand edit to dist/ is gone the next time the verb runs.
EOF
    ;;
esac

# omega's part of database.rules.json is the block between the two markers of the
# backend's omegaAllRulesRegex. An edit is judged on the text the file will hold:
# true when omega's block reads otherwise there than now. A jq error is no true, so
# the edit passes.
# shellcheck disable=SC2016
RULES_BLOCK_CHANGES='
  def swap($from; $to): split($from) | join($to);
  def straight: swap("\u2018"; "\u0027") | swap("\u2019"; "\u0027") | swap("\u201c"; "\"") | swap("\u201d"; "\"");
  def blocks: [match("// ========== OMEGA Rules \\(v.*?\\) ==========.*?// ========== End OMEGA Rules =========="; "gp").string];

  # As the Edit tool reads a file: CRLF as LF, and a text not in it by its straight quotes.
  # It refuses a text found twice with no replace_all by itself, so every match counts here.
  def edited($old; $new):
    if contains($old) then [., swap($old; $new)]
    else straight | [., swap($old | straight; $new)] end;

  ($disk | swap("\r\n"; "\n")) as $now
  | .tool_name as $tool
  | .tool_input
  | if $tool == "Write" then [$now, .content]
    elif .old_string == "" then [$now, .new_string]
    else . as $edit | $now | edited($edit.old_string; $edit.new_string) end
  | map(swap("\r\n"; "\n") | blocks)
  | .[0] != .[1]
'

if [ "${file_path##*/}" = "database.rules.json" ]; then
  disk=/dev/null
  if [ -f "$file_path" ]; then disk="$file_path"; fi
  if jq -e --rawfile disk "$disk" "$RULES_BLOCK_CHANGES" <<<"$input" >/dev/null 2>&1; then
    refuse <<EOF
omega:guard: the edit adds, changes or removes omega's block in $rel.
The text between the two OMEGA markers is omega's, and every omega verb keeps
it up to date. The brand's own rules go outside the block, under other names
than the block's.
The brand's Firestore rules live in firestore.rules, which is yours to edit.
EOF
  fi
fi

# The header a framework writer stamps on a generated artifact. Read off the
# file on disk — the stamp is the artifact's own claim about itself.
if [ -f "$file_path" ]; then
  header=$(head -n 20 "$file_path" 2>/dev/null || true)
  if grep -q 'Generated by @omega\.js/' <<<"$header" \
    || { grep -qi 'GENERATED FILE' <<<"$header" && grep -qi 'DO NOT EDIT' <<<"$header"; }; then
    refuse <<EOF
omega:guard — $rel says in its own header that it is generated.
Edit the source it is rendered from — config/omega.json5, or the framework
template behind it — and re-run the verb that wrote it. Every edit here is
overwritten on the next build.
EOF
  fi
fi

# --- class 2: shadow copies of the framework's override layer --------------
# The target the file belongs to, and the framework that owns that target. A
# brand with no targets/ directory (a single-target repo) is its own target.
target_root="$brand"
case "$file_path" in
  "$brand"/targets/*/*)
    rest="${file_path#"$brand"/targets/}"
    target_root="$brand/targets/${rest%%/*}"
    ;;
esac

framework=""
for manifest in "$target_root/package.json" "$target_root/functions/package.json"; do
  [ -f "$manifest" ] || continue
  while read -r dep; do
    case "$dep" in
      @omega.js/web|@omega.js/backend|@omega.js/desktop|@omega.js/extension)
        framework="${dep#@omega.js/}"
        break
        ;;
    esac
  done < <(omega_manifest_deps "$manifest")
  [ -n "$framework" ] && break
done
[ -n "$framework" ] || exit 0

# Read from the LIVE install, never a hardcoded list — the knowledge has to
# match the version this brand actually runs.
install=""
for candidate in "$target_root/node_modules/@omega.js/$framework" "$brand/node_modules/@omega.js/$framework"; do
  if [ -d "$candidate" ]; then
    install="$candidate"
    break
  fi
done
[ -n "$install" ] || exit 0

rel_target="${file_path#"$target_root"/}"

# `<framework>|<consumer prefix, relative to the target root>|<framework root,
# glob allowed>`, one row per real override-layer root (web's mirror
# overrideLanes()). Absent on purpose: web's src/pages/ and js, and all of
# desktop and extension. Why: the plugin's README.md § The guard hook.
SHADOW_ROOTS="
web|src/_layouts/|core/_layouts/
web|src/_layouts/|themes/*/_layouts/
web|src/_includes/|core/_includes/
web|src/_includes/|themes/*/_includes/
web|src/_sections/|themes/*/_sections/
web|src/_components/|themes/*/_components/
web|src/assets/css/|core/css/
web|src/assets/css/|themes/*/css/
backend|src/routes/|dist/omega/routes/
backend|src/schemas/|dist/omega/schemas/
backend||templates/
"

# Exempt by name: web's entry files, which the docs hand to the consumer
# (docs/shared/theming.md, docs/web/index.md), and the backend seeds from
# templates/, which a brand owns once they are written, all but omega's block in
# database.rules.json (class 1).
case "$framework/$rel_target" in
  web/src/assets/css/main.scss|web/src/assets/js/main.js|web/src/assets/js/first-paint.js)
    exit 0
    ;;
  backend/firestore.rules|backend/database.rules.json|backend/storage.rules|backend/firebase.json|backend/firestore.indexes.json|backend/remoteconfig.template.json|backend/public/*|backend/config/*)
    exit 0
    ;;
esac

shadow=""
while IFS='|' read -r fw prefix root; do
  [ -n "$fw" ] || continue
  [ "$fw" = "$framework" ] || continue

  sub="$rel_target"
  if [ -n "$prefix" ]; then
    case "$sub" in
      "$prefix"*) sub="${sub#"$prefix"}" ;;
      *) continue ;;
    esac
  fi
  [ -n "$sub" ] || continue

  # $root is deliberately unquoted so a themes/*/ row expands to every theme.
  for candidate in "$install"/$root"$sub"; do
    if [ -f "$candidate" ]; then
      shadow="${candidate#"$install"/}"
      break
    fi
  done
  if [ -n "$shadow" ]; then break; fi
done <<EOF
$SHADOW_ROOTS
EOF

[ -n "$shadow" ] || exit 0

# The exits. The env flag covers a whole session; the marker covers one file
# forever, and lives in the first five lines in whatever comment syntax the
# file speaks (//, #, <!--, {#, /*).
[ "${OMEGA_CONSUMER_OVERRIDE:-}" = "1" ] && exit 0

# Whether stdin holds the marker in its first five lines. A read loop, never a pipe:
# under pipefail a reader that stops early fails its writer, and the marker is missed.
marked() {
  local line count=0
  while [ "$count" -lt 5 ] && { IFS= read -r line || [ -n "$line" ]; }; do
    case "$line" in *omega:consumer-override:*) return 0 ;; esac
    count=$((count + 1))
  done
  return 1
}

if [ -f "$file_path" ] && marked 2>/dev/null <"$file_path"; then exit 0; fi
if [ -n "$content" ] && marked <<<"$content"; then exit 0; fi

refuse <<EOF
omega:guard — $rel shadows @omega.js/$framework/$shadow (framework-owned).
If this is a framework gap, file an issue on omegajs-dev/omega instead
(upstream-first). If this brand genuinely needs its own copy, add
\`// omega:consumer-override: <reason>\` to the top of the file and retry
(OMEGA_CONSUMER_OVERRIDE=1 skips this check for the session).
EOF
