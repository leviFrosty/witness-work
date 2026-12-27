#!/usr/bin/env bash

find-dupes() {
  (
    root="${1:-.}"
    lang="${2:-typescript}"
    min_tokens="${3:-100}"

    filelist="$(mktemp)"
    trap 'rm -f "$filelist"' EXIT

    git -C "$root" ls-files -z --cached --others --exclude-standard |
      rg --null-data -v '/node_modules/' |
      perl -0pe "s|^|$root/|" |
      xargs -0 -I{} sh -c '[ -f "{}" ] && printf "%s\n" "{}"' \
        >"$filelist"

    if [ ! -s "$filelist" ]; then
      echo "cpd: no files found in $root for language $lang" >&2
      exit 1
    fi

    pmd cpd --minimum-tokens "$min_tokens" --language "$lang" --file-list "$filelist"
  )
}

if [ -n "${BASH_VERSION:-}" ]; then
  if [ "${BASH_SOURCE[0]}" = "$0" ]; then
    find-dupes "$@"
  else
    export -f find-dupes
  fi
elif [ -n "${ZSH_VERSION:-}" ]; then
  case "${ZSH_EVAL_CONTEXT:-}" in
    *:file*) ;;
    *) find-dupes "$@" ;;
  esac
else
  find-dupes "$@"
fi
