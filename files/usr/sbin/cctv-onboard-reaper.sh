#!/bin/sh
# Automatically revokes expired single-IP Camera LAN onboarding rules
DIR="/tmp/cctv_onboard"
[ -d "$DIR" ] || exit 0

NOW=$(date +%s)
CHANGED_FW=0
CHANGED_DHCP=0
REMAINING=0

for f in "${DIR}"/*.meta; do
	[ -f "$f" ] || continue
	IFS='|' read -r IP MAC EXPIRES FW_KEY DHCP_KEY < "$f"
	if [ -z "$EXPIRES" ] || [ "$NOW" -ge "$EXPIRES" ]; then
		if [ -n "$FW_KEY" ]; then
			uci -q delete "firewall.cctv_onboard_${FW_KEY}" || true
			uci -q delete "firewall.cctv_onboard_dns_${FW_KEY}" || true
			CHANGED_FW=1
		fi
		if [ -n "$DHCP_KEY" ]; then
			uci -q delete "dhcp.${DHCP_KEY}" || true
			CHANGED_DHCP=1
		fi
		rm -f "$f"
		logger -t cctv-nvr "Onboarding window expired for ${IP} — locked back to air-gapped Camera LAN"
	else
		REMAINING=$((REMAINING + 1))
	fi
done

if [ "$REMAINING" -eq 0 ]; then
	# Clean up temporary DHCP tag section & reaper cron when no windows remain
	if uci -q get dhcp.cctv_onboard_tag >/dev/null 2>&1; then
		uci -q delete dhcp.cctv_onboard_tag || true
		CHANGED_DHCP=1
	fi
	if [ -f /etc/crontabs/root ]; then
		grep -v '# cctv-nvr-onboard$' /etc/crontabs/root > /etc/crontabs/root.tmp 2>/dev/null || true
		mv /etc/crontabs/root.tmp /etc/crontabs/root
		/etc/init.d/cron reload >/dev/null 2>&1 || true
	fi
fi

if [ "$CHANGED_FW" -eq 1 ]; then
	uci commit firewall
	/etc/init.d/firewall reload >/dev/null 2>&1 || true
fi
if [ "$CHANGED_DHCP" -eq 1 ]; then
	uci commit dhcp
	/etc/init.d/dnsmasq reload >/dev/null 2>&1 || true
fi
exit 0
