#!/bin/sh
list=markdown-limits.txt
[ -f "$list" ] || { echo "$list is missing. List each Markdown file as '<line limit> <path>'." >&2; exit 1; }

generated=
if [ -f release-please-config.json ]; then
  generated=$(node -e '
    const c = JSON.parse(require("fs").readFileSync("release-please-config.json", "utf8"));
    for (const [dir, pkg] of Object.entries(c.packages ?? {})) {
      const name = pkg["changelog-path"] ?? c["changelog-path"] ?? "CHANGELOG.md";
      console.log(dir === "." ? name : `${dir}/${name}`);
    }
  ') || exit 1
fi

files=$(node <<'NODE'
const { spawnSync } = require('node:child_process')
const git = spawnSync('git', [
  'ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '*.md', '*.mdx'
], { stdio: ['ignore', 'pipe', 'inherit'] })
if (git.error) throw git.error
if (git.status !== 0) process.exit(git.status ?? 1)
const paths = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(git.stdout)
if (paths.includes('\n')) {
  process.stderr.write('Markdown paths containing newlines cannot be listed in markdown-limits.txt.\n')
  process.exit(1)
}
process.stdout.write(paths.replaceAll('\0', '\n'))
NODE
) || exit $?

problems() {
  while IFS= read -r file; do
    [ -f "$file" ] || continue
    printf '%s\n' "$generated" | grep -Fxq -- "$file" && continue
    limit=$(path="$file" awk 'substr($0, index($0, " ") + 1) == ENVIRON["path"] { print $1 }' "$list") || return 1
    lines=$(awk 'END { print NR }' < "$file") || return 1
    if [ -z "$limit" ]; then
      printf '%s is not in %s.\n' "$file" "$list"
    elif [ "$(printf '%s\n' "$limit" | wc -l)" -gt 1 ]; then
      printf '%s is in %s more than once.\n' "$file" "$list"
    else
      case $limit in *[!0-9]*) continue ;; esac
      if [ "$lines" -gt "$limit" ]; then
        printf '%s has %s lines; the limit is %s.\n' "$file" "$lines" "$limit"
      fi
    fi
  done <<EOF
$files
EOF
  while IFS= read -r entry || [ -n "$entry" ]; do
    limit=${entry%% *}
    file=${entry#* }
    case $limit in
      '' | *[!0-9]*) printf "%s: '%s' must start with a line count.\n" "$list" "$entry" ;;
      *) [ -f "$file" ] || printf "%s is in %s but doesn't exist. Remove it from the list.\n" "$file" "$list" ;;
    esac
  done < "$list"
}

found=$(problems) || exit 1
[ -z "$found" ] && exit 0
printf '%s\n' "$found" >&2
echo "Markdown is guarded. Put rules in types, lint rules or tests, and keep docs to what a reader needs. Add a file or raise a limit in $list only when a person asked for that text. Changelogs that release-please writes are exempt." >&2
exit 1
