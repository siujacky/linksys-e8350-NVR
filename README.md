# Linksys E8350 / E8400 v1 — OpenWrt CCTV NVR Appliance

Turn a **Linksys E8350 / E8400 v1** (Qualcomm IPQ8064 dual-core 1.4 GHz, 512 MB RAM, 128 MB NAND, **native eSATA 6 Gbps + USB 3.0**) into a silent, self-hosted, air-gapped **CCTV NVR appliance** running **OpenWrt v25.12.6** (Linux 6.12), **MediaMTX v1.21.4**, **mergerfs v2.42.0**, and **Nginx** with a modern **Scrypted-inspired Live & 24-Hour Timeline UI**.

> **Prebuilt Firmware Images:** Download ready-to-flash `.bin` images (both `8350` and `8400` Linksys factory headers + `sysupgrade.bin`) from the **[Releases](https://github.com/siujacky/linksys-e8350-NVR/releases)** page.

---

## Highlights & Features

### 1. Scrypted-Inspired Live Wall & 24-Hour Interactive Timeline (`Live & Timeline`)
- **Sub-Second Multi-Camera Live Wall (`~150–300 ms` latency):** Streams native **MediaMTX WebRTC (WHEP)** directly into `<video>` tiles (Auto / `1×1` / `2×2` / `3×3` / Fullscreen) with zero transcoding on the router and 1-click **`SD / HD`** switching.
- **On-Tile Camera Controls (Managed `cctv-sd` Cameras):**
  - **`🕹️ PTZ`** — Translucent floating directional D-Pad (`▲ ▼ ◀ ▶ ⌂ ■`) directly over the live feed.
  - **`🎤 Mic`** — Real-time **2-Way Talk** (browser mic → 8 kHz G.711 μ-law PCMU over Nginx WSS `/talk/<cam>` → camera speaker, with half-duplex auto-mute echo protection).
  - **`🚨 Alarm`** — 1-click loud sweeping dual-tone security siren (`780 Hz ↔ 1560 Hz`) straight out of the camera's physical speaker.
- **24-Hour Scrubbable Timeline Studio:**
  - Click or drag anywhere along the 24-hour `<canvas>` timeline to jump instantaneously from live WebRTC into MediaMTX Playback (`:9996/get`, fMP4) reading seamlessly across SSD + HDD.
  - **Scroll-wheel zoom** (`24h / 6h / 1h / 15m`), **`0.5×`–`8×`** playback speed, **`-5m / -30s / +30s`** skip, automatic continuous 10-minute segment chaining, **Blue (SSD)** vs **Purple (HDD)** tier coloring, **`HD Rec | SD Rec`** track toggle, PNG snapshots, and 1-click **MP4 export/download**.
  - Works seamlessly over **both `http://` and `https://`** via Nginx same-origin proxying (`/mtx-webrtc/`, `/mtx-playback/`, `/mtx-hls/`).

### 2. Live Real-Time NVR Telemetry Dashboard (`Overview & Control`)
Auto-refreshes every **3 seconds** (pauseable, zero page flicker):
- **Cameras & Recording:** Grouped physical camera counts (`HD + SD` combined into 1 row & 1 count), active **`● REC (HD)/(SD)/(HD+SD)`** badges, and live **Viewer** count.
- **Live Disk Write & Read Speed:** Non-waking `/proc/diskstats` **Write/Read MB/s** with a 20-bar sparkline (never wakes a sleeping archive HDD!).
- **Live Video Bitrate:** Real-time Camera LAN ingest (`Mbps`) and Home LAN viewer outbound (`Mbps`).
- **Storage Pool & Retention Estimate:** Free capacity + dynamic estimated days remaining at current write bitrate.
- **Router CPU, IPQ8064 SoC Thermals (`°C`), RAM, MediaMTX & Nginx footprints.**

### 3. Air-Gapped Camera LAN & Nginx `/proxy/<mac>/` (`Camera Network & Setup`)
- **Physical Port Topology (Auto-Configured on First Boot):**
  | Physical Port / Radio | Role | IP / DHCP | Isolation |
  | :--- | :--- | :--- | :--- |
  | **WAN / Internet Port** | **Home LAN / Management** | DHCP Client (`CCTV-NVR.local`) + static fallback `192.168.199.1/24` | LuCI (`:80`/`:443` via Nginx), SSH, Samba4 (`\\<IP>\recordings`), MediaMTX (`rtsp://<IP>/cam1`) |
  | **LAN Ports 1–4** + **2.4 GHz Wi-Fi (`CCTV-CamNet`)** | **Isolated Camera LAN** (`br-camlan`) | Static `10.10.20.1/24`, DHCP `10.10.20.100–239` (**No Gateway**, **No DNS**, local `chrony` NTP `10.10.20.1`) | **100% Air-Gapped (`firewall4`):** Cameras cannot reach Home LAN, Internet, LuCI, SSH, or Samba4. |
- **Nginx Reverse Proxy `/proxy/<mac>/`:** Click **`Web UI`** on any camera to open its configuration interface at `http(s)://<NVR-IP>/proxy/02-aa-bb-cc-dd-ee/` (with `http_sub_module` HTML/API/fetch/XHR rewriting and WebSocket forwarding) while keeping the camera 100% air-gapped with zero firewall holes.
- **1-Click Camera Adoption:** Sub-second pure-`ucode` RTSP `DESCRIBE` prober (Basic + Digest auth), ONVIF WS-Discovery, Phone QR Sticker Scanner (`jsQR`), on-screen Wi-Fi QR (`uQR`), timed 10-minute single-IP cloud onboarding window, and full **Managed `cctv-sd` controller**.

### 4. Seamless Single Folder Storage (`Storage & Format` + `Recordings & Cleanup`)
- **Native 6 Gbps eSATA + Port Multiplier (`CONFIG_SATA_PMP=y`)** + **Dual USB 3.0 UASP (`kmod-usb-storage-uas`)** with ASMedia USB-SATA auto-rescan & `-d sat` SMART monitoring.
- **`mergerfs v2.42.0`** pools `/mnt/ssd` (Hot Write Cache) + `/mnt/hdd` (Sleeping Archive via `hd-idle`) into a single unified **`/mnt/nvr`** folder for MediaMTX Playback and Samba4 (`\\<IP>\recordings`).
- Automatic scheduled **SSD → HDD Mover** (`/usr/sbin/nvr-tier-mover.sh`) and **HDD Ring-Buffer Pruner** (`/usr/sbin/nvr-prune-hdd.sh`), plus **internal NAND flash protection** (automatically pauses recording if no external drive is mounted).

### 5. Local DVR Event Capture & Fleet Firmware Updates (`Recordings & Cleanup` + `Firmware & Updates`)
- **OpenWrt-Native Event Collector (`cctv-nvr-eventd`):** Accepts HMAC-SHA256 / Bearer-authenticated HTTP webhooks at `/api/events/ingest` (proxied via Nginx to `127.0.0.1:9995`), saves optional JPEG snapshots and daily JSONL indexes (`<storage>/events/YYYY-MM-DD.jsonl`), triggers MediaMTX event-recording via `PATCH /v3/config/paths/patch/<cam>`, overlays events onto the 24-hour timeline (`list_events` / `get_timeline`), and optionally forwards events to `fuss-nvr-link` for Fuss-Cam Cloud live notifications.
- **Fleet Firmware & Updates (`/usr/libexec/cctv-nvr-ota-worker`):** Batch-checks and updates managed `cctv-sd` / OpenIPC / AX513 cameras across the air-gapped Camera LAN with SHA-256 verification and single-stream-per-camera recording deduplication.
- **Unified Cloud Control Hub (`UDCP v1`):** When paired via `fuss-nvr-link`, exposes multi-channel P2P WebRTC live viewing, 24h timeline playback, live `cam_event` alerts, and per-channel `UDCP v1` device controls (`chime`, `siren`, `floodlight`, `ir_mode`, `ai_detect`, `ptz`) in one app (`https://fuss-cam.us` & `fuss-cam-mobile`). See [`docs/EVENT_CAPTURE_AND_FRAMEWORK.md`](docs/EVENT_CAPTURE_AND_FRAMEWORK.md).

---

## Prebuilt Firmware & SHA-256 Checksums (`v1.0.0`)

Download from **[GitHub Releases](https://github.com/siujacky/linksys-e8350-NVR/releases/tag/v1.0.0)**:

| File | Size | Purpose | SHA-256 |
| :--- | :--- | :--- | :--- |
| `openwrt-ipq806x-generic-linksys_e8350-v1-squashfs-factory.bin` | 36.9 MiB | Stock Linksys Web UI flash (`8350` header — **try first**) | `787001105a7b3b5c5e7192dd4bc95e6a437fbf3fb5103262a8a7c9f9e89f6b93` |
| `openwrt-ipq806x-generic-linksys_e8400-header-squashfs-factory.bin` | 36.9 MiB | Stock Linksys E8400 Web UI flash (`8400` header, identical CHDR+UBI payload) | `748886c015fd447039e6b695a9e3961153efa5e729e0cf78461b9850e2c77810` |
| `openwrt-ipq806x-generic-linksys_e8350-v1-squashfs-sysupgrade.bin` | 35.4 MiB | Upgrade from existing OpenWrt (**uncheck "Keep settings"** on first install) | `fa380bd06225cc08f1211316a58ca7d9cbe671fcbaafaca271d2add080201cb7` |

> **Flash Headroom:** Fits comfortably inside the 64 MiB UBI NAND partition with **27 MiB free headroom**. Built-in SPI NOR bootloader recovery (`http://192.168.1.1/index.shtml` after holding Reset 10s on power-on) remains untouched.

### First-Boot Quick Start
1. Verify your router label shows **FCC ID `Q87-E8350`**.
2. Flash the appropriate `.bin` via Stock Linksys Web UI or OpenWrt Sysupgrade (over Ethernet).
3. Plug your home router/switch into the Linksys **physical `WAN / Internet` port**.
4. Open **`https://<CCTV-NVR-IP>/`** (or direct fallback `http://192.168.199.1/`), log in as `root` (set a password immediately under `System → Administration`), and open **`CCTV NVR`**.
5. Default isolated camera Wi-Fi: SSID **`CCTV-CamNet`**, Password **`CamNet8350!`** (changeable under `Camera Network & Setup`).

---

## Repository Layout

```text
├── config/
│   └── diffconfig                  # Reproducible OpenWrt v25.12.6 config
├── patches/
│   └── e8350-esata.patch           # IPQ8064 native eSATA (&sata_phy, &sata) + CONFIG_SATA_PMP=y
├── scripts/
│   └── build-firmware.sh           # Reproducible OpenWrt + MediaMTX + E8400 header build script
├── files/                          # Complete OpenWrt rootfs overlay
│   ├── etc/
│   │   ├── chrony/chrony.conf      # Local Stratum NTP server for air-gapped CamLAN
│   │   ├── config/{cctv_nvr,nginx} # Default NVR & Nginx UCI configs
│   │   ├── hotplug.d/              # USB-SATA auto-rescan + CamLAN Wi-Fi auto-bringup
│   │   ├── init.d/{mediamtx,nvr-mergerfs}
│   │   ├── nginx/nginx.conf        # Nginx :80/:443 fronting LuCI, /proxy/<mac>/, /talk/, /mtx-*
│   │   └── uci-defaults/           # First-boot Air-Gapped Network + Nginx + MediaMTX setup
│   ├── usr/
│   │   ├── bin/mountpoint          # Lightweight /proc/mounts helper
│   │   ├── sbin/                   # genconfig, tier-mover, hdd-pruner, dhcp-event, onboard-reaper
│   │   └── share/
│   │       ├── luci/menu.d/        # 6-tab CCTV NVR LuCI menu
│   │       └── rpcd/{acl.d,ucode/cctv_nvr.uc}  # 28 ubus RPCs (pure POSIX ERE ucode)
│   └── www/luci-static/resources/
│       ├── cctv_nvr/               # apple_ui.{css,js}, cctv_sd_panel.js, jsqr.min.js
│       └── view/cctv_nvr/          # live.js, overview.js, camnet.js, cameras.js, storage.js, recordings.js
├── docs/
│   └── QUANTENNA-AUDIT.md          # Linux 6.12 audit of Quantenna 5 GHz Wi-Fi driver options
└── SHA256SUMS
```

---

## Building from Source

```bash
git clone https://github.com/siujacky/linksys-e8350-NVR.git
cd linksys-e8350-NVR
chmod +x scripts/build-firmware.sh
./scripts/build-firmware.sh
```

See [docs/QUANTENNA-AUDIT.md](docs/QUANTENNA-AUDIT.md) for the full technical audit explaining why the onboard 2.4 GHz `ath10k` radio powers the isolated Camera LAN (`CCTV-CamNet`) while the Quantenna QSR1000 5 GHz radio has no usable Linux 6.12 FullMAC firmware.
