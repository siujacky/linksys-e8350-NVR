'use strict';
'require view';
'require rpc';
'require ui';
'require dom';
'require cctv_nvr.apple_ui as apple';
'require cctv_nvr.cctv_sd_panel as sdPanel';

var callStatus = rpc.declare({ object: 'luci.cctv_nvr', method: 'status', expect: {} });
var callServiceAction = rpc.declare({ object: 'luci.cctv_nvr', method: 'service_action', params: ['action'], expect: {} });
var callGetLogs = rpc.declare({ object: 'luci.cctv_nvr', method: 'get_logs', expect: {} });
var callGetYaml = rpc.declare({ object: 'luci.cctv_nvr', method: 'get_yaml', expect: {} });
var callSaveYaml = rpc.declare({ object: 'luci.cctv_nvr', method: 'save_custom_yaml', params: ['content', 'enable'], expect: {} });

function fmtRateBytes(bps) {
	if (!bps || bps < 1) return '0 KB/s';
	if (bps >= 1048576) return (bps / 1048576).toFixed(2) + ' MB/s';
	if (bps >= 1024) return (bps / 1024).toFixed(0) + ' KB/s';
	return Math.round(bps) + ' B/s';
}

function fmtMbps(bps) {
	if (!bps || bps < 1) return '0.00 Mbps';
	var mbps = (bps * 8) / 1000000;
	if (mbps >= 10) return mbps.toFixed(1) + ' Mbps';
	if (mbps >= 0.1) return mbps.toFixed(2) + ' Mbps';
	return Math.round((bps * 8) / 1000) + ' kbps';
}

function fmtUptime(sec) {
	var s = Math.max(0, Math.floor(sec || 0));
	var d = Math.floor(s / 86400);
	var h = Math.floor((s % 86400) / 3600);
	var m = Math.floor((s % 3600) / 60);
	if (d > 0) return d + 'd ' + h + 'h ' + m + 'm';
	if (h > 0) return h + 'h ' + m + 'm';
	return m + 'm ' + (s % 60) + 's';
}

function fmtRetention(availBytes, writeBps) {
	if (!availBytes || availBytes <= 0 || !writeBps || writeBps < 4096) return '';
	var days = availBytes / (writeBps * 86400);
	if (days >= 365) return '~' + (days / 365).toFixed(1) + ' yrs est.';
	if (days >= 1) return '~' + days.toFixed(1) + ' days est.';
	var hrs = days * 24;
	return '~' + hrs.toFixed(1) + ' hrs est.';
}

function renderSparkline(samples) {
	var maxVal = 65536; // 64 KB/s floor so tiny writes stay visible proportionally
	samples.forEach(function(v) { if (v > maxVal) maxVal = v; });
	var bars = [];
	var pad = Math.max(0, 20 - samples.length);
	for (var i = 0; i < pad; i++) {
		bars.push(E('div', { 'class': 'nvr-spark-bar idle', 'style': 'height:2px' }));
	}
	samples.forEach(function(v) {
		var pct = v > 0 ? Math.max(10, Math.min(100, Math.round((v / maxVal) * 100))) : 0;
		bars.push(E('div', {
			'class': 'nvr-spark-bar' + (v <= 0 ? ' idle' : ''),
			'style': 'height:' + (pct > 0 ? (pct + '%') : '2px'),
			'title': fmtRateBytes(v)
		}));
	});
	return E('div', { 'class': 'nvr-spark' }, bars);
}

return view.extend({
	_pollTimer: null,
	_livePaused: false,

	load: function() {
		apple.injectCss();
		return Promise.all([callStatus(), callGetLogs()]);
	},

	stopPolling: function() {
		if (this._pollTimer) {
			clearInterval(this._pollTimer);
			this._pollTimer = null;
		}
	},

	handleAction: function(action, label) {
		ui.showModal(_('Applying Action'), [
			E('p', { 'class': 'spinning' }, _('Executing: ') + label + ' ...')
		]);
		return callServiceAction(action).then(function(res) {
			ui.hideModal();
			var ok = (res && res.code === 0);
			ui.addNotification(null, E('p', {}, (res && res.output) || (ok ? 'Done.' : 'Failed.')), ok ? 'info' : 'danger');
			if (ok) setTimeout(function() { window.location.reload(); }, 900);
		}).catch(function(err) {
			ui.hideModal();
			ui.addNotification(null, E('p', {}, _('Error: ') + err.message), 'danger');
		});
	},

	showYamlEditorModal: function() {
		return callGetYaml().then(function(res) {
			var ta = E('textarea', {
				'style': 'width:100%;height:340px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;padding:10px;border-radius:10px;border:1px solid #d2d2d7'
			}, (res && res.content) || '');
			var chk = E('input', { 'type': 'checkbox', 'checked': (res && res.custom_enabled) ? 'checked' : null });
			ui.showModal(_('Advanced MediaMTX YAML'), [
				E('p', { 'style': 'font-size:13px;color:#6e6e73;margin-top:0' },
					_('When enabled, /etc/mediamtx/mediamtx.custom.yml overrides auto-generated camera & storage settings.')),
				E('label', { 'style': 'display:flex;align-items:center;gap:8px;margin-bottom:10px;font-weight:600;font-size:13px' }, [
					chk, _('Enable Custom Raw YAML Override')
				]),
				ta,
				E('div', { 'class': 'right', 'style': 'margin-top:12px;display:flex;justify-content:flex-end;gap:8px' }, [
					E('button', { 'class': 'nvr-btn', 'click': ui.hideModal }, _('Cancel')),
					E('button', {
						'class': 'nvr-btn nvr-btn-primary',
						'click': function() {
							callSaveYaml(ta.value, !!chk.checked).then(function(r) {
								ui.hideModal();
								var ok = (r && r.code === 0);
								ui.addNotification(null, E('p', {}, (r && r.output) || 'Saved.'), ok ? 'info' : 'danger');
								if (ok) setTimeout(function() { window.location.reload(); }, 900);
							});
						}
					}, _('Save & Restart MediaMTX'))
				])
			]);
		});
	},

	render: function(data) {
		apple.injectCss();
		var self = this;
		self.stopPolling();

		var host = window.location.hostname;
		var isHttps = (window.location.protocol === 'https:');

		// Live telemetry state across 3-second polls
		var prev = null;
		var writeHistory = [];
		var smoothWriteBps = 0;

		var heroStatusSlot = E('span', {});
		var heroStartStopSlot = E('span', {});
		var kpiHost = E('div', { 'class': 'nvr-kpi-grid-6' });
		var streamHost = E('div', {});
		var logPre = E('pre', { 'class': 'nvr-console' }, (data[1] && data[1].logs) || '');

		var liveToggleBtn = E('button', {
			'type': 'button',
			'class': 'nvr-pill nvr-pill-green',
			'style': 'cursor:pointer;border:none',
			'click': function() {
				self._livePaused = !self._livePaused;
				dom.content(liveToggleBtn, self._livePaused
					? [E('span', { 'class': 'nvr-dot' }), _('Paused')]
					: [E('span', { 'class': 'nvr-dot' }), _('Live · 3s')]);
				liveToggleBtn.className = self._livePaused ? 'nvr-pill nvr-pill-gray' : 'nvr-pill nvr-pill-green';
			}
		}, [E('span', { 'class': 'nvr-dot' }), _('Live · 3s')]);

		function computeRates(st) {
			var tel = st.telemetry || {};
			var rates = {
				hasSample: false,
				cpuPct: null,
				ssdWriteBps: 0, ssdReadBps: 0,
				hddWriteBps: 0, hddReadBps: 0,
				totalWriteBps: 0, totalReadBps: 0,
				camlanRxBps: 0, homelanTxBps: 0,
				pathRxBps: {}
			};

			if (prev && prev.telemetry && tel.timestamp_ms && prev.telemetry.timestamp_ms) {
				var dt = (tel.timestamp_ms - prev.telemetry.timestamp_ms) / 1000;
				if (dt >= 0.4 && dt <= 60) {
					rates.hasSample = true;

					// CPU %
					var c1 = prev.telemetry.cpu || {};
					var c2 = tel.cpu || {};
					var dTot = (c2.total || 0) - (c1.total || 0);
					var dIdle = (c2.idle || 0) - (c1.idle || 0);
					if (dTot > 0) {
						rates.cpuPct = Math.max(0, Math.min(100, Math.round(((dTot - dIdle) / dTot) * 100)));
					}

					// Disk write & read speeds (non-waking /proc/diskstats deltas)
					var d1 = prev.telemetry.disks || {};
					var d2 = tel.disks || {};
					if (d1.ssd && d2.ssd && d1.ssd.device === d2.ssd.device) {
						rates.ssdWriteBps = Math.max(0, ((d2.ssd.write_bytes || 0) - (d1.ssd.write_bytes || 0)) / dt);
						rates.ssdReadBps = Math.max(0, ((d2.ssd.read_bytes || 0) - (d1.ssd.read_bytes || 0)) / dt);
					}
					if (d1.hdd && d2.hdd && d1.hdd.device === d2.hdd.device) {
						rates.hddWriteBps = Math.max(0, ((d2.hdd.write_bytes || 0) - (d1.hdd.write_bytes || 0)) / dt);
						rates.hddReadBps = Math.max(0, ((d2.hdd.read_bytes || 0) - (d1.hdd.read_bytes || 0)) / dt);
					}
					rates.totalWriteBps = rates.ssdWriteBps + rates.hddWriteBps;
					rates.totalReadBps = rates.ssdReadBps + rates.hddReadBps;

					// Exponential moving average for smooth retention estimate
					smoothWriteBps = smoothWriteBps > 0 ? (smoothWriteBps * 0.65 + rates.totalWriteBps * 0.35) : rates.totalWriteBps;

					// Network bitrates (CamLAN ingest & Home LAN viewer outbound)
					var n1 = prev.telemetry.net || {};
					var n2 = tel.net || {};
					if (n1.camlan && n2.camlan) {
						rates.camlanRxBps = Math.max(0, ((n2.camlan.rx_bytes || 0) - (n1.camlan.rx_bytes || 0)) / dt);
					}
					if (n1.homelan && n2.homelan) {
						rates.homelanTxBps = Math.max(0, ((n2.homelan.tx_bytes || 0) - (n1.homelan.tx_bytes || 0)) / dt);
					}

					// Per-path live bitrate
					var prevPaths = {};
					(prev.paths || []).forEach(function(pp) { if (pp && pp.name) prevPaths[pp.name] = pp; });
					(st.paths || []).forEach(function(cp) {
						if (cp && cp.name && prevPaths[cp.name]) {
							var drx = (cp.bytesReceived || 0) - (prevPaths[cp.name].bytesReceived || 0);
							if (drx >= 0) rates.pathRxBps[cp.name] = drx / dt;
						}
					});

					writeHistory.push(rates.totalWriteBps);
					if (writeHistory.length > 20) writeHistory.shift();
				}
			}
			prev = st;
			return rates;
		}

		function updateDashboard(st) {
			st = st || {};
			var ports = st.ports || { rtsp: '554', rtmp: '1935', webrtc: '8889', hls: '8888', srt: '8890', playback: '9996' };
			var net = st.network || {};
			var sto = st.storage || {};
			var sys = st.system || {};
			var paths = st.paths || [];
			var tel = st.telemetry || {};
			var cpu = tel.cpu || {};
			var disks = tel.disks || {};
			var rates = computeRates(st);

			var pool = sto.pool || {};
			var ssd = sto.ssd || {};
			var hdd = sto.hdd || {};

			// Group primary camera + its *_sub channel into ONE single physical camera row & count
			var byName = {};
			paths.forEach(function(p) { if (p && p.name) byName[p.name] = p; });
			var groupedCams = [];
			paths.forEach(function(p) {
				if (!p || !p.name) return;
				if (/_sub$/.test(p.name) && byName[p.name.replace(/_sub$/, '')]) return;
				var sub = byName[p.name + '_sub'] || null;
				groupedCams.push({ main: p, sub: sub });
			});

			var totalCams = groupedCams.length;
			var onlineCams = groupedCams.filter(function(g) { return (g.main && g.main.ready) || (g.sub && g.sub.ready); }).length;
			var recCams = groupedCams.filter(function(g) { return (g.main && g.main.record) || (g.sub && g.sub.record); }).length;
			var totalViewers = paths.reduce(function(acc, p) { return acc + (p.readers || 0); }, 0);

			var memUsedPct = sys.mem_total_kb > 0
				? Math.round(((sys.mem_total_kb - sys.mem_avail_kb) / sys.mem_total_kb) * 100) : 0;
			var load1m = String(sys.loadavg || '0').split(/\s+/)[0] || '0.00';

			// Update Hero status & Start/Stop button
			dom.content(heroStatusSlot, st.running
				? E('span', { 'class': 'nvr-pill nvr-pill-green' }, [E('span', { 'class': 'nvr-dot' }), 'Running · ' + Math.round((st.rss_kb || 0) / 1024) + ' MB'])
				: E('span', { 'class': 'nvr-pill nvr-pill-red' }, [E('span', { 'class': 'nvr-dot' }), 'Stopped']));

			dom.content(heroStartStopSlot, st.running
				? E('button', { 'class': 'nvr-btn nvr-btn-danger', 'click': function() { self.handleAction('stop', 'Stop MediaMTX'); } }, _('Stop'))
				: E('button', { 'class': 'nvr-btn nvr-btn-green', 'click': function() { self.handleAction('start', 'Start Pool & MediaMTX'); } }, _('Start')));

			// 6-Card Live Telemetry KPI Grid
			var ssdDiskMeta = disks.ssd
				? ('SSD (' + disks.ssd.device + '): W ' + fmtRateBytes(rates.ssdWriteBps) + ' · R ' + fmtRateBytes(rates.ssdReadBps))
				: (ssd.mounted ? 'SSD Mounted' : 'SSD Not Mounted');
			var hddDiskMeta = disks.hdd
				? ('HDD (' + disks.hdd.device + '): ' + ((rates.hddWriteBps > 0 || rates.hddReadBps > 0)
					? ('W ' + fmtRateBytes(rates.hddWriteBps) + ' · R ' + fmtRateBytes(rates.hddReadBps))
					: 'Idle / Sleeping'))
				: 'HDD Not Attached';

			var availBytes = (pool.mounted ? (pool.avail_kb || 0) : (ssd.mounted ? (ssd.avail_kb || 0) : 0)) * 1024;
			var retEst = fmtRetention(availBytes, smoothWriteBps);

			var camInBps = rates.hasSample ? rates.camlanRxBps : 0;
			var homeOutBps = rates.hasSample ? rates.homelanTxBps : 0;
			var sumPathBps = 0;
			Object.keys(rates.pathRxBps).forEach(function(k) { sumPathBps += rates.pathRxBps[k]; });
			var displayInBps = Math.max(camInBps, sumPathBps);

			dom.content(kpiHost, [
				// 1. Cameras Online & Recording
				E('div', { 'class': 'nvr-kpi' }, [
					E('div', { 'class': 'nvr-kpi-label' }, _('Cameras & Recording')),
					E('div', { 'class': 'nvr-kpi-value' }, onlineCams + ' / ' + totalCams + ' Online'),
					E('div', { 'style': 'display:flex;gap:6px;flex-wrap:wrap;margin:4px 0' }, [
						recCams > 0
							? E('span', { 'class': 'nvr-pill nvr-pill-red' }, [E('span', { 'class': 'nvr-dot' }), recCams + ' Recording'])
							: E('span', { 'class': 'nvr-pill nvr-pill-gray' }, _('0 Recording')),
						E('span', { 'class': totalViewers > 0 ? 'nvr-pill nvr-pill-blue' : 'nvr-pill nvr-pill-gray' },
							totalViewers + (totalViewers === 1 ? ' Viewer' : ' Viewers'))
					]),
					E('div', { 'class': 'nvr-kpi-meta' }, paths.length + ' streams · RTSP :' + ports.rtsp + ' · WebRTC :' + ports.webrtc)
				]),

				// 2. Live Disk Write / Read Speed (Non-Waking /proc/diskstats!)
				E('div', { 'class': 'nvr-kpi' }, [
					E('div', { 'class': 'nvr-kpi-label' }, _('Disk Write Speed (Live)')),
					E('div', { 'class': 'nvr-kpi-value', 'style': 'font-variant-numeric:tabular-nums' },
						rates.hasSample ? (fmtRateBytes(rates.totalWriteBps) + ' W') : _('Sampling...')),
					renderSparkline(writeHistory),
					E('div', { 'class': 'nvr-kpi-meta', 'style': 'margin-top:4px' }, [
						E('div', {}, ssdDiskMeta),
						E('div', {}, hddDiskMeta)
					])
				]),

				// 3. Live Video Bitrate (CamLAN Ingest -> Home LAN Outbound)
				E('div', { 'class': 'nvr-kpi' }, [
					E('div', { 'class': 'nvr-kpi-label' }, _('Live Video Bitrate')),
					E('div', { 'class': 'nvr-kpi-value', 'style': 'font-variant-numeric:tabular-nums' },
						rates.hasSample ? (fmtMbps(displayInBps) + ' In') : _('Sampling...')),
					E('div', { 'class': 'nvr-kpi-meta', 'style': 'margin-top:4px' }, [
						E('div', {}, 'CamLAN Ingest: ' + (rates.hasSample ? fmtMbps(displayInBps) : '—')),
						E('div', {}, 'Home LAN Out: ' + (rates.hasSample ? fmtMbps(homeOutBps) : '—')),
						E('div', {}, 'Home IP: ' + ((net.home_lan_ips || []).filter(function(x) { return x.indexOf('192.168.199.') !== 0; }).join(', ') || (net.home_lan_ips || []).join(', ') || '192.168.199.1'))
					])
				]),

				// 4. Seamless Storage Pool & Retention Estimate
				E('div', { 'class': 'nvr-kpi' }, [
					E('div', { 'class': 'nvr-kpi-label' }, _('Seamless Storage Pool')),
					E('div', { 'class': 'nvr-kpi-value' }, pool.mounted ? (pool.used_pct + '% Used') : _('Not Mounted')),
					pool.mounted ? apple.makeBar(pool.used_pct) : '',
					E('div', { 'class': 'nvr-kpi-meta', 'style': 'margin-top:4px' }, pool.mounted
						? [
							E('div', {}, apple.fmtBytes((pool.avail_kb || 0) * 1024) + ' Free of ' + apple.fmtBytes((pool.total_kb || 0) * 1024)),
							E('div', {}, 'SSD ' + (ssd.mounted ? (ssd.used_pct + '%') : 'Off') + ' · HDD ' + (hdd.mounted ? (hdd.used_pct + '%') : 'Off') + (retEst ? (' · ' + retEst) : ''))
						]
						: _('Attach SSD / HDD in "Storage & Format" to enable recording.'))
				]),

				// 5. Router CPU & Thermal
				E('div', { 'class': 'nvr-kpi' }, [
					E('div', { 'class': 'nvr-kpi-label' }, _('Router CPU & Thermals')),
					E('div', { 'class': 'nvr-kpi-value', 'style': 'font-variant-numeric:tabular-nums' },
						(rates.cpuPct !== null) ? (rates.cpuPct + '% CPU') : ('Load ' + load1m)),
					apple.makeBar(rates.cpuPct !== null ? rates.cpuPct : Math.min(100, Math.round(parseFloat(load1m) * 50))),
					E('div', { 'class': 'nvr-kpi-meta', 'style': 'margin-top:4px' }, [
						E('div', {}, 'Load: ' + load1m + (cpu.temp_c ? (' · SoC ' + Math.round(cpu.temp_c) + '°C') : '')),
						E('div', {}, 'Uptime: ' + fmtUptime(sys.uptime_s))
					])
				]),

				// 6. Memory & Services
				E('div', { 'class': 'nvr-kpi' }, [
					E('div', { 'class': 'nvr-kpi-label' }, _('Memory & Services')),
					E('div', { 'class': 'nvr-kpi-value', 'style': 'font-variant-numeric:tabular-nums' },
						Math.round((sys.mem_avail_kb || 0) / 1024) + ' MB Free'),
					apple.makeBar(memUsedPct),
					E('div', { 'class': 'nvr-kpi-meta', 'style': 'margin-top:4px' }, [
						E('div', {}, 'RAM ' + memUsedPct + '% of ' + Math.round((sys.mem_total_kb || 0) / 1024) + ' MB'),
						E('div', {}, 'MediaMTX ' + Math.round((st.rss_kb || 0) / 1024) + ' MB · Nginx ' + Math.max(1, Math.round((st.nginx_rss_kb || 0) / 1024)) + ' MB')
					])
				])
			]);

			// Grouped Active Camera Streams Table (1 row per physical camera!)
			var webrtcBase = isHttps ? (window.location.origin + '/mtx-webrtc') : ('http://' + host + ':' + ports.webrtc);
			var hlsBase = isHttps ? (window.location.origin + '/mtx-hls') : ('http://' + host + ':' + ports.hls);

			if (groupedCams.length === 0) {
				dom.content(streamHost, E('div', { 'class': 'nvr-empty' }, [
					E('strong', {}, _('No Active Camera Streams Yet')),
					_('Open "Camera Network & Setup" to discover isolated cameras with 1-Click Adopt, or add RTSP URLs manually in "Cameras & Settings".')
				]));
			} else {
				dom.content(streamHost, E('div', { 'class': 'nvr-table-wrap' }, E('table', { 'class': 'nvr-table' }, [
					E('thead', {}, E('tr', {}, [
						E('th', {}, _('Camera')),
						E('th', {}, _('Status')),
						E('th', {}, _('Home LAN RTSP Proxy (Click to Copy)')),
						E('th', {}, _('Recording')),
						E('th', {}, _('Live Bitrate & Traffic')),
						E('th', {}, _('View & Control'))
					])),
					E('tbody', {}, groupedCams.map(function(g) {
						var p = g.main;
						var sub = g.sub;
						var rtspMain = apple.rtspProxyUrl(host, ports.rtsp, p.name);
						var rtspSub = sub ? apple.rtspProxyUrl(host, ports.rtsp, sub.name) : '';
						var webrtcMain = webrtcBase + '/' + encodeURIComponent(p.name) + '/';
						var webrtcSub = sub ? (webrtcBase + '/' + encodeURIComponent(sub.name) + '/') : '';
						var hlsMain = hlsBase + '/' + encodeURIComponent(p.name) + '/';
						var mg = p.managed_info || (sub && sub.managed_info) || null;

						var nameCell = [
							E('div', { 'style': 'display:flex;align-items:center;gap:6px;flex-wrap:wrap' }, [
								E('strong', {}, p.name),
								sub ? E('span', { 'class': 'nvr-pill nvr-pill-gray', 'style': 'font-size:10.5px;padding:2px 7px' }, 'HD + SD') : ''
							])
						];
						if (mg) {
							nameCell.push(E('div', { 'style': 'margin-top:4px' },
								E('span', { 'class': mg.webui_locked ? 'nvr-pill nvr-pill-purple' : 'nvr-pill nvr-pill-blue' },
									mg.webui_locked ? _('Managed · WebUI Locked') : _('Managed (cctv-sd)'))));
						}

						var statusCell = [
							p.ready
								? E('span', { 'class': 'nvr-pill nvr-pill-green' }, [E('span', { 'class': 'nvr-dot' }), 'Online' + ((p.tracks && p.tracks.length) ? ' · ' + p.tracks.join(', ') : '')])
								: E('span', { 'class': 'nvr-pill nvr-pill-orange' }, [E('span', { 'class': 'nvr-dot' }), 'Connecting'])
						];
						if (sub) {
							statusCell.push(E('div', { 'style': 'margin-top:4px;font-size:11.5px;color:var(--nvr-muted)' },
								'Sub (' + sub.name + '): ' + (sub.ready ? ('Online' + ((sub.tracks && sub.tracks.length) ? ' · ' + sub.tracks.join(', ') : '')) : 'Connecting')));
						}

						var rtspCell = [
							E('div', { 'style': 'display:flex;align-items:center;gap:6px;flex-wrap:wrap' }, [
								sub ? E('span', { 'style': 'font-size:11px;font-weight:700;color:var(--nvr-muted);min-width:22px' }, 'HD') : '',
								apple.makeCopyPill(rtspMain)
							])
						];
						if (sub) {
							rtspCell.push(E('div', { 'style': 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:5px' }, [
								E('span', { 'style': 'font-size:11px;font-weight:700;color:var(--nvr-muted);min-width:22px' }, 'SD'),
								apple.makeCopyPill(rtspSub)
							]));
						}

						var recMain = !!p.record;
						var recSub = !!(sub && sub.record);
						var isRec = (recMain || recSub);
						var recLbl = (recMain && recSub) ? 'REC (HD+SD)' : (recMain ? (sub ? 'REC (HD)' : 'REC') : 'REC (SD)');

						var rxTotal = (p.bytesReceived || 0) + (sub ? (sub.bytesReceived || 0) : 0);
						var txTotal = (p.bytesSent || 0) + (sub ? (sub.bytesSent || 0) : 0);
						var liveCamBps = (rates.pathRxBps[p.name] || 0) + (sub ? (rates.pathRxBps[sub.name] || 0) : 0);

						var trafficCell = [
							E('div', { 'style': 'font-weight:600;color:var(--nvr-blue)' },
								rates.hasSample ? (fmtMbps(liveCamBps) + ' (' + fmtRateBytes(liveCamBps) + ')') : apple.fmtBytes(rxTotal) + ' / ' + apple.fmtBytes(txTotal)),
							E('div', { 'style': 'font-size:11.5px;color:var(--nvr-muted);margin-top:3px' },
								'RX ' + apple.fmtBytes(rxTotal) + ' · TX ' + apple.fmtBytes(txTotal))
						];

						var actions = [
							E('a', { 'class': 'nvr-btn nvr-btn-soft-blue nvr-btn-sm', 'href': webrtcMain, 'target': '_blank' }, sub ? 'WebRTC HD' : 'WebRTC')
						];
						if (sub) actions.push(E('a', { 'class': 'nvr-btn nvr-btn-sm', 'href': webrtcSub, 'target': '_blank' }, 'SD'));
						actions.push(E('a', { 'class': 'nvr-btn nvr-btn-sm', 'href': hlsMain, 'target': '_blank' }, 'HLS'));
						if (mg && mg.section) {
							actions.unshift(E('button', {
								'type': 'button',
								'class': 'nvr-btn nvr-btn-primary nvr-btn-sm',
								'click': function() { sdPanel.openManageModal(mg.section, p.name, webrtcMain); }
							}, _('PTZ & Settings')));
						}

						return E('tr', {}, [
							E('td', {}, nameCell),
							E('td', {}, statusCell),
							E('td', {}, rtspCell),
							E('td', {}, isRec
								? E('span', { 'class': 'nvr-pill nvr-pill-red' }, [E('span', { 'class': 'nvr-dot' }), recLbl])
								: E('span', { 'class': 'nvr-pill nvr-pill-gray' }, 'Off')),
							E('td', { 'style': 'font-variant-numeric:tabular-nums' }, trafficCell),
							E('td', {}, E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:6px' }, actions))
						]);
					}))
				])));
			}
		}

		// Initial render from preloaded status
		updateDashboard(data[0] || {});

		// Silent, zero-error 3-second live telemetry polling (pauses automatically when tab is hidden)
		var pollInFlight = false;
		self._pollTimer = setInterval(function() {
			if (self._livePaused || pollInFlight || document.hidden) return;
			if (!document.body.contains(kpiHost)) { self.stopPolling(); return; }
			pollInFlight = true;
			callStatus().then(function(st) {
				pollInFlight = false;
				if (st && typeof st === 'object') updateDashboard(st);
			}).catch(function() {
				pollInFlight = false;
			});
		}, 3000);
		window.addEventListener('beforeunload', function() { self.stopPolling(); });

		return E('div', { 'class': 'nvr-apple' }, [
			E('div', { 'class': 'nvr-hero' }, [
				E('div', {}, [
					E('div', { 'style': 'display:flex;align-items:center;gap:10px;flex-wrap:wrap' }, [
						E('h2', { 'class': 'nvr-hero-title' }, _('NVR Dashboard & Control')),
						heroStatusSlot,
						liveToggleBtn
					]),
					E('p', { 'class': 'nvr-hero-sub' }, _('MediaMTX v1.21.4 · Live Disk/Bitrate Telemetry · Seamless Storage Pool (mergerfs) · Air-Gapped Camera LAN'))
				]),
				E('div', { 'class': 'nvr-hero-actions' }, [
					E('button', { 'class': 'nvr-btn nvr-btn-primary', 'click': function() { self.handleAction('restart', 'Restart Pool & MediaMTX'); } }, _('Restart & Apply')),
					heroStartStopSlot,
					E('button', { 'class': 'nvr-btn', 'click': function() { self.showYamlEditorModal(); } }, _('Edit YAML'))
				])
			]),

			kpiHost,

			E('div', { 'class': 'nvr-card' }, [
				E('div', { 'class': 'nvr-card-head' }, [
					E('div', {}, [
						E('h3', { 'class': 'nvr-card-title' }, _('Active Camera Streams')),
						E('p', { 'class': 'nvr-card-sub' }, _('Grouped by physical camera (HD + SD sub-channel combined) · Pulled from Air-Gapped Camera LAN'))
					]),
					E('div', { 'style': 'display:flex;gap:8px;flex-wrap:wrap' }, [
						E('button', { 'class': 'nvr-btn nvr-btn-sm', 'click': function() { self.handleAction('run_tier', 'Move SSD -> HDD Now'); } }, _('Move SSD → HDD')),
						E('button', { 'class': 'nvr-btn nvr-btn-sm', 'click': function() { self.handleAction('run_prune', 'Prune Oldest on HDD'); } }, _('Prune Oldest'))
					])
				]),
				streamHost
			]),

			E('div', { 'class': 'nvr-card' }, [
				E('div', { 'class': 'nvr-card-head' }, [
					E('div', {}, [
						E('h3', { 'class': 'nvr-card-title' }, _('System & Storage Activity')),
						E('p', { 'class': 'nvr-card-sub' }, _('MediaMTX, mergerfs tiering mover, hd-idle, and eSATA/USB kernel events'))
					]),
					E('button', {
						'class': 'nvr-btn nvr-btn-sm',
						'click': function() {
							callGetLogs().then(function(r) {
								if (r && r.logs != null) logPre.textContent = r.logs;
							}).catch(function() {});
						}
					}, _('Refresh Logs'))
				]),
				logPre
			])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
