#!/bin/sh
set -e

. /lib/functions.sh

OUT="/etc/mediamtx/mediamtx.yml"
CUSTOM="/etc/mediamtx/mediamtx.custom.yml"
TMP="${OUT}.tmp"
mkdir -p /etc/mediamtx

config_load cctv_nvr

config_get_bool CUSTOM_YAML main custom_yaml 0
config_get LOG_LEVEL main log_level "info"
config_get_bool API_EN main api_enabled 1
config_get API_PORT main api_port "9997"
config_get_bool METRICS_EN main metrics_enabled 0
config_get METRICS_PORT main metrics_port "9998"
config_get_bool PB_EN main playback_enabled 1
config_get PLAYBACK_PORT main playback_port "9996"
config_get_bool RTSP_EN main rtsp_enabled 1
config_get RTSP_PORT main rtsp_port "554"
config_get_bool RTMP_EN main rtmp_enabled 0
config_get RTMP_PORT main rtmp_port "1935"
config_get_bool HLS_EN main hls_enabled 1
config_get HLS_PORT main hls_port "8888"
config_get HLS_VARIANT main hls_variant "lowLatency"
config_get_bool WEBRTC_EN main webrtc_enabled 1
config_get WEBRTC_PORT main webrtc_port "8889"
config_get WEBRTC_UDP_PORT main webrtc_udp_port "8189"
config_get_bool SRT_EN main srt_enabled 0
config_get SRT_PORT main srt_port "8890"
config_get SSD_MOUNT main ssd_mount "/mnt/ssd"
config_get HDD_MOUNT main hdd_mount "/mnt/hdd"
config_get POOL_MOUNT main pool_mount "/mnt/nvr"
config_get DEF_FORMAT main default_format "fmp4"
config_get DEF_SEGMENT main default_segment "10m"
config_get_bool TIER_ENABLED main tier_enabled 1
config_get_bool PRUNE_ENABLED main prune_enabled 1

yn() { [ "$1" = "1" ] && echo "yes" || echo "no"; }

# Sync cron jobs for tiering mover & HDD pruner
CRON_FILE="/etc/crontabs/root"
mkdir -p /etc/crontabs
touch "$CRON_FILE"
grep -v '# cctv-nvr-managed$' "$CRON_FILE" > "${CRON_FILE}.tmp" || true
if [ "$TIER_ENABLED" = "1" ]; then
	echo "*/30 * * * * /usr/sbin/nvr-tier-mover.sh # cctv-nvr-managed" >> "${CRON_FILE}.tmp"
fi
if [ "$PRUNE_ENABLED" = "1" ]; then
	echo "15 * * * * /usr/sbin/nvr-prune-hdd.sh # cctv-nvr-managed" >> "${CRON_FILE}.tmp"
fi
mv "${CRON_FILE}.tmp" "$CRON_FILE"
/etc/init.d/cron reload >/dev/null 2>&1 || true

# If user enabled Custom Raw YAML override and file exists, use it directly
if [ "$CUSTOM_YAML" -eq 1 ] && [ -s "$CUSTOM" ]; then
	cp "$CUSTOM" "$OUT"
	chmod 0644 "$OUT"
	exit 0
fi

# Ensure mergerfs pool is mounted if enabled and drives are attached
# nvr-mergerfs (START=92) mounts before mediamtx (START=95); never spawn mergerfs under procd_mediamtx.lock

SSD_READY=0; HDD_READY=0; POOL_READY=0
mountpoint -q "$SSD_MOUNT" 2>/dev/null && SSD_READY=1
mountpoint -q "$HDD_MOUNT" 2>/dev/null && HDD_READY=1
mountpoint -q "$POOL_MOUNT" 2>/dev/null && POOL_READY=1

[ "$SSD_READY" = "1" ] && mkdir -p "${SSD_MOUNT}/recordings" 2>/dev/null || true
[ "$HDD_READY" = "1" ] && mkdir -p "${HDD_MOUNT}/recordings" 2>/dev/null || true
[ "$POOL_READY" = "1" ] && mkdir -p "${POOL_MOUNT}/recordings" 2>/dev/null || true

DEF_REC_DIR="${POOL_MOUNT}/recordings"
if [ "$POOL_READY" = "1" ]; then
	DEF_REC_DIR="${POOL_MOUNT}/recordings"
elif [ "$SSD_READY" = "1" ]; then
	DEF_REC_DIR="${SSD_MOUNT}/recordings"
elif [ "$HDD_READY" = "1" ]; then
	DEF_REC_DIR="${HDD_MOUNT}/recordings"
fi

cat > "$TMP" <<YML
# Auto-generated from /etc/config/cctv_nvr by cctv-nvr-genconfig.sh
# Manage via LuCI -> CCTV NVR -> Cameras & Settings

logLevel: ${LOG_LEVEL}
logDestinations: [stdout]

api: $(yn "$API_EN")
apiAddress: 127.0.0.1:${API_PORT}

metrics: $(yn "$METRICS_EN")
metricsAddress: :${METRICS_PORT}

playback: $(yn "$PB_EN")
playbackAddress: :${PLAYBACK_PORT}
playbackAllowOrigins: ["*"]

rtsp: $(yn "$RTSP_EN")
rtspAddress: :${RTSP_PORT}
rtspTransports: [tcp, udp]

rtmp: $(yn "$RTMP_EN")
rtmpAddress: :${RTMP_PORT}

hls: $(yn "$HLS_EN")
hlsAddress: :${HLS_PORT}
hlsAllowOrigins: ["*"]
hlsVariant: ${HLS_VARIANT}
hlsSegmentCount: 7
hlsSegmentDuration: 1s

webrtc: $(yn "$WEBRTC_EN")
webrtcAddress: :${WEBRTC_PORT}
webrtcAllowOrigins: ["*"]
webrtcLocalUDPAddress: :${WEBRTC_UDP_PORT}

srt: $(yn "$SRT_EN")
srtAddress: :${SRT_PORT}

pathDefaults:
  sourceOnDemand: no
  record: no
  recordPath: '${DEF_REC_DIR}/%path/%Y-%m-%d_%H-%M-%S-%f'
  recordFormat: ${DEF_FORMAT}
  recordPartDuration: 1s
  recordSegmentDuration: ${DEF_SEGMENT}
  recordDeleteAfter: 0s

paths:
YML

# Enforce single-stream-per-camera recording: track canonical base names (stripping _sub/-sub)
REC_BASES=" "

emit_camera() {
	local sec="$1"
	local enabled name source transport record storage segment delete_after
	config_get_bool enabled "$sec" enabled 0
	[ "$enabled" -eq 1 ] || return 0

	config_get name "$sec" name "$sec"
	config_get source "$sec" source ""
	config_get transport "$sec" transport "tcp"
	config_get_bool record "$sec" record 0
	config_get storage "$sec" storage "pool"
	config_get segment "$sec" segment "$DEF_SEGMENT"
	config_get delete_after "$sec" delete_after "0s"

	name=$(printf '%s' "$name" | tr -cd 'A-Za-z0-9_/-')
	[ -n "$name" ] || return 0
	[ -n "$source" ] || return 0

	local base_name
	base_name=$(printf '%s' "$name" | tr 'A-Z' 'a-z' | sed -E 's/[_-]sub$//')

	local rec_flag="no"
	local rec_dir="${POOL_MOUNT}/recordings"

	if [ "$record" -eq 1 ]; then
		case "$REC_BASES" in
			*" ${base_name} "*)
				logger -t cctv-nvr "WARNING: Skipping duplicate recording on $name (camera '$base_name' already records another stream; only one stream per camera allowed)"
				rec_flag="no"
				;;
			*)
				case "$storage" in
					pool)
						if [ "$POOL_READY" = "1" ]; then
							rec_dir="${POOL_MOUNT}/recordings"; rec_flag="yes"
						elif [ "$SSD_READY" = "1" ]; then
							rec_dir="${SSD_MOUNT}/recordings"; rec_flag="yes"
						elif [ "$HDD_READY" = "1" ]; then
							rec_dir="${HDD_MOUNT}/recordings"; rec_flag="yes"
						fi
						;;
					ssd)
						if [ "$SSD_READY" = "1" ]; then
							rec_dir="${SSD_MOUNT}/recordings"; rec_flag="yes"
						elif [ "$HDD_READY" = "1" ]; then
							rec_dir="${HDD_MOUNT}/recordings"; rec_flag="yes"
						fi
						;;
					hdd)
						if [ "$HDD_READY" = "1" ]; then
							rec_dir="${HDD_MOUNT}/recordings"; rec_flag="yes"
						fi
						;;
				esac
				if [ "$rec_flag" = "yes" ]; then
					REC_BASES="${REC_BASES}${base_name} "
				else
					logger -t cctv-nvr "WARNING: Camera $name recording paused (no external storage mounted; protecting internal NAND flash)"
				fi
				;;
		esac
	fi

	local esc_source
	esc_source=$(printf '%s' "$source" | sed "s/'/''/g")

	cat >> "$TMP" <<CAM
  ${name}:
    source: '${esc_source}'
    rtspTransport: ${transport}
    record: ${rec_flag}
    recordPath: '${rec_dir}/%path/%Y-%m-%d_%H-%M-%S-%f'
    recordSegmentDuration: ${segment}
    recordDeleteAfter: ${delete_after}
CAM
}

config_foreach emit_camera camera

cat >> "$TMP" <<'TAIL'
  all_others:
TAIL

mv "$TMP" "$OUT"
chmod 0644 "$OUT"
