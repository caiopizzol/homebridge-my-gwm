#!/bin/sh
pattern='(eslint|oxlint)-(disable|enable)|biome-ignore|deno-lint-ignore|@ts-(ignore|expect-error|nocheck)'
git grep --untracked -nE "$pattern" -- '*.ts' '*.tsx' '*.mts' '*.cts' '*.js' '*.jsx' '*.mjs' '*.cjs' >&2
status=$?
[ "$status" -eq 1 ] && exit 0
[ "$status" -eq 0 ] || exit "$status"
echo "Suppression comments hide problems from lint and the type checker. Fix the code. If a rule must not apply to a file, turn it off for that file in the linter config." >&2
exit 1
