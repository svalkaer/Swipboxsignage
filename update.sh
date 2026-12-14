#!/bin/bash
# Pull the latest code from GitHub and rebuild the container. Run on Unraid:
#   /mnt/user/appdata/swipbox-signage-src/update.sh
# Stock Unraid has no git, so git runs in a throwaway alpine/git container.
set -euo pipefail

SRC="$(cd "$(dirname "$0")" && pwd)"
KEY=/mnt/user/appdata/swipbox-signage-deploy   # deploy key + known_hosts; /root is wiped on reboot
DATA=/mnt/user/appdata/swipbox-signage

git() {
  docker run --rm -v "$SRC":/git -v "$KEY":/key:ro \
    -e GIT_SSH_COMMAND="ssh -i /key/id_ed25519 -o UserKnownHostsFile=/key/known_hosts" \
    alpine/git -c safe.directory=/git "$@"
}

[ -f "$DATA/signage.db" ] && cp "$DATA/signage.db" "$DATA/signage.db.bak"
git pull --ff-only
docker compose --project-directory "$SRC" up -d --build
docker image prune -f >/dev/null   # drop the previous build's dangling image
echo "Updated to $(git log -1 --format='%h %s')"
