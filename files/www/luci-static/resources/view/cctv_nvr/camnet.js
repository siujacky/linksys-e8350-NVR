'use strict';
'require view';
'require rpc';
'require ui';
'require dom';
'require uqr';
'require cctv_nvr.apple_ui as apple';
'require cctv_nvr.cctv_sd_panel as sdPanel';

var callListCamLan = rpc.declare({ object: 'luci.cctv_nvr', method: 'list_camlan_clients', expect: {} });
var callDiscoverOnvif = rpc.declare({ object: 'luci.cctv_nvr', method: 'discover_onvif', expect: {} });
var callProbeCamera = rpc.declare({ object: 'luci.cctv_nvr', method: 'probe_camera', params: ['ip', 'user', 'pass', 'xaddr', 'sync_ntp'], expect: {} });
var callAdoptCamera = rpc.declare({ object: 'luci.cctv_nvr', method: 'adopt_camera', params: ['name', 'mac', 'static_ip', 'main_source', 'sub_source', 'transport', 'record', 'storage'], expect: {} });
var callCctvSdAdopt = rpc.declare({ object: 'luci.cctv_nvr', method: 'cctv_sd_adopt', params: ['name', 'ip', 'mac', 'static_ip', 'cur_user', 'cur_pass', 'lock_webui', 'record', 'storage'], expect: {} });
var callDismissNew = rpc.declare({ object: 'luci.cctv_nvr', method: 'dismiss_new_device', params: ['mac'], expect: {} });
var callEnableOnboard = rpc.declare({ object: 'luci.cctv_nvr', method: 'enable_onboarding_window', params: ['ip', 'mac', 'minutes'], expect: {} });
var callLockdownOnboard = rpc.declare({ object: 'luci.cctv_nvr', method: 'lockdown_onboarding', params: ['ip'], expect: {} });
var callSetStatic = rpc.declare({ object: 'luci.cctv_nvr', method: 'set_static_lease', params: ['mac', 'ip', 'name'], expect: {} });
var callOpenProxy = rpc.declare({ object: 'luci.cctv_nvr', method: 'open_cam_proxy', params: ['ip', 'cam_port', 'mac'], expect: {} });
var callCloseProxy = rpc.declare({ object: 'luci.cctv_nvr', method: 'close_cam_proxy', params: ['section'], expect: {} });
var callSetWifi = rpc.declare({ object: 'luci.cctv_nvr', method: 'set_cam_wifi', params: ['enabled', 'ssid', 'key', 'channel'], expect: {} });

function escapeWifiQR(s) {
	return String(s || '').replace(/([\\;,:"])/g, '\\$1');
}

function buildWifiQrPayload(ssid, key) {
	return 'WIFI:T:WPA;S:' + escapeWifiQR(ssid) + ';P:' + escapeWifiQR(key) + ';;';
}

function renderQrSvgNode(payload, pixelSize) {
	var svg = uqr.renderSVG(payload, {
		pixelSize: pixelSize || 4,
		whiteColor: '#ffffff',
		blackColor: '#000000'
	});
	return Object.assign(E(svg), { style: 'width:100%;height:auto;display:block;border-radius:6px' });
}

function loadJsQrFallback() {
	if (window.jsQR) return Promise.resolve(window.jsQR);
	return new Promise(function(resolve, reject) {
		var s = document.createElement('script');
		s.src = L.resource('cctv_nvr/jsqr.min.js');
		s.onload = function() {
			if (window.jsQR) resolve(window.jsQR);
			else reject(new Error('jsQR failed to initialize'));
		};
		s.onerror = function() { reject(new Error('Failed to load jsqr.min.js')); };
		document.head.appendChild(s);
	});
}

function parseCameraQrText(raw) {
	var text = String(raw || '').trim();
	var res = { raw: text, mac: '', serial: '', user: '', password: '', rtsp: '', vendor: 'Generic' };
	if (!text) return res;

	var rm = text.match(/rtsps?:\/\/\S+/i);
	if (rm) res.rtsp = rm[0];

	try {
		if (text.charAt(0) === '{') {
			var j = JSON.parse(text);
			res.mac = j.mac || j.MAC || j.Mac || '';
			res.serial = j.sn || j.SN || j.serial || j.Serial || '';
			res.password = j.vc || j.VC || j.sc || j.SC || j.pwd || j.pass || j.password || j.code || '';
			res.user = j.user || j.username || '';
		}
	} catch (e) {}

	if (!res.mac) {
		var mm = text.match(/([0-9a-fA-F]{2}[:-]){5}[0-9a-fA-F]{2}/);
		if (mm) res.mac = mm[0].replace(/-/g, ':').toLowerCase();
	}
	if (!res.mac) {
		var mm2 = text.match(/\bMAC\s*[:=]\s*([0-9a-fA-F]{12})\b/i);
		if (mm2) res.mac = mm2[1].match(/.{2}/g).join(':').toLowerCase();
	}

	var dSn = text.match(/\bSN\s*[:=]\s*([A-Za-z0-9_-]{6,32})/i);
	var dSc = text.match(/\b(?:SC|VC|Verify\s*Code|Verification\s*Code|PWD|PASS|PASSWORD|PIN|CODE)\s*[:=]\s*([^\s;,}]+)/i);
	if (dSn && !res.serial) res.serial = dSn[1];
	if (dSc && !res.password) res.password = dSc[1];

	var lines = text.split(/[\r\n]+/).map(function(l) { return l.trim(); }).filter(Boolean);
	if (lines.length >= 2 && !res.password) {
		if (/^[A-Z]{6}$/.test(lines[1]) || /^[A-Z0-9]{6,10}$/.test(lines[1])) {
			res.vendor = 'Hikvision / Ezviz';
			if (!res.serial) res.serial = lines[0];
			res.password = lines[1];
		}
	}

	if (/^9527[0-9A-Z]{12}$/i.test(text)) { res.vendor = 'Reolink'; res.serial = text; }
	if (/tapo|tp-link/i.test(text)) res.vendor = 'TP-Link Tapo';
	else if (/dahua|amcrest|\bSC:/i.test(text)) res.vendor = 'Dahua / Amcrest';
	else if (/hikvision|ezviz|DS-2/i.test(text)) res.vendor = 'Hikvision / Ezviz';

	if (res.mac) res.mac = res.mac.replace(/-/g, ':').toLowerCase();
	return res;
}

return view.extend({
	onvifMap: {},

	load: function() {
		apple.injectCss();
		return callListCamLan();
	},

	pickNextStaticIp: function(clients) {
		var used = {};
		(clients || []).forEach(function(c) { used[c.ip] = true; });
		for (var oct = 11; oct <= 99; oct++) {
			var ip = '10.10.20.' + oct;
			if (!used[ip]) return ip;
		}
		return '10.10.20.50';
	},

	pickNextCamName: function(cameras) {
		var used = {};
		(cameras || []).forEach(function(cm) { if (cm.enabled) used[cm.name] = true; });
		var n = 1;
		while (used['cam' + n]) n++;
		return 'cam' + n;
	},

	showWifiLargeQrModal: function(ssid, key) {
		var payload = buildWifiQrPayload(ssid, key);
		var qrBox = E('div', { 'style': 'max-width:290px;margin:14px auto;padding:16px;background:#fff;border:1px solid #e5e5ea;border-radius:16px' });
		dom.content(qrBox, renderQrSvgNode(payload, 8));
		ui.showModal(_('Camera Wi-Fi QR Code (Hold 15–35 cm From Lens)'), [
			E('p', {}, _('Hold your screen 15–35 cm in front of a freshly-reset cctv-sd (vf-qrsetup), Thingino, OpenIPC, or ESP32-CAM lens to pair it straight to your isolated Camera Wi-Fi.')),
			qrBox,
			E('p', { 'style': 'text-align:center;font-size:13px' }, [
				E('strong', {}, 'SSID: '), E('code', {}, ssid), ' · ',
				E('strong', {}, 'WPA2 Key: '), E('code', {}, key)
			]),
			E('div', { 'class': 'right' }, E('button', { 'class': 'btn', 'click': ui.hideModal }, _('Done')))
		]);
	},

	showQrScannerModal: function(pageData) {
		var self = this;
		var streamRef = null;
		var rafId = null;
		var stopped = false;

		function stopCamera() {
			stopped = true;
			if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
			if (streamRef) { streamRef.getTracks().forEach(function(t) { t.stop(); }); streamRef = null; }
		}

		var statusEl = E('div', { 'style': 'margin:8px 0;color:#0071e3;font-weight:600;font-size:13px' },
			_('Initializing QR scanner (BarcodeDetector + jsQR fallback)...'));
		var videoEl = E('video', {
			'autoplay': 'autoplay', 'playsinline': 'playsinline', 'muted': 'muted',
			'style': 'width:100%;max-height:260px;background:#000;border-radius:12px;display:none'
		});
		var canvasEl = document.createElement('canvas');
		var resultBox = E('div', { 'style': 'margin-top:12px' });

		function handleDecoded(rawText) {
			stopCamera();
			videoEl.style.display = 'none';
			var parsed = parseCameraQrText(rawText);
			statusEl.style.color = '#1f8a3b';
			statusEl.textContent = _('QR Sticker Decoded — ') + parsed.vendor;

			var matchedClient = null;
			if (parsed.mac) {
				(pageData.clients || []).forEach(function(c) {
					if (c.mac && c.mac.toLowerCase() === parsed.mac) matchedClient = c;
				});
			}

			dom.content(resultBox, [
				E('table', { 'class': 'table' }, [
					E('tr', { 'class': 'tr' }, [E('td', { 'class': 'td' }, _('Raw QR')), E('td', { 'class': 'td' }, E('code', {}, parsed.raw))]),
					E('tr', { 'class': 'tr' }, [E('td', { 'class': 'td' }, _('MAC Address')), E('td', { 'class': 'td' }, E('code', {}, parsed.mac || '(not in QR)'))]),
					E('tr', { 'class': 'tr' }, [E('td', { 'class': 'td' }, _('Serial / UID')), E('td', { 'class': 'td' }, E('code', {}, parsed.serial || '-'))]),
					E('tr', { 'class': 'tr' }, [E('td', { 'class': 'td' }, _('Password / Verify Code')), E('td', { 'class': 'td' }, E('code', {}, parsed.password || '(enter manually)'))]),
					E('tr', { 'class': 'tr' }, [
						E('td', { 'class': 'td' }, _('Camera LAN Match')),
						E('td', { 'class': 'td' }, matchedClient
							? E('strong', { 'style': 'color:#1f8a3b' }, _('Online at ') + matchedClient.ip)
							: E('span', { 'style': 'color:#6e6e73' }, _('Not matched yet — pre-pin static IP or select IP in Adopt Wizard.')))
					])
				]),
				E('div', { 'style': 'margin-top:12px;display:flex;gap:8px;flex-wrap:wrap' }, [
					E('button', {
						'class': 'btn cbi-button-apply',
						'click': function() {
							ui.hideModal();
							var targetClient = matchedClient || {
								ip: (pageData.clients && pageData.clients.length > 0) ? pageData.clients[0].ip : '10.10.20.100',
								mac: parsed.mac || '',
								hostname: parsed.serial || ''
							};
							self.showAdoptModal(targetClient, pageData, parsed);
						}
					}, _('Continue to 1-Click Adopt')),
					parsed.mac ? E('button', {
						'class': 'btn cbi-button-action',
						'click': function() {
							ui.hideModal();
							self.showStaticModal({
								mac: parsed.mac,
								ip: self.pickNextStaticIp(pageData.clients),
								hostname: self.pickNextCamName(pageData.cameras)
							});
						}
					}, _('Pin Static IP by MAC')) : ''
				])
			]);
		}

		var fileInput = E('input', { 'type': 'file', 'accept': 'image/*', 'capture': 'environment', 'style': 'margin-top:6px' });
		fileInput.addEventListener('change', function() {
			var f = fileInput.files && fileInput.files[0];
			if (!f) return;
			statusEl.style.color = '#0071e3';
			statusEl.textContent = _('Decoding QR code from photo...');
			var img = new Image();
			img.onload = function() {
				var scale = Math.min(1, 1024 / Math.max(img.width, img.height));
				canvasEl.width = Math.max(1, Math.round(img.width * scale));
				canvasEl.height = Math.max(1, Math.round(img.height * scale));
				var ctx = canvasEl.getContext('2d');
				ctx.drawImage(img, 0, 0, canvasEl.width, canvasEl.height);
				var imgData = ctx.getImageData(0, 0, canvasEl.width, canvasEl.height);
				loadJsQrFallback().then(function(jsQR) {
					var code = jsQR(imgData.data, canvasEl.width, canvasEl.height);
					if (code && code.data) handleDecoded(code.data);
					else { statusEl.style.color = '#d70015'; statusEl.textContent = _('No QR code detected in photo.'); }
				}).catch(function(err) {
					statusEl.style.color = '#d70015'; statusEl.textContent = _('QR decoder error: ') + err.message;
				});
			};
			img.src = URL.createObjectURL(f);
		});

		ui.showModal(_('Scan Camera Body Sticker QR'), [
			E('p', {}, _('Scan the QR label on Hikvision, Dahua, Reolink, Tapo, or generic IP cameras to auto-fill MAC, Serial & Verification Code. Works live over HTTPS or via Photo on HTTP.')),
			statusEl, videoEl,
			E('div', { 'style': 'margin-top:10px;padding:10px 12px;background:#f5f5f7;border:1px solid rgba(0,0,0,0.08);border-radius:12px' }, [
				E('strong', { 'style': 'font-size:13px' }, _('Take or Upload Photo of QR Sticker: ')), fileInput
			]),
			resultBox,
			E('div', { 'class': 'right', 'style': 'margin-top:14px' }, [
				E('button', { 'class': 'btn', 'click': function() { stopCamera(); ui.hideModal(); } }, _('Close'))
			])
		]);

		if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
			navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } } }).then(function(stream) {
				if (stopped) { stream.getTracks().forEach(function(t) { t.stop(); }); return; }
				streamRef = stream; videoEl.srcObject = stream; videoEl.style.display = 'block'; videoEl.play();
				var detector = null;
				if (typeof window.BarcodeDetector === 'function') {
					try { detector = new window.BarcodeDetector({ formats: ['qr_code'] }); } catch (e) { detector = null; }
				}
				function startLoop(jsQrFn) {
					statusEl.textContent = detecto
						? _('Live scanner ready (BarcodeDetector) — align sticker QR in frame')
						: _('Live scanner ready (jsQR) — align sticker QR in frame');
					function tick() {
						if (stopped) return;
						if (videoEl.readyState >= 2 && videoEl.videoWidth > 0) {
							if (detector) {
								detector.detect(videoEl).then(function(codes) {
									if (!stopped && codes && codes.length > 0 && codes[0].rawValue) handleDecoded(codes[0].rawValue);
									else if (!stopped) rafId = requestAnimationFrame(tick);
								}).catch(function() { if (!stopped) rafId = requestAnimationFrame(tick); });
								return;
							} else if (jsQrFn) {
								canvasEl.width = videoEl.videoWidth; canvasEl.height = videoEl.videoHeight;
								var ctx = canvasEl.getContext('2d'); ctx.drawImage(videoEl, 0, 0);
								var idata = ctx.getImageData(0, 0, canvasEl.width, canvasEl.height);
								var code = jsQrFn(idata.data, canvasEl.width, canvasEl.height);
								if (code && code.data) { handleDecoded(code.data); return; }
							}
						}
						rafId = requestAnimationFrame(tick);
					}
					rafId = requestAnimationFrame(tick);
				}
				if (detector) startLoop(null);
				else loadJsQrFallback().then(startLoop).catch(function() { statusEl.textContent = _('Use "Take or Upload Photo" below.'); });
			}).catch(function() {
				statusEl.style.color = '#b85d00';
				statusEl.textContent = _('Live camera needs HTTPS (https://' + window.location.hostname + '/). Use "Take or Upload Photo" below.');
			});
		} else {
			statusEl.style.color = '#b85d00';
			statusEl.textContent = _('Live camera needs HTTPS. Use "Take or Upload Photo" below.');
		}
	},

	showAdoptModal: function(client, pageData, qrPrefill) {
		var self = this;
		var host = window.location.hostname;
		var rtspPort = pageData.rtsp_port || '554';
		var webrtcPort = pageData.webrtc_port || '8889';
		var onvifInfo = self.onvifMap[client.ip] || {};
		var qr = qrPrefill || {};
		var detectedCctvSd = !!(onvifInfo.is_cctv_sd || client.cam_type === 'cctv_sd');

		var ipInput = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'value': client.ip || '10.10.20.100' });
		var userInput = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'value': qr.user || 'admin' });
		var passInput = E('input', { 'type': 'password', 'class': 'cbi-input-text', 'value': qr.password || '', 'placeholder': 'Leave blank if fresh cctv-sd' });
		var syncNtpChk = E('input', { 'type': 'checkbox', 'checked': 'checked' });

		var defaultCamName = self.pickNextCamName(pageData.cameras);
		var nameInput = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'value': defaultCamName });
		var mainSrcInput = E('input', {
			'type': 'text', 'class': 'cbi-input-text', 'style': 'width:100%',
			'value': qr.rtsp || '', 'placeholder': 'Click Auto-Detect above or paste rtsp://...'
		});
		var subSrcInput = E('input', {
			'type': 'text', 'class': 'cbi-input-text', 'style': 'width:100%',
			'placeholder': '(Optional) Sub-stream URL -> /' + defaultCamName + '_sub'
		});
		var pinChk = E('input', { 'type': 'checkbox', 'checked': client.mac ? 'checked' : null });
		var staticIpInput = E('input', {
			'type': 'text', 'class': 'cbi-input-text',
			'value': (client.ip && /^10\.10\.20\./.test(client.ip)) ? client.ip : self.pickNextStaticIp(pageData.clients)
		});
		var recChk = E('input', { 'type': 'checkbox', 'checked': 'checked' });
		var lockWebUiChk = E('input', { 'type': 'checkbox', 'checked': 'checked' });
		var cctvSdRow = E('tr', { 'class': 'tr', 'style': detectedCctvSd ? '' : 'display:none' }, [
			E('td', { 'class': 'td' }, _('Managed Mode (cctv-sd)')),
			E('td', { 'class': 'td' }, [
				lockWebUiChk, ' ',
				E('strong', { 'style': 'color:#6e38c9' }, _('Adopt & Disable Camera Web UI ("Adopted — use NVR to configure")'))
			])
		]);

		var proxyPreview = E('code', { 'style': 'font-size:12.5px;color:#1f8a3b;font-weight:600' },
			apple.rtspProxyUrl(host, rtspPort, defaultCamName));

		nameInput.addEventListener('input', function() {
			var clean = (nameInput.value || 'cam1').replace(/[^A-Za-z0-9_-]/g, '') || 'cam1';
			proxyPreview.textContent = apple.rtspProxyUrl(host, rtspPort, clean);
			subSrcInput.placeholder = '(Optional) Sub-stream URL -> /' + clean + '_sub';
		});

		var probeBox = E('div', { 'style': 'margin:10px 0;padding:12px;background:#f5f5f7;border:1px solid rgba(0,0,0,0.08);border-radius:12px' },
			E('span', { 'style': 'color:#6e6e73;font-size:13px' }, _('Click "Auto-Detect Streams & Live Snapshot" to detect cctv-sd, ONVIF, or RTSP streams automatically.')));

		function runProbe() {
			dom.content(probeBox, E('p', { 'class': 'spinning' },
				_('Probing ') + ipInput.value + _(' (cctv-sd + ONVIF + fast RTSP DESCRIBE)...')));
			callProbeCamera(ipInput.value, userInput.value, passInput.value, onvifInfo.xaddr || '', !!syncNtpChk.checked).then(function(r) {
				if (r && r.is_cctv_sd) {
					detectedCctvSd = true;
					cctvSdRow.style.display = '';
				}
				if (!r || !r.streams || r.streams.length === 0) {
					dom.content(probeBox, [
						E('div', { 'style': 'color:#d70015;font-weight:600' }, (r && r.output) || _('No streams detected.')),
						E('small', { 'style': 'color:#6e6e73' }, (r && r.notes ? r.notes.join(' · ') : ''))
					]);
					return;
				}
				mainSrcInput.value = r.streams[0].rtsp_url || '';
				if (r.streams.length > 1) subSrcInput.value = r.streams[1].rtsp_url || '';

				var parts = [
					E('div', { 'style': 'color:#1f8a3b;font-weight:600;margin-bottom:6px' },
						r.output + (r.ntp_synced ? ' · NTP Synced (10.10.20.1)' : ''))
				];
				if (r.is_cctv_sd) {
					parts.push(E('div', { 'style': 'margin-bottom:6px;padding:6px 10px;background:rgba(175,82,222,0.12);color:#6e38c9;border-radius:8px;font-size:12px;font-weight:600' },
						r.supports_adopt
							? _('cctv-sd Managed Adoption Ready: NVR will lock the camera Web UI and manage PTZ/settings right inside LuCI!')
							: _('cctv-sd Detected (v0.8/v0.9): NVR will adopt HD+SD streams & enable PTZ/Settings inside LuCI (WebUI lock activates once /api/adopt is added on camera).')));
				}
				r.streams.forEach(function(st) {
					var meta = (st.codec ? (st.codec.toUpperCase() + ' ' + st.width + 'x' + st.height + (st.fps ? ' @ ' + st.fps : '')) : st.method);
					parts.push(E('div', { 'style': 'font-size:12.5px;margin-bottom:3px' }, [
						E('strong', {}, st.label + ': '),
						E('span', { 'style': 'color:#0071e3' }, meta)
					]));
				});
				if (r.snapshot_b64) {
					parts.push(E('div', { 'style': 'margin-top:10px;text-align:center' }, [
						E('img', { 'src': r.snapshot_b64, 'style': 'max-width:100%;max-height:200px;border-radius:10px;box-shadow:0 2px 10px rgba(0,0,0,0.12)' }),
						E('div', { 'style': 'font-size:11.5px;color:#6e6e73;margin-top:4px' }, _('Live Snapshot Confirmed'))
					]));
				} else {
					parts.push(E('div', { 'style': 'margin-top:6px;font-size:12px;color:#1f8a3b' },
						_('RTSP streams verified live! Click "1-Click Adopt Camera" below to start instant WebRTC live view & recording.')));
				}
				dom.content(probeBox, parts);
			}).catch(function(err) {
				dom.content(probeBox, E('div', { 'style': 'color:#d70015' }, _('Probe error: ') + err.message));
			});
		}

		ui.showModal(_('1-Click Camera Adoption Wizard'), [
			E('h4', { 'style': 'margin-top:0' }, _('1. Auto-Detect Streams & Live Snapshot')),
			E('table', { 'class': 'table' }, [
				E('tr', { 'class': 'tr' }, [E('td', { 'class': 'td', 'width': '34%' }, _('Camera IP')), E('td', { 'class': 'td' }, ipInput)]),
				E('tr', { 'class': 'tr' }, [E('td', { 'class': 'td' }, _('Username')), E('td', { 'class': 'td' }, userInput)]),
				E('tr', { 'class': 'tr' }, [E('td', { 'class': 'td' }, _('Password / Verify Code')), E('td', { 'class': 'td' }, passInput)]),
				E('tr', { 'class': 'tr' }, [E('td', { 'class': 'td' }, _('NTP Clock Sync')), E('td', { 'class': 'td' }, [syncNtpChk, ' ', _('Sync camera clock to router (10.10.20.1)')])])
			]),
			E('div', { 'style': 'margin:10px 0' }, [
				E('button', { 'class': 'btn cbi-button-action', 'click': runProbe }, _('Auto-Detect Streams & Live Snapshot'))
			]),
			probeBox,

			E('h4', {}, _('2. Name, Pin Static IP & Proxy to Home LAN')),
			E('table', { 'class': 'table' }, [
				E('tr', { 'class': 'tr' }, [E('td', { 'class': 'td', 'width': '34%' }, _('Stream Name')), E('td', { 'class': 'td' }, nameInput)]),
				E('tr', { 'class': 'tr' }, [E('td', { 'class': 'td' }, _('Home LAN RTSP URL')), E('td', { 'class': 'td' }, proxyPreview)]),
				cctvSdRow,
				E('tr', { 'class': 'tr' }, [E('td', { 'class': 'td' }, _('Main Stream RTSP')), E('td', { 'class': 'td' }, mainSrcInput)]),
				E('tr', { 'class': 'tr' }, [E('td', { 'class': 'td' }, _('Sub Stream (Optional)')), E('td', { 'class': 'td' }, subSrcInput)]),
				E('tr', { 'class': 'tr' }, [
					E('td', { 'class': 'td' }, _('Pin Static IP')),
					E('td', { 'class': 'td' }, [
						pinChk, ' ', staticIpInput,
						E('small', { 'style': 'display:block;color:#6e6e73;margin-top:3px' }, client.mac ? ('MAC: ' + client.mac) : _('No MAC detected'))
					])
				]),
				E('tr', { 'class': 'tr' }, [E('td', { 'class': 'td' }, _('Record')), E('td', { 'class': 'td' }, [recChk, ' ', _('Record main stream to Seamless Pool (/mnt/nvr)')])])
			]),

			E('div', { 'class': 'right', 'style': 'margin-top:14px' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, _('Cancel')),
				' ',
				E('button', {
					'class': 'btn cbi-button-apply',
					'click': function() {
						var pinIp = (pinChk.checked && client.mac) ? staticIpInput.value.trim() : '';
						var promise;
						if (detectedCctvSd) {
							promise = callCctvSdAdopt(
								nameInput.value.trim(), ipInput.value.trim(), client.mac || '', pinIp,
								userInput.value.trim() || 'admin', passInput.value,
								!!lockWebUiChk.checked, !!recChk.checked, 'pool'
							);
						} else {
							promise = callAdoptCamera(
								nameInput.value.trim(), client.mac || '', pinIp,
								mainSrcInput.value.trim(), subSrcInput.value.trim(),
								'tcp', !!recChk.checked, 'pool'
							);
						}
						promise.then(function(r) {
							ui.hideModal();
							if (r && r.code === 0) {
								var rtspFinal = apple.rtspProxyUrl(host, r.rtsp_port || rtspPort, r.name);
								var webrtcFinal = 'http://' + host + ':' + (r.webrtc_port || webrtcPort) + '/' + encodeURIComponent(r.name) + '/';
								ui.addNotification(null, E('div', {}, [
									E('p', { 'style': 'font-weight:600;color:#1f8a3b' }, r.output),
									E('p', {}, [
										E('strong', {}, _('Home LAN RTSP: ')), E('code', {}, rtspFinal), ' ',
										E('a', { 'class': 'btn cbi-button-action', 'href': webrtcFinal, 'target': '_blank' }, _('Open WebRTC Live View'))
									])
								]), 'info');
								setTimeout(function() { window.location.reload(); }, 900);
							} else {
								ui.addNotification(null, E('p', {}, (r && r.output) || _('Adoption failed.')), 'danger');
							}
						});
					}
				}, _('1-Click Adopt Camera'))
			])
		]);
	},

	showStaticModal: function(client) {
		var ipInput = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'value': client.ip || '10.10.20.11' });
		var nameInput = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'value': client.static_name || client.hostname || 'cam1' });
		ui.showModal(_('Pin Permanent Static IP'), [
			E('p', {}, _('Reserve a permanent IP inside 10.10.20.2 - 10.10.20.254 for this camera.')),
			E('table', { 'class': 'table' }, [
				E('tr', { 'class': 'tr' }, [E('td', { 'class': 'td' }, _('MAC Address')), E('td', { 'class': 'td' }, E('code', {}, client.mac || '-'))]),
				E('tr', { 'class': 'tr' }, [E('td', { 'class': 'td' }, _('Static IP')), E('td', { 'class': 'td' }, ipInput)]),
				E('tr', { 'class': 'tr' }, [E('td', { 'class': 'td' }, _('Hostname')), E('td', { 'class': 'td' }, nameInput)])
			]),
			E('div', { 'class': 'right', 'style': 'margin-top:14px' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, _('Cancel')), ' ',
				E('button', {
					'class': 'btn cbi-button-apply',
					'click': function() {
						callSetStatic(client.mac || '', ipInput.value, nameInput.value).then(function(r) {
							ui.hideModal();
							ui.addNotification(null, E('p', {}, (r && r.output) || 'Done.'), (r && r.code === 0) ? 'info' : 'danger');
							if (r && r.code === 0) window.location.reload();
						});
					}
				}, _('Save Reservation'))
			])
		]);
	},

	showProxyModal: function(client) {
		var origin = window.location.origin;
		var macHex = String(client.mac || '').toLowerCase().replace(/[^0-9a-f]/g, '');
		var macSlug = (macHex.length === 12)
			? macHex.match(/.{2}/g).join('-')
			: String(client.ip || 'cam').replace(/[^0-9a-zA-Z_-]/g, '-');
		var previewUrl = origin + '/proxy/' + macSlug + '/';

		var portSelect = E('select', { 'class': 'cbi-input-select' }, [
			E('option', { 'value': '80' }, '80 · HTTP Camera Web UI'),
			E('option', { 'value': '443' }, '443 · HTTPS Camera Web UI'),
			E('option', { 'value': '8000' }, '8000 · Hikvision / SDK'),
			E('option', { 'value': '8080' }, '8080 · Alternate HTTP'),
			E('option', { 'value': 'custom' }, 'Custom Port...')
		]);
		var customPort = E('input', { 'type': 'number', 'class': 'cbi-input-text', 'value': '80', 'min': '1', 'max': '65535', 'style': 'width:110px' });
		portSelect.addEventListener('change', function() { if (portSelect.value !== 'custom') customPort.value = portSelect.value; });

		ui.showModal(_('Open Temporary Camera Web-UI Proxy (Nginx)'), [
			E('p', {}, _('Reach ') + client.ip + _(' from your Home LAN browser via Nginx reverse proxy while keeping the camera 100% air-gapped from the Internet.')),
			E('table', { 'class': 'table' }, [
				E('tr', { 'class': 'tr' }, [E('td', { 'class': 'td' }, _('Proxy URL')), E('td', { 'class': 'td' }, E('code', { 'style': 'color:#0071e3;font-weight:600' }, previewUrl))]),
				E('tr', { 'class': 'tr' }, [E('td', { 'class': 'td' }, _('Port Preset')), E('td', { 'class': 'td' }, portSelect)]),
				E('tr', { 'class': 'tr' }, [E('td', { 'class': 'td' }, _('Target Port')), E('td', { 'class': 'td' }, customPort)])
			]),
			E('div', { 'class': 'right', 'style': 'margin-top:14px' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, _('Cancel')), ' ',
				E('button', {
					'class': 'btn cbi-button-apply',
					'click': function() {
						var p = parseInt(customPort.value, 10) || 80;
						callOpenProxy(client.ip, p, client.mac || '').then(function(r) {
							ui.hideModal();
							if (r && r.code === 0) {
								var url = origin + (r.path || ('/proxy/' + macSlug + '/'));
								ui.addNotification(null, E('div', {}, [
									E('p', {}, r.output),
									E('p', {}, E('a', { 'class': 'btn cbi-button-action', 'href': url, 'target': '_blank' }, _('Open Camera Web UI (') + url + ')'))
								]), 'info');
								setTimeout(function() { window.location.reload(); }, 900);
							} else {
								ui.addNotification(null, E('p', {}, (r && r.output) || 'Failed to open Nginx proxy.'), 'danger');
							}
						});
					}
				}, _('Open Nginx Proxy'))
			])
		]);
	},

	showOnboardModal: function(client) {
		var minsSelect = E('select', { 'class': 'cbi-input-select' }, [
			E('option', { 'value': '5' }, '5 minutes'),
			E('option', { 'value': '10', 'selected': 'selected' }, '10 minutes (Recommended)'),
			E('option', { 'value': '15' }, '15 minutes'),
			E('option', { 'value': '30' }, '30 minutes')
		]);
		ui.showModal(_('Timed Single-IP Internet Onboarding'), [
			E('p', {}, _('Temporarily allows ONLY ') + client.ip + _(' to reach the Internet for initial cloud-app pairing (Tapo, Ezviz, Tuya). Automatically locks back down when the timer ends.')),
			E('table', { 'class': 'table' }, [
				E('tr', { 'class': 'tr' }, [E('td', { 'class': 'td' }, _('Device')), E('td', { 'class': 'td' }, E('code', {}, client.ip + (client.mac ? (' · ' + client.mac) : '')))]),
				E('tr', { 'class': 'tr' }, [E('td', { 'class': 'td' }, _('Auto-Revoke Timer')), E('td', { 'class': 'td' }, minsSelect)])
			]),
			E('div', { 'class': 'right', 'style': 'margin-top:14px' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, _('Cancel')), ' ',
				E('button', {
					'class': 'btn cbi-button-apply',
					'click': function() {
						callEnableOnboard(client.ip, client.mac || '', parseInt(minsSelect.value, 10) || 10).then(function(r) {
							ui.hideModal();
							ui.addNotification(null, E('p', {}, (r && r.output) || 'Enabled.'), (r && r.code === 0) ? 'info' : 'danger');
							if (r && r.code === 0) window.location.reload();
						});
					}
				}, _('Start Timed Onboarding'))
			])
		]);
	},

	render: function(data) {
		apple.injectCss();
		var d = data || {};
		var host = window.location.hostname;
		var rtspPort = d.rtsp_port || '554';
		var webrtcPort = d.webrtc_port || '8889';
		var clients = d.clients || [];
		var proxies = d.proxies || [];
		var newDevs = d.new_devices || [];
		var onboarding = d.onboarding || [];
		var wifi = d.wifi || {};
		var self = this;

		var newBanner = '';
		if (newDevs.length > 0) {
			newBanner = E('div', { 'class': 'nvr-banner-green' }, [
				E('div', { 'style': 'font-weight:700;font-size:14.5px;margin-bottom:8px;color:var(--nvr-green)' },
					_('New Camera Detected on Isolated Camera LAN')),
				E('div', {}, newDevs.map(function(nd) {
					return E('div', { 'style': 'display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:6px 0' }, [
						E('strong', {}, nd.ip),
						E('span', { 'class': 'nvr-code' }, nd.mac),
						nd.hostname ? E('span', { 'style': 'color:var(--nvr-muted)' }, nd.hostname) : '',
						E('button', { 'class': 'nvr-btn nvr-btn-green nvr-btn-sm', 'click': function() { self.showAdoptModal({ ip: nd.ip, mac: nd.mac, hostname: nd.hostname }, d); } }, _('Adopt Now')),
						E('button', { 'class': 'nvr-btn nvr-btn-sm', 'click': function() { callDismissNew(nd.mac).then(function() { window.location.reload(); }); } }, _('Dismiss'))
					]);
				}))
			]);
		}

		var isoPill = d.isolated
			? E('span', { 'class': 'nvr-pill nvr-pill-green' }, [E('span', { 'class': 'nvr-dot' }), _('Air-Gapped')])
			: E('span', { 'class': 'nvr-pill nvr-pill-red' }, [E('span', { 'class': 'nvr-dot' }), _('Check Firewall')]);

		var wifiEn = E('input', { 'type': 'checkbox' });
		if (wifi.enabled) wifiEn.checked = true;
		var wifiSsid = E('input', { 'type': 'text', 'class': 'nvr-input', 'value': wifi.ssid || 'CCTV-CamNet' });
		var wifiKey = E('input', { 'type': 'text', 'class': 'nvr-input', 'value': wifi.key || 'CamNet8350!' });
		var wifiChan = E('select', { 'class': 'nvr-select' }, [
			E('option', { 'value': 'auto' }, 'Auto'),
			E('option', { 'value': '1' }, 'Channel 1'),
			E('option', { 'value': '6' }, 'Channel 6'),
			E('option', { 'value': '11' }, 'Channel 11')
		]);
		wifiChan.value = (['auto', '1', '6', '11'].indexOf(String(wifi.channel)) >= 0) ? String(wifi.channel) : 'auto';

		var wifiQrBox = E('div', { 'style': 'width:154px;padding:10px;background:#fff;border:1px solid rgba(0,0,0,0.08);border-radius:14px;box-shadow:0 2px 10px rgba(0,0,0,0.05)' });
		function updateWifiQr() { dom.content(wifiQrBox, renderQrSvgNode(buildWifiQrPayload(wifiSsid.value, wifiKey.value), 4)); }
		updateWifiQr();
		wifiSsid.addEventListener('input', updateWifiQr);
		wifiKey.addEventListener('input', updateWifiQr);

		var cliTableWrap = E('div', {});
		var onvifStatusEl = E('span', { 'class': 'nvr-card-sub', 'style': 'margin:0' }, '');

		function renderClientsTable(clientList) {
			if (clientList.length === 0) {
				dom.content(cliTableWrap, E('div', { 'class': 'nvr-empty' }, [
					E('strong', {}, _('No Cameras Discovered Yet')),
					_('Plug IP cameras into LAN ports 1-4 or hold a cctv-sd camera lens up to the Wi-Fi QR below, then click "Discover ONVIF".')
				]));
				return;
			}
			dom.content(cliTableWrap, E('div', { 'class': 'nvr-table-wrap' }, E('table', { 'class': 'nvr-table' }, [
				E('thead', {}, E('tr', {}, [
					E('th', {}, _('Camera IP')),
					E('th', {}, _('Hardware / Mode')),
					E('th', {}, _('Lease')),
					E('th', {}, _('Home LAN RTSP Proxy')),
					E('th', {}, _('Actions'))
				])),
				E('tbody', {}, clientList.map(function(c) {
					var ov = self.onvifMap[c.ip];
					var proxyCell = (c.cameras && c.cameras.length > 0)
						? E('div', { 'style': 'display:flex;flex-direction:column;gap:4px' }, c.cameras.map(function(cn) {
							return apple.makeCopyPill(apple.rtspProxyUrl(host, rtspPort, cn));
						}))
						: E('span', { 'class': 'nvr-pill nvr-pill-gray' }, _('Not Adopted'));

					var badges = [E('span', { 'class': 'nvr-code' }, c.mac || '-')];
					if (c.managed_section) {
						badges.push(E('div', { 'style': 'margin-top:4px' },
							E('span', { 'class': c.webui_locked ? 'nvr-pill nvr-pill-purple' : 'nvr-pill nvr-pill-blue' },
								c.webui_locked ? _('Managed · WebUI Locked') : _('Managed (cctv-sd)'))));
					} else if (ov) {
						badges.push(E('div', { 'style': 'margin-top:4px' },
							E('span', { 'class': ov.is_cctv_sd ? 'nvr-pill nvr-pill-purple' : 'nvr-pill nvr-pill-blue' },
								(ov.is_cctv_sd ? 'cctv-sd · ' : 'ONVIF · ') + ov.model)));
					}

					var actBtns = [];
					if (c.managed_section) {
						var mainCam = (c.cameras && c.cameras.length > 0) ? c.cameras[0] : c.managed_section;
						var wrUrl = 'http://' + host + ':' + webrtcPort + '/' + encodeURIComponent(mainCam) + '/';
						actBtns.push(E('button', {
							'class': 'nvr-btn nvr-btn-primary nvr-btn-sm',
							'click': function() { sdPanel.openManageModal(c.managed_section, mainCam, wrUrl); }
						}, _('Manage (PTZ/Settings)')));
					} else {
						actBtns.push(E('button', {
							'class': 'nvr-btn nvr-btn-primary nvr-btn-sm',
							'click': function() { self.showAdoptModal(c, d); }
						}, _('Adopt')));
					}
					if (!c.webui_locked) {
						actBtns.push(E('button', { 'class': 'nvr-btn nvr-btn-soft-blue nvr-btn-sm', 'click': function() { self.showProxyModal(c); } }, _('Web UI')));
					}
					actBtns.push(E('button', { 'class': 'nvr-btn nvr-btn-sm', 'disabled': !c.mac, 'click': function() { self.showStaticModal(c); } }, _('Static IP')));
					actBtns.push(E('button', { 'class': 'nvr-btn nvr-btn-sm', 'click': function() { self.showOnboardModal(c); } }, _('10m Cloud')));

					return E('tr', {}, [
						E('td', { 'style': 'font-variant-numeric:tabular-nums' }, E('strong', {}, c.ip)),
						E('td', {}, badges),
						E('td', {}, [
							E('div', { 'style': 'font-weight:500' }, c.hostname || (ov ? ov.model : '(unnamed)')),
							E('div', { 'style': 'font-size:12px;color:var(--nvr-muted)' },
								c.source + (c.static_lease ? ' · Static' : '') + (c.state ? ' · ' + c.state : ''))
						]),
						E('td', {}, proxyCell),
						E('td', {}, E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:6px' }, actBtns))
					]);
				}))
			])));
		}
		renderClientsTable(clients);

		function runOnvifScan() {
			onvifStatusEl.textContent = _('Scanning br-camlan (ONVIF WS-Discovery + cctv-sd detect)...');
			callDiscoverOnvif().then(function(r) {
				var devs = (r && r.devices) ? r.devices : [];
				var merged = clients.slice();
				var seenIp = {};
				merged.forEach(function(c) { seenIp[c.ip] = true; });
				devs.forEach(function(ov) {
					self.onvifMap[ov.ip] = ov;
					if (!seenIp[ov.ip]) {
						merged.push({ ip: ov.ip, mac: ov.mac || '', hostname: ov.model || 'ONVIF Camera', source: ov.is_cctv_sd ? 'cctv-sd' : 'ONVIF', state: 'ONLINE', static_lease: false, cameras: [] });
						seenIp[ov.ip] = true;
					}
				});
				onvifStatusEl.textContent = _('Found ') + devs.length + _(' camera(s) on br-camlan.');
				renderClientsTable(merged);
			}).catch(function(err) {
				onvifStatusEl.textContent = _('Scan error: ') + err.message;
			});
		}

		return E('div', { 'class': 'nvr-apple' }, [
			E('div', { 'class': 'nvr-hero' }, [
				E('div', {}, [
					E('div', { 'style': 'display:flex;align-items:center;gap:10px;flex-wrap:wrap' }, [
						E('h2', { 'class': 'nvr-hero-title' }, _('Camera Network & Setup')),
						isoPill
					]),
					E('p', { 'class': 'nvr-hero-sub' }, _('Discover, adopt, lock camera WebUI, and control PTZ/settings on your air-gapped Camera LAN'))
				]),
				E('div', { 'class': 'nvr-hero-actions' }, [
					E('button', { 'class': 'nvr-btn nvr-btn-primary', 'click': runOnvifScan }, _('Discover ONVIF / cctv-sd')),
					E('button', { 'class': 'nvr-btn nvr-btn-soft-blue', 'click': function() { self.showQrScannerModal(d); } }, _('Scan Camera QR')),
					E('button', { 'class': 'nvr-btn', 'click': function() { window.location.reload(); } }, _('Refresh'))
				])
			]),

			newBanner,

			E('div', { 'class': 'nvr-split' }, [
				E('div', { 'class': 'nvr-kpi' }, [
					E('div', { 'class': 'nvr-kpi-label' }, _('Home LAN · Physical WAN Port')),
					E('div', { 'class': 'nvr-kpi-value' }, ((d.home_lan_ips || [])[0] || '192.168.199.1').replace(/\/\d+$/, '')),
					E('div', { 'class': 'nvr-kpi-meta' }, [
						E('div', {}, _('All IPs: ') + ((d.home_lan_ips || []).join(', ') || 'Fallback 192.168.199.1')),
						E('div', { 'style': 'margin-top:4px' }, [
							_('Proxy Format: '), apple.makeCopyPill(apple.rtspProxyUrl(host, rtspPort, 'cam1'))
						])
					])
				]),
				E('div', { 'class': 'nvr-kpi' }, [
					E('div', { 'class': 'nvr-kpi-label' }, _('Isolated Camera LAN · LAN 1-4 + 2.4 GHz Wi-Fi')),
					E('div', { 'class': 'nvr-kpi-value' }, '10.10.20.1 / 24'),
					E('div', { 'class': 'nvr-kpi-meta' }, _('DHCP pool .100–.239 · No Gateway · No DNS · Local NTP 10.10.20.1 · Zero route to Home LAN or Internet'))
				])
			]),

			E('div', { 'class': 'nvr-card' }, [
				E('div', { 'class': 'nvr-card-head' }, [
					E('div', {}, [
						E('h3', { 'class': 'nvr-card-title' }, _('Discovered & Managed Cameras')),
						onvifStatusEl
					])
				]),
				cliTableWrap
			]),

			E('div', { 'class': 'nvr-card' }, [
				E('div', { 'class': 'nvr-card-head' }, [
					E('div', {}, [
						E('h3', { 'class': 'nvr-card-title' }, _('Isolated Camera Wi-Fi AP & Lens QR Onboarding')),
						E('p', { 'class': 'nvr-card-sub' }, _('Dedicated 2.4 GHz SSID bound strictly to isolated camlan (compatible with cctv-sd vf-qrsetup)'))
					]),
					wifi.exists
						? E('span', { 'class': wifi.enabled ? 'nvr-pill nvr-pill-green' : 'nvr-pill nvr-pill-gray' },
							[E('span', { 'class': 'nvr-dot' }), wifi.enabled ? _('Wi-Fi Active') : _('Wi-Fi Off')])
						: ''
				]),
				wifi.exists
					? E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:24px;align-items:flex-start' }, [
						E('div', { 'style': 'flex:1;min-width:260px' }, [
							E('div', { 'class': 'nvr-form-grid' }, [
								E('label', {}, _('Enable Camera Wi-Fi')), E('div', {}, [wifiEn, ' ', E('span', { 'style': 'font-size:13px;color:var(--nvr-muted)' }, 'Network: ' + (wifi.network || 'camlan'))]),
								E('label', {}, _('Wi-Fi SSID')), wifiSsid,
								E('label', {}, _('WPA2 Password')), wifiKey,
								E('label', {}, _('2.4 GHz Channel')), wifiChan
							]),
							E('div', { 'style': 'margin-top:14px;display:flex;gap:8px;flex-wrap:wrap' }, [
								E('button', {
									'class': 'nvr-btn nvr-btn-primary',
									'click': function() {
										callSetWifi(!!wifiEn.checked, wifiSsid.value, wifiKey.value, wifiChan.value).then(function(r) {
											ui.addNotification(null, E('p', {}, (r && r.output) || 'Updated.'), (r && r.code === 0) ? 'info' : 'danger');
											if (r && r.code === 0) window.location.reload();
										});
									}
								}, _('Save Wi-Fi')),
								E('button', { 'class': 'nvr-btn', 'click': function() { self.showWifiLargeQrModal(wifiSsid.value, wifiKey.value); } }, _('Enlarge QR for Lens'))
							])
						]),
						E('div', { 'style': 'text-align:center' }, [
							wifiQrBox,
							E('div', { 'style': 'font-size:11.5px;color:var(--nvr-muted);max-width:160px;margin-top:6px;line-height:1.35' },
								_('WIFI:T:WPA QR for cctv-sd (vf-qrsetup), Thingino, OpenIPC & phones.'))
						])
					])
					: E('div', { 'class': 'nvr-empty' }, _('2.4 GHz Wi-Fi radio initializing...'))
			]),

			E('div', { 'class': 'nvr-split' }, [
				E('div', { 'class': 'nvr-card', 'style': 'margin-bottom:0' }, [
					E('div', { 'class': 'nvr-card-head' }, [
						E('div', {}, [
							E('h3', { 'class': 'nvr-card-title' }, _('Timed Cloud Onboarding')),
							E('p', { 'class': 'nvr-card-sub' }, _('Single-IP temporary Internet windows (auto-revoke)'))
						]),
						onboarding.length > 0
							? E('button', { 'class': 'nvr-btn nvr-btn-danger nvr-btn-sm', 'click': function() { callLockdownOnboard('ALL').then(function() { window.location.reload(); }); } }, _('Lock Down All'))
							: ''
					]),
					onboarding.length === 0
						? E('div', { 'class': 'nvr-empty', 'style': 'padding:16px' }, _('All cameras are 100% air-gapped.'))
						: E('table', { 'class': 'nvr-table' }, [
							E('tbody', {}, onboarding.map(function(ob) {
								return E('tr', {}, [
									E('td', {}, E('strong', {}, ob.ip)),
									E('td', {}, E('span', { 'class': 'nvr-pill nvr-pill-orange' }, '~' + Math.ceil((ob.remaining_sec || 0) / 60) + 'm left')),
									E('td', { 'style': 'text-align:right' }, E('button', {
										'class': 'nvr-btn nvr-btn-danger nvr-btn-sm',
										'click': function() { callLockdownOnboard(ob.ip).then(function() { window.location.reload(); }); }
									}, _('Lock Down')))
								]);
							}))
						])
				]),

				E('div', { 'class': 'nvr-card', 'style': 'margin-bottom:0' }, [
					E('div', { 'class': 'nvr-card-head' }, [
						E('div', {}, [
							E('h3', { 'class': 'nvr-card-title' }, _('Temporary Web-UI Proxies')),
							E('p', { 'class': 'nvr-card-sub' }, _('One-way Home LAN setup links (close when done)'))
						]),
						proxies.length > 0
							? E('button', { 'class': 'nvr-btn nvr-btn-danger nvr-btn-sm', 'click': function() { callCloseProxy('ALL').then(function() { window.location.reload(); }); } }, _('Close All'))
							: ''
					]),
					proxies.length === 0
						? E('div', { 'class': 'nvr-empty', 'style': 'padding:16px' }, _('No setup proxies open.'))
						: E('table', { 'class': 'nvr-table' }, [
							E('tbody', {}, proxies.map(function(p) {
								var isNginx = !!p.path;
								var url = isNginx ? (window.location.origin + p.path) : ((p.dest_port === 443 ? 'https' : 'http') + '://' + host + ':' + p.ext_port + '/');
								var lbl = isNginx ? (p.path + ' ↗') : (':' + p.ext_port + ' ↗');
								return E('tr', {}, [
									E('td', {}, E('a', { 'href': url, 'target': '_blank', 'style': 'color:var(--nvr-blue);font-weight:600;font-family:ui-monospace,monospace' }, lbl)),
									E('td', {}, E('span', { 'class': 'nvr-code' }, p.dest_ip + ':' + p.dest_port)),
									E('td', { 'style': 'text-align:right' }, E('button', {
										'class': 'nvr-btn nvr-btn-danger nvr-btn-sm',
										'click': function() { callCloseProxy(p.section).then(function() { window.location.reload(); }); }
									}, _('Close')))
								]);
							}))
						])
				])
			])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
