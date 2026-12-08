#!/bin/sh
# C5 (D-157, D-160): builds the GitHub Wiki page set from docs/site/*.md. Never pushes; the release workflow copies the
# result into a clone of the wiki repo and pushes it.
#   scripts/wiki-sync.sh --build <out-dir>   write Home.md, _Sidebar.md and one page per docs/site page into <out-dir>,
#                                            which must be outside the repo and empty or an earlier output of this script
#   scripts/wiki-sync.sh --check             build into a temporary directory, verify it, delete it (dry run)
# Page names: README.md -> Home; the others via `page_name` below. Links between site pages become wiki links
# (`install.md#x` -> `Install#x`); links to other repo files become absolute github.com/.../blob/main URLs.
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
site="$root/docs/site"
repo_url="https://github.com/mirastacklabs-ai/miraviz"

page_name() { # file stem -> wiki page name
  case "$1" in
    README) echo Home ;;
    cli) echo CLI ;;
    errors) echo Error-codes ;;
    security) echo Security-model ;;
    quickstart-file) echo Quickstart-file ;;
    quickstart-live) echo Quickstart-live ;;
    *) printf '%s' "$1" | awk '{ print toupper(substr($0, 1, 1)) substr($0, 2) }' ;;
  esac
}

# Sidebar order: stems of docs/site pages; a page missing from this list is appended so nothing is silently dropped.
sidebar_title() {
  case "$1" in
    install) echo Install ;;
    quickstart-file) echo "Quickstart: file" ;;
    quickstart-live) echo "Quickstart: live" ;;
    sources) echo Sources ;;
    cli) echo CLI ;;
    spec) echo Spec ;;
    errors) echo "Error codes" ;;
    security) echo "Security model" ;;
    troubleshooting) echo Troubleshooting ;;
    *) page_name "$1" ;;
  esac
}

rewrite_links() { # stdin -> stdout; builds the sed script from the page list
  script=""
  for f in "$site"/*.md; do
    stem=$(basename "$f" .md)
    name=$(page_name "$stem")
    script="$script
s|](${stem}\\.md)|](${name})|g
s|](${stem}\\.md#|](${name}#|g"
  done
  # Relative links that leave docs/site: two levels up is the repo root, one level up is docs/.
  script="$script
s|](\\.\\./\\.\\./|](${repo_url}/blob/main/|g
s|](\\.\\./|](${repo_url}/blob/main/docs/|g"
  sed "$script"
}

marker=.wiki-sync # written into every output directory, so a rebuild may replace the script's own pages

guard_out() { # <out-dir>: refuse a directory inside the repo, or a non-empty one this script did not create
  p=$1
  while [ ! -d "$p" ]; do p=$(dirname -- "$p"); done
  existing=$(CDPATH= cd -- "$p" && pwd -P)
  repo=$(CDPATH= cd -- "$root" && pwd -P)
  case "$existing/" in
    "$repo"/*) echo "FAIL output directory $1 is inside the repository; use a directory outside it" >&2; exit 2 ;;
  esac
  if [ -d "$1" ] && [ ! -f "$1/$marker" ] && [ -n "$(ls -A -- "$1")" ]; then
    echo "FAIL output directory $1 is not empty and was not created by wiki-sync.sh" >&2
    exit 2
  fi
}

build() { # <out-dir>
  out=$1
  mkdir -p "$out"
  : >"$out/$marker"
  rm -f "$out"/*.md
  for f in "$site"/*.md; do
    stem=$(basename "$f" .md)
    rewrite_links <"$f" >"$out/$(page_name "$stem").md"
  done
  {
    echo "**[Home](Home)**"
    echo
    for stem in install quickstart-file quickstart-live sources cli spec errors security troubleshooting; do
      [ -f "$site/$stem.md" ] && echo "- [$(sidebar_title "$stem")]($(page_name "$stem"))"
    done
    for f in "$site"/*.md; do
      stem=$(basename "$f" .md)
      case "$stem" in README | install | quickstart-file | quickstart-live | sources | cli | spec | errors | security | troubleshooting) ;; *) echo "- [$(sidebar_title "$stem")]($(page_name "$stem"))" ;; esac
    done
  } >"$out/_Sidebar.md"
}

check() { # <dir>: every relative link in the built set resolves to a page in the set
  dir=$1
  bad=0
  for f in "$dir"/*.md; do
    for target in $(grep -o '](\([^)]*\))' "$f" | sed 's/^](//; s/)$//' | sed 's/#.*//' | sort -u); do
      case "$target" in
        "" | http://* | https://* | mailto:*) ;;
        *.md | ../* | ./*) echo "FAIL $(basename "$f"): unrewritten link $target" >&2; bad=1 ;;
        *) [ -f "$dir/$target.md" ] || { echo "FAIL $(basename "$f"): no page for link $target" >&2; bad=1; } ;;
      esac
    done
  done
  [ -f "$dir/Home.md" ] || { echo "FAIL no Home.md" >&2; bad=1; }
  [ -f "$dir/_Sidebar.md" ] || { echo "FAIL no _Sidebar.md" >&2; bad=1; }
  return $bad
}

case "${1:-}" in
  --build)
    [ -n "${2:-}" ] || { echo "usage: wiki-sync.sh --build <out-dir> | --check" >&2; exit 2; }
    guard_out "$2"
    build "$2"
    check "$2"
    echo "wiki-sync: $(ls "$2" | wc -l | tr -d ' ') files in $2"
    ;;
  --check)
    tmp=$(mktemp -d)
    trap 'rm -rf "$tmp"' EXIT
    build "$tmp"
    check "$tmp"
    echo "wiki-sync check OK: $(ls "$tmp" | wc -l | tr -d ' ') files"
    ;;
  *)
    echo "usage: wiki-sync.sh --build <out-dir> | --check" >&2
    exit 2
    ;;
esac
