#!/bin/sh
# Invoked by dnsmasq: $1=add|old|del  $2=MAC  $3=IP  $4=hostname
ACTION="$1"
MAC=$(printf '%s' "$2" | tr 'A-F' 'a-f')
IP="$3"
HOST="${4:-}"

# Only track isolated Camera LAN subnet 10.10.20.x
case "$IP" in
	10.10.20.*) ;;
	*) exit 0 ;;
esac

DIR="/tmp/camlan_new"
mkdir -p "$DIR" 2>/dev/null || true
chmod 0777 "$DIR" 2>/dev/null || true
KEY=$(printf '%s' "$MAC" | tr -cd '0-9a-f')
[ -n "$KEY" ] || exit 0
FILE="${DIR}/${KEY}.txt"

if [ "$ACTION" = "del" ]; then
	rm -f "$FILE" 2>/dev/null || true
	exit 0
fi

# Ignore if MAC already has a static DHCP host entry or IP is already in cctv_nv
if uci -q show dhcp 2>/dev/null | grep -iq "$MAC"; then
	rm -f "$FILE" 2>/dev/null || true
	exit 0
fi
if uci -q show cctv_nvr 2>/dev/null | grep -Fq "$IP"; then
	rm -f "$FILE" 2>/dev/null || true
	exit 0
fi

# Record unseen device for LuCI "New Camera Detected" banne
if [ ! -f "$FILE" ]; then
	NOW=$(date +%s)
	printf '%s|%s|%s|%s\n' "$MAC" "$IP" "$HOST" "$NOW" > "$FILE" 2>/dev/null || true
fi
exit 0
