# SwipBox Digital Signage

Self-hosted signage to replace OptiSigns. One Docker container on Unraid serves the admin UI, the widgets and the player. Raspberry Pis run Chromium in kiosk mode, one window per screen.

![Example layout](docs/example-layout.png)

## What's in phase 1

- **Admin UI** at `/admin`, with tabs for screens, playlists, layouts (12×12 grid with live preview) and media uploads.
- **Widgets:** clock, weather (Open-Meteo, no API key), RSS/Atom (as a list or a ticker), text, image/video, and web page.
- **Playlists:** layouts rotate with a set duration for each.
- **Pairing:** a new screen shows a 6-digit code. You enter it in the admin and the screen gets its own token. Revoking a screen sends it back to the pairing code.
- **Offline behaviour:** the player keeps showing its last configuration and data if the server is down. A small dot in the corner of a tile means its data is stale.
- **Pi 5 dual screen:** one Pi drives two 1080p screens, each a separately paired screen.

## Folder layout

```
Dockerfile, docker-compose.yml, .env.example, update.sh
server/          app.py, widgets.py, requirements.txt, static/ (admin + player UI)
pi/              setup.sh, start-kiosk.sh  (copied to each Raspberry Pi)
tests/           test_app.py
```

## 1. Run the backend on Unraid

Needs the **Docker Compose Manager** plugin (Community Applications); stock Unraid has no `docker compose`. Stock Unraid also has no `git`, so git runs from the `alpine/git` container.

### First install

```bash
# 1. Deploy key, kept outside /root (which is wiped on reboot)
mkdir -p /mnt/user/appdata/swipbox-signage-deploy && cd /mnt/user/appdata/swipbox-signage-deploy
ssh-keygen -t ed25519 -N "" -C unraid-signage -f id_ed25519
docker run --rm --entrypoint ssh-keyscan alpine/git github.com > known_hosts
cat id_ed25519.pub
```

Add the printed key on GitHub: repo → **Settings → Deploy keys → Add deploy key**, leave **Allow write access** off.

```bash
# 2. Clone, configure, start
cd /mnt/user/appdata
docker run --rm -v "$PWD":/git -v "$PWD/swipbox-signage-deploy":/key:ro \
  -e GIT_SSH_COMMAND="ssh -i /key/id_ed25519 -o UserKnownHostsFile=/key/known_hosts" \
  alpine/git clone git@github.com:svalkaer/swipboxsignage.git swipbox-signage-src
mkdir -p swipbox-signage && chown -R 99:100 swipbox-signage   # container runs as nobody:users
cd swipbox-signage-src
cp .env.example .env && nano .env                              # ADMIN_PASSWORD, PORT
docker compose up -d --build
docker ps --filter name=swipbox-signage                        # wait for "(healthy)"
```

Then open `http://<unraid-ip>:<PORT>/admin`.

### Updating

```bash
/mnt/user/appdata/swipbox-signage-src/update.sh
```

It backs up `signage.db` to `signage.db.bak`, pulls from GitHub and rebuilds. With the **User Scripts** plugin you can add that line as a script and run it from the web UI. To roll back: run the same `alpine/git` command with `checkout <commit>` and `docker compose up -d --build`.

### Notes

- **Data:** database and media live in `/mnt/user/appdata/swipbox-signage`, separate from the code, so appdata backup covers them and updates never touch them.
- **Settings:** port, password and `COOKIE_SECURE` live in `.env`, which is not in git. Never edit tracked files on the server, or `git pull` will refuse to update.
- **Crash loop with `PermissionError: '/data/media'`:** the data folder isn't owned by 99:100. Run the `chown` line above and `docker restart swipbox-signage`.
- **`address already in use`:** another container has that port. Change `PORT` in `.env` and run `docker compose up -d`.
- **Logs:** `docker logs -f swipbox-signage`.
- **HTTPS:** put the admin behind your reverse proxy and set `COOKIE_SECURE=true` in `.env`.

## 2. Set up a Pi

Start with Raspberry Pi OS Lite (64-bit). In Raspberry Pi Imager, set the hostname, SSH and network.

```bash
scp -r pi/ admin@<pi>:~/          # from a copy of this repo on your PC
ssh admin@<pi>
sudo ~/pi/setup.sh http://<unraid-ip>:<PORT> 2     # 2 = both HDMI ports (Pi 5); 1 = single screen
sudo reboot
```

1. Each screen shows a code. Pair it under **Admin → Screens**, then assign a playlist.
2. When all screens on the Pi are paired, make the SD card read-only. This survives power cuts:
   `sudo raspi-config nonint do_overlayfs 0 && sudo reboot`
3. To re-pair later, turn the overlay off first (`do_overlayfs 1`, then reboot). With the overlay on, the token is lost at the next reboot.

The kiosk forces 1920×1080 and places HDMI 2 to the right of HDMI 1. Chromium restarts on its own if it crashes, and the Pi reboots nightly at 04:30.

**Pi Zero 2 W:** the same script works with `1` for simple layouts (clock, text, RSS, images). Heavy layouts on a Zero need the server-rendered mode planned for phase 3.

## Security notes

- The screens only talk to the container. Put the Pis on a VLAN or behind a firewall rule that allows only `<unraid-ip>:<PORT>`.
- Player tokens are stored hashed. Pairing codes are single-use and expire after 15 minutes.
- The admin uses a password with an HttpOnly, SameSite=Strict cookie. Admins have to log in again after a container restart.
- The container runs as `nobody:users` (99:100), not root.
- Uploads are limited to jpg/png/gif/webp/mp4/webm, up to 500 MB. SVG is blocked because it can carry scripts.
- Tile config is sent to the screens. Keep API secrets in container environment variables, read by the widget's `fetch`.

## Adding a widget

1. `server/widgets.py`: add an entry to `WIDGETS` with a label and a `schema`. If it needs server-side data, also give it an async `fetch(config)` and a `ttl`. The admin form is built from the schema automatically.
2. `server/static/player.js`: add a renderer to `R`. It receives `(box, config, ctx)`. Use `ctx.data(draw)` for server data; it handles caching and offline.

## Tests

```bash
pip install -r server/requirements.txt pytest && pytest -q tests
```

## Roadmap

- **Phase 2:** Jira (JQL counts and lists, using the API token in an env var), QuickSight (embed or snapshot), a generic KPI/JSON widget, time-based schedules, an urgent-message override, Entra ID sign-in, and a drag-and-drop layout editor.
- **Phase 3:** server-rendered mode for the Zero 2 W, a device agent (screenshots, remote reboot, HDMI-CEC on/off), monitoring alerts, and offline video caching.
