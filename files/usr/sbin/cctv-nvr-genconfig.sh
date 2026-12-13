#!/bin/sh
set -e
umask 077

. /lib/functions.sh

OUT="/etc/mediamtx/mediamtx.yml"
CUSTOM="/etc/mediamtx/mediamtx.custom.yml"
TMP="${OUT}.tmp.$$"
mkdir -p /etc/mediamtx
[ -f /etc/config/cctv_nvr ] && chmod 0600 /etc/config/cctv_nvr 2>/dev/null || true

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
safe_port() {
	case "$1" in
		''|*[!0-9]*) echo "$2" ;;
		*) if [ "$1" -ge 1 ] && [ "$1" -le 65535 ]; then echo "$1"; else echo "$2"; fi ;;
	esac
}
safe_dur() {
	if printf '%s' "$1" | grep -qE '^[0-9]+(ms|s|m|h|d)$'; then echo "$1"; else echo "$2"; fi
}

case "$LOG_LEVEL" in error|warn|info|debug) ;; *) LOG_LEVEL="info" ;; esac
case "$HLS_VARIANT" in lowLatency|fmp4|mpegts) ;; *) HLS_VARIANT="lowLatency" ;; esac
case "$DEF_FORMAT" in fmp4|mpegts) ;; *) DEF_FORMAT="fmp4" ;; esac
DEF_SEGMENT=$(safe_dur "$DEF_SEGMENT" "10m")
API_PORT=$(safe_port "$API_PORT" "9997")
METRICS_PORT=$(safe_port "$METRICS_PORT" "9998")
PLAYBACK_PORT=$(safe_port "$PLAYBACK_PORT" "9996")
RTSP_PORT=$(safe_port "$RTSP_PORT" "554")
RTMP_PORT=$(safe_port "$RTMP_PORT" "1935")
HLS_PORT=$(safe_port "$HLS_PORT" "8888")
WEBRTC_PORT=$(safe_port "$WEBRTC_PORT" "8889")
WEBRTC_UDP_PORT=$(safe_port "$WEBRTC_UDP_PORT" "8189")
SRT_PORT=$(safe_port "$SRT_PORT" "8890")

# Sync cron jobs for tiering mover & HDD pruner
CRON_FILE="/etc/crontabs/root"
mkdir -p /etc/crontabs
touch "$CRON_FILE"
grep -v '# cctv-nvr-managed$' "$CRON_FILE" > "${CRON_FILE}.tmp.$$" || true
if [ "$TIER_ENABLED" = "1" ]; then
	echo "*/30 * * * * /usr/sbin/nvr-tier-mover.sh # cctv-nvr-managed" >> "${CRON_FILE}.tmp.$$"
fi
if [ "$PRUNE_ENABLED" = "1" ]; then
	echo "15 * * * * /usr/sbin/nvr-prune-hdd.sh # cctv-nvr-managed" >> "${CRON_FILE}.tmp.$$"
fi
mv "${CRON_FILE}.tmp.$$" "$CRON_FILE"
/etc/init.d/cron reload >/dev/null 2>&1 || true

# If user enabled Custom Raw YAML override and file exists, use it directly
if [ "$CUSTOM_YAML" -eq 1 ] && [ -s "$CUSTOM" ]; then
	cp "$CUSTOM" "$OUT"
	chmod 0600 "$OUT"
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

moq: no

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
	local enabled name source transport record record_mode storage segment delete_after
	config_get_bool enabled "$sec" enabled 0
	[ "$enabled" -eq 1 ] || return 0

	config_get name "$sec" name "$sec"
	config_get source "$sec" source ""
	config_get transport "$sec" transport "tcp"
	config_get_bool record "$sec" record 0
	config_get record_mode "$sec" record_mode "continuous"
	config_get storage "$sec" storage "pool"
	config_get segment "$sec" segment "$DEF_SEGMENT"
	config_get delete_after "$sec" delete_after "0s"

	name=$(printf '%s' "$name" | tr -cd 'A-Za-z0-9_/-')
	source=$(printf '%s' "$source" | tr -d '\r\n')
	[ -n "$name" ] || return 0
	[ -n "$source" ] || return 0

	case "$transport" in tcp|udp|automatic) ;; *) transport="tcp" ;; esac
	segment=$(safe_dur "$segment" "$DEF_SEGMENT")
	delete_after=$(safe_dur "$delete_after" "0s")

	local base_name
	base_name=$(printf '%s' "$name" | tr 'A-Z' 'a-z' | sed -E 's/[_-]sub$//')

	local rec_flag="no"
	local rec_dir="${DEF_REC_DIR}"
	local tier_ok=0

	case "$storage" in
		pool)
			if [ "$POOL_READY" = "1" ]; then
				rec_dir="${POOL_MOUNT}/recordings"; tier_ok=1
			elif [ "$SSD_READY" = "1" ]; then
				rec_dir="${SSD_MOUNT}/recordings"; tier_ok=1
			elif [ "$HDD_READY" = "1" ]; then
				rec_dir="${HDD_MOUNT}/recordings"; tier_ok=1
			fi
			;;
		ssd)
			if [ "$SSD_READY" = "1" ]; then
				rec_dir="${SSD_MOUNT}/recordings"; tier_ok=1
			elif [ "$HDD_READY" = "1" ]; then
				rec_dir="${HDD_MOUNT}/recordings"; tier_ok=1
			fi
			;;
		hdd)
			if [ "$HDD_READY" = "1" ]; then
				rec_dir="${HDD_MOUNT}/recordings"; tier_ok=1
			fi
			;;
	esac

	if [ "$record" -eq 1 ]; then
		if [ "$record_mode" = "event" ]; then
			# Event-triggered mode: keep YAML record=no; cctv-nvr-eventd toggles PATCH record=true on events
			rec_flag="no"
		else
			case "$REC_BASES" in
				*" ${base_name} "*)
					logger -t cctv-nvr "WARNING: Skipping duplicate recording on $name (camera '$base_name' already records another stream; only one stream per camera allowed)"
					rec_flag="no"
					;;
				*)
					if [ "$tier_ok" -eq 1 ]; then
						rec_flag="yes"
						REC_BASES="${REC_BASES}${base_name} "
					else
						logger -t cctv-nvr "WARNING: Camera $name recording paused (no external storage mounted; protecting internal NAND flash)"
					fi
					;;
			esac
		fi
	fi

	# Guard MediaMTX v1.21+ against bare-username (rtsp://user@host), empty-password (rtsp://user:@host),
	# or empty-username (rtsp://:pass@host) RTSP URLs, which cause a fatal startup error.
	case "$source" in
		rtsp://*@*|rtsps://*@*)
			local _scheme _rest _uinfo _hostpart _cred _u _p
			_scheme="${source%%://*}"
			_rest="${source#*://}"
			_uinfo="${_rest%%/*}"
			if [ "${_uinfo#*@}" != "$_uinfo" ]; then
				_cred="${_uinfo%@*}"
				_hostpart="${_rest#*@}"
				if [ "${_cred#*:}" = "$_cred" ]; then
					logger -t cctv-nvr "WARNING: Stripping empty-password username from $name RTSP source (MediaMTX requires either no user or user:pass)"
					source="${_scheme}://${_hostpart}"
				else
					_u="${_cred%%:*}"
					_p="${_cred#*:}"
					if [ -z "$_u" ] || [ -z "$_p" ]; then
						logger -t cctv-nvr "WARNING: Stripping empty-password username from $name RTSP source (MediaMTX requires either no user or user:pass)"
						source="${_scheme}://${_hostpart}"
					fi
				fi
			fi
			;;
	esac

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
chmod 0600 "$OUT"
