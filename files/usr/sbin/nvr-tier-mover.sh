#!/bin/sh
# Moves closed video segments (>MIN_AGE_MIN) from SSD cache to sleeping HDD archive.
SSD_MOUNT=$(uci -q get cctv_nvr.main.ssd_mount || echo /mnt/ssd)
HDD_MOUNT=$(uci -q get cctv_nvr.main.hdd_mount || echo /mnt/hdd)
THRESHOLD="${THRESHOLD:-$(uci -q get cctv_nvr.main.tier_threshold || echo 80)}"
MIN_AGE_MIN="${MIN_AGE_MIN:-$(uci -q get cctv_nvr.main.tier_min_age || echo 15)}"
FORCE="${FORCE:-0}"

SSD_DIR="${SSD_MOUNT}/recordings"
HDD_DIR="${HDD_MOUNT}/recordings"
LOCKFILE="/var/run/nvr-tier-mover.lock"

if ! mountpoint -q "$SSD_MOUNT" 2>/dev/null; then
	echo "SSD mountpoint $SSD_MOUNT is not mounted."
	exit 1
fi
if ! mountpoint -q "$HDD_MOUNT" 2>/dev/null; then
	echo "HDD mountpoint $HDD_MOUNT is not mounted."
	exit 1
fi
mkdir -p "$SSD_DIR" "$HDD_DIR"

if [ -f "$LOCKFILE" ] && kill -0 "$(cat "$LOCKFILE" 2>/dev/null)" 2>/dev/null; then
	echo "Mover already running."
	exit 0
fi
echo $$ > "$LOCKFILE"
trap 'rm -f "$LOCKFILE"' EXIT INT TERM

USED=$(df -P "$SSD_MOUNT" | awk 'NR==2 {gsub("%",""); print $5}')
[ -n "$USED" ] || exit 1
if [ "$FORCE" != "1" ] && [ "$USED" -lt "$THRESHOLD" ]; then
	echo "SSD usage ${USED}% is below threshold ${THRESHOLD}%; skipping move."
	exit 0
fi

logger -t nvr-tier-mover "SSD at ${USED}% (threshold ${THRESHOLD}%, force=${FORCE}), moving closed files >${MIN_AGE_MIN}m to $HDD_DIR"
cd "$SSD_DIR" || exit 1
COUNT=0
find . -type f -mmin +"$MIN_AGE_MIN" | sed 's|^\./||' > /tmp/nvr_move_list.$$
if [ -s /tmp/nvr_move_list.$$ ]; then
	COUNT=$(wc -l < /tmp/nvr_move_list.$$)
	rsync -a --files-from=/tmp/nvr_move_list.$$ --remove-source-files ./ "$HDD_DIR/"
fi
rm -f /tmp/nvr_move_list.$$
find "$SSD_DIR" -depth -mindepth 1 -type d -exec rmdir {} + 2>/dev/null || true
sync
logger -t nvr-tier-mover "Tiering move complete (${COUNT} files moved)"
echo "Moved ${COUNT} closed recording files from ${SSD_DIR} to ${HDD_DIR}."
