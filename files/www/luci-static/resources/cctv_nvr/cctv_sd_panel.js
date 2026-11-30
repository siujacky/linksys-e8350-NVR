'use strict';
'require baseclass';
'require rpc';
'require ui';
'require dom';

var callSdStatus = rpc.declare({ object: 'luci.cctv_nvr', method: 'cctv_sd_status', params: ['section'], expect: {} });
var callSdPtz = rpc.declare({ object: 'luci.cctv_nvr', method: 'cctv_sd_ptz', params: ['section', 'action', 'speed'], expect: {} });
var callSdSetConfig = rpc.declare({ object: 'luci.cctv_nvr', method: 'cctv_sd_set_config', params: ['section', 'params'], expect: {} });
var callSdUnadopt = rpc.declare({ object: 'luci.cctv_nvr', method: 'cctv_sd_unadopt', params: ['section', 'clear_auth', 'remove_from_nvr'], expect: {} });

return baseclass.extend({
	openManageModal: function(section, displayName, webrtcUrl) {
		var self = this;
		var bodyEl = E('div', { 'style': 'min-height:180px' },
			E('p', { 'class': 'spinning' }, _('Connecting to managed cctv-sd camera...')));

		ui.showModal(_('Manage Camera — ') + (displayName || section), [
			bodyEl,
			E('div', { 'class': 'right', 'style': 'margin-top:14px' }, [
				webrtcUrl ? E('a', { 'class': 'btn cbi-button-action', 'href': webrtcUrl, 'target': '_blank', 'style': 'margin-right:8px' }, _('Open Live WebRTC ↗')) : '',
				E('button', { 'class': 'btn', 'click': ui.hideModal }, _('Done'))
			])
		]);

		function loadAndRender() {
			callSdStatus(section).then(function(res) {
				if (!res || res.code !== 0) {
					dom.content(bodyEl, E('div', { 'style': 'padding:14px;color:#d70015' }, [
						E('strong', {}, _('Could not reach camera: ')),
						E('span', {}, (res && res.output) || _('Timeout or authentication error.'))
					]));
					return;
				}
				var st = res.status || {};
				var cf = res.config || {};
				var db = res.debug || {};
				var ptzMsg = E('span', { 'style': 'font-size:12px;color:#6e6e73;margin-left:8px' },
					'Pan ' + (st.pan_steps || 0) + ' · Tilt ' + (st.tilt_steps || 0) +
					(st.ptz_calibrated ? ' · Calibrated' : ' · Not calibrated'));

				function sendPtz(act) {
					ptzMsg.textContent = _('Sending ') + act + '...';
					callSdPtz(section, act, 0.6).then(function(r) {
						ptzMsg.textContent = (r && r.output) || act;
					});
				}

				function makeDirBtn(label, moveAct) {
					var b = E('button', {
						'type': 'button',
						'class': 'btn',
						'style': 'min-width:68px;min-height:38px;border-radius:10px;font-weight:600'
					}, label);
					b.addEventListener('pointerdown', function(ev) { ev.preventDefault(); sendPtz(moveAct); });
					b.addEventListener('pointerup', function() { sendPtz('stop'); });
					b.addEventListener('pointerleave', function() { if (b._pressed) { b._pressed = false; sendPtz('stop'); } });
					b.addEventListener('pointerdown', function() { b._pressed = true; });
					b.addEventListener('pointerup', function() { b._pressed = false; });
					return b;
				}

				var lockPill = res.webui_locked
					? E('span', { 'style': 'background:rgba(52,199,89,0.16);color:#1f8a3b;padding:3px 10px;border-radius:980px;font-size:12px;font-weight:600' },
						_('Camera Web UI Locked (Managed by NVR)'))
					: E('span', { 'style': 'background:rgba(255,149,0,0.16);color:#b85d00;padding:3px 10px;border-radius:980px;font-size:12px;font-weight:600' },
						_('Managed (Camera Web UI Unlocked)'));

				// Settings controls
				var trackChk = E('input', { 'type': 'checkbox' }); if (cf.tracking || st.tracking) trackChk.checked = true;
				var boxChk = E('input', { 'type': 'checkbox' }); if (cf.highlight || st.highlight) boxChk.checked = true;
				var ledChk = E('input', { 'type': 'checkbox' }); if (cf.led) ledChk.checked = true;
				var panInvChk = E('input', { 'type': 'checkbox' }); if (cf.pan_invert || st.pan_invert) panInvChk.checked = true;
				var tiltInvChk = E('input', { 'type': 'checkbox' }); if (cf.tilt_invert || st.tilt_invert) tiltInvChk.checked = true;
				var labelIn = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'maxlength': '24', 'value': cf.label || '', 'placeholder': 'OSD bottom-left text' });
				var ntpIn = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'value': cf.ntp || '10.10.20.1' });
				var tzIn = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'value': cf.tz || st.tz || 'UTC0' });

				var activeEvents = [];
				if (st.events) {
					Object.keys(st.events).forEach(function(k) { if (st.events[k]) activeEvents.push(k); });
				}

				var diagText = [
					'IP: ' + res.ip,
					'FW: ' + (st.firmware || cf.firmware || 'cctv-sd'),
					(db.wifi_rssi_dbm !== null && db.wifi_rssi_dbm !== undefined) ? ('Wi-Fi: ' + db.wifi_rssi_dbm + ' dBm') : (db.wifi_quality ? ('Wi-Fi: ' + db.wifi_quality + '%') : ''),
					db.wifi_linkspeed_mbps ? (db.wifi_linkspeed_mbps + ' Mbps') : '',
					db.watchdog ? ('WD: ' + db.watchdog) : '',
					activeEvents.length ? ('AI Active: ' + activeEvents.join(', ')) : 'AI: Idle'
				].filter(Boolean).join(' · ');

				dom.content(bodyEl, [
					// Status Strip
					E('div', { 'style': 'display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;margin-bottom:12px;padding:10px 12px;background:#f5f5f7;border-radius:12px' }, [
						lockPill,
						E('span', { 'style': 'font-size:12px;color:#6e6e73' }, diagText)
					]),

					// PTZ D-Pad Card
					E('div', { 'style': 'padding:12px 14px;border:1px solid rgba(0,0,0,0.08);border-radius:14px;margin-bottom:12px' }, [
						E('div', { 'style': 'display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px;margin-bottom:10px' }, [
							E('strong', { 'style': 'font-size:14px' }, _('Pan / Tilt Control (Hold Arrows)')),
							ptzMsg
						]),
						E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:18px;align-items:center;justify-content:space-between' }, [
							E('div', { 'style': 'display:grid;grid-template-columns:repeat(3,auto);gap:6px;align-items:center;justify-items:center' }, [
								E('span'), makeDirBtn('▲ Up', 'up'), E('span'),
								makeDirBtn('◀ Left', 'left'),
								E('button', { 'type': 'button', 'class': 'btn cbi-button-action', 'style': 'min-width:68px;min-height:38px;border-radius:10px', 'click': function() { sendPtz('home'); } }, '⌂ Home'),
								makeDirBtn('▶ Right', 'right'),
								E('span'), makeDirBtn('▼ Down', 'down'), E('span')
							]),
							E('div', { 'style': 'display:flex;flex-direction:column;gap:8px' }, [
								E('button', { 'type': 'button', 'class': 'btn', 'click': function() { sendPtz('stop'); } }, _('■ Stop Motor')),
								E('button', { 'type': 'button', 'class': 'btn cbi-button-action', 'click': function() { sendPtz('calibrate'); } }, _('Calibrate Pan/Tilt (~15s)')),
								E('button', { 'type': 'button', 'class': 'btn', 'click': loadAndRender }, _('Refresh Camera State'))
							])
						])
					]),

					// Camera Settings Card
					E('div', { 'style': 'padding:12px 14px;border:1px solid rgba(0,0,0,0.08);border-radius:14px;margin-bottom:12px' }, [
						E('strong', { 'style': 'display:block;font-size:14px;margin-bottom:8px' }, _('Camera Settings (Applied Directly via NVR)')),
						E('table', { 'class': 'table' }, [
							E('tr', { 'class': 'tr' }, [E('td', { 'class': 'td', 'width': '42%' }, _('Auto-Tracking & AI Boxes')), E('td', { 'class': 'td' }, [
								E('label', { 'style': 'margin-right:14px' }, [trackChk, ' ', _('Auto-Tracking')]),
								E('label', {}, [boxChk, ' ', _('AI Detection Boxes')])
							])]),
							E('tr', { 'class': 'tr' }, [E('td', { 'class': 'td' }, _('Status Light & Orientation')), E('td', { 'class': 'td' }, [
								E('label', { 'style': 'margin-right:12px' }, [ledChk, ' ', _('Status LED')]),
								E('label', { 'style': 'margin-right:12px' }, [panInvChk, ' ', _('Invert Pan')]),
								E('label', {}, [tiltInvChk, ' ', _('Invert Tilt')])
							])]),
							E('tr', { 'class': 'tr' }, [E('td', { 'class': 'td' }, _('Video OSD Label (max 24 chars)')), E('td', { 'class': 'td' }, labelIn)]),
							E('tr', { 'class': 'tr' }, [E('td', { 'class': 'td' }, _('NTP Server / POSIX Timezone')), E('td', { 'class': 'td' }, [
								ntpIn, ' ', tzIn
							])])
						]),
						E('div', { 'style': 'margin-top:8px;display:flex;gap:8px;flex-wrap:wrap' }, [
							E('button', {
								'type': 'button',
								'class': 'btn cbi-button-apply',
								'click': function() {
									callSdSetConfig(section, {
										tracking: trackChk.checked ? '1' : '0',
										highlight: boxChk.checked ? '1' : '0',
										led: ledChk.checked ? '1' : '0',
										pan_invert: panInvChk.checked ? '1' : '0',
										tilt_invert: tiltInvChk.checked ? '1' : '0',
										label: labelIn.value.trim(),
										ntp: ntpIn.value.trim() || '10.10.20.1',
										tz: tzIn.value.trim()
									}).then(function(r) {
										ui.addNotification(null, E('p', {}, (r && r.output) || 'Saved.'), (r && r.code === 0) ? 'info' : 'danger');
										if (r && r.code === 0) loadAndRender();
									});
								}
							}, _('Save Camera Settings')),
							!res.webui_locked ? E('button', {
								'type': 'button',
								'class': 'btn cbi-button-action',
								'click': function() {
									callSdSetConfig(section, { lock_webui: true }).then(function(r) {
										ui.addNotification(null, E('p', {}, (r && r.output) || 'Done.'), (r && r.code === 0) ? 'info' : 'danger');
										if (r && r.code === 0) loadAndRender();
									});
								}
							}, _('Lock Camera Web UI')) : ''
						])
					]),

					// Lifecycle / Release Card
					E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:8px;justify-content:space-between;align-items:center;padding:10px 12px;background:rgba(255,59,48,0.06);border-radius:12px' }, [
						E('button', {
							'type': 'button',
							'class': 'btn',
							'click': function() {
								if (!confirm('Reboot camera ' + res.ip + '?')) return;
								callSdPtz(section, 'reboot', 0.6).then(function(r) {
									ui.addNotification(null, E('p', {}, (r && r.output) || 'Rebooting camera...'), 'info');
								});
							}
						}, _('Reboot Camera')),
						E('div', { 'style': 'display:flex;gap:8px;flex-wrap:wrap' }, [
							E('button', {
								'type': 'button',
								'class': 'btn cbi-button-reset',
								'click': function() {
									if (!confirm('Unlock the camera\'s local Web UI and release it from NVR management (keeping its stream in MediaMTX)?')) return;
									callSdUnadopt(section, true, false).then(function(r) {
										ui.hideModal();
										ui.addNotification(null, E('p', {}, (r && r.output) || 'Released.'), 'info');
										window.location.reload();
									});
								}
							}, _('Unlock Web UI (Unadopt)')),
							E('button', {
								'type': 'button',
								'class': 'btn cbi-button-negative',
								'click': function() {
									if (!confirm('Unadopt camera (re-enabling its local Web UI) AND remove it from MediaMTX?')) return;
									callSdUnadopt(section, true, true).then(function(r) {
										ui.hideModal();
										ui.addNotification(null, E('p', {}, (r && r.output) || 'Removed.'), 'info');
										window.location.reload();
									});
								}
							}, _('Unadopt & Remove'))
						])
					])
				]);
			}).catch(function(err) {
				dom.content(bodyEl, E('div', { 'style': 'color:#d70015' }, _('Error: ') + err.message));
			});
		}

		loadAndRender();
	}
});
