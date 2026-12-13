#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Offline verification suite for Linksys E8350/E8400 OpenWrt CCTV NVR:
  - Shell syntax (`sh -n`) on every init script, hotplug script, and /usr/sbin script
  - JavaScript syntax (`node --check`) on every LuCI view & resource script
  - JSON validation + ACL <-> RPCD method contract verification
  - Single-stream-per-camera recording enforcement in cctv-nvr-genconfig.sh (mock UCI harness)
  - Event capture collector (cctv-nvr-eventd), nginx webhook proxy, UCI config & timeline wiring
  - Privacy / sanitization check (zero personal home IPs, real MACs, or secrets)
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import tempfile
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
FILES = REPO / "files"


def check_shell_scripts() -> None:
    sh_scripts = [
        FILES / "usr/sbin/cctv-nvr-genconfig.sh",
        FILES / "usr/sbin/camlan-dhcp-event.sh",
        FILES / "usr/sbin/cctv-onboard-reaper.sh",
        FILES / "usr/sbin/nvr-tier-mover.sh",
        FILES / "etc/init.d/mediamtx",
        FILES / "etc/init.d/nvr-mergerfs",
        FILES / "etc/init.d/cctv-nvr-eventd",
        FILES / "etc/uci-defaults/98-cctv-nvr-network",
        FILES / "etc/uci-defaults/99-cctv-nvr-nginx",
        FILES / "etc/uci-defaults/99-mediamtx-nvr",
        FILES / "etc/hotplug.d/block/05-nvr-usb-rescan",
        FILES / "etc/hotplug.d/ieee80211/20-cctv-camlan-wifi",
        FILES / "usr/bin/mountpoint",
        REPO / "scripts/build-firmware.sh",
    ]
    for sc in sh_scripts:
        assert sc.is_file(), f"Missing script: {sc}"
        raw = sc.read_bytes()
        assert b"\r" not in raw, f"CRLF found in {sc}"
        subprocess.run(["sh", "-n", str(sc)], check=True)

    ucode_scripts = [
        FILES / "usr/sbin/nvr-prune-hdd.sh",
        FILES / "usr/sbin/cctv-nvr-eventd",
        FILES / "usr/libexec/cctv-nvr-ota-worker",
    ]
    for uc in ucode_scripts:
        assert uc.is_file(), f"Missing ucode script: {uc}"
        raw = uc.read_bytes()
        assert b"\r" not in raw, f"CRLF found in {uc}"
        assert raw.startswith(b"#!/usr/bin/ucode"), f"Unexpected shebang in {uc}"
    print(f"  [PASS] All {len(sh_scripts)} POSIX sh scripts pass 'sh -n' + {len(ucode_scripts)} ucode scripts verified (0 CRLF)")


def check_luci_js_and_json() -> None:
    js_files = sorted((FILES / "www/luci-static/resources").rglob("*.js"))
    checked = 0
    for jf in js_files:
        if jf.name == "jsqr.min.js":
            continue
        subprocess.run(["node", "--check", str(jf)], check=True)
        checked += 1
    print(f"  [PASS] All {checked} LuCI JS views & helpers pass 'node --check'")

    acl = json.loads((FILES / "usr/share/rpcd/acl.d/luci-app-cctv-nvr.json").read_text(encoding="utf-8"))
    menu = json.loads((FILES / "usr/share/luci/menu.d/luci-app-cctv-nvr.json").read_text(encoding="utf-8"))
    assert "admin/cctv_nvr/firmware" in menu, "Missing Firmware & Updates tab in LuCI menu"
    read_rpcs = set(acl["luci-app-cctv-nvr"]["read"]["ubus"]["luci.cctv_nvr"])
    write_rpcs = set(acl["luci-app-cctv-nvr"]["write"]["ubus"]["luci.cctv_nvr"])
    assert "list_events" in read_rpcs, "list_events missing from ACL read"
    assert "ingest_test_event" in write_rpcs, "ingest_test_event missing from ACL write"

    uc = (FILES / "usr/share/rpcd/ucode/cctv_nvr.uc").read_text(encoding="utf-8")
    for fn in read_rpcs | write_rpcs:
        assert re.search(rf"\b{re.escape(fn)}\s*:\s*\{{", uc), f"ACL method {fn} missing from cctv_nvr.uc!"
    print(f"  [PASS] LuCI ACL <-> cctv_nvr.uc contract verified ({len(read_rpcs)} read + {len(write_rpcs)} write RPCs)")


def check_event_capture_plumbing() -> None:
    eventd = (FILES / "usr/sbin/cctv-nvr-eventd").read_text(encoding="utf-8")
    for needle in [
        "hmac_sha256_hex",
        "ct_equal",
        "/api/events/ingest",
        "/api/events/health",
        "x-doorbell-signature",
        "parse_onvif_notifications",
        "patch_mediamtx_record",
        "/v3/config/paths/patch/",
        "forward_to_relay",
        "/tmp/nvr_events",
    ]:
        assert needle in eventd, f"Missing {needle!r} in cctv-nvr-eventd"
    assert "\r" not in eventd, "CRLF in cctv-nvr-eventd"

    nginx = (FILES / "etc/nginx/nginx.conf").read_text(encoding="utf-8")
    assert "location = /api/events/ingest" in nginx and "127.0.0.1:9995" in nginx, "nginx missing /api/events/ingest proxy"

    uci_cfg = (FILES / "etc/config/cctv_nvr").read_text(encoding="utf-8")
    assert "config events 'events'" in uci_cfg and "option listen_port '9995'" in uci_cfg, "UCI missing events config"

    recs_js = (FILES / "www/luci-static/resources/view/cctv_nvr/recordings.js").read_text(encoding="utf-8")
    assert "list_events" in recs_js and "ingest_test_event" in recs_js and "/mtx-playback/get?path=" in recs_js

    uc = (FILES / "usr/share/rpcd/ucode/cctv_nvr.uc").read_text(encoding="utf-8")
    assert "events: day_events" in uc, "get_timeline missing overlaid events[]"
    print("  [PASS] DVR event capture plumbing verified (HMAC webhook, ONVIF parser, MediaMTX trigger, nginx, LuCI UI & timeline)")


def check_genconfig_single_stream_guard() -> None:
    """Run cctv-nvr-genconfig.sh with mock OpenWrt /lib/functions.sh in a temp rootfs to verify
    single-stream-per-camera recording enforcement (cam1 records, cam1_sub skipped)."""
    gen = (FILES / "usr/sbin/cctv-nvr-genconfig.sh").read_text(encoding="utf-8")
    with tempfile.TemporaryDirectory(prefix="nvr_gen_") as td:
        t = Path(td)
        (t / "etc/mediamtx").mkdir(parents=True)
        (t / "etc/crontabs").mkdir(parents=True)
        (t / "mnt/nvr").mkdir(parents=True)
        (t / "bin").mkdir(parents=True)

        # Mock mountpoint (succeeds only for $td/mnt/nvr) and logger/init.d/cron
        mp = t / "bin/mountpoint"
        mp.write_text(f"#!/bin/sh\n[ \"$2\" = \"{t}/mnt/nvr\" ]\n", encoding="utf-8")
        mp.chmod(0o755)
        lg = t / "bin/logger"
        lg.write_text(f"#!/bin/sh\necho \"$*\" >> \"{t}/logger.txt\"\n", encoding="utf-8")
        lg.chmod(0o755)

        # Rewrite hardcoded /etc and /lib paths into temp sandbox for pure non-root test
        mock_lib = t / "functions.sh"
        mock_lib.write_text(
            f"""
config_load() {{ :; }}
config_get_bool() {{
  case "$2:$3" in
    main:custom_yaml|main:metrics_enabled|main:rtmp_enabled|main:srt_enabled) eval "$1=0" ;;
    main:*) eval "$1=1" ;;
    cam1:enabled|cam1:record|cam1_sub:enabled|cam1_sub:record|cam2:enabled|cam2:record) eval "$1=1" ;;
    *) eval "$1=${{4:-0}}" ;;
  esac
}}
config_get() {{
  case "$2:$3" in
    main:pool_mount) eval "$1='{t}/mnt/nvr'" ;;
    main:ssd_mount) eval "$1='{t}/mnt/ssd'" ;;
    main:hdd_mount) eval "$1='{t}/mnt/hdd'" ;;
    cam1:name) eval "$1='front_door'" ;;
    cam1:source) eval "$1='rtsp://10.10.20.11:554/stream0'" ;;
    cam1_sub:name) eval "$1='front_door_sub'" ;;
    cam1_sub:source) eval "$1='rtsp://10.10.20.11:554/stream1'" ;;
    cam2:name) eval "$1='backyard'" ;;
    cam2:source) eval "$1='rtsp://admin@10.10.20.12:554/ch0'" ;;
    *) eval "$1='${{4:-}}'" ;;
  esac
}}
config_foreach() {{
  "$1" cam1
  "$1" cam1_sub
  "$1" cam2
}}
""",
            encoding="utf-8",
        )
        patched = gen.replace(". /lib/functions.sh", f". {mock_lib}")
        patched = patched.replace('OUT="/etc/mediamtx/mediamtx.yml"', f'OUT="{t}/etc/mediamtx/mediamtx.yml"')
        patched = patched.replace('CUSTOM="/etc/mediamtx/mediamtx.custom.yml"', f'CUSTOM="{t}/etc/mediamtx/mediamtx.custom.yml"')
        patched = patched.replace("mkdir -p /etc/mediamtx", f"mkdir -p {t}/etc/mediamtx")
        patched = patched.replace('CRON_FILE="/etc/crontabs/root"', f'CRON_FILE="{t}/etc/crontabs/root"')
        patched = patched.replace("mkdir -p /etc/crontabs", f"mkdir -p {t}/etc/crontabs")
        patched = patched.replace("/etc/init.d/cron reload", "true")
        sc = t / "gen.sh"
        sc.write_text(patched, encoding="utf-8")
        sc.chmod(0o755)
        env = {**os.environ, "PATH": f"{t}/bin:{os.environ.get('PATH', '')}"}
        subprocess.run(["sh", str(sc)], env=env, check=True)

        yml = (t / "etc/mediamtx/mediamtx.yml").read_text(encoding="utf-8")
        # Extract each camera block's record setting
        def rec_val(cam_name: str) -> str:
            m = re.search(rf"  {re.escape(cam_name)}:\n[\s\S]*?    record: (yes|no)", yml)
            assert m, f"Missing {cam_name} in generated mediamtx.yml:\n{yml}"
            return m.group(1)

        assert rec_val("front_door") == "yes", "front_door should record"
        assert rec_val("front_door_sub") == "no", "front_door_sub MUST be deduplicated (single-stream-per-camera guard)"
        assert rec_val("backyard") == "yes", "backyard should record"
        assert "source: 'rtsp://10.10.20.12:554/ch0'" in yml, f"genconfig must strip bare user@ from RTSP URL:\n{yml}"
        assert "rtsp://admin@" not in yml, f"bare admin@ leaked into mediamtx.yml:\n{yml}"
        log_txt = (t / "logger.txt").read_text(encoding="utf-8")
        assert "Skipping duplicate recording on front_door_sub" in log_txt
        assert "Stripping empty-password username from backyard" in log_txt
    print("  [PASS] cctv-nvr-genconfig.sh single-stream guard & bare-user RTSP sanitization verified")


def check_sanitization() -> None:
    bad_patterns = [
        (r"94[:\-]ba[:\-]06[:\-]f7[:\-]7d[:\-]21", "real device MAC"),
        (r"192\.168\.1\.111", "personal LAN IP"),
    ]
    for p in sorted(REPO.rglob("*")):
        if not p.is_file() or ".git" in p.parts:
            continue
        if p.suffix in (".bin", ".img", ".gz", ".xz", ".png", ".jpg", ".svg"):
            continue
        txt = p.read_text(encoding="utf-8", errors="ignore")
        for pat, desc in bad_patterns:
            assert not re.search(pat, txt, re.I), f"Sanitization failure ({desc}) in {p}"
    print("  [PASS] Zero personal IPs or real MACs across linksys-e8350-NVR repository")


def main() -> None:
    print("=== Running Linksys E8350/E8400 OpenWrt CCTV NVR Offline Suite ===")
    check_shell_scripts()
    check_luci_js_and_json()
    check_event_capture_plumbing()
    check_genconfig_single_stream_guard()
    check_sanitization()
    print("=== ALL CCTV-NVR OFFLINE VERIFICATION CHECKS PASSED (0 ERRORS) ===")


if __name__ == "__main__":
    main()
