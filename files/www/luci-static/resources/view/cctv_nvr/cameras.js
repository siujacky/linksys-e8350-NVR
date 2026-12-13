'use strict';
'require view';
'require form';
'require ui';
'require uci';
'require cctv_nvr.apple_ui as apple';

function canonicalCamBase(name) {
	return String(name || '').trim().toLowerCase().replace(/[_-]sub$/, '');
}

function maskSourcePass(url) {
	var s = String(url || '');
	return s.replace(/^((?:rtsp|rtsps|rtmp|http|https|srt):\/\/[^\/@:]+):[^@]+@/i, '$1:****@');
}

function validateDuration(section_id, value) {
	var v = String(value || '').trim();
	if (!v || !/^[0-9]+(ms|s|m|h|d)$/.test(v)) {
		return _('Duration must look like 0s, 10m, 1h, or 7d.');
	}
	return true;
}

return view.extend({
	render: function() {
		apple.injectCss();
		var m, s, o;

		m = new form.Map('cctv_nvr', '', '');

		s = m.section(form.NamedSection, 'main', 'global', _('MediaMTX Protocols & Storage Tiering'));
		s.tab('protocols', _('MediaMTX Protocols'));
		s.tab('tiering', _('Seamless Folder (mergerfs) & Tiering'));

		o = s.taboption('protocols', form.Flag, 'enabled', _('Enable MediaMTX NVR Service'));
		o.rmempty = false;

		o = s.taboption('protocols', form.Flag, 'custom_yaml', _('Use Custom Raw YAML Override'),
			_('Uses /etc/mediamtx/mediamtx.custom.yml verbatim instead of UCI settings (editable in Overview -> Edit YAML).'));
		o.rmempty = false;

		o = s.taboption('protocols', form.ListValue, 'log_level', _('Log Level'));
		o.value('error', 'Error'); o.value('warn', 'Warning'); o.value('info', 'Info'); o.value('debug', 'Debug');
		o.default = 'info';

		o = s.taboption('protocols', form.Flag, 'rtsp_enabled', _('Enable RTSP Server')); o.rmempty = false;
		o = s.taboption('protocols', form.Value, 'rtsp_port', _('RTSP Port (554 -> rtsp://<IP>/cam1)')); o.datatype = 'range(1,65535)'; o.default = '554';

		o = s.taboption('protocols', form.Flag, 'webrtc_enabled', _('Enable WebRTC Live View')); o.rmempty = false;
		o = s.taboption('protocols', form.Value, 'webrtc_port', _('WebRTC HTTP Port')); o.datatype = 'range(1,65535)'; o.default = '8889';
		o = s.taboption('protocols', form.Value, 'webrtc_udp_port', _('WebRTC Local UDP Port')); o.datatype = 'range(1,65535)'; o.default = '8189';

		o = s.taboption('protocols', form.Flag, 'hls_enabled', _('Enable HLS Streaming')); o.rmempty = false;
		o = s.taboption('protocols', form.Value, 'hls_port', _('HLS Port')); o.datatype = 'range(1,65535)'; o.default = '8888';
		o = s.taboption('protocols', form.ListValue, 'hls_variant', _('HLS Variant'));
		o.value('lowLatency', 'Low-Latency HLS (fMP4)');
		o.value('fmp4', 'Standard fMP4');
		o.value('mpegts', 'Legacy MPEG-TS');
		o.default = 'lowLatency';

		o = s.taboption('protocols', form.Flag, 'rtmp_enabled', _('Enable RTMP Server')); o.rmempty = false;
		o = s.taboption('protocols', form.Value, 'rtmp_port', _('RTMP Port')); o.datatype = 'range(1,65535)'; o.default = '1935';

		o = s.taboption('protocols', form.Flag, 'srt_enabled', _('Enable SRT Server')); o.rmempty = false;
		o = s.taboption('protocols', form.Value, 'srt_port', _('SRT UDP Port')); o.datatype = 'range(1,65535)'; o.default = '8890';

		o = s.taboption('protocols', form.Flag, 'playback_enabled', _('Enable Recording Playback API')); o.rmempty = false;
		o = s.taboption('protocols', form.Value, 'playback_port', _('Playback Port')); o.datatype = 'range(1,65535)'; o.default = '9996';

		o = s.taboption('protocols', form.Flag, 'metrics_enabled', _('Enable Prometheus Metrics')); o.rmempty = false;
		o = s.taboption('protocols', form.Value, 'metrics_port', _('Metrics Port')); o.datatype = 'range(1,65535)'; o.default = '9998';

		o = s.taboption('protocols', form.ListValue, 'default_format', _('Default Recording Format'));
		o.value('fmp4', 'fMP4 (.mp4 — Recommended)');
		o.value('mpegts', 'MPEG-TS (.ts)');
		o.default = 'fmp4';

		o = s.taboption('protocols', form.Value, 'default_segment', _('Default Segment Duration'));
		o.default = '10m';
		o.validate = validateDuration;

		o = s.taboption('tiering', form.Flag, 'pool_enabled', _('Enable Seamless Single Folder (mergerfs)'),
			_('Merges SSD Cache + HDD Archive into /mnt/nvr. New recordings hit SSD first so HDD sleeps; playback sees both drives seamlessly.'));
		o.rmempty = false;

		o = s.taboption('tiering', form.Value, 'pool_mount', _('Seamless Pool Mountpoint')); o.default = '/mnt/nvr';
		o = s.taboption('tiering', form.Value, 'pool_minfree', _('SSD Spillover Free-Space Floor')); o.default = '10G';
		o = s.taboption('tiering', form.Value, 'ssd_mount', _('SSD Cache Mountpoint')); o.default = '/mnt/ssd';
		o = s.taboption('tiering', form.Value, 'hdd_mount', _('HDD Archive Mountpoint')); o.default = '/mnt/hdd';

		o = s.taboption('tiering', form.Flag, 'tier_enabled', _('Auto-Move Closed Clips SSD → HDD (every 30 min)')); o.rmempty = false;
		o = s.taboption('tiering', form.Value, 'tier_threshold', _('SSD Move Threshold (%)')); o.datatype = 'range(10,95)'; o.default = '80';
		o = s.taboption('tiering', form.Value, 'tier_min_age', _('Min Closed Clip Age (minutes)')); o.datatype = 'range(2,120)'; o.default = '15';

		o = s.taboption('tiering', form.Flag, 'prune_enabled', _('Auto-Prune Oldest Clips on HDD (Ring Buffer)')); o.rmempty = false;
		o = s.taboption('tiering', form.Value, 'prune_threshold', _('HDD Max Usage (%)')); o.datatype = 'range(50,98)'; o.default = '88';

		s = m.section(
			form.GridSection,
			'camera',
			_('IP Cameras (Proxied to Home LAN as rtsp://<NVR-IP>/<Name>)'),
			_('Each physical camera may record only one stream (Main HD or Sub SD) at a time. Enabling Record on one stream automatically turns off its sibling stream.')
		);
		s.anonymous = true;
		s.addremove = true;
		s.sortable = true;
		s.addbtntitle = _('Add Camera');

		o = s.option(form.Flag, 'enabled', _('On')); o.editable = true; o.rmempty = false; o.default = '1';
		o = s.option(form.Value, 'name', _('Stream Name'));
		o.rmempty = false;
		o.placeholder = 'cam1';
		o.validate = function(section_id, value) {
			if (!value || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/.test(String(value).trim())) {
				return _('Stream name must be 1–32 characters (letters, digits, _ or -, starting with a letter or digit).');
			}
			return true;
		};
		o = s.option(form.Value, 'source', _('Source URL'));
		o.rmempty = false;
		o.placeholder = 'rtsp://admin:pass@10.10.20.11:554/stream1';
		o.cfgvalue = function(section_id) {
			return maskSourcePass(uci.get('cctv_nvr', section_id, 'source') || '');
		};
		o.write = function(section_id, value) {
			var v = String(value || '').trim();
			var orig = String(uci.get('cctv_nvr', section_id, 'source') || '');
			if (orig && v === maskSourcePass(orig)) {
				return;
			}
			return form.Value.prototype.write.call(this, section_id, v);
		};
		o.validate = function(section_id, value) {
			var v = String(value || '').trim();
			if (!/^(rtsp|rtsps|rtmp|http|https|srt):\/\/\S+$/i.test(v)) {
				return _('Source URL must start with rtsp://, rtsps://, rtmp://, http://, https://, or srt://.');
			}
			return true;
		};
		o = s.option(form.ListValue, 'transport', _('Transport'));
		o.value('tcp', 'TCP'); o.value('udp', 'UDP'); o.value('automatic', 'Auto');
		o.default = 'tcp';

		var recOpt = s.option(form.Flag, 'record', _('Record'));
		recOpt.editable = true;
		recOpt.rmempty = false;
		recOpt.default = '1';

		var clearSiblingRecord = function(opt, activeSectionId, notifyUser, commitUci) {
			var nameOpt = opt.section.getOption('name');
			var curName = (nameOpt && nameOpt.formvalue(activeSectionId)) || uci.get('cctv_nvr', activeSectionId, 'name') || activeSectionId;
			var base = canonicalCamBase(curName);
			if (!base) return;

			var disabledNames = [];
			uci.sections('cctv_nvr', 'camera', function(sec) {
				var sid = sec['.name'];
				if (sid === activeSectionId) return;
				var sibName = (nameOpt && nameOpt.formvalue(sid)) || sec.name || sid;
				if (canonicalCamBase(sibName) !== base) return;

				var sibElem = opt.getUIElement(sid);
				var uiChecked = sibElem ? sibElem.isChecked() : false;
				var uciChecked = (uci.get('cctv_nvr', sid, 'record') === '1');
				var shouldClear = commitUci ? (uiChecked || uciChecked) : (sibElem ? uiChecked : uciChecked);
				if (shouldClear) {
					if (sibElem) {
						if (typeof sibElem.setValue === 'function') sibElem.setValue('0');
						else if (sibElem.node) {
							var cb = sibElem.node.querySelector('input[type="checkbox"]');
							if (cb) cb.checked = false;
						}
					}
					if (commitUci) {
						uci.set('cctv_nvr', sid, 'record', '0');
					}
					disabledNames.push(sibName);
				}
			});

			if (notifyUser && disabledNames.length > 0) {
				ui.addNotification(
					null,
					E('p', {}, [
						_('Only one stream per camera can record at a time — turned off recording on ') +
						disabledNames.join(', ') +
						_(' in favor of ') + curName + '.'
					]),
					'info'
				);
			}
		};

		recOpt.onchange = function(ev, section_id, value) {
			if (value === '1') {
				clearSiblingRecord(this, section_id, true, false);
			}
		};

		var savedRecBases = {};
		recOpt.write = function(section_id, value) {
			var nameOpt = this.section.getOption('name');
			var curName = (nameOpt && nameOpt.formvalue(section_id)) || uci.get('cctv_nvr', section_id, 'name') || section_id;
			var base = canonicalCamBase(curName);
			if (value === '1') {
				if (base && savedRecBases[base] && savedRecBases[base] !== section_id) {
					return form.Flag.prototype.write.call(this, section_id, '0');
				}
				if (base) savedRecBases[base] = section_id;
				clearSiblingRecord(this, section_id, false, true);
			}
			return form.Flag.prototype.write.call(this, section_id, value);
		};

		o = s.option(form.ListValue, 'storage', _('Write Target'));
		o.value('pool', 'Seamless Pool (/mnt/nvr)');
		o.value('ssd', 'SSD Cache (/mnt/ssd)');
		o.value('hdd', 'HDD Archive (/mnt/hdd)');
		o.default = 'pool';
		o = s.option(form.Value, 'segment', _('Segment')); o.default = '10m'; o.modalonly = true; o.validate = validateDuration;
		o = s.option(form.Value, 'delete_after', _('MediaMTX Retention')); o.default = '0s'; o.modalonly = true; o.validate = validateDuration;

		return m.render().then(function(mapEl) {
			var rtspPort = uci.get('cctv_nvr', 'main', 'rtsp_port') || '554';
			var firstCam = 'cam1';
			var camSecs = uci.sections('cctv_nvr', 'camera') || [];
			for (var i = 0; i < camSecs.length; i++) {
				if (camSecs[i] && camSecs[i].name) {
					firstCam = camSecs[i].name;
					break;
				}
			}
			var rtspHeroUrl = apple.rtspProxyUrl(window.location.hostname, rtspPort, firstCam);
			return E('div', { 'class': 'nvr-apple nvr-apple-form' }, [
				E('div', { 'class': 'nvr-hero' }, [
					E('div', {}, [
						E('h2', { 'class': 'nvr-hero-title' }, _('Cameras & Settings')),
						E('p', { 'class': 'nvr-hero-sub' }, _('Configure all MediaMTX v1.21.4 protocols, Seamless SSD → HDD tiering, and camera streams'))
					]),
					E('span', { 'class': 'nvr-pill nvr-pill-blue' }, rtspHeroUrl)
				]),
				mapEl
			]);
		});
	}
});
