#!/usr/bin/env bash
# omega skill map — sourced by the hooks that answer "which skill owns this?"
# (inject, gate). ONE home for the framework → skill table and for the brand
# walk. The two hooks share the map but ask different questions of it: inject
# also reads config target keys, while the gate resolves a target from its
# manifest alone — a config-declared target with no manifest yet is asked for
# and not gated (fail-open by design).
# Every function fails open: unreadable files and unparseable JSON answer
# "nothing here", never an error.

# omega_skill_for <token>
# Takes a package name (@omega.js/web), a config target type or a monorepo package
# directory name (web). Prints the skill, or nothing when none owns the token, as
# for a custom target, `mobile` (parked) and the internal packages.
omega_skill_for() {
  case "$1" in
    @omega.js/web|web|website)         echo 'omega:web' ;;
    @omega.js/backend|backend)         echo 'omega:backend' ;;
    @omega.js/desktop|desktop)         echo 'omega:desktop' ;;
    @omega.js/extension|extension)     echo 'omega:extension' ;;
    @omega.js/manager|manager)         echo 'omega:manager' ;;
    @omega.js/client|client)           echo 'omega:client' ;;
    omega)                             echo 'omega:main' ;;
  esac
}

# omega_manifest_deps <manifest>
# Every dependency name in a package.json, both blocks, one per line.
omega_manifest_deps() {
  [ -f "$1" ] || return 0
  jq -r '((.dependencies // {}) | keys) + ((.devDependencies // {}) | keys) | .[]' "$1" 2>/dev/null || true
}

# omega_brand_root <dir>
# Prints the first BRAND root from a directory up to the git root (inclusive): one
# carrying config/omega.json5, or whose package.json depends on @omega.js/manager.
# Prints nothing for a framework package, a plain project or the monorepo root.
omega_brand_root() {
  local dir="$1"
  [ -n "$dir" ] || return 0
  # `dirname` bottoms out at "." for a relative path and stays there forever,
  # so the walk below would never terminate. Nothing to resolve, answer nothing.
  case "$dir" in /*) ;; *) return 0 ;; esac
  while [ -n "$dir" ] && [ "$dir" != "/" ]; do
    if [ -f "$dir/config/omega.json5" ]; then
      printf '%s\n' "$dir"
      return 0
    fi
    if [ -f "$dir/package.json" ] && omega_manifest_deps "$dir/package.json" | grep -qxF '@omega.js/manager'; then
      printf '%s\n' "$dir"
      return 0
    fi
    [ -e "$dir/.git" ] && return 0
    dir=$(dirname "$dir")
  done
}

# omega_config_target_types <config/omega.json5>
# The `type` of every entry in the config's `targets` block, one per line (its KEY
# is only a name). The config is JSON5, which jq cannot read, so this scans by
# brace depth. A miss only means the skill comes from the target's own manifest.
omega_config_target_types() {
  [ -r "$1" ] || return 0
  awk '
    function type_of(text,   value) {
      if (match(text, /["'"'"']?type["'"'"']?[[:space:]]*:[[:space:]]*["'"'"']?[A-Za-z][A-Za-z0-9_-]*/) == 0) return ""
      value = substr(text, RSTART, RLENGTH)
      sub(/^.*:[[:space:]]*/, "", value)
      gsub(/["'"'"']/, "", value)
      return value
    }
    BEGIN { started = 0; depth = 0 }
    {
      line = $0
      # A comment starts at line start or after whitespace — never mid-token,
      # which is what keeps a "https://…" value from eating its own braces.
      sub(/^[[:space:]]*\/\/.*$/, "", line)
      sub(/[[:space:]]\/\/.*$/, "", line)
    }
    !started {
      if (line ~ /^[[:space:]]*"?targets"?[[:space:]]*:[[:space:]]*\{/) { started = 1; depth = 1 }
      next
    }
    {
      # Depth 1 is an entry KEY line, where an INLINE entry carries its type;
      # depth 2 is the keys of that entry, where a multi-line entry spells it.
      if (depth == 1 || depth == 2) {
        found = type_of(line)
        if (found != "") print found
      }
      depth += gsub(/\{/, "{", line) - gsub(/\}/, "}", line)
      if (depth <= 0) exit
    }
  ' "$1" 2>/dev/null || true
}

# omega_brand_skills <brand_root>
# Every skill a brand session needs, one per line, unsorted and possibly repeated.
# Targets are read from their manifests AND from the config's `type`, so a target
# declared before its directory exists still counts.
omega_brand_skills() {
  local root="$1" manifest dep declared
  echo 'omega:main'
  echo 'omega:manager'

  for manifest in "$root"/targets/*/package.json "$root"/targets/*/functions/package.json; do
    [ -f "$manifest" ] || continue
    while read -r dep; do
      [ -n "$dep" ] || continue
      omega_skill_for "$dep"
    done < <(omega_manifest_deps "$manifest")
  done

  while read -r declared; do
    [ -n "$declared" ] || continue
    omega_skill_for "$declared"
  done < <(omega_config_target_types "$root/config/omega.json5")
}

# omega_theme_surface <path-relative-to-a-package-or-target-root>
# Whether a path is one of the theme cascade's OWN surfaces, the layers web's
# `resolveThemeLayers`/`overrideLanes` walk. One table serves the monorepo and a
# brand alike, since the path is relative to the package or target root.
omega_theme_surface() {
  case "$1" in
    themes/*|src/themes/*|src/_sections/*|src/_components/*|src/assets/css/main.scss) return 0 ;;
  esac
  return 1
}

# omega_skill_for_file <file_path>
# The skill(s) that OWN an editable surface, one per line, omega:theme last. Only a
# brand's targets/<t>/**, shared themes/** (a company tree's too) and config file, a
# company's shared backend code, and the monorepo's packages/<pkg>/** answer; the rest is free.
omega_skill_for_file() {
  local file_path="$1"
  [ -n "$file_path" ] || return 0
  command -v jq >/dev/null 2>&1 || return 0

  local brand code rest target manifest skill

  # The monorepo's own packages, ASKED FIRST, so a brand-shaped fixture inside one
  # is never a brand of its own. The FIRST packages/ segment names the package, and
  # its manifest has to BE @omega.js/<pkg>: any other repo's packages/ directory
  # falls through to the brand walk below.
  case "$file_path" in
    */packages/*/*)
      rest="${file_path#*/packages/}"
      target="${rest%%/*}"
      manifest="${file_path%/packages/"$rest"}/packages/$target/package.json"
      if [ -f "$manifest" ] && [ "$(jq -r '.name // ""' "$manifest" 2>/dev/null || true)" = "@omega.js/$target" ]; then
        skill=$(omega_skill_for "@omega.js/$target")
        [ -n "$skill" ] && printf '%s\n' "$skill"
        if [ "$skill" = 'omega:web' ] && omega_theme_surface "${rest#"$target"/}"; then
          echo 'omega:theme'
        fi
        return 0
      fi
      ;;
  esac

  brand=$(omega_brand_root "$(dirname "$file_path")")
  if [ -n "$brand" ]; then
    # Where a company tree keeps code, whether the walk answered the tree or the repo it is in
    code="${brand%/company}/company/targets"
    case "$file_path" in
      # Backend code every brand of a company runs. No manifest there names a framework,
      # and a backend alone reads these four folders.
      "$code"/*/src/routes/*|"$code"/*/src/schemas/*|"$code"/*/src/hooks/*|"$code"/*/src/jobs/*)
        echo 'omega:backend'
        return 0
        ;;
      "$brand"/config/omega.json5)
        echo 'omega:manager'
        return 0
        ;;
      # A theme every website shares. A company tree with its own config IS the
      # root the walk answers, so its themes/ match the first pattern.
      "$brand"/themes/*|"$brand"/company/themes/*)
        printf '%s\n' 'omega:web' 'omega:theme'
        return 0
        ;;
      "$brand"/targets/*/*)
        rest="${file_path#"$brand"/targets/}"
        target="${rest%%/*}"
        for manifest in "$brand/targets/$target/package.json" "$brand/targets/$target/functions/package.json"; do
          [ -f "$manifest" ] || continue
          while read -r dep; do
            [ -n "$dep" ] || continue
            skill=$(omega_skill_for "$dep")
            if [ -n "$skill" ]; then
              printf '%s\n' "$skill"
              # The cascade is a web mechanism, so only a website target's own
              # theme surfaces add it — a themes/ dir in a backend is not one.
              if [ "$skill" = 'omega:web' ] && omega_theme_surface "${rest#"$target"/}"; then
                echo 'omega:theme'
              fi
              return 0
            fi
          done < <(omega_manifest_deps "$manifest")
        done
        return 0
        ;;
    esac
  fi
}
