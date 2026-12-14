#!/usr/bin/env bash
# Runs inside X (started by signage.service). One Chromium window per screen.
. /etc/signage.conf

xset s off; xset s noblank; xset -dpms

# All screens are Full HD: force 1080p and place screen 2 to the right of screen 1
mapfile -t OUTS < <(xrandr --query | awk '/ connected/{print $1}')
if [[ "$SCREENS" == 2 && ${#OUTS[@]} -ge 2 ]]; then
  xrandr --output "${OUTS[0]}" --mode 1920x1080 --pos 0x0 --output "${OUTS[1]}" --mode 1920x1080 --pos 1920x0
elif [[ ${#OUTS[@]} -ge 1 ]]; then
  xrandr --output "${OUTS[0]}" --mode 1920x1080 --pos 0x0
fi

unclutter -idle 0.5 -root &
CHROME="$(command -v chromium || command -v chromium-browser)"

run() {  # $1 = slot, $2 = x offset
  while true; do
    # No window manager: Chromium uses exactly this position/size, so each window lands on its own screen.
    "$CHROME" --kiosk --noerrdialogs --disable-infobars --no-first-run \
      --disable-session-crashed-bubble --disable-features=Translate,MediaRouter \
      --autoplay-policy=no-user-gesture-required --check-for-update-interval=31536000 \
      --password-store=basic --user-data-dir="$HOME/.signage-$1" \
      --window-position="$2,0" --window-size=1920,1080 \
      --unsafely-treat-insecure-origin-as-secure="$SERVER" \
      "$SERVER/player?slot=$1"
    sleep 3  # Chromium crashed or was closed: start it again
  done
}

run 1 0 &
if [[ "$SCREENS" == 2 ]]; then run 2 1920 & fi
wait
