#!/usr/bin/env bash
# SwipBox signage player setup for Raspberry Pi OS Lite (64-bit).
# Usage:  sudo ./setup.sh http://<unraid-ip>:8080 [1|2]
#   second argument = number of screens on this Pi (2 = both HDMI ports on a Pi 5)
set -euo pipefail

SERVER="${1:?Usage: sudo ./setup.sh http://server:8080 [1|2]}"
SCREENS="${2:-1}"
[[ "$SCREENS" =~ ^[12]$ ]] || { echo "screens must be 1 or 2"; exit 1; }
[[ $EUID -eq 0 ]] || { echo "run with sudo"; exit 1; }
HERE="$(cd "$(dirname "$0")" && pwd)"

apt-get update
apt-get install -y --no-install-recommends \
  xserver-xorg xserver-xorg-legacy x11-xserver-utils xinit unclutter fonts-noto-color-emoji fonts-dejavu
apt-get install -y --no-install-recommends chromium || apt-get install -y --no-install-recommends chromium-browser

id signage &>/dev/null || useradd -m -s /bin/bash -G video,input,tty,audio signage
getent group render >/dev/null && usermod -aG render signage

# let the service user start X
printf 'allowed_users=anybody\nneeds_root_rights=yes\n' > /etc/X11/Xwrapper.config

printf 'SERVER=%s\nSCREENS=%s\n' "$SERVER" "$SCREENS" > /etc/signage.conf
install -m 755 "$HERE/start-kiosk.sh" /usr/local/bin/signage-kiosk

cat > /etc/systemd/system/signage.service <<'EOF'
[Unit]
Description=SwipBox signage kiosk
After=network-online.target systemd-user-sessions.service
Wants=network-online.target

[Service]
User=signage
PAMName=login
TTYPath=/dev/tty1
StandardInput=tty
StandardOutput=journal
ExecStart=/usr/bin/xinit /usr/local/bin/signage-kiosk -- :0 vt1 -nocursor -s 0 -dpms -nolisten tcp
Restart=always
RestartSec=5

[Install]
WantedBy=graphical.target
EOF

systemctl disable getty@tty1.service || true
systemctl enable signage.service
systemctl set-default graphical.target

# nightly reboot clears any browser memory creep on 24/7 screens
echo '30 4 * * * root /sbin/shutdown -r now' > /etc/cron.d/signage-reboot

echo
echo "Done. Reboot now: sudo reboot"
echo "Each screen will show a pairing code. Pair them in the admin, THEN make the SD card read-only:"
echo "  sudo raspi-config nonint do_overlayfs 0 && sudo reboot"
