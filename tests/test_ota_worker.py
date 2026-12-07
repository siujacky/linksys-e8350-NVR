#!/usr/bin/env python3
"""
End-to-end mock verification suite for OpenWrt NVR centralized OTA:
  - /usr/libexec/cctv-nvr-ota-worker (streaming 16 KiB ucode worker)
  - luci.cctv_nvr RPCD firmware endpoints (fw_register_upload, fw_set_recommended,
    fw_delete_image, fw_start_update cross-platform guard)

Runs completely non-destructively against local Python mock Swann (A/B + legacy_mtd3
+ readonly) and mock Thingino (X-API-Key + session cookie, rootfs + full 8 MiB)
HTTP servers, executing the deployed worker on root@10.10.20.1 inside an isolated
/tmp/nvr_ota_test_<pid> directory.
"""

import hashlib
import http.server
import json
import os
import re
import secrets
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import urllib.parse

NVR_HOST = os.environ.get("NVR_HOST", "10.10.20.1")
NVR_USER = os.environ.get("NVR_USER", "root")
NVR_SSH  = f"{NVR_USER}@{NVR_HOST}"


def get_local_lan_ip(target_ip: str) -> str:
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect((target_ip, 22))
        return s.getsockname()[0]
    finally:
        s.close()


def make_mock_squashfs(size: int, seed: bytes = b"sq") -> bytes:
    """Create a valid SquashFS v4 LE header ('hsqs') with bytes_used <= size."""
    assert size >= 96
    hdr = bytearray(96)
    hdr[0:4] = b"hsqs"
    struct.pack_into("<HH", hdr, 28, 4, 0)  # s_major=4, s_minor=0
    struct.pack_into("<Q", hdr, 40, size)   # bytes_used
    body_len = size - 96
    pattern = (seed * ((body_len // len(seed)) + 1))[:body_len]
    return bytes(hdr) + pattern


def make_mock_thingino_full(seed: bytes = b"t23full") -> bytes:
    """Create a valid 8 MiB Thingino SPI NOR image with U-Boot, uImage, and SquashFS magics."""
    total = 8388608
    buf = bytearray(total)
    buf[0:4] = bytes.fromhex("06050403")            # U-Boot SPL magic
    buf[0x50000:0x50004] = bytes.fromhex("27051956")  # Kernel uImage magic
    buf[0x1E0000:0x1E0004] = b"hsqs"                # RootFS SquashFS magic
    struct.pack_into("<HH", buf, 0x1E0000 + 28, 4, 0)
    struct.pack_into("<Q", buf, 0x1E0000 + 40, 262144)
    buf[0x1E0060:0x1E0060 + len(seed)] = seed
    return bytes(buf)


def sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def parse_digest_header(hdr: str) -> dict:
    out = {}
    if not hdr or not hdr.lower().startswith("digest "):
        return out
    for m in re.finditer(r'([a-zA-Z0-9_-]+)=(?:"([^"]*)"|([^,\s]+))', hdr[7:]):
        out[m.group(1)] = m.group(2) if m.group(2) is not None else m.group(3)
    return out


class MockSwannState:
    def __init__(self, *, user="admin", password="swann-secret-pass", ab_mode=True,
                 ota_mode=None, max_ota_bytes=None, running_slot="a",
                 simulate_rollback=False, force_stale_once=False):
        self.user = user
        self.password = password
        self.ab_mode = ab_mode
        self.ota_mode = ota_mode or ("ab_slots" if ab_mode else "legacy_mtd3")
        self.max_ota_bytes = max_ota_bytes or (3473408 if ab_mode else 2097152)
        self.running_slot = running_slot
        self.active_slot = running_slot
        self.try_slot = ""
        self.try_left = 0
        self.fw_version = "v0.9-old"
        self.fw_sha256 = "0" * 64
        self.sha_a = self.fw_sha256 if running_slot == "a" else ""
        self.sha_b = self.fw_sha256 if running_slot == "b" else ""
        self.simulate_rollback = simulate_rollback
        self.force_stale_once = force_stale_once
        self.stale_sent = False
        self.realm = "cctv-sd"
        self.valid_nonces = set()
        self.offline_polls = 0
        self.pending_slot = ""
        self.pending_sha = ""
        self.pending_ver = ""
        self.events = []
        self.lock = threading.Lock()

    def issue_nonce(self) -> str:
        n = secrets.token_hex(12)
        self.valid_nonces.add(n)
        return n

    def verify_digest(self, auth_hdr: str, method: str, uri: str) -> bool:
        d = parse_digest_header(auth_hdr)
        if not d:
            return False
        if d.get("username") != self.user or d.get("realm") != self.realm:
            return False
        nonce = d.get("nonce", "")
        if nonce not in self.valid_nonces:
            return False
        ha1 = hashlib.md5(f"{self.user}:{self.realm}:{self.password}".encode()).hexdigest()
        ha2 = hashlib.md5(f"{method}:{uri}".encode()).hexdigest()
        if d.get("qop") == "auth":
            expected = hashlib.md5(
                f"{ha1}:{nonce}:{d.get('nc','')}:{d.get('cnonce','')}:auth:{ha2}".encode()
            ).hexdigest()
        else:
            expected = hashlib.md5(f"{ha1}:{nonce}:{ha2}".encode()).hexdigest()
        return secrets.compare_digest(expected, d.get("response", ""))


def make_swann_handler(state: MockSwannState):
    class SwannHandler(http.server.BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, fmt, *args):
            pass

        def send_json(self, code: int, obj: dict, extra_headers=None):
            raw = json.dumps(obj).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Connection", "close")
            for k, v in (extra_headers or {}).items():
                self.send_header(k, v)
            self.end_headers()
            self.wfile.write(raw)

        def require_auth(self, method: str) -> bool:
            auth = self.headers.get("Authorization", "")
            with state.lock:
                if state.verify_digest(auth, method, self.path):
                    return True
                nonce = state.issue_nonce()
            self.send_json(
                401,
                {"ok": False, "error": "Unauthorized"},
                {"WWW-Authenticate": f'Digest realm="{state.realm}", nonce="{nonce}", qop="auth"'},
            )
            return False

        def do_GET(self):
            with state.lock:
                if state.offline_polls > 0:
                    state.offline_polls -= 1
                    state.events.append(("offline_poll", self.path))
                    if state.offline_polls == 0 and state.pending_sha:
                        # Boot completed!
                        if state.ab_mode:
                            if not state.simulate_rollback:
                                state.running_slot = state.pending_slot
                                state.try_slot = state.pending_slot
                                state.try_left = 1
                                state.fw_version = state.pending_ver
                                state.fw_sha256 = state.pending_sha
                                if state.running_slot == "b":
                                    state.sha_b = state.pending_sha
                                else:
                                    state.sha_a = state.pending_sha
                        else:
                            state.fw_version = state.pending_ver
                            state.fw_sha256 = state.pending_sha
                            state.sha_a = state.pending_sha
                        state.pending_sha = ""
                    self.send_json(503, {"ok": False, "error": "rebooting"})
                    return

            if self.path == "/api/adopt/info":
                self.send_json(200, {
                    "model": "SWIFI-SE3KPT",
                    "platform": "swann-se3kpt",
                    "firmware": "cctv-sd v0.8",
                    "fw_version": state.fw_version,
                    "fw_sha256": state.fw_sha256,
                    "managed": True,
                })
                return

            if self.path == "/api/ota/status":
                if not self.require_auth("GET"):
                    return
                with state.lock:
                    self.send_json(200, {
                        "ok": True,
                        "platform": "swann-se3kpt",
                        "model": "SWIFI-SE3KPT",
                        "ab_mode": state.ab_mode,
                        "ota_mode": state.ota_mode,
                        "running_slot": state.running_slot,
                        "active_slot": state.active_slot,
                        "try_slot": state.try_slot,
                        "try_left": state.try_left,
                        "fw_version": state.fw_version,
                        "fw_sha256": state.fw_sha256,
                        "sha_a": state.sha_a,
                        "sha_b": state.sha_b,
                        "max_ota_bytes": state.max_ota_bytes,
                    })
                return

            self.send_json(404, {"ok": False, "error": "not found"})

        def do_POST(self):
            cl = int(self.headers.get("Content-Length", "0"))
            body = b""
            rem = cl
            while rem > 0:
                chunk = self.rfile.read(min(65536, rem))
                if not chunk:
                    break
                body += chunk
                rem -= len(chunk)

            if self.headers.get("X-CCTV-Request") != "1":
                self.send_json(403, {"ok": False, "error": "missing X-CCTV-Request"})
                return

            if self.path == "/api/ota/upload":
                with state.lock:
                    if state.force_stale_once and not state.stale_sent:
                        state.stale_sent = True
                        nonce = state.issue_nonce()
                        state.events.append(("upload_stale_401", len(body)))
                        self.send_json(
                            401,
                            {"ok": False, "error": "stale nonce"},
                            {"WWW-Authenticate": f'Digest realm="{state.realm}", nonce="{nonce}", qop="auth", stale=true'},
                        )
                        return

                if not self.require_auth("POST"):
                    return

                want_sha = (self.headers.get("X-OTA-SHA256") or "").lower()
                want_ver = self.headers.get("X-OTA-Ver") or ""
                want_tgt = self.headers.get("X-OTA-Target") or ""
                is_legacy = self.headers.get("X-OTA-Legacy") == "1"
                is_dry = self.headers.get("X-OTA-DryRun") == "1"

                if want_tgt != "swann-se3kpt":
                    self.send_json(400, {"ok": False, "error": f"bad target {want_tgt}"})
                    return
                if not state.ab_mode and state.ota_mode == "legacy_mtd3" and not is_legacy:
                    self.send_json(400, {"ok": False, "error": "missing X-OTA-Legacy: 1"})
                    return
                if len(body) > state.max_ota_bytes:
                    self.send_json(413, {"ok": False, "error": "oversized"})
                    return
                if body[:4] != b"hsqs":
                    self.send_json(400, {"ok": False, "error": "not SquashFS"})
                    return
                got_sha = sha256_hex(body)
                if got_sha != want_sha:
                    self.send_json(400, {"ok": False, "error": "sha256 mismatch"})
                    return

                with state.lock:
                    state.events.append(("upload", len(body), got_sha, is_dry, is_legacy))
                    if is_dry:
                        self.send_json(200, {
                            "ok": True,
                            "dry_run": True,
                            "bytes": len(body),
                            "sha256": got_sha,
                        })
                        return
                    if state.ab_mode:
                        written = "b" if state.running_slot == "a" else "a"
                        state.pending_slot = written
                        state.pending_sha = got_sha
                        state.pending_ver = want_ver
                        self.send_json(200, {
                            "ok": True,
                            "mode": "ab_slots",
                            "written_slot": written,
                            "bytes": len(body),
                            "sha256": got_sha,
                        })
                    else:
                        state.pending_slot = "mtd3"
                        state.pending_sha = got_sha
                        state.pending_ver = want_ver
                        state.offline_polls = 2
                        self.send_json(200, {
                            "ok": True,
                            "mode": "legacy_mtd3",
                            "written_slot": "mtd3",
                            "bytes": len(body),
                            "sha256": got_sha,
                            "rebooting": True,
                        })
                return

            if not self.require_auth("POST"):
                return

            if self.path == "/api/reboot":
                with state.lock:
                    state.events.append(("reboot",))
                    state.offline_polls = 2
                self.send_json(200, {"ok": True, "msg": "rebooting"})
                return

            if self.path == "/api/ota/commit":
                with state.lock:
                    state.events.append(("commit", state.running_slot))
                    state.active_slot = state.running_slot
                    state.try_slot = ""
                    state.try_left = 0
                self.send_json(200, {"ok": True, "active_slot": state.active_slot})
                return

            self.send_json(404, {"ok": False, "error": "not found"})

    return SwannHandler


class MockThinginoState:
    def __init__(self, *, api_key="", user="root", password="thingino-secret-pass",
                 model="cinnado_d1_t23n_sc2331_atbm6012bx", free_tmp_bytes=19000000):
        self.api_key = api_key
        self.user = user
        self.password = password
        self.model = model
        self.free_tmp_bytes = free_tmp_bytes
        self.fw_version = "ciao+old"
        self.fw_sha256 = "1" * 64
        self.sessions = set()
        self.offline_polls = 0
        self.pending_sha = ""
        self.pending_ver = ""
        self.events = []
        self.lock = threading.Lock()


def make_thingino_handler(state: MockThinginoState):
    class ThinginoHandler(http.server.BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, fmt, *args):
            pass

        def send_json(self, code: int, obj: dict, extra_headers=None):
            raw = json.dumps(obj).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Connection", "close")
            for k, v in (extra_headers or {}).items():
                self.send_header(k, v)
            self.end_headers()
            self.wfile.write(raw)

        def check_auth(self) -> bool:
            k = self.headers.get("X-API-Key", "")
            if state.api_key and secrets.compare_digest(k, state.api_key):
                return True
            ck = self.headers.get("Cookie", "")
            m = re.search(r"thingino_session=([^;\s]+)", ck)
            if m and m.group(1) in state.sessions:
                return True
            return False

        def do_GET(self):
            with state.lock:
                if state.offline_polls > 0:
                    state.offline_polls -= 1
                    state.events.append(("offline_poll", self.path))
                    if state.offline_polls == 0 and state.pending_sha:
                        state.fw_sha256 = state.pending_sha
                        state.fw_version = state.pending_ver
                        state.pending_sha = ""
                        # Wipe sessions on reboot to verify worker re-login!
                        state.sessions.clear()
                    self.send_json(503, {"ok": False, "error": "rebooting"})
                    return

            if not self.check_auth():
                self.send_json(401, {"ok": False, "error": "unauthorized"})
                return

            parsed = urllib.parse.urlsplit(self.path)
            if parsed.path == "/x/json-ota.cgi":
                with state.lock:
                    self.send_json(200, {
                        "ok": True,
                        "platform": "thingino-t23",
                        "model": state.model,
                        "model_name": "Cinnado D1 (T23N)",
                        "firmware": state.fw_version,
                        "fw_version": state.fw_version,
                        "fw_sha256": state.fw_sha256,
                        "flash_bytes": 8388608,
                        "rootfs_bytes": 5898240,
                        "free_tmp_bytes": state.free_tmp_bytes,
                        "ota_supported": True,
                        "ota_modes": ["rootfs", "full"],
                        "busy": False,
                    })
                return

            self.send_json(404, {"ok": False, "error": "not found"})

        def do_POST(self):
            cl = int(self.headers.get("Content-Length", "0"))
            body = b""
            rem = cl
            while rem > 0:
                chunk = self.rfile.read(min(65536, rem))
                if not chunk:
                    break
                body += chunk
                rem -= len(chunk)

            parsed = urllib.parse.urlsplit(self.path)
            if parsed.path == "/x/login.cgi":
                raw_txt = body.decode("utf-8", errors="replace")
                ct = (self.headers.get("Content-Type") or "").lower()
                if "application/json" in ct or raw_txt.lstrip().startswith("{"):
                    import base64 as _b64
                    jd = json.loads(raw_txt)
                    u = str(jd.get("username") or "")
                    p_raw = str(jd.get("password") or "")
                    p = _b64.b64decode(p_raw).decode("utf-8", errors="replace") if jd.get("encoding") == "base64" else p_raw
                else:
                    form = urllib.parse.parse_qs(raw_txt)
                    u = (form.get("username") or [""])[0]
                    p = (form.get("password") or [""])[0]
                if u == state.user and p == state.password:
                    tok = secrets.token_hex(16)
                    with state.lock:
                        state.sessions.add(tok)
                        state.events.append(("login", u))
                    self.send_json(
                        200,
                        {"ok": True},
                        {"Set-Cookie": f"thingino_session={tok}; Path=/; HttpOnly"},
                    )
                else:
                    self.send_json(401, {"ok": False, "error": "bad creds"})
                return

            if parsed.path == "/x/json-ota.cgi":
                # Verify CSRF headers & Origin == http://<Host>
                host_hdr = self.headers.get("Host", "")
                origin = self.headers.get("Origin", "")
                if origin != f"http://{host_hdr}":
                    self.send_json(403, {"ok": False, "error": f"Origin mismatch {origin} vs http://{host_hdr}"})
                    return
                if self.headers.get("X-Requested-With") != "XMLHttpRequest":
                    self.send_json(403, {"ok": False, "error": "missing X-Requested-With"})
                    return
                if not self.check_auth():
                    self.send_json(401, {"ok": False, "error": "unauthorized"})
                    return

                qs = urllib.parse.parse_qs(parsed.query)
                want_sha = (qs.get("sha256") or [""])[0].lower()
                mode = (qs.get("mode") or ["rootfs"])[0]
                target = (qs.get("target") or [""])[0]
                ver = (qs.get("ver") or [""])[0]
                dry_run = (qs.get("dry_run") or ["0"])[0] == "1"

                if target != state.model:
                    self.send_json(400, {"ok": False, "error": "target mismatch"})
                    return
                got_sha = sha256_hex(body)
                if got_sha != want_sha:
                    self.send_json(400, {"ok": False, "error": "sha256 mismatch"})
                    return

                if mode == "rootfs":
                    if len(body) > 5898240 or body[:4] != b"hsqs":
                        self.send_json(400, {"ok": False, "error": "bad rootfs"})
                        return
                elif mode == "full":
                    if (len(body) != 8388608
                            or body[0:4] != bytes.fromhex("06050403")
                            or body[0x50000:0x50004] != bytes.fromhex("27051956")
                            or body[0x1E0000:0x1E0004] != b"hsqs"):
                        self.send_json(400, {"ok": False, "error": "bad full image"})
                        return
                else:
                    self.send_json(400, {"ok": False, "error": "bad mode"})
                    return

                with state.lock:
                    state.events.append(("upload", mode, len(body), got_sha, dry_run))
                    if dry_run:
                        self.send_json(200, {
                            "ok": True,
                            "dry_run": True,
                            "verified": True,
                            "mode": mode,
                            "bytes": len(body),
                            "sha256": got_sha,
                        })
                    else:
                        state.pending_sha = got_sha
                        state.pending_ver = ver
                        state.offline_polls = 2
                        self.send_json(200, {
                            "ok": True,
                            "flashing": True,
                            "mode": mode,
                            "bytes": len(body),
                            "sha256": got_sha,
                            "rebooting": True,
                        })
                return

            self.send_json(404, {"ok": False, "error": "not found"})

    return ThinginoHandler


def start_mock_server(handler_cls):
    srv = http.server.ThreadingHTTPServer(("0.0.0.0", 0), handler_cls)
    srv.daemon_threads = True
    port = srv.server_address[1]
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    return srv, port


def ssh_run(cmd: str, check: bool = True) -> subprocess.CompletedProcess:
    return subprocess.run(
        ["ssh", "-o", "BatchMode=yes", NVR_SSH, cmd],
        capture_output=True,
        text=True,
        check=check,
    )


def scp_to_nvr(local_path: str, remote_path: str):
    subprocess.run(
        ["scp", "-q", "-o", "BatchMode=yes", local_path, f"{NVR_SSH}:{remote_path}"],
        check=True,
    )


def run_worker_job(remote_dir: str, cameras_cfg: dict, req_spec: dict) -> tuple:
    """Push cameras.json + req.json into remote_dir, run worker, return (rc, job_json, log_text)."""
    with tempfile.TemporaryDirectory() as td:
        cam_p = os.path.join(td, "cameras.json")
        req_p = os.path.join(td, "req.json")
        with open(cam_p, "w", encoding="utf-8") as f:
            json.dump(cameras_cfg, f)
        with open(req_p, "w", encoding="utf-8") as f:
            json.dump(req_spec, f)
        scp_to_nvr(cam_p, f"{remote_dir}/cameras.json")
        scp_to_nvr(req_p, f"{remote_dir}/req.json")

    cmd = (
        f"NVR_OTA_STATE_DIR={remote_dir} "
        f"NVR_OTA_CAMERAS_JSON={remote_dir}/cameras.json "
        f"NVR_OTA_POLL_MS=150 "
        f"NVR_OTA_REBOOT_TIMEOUT_S=10 "
        f"/usr/libexec/cctv-nvr-ota-worker {remote_dir}/req.json; "
        f"RC=$?; echo '===RC===' $RC; "
        f"echo '===JOB==='; cat {remote_dir}/nvr_fw_job.json 2>/dev/null || echo '{{}}'; "
        f"echo '===LOG==='; cat {remote_dir}/nvr_fw_job.log 2>/dev/null || true"
    )
    res = ssh_run(cmd, check=False)
    out = res.stdout
    rc_m = re.search(r"===RC===\s+(-?\d+)", out)
    rc = int(rc_m.group(1)) if rc_m else res.returncode
    job_part = out.split("===JOB===\n", 1)[1].split("===LOG===\n", 1)[0]
    log_part = out.split("===LOG===\n", 1)[1] if "===LOG===\n" in out else ""
    job = json.loads(job_part.strip() or "{}")
    return rc, job, log_part


def main():
    host_ip = get_local_lan_ip(NVR_HOST)
    remote_dir = f"/tmp/nvr_ota_test_{os.getpid()}"
    remote_store = f"{remote_dir}/store"
    print(f"[setup] Host LAN IP: {host_ip}, NVR: {NVR_SSH}, Isolated test dir: {remote_dir}")

    # Build deterministic mock firmware images
    swann_sq = make_mock_squashfs(393216, b"SWANN_V1_0_")       # 384 KiB (A/B & legacy OK)
    thingino_rootfs = make_mock_squashfs(524288, b"T23_ROOTFS_")  # 512 KiB
    thingino_full = make_mock_thingino_full(b"T23_FULL_8M_")      # 8,388,608 B exact

    catalog = [
        {
            "id": "fw_swann_v10",
            "platform": "swann-se3kpt",
            "mode": "squashfs",
            "target_model": "SWIFI-SE3KPT",
            "version": "v1.0-fuss-cam",
            "filename": "rootfs-fuss-cam-v1.0.sq",
            "size": len(swann_sq),
            "sha256": sha256_hex(swann_sq),
            "uploaded_at": 1796180000,
            "recommended": True,
            "legacy_ok": True,
            "notes": "mock swann",
        },
        {
            "id": "fw_t23_rootfs",
            "platform": "thingino-t23",
            "mode": "rootfs",
            "target_model": "cinnado_d1_t23n_sc2331_atbm6012bx",
            "version": "v1.0-t23-rootfs",
            "filename": "cinnado-t23-rootfs.squashfs",
            "size": len(thingino_rootfs),
            "sha256": sha256_hex(thingino_rootfs),
            "uploaded_at": 1796180001,
            "recommended": True,
            "legacy_ok": False,
            "notes": "mock t23 rootfs",
        },
        {
            "id": "fw_t23_full",
            "platform": "thingino-t23",
            "mode": "full",
            "target_model": "cinnado_d1_t23n_sc2331_atbm6012bx",
            "version": "v1.0-t23-full",
            "filename": "cinnado-t23-full.bin",
            "size": len(thingino_full),
            "sha256": sha256_hex(thingino_full),
            "uploaded_at": 1796180002,
            "recommended": False,
            "legacy_ok": False,
            "notes": "mock t23 full 8m",
        },
    ]

    ssh_run(f"mkdir -p {remote_store}")
    servers = []
    passed = 0
    total = 0

    def check(name: str, cond: bool, detail: str = ""):
        nonlocal passed, total
        total += 1
        if cond:
            passed += 1
            print(f"  [PASS] {name}")
        else:
            print(f"  [FAIL] {name}: {detail}")
            raise AssertionError(f"{name}: {detail}")

    try:
        with tempfile.TemporaryDirectory() as td:
            for fw_id, blob in [
                ("fw_swann_v10", swann_sq),
                ("fw_t23_rootfs", thingino_rootfs),
                ("fw_t23_full", thingino_full),
            ]:
                p = os.path.join(td, f"{fw_id}.img")
                with open(p, "wb") as f:
                    f.write(blob)
                scp_to_nvr(p, f"{remote_store}/{fw_id}.img")
            cp = os.path.join(td, "catalog.json")
            with open(cp, "w", encoding="utf-8") as f:
                json.dump(catalog, f)
            scp_to_nvr(cp, f"{remote_store}/catalog.json")

        # T1: Swann A/B Dry-Run
        sw_ab_st = MockSwannState(ab_mode=True, running_slot="a")
        srv, port = start_mock_server(make_swann_handler(sw_ab_st))
        servers.append(srv)
        cams = {"sw_ab": {"name": "sw_ab", "ip": host_ip, "port": port, "user": "admin", "pass": "swann-secret-pass", "cam_type": "cctv_sd"}}
        rc, job, log = run_worker_job(remote_dir, cams, {
            "job_id": "t1_swann_ab_dry",
            "store_dir": remote_store,
            "dry_run": True,
            "stop_on_error": True,
            "cameras": [{"section": "sw_ab", "fw_id": "fw_swann_v10", "platform": "swann-se3kpt"}],
        })
        check("T1 Swann A/B dry-run", rc == 0 and job["state"] == "done" and job["items"][0]["phase"] == "done"
              and any(e[0] == "upload" and e[3] is True for e in sw_ab_st.events)
              and not any(e[0] in ("reboot", "commit") for e in sw_ab_st.events),
              f"rc={rc} job={job} events={sw_ab_st.events}")

        # T2: Swann A/B Full Update + Stale Nonce Retry + Reboot + Commit
        sw_ab2 = MockSwannState(ab_mode=True, running_slot="a", force_stale_once=True)
        srv, port = start_mock_server(make_swann_handler(sw_ab2))
        servers.append(srv)
        cams = {"sw_ab": {"name": "sw_ab", "ip": host_ip, "port": port, "user": "admin", "pass": "swann-secret-pass", "cam_type": "cctv_sd"}}
        rc, job, log = run_worker_job(remote_dir, cams, {
            "job_id": "t2_swann_ab_full",
            "store_dir": remote_store,
            "dry_run": False,
            "stop_on_error": True,
            "cameras": [{"section": "sw_ab", "fw_id": "fw_swann_v10", "platform": "swann-se3kpt"}],
        })
        check("T2 Swann A/B update + stale retry + reboot + commit",
              rc == 0 and job["state"] == "done" and job["items"][0]["phase"] == "done"
              and sw_ab2.running_slot == "b" and sw_ab2.active_slot == "b" and sw_ab2.try_left == 0
              and any(e[0] == "upload_stale_401" for e in sw_ab2.events)
              and any(e[0] == "reboot" for e in sw_ab2.events)
              and any(e[0] == "commit" and e[1] == "b" for e in sw_ab2.events)
              and "swann-secret-pass" not in log,
              f"rc={rc} job={job} events={sw_ab2.events}")

        # T3: Swann A/B Auto-Rollback Detection
        sw_rb = MockSwannState(ab_mode=True, running_slot="a", simulate_rollback=True)
        srv, port = start_mock_server(make_swann_handler(sw_rb))
        servers.append(srv)
        cams = {"sw_rb": {"name": "sw_rb", "ip": host_ip, "port": port, "user": "admin", "pass": "swann-secret-pass", "cam_type": "cctv_sd"}}
        rc, job, log = run_worker_job(remote_dir, cams, {
            "job_id": "t3_swann_rollback",
            "store_dir": remote_store,
            "dry_run": False,
            "stop_on_error": True,
            "cameras": [{"section": "sw_rb", "fw_id": "fw_swann_v10", "platform": "swann-se3kpt"}],
        })
        check("T3 Swann A/B auto-rollback detection",
              rc != 0 and job["state"] == "failed" and job["items"][0]["phase"] == "rolled_back"
              and not any(e[0] == "commit" for e in sw_rb.events),
              f"rc={rc} job={job} events={sw_rb.events}")

        # T4: Swann Legacy mtd3 Update (auto-reboot, no /api/reboot call)
        sw_leg = MockSwannState(ab_mode=False, ota_mode="legacy_mtd3", running_slot="ram")
        srv, port = start_mock_server(make_swann_handler(sw_leg))
        servers.append(srv)
        cams = {"sw_leg": {"name": "sw_leg", "ip": host_ip, "port": port, "user": "admin", "pass": "swann-secret-pass", "cam_type": "cctv_sd"}}
        rc, job, log = run_worker_job(remote_dir, cams, {
            "job_id": "t4_swann_legacy",
            "store_dir": remote_store,
            "dry_run": False,
            "stop_on_error": True,
            "cameras": [{"section": "sw_leg", "fw_id": "fw_swann_v10", "platform": "swann-se3kpt"}],
        })
        check("T4 Swann legacy_mtd3 update + auto-reboot verify",
              rc == 0 and job["state"] == "done" and job["items"][0]["phase"] == "done"
              and sw_leg.fw_sha256 == sha256_hex(swann_sq)
              and any(e[0] == "upload" and e[4] is True for e in sw_leg.events)
              and not any(e[0] == "reboot" for e in sw_leg.events),
              f"rc={rc} job={job} events={sw_leg.events}")

        # T5: Swann Legacy Readonly Refusal
        sw_ro = MockSwannState(ab_mode=False, ota_mode="readonly", running_slot="ram")
        srv, port = start_mock_server(make_swann_handler(sw_ro))
        servers.append(srv)
        cams = {"sw_ro": {"name": "sw_ro", "ip": host_ip, "port": port, "user": "admin", "pass": "swann-secret-pass", "cam_type": "cctv_sd"}}
        rc, job, log = run_worker_job(remote_dir, cams, {
            "job_id": "t5_swann_ro",
            "store_dir": remote_store,
            "dry_run": False,
            "stop_on_error": True,
            "cameras": [{"section": "sw_ro", "fw_id": "fw_swann_v10", "platform": "swann-se3kpt"}],
        })
        check("T5 Swann readonly refusal",
              rc != 0 and job["items"][0]["phase"] == "failed"
              and not any(e[0] == "upload" for e in sw_ro.events),
              f"rc={rc} job={job} events={sw_ro.events}")

        # T6: Thingino RootFS Dry-Run with X-API-Key
        th_key = MockThinginoState(api_key="super-secret-api-key-123")
        srv, port = start_mock_server(make_thingino_handler(th_key))
        servers.append(srv)
        cams = {"th1": {"name": "th1", "ip": host_ip, "port": port, "user": "root", "pass": "", "api_key": "super-secret-api-key-123", "cam_type": "thingino"}}
        rc, job, log = run_worker_job(remote_dir, cams, {
            "job_id": "t6_thingino_dry",
            "store_dir": remote_store,
            "dry_run": True,
            "stop_on_error": True,
            "cameras": [{"section": "th1", "fw_id": "fw_t23_rootfs", "platform": "thingino-t23"}],
        })
        check("T6 Thingino rootfs dry-run (X-API-Key)",
              rc == 0 and job["state"] == "done" and job["items"][0]["phase"] == "done"
              and any(e[0] == "upload" and e[1] == "rootfs" and e[4] is True for e in th_key.events)
              and "super-secret-api-key-123" not in log,
              f"rc={rc} job={job} events={th_key.events}")

        # T7: Thingino RootFS Full Update with Cookie Login + Post-Reboot Re-Login
        th_ck = MockThinginoState(api_key="", user="root", password="thingino-secret-pass")
        srv, port = start_mock_server(make_thingino_handler(th_ck))
        servers.append(srv)
        cams = {"th2": {"name": "th2", "ip": host_ip, "port": port, "user": "root", "pass": "thingino-secret-pass", "api_key": "", "cam_type": "thingino"}}
        rc, job, log = run_worker_job(remote_dir, cams, {
            "job_id": "t7_thingino_cookie",
            "store_dir": remote_store,
            "dry_run": False,
            "stop_on_error": True,
            "cameras": [{"section": "th2", "fw_id": "fw_t23_rootfs", "platform": "thingino-t23"}],
        })
        login_cnt = sum(1 for e in th_ck.events if e[0] == "login")
        check("T7 Thingino rootfs update (session cookie + post-reboot re-login)",
              rc == 0 and job["state"] == "done" and job["items"][0]["phase"] == "done"
              and th_ck.fw_sha256 == sha256_hex(thingino_rootfs)
              and login_cnt >= 2
              and "thingino-secret-pass" not in log,
              f"rc={rc} logins={login_cnt} job={job} events={th_ck.events}")

        # T8: Thingino Full 8 MiB SPI NOR Streaming Update
        th_full = MockThinginoState(api_key="key-8m")
        srv, port = start_mock_server(make_thingino_handler(th_full))
        servers.append(srv)
        cams = {"th3": {"name": "th3", "ip": host_ip, "port": port, "user": "root", "pass": "", "api_key": "key-8m", "cam_type": "thingino"}}
        rc, job, log = run_worker_job(remote_dir, cams, {
            "job_id": "t8_thingino_full8m",
            "store_dir": remote_store,
            "dry_run": False,
            "stop_on_error": True,
            "cameras": [{"section": "th3", "fw_id": "fw_t23_full", "platform": "thingino-t23"}],
        })
        check("T8 Thingino full 8 MiB streaming update (16 KiB chunks)",
              rc == 0 and job["state"] == "done" and job["items"][0]["bytes_sent"] == 8388608
              and th_full.fw_sha256 == sha256_hex(thingino_full)
              and any(e[0] == "upload" and e[1] == "full" and e[2] == 8388608 for e in th_full.events),
              f"rc={rc} job={job} events={th_full.events}")

        # T9: Cross-Platform Brick Guard (Worker-Level)
        cams_x = {
            "sw_x": {"name": "sw_x", "ip": host_ip, "port": port, "user": "admin", "pass": "x", "cam_type": "cctv_sd"},
            "th_x": {"name": "th_x", "ip": host_ip, "port": port, "user": "root", "pass": "x", "cam_type": "thingino"},
        }
        rc, job, log = run_worker_job(remote_dir, cams_x, {
            "job_id": "t9_cross_plat",
            "store_dir": remote_store,
            "dry_run": True,
            "stop_on_error": False,
            "cameras": [
                {"section": "sw_x", "fw_id": "fw_t23_rootfs", "platform": "swann-se3kpt"},
                {"section": "th_x", "fw_id": "fw_swann_v10", "platform": "thingino-t23"},
            ],
        })
        check("T9 Cross-platform brick guard blocks both mismatches",
              rc != 0 and all(it["phase"] == "failed" and "Platform mismatch" in it["error"] for it in job["items"]),
              f"rc={rc} job={job}")

        # T10: RFC1918 IP Guard (rejects 127.0.0.1 and 8.8.8.8)
        cams_ip = {
            "bad_lo": {"name": "bad_lo", "ip": "127.0.0.1", "port": 80, "user": "admin", "pass": "x", "cam_type": "cctv_sd"},
            "bad_pub": {"name": "bad_pub", "ip": "8.8.8.8", "port": 80, "user": "root", "pass": "x", "cam_type": "thingino"},
        }
        rc, job, log = run_worker_job(remote_dir, cams_ip, {
            "job_id": "t10_rfc1918",
            "store_dir": remote_store,
            "dry_run": True,
            "stop_on_error": False,
            "cameras": [
                {"section": "bad_lo", "fw_id": "fw_swann_v10", "platform": "swann-se3kpt"},
                {"section": "bad_pub", "fw_id": "fw_t23_rootfs", "platform": "thingino-t23"},
            ],
        })
        check("T10 RFC1918 IP guard blocks loopback and public IPs",
              rc != 0 and all(it["phase"] == "failed" and "non-RFC1918" in it["error"] for it in job["items"]),
              f"rc={rc} job={job}")

        # T11: Rolling Batch stop_on_error halts before 2nd camera
        sw_ok_st = MockSwannState(ab_mode=True, running_slot="a")
        srv_ok, port_ok = start_mock_server(make_swann_handler(sw_ok_st))
        servers.append(srv_ok)
        sw_fail_st = MockSwannState(ab_mode=False, ota_mode="readonly")
        srv_fail, port_fail = start_mock_server(make_swann_handler(sw_fail_st))
        servers.append(srv_fail)
        cams_b = {
            "c_fail": {"name": "c_fail", "ip": host_ip, "port": port_fail, "user": "admin", "pass": "swann-secret-pass", "cam_type": "cctv_sd"},
            "c_ok": {"name": "c_ok", "ip": host_ip, "port": port_ok, "user": "admin", "pass": "swann-secret-pass", "cam_type": "cctv_sd"},
        }
        rc, job, log = run_worker_job(remote_dir, cams_b, {
            "job_id": "t11_stop_on_err",
            "store_dir": remote_store,
            "dry_run": False,
            "stop_on_error": True,
            "cameras": [
                {"section": "c_fail", "fw_id": "fw_swann_v10", "platform": "swann-se3kpt"},
                {"section": "c_ok", "fw_id": "fw_swann_v10", "platform": "swann-se3kpt"},
            ],
        })
        check("T11 Rolling batch stop_on_error skips remaining cameras",
              rc != 0 and job["items"][0]["phase"] == "failed"
              and job["items"][1]["phase"] == "skipped"
              and len(sw_ok_st.events) == 0,
              f"rc={rc} job={job} ok_events={sw_ok_st.events}")

        # T12: Rolling Batch Mixed Fleet Success (Swann A/B + Thingino RootFS)
        sw_mix = MockSwannState(ab_mode=True, running_slot="a")
        srv_m1, port_m1 = start_mock_server(make_swann_handler(sw_mix))
        servers.append(srv_m1)
        th_mix = MockThinginoState(api_key="mix-api-key")
        srv_m2, port_m2 = start_mock_server(make_thingino_handler(th_mix))
        servers.append(srv_m2)
        cams_m = {
            "mix_sw": {"name": "mix_sw", "ip": host_ip, "port": port_m1, "user": "admin", "pass": "swann-secret-pass", "cam_type": "cctv_sd"},
            "mix_th": {"name": "mix_th", "ip": host_ip, "port": port_m2, "user": "root", "pass": "", "api_key": "mix-api-key", "cam_type": "thingino"},
        }
        rc, job, log = run_worker_job(remote_dir, cams_m, {
            "job_id": "t12_mixed_batch",
            "store_dir": remote_store,
            "dry_run": False,
            "stop_on_error": True,
            "cameras": [
                {"section": "mix_sw", "fw_id": "fw_swann_v10", "platform": "swann-se3kpt"},
                {"section": "mix_th", "fw_id": "fw_t23_rootfs", "platform": "thingino-t23"},
            ],
        })
        check("T12 Mixed fleet rolling batch (Swann A/B + Thingino RootFS)",
              rc == 0 and job["state"] == "done"
              and job["items"][0]["phase"] == "done" and job["items"][1]["phase"] == "done"
              and sw_mix.active_slot == "b" and th_mix.fw_sha256 == sha256_hex(thingino_rootfs)
              and "swann-secret-pass" not in log and "mix-api-key" not in log,
              f"rc={rc} job={job}")

        # T13: Live RPCD fw_register_upload / fw_set_recommended / cross-platform guard / fw_delete_image
        reg_ids = []
        try:
            # 13a: Reject arbitrary path
            r = ssh_run("""ubus call luci.cctv_nvr fw_register_upload '{"tmp_path":"/etc/passwd","filename":"passwd","version":"bad","platform_hint":"auto","target_model":"","notes":""}'""")
            j = json.loads(r.stdout)
            check("T13a RPCD rejects arbitrary tmp_path", j.get("ok") is False, f"got={j}")

            # 13b: Reject garbage magic & verify tmp file deleted
            ssh_run("printf 'NOT_A_VALID_FIRMWARE_IMAGE_AT_ALL_0123456789012345678901234567890123456789012345678901234567890123456789' > /tmp/nvr_cam_fw.upload")
            r = ssh_run("""ubus call luci.cctv_nvr fw_register_upload '{"tmp_path":"/tmp/nvr_cam_fw.upload","filename":"junk.bin","version":"bad","platform_hint":"auto","target_model":"","notes":""}'""")
            j = json.loads(r.stdout)
            still_exists = ssh_run("test -e /tmp/nvr_cam_fw.upload && echo YES || echo NO").stdout.strip()
            check("T13b RPCD rejects unrecognized magic & deletes upload tmp",
                  j.get("ok") is False and still_exists == "NO", f"got={j} exists={still_exists}")

            # 13c: Register Swann SquashFS auto-detect
            ssh_run(f"cp {remote_store}/fw_swann_v10.img /tmp/nvr_cam_fw.upload")
            r = ssh_run("""ubus call luci.cctv_nvr fw_register_upload '{"tmp_path":"/tmp/nvr_cam_fw.upload","filename":"rootfs-fuss-cam-v1.0.sq","version":"v1.0-test","platform_hint":"auto","target_model":"","notes":"e2e"}'""")
            j = json.loads(r.stdout)
            sw_id = (j.get("image") or {}).get("id", "")
            if sw_id:
                reg_ids.append(sw_id)
            check("T13c RPCD auto-detects Swann SE3KPT SquashFS + legacy_ok",
                  j.get("ok") is True and j["image"]["platform"] == "swann-se3kpt"
                  and j["image"]["mode"] == "squashfs" and j["image"]["legacy_ok"] is True
                  and j["image"]["sha256"] == sha256_hex(swann_sq),
                  f"got={j}")

            # 13d: Register Thingino RootFS auto-detect
            ssh_run(f"cp {remote_store}/fw_t23_rootfs.img /tmp/nvr_cam_fw.upload")
            r = ssh_run("""ubus call luci.cctv_nvr fw_register_upload '{"tmp_path":"/tmp/nvr_cam_fw.upload","filename":"cinnado-t23-rootfs.squashfs","version":"v1.0-t23-test","platform_hint":"auto","target_model":"","notes":"e2e"}'""")
            j = json.loads(r.stdout)
            th_id = (j.get("image") or {}).get("id", "")
            if th_id:
                reg_ids.append(th_id)
            check("T13d RPCD auto-detects Thingino T23 RootFS",
                  j.get("ok") is True and j["image"]["platform"] == "thingino-t23"
                  and j["image"]["mode"] == "rootfs"
                  and j["image"]["sha256"] == sha256_hex(thingino_rootfs),
                  f"got={j}")

            # 13e: Set recommended & verify RPCD cross-platform brick guard on live cam1
            r_rec = ssh_run(f"""ubus call luci.cctv_nvr fw_set_recommended '{{"id":"{sw_id}"}}'""")
            j_rec = json.loads(r_rec.stdout)
            r_blk = ssh_run(f"""ubus call luci.cctv_nvr fw_start_update '{{"cameras":[{{"section":"cam1","fw_id":"{th_id}"}}],"stop_on_error":true,"dry_run":true}}'""")
            j_blk = json.loads(r_blk.stdout)
            check("T13e RPCD fw_set_recommended + cross-platform brick guard on live cam1",
                  j_rec.get("ok") is True and j_blk.get("ok") is False
                  and "brick guard" in (j_blk.get("error") or "").lower(),
                  f"rec={j_rec} blk={j_blk}")
        finally:
            for fid in reg_ids:
                ssh_run(f"""ubus call luci.cctv_nvr fw_delete_image '{{"id":"{fid}"}}'""", check=False)

        print(f"\nALL TESTS PASSED ({passed}/{total})!")
    finally:
        for srv in servers:
            srv.shutdown()
            srv.server_close()
        ssh_run(f"rm -rf {remote_dir}", check=False)


if __name__ == "__main__":
    main()
