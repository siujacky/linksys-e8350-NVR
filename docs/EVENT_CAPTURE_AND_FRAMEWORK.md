# OpenWrt DVR Event Capture & Unified CCTV Framework (`UDCP v1`)

## Local DVR Event Capture (`cctv-nvr-eventd`)
- **Service:** `/etc/init.d/cctv-nvr-eventd` (`START=96`, pure OpenWrt `ucode` daemon at `/usr/sbin/cctv-nvr-eventd`, zero extra packages beyond stock `config/diffconfig`).
- **Nginx Reverse Proxy:** `location = /api/events/ingest` proxies to `http://127.0.0.1:9995` (configured in `uci` `cctv_nvr.events`).
- **Security:** Constant-time (`ct_equal`) HMAC-SHA256 (`X-Doorbell-Signature: sha256=<hex>`) or `Authorization: Bearer <secret>` verification, JPEG SOI (`FF D8`) thumbnail validation, and 3-second dedup per `(camera, type)`.
- **Storage & Recording Trigger:** Appends bounded JSONL entries to `<storage>/events/YYYY-MM-DD.jsonl` (falling back to `/tmp/nvr_events` if no external drive is mounted) and triggers MediaMTX event recording via `PATCH /v3/config/paths/patch/<cam>` with configurable post-roll stop.
- **LuCI & ubus:** Exposes `list_events` and `ingest_test_event` in `luci.cctv_nvr`, overlays `events[]` inside `get_timeline`, and displays a **Captured Camera Events** card with 1-click **Play Clip** (`/mtx-playback/get?...`) and **Fire Test Event** in `Recordings & Cleanup`.

## Unified Single-App Cloud Bridge (`fuss-nvr-link` + `UDCP v1`)
When paired with **[`https://fuss-cam.us`](https://fuss-cam.us)** (Web PWA & `fuss-cam-mobile` Android/iOS):
1. **Per-Channel `device_caps` Discovery:** `fuss-nvr-link` probes each adopted camera on the air-gapped CamLAN (`10.10.20.x`) and advertises zero-PII `device_caps` (`proto: "udcp/1"`) per channel so one cloud app adapts automatically to AX513CE doorbells, Swann 3K PT cameras, AK3918 4G lightbulbs, FH8632v2 OpenIPC, and Thingino cameras behind the NVR.
2. **Per-Channel Cloud Controls (`device_ctrl`):** Translates authorized cloud `device_ctrl` commands (`chime`, `siren`, `floodlight`, `ir_mode`, `front_led`, `ai_detect`, `speak_ip`, `reboot`, `factory_reset`) into authenticated CamLAN HTTP calls with SSRF protection, zero redirects, and sanitized error codes.
3. **Live & Historical Cloud Events:** `cctv-nvr-eventd` forwards incoming camera/doorbell webhooks to `fuss-nvr-link`'s loopback `EventRelayHub` (`cam_event` live broadcast, strictly channel-filtered by `allowed_channels`), while `rec_events` queries daily JSONL event markers into the cloud 24h timeline.

## Offline Verification
```bash
python3 tests/test_event_capture.py
```
See [`C:\cctv-framework`](file:///C:/cctv-framework/README.md) for the full `UDCP v1` wire specification and cross-language SDKs.
