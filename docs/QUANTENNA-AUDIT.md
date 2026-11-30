# Hi3536DV100 SDK V1.0.1.0 — Deep Security, Architecture, `en/` & OpenWrt Audit

**Workspace Audited:** `C:\RC\Hi3536D V100R001C01SPC010\Hi3536DV100_SDK_V1.0.1.0`  
**Scope:** 892 files in `package/` (952.9 MB), 62 files in `en/` (68.5 MB), `scripts/`, `sdk.unpack`/`sdk.cleanup`, and external GitHub branch `ubis/openwrt` (`feature/add-hisi35xx-target`).

---

## 1. Backdoor & Call-Home Audit

### Executive Verdict
- **Call-Home / Telemetry / Cloud / P2P / C2:** **NONE found anywhere in this SDK.**
- **Intentional Malware / Remote Backdoors:** **NONE found.**
- **Hardcoded Development Auth Bypasses & Dangerous Defaults ("SDK Backdoors" if shipped unmodified):** **SEVERAL CRITICAL FINDINGS** — most notably a **hardcoded passwordless root auto-login patch inside BusyBox `getty.c`**, a **blank root password** in `/etc/passwd`, an unauthenticated **U-Boot/BootROM console**, and **`/dev/mem` debugging tools**.

> [!IMPORTANT]
> **SDK vs. Retail NVR Firmware:** This workspace is the **official HiSilicon reference BSP & Media Processing Platform (MPP) SDK**, *not* a retail NVR application image. Real-world CCTV "call-home" traffic (XMeye/Xiongmai cloud P2P, TUTK, NTP/OTA phone-home, port 34567/9527 daemons) lives in the **OEM's userspace NVR application** (e.g., Xiongmai `Sofia`) compiled on top of this SDK, not in HiSilicon's base SDK. However, many budget NVR vendors ship HiSilicon's SDK defaults unhardened, which directly produces famous root/UART/telnet exposures.

### 1.1 Findings Table (Authentication, Debug Hooks, & Risky Defaults)

| Severity | Component & Location | Verified Finding |
| :--- | :--- | :--- |
| **Critical** | [busybox-1.26.2.tgz](file:///C:/RC/Hi3536D%20V100R001C01SPC010/Hi3536DV100_SDK_V1.0.1.0/package/osdrv/opensource/busybox/busybox-1.26.2.tgz) → `loginutils/getty.c` (L708–709, L737–738) | **Hardcoded authentication bypass:** HiSilicon patched `getty.c` to force `logname = "root";` and execute `BB_EXECLP(G.login, G.login, "-f", logname, (char *)0);` (commenting out the normal `--` invocation). Even if `/etc/inittab` is changed, `getty` unconditionally invokes `login -f root` with no password prompt. |
| **Critical** | [rootfs_uclibc.tgz](file:///C:/RC/Hi3536D%20V100R001C01SPC010/Hi3536DV100_SDK_V1.0.1.0/package/rootfs_uclibc.tgz) → `/etc/passwd` & `/etc/inittab` | **Blank root password + serial auto-login:** `/etc/passwd` contains `root:$1$$qRPK7m23GJusamGpoGLby/:0:0::/root:/bin/sh` — cryptographically verified as MD5-crypt of the **empty string `""`** (empty salt). `/etc/inittab` runs `::respawn:/sbin/getty -L ttyS000 115200 vt100 -n root -I "Auto login as root ..."`. |
| **High** | [rootfs_uclibc.tgz](file:///C:/RC/Hi3536D%20V100R001C01SPC010/Hi3536DV100_SDK_V1.0.1.0/package/rootfs_uclibc.tgz) → `/etc/passwd-` | Leftover backup file `root:ab8nBoH3mb8.g:0:0::/root:/bin/sh` (legacy 13-char DES-crypt hash with salt `ab`; not matched against 29,422 common embedded passwords, still an unnecessary legacy credential artifact). |
| **High** | [busybox](file:///C:/RC/Hi3536D%20V100R001C01SPC010/Hi3536DV100_SDK_V1.0.1.0/package/rootfs_uclibc/bin/busybox) (`config_v510_a7_softfp_neon`) | Compiled with `telnetd` (standalone + inetd), `ftpd`, `tftpd`, `httpd`, `inetd`, `nc` (`CONFIG_NC_SERVER=y`), `wget`, `ntpd`, `sendmail`, `crond`. **None are started automatically** by `/etc/init.d/rcS` (which runs only `S00devs`, `S01udev`, `S80network`), but if an OEM enables `telnetd` without fixing `/etc/passwd`, the blank root password yields instant remote root. |
| **High** | [u-boot-2010.06.tgz](file:///C:/RC/Hi3536D%20V100R001C01SPC010/Hi3536DV100_SDK_V1.0.1.0/package/osdrv/opensource/uboot/u-boot-2010.06.tgz) & [u-boot-hi3536dv100.bin](file:///C:/RC/Hi3536D%20V100R001C01SPC010/Hi3536DV100_SDK_V1.0.1.0/package/image_uclibc/u-boot-hi3536dv100.bin) | Unauthenticated U-Boot prompt (`hisilicon # `, `CONFIG_BOOTDELAY=1`, `CONFIG_ZERO_BOOTDELAY_CHECK=1` via `Ctrl+C`), `md`/`mw` memory read/write (`CONFIG_CMD_MEMORY`), TFTP (`192.168.1.10` / `serverip=192.168.1.2`, hardcoded MAC `00:00:23:34:45:66`), BootROM download handshake (`0x7a696a75` `"ziju"` magic in `start.S` for HiTool UART burning), and optional unsigned USB/SD auto-upgrade (`product/hiupdate/auto_update.c`, disabled by default via commented `/* #define CONFIG_AUTO_UPDATE 1 */`). |
| **Medium** | [S80network](file:///C:/RC/Hi3536D%20V100R001C01SPC010/Hi3536DV100_SDK_V1.0.1.0/package/rootfs_uclibc/etc/init.d/S80network) & `/root/.profile` | `S80network` runs `eval $cmd` on kernel cmdline `ip=` parameters (command injection if bootloader `bootargs` are attacker-controlled). `/root/.profile` automatically runs `/usr/sbin/nfsroot`, which parses `nfsroot=` from `/proc/cmdline` and `chroot`s into an unauthenticated NFS share if present. |
| **Medium** | [reg-tools-1.0.0](file:///C:/RC/Hi3536D%20V100R001C01SPC010/Hi3536DV100_SDK_V1.0.1.0/package/osdrv/tools/board/reg-tools-1.0.0) & [libmpi.so](file:///C:/RC/Hi3536D%20V100R001C01SPC010/Hi3536DV100_SDK_V1.0.1.0/package/mpp/lib/libmpi.so) | `btools` (`himm`/`himd`/`hiddrs`/`himc`) provides raw physical memory R/W via `/dev/mem` (not pre-installed in `rootfs_uclibc.tgz`, but built by `osdrv`). Furthermore, `libmpi.so` and all audio libraries (`libVoiceEngine.so`, `libaac*.so`, `libhive_*.so`) open `/dev/mem` directly, forcing vendor apps to run as `root` or with `CAP_SYS_RAWIO`. |
| **Low (PC Tool)** | [hiregbin-v5.0.0.tgz](file:///C:/RC/Hi3536D%20V100R001C01SPC010/Hi3536DV100_SDK_V1.0.1.0/package/osdrv/tools/pc/uboot_tools/hiregbin-v5.0.0.tgz) | Offline PC build tool (converts register `.xlsm` to `reg.bin`). `hiregbin.jar` has **zero** network/exec/JNDI code, **but** bundles **`log4j-core-2.1.jar`** (CVE-2021-44228 Log4Shell) and an EOL 2017 JRE. Do not feed untrusted `.xlsm` files into it. |

> [!NOTE]
> HiSilicon explicitly acknowledges these dev-mode settings in [XVR SDK Security Technology White Paper.pdf](file:///C:/RC/Hi3536D%20V100R001C01SPC010/Hi3536DV100_SDK_V1.0.1.0/en/02.only%20for%20reference/software/XVR%20SDK%20Security%20Technology%20White%20Paper.pdf) (§2.1–2.5), instructing OEMs to revert `getty.c`, set a root password, disable `telnetd`/`tftpd`, delete `btools`/`himm`, disable U-Boot UART/network/`Ctrl+C`/bare-chip burning, and remove JTAG before mass production.

### 1.2 Proof of Zero Call-Home Across Every Binary & Source Layer
Every component in `package/` was systematically audited:
1. **Closed-source kernel modules ([package/mpp/ko/](file:///C:/RC/Hi3536D%20V100R001C01SPC010/Hi3536DV100_SDK_V1.0.1.0/package/mpp/ko) — 21 proprietary `.ko` + 3 open-source `.ko`):**
   - Full ELF `.symtab` import inspection via `pyelftools`: **0 socket, netfilter, `sk_buff`, `dev_queue_xmit`, `call_usermodehelper`, `commit_creds`, or credential-tampering symbols imported** in any `.ko` module.
   - String audit across all 24 `.ko` modules: **0 domain names, 0 external IP addresses, 0 URLs.** (Note: `hi3536dv100_tde.ko` contains `wgetphy`/`wgetvrt`/`wgetfreenum`, which are TDE memory-pool getter names, not HTTP `wget`; `hi3536dv100_hdmi.ko` contains `RawGet`, an EDID getter.)
   - Only `/proc` interfaces exposed: `/proc/vfmw`, `/proc/vfmw_prn`, `/proc/umap/*`, `/proc/media-mem`.
2. **Closed-source userspace libraries ([package/mpp/lib/](file:///C:/RC/Hi3536D%20V100R001C01SPC010/Hi3536DV100_SDK_V1.0.1.0/package/mpp/lib) — 19 `.so` + `.a`):**
   - Full ELF `.dynsym` import inspection: **0 network/socket/DNS/HTTP/`system`/`popen`/`exec` symbols imported.** Only `libdnvqe.so` and `libupvqe.so` call `dlopen` (to load sibling `libhive_*.so` audio voice-enhancement modules).
   - String audit: **0 domains, 0 IPs, 0 URLs.** Only local `/dev/*` media nodes (`/dev/vdec`, `/dev/vo`, `/dev/vgs`, `/dev/vpss`, `/dev/mmz_userdev`, `/dev/mem`, `/dev/hdmi`, `/dev/hi_tde`, etc.).
3. **Linux kernel patch & prebuilt `uImage` ([hi3536dv100_for_linux-4.9.y.patch](file:///C:/RC/Hi3536D%20V100R001C01SPC010/Hi3536DV100_SDK_V1.0.1.0/package/osdrv/opensource/kernel/hi3536dv100_for_linux-4.9.y.patch), [hi3536dv100_diff_from_last_released.patch](file:///C:/RC/Hi3536D%20V100R001C01SPC010/Hi3536DV100_SDK_V1.0.1.0/package/osdrv/opensource/kernel/hi3536dv100_diff_from_last_released.patch), [uImage_hi3536dv100](file:///C:/RC/Hi3536D%20V100R001C01SPC010/Hi3536DV100_SDK_V1.0.1.0/package/image_uclibc/uImage_hi3536dv100)):**
   - Scanned all 125,000+ added lines in the 3.5 MB kernel patch and decompressed the 6.38 MB `vmlinux` inside `uImage_hi3536dv100` (`Linux version 4.9.37 (pub@BVT-SDK-SERVER1) (gcc version 6.2.1 20161016 (Hisilicon_v510_20171125))`).
   - **Zero** suspicious URLs, external IPs, `call_usermodehelper`, hidden syscalls, or network hooks. (Only `127.0.0.1`, `http://ata.wiki.kernel.org`, and `http://www.aleph1.co.uk/yaffs/` in Kconfig.)
4. **Open-source SDK drivers, OSAL, samples, tools, rootfs & PC tools:**
   - Audited all 179 source/script files in `package/drv/`, `package/osal/`, `package/mpp/{sample,tools,component,extdrv,ko/load3536dv100}`, `package/osdrv/tools/`, `scripts/`. Only `system()` call is `mkdir jpeg%d` in `sample_region.c:2069`.
   - Inspected `busybox-1.26.2/networking/ftpd.c:1173` (`/* Our secret backdoor to ls */` — standard upstream BusyBox comment for invoking internal `ls_main`) and `telnet.c` (`FEATURE_TELNET_AUTOLOGIN` — standard upstream RFC 1572 client flag).
   - Audited `udevd`, `udevadm`, `mke2fs`, `nand_product`, `usbdev-hotplug.sh`, `firmware.sh`, and verified prebuilt `rootfs_hi3536dv100_64k.jffs2` has no hidden extra binaries beyond `rootfs_uclibc.tgz`.
   - Decompiled all 22 VBA modules inside [Hi3536D-DEMO-uboot-DDR3_1600M-16bit-512MB-A7_850M_AXI_200M.xlsm](file:///C:/RC/Hi3536D%20V100R001C01SPC010/Hi3536DV100_SDK_V1.0.1.0/package/osdrv/tools/pc/uboot_tools/Hi3536D-DEMO-uboot-DDR3_1600M-16bit-512MB-A7_850M_AXI_200M.xlsm): benign register-table generator (`Workbook_Open` populates Flash Type dropdowns; `main`/`SelBinFileForm` writes local binary register tables for U-Boot; zero shell/network calls).

---

## 2. Why a Single-Core ARMv7 CPU (Cortex-A7 @ 850 MHz) Can Handle 8 CCTV Streams

The Hi3536D V100 has only a **single-core ARM Cortex-A7 @ 850 MHz** (32 KB L1 I/D, 128 KB L2, NEON/FPU, 16-bit DDR3/DDR3L-1600 up to 512 MB, 1.6 W typical SoC power). It handles 8-channel CCTV NVRs (such as the Techage N6708G5) because **the ARM CPU never decodes, scales, composites, or encodes a single pixel of video.** It acts purely as a lightweight control-plane & I/O coordinator while dedicated fixed-function silicon ASICs do 100% of the media heavy lifting via zero-copy DMA.

### 2.1 Hardware Pipeline Architecture (From [Data Sheet.pdf](file:///C:/RC/Hi3536D%20V100R001C01SPC010/Hi3536DV100_SDK_V1.0.1.0/en/00.hardware/chip/Hi3536D%20V100%20H.265%EF%BC%8FH.264%20Decoder%20Processor%20Data%20Sheet.pdf) §1.2–1.3)

```mermaid
flowchart LR
    IPC["8x IP Cameras (LAN)"] -->|100M FE + TSO/UFO| FEMAC["FEMAC + PHY (0x10010000)"]
    FEMAC -->|8x 1080p Mainstream (No Decode!)| SATA["SATA 2.0 AHCI DMA -> HDD"]
    FEMAC -->|8x D1 Substream or 2-4x 1080p| VDH["VDH ASIC H.265/H.264 Decoder (0x13200000)"]
    VDH -->|Zero-Copy MMZ DMA| VGS["VGS ASIC Scaling / OSD / Cover (0x13100000)"]
    VGS -->|Zero-Copy MMZ DMA| VDP["VDP / VOU 16-Picture Compositor (0x13020000)"]
    TDE["TDE 2D Blitter + HiFB GUI (0x13130000)"] --> VDP
    VGS -->|Snapshot YUV| JPGE["JPGE ASIC JPEG Encoder (0x13120000)"]
    VDP --> OUT["HDMI 1.4b + VGA (1080p@60fps)"]
    A7["ARM Cortex-A7 @ 850 MHz"] -.->|Control Registers, RTSP/TCP Sockets, Audio, UI| FEMAC
    A7 -.->|HI_MPI_SYS_Bind Control Plane Only| VDH
```

### 2.2 Five Engineering Reasons It Works Effortlessly

1. **Dedicated Fixed-Function Media ASICs (Zero CPU Pixel Math):**
   - **VDH (`0x1320_0000`, `VDEC_MAX_CHN_NUM = 32`):** Hardware H.265 Main Profile L4.1 / H.264 High Profile L4.2 decoder capable of **4×1080p@20–21 fps** or **4×960p@30 fps** or **8×D1@30 fps** simultaneously in silicon (plus **JPGD `0x1311_0000`** for 8×720p@20 fps / 4×1080p@25 fps JPEG decoding, and **JPGE `0x1312_0000`** for hardware JPEG snapshots).
   - **VGS (`0x1310_0000`):** Hardware scaling (1/15× to 16×), rotation, OSD (`OverlayEx`), and privacy masking (`CoverEx`) — measured at **4×1080p@35–64 fps** scaling and **759–803 fps** for D1 OSD/Cover! (On Hi3536D, VPSS hardware was removed to save die cost and `hi3536dv100_vpss.ko` dispatches directly to the VGS ASIC.)
   - **VDP / VOU (`0x1302_0000`):** Hardware video compositor supporting **up to 16-picture split-screen** on one HD video layer + PIP layer + ARGB8888 GUI layer + 256×256 hardware cursor, driving simultaneous **HDMI 1.4b + VGA @ 1080p60** directly from DDR.
   - **TDE (`0x1313_0000`):** Hardware 2D blitter & alpha-blender for the NVR GUI (`hifb.ko`).
2. **Dual-Stream NVR Architecture (The Real Secret of 8-Channel NVRs):**
   - **Recording requires ZERO decoding:** The NVR receives 8×1080p@30 fps mainstreams over Ethernet (~48 Mbit/s = 6 MB/s) and writes the compressed H.265/H.264 NAL units straight to the SATA HDD via AHCI DMA (the Hi3536D SATA controller sustains **44.7 MB/s write / 105 MB/s read**).
   - **8-split live preview decodes SUB-STREAMS:** On a 1920×1080 monitor split into 8–9 tiles, each tile is only ~640×360 pixels, so decoding 1080p for all 8 tiles would be wasted work. Instead, the NVR decodes **8×D1 (720×576)@30 fps substreams** in VDH for the 8-grid live view, and only switches VDH to decode **1–4×1080p mainstreams** when the user double-clicks a camera full-screen or plays back 2–4 channels!
3. **Zero-Copy Hardware-to-Hardware Binding (`MMZ` + `HI_MPI_SYS_Bind`):**
   - As seen in [load3536dv100](file:///C:/RC/Hi3536D%20V100R001C01SPC010/Hi3536DV100_SDK_V1.0.1.0/package/mpp/ko/load3536dv100), Linux OS gets only **64–96 MB** of the 512 MB DDR3, while **416–448 MB** is dedicated to **MMZ** (physically contiguous DMA pools).
   - `HI_MPI_SYS_Bind` chains `VDEC → VPSS(VGS) → VO` directly via physical buffer pointers in MMZ. Decoded YUV frames never cross into CPU cache or userspace (`memcpy` count = 0). From [Hi3536DV100 Memory Usage Statistics Report.xlsx](file:///C:/RC/Hi3536D%20V100R001C01SPC010/Hi3536DV100_SDK_V1.0.1.0/en/02.only%20for%20reference/software/Hi3536DV100%20Memory%20Usage%20Statistics%20Report.xlsx), `8xD1` playback uses only **53.4 MB MMZ + 1.37 MB OS RAM** (and `4x1080p@20` uses **107.2 MB MMZ + 1.37 MB OS RAM**).
4. **Hardware Network & Storage Offload (TSO / UFO / AHCI DMA / QoS DDR Arbiter):**
   - Integrated Fast Ethernet MAC (`hisi_femac`) implements **hardware TSO (TCP Segmentation Offload)** and **UFO (UDP Fragmentation Offload)** — slashing CPU usage at 100 Mbps TX from **26.82% → 12.36% (TCP)** and **18.30% → 5.31% (UDP)**.
   - The DDR controller (`sys_config_ctrl` QoS registers in DTS) prioritizes real-time `AIAO`/`VDP`/`VDH`/`VGS` DMA bursts over CPU/SATA/ETH so video never tears even under 50% DDR load.

### 2.3 Measured Benchmarks (From [Performance Test Report.doc](file:///C:/RC/Hi3536D%20V100R001C01SPC010/Hi3536DV100_SDK_V1.0.1.0/en/02.only%20for%20reference/test%20report/Hi3536D%20V100R001C0XSPC010%20Performance%20Test%20Report.doc))

| Real-World NVR Test Scenario (H.265 SmartP) | Network RX + Forward | HDD I/O | Hardware Decode (VDH) + Output (VDP) | Avg DDR Usage | **ARM Cortex-A7 CPU Usage** |
| :--- | :--- | :--- | :--- | :---: | :---: |
| **8-ch 1080p30 + 8-ch D1@30 Preview** | 56 Mbps RX + 48 Mbps FWD | 8×1080p write | **8×D1@30fps** + 8-split 1080p60 + 8×D1 JPEG + 8×OSD + audio | 42.42% | **61.70%** |
| **8-ch 1080p30 + 8-ch D1@30 Playback** | 56 Mbps RX + 48 Mbps FWD | 8×1080p write + 2×1080p read | **2×1080p@30fps** + 2-split 1080p60 + 2×1080p JPEG + 2×OSD + audio | 50.93% | **61.00%** |
| **4-ch 1080p20 Playback** | 32 Mbps RX + 32 Mbps FWD | 4×1080p write + 4×1080p read | **4×1080p@20fps** + 4-split 1080p60 + 4×1080p JPEG + 4×OSD + audio | 46.10% | **37.00%** |

---

## 3. Audit of `en/` Documentation Directory

**Path:** `C:\RC\Hi3536D V100R001C01SPC010\Hi3536DV100_SDK_V1.0.1.0\en`  
**Totals:** **62 files** (68.45 MB): 45 `.pdf`, 5 `.doc`, 2 `.xls`, 4 `.xlsx`, 3 `.txt`, plus subfolders `00.hardware/`, `01.software/`, and `02.only for reference/`.

### 3.1 Security & Integrity Verdict: **CLEAN (Authentic Official HiSilicon Docs, With 4 Notable Artifacts)**

Every single `.pdf`, `.doc`, `.xls`, and `.xlsx` in `en/` was scanned for VBA macros, PDF JavaScript/Launch/OpenAction triggers, embedded OLE executables, external URLs, and format anomalies. **No malware or exploits were found.** Four items that commonly trigger AV/forensic flags were individually extracted and verified:

| File in `en/` | Anomaly Detected | Forensic Verification |
| :--- | :--- | :--- |
| [Hi3536D V100R001C01SPC010 Virus Scan Report.doc](file:///C:/RC/Hi3536D%20V100R001C01SPC010/Hi3536DV100_SDK_V1.0.1.0/en/Hi3536D%20V100R001C01SPC010%20Virus%20Scan%20Report.doc) | Not an OLE2 `.doc` binary | It is a **Word 2003 WordML XML** document (`macrosPresent="no"`, `embeddedObjPresent="no"`, `ocxPresent="no"`), generated by Huawei's automated "Virus Scan Cloud Report" on `2017-12-13`, logging `OK` across 5 engines (**Kav, Avira, Symantec, McAfee, OSCE**). Clean. |
| [Hi3536D V100R001 Deliverable List.xls](file:///C:/RC/Hi3536D%20V100R001C01SPC010/Hi3536DV100_SDK_V1.0.1.0/en/Hi3536D%20V100R001%20Deliverable%20List.xls) & [Compatibility Test Report.xls](file:///C:/RC/Hi3536D%20V100R001C01SPC010/Hi3536DV100_SDK_V1.0.1.0/en/02.only%20for%20reference/test%20report/Hi3536D%20V100R001C01SPC010%20Compatibility%20Test%20Report%20%EF%BC%88only%20to%20reference%EF%BC%89.xls) | **Contains VBA Macros** | Decompressed all VBA modules via MS-OVBA `dir` `MODULEOFFSET`: `Deliverable List.xls` has only a 79-line `frmReleaseScope` listbox dialog (`cmdOK_Click`/`cmdCancel_Click`); `Compatibility Test Report.xls` has only `Worksheet_Change`/`Worksheet_SelectionChange` cell dropdown helpers and empty `模块1`–`模块6`. **Zero** `Shell`, `WScript`, `CreateObject`, file I/O, network, or `Workbook_Open` calls. |
| [BSP FAQs.doc](file:///C:/RC/Hi3536D%20V100R001C01SPC010/Hi3536DV100_SDK_V1.0.1.0/en/02.only%20for%20reference/software/BSP%20FAQs.doc) & [NAND SPL Porting Description.doc](file:///C:/RC/Hi3536D%20V100R001C01SPC010/Hi3536DV100_SDK_V1.0.1.0/en/02.only%20for%20reference/software/NAND%20SPL%20Porting%20Description.doc) | **Embedded OLE Packages (including an 819 KB ELF binary!)** | `BSP FAQs.doc` embeds 7 reference attachments: `getlibs-all.deb` (6.5 KB), `usb-key-mouse.zip` (`evtest.c`), `amba-pl011.c` (52.8 KB), `Start.s`, `hi35xx_dev_host.c`, `hisi_motor.rar`, and **`top` (819,352 B ARM ELF BusyBox binary)**. `NAND SPL Porting Description.doc` embeds `nand_spl_19v100.tar.gz` (33.9 KB). Also leaks internal Huawei paths (`\\10.67.212.153\sying\...` in `BSP FAQs.doc`, `C:\Users\h00256873\...` in `Performance Test Report.doc`, and `wcyuan@bvt-bsp:...` in `System Tailoring Application Notes.pdf`). Benign FAQ reference attachments, not Windows droppers. |
| [Hi3536D V100 H.265/H.264 Decoder Processor Data Sheet.pdf](file:///C:/RC/Hi3536D%20V100R001C01SPC010/Hi3536DV100_SDK_V1.0.1.0/en/00.hardware/chip/Hi3536D%20V100%20H.265%EF%BC%8FH.264%20Decoder%20Processor%20Data%20Sheet.pdf) | Raw byte scan matched `/JS` (4×), `/AA` (1×), `/OpenAction` | Verified every PDF object xref: `/JS` and `/AA` byte sequences occur **exclusively inside compressed binary Flate image/page streams** (false positives). Catalog `/OpenAction` is benign `[ 70 0 R /FitH 842 ]`. Zero PDF JavaScript, `/Launch`, `/SubmitForm`, or embedded files across all 45 PDFs. All links point only to `hisilicon.com`, `kernel.org`, `oracle.com`, and `msdn.microsoft.com`. |

### 3.2 Completeness Check vs. `Deliverable List.xls`
`en/` contains the **complete English documentation and test report suite** (hardware brief + 815-page full datasheet, pinout `.xlsx`, 1,612-page `HiMPP V3.0 Reference`, `XVR SDK Security Technology White Paper`, `Performance`/`Power`/`Compatibility`/`Memory` reports, and 9 hardware SI unit test reports).  
Items listed in `Deliverable List.xls` that are **intentionally omitted from `en/`** (normally delivered in separate top-level folders): hardware CAD/EDA files (`.bsdl`, `.ibs`, `.brd`, `.pcb`, `.DSN`, `SCH.pdf`, `BOM`), Windows PC decoding SDK binaries (`Hi_H.264/H.265/MJPEG_DEC_SDK`, `Hi35xx_VOICESDK`), `HiTool` Windows installer, and the cross-compiler tarballs (`arm-hisiv510-linux.tgz` / `arm-hisiv610-linux.tgz`).

---

## 4. Can Vendor Software Run on `ubis/openwrt` (`feature/add-hisi35xx-target`)?

**Target Audited:** `https://github.com/ubis/openwrt/tree/feature/add-hisi35xx-target/target/linux/hisilicon` (last commit `1f26923eae`, 2019-12-28; targets `hi3536dv100` / `Techage N6708G5 8 CHANNEL NVR`).

### Executive Verdict
- **Out of the box (as-is build):** **NO.** Neither the closed-source HiSilicon MPP kernel drivers (`hi3536dv100_*.ko`) nor the vendor userspace binaries (`libmpi.so` + NVR app) will load or execute without modifications.
- **With targeted engineering work:** **YES, it is realistically achievable** — because `ubis` already ported almost the entire HiSilicon 4.9 BSP (all 10 clocks, `hi_dmac_map_area`, `hidmac`, `hisi_femac`, `sata`, `i2c`, `rtc`, `gpio`, and **48 of 50 DTSI nodes including every `media` node**: `osal`, `sys`, `vdec`, `vgs`, `vou`, `tde`, `jpgd`, `jpege`, `audio`, `cipher`, `hiir`, `sys_config_ctrl`) and even matched HiSilicon's critical ABI Kconfig flags (`CONFIG_SMP=n`, `CONFIG_PREEMPT_NONE=y`, `CONFIG_MODVERSIONS=n`, `CONFIG_DEBUG_MUTEXES=y`, `CONFIG_FRAME_POINTER=y`, `CONFIG_FB=y`, `CONFIG_SLUB=y`).

### 4.1 Exact Compatibility Matrix (SDK vs. `ubis/openwrt`)

| Layer / Check | HiSilicon SDK (`V1.0.1.0`) | `ubis/openwrt` (`feature/add-hisi35xx-target`) | Compatible? | Blocker & Required Fix |
| :--- | :--- | :--- | :---: | :--- |
| **Linux Kernel Version & `vermagic`** | `4.9.37 mod_unload ARMv7 p2v8 ` | **`4.9.207`** (`include/kernel-version.mk`), `# CONFIG_MODULE_STRIPPED is not set`, `# CONFIG_MODULE_FORCE_LOAD is not set` | **NO** | `insmod` immediately rejects all 21 closed-source `.ko` blobs (`Invalid module format`). Fix: **pin OpenWrt to 4.9.37** (safest), OR enable `CONFIG_MODULE_STRIPPED=y` (which bypasses `vermagic` in OpenWrt's `204-module_strip.patch`) / `CONFIG_MODULE_FORCE_LOAD=y` / binary-patch `.modinfo` `vermagic`. |
| **Closed-Source `.ko` Kernel ABI** | 21 proprietary `.ko` modules (`this_module_size = 384 B`). 19 of 21 wrap almost everything behind open-source `hi_osal.ko`; **`hifb.ko` imports 34 raw kernel/FB symbols directly** (`register_framebuffer`, `fb_pan_display`, `prepare_to_wait_event`, `kmalloc_caches`, etc.). | Same `CONFIG_SMP=n`, `CONFIG_PREEMPT_NONE=y`, `CONFIG_DEBUG_MUTEXES=y`, `CONFIG_KALLSYMS=y`, `CONFIG_FB=y`, `CONFIG_CPU_CACHE_V7=y`; **adds `CONFIG_CPU_SPECTRE=y` & `CONFIG_HARDEN_BRANCH_PREDICTOR=y`** + 170 stable patches (`4.9.37 → 4.9.207`). | **PARTIAL / RISKY** | Open-source `hi_osal.ko`, `sys_config.ko`, `cipher`, `wtdg`, `hiir` can be recompiled cleanly for 4.9.207. Proprietary `.ko`s may load once `vermagic` is handled, **but** any struct drift between 4.9.37 and 4.9.207 (especially in `struct module`, `struct fb_info` for `hifb.ko`, or `struct ctl_table` for `base.ko`) will cause a kernel oops unless pinned to 4.9.37. |
| **DTS Media Nodes & Clocks** | 50 nodes in `hi3536dv100.dtsi`, 10 clocks in `clk-hi3536dv100.c`, `hi_dmac_map_area` exported. | **All 48 non-flash nodes identical** (all `media/*` nodes + IRQs + regs present), all 10 clocks present, `305-hisilicon_dmac_map_area.patch` present. | **YES** | Already ported by `ubis` directly from the 4.9.37 SDK patch! |
| **Pinmux (`pinctrl-single`)** | `CONFIG_PINCTRL_SINGLE=y` | `CONFIG_PINCTRL=y`, **`CONFIG_PINCTRL_SINGLE` MISSING** | **NO** | `sys_config.ko` (`devm_pinctrl_get` on `pmux@120F0000`) will fail to configure audio/peripheral pinmux until `CONFIG_PINCTRL_SINGLE=y` is enabled. |
| **Flash / Storage Drivers** | SPI-NOR (`hisfc`) + SPI-NAND (`hifmc100`) + `YAFFS2` + `JFFS2`/`UBIFS` | **SPI-NOR ONLY** (`CONFIG_SPI_HISI_SFC=y`, `CONFIG_MTD_SPI_NOR=y`); `CONFIG_MTD_NAND=n`, no `YAFFS2`, no `HiFMC` NAND. | **BOARD-DEP.** | Works on SPI-NOR NVRs (like 16 MB SPI-NOR Techage N6708G5); **cannot boot/mount flash** on SPI-NAND/YAFFS2 boards. |
| **MMZ Physical RAM Reservation** | U-Boot `bootargs` sets `mem=64M` or `mem=96M`; remaining 416–448 MB reserved for `hi_osal.ko mmz=...` | `hi3536dv100-demb.dts` allocates full 512 MB (`reg = <0x80000000 0x20000000>`) to Linux, with `CONFIG_ARM_ATAG_DTB_COMPAT_CMDLINE_FROM_BOOTLOADER=y`. | **CONDITIONAL** | Must preserve `mem=64M` (or `96M`) in U-Boot `bootargs` (or shrink DTS `memory` node); otherwise `hi_osal.ko` MMZ collides with Linux RAM and crashes. |
| **Userspace C Library & Float ABI** | **`uClibc-0.9.33.2`** (`ld-uClibc.so.0`, `libc.so.0`) + **`-mfloat-abi=softfp`** (`ELF e_flags=0x5000200`; or `glibc-2.24` on `hisiv610`). | **`musl`** (`ld-musl-armhf.so.1`) + **`-mfloat-abi=hard`** (`FEATURES:=... fpu` → `rules.mk` sets `-mfloat-abi=hard`). | **NO (Native)** / **YES (`chroot`)** | Vendor `libmpi.so` and NVR binaries **cannot** run natively against OpenWrt's `musl hardfp` `/lib`. **Workaround:** ARM Linux kernels execute `softfp` and `hardfp` EABI userspace interchangeably; place the vendor's `uClibc-0.9.33.2` `/lib` + `libmpi.so` + NVR app inside a **`chroot`** (e.g., `/opt/vendor`) on OpenWrt! |
| **OEM App Dependencies** | Vendor rootfs mounts `/mnt/mtd`, `/mnt/custom`, custom `/dev/*` (buzzer/EEPROM/crypto), runs app as `root` (`/dev/mem` access). | Standard OpenWrt squashfs/overlayfs, no vendor init scripts or custom board `.ko`s. | **MANUAL** | Running a retail NVR app (e.g., Techage/Xiongmai `Sofia`) additionally requires bind-mounting its flash config/web partitions and porting any non-HiSilicon OEM board drivers (crypto/RTC/front-panel/watchdog). |

### 4.2 Practical Recipe to Run Vendor Software on `ubis/openwrt`
1. **Kernel:** Either downgrade `ubis/openwrt`'s `LINUX_VERSION-4.9` to **`.37`** (recommended for 100% closed-source `.ko` ABI safety) *or* enable `CONFIG_MODULE_STRIPPED=y` / `CONFIG_MODULE_FORCE_LOAD=y` and test `hifb.ko` stability on `4.9.207`. Also add **`CONFIG_PINCTRL_SINGLE=y`** (and `CONFIG_FB_NOTIFY=y`) to `target/linux/hisilicon/config-4.9`.
2. **Open-source HiSilicon modules:** Cross-compile `package/osal/` (`hi_osal.ko`), `package/drv/sys_config/` (`sys_config.ko`), `cipher`, `wtdg`, and `hisi-irda` against the OpenWrt kernel build tree.
3. **Memory split:** Pass `mem=96M` (or `mem=64M`) in U-Boot `bootargs` and load `hi_osal.ko mmz=anonymous,0,0x86000000,416M anony=1` followed by the `load3536dv100` module load order.
4. **Userspace isolation:** Run OpenWrt natively in `musl hardfp`, and mount the vendor's `uClibc-0.9.33.2` libraries (`ld-uClibc.so.0`, `libc.so.0`, `libgcc_s.so.1`, `libstdc++.so.6`, `libmpi.so`, etc.) + vendor NVR binary inside a **`chroot`** with `/dev`, `/proc`, `/sys`, and the vendor config partition bind-mounted.
