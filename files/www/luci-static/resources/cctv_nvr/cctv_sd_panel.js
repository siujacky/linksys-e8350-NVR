'use strict';
'require baseclass';
'require rpc';
'require ui';
'require dom';

var callSdStatus = rpc.declare({ object: 'luci.cctv_nvr', method: 'cctv_sd_status', params: ['section'], expect: {} });
var callSdPtz = rpc.declare({ object: 'luci.cctv_nvr', method: 'cctv_sd_ptz', params: ['section', 'action', 'speed'], expect: {} });
var callSdSetConfig = rpc.declare({ object: 'luci.cctv_nvr', method: 'cctv_sd_set_config', params: ['section', 'params'], expect: {} });
var callSdUnadopt = rpc.declare({ object: 'luci.cctv_nvr', method: 'cctv_sd_unadopt', params: ['section', 'clear_auth', 'remove_from_nvr'], expect: {} });

function fmtErr(err) {
	return String((err && err.message) || err || _('Request failed'));
}

return baseclass.extend({
	openManageModal: function(section, displayName, webrtcUrl) {
		var bodyEl = E('div', { 'style': 'min-height:180px' },
			E('p', { 'class': 'spinning' }, _('Connecting to managed camera...')));

		ui.showModal(_('Manage Camera — ') + (displayName || section), [
			bodyEl,
			E('div', { 'class': 'right', 'style': 'margin-top:14px' }, [
				webrtcUrl ? E('a', {
					'class': 'btn cbi-button-action',
					'href': webrtcUrl,
					'target': '_blank',
					'rel': 'noopener noreferrer',
					'style': 'margin-right:8px'
				}, _('Open Live WebRTC ↗')) : '',
				E('button', { 'type': 'button', 'class': 'btn', 'click': ui.hideModal }, _('Done'))
			])
		]);

		function loadAndRender() {
			callSdStatus(section).then(function(res) {
				if (!res || res.code !== 0) {
					dom.content(bodyEl, E('div', { 'style': 'padding:14px;color:var(--nvr-red,#d70015)' }, [
						E('strong', {}, _('Could not reach camera: ')),
						E('span', {}, (res && res.output) || _('Timeout or authentication error.'))
					]));
					return;
				}
				var st = res.status || {};
				var cf = res.config || {};
				var db = res.debug || {};
				var ai = res.adopt_info || {};
				var caps = res.capabilities || ai.capabilities || {};
				var hasPtz = (caps.ptz !== undefined)
					? !!caps.ptz
					: (st.pan_steps !== undefined || st.tilt_steps !== undefined || st.ptz_calibrated !== undefined);
				var hasFloodlight = (caps.floodlight !== undefined)
					? !!caps.floodlight
					: (st.floodlight !== undefined || cf.floodlight !== undefined || (st.light !== undefined));
				var hasAiBoxes = (caps.ai_boxes !== undefined) ? !!caps.ai_boxes : true;
				var modelLabel = res.model || ai.model || cf.model || st.model || '';

				var lockPill = res.webui_locked
					? E('span', { 'style': 'background:var(--nvr-green-bg,rgba(52,199,89,0.16));color:var(--nvr-green,#1f8a3b);padding:3px 10px;border-radius:980px;font-size:12px;font-weight:600' },
						_('Camera Web UI Locked (Managed by NVR)'))
					: E('span', { 'style': 'background:var(--nvr-orange-bg,rgba(255,149,0,0.16));color:var(--nvr-orange,#b85d00);padding:3px 10px;border-radius:980px;font-size:12px;font-weight:600' },
						_('Managed (Camera Web UI Unlocked)'));

				var activeEvents = [];
				if (st.events && typeof st.events === 'object') {
					Object.keys(st.events).forEach(function(k) { if (st.events[k]) activeEvents.push(k); });
				}

				var diagText = [
					'IP: ' + res.ip,
					modelLabel ? ('Model: ' + modelLabel) : '',
					'FW: ' + (st.firmware || cf.firmware || ai.firmware || 'managed'),
					(db.wifi_rssi_dbm !== null && db.wifi_rssi_dbm !== undefined) ? ('Wi-Fi: ' + db.wifi_rssi_dbm + ' dBm') : (db.wifi_quality ? ('Wi-Fi: ' + db.wifi_quality + '%') : ''),
					db.wifi_linkspeed_mbps ? (db.wifi_linkspeed_mbps + ' Mbps') : '',
					db.watchdog ? ('WD: ' + db.watchdog) : '',
					activeEvents.length ? ('AI Active: ' + activeEvents.join(', ')) : 'AI: Idle'
				].filter(Boolean).join(' · ');

				var cards = [
					// Status Strip
					E('div', { 'style': 'display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;margin-bottom:12px;padding:10px 12px;background:var(--nvr-card-subtle,#f5f5f7);border:1px solid var(--nvr-border,rgba(0,0,0,0.08));border-radius:12px' }, [
						lockPill,
						E('span', { 'style': 'font-size:12px;color:var(--nvr-muted,#6e6e73)' }, diagText)
					])
				];

				// Capability Card A: E26 Floodlight Control (Wyze Bulb Cam / AK3918 Bulb)
				if (hasFloodlight) {
					var floodOn = !!(
						(cf.floodlight === true || cf.floodlight === 1 || cf.floodlight === '1' || cf.floodlight === 'on') ||
						(st.floodlight === true || st.floodlight === 1 || st.floodlight === '1' || st.floodlight === 'on') ||
						(st.light && (st.light.on === true || st.light.floodlight === true))
					);
					var curBright = parseInt(
						(cf.brightness != null ? cf.brightness : (st.brightness != null ? st.brightness : (st.light && st.light.brightness != null ? st.light.brightness : 100))),
						10
					);
					if (isNaN(curBright) || curBright < 1) curBright = 100;
					if (curBright > 100) curBright = 100;

					var floodPill = E('span', {
						'style': floodOn
							? 'background:rgba(255,204,0,0.22);color:#9a6b00;padding:3px 10px;border-radius:980px;font-size:12px;font-weight:700'
							: 'background:var(--nvr-gray-bg,rgba(120,120,128,0.16));color:var(--nvr-muted,#6e6e73);padding:3px 10px;border-radius:980px;font-size:12px;font-weight:600'
					}, floodOn ? _('💡 Floodlight ON') : _('Floodlight OFF'));

					var floodStatusMsg = E('span', { 'role': 'status', 'aria-live': 'polite', 'style': 'font-size:12px;color:var(--nvr-muted,#6e6e73)' }, '');
					var brightValEl = E('strong', { 'style': 'min-width:40px;text-align:right;font-variant-numeric:tabular-nums' }, curBright + '%');
					var brightRange = E('input', {
						'id': 'nvr-sd-brightness',
						'type': 'range',
						'min': '1',
						'max': '100',
						'value': String(curBright),
						'style': 'flex:1;min-width:140px;accent-color:var(--nvr-blue,#0071e3)'
					});
					brightRange.addEventListener('input', function() {
						brightValEl.textContent = brightRange.value + '%';
					});

					var floodToggleBtn = E('button', {
						'type': 'button',
						'class': floodOn ? 'btn cbi-button-reset' : 'btn cbi-button-apply',
						'click': function() {
							var nextOn = !floodOn;
							floodToggleBtn.disabled = true;
							floodStatusMsg.textContent = _('Updating floodlight...');
							callSdSetConfig(section, { floodlight: nextOn ? '1' : '0' }).then(function(r) {
								floodToggleBtn.disabled = false;
								if (r && r.code === 0) {
									loadAndRender();
								} else {
									floodStatusMsg.textContent = (r && r.output) || _('Floodlight update failed.');
								}
							}).catch(function(err) {
								floodToggleBtn.disabled = false;
								floodStatusMsg.textContent = _('Error: ') + fmtErr(err);
							});
						}
					}, floodOn ? _('Turn Floodlight OFF') : _('💡 Turn Floodlight ON'));

					var applyBrightBtn = E('button', {
						'type': 'button',
						'class': 'btn cbi-button-action',
						'click': function() {
							applyBrightBtn.disabled = true;
							floodStatusMsg.textContent = _('Setting brightness...');
							callSdSetConfig(section, { floodlight: '1', brightness: String(brightRange.value) }).then(function(r) {
								applyBrightBtn.disabled = false;
								if (r && r.code === 0) {
									loadAndRender();
								} else {
									floodStatusMsg.textContent = (r && r.output) || _('Brightness update failed.');
								}
							}).catch(function(err) {
								applyBrightBtn.disabled = false;
								floodStatusMsg.textContent = _('Error: ') + fmtErr(err);
							});
						}
					}, _('Apply Brightness'));

					cards.push(E('div', { 'style': 'padding:12px 14px;border:1px solid var(--nvr-border,rgba(0,0,0,0.08));border-radius:14px;margin-bottom:12px' }, [
						E('div', { 'style': 'display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:10px' }, [
							E('strong', { 'style': 'font-size:14px' }, _('E26 Floodlight Control')),
							E('div', { 'style': 'display:flex;align-items:center;gap:8px' }, [floodPill, floodStatusMsg])
						]),
						E('div', { 'style': 'display:flex;flex-wrap:wrap;align-items:center;gap:10px;margin-bottom:10px' }, [
							E('label', { 'for': 'nvr-sd-brightness', 'style': 'font-size:13px;font-weight:600' }, _('Brightness')),
							brightRange,
							brightValEl,
							applyBrightBtn
						]),
						E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:8px' }, [
							floodToggleBtn,
							E('button', { 'type': 'button', 'class': 'btn', 'click': loadAndRender }, _('Refresh Camera State'))
						])
					]));
				}

				// Capability Card B: PTZ D-Pad (only when camera supports PTZ!)
				if (hasPtz) {
					var ptzMsg = E('span', { 'role': 'status', 'aria-live': 'polite', 'style': 'font-size:12px;color:var(--nvr-muted,#6e6e73);margin-left:8px' },
						'Pan ' + (st.pan_steps || 0) + ' · Tilt ' + (st.tilt_steps || 0) +
						(st.ptz_calibrated ? ' · Calibrated' : ' · Not calibrated'));

					function sendPtz(act) {
						ptzMsg.textContent = _('Sending ') + act + '...';
						callSdPtz(section, act, 0.6).then(function(r) {
							ptzMsg.textContent = (r && r.output) || act;
						}).catch(function(err) {
							ptzMsg.textContent = _('PTZ error: ') + fmtErr(err);
						});
					}

					function makeDirBtn(label, moveAct) {
						var b = E('button', {
							'type': 'button',
							'class': 'btn',
							'style': 'min-width:68px;min-height:38px;border-radius:10px;font-weight:600'
						}, label);
						var held = false;
						function startHold(ev) {
							if (ev) ev.preventDefault();
							if (held) return;
							held = true;
							if (ev && ev.pointerId != null && b.setPointerCapture) {
								try { b.setPointerCapture(ev.pointerId); } catch (e) {}
							}
							sendPtz(moveAct);
						}
						function endHold() {
							if (!held) return;
							held = false;
							sendPtz('stop');
						}
						b.addEventListener('pointerdown', startHold);
						b.addEventListener('pointerup', endHold);
						b.addEventListener('pointercancel', endHold);
						b.addEventListener('lostpointercapture', endHold);
						b.addEventListener('blur', endHold);
						b.addEventListener('keydown', function(ev) {
							if ((ev.key === 'Enter' || ev.key === ' ') && !ev.repeat) startHold(ev);
						});
						b.addEventListener('keyup', function(ev) {
							if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); endHold(); }
						});
						return b;
					}

					cards.push(E('div', { 'style': 'padding:12px 14px;border:1px solid var(--nvr-border,rgba(0,0,0,0.08));border-radius:14px;margin-bottom:12px' }, [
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
					]));
				}

				// Settings controls (capability-aware!)
				var trackChk = E('input', { 'id': 'nvr-sd-track', 'type': 'checkbox' }); if (cf.tracking || st.tracking) trackChk.checked = true;
				var boxChk = E('input', { 'id': 'nvr-sd-box', 'type': 'checkbox' }); if (cf.highlight || st.highlight) boxChk.checked = true;
				var ledChk = E('input', { 'id': 'nvr-sd-led', 'type': 'checkbox' }); if (cf.led || (cf.led === undefined && st.led)) ledChk.checked = true;
				var panInvChk = E('input', { 'id': 'nvr-sd-paninv', 'type': 'checkbox' }); if (cf.pan_invert || st.pan_invert) panInvChk.checked = true;
				var tiltInvChk = E('input', { 'id': 'nvr-sd-tiltinv', 'type': 'checkbox' }); if (cf.tilt_invert || st.tilt_invert) tiltInvChk.checked = true;
				var osdChk = E('input', { 'id': 'nvr-sd-osd', 'type': 'checkbox' }); if (cf.osd_enabled !== false && cf.osd_enabled !== 0 && cf.osd_enabled !== '0') osdChk.checked = true;
				var hflipChk = E('input', { 'id': 'nvr-sd-hflip', 'type': 'checkbox' }); if (cf.hflip || st.hflip) hflipChk.checked = true;
				var vflipChk = E('input', { 'id': 'nvr-sd-vflip', 'type': 'checkbox' }); if (cf.vflip || st.vflip) vflipChk.checked = true;

				var labelIn = E('input', { 'id': 'nvr-sd-label', 'type': 'text', 'class': 'cbi-input-text', 'maxlength': '24', 'value': cf.label || '', 'placeholder': _('OSD watermark text') });
				var ntpIn = E('input', { 'id': 'nvr-sd-ntp', 'type': 'text', 'class': 'cbi-input-text', 'aria-label': _('NTP server'), 'value': cf.ntp || '10.10.20.1' });
				var tzIn = E('input', { 'id': 'nvr-sd-tz', 'type': 'text', 'class': 'cbi-input-text', 'aria-label': _('POSIX timezone'), 'value': cf.tz || st.tz || 'UTC0' });

				var settingRows = [];
				if (hasPtz || hasAiBoxes) {
					var aiControls = [];
					if (hasPtz) aiControls.push(E('label', { 'for': 'nvr-sd-track', 'style': 'margin-right:14px' }, [trackChk, ' ', _('Auto-Tracking')]));
					if (hasAiBoxes) aiControls.push(E('label', { 'for': 'nvr-sd-box' }, [boxChk, ' ', _('AI Detection Boxes')]));
					settingRows.push(E('tr', { 'class': 'tr' }, [
						E('th', { 'scope': 'row', 'class': 'td', 'style': 'width:42%;text-align:left;font-weight:600' }, hasPtz ? _('Auto-Tracking & AI Boxes') : _('AI Detection Overlay')),
						E('td', { 'class': 'td' }, aiControls)
					]));
				}
				if (hasPtz) {
					settingRows.push(E('tr', { 'class': 'tr' }, [
						E('th', { 'scope': 'row', 'class': 'td', 'style': 'text-align:left;font-weight:600' }, _('Status Light & Orientation')),
						E('td', { 'class': 'td' }, [
							E('label', { 'for': 'nvr-sd-led', 'style': 'margin-right:12px' }, [ledChk, ' ', _('Status LED')]),
							E('label', { 'for': 'nvr-sd-paninv', 'style': 'margin-right:12px' }, [panInvChk, ' ', _('Invert Pan')]),
							E('label', { 'for': 'nvr-sd-tiltinv' }, [tiltInvChk, ' ', _('Invert Tilt')])
						])
					]));
				} else {
					settingRows.push(E('tr', { 'class': 'tr' }, [
						E('th', { 'scope': 'row', 'class': 'td', 'style': 'text-align:left;font-weight:600' }, _('Status Light & Image')),
						E('td', { 'class': 'td' }, [
							E('label', { 'for': 'nvr-sd-led', 'style': 'margin-right:12px' }, [ledChk, ' ', _('Status LED')]),
							E('label', { 'for': 'nvr-sd-osd', 'style': 'margin-right:12px' }, [osdChk, ' ', _('Video OSD')]),
							E('label', { 'for': 'nvr-sd-hflip', 'style': 'margin-right:12px' }, [hflipChk, ' ', _('Flip H')]),
							E('label', { 'for': 'nvr-sd-vflip' }, [vflipChk, ' ', _('Flip V')])
						])
					]));
				}
				settingRows.push(E('tr', { 'class': 'tr' }, [
					E('th', { 'scope': 'row', 'class': 'td', 'style': 'text-align:left;font-weight:600' }, E('label', { 'for': 'nvr-sd-label' }, _('Video OSD Label (max 24 chars)'))),
					E('td', { 'class': 'td' }, labelIn)
				]));
				settingRows.push(E('tr', { 'class': 'tr' }, [
					E('th', { 'scope': 'row', 'class': 'td', 'style': 'text-align:left;font-weight:600' }, E('label', { 'for': 'nvr-sd-ntp' }, _('NTP Server / POSIX Timezone'))),
					E('td', { 'class': 'td' }, [ntpIn, ' ', tzIn])
				]));

				var saveBtn = E('button', {
					'type': 'button',
					'class': 'btn cbi-button-apply',
					'click': function() {
						saveBtn.disabled = true;
						var payload = {
							led: ledChk.checked ? '1' : '0',
							label: labelIn.value.trim(),
							ntp: ntpIn.value.trim() || '10.10.20.1',
							tz: tzIn.value.trim()
						};
						if (hasAiBoxes) payload.highlight = boxChk.checked ? '1' : '0';
						if (hasPtz) {
							payload.tracking = trackChk.checked ? '1' : '0';
							payload.pan_invert = panInvChk.checked ? '1' : '0';
							payload.tilt_invert = tiltInvChk.checked ? '1' : '0';
						} else {
							payload.osd_enabled = osdChk.checked ? '1' : '0';
							payload.hflip = hflipChk.checked ? '1' : '0';
							payload.vflip = vflipChk.checked ? '1' : '0';
						}
						callSdSetConfig(section, payload).then(function(r) {
							saveBtn.disabled = false;
							ui.addNotification(null, E('p', {}, (r && r.output) || _('Saved.')), (r && r.code === 0) ? 'info' : 'danger');
							if (r && r.code === 0) loadAndRender();
						}).catch(function(err) {
							saveBtn.disabled = false;
							ui.addNotification(null, E('p', {}, _('Save failed: ') + fmtErr(err)), 'danger');
						});
					}
				}, _('Save Camera Settings'));

				var lockBtn = '';
				if (!res.webui_locked) {
					lockBtn = E('button', {
						'type': 'button',
						'class': 'btn cbi-button-action',
						'click': function() {
							lockBtn.disabled = true;
							callSdSetConfig(section, { lock_webui: true }).then(function(r) {
								lockBtn.disabled = false;
								ui.addNotification(null, E('p', {}, (r && r.output) || _('Done.')), (r && r.code === 0) ? 'info' : 'danger');
								if (r && r.code === 0) loadAndRender();
							}).catch(function(err) {
								lockBtn.disabled = false;
								ui.addNotification(null, E('p', {}, _('Lock Web UI failed: ') + fmtErr(err)), 'danger');
							});
						}
					}, _('Lock Camera Web UI'));
				}

				cards.push(E('div', { 'style': 'padding:12px 14px;border:1px solid var(--nvr-border,rgba(0,0,0,0.08));border-radius:14px;margin-bottom:12px' }, [
					E('strong', { 'style': 'display:block;font-size:14px;margin-bottom:8px' }, _('Camera Settings (Applied Directly via NVR)')),
					E('table', { 'class': 'table' }, E('tbody', {}, settingRows)),
					E('div', { 'style': 'margin-top:8px;display:flex;gap:8px;flex-wrap:wrap' }, [saveBtn, lockBtn])
				]));

				var rebootBtn = E('button', {
					'type': 'button',
					'class': 'btn',
					'click': function() {
						if (!confirm(_('Reboot camera ') + res.ip + '?')) return;
						rebootBtn.disabled = true;
						callSdPtz(section, 'reboot', 0.6).then(function(r) {
							rebootBtn.disabled = false;
							ui.addNotification(null, E('p', {}, (r && r.output) || _('Rebooting camera...')), (r && r.code === 0) ? 'info' : 'danger');
						}).catch(function(err) {
							rebootBtn.disabled = false;
							ui.addNotification(null, E('p', {}, _('Reboot failed: ') + fmtErr(err)), 'danger');
						});
					}
				}, _('Reboot Camera'));

				var unlockBtn = E('button', {
					'type': 'button',
					'class': 'btn cbi-button-reset',
					'click': function() {
						if (!confirm(_('Unlock the camera\'s local Web UI and release it from NVR management (keeping its stream in MediaMTX)?'))) return;
						unlockBtn.disabled = true;
						callSdUnadopt(section, true, false).then(function(r) {
							unlockBtn.disabled = false;
							var ok = !!(r && r.code === 0);
							ui.addNotification(null, E('p', {}, (r && r.output) || (ok ? _('Released.') : _('Unadopt failed.'))), ok ? 'info' : 'danger');
							if (ok) {
								ui.hideModal();
								window.location.reload();
							}
						}).catch(function(err) {
							unlockBtn.disabled = false;
							ui.addNotification(null, E('p', {}, _('Unadopt failed: ') + fmtErr(err)), 'danger');
						});
					}
				}, _('Unlock Web UI (Unadopt)'));

				var removeBtn = E('button', {
					'type': 'button',
					'class': 'btn cbi-button-negative',
					'click': function() {
						if (!confirm(_('Unadopt camera (re-enabling its local Web UI) AND remove it from MediaMTX?'))) return;
						removeBtn.disabled = true;
						callSdUnadopt(section, true, true).then(function(r) {
							removeBtn.disabled = false;
							var ok = !!(r && r.code === 0);
							ui.addNotification(null, E('p', {}, (r && r.output) || (ok ? _('Removed.') : _('Remove failed.'))), ok ? 'info' : 'danger');
							if (ok) {
								ui.hideModal();
								window.location.reload();
							}
						}).catch(function(err) {
							removeBtn.disabled = false;
							ui.addNotification(null, E('p', {}, _('Remove failed: ') + fmtErr(err)), 'danger');
						});
					}
				}, _('Unadopt & Remove'));

				cards.push(E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:8px;justify-content:space-between;align-items:center;padding:10px 12px;background:var(--nvr-red-bg,rgba(255,59,48,0.06));border-radius:12px' }, [
					rebootBtn,
					E('div', { 'style': 'display:flex;gap:8px;flex-wrap:wrap' }, [unlockBtn, removeBtn])
				]));

				dom.content(bodyEl, cards);
			}).catch(function(err) {
				dom.content(bodyEl, E('div', { 'style': 'color:var(--nvr-red,#d70015)' }, _('Error: ') + fmtErr(err)));
			});
		}

		loadAndRender();
	}
});
