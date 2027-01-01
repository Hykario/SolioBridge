#!/usr/bin/env bash
# Parse scripts without executing them, including the extensionless boot files.
set -euo pipefail
# Check all source lines, even in a shallow clone without a parent commit.
empty_tree=$(git hash-object -t tree /dev/null)
git diff --check "$empty_tree" -- '*.py' '*.rs' '*.sh' '*.bash' '*.dash' '*.ash' \
    linux/init linux/init-ram linux/board-init linux/boot-gateway \
    '*.js' '*.cjs' '*.mjs' '*.css' '*.html' '*.ps1' '*.md' '*.toml' '*.yml' '*.yaml'

shopt -s lastpipe
git ls-files -z --cached --others --exclude-standard -- \
    ':!dev/**' ':!**/target/**' ':!**/node_modules/**' ':!**/generated/**' |
    mapfile -d '' -t files

checked=0
for file in "${files[@]}"; do
    [[ -f $file && ! -L $file ]] || continue
    case "${file##*/}" in
        *.sh|*.bash|*.dash|*.ash) ;;
        *.*) continue ;;
    esac

    header=$(head -n 1 -- "$file")
    read -r interpreter argument _ <<<"$header"
    case "$interpreter" in
        '#!'*/env|'#!'*/busybox) shell=$argument ;;
        '#!'*) shell=${interpreter##*/} ;;
        *) shell= ;;
    esac
    case "$shell" in
        bash) bash -n -- "$file" ;;
        dash) dash -n -- "$file" ;;
        ash) busybox ash -n -- "$file"; shell='sh' ;;
        sh)
            # Host tests use dash and the installed image uses BusyBox ash.
            dash -n -- "$file"
            busybox ash -n -- "$file"
            ;;
        *)
            [[ ${file##*/} == *.* ]] || continue
            printf 'Missing or unsupported shell interpreter in %s\n' "$file" >&2
            exit 1 ;;
    esac
    shellcheck -s "$shell" -- "$file"
    ((++checked))
done
((checked > 0)) || { echo 'No shell scripts found.' >&2; exit 1; }
printf 'Checked %d shell scripts.\n' "$checked"
