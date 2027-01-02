#!/usr/bin/env bash
# Dealer photos straight from the disk (see nginx-dealer-photos.conf), for peerlessautosales1.com and happymotors1.com.
#   bash deploy/nginx-dealer-photos.sh on     switch it on
#   bash deploy/nginx-dealer-photos.sh off    back to how it was
# Nginx's settings are tested before they are used; when the test fails everything is put back and the sites keep running.
set -euo pipefail

DOMAINS="peerlessautosales1.com happymotors1.com"
ETC="${NGINX_ETC:-/etc/nginx}"
UPLOADS="/var/www/dealer-platform/backend/uploads"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SNIPPET="$ETC/snippets/dealer-photos.conf"
MAP="$ETC/conf.d/dealer-photos-map.conf"
LINE="include $SNIPPET;"
MODE="${1:-}"
[ "$MODE" = on ] || [ "$MODE" = off ] || { echo "Use: bash deploy/nginx-dealer-photos.sh on|off"; exit 1; }

# the real settings files of the two websites (sites-enabled holds links)
FILES=()
for f in "$ETC"/sites-enabled/* "$ETC"/conf.d/*.conf; do
  [ -f "$f" ] || continue
  real="$(readlink -f "$f")"
  for d in $DOMAINS; do
    if grep -Eq "^[[:space:]]*server_name[^;]*[[:space:]]${d//./\\.}([[:space:]]|;)" "$real"; then
      case " ${FILES[*]:-} " in *" $real "*) ;; *) FILES+=("$real") ;; esac
    fi
  done
done
[ "${#FILES[@]}" -gt 0 ] || { echo "No Nginx settings found for: $DOMAINS. Nothing was changed."; exit 1; }

if [ "$MODE" = on ]; then
  # Nginx must be able to read the photos
  one="$(find "$UPLOADS" -type f -name '*.jp*g' -not -path '*/.thumbs/*' -print -quit 2>/dev/null || true)"
  user="$(awk '$1=="user"{gsub(";","",$2);print $2;exit}' "$ETC/nginx.conf" 2>/dev/null)"; user="${user:-www-data}"
  if [ -z "$one" ] || ! su -s /bin/sh "$user" -c "test -r '$one'"; then
    echo "Nginx ($user) cannot read the photos in $UPLOADS. Nothing was changed."; exit 1
  fi
fi

BACKUP="$(mktemp -d)"
if [ -f "$SNIPPET" ]; then cp -p "$SNIPPET" "$BACKUP/snippet"; fi
if [ -f "$MAP" ]; then cp -p "$MAP" "$BACKUP/map"; fi
for i in "${!FILES[@]}"; do cp -p "${FILES[$i]}" "$BACKUP/$i"; done
undo() {
  for i in "${!FILES[@]}"; do cp -p "$BACKUP/$i" "${FILES[$i]}"; done
  if [ -f "$BACKUP/snippet" ]; then cp -p "$BACKUP/snippet" "$SNIPPET"; else rm -f "$SNIPPET"; fi
  if [ -f "$BACKUP/map" ]; then cp -p "$BACKUP/map" "$MAP"; else rm -f "$MAP"; fi
}
trap 'undo; echo "Something failed: the old settings are back."; exit 1' ERR

for f in "${FILES[@]}"; do sed -i "\#include $SNIPPET;#d" "$f"; done
if [ "$MODE" = on ]; then
  mkdir -p "$ETC/snippets"
  tr -d '\r' < "$HERE/nginx-dealer-photos.conf" > "$SNIPPET"
  # ?w=600 → /.thumbs/600 (the sizes of backend/src/media/thumbs.ts)
  printf 'map $arg_w $dealer_thumb {\n    default "";\n    ~^(?<dealer_w>320|480|600|900|1200)$ /.thumbs/$dealer_w;\n}\n' > "$MAP"
  for f in "${FILES[@]}"; do
    for d in $DOMAINS; do
      # once per server block, right after its server_name line
      sed -i -E "/^[[:space:]]*server_name[^;]*[[:space:]]${d//./\\.}([[:space:]][^;]*)?;/{n;\#include $SNIPPET;#!{s#^#    $LINE\n#}}" "$f"
    done
  done
else
  rm -f "$SNIPPET" "$MAP"
fi

nginx -t -c "$ETC/nginx.conf"
if [ -z "${NGINX_ETC:-}" ]; then systemctl reload nginx; fi
trap - ERR
echo "Done: photos from the disk are $MODE. Changed: ${FILES[*]}"
