#!/usr/bin/env bash
# Creates github.com/<you>/yt2sheet, pushes this folder, and turns on GitHub Pages.
# Needs the GitHub CLI (https://cli.github.com) logged in:  gh auth login
set -euo pipefail
cd "$(dirname "$0")"
REPO="${1:-yt2sheet}"
USER="$(gh api user --jq .login)"

if [ ! -d .git ]; then
  git init -q -b main
  git add -A
  git commit -qm "yt2sheet: turn any song into sheet music in the browser"
fi
gh repo create "$REPO" --public --source . --push \
  --description "Turn any song or music video into customizable, printable sheet music, right in your browser."
gh api -X POST "repos/$USER/$REPO/pages" -f "source[branch]=main" -f "source[path]=/" >/dev/null
echo
echo "Done! Your site will be live in about a minute at:"
echo "  https://$USER.github.io/$REPO/"
