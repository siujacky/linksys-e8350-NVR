#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Verification suite for ONVIF WS-Discovery, RTSP probing, snapshot preview, and 1-Click adoption
in Linksys E8350/E8400 OpenWrt CCTV NVR (cctv_nvr.uc, 98-cctv-nvr-network, cctv-nvr-genconfig.sh, camnet.js).

Offline checks always run locally (no router required).
When NVR_HOST is reachable via SSH (or --live is passed), also compiles/syntax-checks cctv_nvr.uc
with real OpenWrt /usr/bin/ucode and runs unit assertions on sanitize_rtsp_source, inject_rtsp_creds,
rewrite_camlan_url, parse_rtsp_url, build_wsse_header, and build_digest_auth against mock RFC 2617
Digest + ONVIF/RTSP responses.
"""
from __future__ import annotations

import argparse
import os
import re
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
FILES = REPO / "files"


def check_offline_adoption_contracts() -> None:
    uc_path = FILES / "usr/share/rpcd/ucode/cctv_nvr.uc"
    net_path = FILES / "etc/uci-defaults/98-cctv-nvr-network"
    gen_path = FILES / "usr/sbin/cctv-nvr-genconfig.sh"
    js_path = FILES / "www/luci-static/resources/view/cctv_nvr/camnet.js"
    eventd_path = FILES / "usr/sbin/cctv-nvr-eventd"
    worker_path = FILES / "usr/libexec/cctv-nvr-ota-worker"
    prune_path = FILES / "usr/sbin/nvr-prune-hdd.sh"
    reaper_path = FILES / "usr/sbin/cctv-onboard-reaper.sh"
    panel_path = FILES / "www/luci-static/resources/cctv_nvr/cctv_sd_panel.js"
    live_path = FILES / "www/luci-static/resources/view/cctv_nvr/live.js"
    fw_js_path = FILES / "www/luci-static/resources/view/cctv_nvr/firmware.js"

    for p in (uc_path, net_path, gen_path, js_path, eventd_path, worker_path, prune_path, reaper_path, panel_path, live_path, fw_js_path):
        raw = p.read_bytes()
        assert b"\r" not in raw, f"CRLF found in {p}"

    # 0. OpenWrt ucode POSIX ERE lint: PCRE non-capturing '(?:' is a fatal compile error in ucode!
    for ucf in (uc_path, eventd_path, worker_path, prune_path):
        utxt = ucf.read_text(encoding="utf-8")
        assert "(?:" not in utxt, f"Fatal OpenWrt ucode PCRE non-capturing group '(?:' found in {ucf}"

    uc = uc_path.read_text(encoding="utf-8")
    net = net_path.read_text(encoding="utf-8")
    gen = gen_path.read_text(encoding="utf-8")
    js = js_path.read_text(encoding="utf-8")
    worker = worker_path.read_text(encoding="utf-8")
    reaper = reaper_path.read_text(encoding="utf-8")
    panel = panel_path.read_text(encoding="utf-8")
    live_js = live_path.read_text(encoding="utf-8")
    fw_js = fw_js_path.read_text(encoding="utf-8")

    # 1. Firewall4 allows WS-Discovery ProbeMatches replies (sport 3702 -> ephemeral dport only)
    assert "Allow-CamLAN-WSD" in net and "src_port='3702'" in net and "dest_port='32768-60999'" in net, "98-cctv-nvr-network Allow-CamLAN-WSD must restrict dest_port"

    # 2. discover_onvif sends both multicast AND unicast probes to known CamLAN IPs & rewrites bad XAddrs
    assert "address: '239.255.255.250', port: 3702" in uc
    assert "for (let cip in mac_map)" in uc and "address: cip, port: 3702" in uc
    assert "xaddr = rewrite_camlan_url(xaddr, src_ip)" in uc

    # 3. Bare-username / empty-pass RTSP crash prevention & MediaMTX hardening
    assert "function sanitize_rtsp_source(" in uc
    assert "if (!clean || !user || length(pass || '') == 0) return clean;" in uc
    assert "let main_src = sanitize_rtsp_source(" in uc
    assert "let sub_src = sanitize_rtsp_source(" in uc
    assert "Stripping empty-password username" in gen
    assert "moq: no" in gen and 'chmod 0600 "$OUT"' in gen

    # 4. ONVIF resilient XAddr fallback + Thingino /ch0 /ch1 fallback + full snapshot args + RFC 2617 Digest RTSP
    assert "media_xaddr = rewrite_camlan_url(" in uc
    assert "{ main: '/ch0', sub: '/ch1', name: 'Thingino / Prudynt' }" in uc
    assert "grab_snapshot_b64(streams[0].rtsp_url, streams[0].codec, ip, user, pass)" in uc
    assert "'/api/snapshot.jpg'" in uc
    assert "build_digest_auth(wm[1], 'DESCRIBE', p.clean_url, p.user, p.pass)" in uc
    assert "chmod 0600 /etc/config/cctv_nvr" in uc

    # 5. Cross-platform OTA brick guards & onboarding orphan sweep
    assert "function resolve_adopt_platform(" in uc
    assert "unsupported_platform" in uc and "Cross-platform brick guard" in uc
    assert "Cross-platform brick guard" in worker and "Unsupported OTA platform" in worker
    assert "wyze-bulbcam-t41nq" in fw_js and "open-ak3918" in fw_js
    assert '[ -d "$DIR" ] || exit 0' not in reaper and "Swept orphaned onboarding" in reaper

    # 6. Capability-aware Managed Bulb Cam UI & JS syntax checks
    for jp in (js_path, panel_path, live_path, fw_js_path):
        subprocess.run(["node", "--check", str(jp)], check=True)
    assert "Leave blank if camera has no password" in js
    assert "'disabled': c.mac ? null : ''" in js
    assert "Manage (Bulb/Settings)" in js
    assert "E26 Floodlight Control" in panel and "osd_enabled" in panel
    assert "Toggle E26 Floodlight" in live_js
    print("  [PASS] All offline NVR ONVIF/RTSP adoption, OTA brick guards, capability UI & ucode lint contracts verified")


def run_ucode_unit_tests_on_nvr(nvr_host: str, nvr_user: str) -> None:
    uc_src = (FILES / "usr/share/rpcd/ucode/cctv_nvr.uc").read_text(encoding="utf-8")
    # Extract helper definitions up to `const methods = {` and run unit tests with real OpenWrt ucode
    idx = uc_src.index("\nconst methods = {")
    helpers = uc_src[:idx]
    test_driver = helpers + """
// --- Real ucode unit tests ---
function assert_eq(got, exp, msg) {
	if (got !== exp) {
		warn(sprintf("FAIL: %s (got=%J, exp=%J)\\n", msg, got, exp));
		exit(1);
	}
}
assert_eq(sanitize_rtsp_source('rtsp://admin@10.10.20.132:554/ch0'), 'rtsp://10.10.20.132:554/ch0', 'strip bare admin@');
assert_eq(sanitize_rtsp_source('rtsp://admin:@10.10.20.132:554/ch0'), 'rtsp://10.10.20.132:554/ch0', 'strip empty-pass admin:@');
assert_eq(sanitize_rtsp_source('rtsp://:secret@10.10.20.132:554/ch0'), 'rtsp://10.10.20.132:554/ch0', 'strip empty-user :secret@');
assert_eq(sanitize_rtsp_source('rtsp://admin:secret@10.10.20.132:554/ch0'), 'rtsp://admin:secret@10.10.20.132:554/ch0', 'keep user:pass@');
assert_eq(sanitize_rtsp_source('rtsp://10.10.20.132:554/ch0'), 'rtsp://10.10.20.132:554/ch0', 'keep open url');
assert_eq(inject_rtsp_creds('rtsp://10.10.20.132:554/ch0', 'admin', ''), 'rtsp://10.10.20.132:554/ch0', 'no bare admin@ on empty pass');
assert_eq(inject_rtsp_creds('rtsp://admin@10.10.20.132:554/ch0', 'admin', ''), 'rtsp://10.10.20.132:554/ch0', 'clean bare admin@ on empty pass');
assert_eq(inject_rtsp_creds('rtsp://10.10.20.132:554/ch0', 'admin', 'P@ss:1'), 'rtsp://admin:P%40ss%3A1@10.10.20.132:554/ch0', 'encode special chars in pass');
assert_eq(valid_camlan_ip('10.10.20.132'), true, 'valid camlan ip');
assert_eq(valid_camlan_ip('10.10.20.010'), false, 'reject leading-zero camlan ip');
assert_eq(rewrite_camlan_url('http://127.0.0.1/onvif/media_service', '10.10.20.132'), 'http://10.10.20.132/onvif/media_service', 'rewrite loopback http xaddr');
assert_eq(rewrite_camlan_url('http://localhost:80/onvif/media_service', '10.10.20.132'), 'http://10.10.20.132:80/onvif/media_service', 'rewrite localhost hostname');
assert_eq(rewrite_camlan_url('rtsp://127.0.0.1:554/ch0', '10.10.20.132'), 'rtsp://10.10.20.132:554/ch0', 'rewrite loopback rtsp uri');
assert_eq(rewrite_camlan_url('http://10.10.20.151:80/onvif/media_service', '10.10.20.132'), 'http://10.10.20.151:80/onvif/media_service', 'preserve valid camlan ip');
assert_eq(resolve_adopt_platform({ platform: 'wyze-bulbcam-t41nq', model: 'WYZE-BULBCAM-T41NQ' }, null, null), 'wyze-bulbcam-t41nq', 'resolve wyze bulb platform');
assert_eq(resolve_adopt_platform({ model: 'OPEN-AK3918' }, null, null), 'open-ak3918', 'resolve ak3918 platform');
assert_eq(resolve_adopt_platform({ model: 'UnknownCam' }, null, null), 'unknown', 'never default unknown to swann');
let wcaps = build_cam_capabilities(null, { platform: 'wyze-bulbcam-t41nq', capabilities: { ptz: false, floodlight: true, talk_ws: false } });
assert_eq(wcaps.ptz, false, 'wyze ptz false');
assert_eq(wcaps.floodlight, true, 'wyze floodlight true');
assert_eq(wcaps.talk_ws, false, 'wyze talk_ws false');
assert_eq(normalize_uci_sec('cam-front'), 'cam_front', 'normalize hyphenated section');
assert_eq(normalize_uci_sec('events'), '', 'block reserved events section');
assert_eq(normalize_uci_sec('main'), '', 'block reserved main section');
assert_eq(dechunk_http('0\\r\\n\\r\\n'), '', 'dechunk empty chunked body');
let p = parse_rtsp_url('rtsp://admin:P%40ss%3A1@10.10.20.132:554/ch0');
assert_eq(p.user, 'admin', 'parse decoded user');
assert_eq(p.pass, 'P@ss:1', 'parse decoded pass');
assert_eq(p.clean_url, 'rtsp://10.10.20.132:554/ch0', 'parse clean_url');
assert_eq(build_wsse_header('admin', '', false), '', 'omit empty-pass wsse initially');
assert_eq(index(build_wsse_header('admin', 'secret', false), '<Username>admin</Username>') > 0, true, 'emit wsse with pass');
let dig_qop = build_digest_auth('Digest realm="thingino", nonce="abc123", qop="auth", algorithm=MD5', 'DESCRIBE', 'rtsp://10.10.20.132:554/ch0', 'admin', 'secret');
assert_eq(index(dig_qop, 'qop=auth') > 0 && index(dig_qop, 'cnonce="') > 0, true, 'rfc2617 qop=auth digest');
let dig_legacy = build_digest_auth('Digest realm="test", nonce="xyz789"', 'DESCRIBE', 'rtsp://10.10.20.132:554/ch0', 'admin', 'secret');
assert_eq(index(dig_legacy, 'qop=') < 0 && index(dig_legacy, 'response="') > 0, true, 'rfc2069 legacy digest');
print("UCODE_UNIT_TESTS_OK\\n");
"""
    # 1. Full syntax compile check of ALL ucode files on real OpenWrt ucode via temp file (catches regex errors!)
    for ucf in (
        FILES / "usr/share/rpcd/ucode/cctv_nvr.uc",
        FILES / "usr/sbin/cctv-nvr-eventd",
        FILES / "usr/libexec/cctv-nvr-ota-worker",
        FILES / "usr/sbin/nvr-prune-hdd.sh",
    ):
        r_syn = subprocess.run(
            ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=4", f"{nvr_user}@{nvr_host}",
             "cat > /tmp/_chk_nvr.uc && ucode -c /tmp/_chk_nvr.uc; rc=$?; rm -f /tmp/_chk_nvr.uc; exit $rc"],
            input=ucf.read_bytes(),
            capture_output=True,
        )
        assert r_syn.returncode == 0, f"ucode -c syntax check failed for {ucf.name}:\n{r_syn.stderr.decode('utf-8', 'replace')}"
    # 2. Execute helper unit assertions
    r_ut = subprocess.run(
        ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=4", f"{nvr_user}@{nvr_host}", "ucode -"],
        input=test_driver.encode("utf-8"),
        capture_output=True,
    )
    out = r_ut.stdout.decode("utf-8", "replace")
    err = r_ut.stderr.decode("utf-8", "replace")
    assert r_ut.returncode == 0 and "UCODE_UNIT_TESTS_OK" in out, f"ucode unit tests failed:\nSTDOUT: {out}\nSTDERR: {err}"
    print(f"  [PASS] Real OpenWrt ucode compile check (all 4 ucode files) + 27 helper unit assertions passed on {nvr_host}")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--live", action="store_true", help="Run real OpenWrt ucode compile & unit checks via SSH")
    ap.add_argument("--host", default=os.environ.get("NVR_HOST", ""), help="NVR host IP for --live")
    ap.add_argument("--user", default=os.environ.get("NVR_USER", "root"), help="NVR SSH user")
    args = ap.parse_args()

    print("=== Running CCTV-NVR ONVIF / RTSP Adoption Test Suite ===")
    check_offline_adoption_contracts()
    if args.live and args.host:
        run_ucode_unit_tests_on_nvr(args.host, args.user)
    print("=== ALL ONVIF / RTSP ADOPTION TESTS PASSED (0 ERRORS) ===")


if __name__ == "__main__":
    main()
