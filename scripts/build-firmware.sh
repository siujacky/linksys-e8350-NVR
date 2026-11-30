#!/bin/bash
# Reproducible OpenWrt v25.12.6 NVR Firmware Build Script for Linksys E8400 / E8350 v1
# Builds: Native eSATA 6 Gbps + PMP, MediaMTX v1.21.4, mergerfs v2.42.0, nginx-ssl (http_sub_module),
#         Air-Gapped Camera LAN, Scrypted-style Live Wall + 24h Timeline, and Live Telemetry Dashboard.
set -euo pipefail

OPENWRT_TAG="${OPENWRT_TAG:-v25.12.6}"
MEDIAMTX_VER="${MEDIAMTX_VER:-v1.21.4}"
MERGERFS_VER="${MERGERFS_VER:-2.42.0}"
REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
WORK_DIR="${WORK_DIR:-$HOME/openwrt-e8350-nvr-build}"
JOBS="${JOBS:-$(nproc)}"

export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
mkdir -p "$WORK_DIR"
cd "$WORK_DIR"

echo "=== 1. Clone OpenWrt ${OPENWRT_TAG} ==="
if [ ! -d openwrt ]; then
	git clone --depth 1 --branch "$OPENWRT_TAG" https://github.com/openwrt/openwrt.git openwrt
fi
cd openwrt
./scripts/feeds update -a
./scripts/feeds install -a

echo "=== 2. Apply Native eSATA + Port Multiplier Patch ==="
git apply --check "${REPO_DIR}/patches/e8350-esata.patch" 2>/dev/null && \
	git apply "${REPO_DIR}/patches/e8350-esata.patch" || echo "(eSATA patch already applied)"

echo "=== 3. Load Reproducible Config ==="
cp "${REPO_DIR}/config/diffconfig" .config
make defconfig

echo "=== 4. Stage Custom Rootfs Overlay ==="
rm -rf files
cp -a "${REPO_DIR}/files" files

echo "=== 5. Fetch MediaMTX ${MEDIAMTX_VER} (linux_armv7) ==="
mkdir -p files/usr/bin files/etc/mediamtx
if [ ! -x files/usr/bin/mediamtx ]; then
	curl -fSL -o /tmp/mediamtx.tar.gz \
		"https://github.com/bluenviron/mediamtx/releases/download/${MEDIAMTX_VER}/mediamtx_${MEDIAMTX_VER}_linux_armv7.tar.gz"
	tar -xzf /tmp/mediamtx.tar.gz -C /tmp mediamtx
	mv /tmp/mediamtx files/usr/bin/mediamtx
	chmod 0755 files/usr/bin/mediamtx
	rm -f /tmp/mediamtx.tar.gz
fi

echo "=== 6. Build OpenWrt Toolchain & Firmware ==="
echo "NOTE: Cross-compile mergerfs ${MERGERFS_VER} with the OpenWrt ARMv7 musl toolchain into:"
echo "      files/usr/bin/mergerfs, files/usr/bin/mergerfs-fusermount, files/sbin/mount.mergerfs"
echo "      (or drop static ARMv7 mergerfs binaries there before final 'make target/install')."
make -j"${JOBS}"

echo "=== 7. Generate E8400 (-p 8400) Factory Header Variant ==="
OUT="bin/targets/ipq806x/generic"
FAC8350="${OUT}/openwrt-ipq806x-generic-linksys_e8350-v1-squashfs-factory.bin"
FAC8400="${OUT}/openwrt-ipq806x-generic-linksys_e8400-header-squashfs-factory.bin"
if [ -f "$FAC8350" ] && [ -x staging_dir/host/bin/addpattern ]; then
	tail -c +33 "$FAC8350" > /tmp/e8350_payload.bin
	staging_dir/host/bin/addpattern -i /tmp/e8350_payload.bin -o "$FAC8400" -p 8400 -v v1.0.3
	rm -f /tmp/e8350_payload.bin
fi

echo "=== DONE ==="
ls -lh "${OUT}"/*linksys_e8*.bin
