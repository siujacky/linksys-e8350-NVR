'use strict';
'require view';
'require rpc';
'require ui';
'require dom';
'require cctv_nvr.apple_ui as apple';
'require cctv_nvr.cctv_sd_panel as sdPanel';

var callStatus = rpc.declare({ object: 'luci.cctv_nvr', method: 'status', expect: {} });
var callGetTimeline = rpc.declare({ object: 'luci.cctv_nvr', method: 'get_timeline', params: ['camera', 'date'], expect: {} });
var callSdPtz = rpc.declare({ object: 'luci.cctv_nvr', method: 'cctv_sd_ptz', params: ['section', 'action', 'speed'], expect: {} });
var callSdTalkToken = rpc.declare({ object: 'luci.cctv_nvr', method: 'cctv_sd_talk_token', params: ['section'], expect: {} });
var callSdStatus = rpc.declare({ object: 'luci.cctv_nvr', method: 'cctv_sd_status', params: ['section'], expect: {} });
var callSdSetConfig = rpc.declare({ object: 'luci.cctv_nvr', method: 'cctv_sd_set_config', params: ['section', 'params'], expect: {} });

function pad2(n) { return (n < 10 ? '0' : '') + n; }
function fmtHMS(secOfDay) {
	var s = Math.max(0, Math.min(86399, Math.floor(secOfDay)));
	var h = Math.floor(s / 3600);
	var m = Math.floor((s % 3600) / 60);
	var sc = s % 60;
	return pad2(h) + ':' + pad2(m) + ':' + pad2(sc);
}
function todayLocalStr() {
	var d = new Date();
	return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}
function localDayStartMs(ymd) {
	var parts = (ymd || todayLocalStr()).split('-');
	var y = parseInt(parts[0], 10) || new Date().getFullYear();
	var m = (parseInt(parts[1], 10) || 1) - 1;
	var day = parseInt(parts[2], 10) || 1;
	return new Date(y, m, day, 0, 0, 0, 0).getTime();
}
function localNowSecOfDay() {
	var d = new Date();
	return d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds();
}
function localDateStrFromMs(ms) {
	var d = new Date(ms);
	return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}

function injectLiveA11yCss() {
	if (document.getElementById('nvr-live-a11y-css')) return;
	var st = document.createElement('style');
	st.id = 'nvr-live-a11y-css';
	st.textContent =
		'.nvr-cam-tile:focus-visible, .nvr-clip-item:focus-visible, .nvr-icon-btn:focus-visible, .nvr-ptz-overlay button:focus-visible { outline: 2px solid #0a84ff; outline-offset: 2px; }\n' +
		'@media (prefers-reduced-motion: reduce) {\n' +
		'  .nvr-scrypted *, .nvr-scrypted *::before, .nvr-scrypted *::after {\n' +
		'    animation-duration: 0.001ms !important;\n' +
		'    animation-iteration-count: 1 !important;\n' +
		'    transition-duration: 0.001ms !important;\n' +
		'  }\n' +
		'}\n';
	document.head.appendChild(st);
}

/**
 * Native MediaMTX WHEP WebRTC player (<video> directly — zero iframe overhead!)
 * Automatically reconnects if camera reboots or momentarily drops.
 */
function WhepSession(videoEl, whepUrl, onState) {
	this.video = videoEl;
	this.url = whepUrl;
	this.onState = onState || function() {};
	this.pc = null;
	this.abortCtrl = null;
	this.fetchTimer = null;
	this.closed = false;
	this.retryTimer = null;
	this.start();
}

WhepSession.prototype.start = function() {
	var self = this;
	if (self.closed) return;
	self.cleanupPc();
	self.onState('connecting', 'Connecting...');

	try {
		var pc = new RTCPeerConnection({ iceServers: [] });
		self.pc = pc;
		var ctrl = (typeof AbortController === 'function') ? new AbortController() : null;
		self.abortCtrl = ctrl;

		pc.addTransceiver('video', { direction: 'recvonly' });
		pc.addTransceiver('audio', { direction: 'recvonly' });

		pc.ontrack = function(ev) {
			if (self.closed || self.pc !== pc) return;
			if (ev.streams && ev.streams[0]) {
				self.video.srcObject = ev.streams[0];
			} else {
				var ms = self.video.srcObject || new MediaStream();
				ms.addTrack(ev.track);
				self.video.srcObject = ms;
			}
			self.video.play().catch(function() {});
			self.onState('live', 'LIVE');
		};

		pc.oniceconnectionstatechange = function() {
			if (self.closed || self.pc !== pc) return;
			var st = pc.iceConnectionState;
			if (st === 'connected' || st === 'completed') {
				self.onState('live', 'LIVE');
			} else if (st === 'failed' || st === 'disconnected' || st === 'closed') {
				self.scheduleRetry('Reconnecting...');
			}
		};

		pc.createOffer().then(function(offer) {
			if (self.closed || self.pc !== pc) return;
			return pc.setLocalDescription(offer).then(function() {
				return new Promise(function(resolve) {
					if (pc.iceGatheringState === 'complete') return resolve();
					var done = false;
					var t = setTimeout(function() { if (!done) { done = true; resolve(); } }, 600);
					pc.onicegatheringstatechange = function() {
						if (!done && pc.iceGatheringState === 'complete') { done = true; clearTimeout(t); resolve(); }
					};
				});
			});
		}).then(function() {
			if (self.closed || self.pc !== pc || !pc.localDescription) return;
			if (self.fetchTimer) { clearTimeout(self.fetchTimer); self.fetchTimer = null; }
			if (ctrl) {
				self.fetchTimer = setTimeout(function() {
					if (self.abortCtrl === ctrl) {
						try { ctrl.abort(); } catch (e) {}
					}
				}, 8000);
			}
			var opts = {
				method: 'POST',
				headers: { 'Content-Type': 'application/sdp' },
				body: pc.localDescription.sdp
			};
			if (ctrl) opts.signal = ctrl.signal;
			return fetch(self.url, opts);
		}).then(function(resp) {
			if (self.fetchTimer && self.abortCtrl === ctrl) {
				clearTimeout(self.fetchTimer);
				self.fetchTimer = null;
			}
			if (self.closed || self.pc !== pc) return;
			if (!resp || !resp.ok) {
				throw new Error('HTTP ' + (resp ? resp.status : 'err'));
			}
			return resp.text();
		}).then(function(answerSdp) {
			if (self.closed || self.pc !== pc || !answerSdp) return;
			return pc.setRemoteDescription({ type: 'answer', sdp: answerSdp });
		}).catch(function(err) {
			if (self.fetchTimer && self.abortCtrl === ctrl) {
				clearTimeout(self.fetchTimer);
				self.fetchTimer = null;
			}
			if (self.closed || self.pc !== pc) return;
			var msg = (err && err.name === 'AbortError') ? 'Timeout' : ((err && err.message) || 'err');
			self.scheduleRetry('Offline (' + msg + ')');
		});
	} catch (e) {
		self.scheduleRetry('WebRTC unavailable');
	}
};

WhepSession.prototype.scheduleRetry = function(msg) {
	var self = this;
	if (self.closed) return;
	self.onState('offline', msg);
	self.cleanupPc();
	if (self.retryTimer) clearTimeout(self.retryTimer);
	self.retryTimer = setTimeout(function() {
		self.retryTimer = null;
		if (self.closed) return;
		if (self.video && !document.body.contains(self.video)) {
			self.stop();
			return;
		}
		self.start();
	}, 5000);
};

WhepSession.prototype.cleanupPc = function() {
	if (this.fetchTimer) {
		clearTimeout(this.fetchTimer);
		this.fetchTimer = null;
	}
	if (this.abortCtrl) {
		try { this.abortCtrl.abort(); } catch (e) {}
		this.abortCtrl = null;
	}
	if (this.pc) {
		try { this.pc.close(); } catch (e) {}
		this.pc = null;
	}
};

WhepSession.prototype.stop = function() {
	this.closed = true;
	if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null; }
	this.cleanupPc();
	if (this.video) {
		try { this.video.srcObject = null; } catch (e) {}
	}
};

/* AUDIO_BACKCHANNEL_HELPERS_START */
function encUlaw(x) {
	var p = Math.max(-32635, Math.min(32635, Math.round(x * 32768)));
	var sg = p < 0 ? 128 : 0;
	if (p < 0) p = -p;
	p += 132;
	var e = 7, m = 0x4000;
	while (e > 0 && !(p & m)) { e--; m >>= 1; }
	return (~(sg | (e << 4) | ((p >> (e + 3)) & 15))) & 255;
}

function makeDownsampler8k(srcRate) {
	var ratio = (srcRate || 48000) / 8000;
	var pos = 0;
	var prev = 0;
	return function(input) {
		var out = [];
		var n = input.length;
		while (pos < n) {
			var i0 = Math.floor(pos);
			var frac = pos - i0;
			var s0 = (i0 < 0) ? prev : input[i0];
			var s1 = (i0 + 1 < n) ? input[i0 + 1] : s0;
			out.push(s0 + (s1 - s0) * frac);
			pos += ratio;
		}
		pos -= n;
		prev = n > 0 ? input[n - 1] : 0;
		return out;
	};
}

function buildPtzPadEl(section, compact, blurCleanups) {
	var el = E('div', { 'class': 'nvr-ptz-overlay' + (compact ? ' compact' : ''), 'style': 'display:none', 'role': 'group', 'aria-label': _('PTZ controls') });
	el.addEventListener('click', function(ev) { ev.stopPropagation(); });
	el.addEventListener('pointerdown', function(ev) { ev.stopPropagation(); });
	var activeHold = false;
	function sendPtz(act) {
		Promise.resolve(callSdPtz(section, act, 0.6)).catch(function() {});
	}
	function stopHold(ev) {
		if (ev && ev.stopPropagation) ev.stopPropagation();
		if (!activeHold) return;
		activeHold = false;
		sendPtz('stop');
	}
	if (blurCleanups) {
		window.addEventListener('blur', stopHold);
		blurCleanups.push(function() { window.removeEventListener('blur', stopHold); });
	}
	function mkBtn(lbl, act, isHold, title) {
		var labelText = title || act;
		var b = E('button', { 'type': 'button', 'title': labelText, 'aria-label': labelText }, lbl);
		if (isHold) {
			b.addEventListener('pointerdown', function(ev) {
				ev.preventDefault();
				ev.stopPropagation();
				activeHold = true;
				if (b.setPointerCapture) try { b.setPointerCapture(ev.pointerId); } catch (e) {}
				sendPtz(act);
			});
			b.addEventListener('pointerup', stopHold);
			b.addEventListener('pointercancel', stopHold);
			b.addEventListener('lostpointercapture', stopHold);
			b.addEventListener('keydown', function(ev) {
				if ((ev.key === 'Enter' || ev.key === ' ') && !ev.repeat) {
					ev.preventDefault();
					ev.stopPropagation();
					activeHold = true;
					sendPtz(act);
				}
			});
			b.addEventListener('keyup', function(ev) {
				if (ev.key === 'Enter' || ev.key === ' ') {
					ev.preventDefault();
					stopHold(ev);
				}
			});
			b.addEventListener('blur', stopHold);
		} else {
			b.addEventListener('click', function(ev) {
				ev.stopPropagation();
				activeHold = false;
				sendPtz(act);
			});
		}
		return b;
	}
	dom.content(el, [
		E('span'), mkBtn('▲', 'up', true, _('Tilt Up')), E('span'),
		mkBtn('◀', 'left', true, _('Pan Left')), mkBtn('⌂', 'home', false, _('Home Position')), mkBtn('▶', 'right', true, _('Pan Right')),
		E('span'), mkBtn('▼', 'down', true, _('Tilt Down')), mkBtn('■', 'stop', false, _('Stop PTZ'))
	]);
	return el;
}

/**
 * Shared 2-Way Mic Talk & Loud Alarm Siren controller over Nginx WSS -> cctv-mediad /ws/talk (8kHz PCMU)
 */
function CameraAudioBackchannel(section, videoEl, onState) {
	this.section = section;
	this.videoEl = videoEl;
	this.onState = onState || function() {};
	this.mode = 'idle'; // 'idle' | 'connecting_talk' | 'talking' | 'connecting_alarm' | 'alarm'
	this.ws = null;
	this.micStream = null;
	this.audioCtx = null;
	this.procNode = null;
	this.alarmTimer = null;
	this.safetyTimer = null;
	this.prevMuted = true;
}

CameraAudioBackchannel.prototype.stop = function(silent) {
	var wasActive = (this.mode !== 'idle');
	this.mode = 'idle';
	if (this.alarmTimer) { clearInterval(this.alarmTimer); this.alarmTimer = null; }
	if (this.safetyTimer) { clearTimeout(this.safetyTimer); this.safetyTimer = null; }
	if (this.procNode) { try { this.procNode.disconnect(); } catch (e) {} this.procNode = null; }
	if (this.audioCtx) { try { this.audioCtx.close(); } catch (e) {} this.audioCtx = null; }
	if (this.micStream) {
		try { this.micStream.getTracks().forEach(function(t) { t.stop(); }); } catch (e) {}
		this.micStream = null;
	}
	if (this.ws) {
		var w = this.ws;
		this.ws = null;
		w.onclose = null; w.onerror = null; w.onmessage = null;
		try { w.close(); } catch (e) {}
	}
	if (wasActive && this.videoEl && !this.prevMuted) {
		try { this.videoEl.muted = false; } catch (e) {}
	}
	if (!silent) this.onState('idle', '');
};

CameraAudioBackchannel.prototype._openTalkWs = function(targetMode, onReady) {
	var self = this;
	callSdTalkToken(self.section).then(function(r) {
		if (self.mode !== targetMode) return;
		if (!r || r.code !== 0 || !r.token || !r.ws_path) {
			var errMsg = (r && r.output) || 'Could not get camera talk token.';
			self.stop(true);
			self.onState('error', errMsg);
			return;
		}
		var wsProto = (window.location.protocol === 'https:') ? 'wss:' : 'ws:';
		var wsUrl = wsProto + '//' + window.location.host + r.ws_path;
		var ws = new WebSocket(wsUrl, ['cctv1', r.token]);
		ws.binaryType = 'arraybuffer';
		self.ws = ws;

		ws.onmessage = function(ev) {
			if (ws !== self.ws || typeof ev.data !== 'string') return;
			try {
				var msg = JSON.parse(ev.data);
				if (msg.type === 'error') {
					self.stop(true);
					self.onState('error', msg.error || 'Camera rejected audio channel');
				} else if (msg.type === 'ready') {
					onReady(ws);
				}
			} catch (e) {}
		};
		ws.onerror = function() {
			if (ws === self.ws) {
				self.stop(true);
				self.onState('error', 'WebSocket talk connection failed');
			}
		};
		ws.onclose = function() {
			if (ws === self.ws) self.stop(false);
		};
	}).catch(function(err) {
		self.stop(true);
		self.onState('error', (err && err.message) || 'Talk token RPC failed');
	});
};

CameraAudioBackchannel.prototype.toggleTalk = function() {
	var self = this;
	if (self.mode === 'talking' || self.mode === 'connecting_talk') {
		self.stop(false);
		return;
	}
	self.stop(true);

	if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
		self.onState('need_https', 'Microphone requires HTTPS on LAN');
		return;
	}

	self.mode = 'connecting_talk';
	self.onState('connecting_talk', 'Opening microphone...');

	navigator.mediaDevices.getUserMedia({
		audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 }
	}).then(function(stream) {
		if (self.mode !== 'connecting_talk') {
			stream.getTracks().forEach(function(t) { t.stop(); });
			return;
		}
		self.micStream = stream;
		self._openTalkWs('connecting_talk', function(ws) {
			if (self.mode !== 'connecting_talk' || !self.micStream) return;
			self.mode = 'talking';
			if (self.videoEl) {
				self.prevMuted = !!self.videoEl.muted;
				self.videoEl.muted = true; // half-duplex echo protection
			}
			self.onState('talking', '2-Way Talk LIVE');

			var AC = window.AudioContext || window.webkitAudioContext;
			var ctx = new AC();
			self.audioCtx = ctx;
			if (ctx.state === 'suspended' && ctx.resume) {
				ctx.resume().catch(function() {});
			}
			var src = ctx.createMediaStreamSource(self.micStream);
			var sp = ctx.createScriptProcessor(2048, 1, 1);
			var down = makeDownsampler8k(ctx.sampleRate);
			var RING_SZ = 4096;
			var ring = new Float32Array(RING_SZ);
			var rHead = 0, rTail = 0, rCount = 0;
			sp.onaudioprocess = function(ev) {
				if (self.mode !== 'talking' || ws !== self.ws || ws.readyState !== 1) return;
				var samples = down(ev.inputBuffer.getChannelData(0));
				for (var i = 0; i < samples.length; i++) {
					ring[rTail] = samples[i];
					rTail = (rTail + 1) & (RING_SZ - 1);
					if (rCount < RING_SZ) {
						rCount++;
					} else {
						rHead = (rHead + 1) & (RING_SZ - 1);
					}
				}
				while (rCount >= 160) {
					var out = new Uint8Array(160);
					for (var j = 0; j < 160; j++) {
						out[j] = encUlaw(ring[rHead]);
						rHead = (rHead + 1) & (RING_SZ - 1);
					}
					rCount -= 160;
					if (ws.bufferedAmount < 8000) ws.send(out.buffer);
				}
			};
			src.connect(sp);
			var zeroGain = ctx.createGain();
			zeroGain.gain.value = 0;
			sp.connect(zeroGain);
			zeroGain.connect(ctx.destination);
			self.procNode = sp;

			self.safetyTimer = setTimeout(function() { self.stop(false); }, 300000);
		});
	}).catch(function(err) {
		self.stop(true);
		self.onState('error', 'Mic permission denied: ' + (err && err.message ? err.message : 'blocked'));
	});
};

CameraAudioBackchannel.prototype.toggleAlarm = function() {
	var self = this;
	if (self.mode === 'alarm' || self.mode === 'connecting_alarm') {
		self.stop(false);
		return;
	}
	self.stop(true);
	self.mode = 'connecting_alarm';
	self.onState('connecting_alarm', 'Starting alarm siren...');

	self._openTalkWs('connecting_alarm', function(ws) {
		if (self.mode !== 'connecting_alarm') return;
		self.mode = 'alarm';
		if (self.videoEl) {
			self.prevMuted = !!self.videoEl.muted;
			self.videoEl.muted = true;
		}
		self.onState('alarm', 'ALARM SIREN ACTIVE');

		// Synthesize loud 8kHz G.711 u-law sweeping dual-tone security siren (750Hz <-> 1500Hz + harmonic punch)
		var sampleIdx = 0;
		var phase = 0;
		var phase2 = 0;
		self.alarmTimer = setInterval(function() {
			if (self.mode !== 'alarm' || ws !== self.ws || ws.readyState !== 1) return;
			if (ws.bufferedAmount > 8000) return;
			var out = new Uint8Array(160);
			for (var i = 0; i < 160; i++) {
				var t = (sampleIdx++) / 8000;
				// Fast 0.7s security siren sweep between 780 Hz and 1560 Hz
				var sweep = 0.5 - 0.5 * Math.cos(2 * Math.PI * (t / 0.7));
				var freq = 780 + 780 * sweep;
				phase += (2 * Math.PI * freq) / 8000;
				phase2 += (2 * Math.PI * freq * 2) / 8000;
				var sig = 0.72 * Math.sin(phase) + 0.22 * Math.sin(phase2);
				out[i] = encUlaw(sig);
			}
			ws.send(out.buffer);
		}, 20);

		// Safety auto-stop after 20 seconds so alarm never gets stuck on indefinitely
		self.safetyTimer = setTimeout(function() { self.stop(false); }, 20000);
	});
};
/* AUDIO_BACKCHANNEL_HELPERS_END */

function grabCanvasSnapshot(videoEl, camName) {
	try {
		if (!videoEl || !videoEl.videoWidth) {
			ui.addNotification(null, E('p', {}, _('Wait for a video frame to load before taking a snapshot.')), 'info');
			return;
		}
		var c = document.createElement('canvas');
		c.width = videoEl.videoWidth;
		c.height = videoEl.videoHeight;
		c.getContext('2d').drawImage(videoEl, 0, 0, c.width, c.height);
		var a = document.createElement('a');
		a.href = c.toDataURL('image/png');
		a.download = (camName || 'camera') + '_' + new Date().toISOString().replace(/[:.]/g, '-') + '.png';
		a.click();
	} catch (e) {
		ui.addNotification(null, E('p', {}, _('Snapshot error: ') + String((e && e.message) || e)), 'danger');
	}
}

return view.extend({
	activeSessions: [],
	activeAudio: [],
	_blurCleanups: [],
	_tlResizeObs: null,
	_onResize: null,
	_onKeyDown: null,
	_onBeforeUnload: null,
	_clockTimer: null,
	_rootEl: null,

	load: function() {
		apple.injectCss();
		injectLiveA11yCss();
		return Promise.all([callStatus(), callGetTimeline('', '')]);
	},

	_detachBeforeUnload: function() {
		if (this._onBeforeUnload) {
			window.removeEventListener('beforeunload', this._onBeforeUnload);
			this._onBeforeUnload = null;
		}
	},

	stopAllStreams: function() {
		this.activeSessions.forEach(function(s) { try { s.stop(); } catch (e) {} });
		this.activeSessions = [];
		this.activeAudio.forEach(function(a) { try { a.stop(true); } catch (e) {} });
		this.activeAudio = [];
		this._blurCleanups.forEach(function(fn) { try { fn(); } catch (e) {} });
		this._blurCleanups = [];
		if (this._tlResizeObs) { try { this._tlResizeObs.disconnect(); } catch (e) {} this._tlResizeObs = null; }
		if (this._onResize) { window.removeEventListener('resize', this._onResize); this._onResize = null; }
		if (this._onKeyDown) { window.removeEventListener('keydown', this._onKeyDown); this._onKeyDown = null; }
		if (this._clockTimer) { clearInterval(this._clockTimer); this._clockTimer = null; }
	},

	render: function(data) {
		apple.injectCss();
		injectLiveA11yCss();
		var self = this;
		self.stopAllStreams();
		self._detachBeforeUnload();
		var st = data[0] || {};
		var tlInit = data[1] || {};
		var host = window.location.hostname;
		var isHttps = (window.location.protocol === 'https:');
		var ports = st.ports || tlInit.ports || { rtsp: '554', webrtc: '8889', hls: '8888', playback: '9996' };
		var webrtcBase = isHttps ? (window.location.origin + '/mtx-webrtc') : ('http://' + host + ':' + ports.webrtc);
		var playbackBase = isHttps ? (window.location.origin + '/mtx-playback') : ('http://' + host + ':' + ports.playback);


		// Merge configured cameras + archived recording folders + live MediaMTX paths
		var allCams = (tlInit.cameras || []).slice();
		var knownNames = {};
		allCams.forEach(function(c) { knownNames[c.name] = true; });
		(st.paths || []).forEach(function(p) {
			if (p.name && !knownNames[p.name]) {
				knownNames[p.name] = true;
				allCams.push({
					section: p.managed_info ? p.managed_info.section : p.name,
					name: p.name,
					record: !!p.record,
					managed: !!(p.managed_info && p.managed_info.managed),
					webui_locked: !!(p.managed_info && p.managed_info.webui_locked),
					capabilities: (p.managed_info && p.managed_info.capabilities) || null
				});
			}
		});

		// Primary cameras (hide *_sub from multi-cam wall; keep sub stream toggleable per camera!)
		var subMap = {};
		var subObjMap = {};
		allCams.forEach(function(c) {
			if (/_sub$/.test(c.name)) { var bn = c.name.replace(/_sub$/, ''); subMap[bn] = c.name; subObjMap[bn] = c; }
		});
		var wallCams = allCams.filter(function(c) {
			return !(/_sub$/.test(c.name) && knownNames[c.name.replace(/_sub$/, '')]);
		});

		var state = {
			mode: 'wall',                // 'wall' | 'timeline'
			cols: 'auto',                // 'auto' | '1' | '2' | '3'
			selectedCam: wallCams.length > 0 ? wallCams[0].name : '',
			selectedDate: todayLocalStr(),
			zoomHours: 24,               // 24 | 6 | 1 | 0.25
			viewStartSec: 0,             // start of visible timeline window in seconds (0..86400)
			playheadSec: null,           // local seconds-of-day on selectedDate or null = LIVE
			isLive: true,
			speed: 1,
			showPtz: false,
			spans: [],                   // [{ startSec, endSec, startIso, dur, tier }]
			hddSpans: [],                // [{ startSec, endSec }] for purple HDD overlay
			files: [],
			availDates: []
		};

		var contentHost = E('div', {});
		var wallEl = null;
		var modeWallBtn, modeTlBtn, colsSeg;

		function removeSession(s) {
			if (!s) return;
			var idx = self.activeSessions.indexOf(s);
			if (idx >= 0) self.activeSessions.splice(idx, 1);
		}

		function requestFsSafe(el, fallbackVideo) {
			if (el && el.requestFullscreen) {
				Promise.resolve(el.requestFullscreen()).catch(function() {});
			} else if (fallbackVideo && fallbackVideo.webkitEnterFullscreen) {
				try { fallbackVideo.webkitEnterFullscreen(); } catch (e) {}
			}
		}

		function findCamObj(name) {
			for (var i = 0; i < allCams.length; i++) if (allCams[i].name === name) return allCams[i];
			return null;
		}

		// ============================================================
		// MODE A: SCRYPTED MULTI-CAMERA LIVE WALL
		// ============================================================
		function renderLiveWall() {
			self.stopAllStreams();
			wallEl = null;
			if (colsSeg) colsSeg.style.display = 'inline-flex';

			if (wallCams.length === 0) {
				dom.content(contentHost, E('div', { 'class': 'nvr-card nvr-empty', 'style': 'padding:52px 20px' }, [
					E('strong', { 'style': 'font-size:18px;margin-bottom:8px' }, _('No Cameras Configured Yet')),
					E('p', { 'style': 'max-width:500px;margin:0 auto 18px auto;color:var(--nvr-muted)' },
						_('Go to "Camera Network & Setup" to plug in an Ethernet ONVIF camera or pair a Wi-Fi camera via QR code. Once adopted, your Scrypted-style live multi-camera wall and 24-hour scrubbing timeline appear right here!')),
					E('a', { 'class': 'nvr-btn nvr-btn-primary', 'href': L.url('admin/cctv_nvr/camnet') }, _('Open Camera Network & Setup'))
				]));
				return;
			}

			var cls = 'nvr-wall' + (state.cols !== 'auto' ? (' cols-' + state.cols) : '');
			var tiles = wallCams.map(function(cam) {
				var useSub = !!subMap[cam.name];
				var activeStream = useSub ? subMap[cam.name] : cam.name;
				var videoEl = E('video', { 'autoplay': 'autoplay', 'muted': 'muted', 'playsinline': 'playsinline', 'width': '1280', 'height': '720' });
				var dotEl = E('span', { 'class': 'nvr-live-dot warn', 'aria-hidden': 'true' });
				var stTxt = E('span', {}, 'Connecting');
				var qualBtn = subMap[cam.name] ? E('button', {
					'type': 'button',
					'class': 'nvr-icon-btn',
					'aria-label': _('Switch stream quality for ') + cam.name
				}, useSub ? 'SD' : 'HD') : null;
				var muteBtn = E('button', {
					'type': 'button',
					'class': 'nvr-icon-btn',
					'title': _('Toggle Audio'),
					'aria-label': _('Unmute ') + cam.name,
					'aria-pressed': 'false'
				}, '🔇');
				function syncTileMuteUi() {
					muteBtn.textContent = videoEl.muted ? '🔇' : '🔊';
					muteBtn.setAttribute('aria-label', (videoEl.muted ? _('Unmute ') : _('Mute ')) + cam.name);
					muteBtn.setAttribute('aria-pressed', videoEl.muted ? 'false' : 'true');
				}
				videoEl.addEventListener('volumechange', syncTileMuteUi);
				var tileEl;
				var session = null;

				function startTileStream(streamName) {
					if (session) {
						session.stop();
						removeSession(session);
					}
					var whepUrl = webrtcBase + '/' + encodeURIComponent(streamName) + '/whep';
					session = new WhepSession(videoEl, whepUrl, function(stCode, msg) {
						dotEl.className = 'nvr-live-dot ' + (stCode === 'live' ? 'ok' : (stCode === 'connecting' ? 'warn' : ''));
						stTxt.textContent = stCode === 'live' ? 'LIVE' : msg;
					});
					self.activeSessions.push(session);
				}

				if (qualBtn) {
					qualBtn.addEventListener('click', function(ev) {
						ev.stopPropagation();
						useSub = !useSub;
						activeStream = useSub ? subMap[cam.name] : cam.name;
						qualBtn.textContent = useSub ? 'SD' : 'HD';
						startTileStream(activeStream);
					});
				}
				muteBtn.addEventListener('click', function(ev) {
					ev.stopPropagation();
					videoEl.muted = !videoEl.muted;
					syncTileMuteUi();
				});

				var tlBtn = E('button', {
					'type': 'button', 'class': 'nvr-icon-btn',
					'click': function(ev) {
						ev.stopPropagation();
						state.selectedCam = cam.name;
						switchMode('timeline');
					}
				}, _('Timeline ⏪'));

				var snapBtn = E('button', {
					'type': 'button', 'class': 'nvr-icon-btn',
					'title': _('Take Snapshot'),
					'aria-label': _('Take snapshot of ') + cam.name,
					'click': function(ev) { ev.stopPropagation(); grabCanvasSnapshot(videoEl, cam.name); }
				}, '📷');

				var fsBtn = E('button', {
					'type': 'button', 'class': 'nvr-icon-btn',
					'title': _('Fullscreen'),
					'aria-label': _('Fullscreen ') + cam.name,
					'click': function(ev) {
						ev.stopPropagation();
						requestFsSafe(tileEl, videoEl);
					}
				}, '⛶');

				var tileToast = E('div', { 'class': 'nvr-tile-toast', 'role': 'status', 'aria-live': 'polite' });
				tileToast.addEventListener('click', function(ev) { ev.stopPropagation(); });
				var toastTimer = null;
				function showTileMsg(msg, needHttps) {
					if (toastTimer) { clearTimeout(toastTimer); toastTimer = null; }
					if (!msg) { tileToast.style.display = 'none'; return; }
					if (needHttps) {
						var httpsUrl = 'https://' + window.location.host + window.location.pathname + window.location.search;
						dom.content(tileToast, [
							E('span', {}, msg),
							E('a', { 'href': httpsUrl }, _('Switch to HTTPS ↗'))
						]);
					} else {
						dom.content(tileToast, E('span', {}, msg));
					}
					tileToast.style.display = 'block';
					if (!needHttps) toastTimer = setTimeout(function() { tileToast.style.display = 'none'; }, 4000);
				}

				var ptzPadEl = '';
				var ptzBtn = '';
				var micBtn = '';
				var alarmBtn = '';
				var lightBtn = '';
				var camCaps = cam.capabilities || {};
				var hasPtz = !!(cam.managed && cam.section && camCaps.ptz !== false);
				var hasTalkWs = !!(cam.managed && cam.section && camCaps.talk_ws !== false);
				var hasFloodlight = !!(cam.managed && cam.section && camCaps.floodlight === true);

				if (hasPtz) {
					var ptzOpen = false;
					ptzPadEl = buildPtzPadEl(cam.section, true, self._blurCleanups);
					ptzBtn = E('button', {
						'type': 'button', 'class': 'nvr-icon-btn',
						'title': _('Toggle PTZ Control Pad'),
						'aria-label': _('Toggle PTZ controls for ') + cam.name,
						'aria-pressed': 'false',
						'click': function(ev) {
							ev.stopPropagation();
							ptzOpen = !ptzOpen;
							ptzPadEl.style.display = ptzOpen ? 'grid' : 'none';
							ptzBtn.classList.toggle('is-active', ptzOpen);
							ptzBtn.setAttribute('aria-pressed', ptzOpen ? 'true' : 'false');
							tileEl.classList.toggle('touch-show', ptzOpen);
						}
					}, '🕹️ PTZ');
				}

				if (hasTalkWs) {
					var audioCtrl = new CameraAudioBackchannel(cam.section, videoEl, function(ast, msg) {
						var talking = (ast === 'talking' || ast === 'connecting_talk');
						var alarming = (ast === 'alarm' || ast === 'connecting_alarm');
						micBtn.classList.toggle('is-talking', talking);
						micBtn.setAttribute('aria-pressed', talking ? 'true' : 'false');
						micBtn.textContent = (ast === 'talking') ? '🔴 Talking' : (ast === 'connecting_talk' ? '🎤 ...' : '🎤 Mic');
						alarmBtn.classList.toggle('is-alarm', alarming);
						alarmBtn.setAttribute('aria-pressed', alarming ? 'true' : 'false');
						alarmBtn.textContent = (ast === 'alarm') ? '🚨 Stop' : (ast === 'connecting_alarm' ? '🚨 ...' : '🚨 Alarm');
						syncTileMuteUi();
						if (ast === 'need_https') showTileMsg(msg, true);
						else if (ast === 'error') showTileMsg(msg, false);
						else if (ast === 'talking' || ast === 'alarm') showTileMsg(msg, false);
						else showTileMsg('', false);
					});
					self.activeAudio.push(audioCtrl);

					micBtn = E('button', {
						'type': 'button', 'class': 'nvr-icon-btn',
						'title': _('2-Way Talk Microphone'),
						'aria-label': _('Toggle 2-way talk microphone for ') + cam.name,
						'aria-pressed': 'false',
						'click': function(ev) { ev.stopPropagation(); audioCtrl.toggleTalk(); }
					}, '🎤 Mic');

					alarmBtn = E('button', {
						'type': 'button', 'class': 'nvr-icon-btn',
						'title': _('Play / Stop Loud Alarm Siren on Camera Speaker'),
						'aria-label': _('Toggle alarm siren for ') + cam.name,
						'aria-pressed': 'false',
						'click': function(ev) { ev.stopPropagation(); audioCtrl.toggleAlarm(); }
					}, '🚨 Alarm');
				}

				if (hasFloodlight) {
					var bulbOn = null;
					lightBtn = E('button', {
						'type': 'button', 'class': 'nvr-icon-btn',
						'title': _('Toggle E26 Floodlight'),
						'aria-label': _('Toggle floodlight for ') + cam.name,
						'aria-pressed': 'false',
						'click': function(ev) {
							ev.stopPropagation();
							lightBtn.disabled = true;
							var doToggle = function(curOn) {
								var nextOn = !curOn;
								callSdSetConfig(cam.section, { floodlight: nextOn ? '1' : '0' }).then(function(r) {
									lightBtn.disabled = false;
									if (r && r.code === 0) {
										bulbOn = nextOn;
										lightBtn.classList.toggle('is-active', bulbOn);
										lightBtn.setAttribute('aria-pressed', bulbOn ? 'true' : 'false');
										lightBtn.textContent = bulbOn ? '💡 On' : '💡 Off';
										showTileMsg(bulbOn ? _('Floodlight ON') : _('Floodlight OFF'), false);
									} else {
										showTileMsg((r && r.output) || _('Light toggle failed'), false);
									}
								}).catch(function(err) {
									lightBtn.disabled = false;
									showTileMsg(_('Light error: ') + String((err && err.message) || err), false);
								});
							};
							if (bulbOn === null) {
								callSdStatus(cam.section).then(function(sr) {
									var ccf = (sr && sr.config) || {};
									var cst = (sr && sr.status) || {};
									var cur = !!(ccf.floodlight === true || ccf.floodlight === 1 || ccf.floodlight === '1' || cst.floodlight === true || cst.floodlight === 1 || cst.floodlight === '1');
									doToggle(cur);
								}).catch(function() { doToggle(false); });
							} else {
								doToggle(bulbOn);
							}
						}
					}, '💡 Light');
				}

				tileEl = E('div', {
					'class': 'nvr-cam-tile',
					'role': 'button',
					'tabindex': '0',
					'aria-label': _('Open timeline for ') + cam.name
				}, [
					videoEl,
					tileToast,
					ptzPadEl,
					E('div', { 'class': 'nvr-tile-hud-top' }, [
						E('div', { 'class': 'nvr-glass-chip' }, [dotEl, E('span', {}, cam.name), E('span', { 'style': 'opacity:0.72;font-weight:500' }, stTxt)]),
						E('div', { 'style': 'display:flex;gap:6px' }, [
							(cam.record || (subObjMap[cam.name] && subObjMap[cam.name].record)) ? E('span', { 'class': 'nvr-glass-chip', 'style': 'color:#ff453a' }, '● REC') : '',
							qualBtn || ''
						])
					]),
					E('div', { 'class': 'nvr-tile-hud-bot' }, [
						E('div', { 'style': 'display:flex;gap:6px;flex-wrap:wrap' }, [muteBtn, lightBtn, ptzBtn, micBtn, alarmBtn, snapBtn]),
						E('div', { 'style': 'display:flex;gap:6px' }, [tlBtn, fsBtn])
					])
				]);

				// Click or press Enter/Space on tile -> open Scrypted Focus + 24h Timeline Player!
				tileEl.addEventListener('click', function() {
					state.selectedCam = cam.name;
					switchMode('timeline');
				});
				tileEl.addEventListener('keydown', function(ev) {
					if (ev.target !== tileEl) return;
					if (ev.key === 'Enter' || ev.key === ' ') {
						ev.preventDefault();
						state.selectedCam = cam.name;
						switchMode('timeline');
					}
				});

				startTileStream(activeStream);
				return tileEl;
			});

			wallEl = E('div', { 'class': cls }, tiles);
			dom.content(contentHost, wallEl);
		}

		// ============================================================
		// MODE B: SCRYPTED FOCUS + 24-HOUR SCRUBBABLE TIMELINE STUDIO
		// ============================================================
		function renderTimelineStudio() {
			self.stopAllStreams();
			wallEl = null;
			state.showPtz = false;
			if (colsSeg) colsSeg.style.display = 'none';
			if (!state.selectedCam && wallCams.length > 0) state.selectedCam = wallCams[0].name;

			if (!state.selectedCam) {
				renderLiveWall();
				return;
			}

			var camObj = findCamObj(state.selectedCam) || { name: state.selectedCam };
			var subObj = subObjMap[state.selectedCam] || null;
			var recPath = (subObj && subObj.record && !camObj.record) ? subObj.name : state.selectedCam;
			var recSwitchSeg = '';
			if (subObj) {
				var hdRecBtn = E('button', { 'type': 'button', 'class': 'nvr-seg-btn' + (recPath === state.selectedCam ? ' active' : '') }, 'HD Rec');
				var sdRecBtn = E('button', { 'type': 'button', 'class': 'nvr-seg-btn' + (recPath === subObj.name ? ' active' : '') }, 'SD Rec');
				hdRecBtn.addEventListener('click', function() {
					recPath = state.selectedCam;
					hdRecBtn.classList.add('active'); sdRecBtn.classList.remove('active');
					loadTimelineData();
				});
				sdRecBtn.addEventListener('click', function() {
					recPath = subObj.name;
					sdRecBtn.classList.add('active'); hdRecBtn.classList.remove('active');
					loadTimelineData();
				});
				recSwitchSeg = E('div', { 'class': 'nvr-segmented' }, [hdRecBtn, sdRecBtn]);
			}
			var stageVideo = E('video', { 'autoplay': 'autoplay', 'muted': 'muted', 'playsinline': 'playsinline', 'controls': 'controls', 'width': '1280', 'height': '720' });
			var hudDot = E('span', { 'class': 'nvr-live-dot warn', 'aria-hidden': 'true' });
			var hudText = E('span', {}, 'LIVE');
			var liveNowBtn = E('button', { 'type': 'button', 'class': 'nvr-btn nvr-btn-danger is-live nvr-btn-sm' }, _('● LIVE'));
			var dateInput = E('input', {
				'type': 'date',
				'class': 'nvr-input',
				'aria-label': _('Select recording date'),
				'value': state.selectedDate,
				'style': 'padding:4px 10px;min-height:30px'
			});
			var camSelect = E('select', {
				'class': 'nvr-select',
				'aria-label': _('Select camera'),
				'style': 'min-height:30px;padding:4px 10px'
			},
				wallCams.map(function(c) {
					return E('option', { 'value': c.name, 'selected': c.name === state.selectedCam ? 'selected' : null }, c.name);
				})
			);
			var datePillsWrap = E('div', { 'style': 'display:flex;gap:6px;flex-wrap:wrap' });
			var clipListEl = E('div', { 'class': 'nvr-clip-list' }, E('div', { 'class': 'nvr-empty' }, _('Loading timeline...')));
			var tlCanvas = E('canvas', {
				'class': 'nvr-tl-canvas',
				'role': 'img',
				'aria-label': _('24-hour recording timeline; click or drag to scrub')
			});
			var tlTooltip = E('div', { 'class': 'nvr-tl-tooltip' }, '00:00:00');
			var tlTrack = E('div', { 'class': 'nvr-tl-track-outer' }, [tlCanvas, tlTooltip]);
			var stageCaps = camObj.capabilities || {};
			var stageHasPtz = !!(camObj.managed && camObj.section && stageCaps.ptz !== false);
			var stageHasTalkWs = !!(camObj.managed && camObj.section && stageCaps.talk_ws !== false);
			var stageHasFlood = !!(camObj.managed && camObj.section && stageCaps.floodlight === true);
			var ptzOverlayEl = stageHasPtz
				? buildPtzPadEl(camObj.section, false, self._blurCleanups)
				: E('div', { 'class': 'nvr-ptz-overlay', 'style': 'display:none' });
			var stageWrap;
			var whep = null;
			var activePlaybackStartSec = 0;
			var activePlaybackDur = 600;
			var zoomBtns = [];
			var zoomSteps = [24, 6, 1, 0.25];
			var tlSeq = 0;
			var plus30Btn = E('button', {
				'type': 'button',
				'class': 'nvr-btn nvr-btn-sm',
				'disabled': '',
				'click': function() {
					if (state.playheadSec !== null) playAtSeconds(state.playheadSec + 30, 600);
				}
			}, '+30s');

			function updateZoomActiveUI() {
				zoomBtns.forEach(function(zb) {
					var act = (zb.h === state.zoomHours);
					zb.el.classList.toggle('active', act);
					zb.el.setAttribute('aria-pressed', act ? 'true' : 'false');
				});
			}

			function startStageLive() {
				state.isLive = true;
				state.playheadSec = null;
				plus30Btn.disabled = true;
				liveNowBtn.classList.add('is-live');
				liveNowBtn.textContent = _('● LIVE');
				if (whep) {
					whep.stop();
					removeSession(whep);
					whep = null;
				}
				stageVideo.removeAttribute('src');
				stageVideo.load();
				var whepUrl = webrtcBase + '/' + encodeURIComponent(state.selectedCam) + '/whep';
				whep = new WhepSession(stageVideo, whepUrl, function(sc, msg) {
					hudDot.className = 'nvr-live-dot ' + (sc === 'live' ? 'ok' : (sc === 'connecting' ? 'warn' : ''));
					hudText.textContent = sc === 'live' ? (state.selectedCam + ' · LIVE (WebRTC)') : (state.selectedCam + ' · ' + msg);
				});
				self.activeSessions.push(whep);
				drawTimeline();
			}

			function playAtSeconds(secOfDay, durationSec) {
				var sec = Math.max(0, Math.min(86395, Math.floor(secOfDay)));
				var dur = durationSec || 600;
				state.isLive = false;
				state.playheadSec = sec;
				plus30Btn.disabled = false;
				activePlaybackStartSec = sec;
				activePlaybackDur = dur;
				liveNowBtn.classList.remove('is-live');
				liveNowBtn.textContent = _('● Go Live');
				if (whep) {
					whep.stop();
					removeSession(whep);
					whep = null;
				}
				stageVideo.srcObject = null;

				var targetMs = localDayStartMs(state.selectedDate) + (sec * 1000);
				var iso = new Date(targetMs).toISOString();
				var pbUrl = playbackBase + '/get?path=' +
					encodeURIComponent(recPath) + '&start=' + encodeURIComponent(iso) + '&duration=' + dur;

				hudDot.className = 'nvr-live-dot pb';
				hudText.textContent = state.selectedCam + ' · ⏪ ' + state.selectedDate + ' ' + fmtHMS(sec) + ' (' + state.speed + 'x)';

				stageVideo.src = pbUrl;
				stageVideo.playbackRate = state.speed;
				stageVideo.play().catch(function() {});
				drawTimeline();
			}

			stageVideo.addEventListener('timeupdate', function() {
				if (!state.isLive && !isNaN(stageVideo.currentTime)) {
					state.playheadSec = Math.min(86399, activePlaybackStartSec + stageVideo.currentTime);
					hudDot.className = 'nvr-live-dot pb';
					hudText.textContent = state.selectedCam + ' · ⏪ ' + state.selectedDate + ' ' + fmtHMS(state.playheadSec) + ' (' + state.speed + 'x)';
					drawTimeline();
				}
			});

			// Continuous seamless playback across 10-minute fMP4 chunks
			stageVideo.addEventListener('ended', function() {
				if (state.isLive) return;
				var nextSec = activePlaybackStartSec + activePlaybackDur;
				if (nextSec < 86390) {
					var hasMore = state.spans.some(function(sp) { return sp.endSec > nextSec + 2 && sp.startSec <= nextSec + 60; });
					if (hasMore) playAtSeconds(nextSec, 600);
				}
			});

			stageVideo.addEventListener('error', function() {
				if (!state.isLive) {
					hudDot.className = 'nvr-live-dot';
					hudText.textContent = _('No footage at ') + fmtHMS(state.playheadSec || 0) + _(' — click a blue bar on the timeline');
				}
			});

			// Draw 24-hour interactive timeline canvas (DPR-aware, Local Time + Blue SSD / Purple HDD + Red Playhead!)
			function drawTimeline() {
				var dpr = Math.min(window.devicePixelRatio || 1, 3);
				var rect = tlTrack.getBoundingClientRect();
				var w = Math.max(300, Math.floor(rect.width || 600));
				var h = Math.max(66, Math.floor(rect.height || 74));
				var cw = Math.round(w * dpr);
				var ch = Math.round(h * dpr);
				if (tlCanvas.width !== cw || tlCanvas.height !== ch) {
					tlCanvas.width = cw;
					tlCanvas.height = ch;
				}
				var ctx = tlCanvas.getContext('2d');
				ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
				ctx.clearRect(0, 0, w, h);

				var winDur = state.zoomHours * 3600;
				var winStart = Math.max(0, Math.min(86400 - winDur, state.viewStartSec));
				state.viewStartSec = winStart;
				var winEnd = winStart + winDur;

				// 1. Background grid & local time labels
				var stepSec = (state.zoomHours >= 24) ? 7200 : (state.zoomHours >= 6 ? 1800 : (state.zoomHours >= 1 ? 300 : 60));
				ctx.font = '10.5px ui-monospace, SFMono-Regular, Menlo, monospace';
				ctx.fillStyle = '#9a9da8';
				ctx.strokeStyle = 'rgba(255,255,255,0.08)';
				ctx.lineWidth = 1;
				var firstTick = Math.ceil(winStart / stepSec) * stepSec;
				for (var t = firstTick; t <= winEnd; t += stepSec) {
					var x = ((t - winStart) / winDur) * w;
					ctx.beginPath();
					ctx.moveTo(x, 0);
					ctx.lineTo(x, h);
					ctx.stroke();
					var lbl = fmtHMS(t).substring(0, 5);
					ctx.fillText(lbl, Math.min(w - 36, Math.max(3, x + 3)), 14);
				}

				// Subtle track baseline
				ctx.fillStyle = 'rgba(255,255,255,0.04)';
				ctx.fillRect(0, 24, w, h - 34);

				// 2. Recorded spans (Apple Blue = SSD Hot Cache / Active Pool)
				state.spans.forEach(function(sp) {
					if (sp.endSec <= winStart || sp.startSec >= winEnd) return;
					var x1 = Math.max(0, ((sp.startSec - winStart) / winDur) * w);
					var x2 = Math.min(w, ((sp.endSec - winStart) / winDur) * w);
					var bw = Math.max(2.5, x2 - x1);
					ctx.fillStyle = (sp.tier === 'hdd') ? '#7d67ff' : '#0a84ff';
					ctx.fillRect(x1, 24, bw, h - 34);
				});

				// 2b. Overlay HDD-tiered file spans in Indigo/Purple so user sees hot SSD vs sleeping HDD archive
				state.hddSpans.forEach(function(hs) {
					if (hs.endSec <= winStart || hs.startSec >= winEnd) return;
					var x1 = Math.max(0, ((hs.startSec - winStart) / winDur) * w);
					var x2 = Math.min(w, ((hs.endSec - winStart) / winDur) * w);
					ctx.fillStyle = '#7d67ff';
					ctx.fillRect(x1, 24, Math.max(2.5, x2 - x1), h - 34);
				});

				// 3. Red Playhead Needle (playback position, or current local time if viewing Today Live)
				var needleSec = state.playheadSec;
				if (state.isLive && state.selectedDate === todayLocalStr()) {
					needleSec = localNowSecOfDay();
				}
				if (needleSec !== null && needleSec >= winStart && needleSec <= winEnd) {
					var nx = ((needleSec - winStart) / winDur) * w;
					ctx.strokeStyle = '#ff453a';
					ctx.lineWidth = 2;
					ctx.beginPath();
					ctx.moveTo(nx, 0);
					ctx.lineTo(nx, h);
					ctx.stroke();
					ctx.fillStyle = '#ff453a';
					ctx.beginPath();
					ctx.arc(nx, 22, 4.5, 0, Math.PI * 2);
					ctx.fill();
				}
			}

			function secFromClientX(clientX) {
				var rect = tlTrack.getBoundingClientRect();
				var ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
				return state.viewStartSec + ratio * (state.zoomHours * 3600);
			}

			// Scrubbing interactions (hover tooltip + click/drag seek + mouse wheel zoom!)
			var dragging = false;
			function cancelDrag() {
				if (!dragging) return;
				dragging = false;
				tlTooltip.style.display = 'none';
			}
			tlTrack.addEventListener('pointermove', function(ev) {
				var sec = secFromClientX(ev.clientX);
				var rect = tlTrack.getBoundingClientRect();
				tlTooltip.style.display = 'block';
				tlTooltip.style.left = Math.max(36, Math.min(rect.width - 36, ev.clientX - rect.left)) + 'px';
				tlTooltip.textContent = fmtHMS(sec);
				if (dragging) {
					state.playheadSec = sec;
					drawTimeline();
				}
			});
			tlTrack.addEventListener('pointerleave', function() { tlTooltip.style.display = 'none'; });
			tlTrack.addEventListener('pointerdown', function(ev) {
				dragging = true;
				if (tlTrack.setPointerCapture) try { tlTrack.setPointerCapture(ev.pointerId); } catch (e) {}
				state.playheadSec = secFromClientX(ev.clientX);
				drawTimeline();
			});
			tlTrack.addEventListener('pointerup', function(ev) {
				if (!dragging) return;
				dragging = false;
				if (tlTrack.releasePointerCapture) try { tlTrack.releasePointerCapture(ev.pointerId); } catch (e) {}
				playAtSeconds(secFromClientX(ev.clientX), 600);
			});
			tlTrack.addEventListener('pointercancel', cancelDrag);
			tlTrack.addEventListener('lostpointercapture', cancelDrag);
			tlTrack.addEventListener('wheel', function(ev) {
				ev.preventDefault();
				var curIdx = zoomSteps.indexOf(state.zoomHours);
				if (curIdx < 0) curIdx = 0;
				var nextIdx = (ev.deltaY < 0) ? Math.min(zoomSteps.length - 1, curIdx + 1) : Math.max(0, curIdx - 1);
				if (nextIdx === curIdx) return;
				var anchorSec = secFromClientX(ev.clientX);
				var rect = tlTrack.getBoundingClientRect();
				var ratio = Math.max(0, Math.min(1, (ev.clientX - rect.left) / Math.max(1, rect.width)));
				state.zoomHours = zoomSteps[nextIdx];
				var newDur = state.zoomHours * 3600;
				state.viewStartSec = Math.max(0, Math.min(86400 - newDur, anchorSec - ratio * newDur));
				updateZoomActiveUI();
				drawTimeline();
			}, { passive: false });

			// Load timeline segments for selectedCam + selectedDate (guarded by monotonic tlSeq + error handler)
			function loadTimelineData() {
				var seq = ++tlSeq;
				dom.content(clipListEl, E('div', { 'class': 'nvr-empty' }, _('Loading recorded timeline...')));
				callGetTimeline(recPath, state.selectedDate).then(function(r) {
					if (seq !== tlSeq || !document.body.contains(clipListEl)) return;
					var res = r || {};
					var allFiles = res.files || [];

					// Build local-date index from server dates, spans & files
					var dateSet = {};
					dateSet[todayLocalStr()] = true;
					(res.dates || []).forEach(function(dstr) {
						if (dstr) dateSet[dstr] = true;
					});
					(res.spans || []).forEach(function(sp) {
						var ms = Date.parse(sp.start);
						if (!isNaN(ms)) dateSet[localDateStrFromMs(ms)] = true;
					});
					allFiles.forEach(function(f) {
						var ms = f.start_iso ? Date.parse(f.start_iso) : (f.mtime ? f.mtime * 1000 : NaN);
						if (!isNaN(ms)) dateSet[localDateStrFromMs(ms)] = true;
					});
					var pillDates = Object.keys(dateSet).sort(function(a, b) { return a < b ? 1 : -1; }).slice(0, 7);
					state.availDates = pillDates;

					dom.content(datePillsWrap, pillDates.map(function(dt) {
						return E('button', {
							'type': 'button',
							'class': 'nvr-btn nvr-btn-sm' + (dt === state.selectedDate ? ' nvr-btn-primary' : ''),
							'click': function() {
								state.selectedDate = dt;
								dateInput.value = dt;
								loadTimelineData();
							}
						}, dt === todayLocalStr() ? _('Today') : dt.substring(5));
					}));

					// Filter spans & files to selected local calendar day
					var dayStartMs = localDayStartMs(state.selectedDate);
					var dayEndMs = dayStartMs + 86400000;
					var parsedSpans = [];
					var hddSpans = [];
					var dayFiles = [];

					(res.spans || []).forEach(function(sp) {
						var sMs = Date.parse(sp.start);
						var dur = sp.duration || 600;
						var eMs = sMs + (dur * 1000);
						if (isNaN(sMs) || eMs <= dayStartMs || sMs >= dayEndMs) return;
						parsedSpans.push({
							startSec: Math.max(0, (sMs - dayStartMs) / 1000),
							endSec: Math.min(86400, (eMs - dayStartMs) / 1000),
							startIso: sp.start,
							dur: dur,
							tier: 'ssd'
						});
					});

					allFiles.forEach(function(f) {
						var sMs = f.start_iso ? Date.parse(f.start_iso) : (f.mtime ? f.mtime * 1000 : NaN);
						if (isNaN(sMs) || sMs < dayStartMs || sMs >= dayEndMs) return;
						var sec = (sMs - dayStartMs) / 1000;
						var item = {
							name: f.name,
							tier: f.tier || 'ssd',
							start_iso: f.start_iso || new Date(sMs).toISOString(),
							startSec: sec,
							size: f.size || 0
						};
						dayFiles.push(item);
						if (f.tier === 'hdd') {
							hddSpans.push({ startSec: sec, endSec: Math.min(86400, sec + 600) });
						}
					});

					// Fallback if MediaMTX spans list was empty
					if (parsedSpans.length === 0 && dayFiles.length > 0) {
						dayFiles.forEach(function(f) {
							parsedSpans.push({
								startSec: f.startSec,
								endSec: Math.min(86400, f.startSec + 600),
								startIso: f.start_iso,
								dur: 600,
								tier: f.tier
							});
						});
					}

					state.spans = parsedSpans;
					state.hddSpans = hddSpans;
					state.files = dayFiles;
					drawTimeline();

					// Render Right Clip Rail
					if (dayFiles.length === 0 && parsedSpans.length === 0) {
						dom.content(clipListEl, E('div', { 'class': 'nvr-empty', 'style': 'padding:24px 10px' }, [
							E('strong', { 'style': 'margin-bottom:6px' }, _('No Recordings on ') + state.selectedDate),
							E('span', { 'style': 'font-size:12px;color:var(--nvr-muted)' },
								_('Turn on Recording for this camera under Cameras & Settings (with SSD/HDD mounted) to populate your 24-hour timeline.'))
						]));
					} else {
						var clipSource = dayFiles.length > 0 ? dayFiles : parsedSpans.map(function(sp) {
							return { name: sp.startIso, start_iso: sp.startIso, startSec: sp.startSec, tier: sp.tier, size: 0 };
						});
						var items = clipSource.map(function(f) {
							var dlUrl = playbackBase + '/get?path=' +
								encodeURIComponent(recPath) + '&start=' + encodeURIComponent(f.start_iso) + '&duration=600&format=mp4';

							var itemEl = E('div', {
								'class': 'nvr-clip-item',
								'role': 'button',
								'tabindex': '0',
								'aria-label': _('Play clip at ') + fmtHMS(f.startSec),
								'click': function() { playAtSeconds(f.startSec, 600); }
							}, [
								E('div', { 'style': 'display:flex;justify-content:space-between;align-items:center;gap:6px' }, [
									E('strong', { 'style': 'font-family:ui-monospace,monospace;font-size:13px' }, fmtHMS(f.startSec)),
									E('span', { 'class': f.tier === 'hdd' ? 'nvr-pill nvr-pill-purple' : 'nvr-pill nvr-pill-blue' },
										(f.tier || 'pool').toUpperCase())
								]),
								E('div', { 'style': 'display:flex;justify-content:space-between;align-items:center;margin-top:6px;font-size:11.5px;color:var(--nvr-muted)' }, [
									E('span', {}, f.size ? apple.fmtBytes(f.size) : _('Recorded span')),
									E('a', {
										'href': dlUrl, 'target': '_blank', 'rel': 'noopener noreferrer', 'download': '',
										'style': 'color:#0a84ff;font-weight:600;text-decoration:none',
										'click': function(ev) { ev.stopPropagation(); }
									}, _('Download MP4 ↓'))
								])
							]);
							itemEl.addEventListener('keydown', function(ev) {
								if (ev.target && ev.target.tagName === 'A') return;
								if (ev.key === 'Enter' || ev.key === ' ') {
									ev.preventDefault();
									playAtSeconds(f.startSec, 600);
								}
							});
							return itemEl;
						});
						dom.content(clipListEl, items);
					}
				}).catch(function(err) {
					if (seq !== tlSeq || !document.body.contains(clipListEl)) return;
					dom.content(clipListEl, E('div', { 'class': 'nvr-empty', 'style': 'padding:24px 10px' }, [
						E('strong', { 'style': 'margin-bottom:6px;color:#ff453a' }, _('Timeline Unavailable')),
						E('span', { 'style': 'font-size:12px;color:var(--nvr-muted)' },
							String((err && err.message) || err || _('Failed to fetch timeline segments.')))
					]));
				});
			}

			// Speed pills
			var speedBtns = [];
			var speedSeg = E('div', { 'class': 'nvr-segmented' }, [0.5, 1, 2, 4, 8].map(function(sp) {
				var b = E('button', {
					'type': 'button',
					'class': 'nvr-seg-btn' + (sp === state.speed ? ' active' : ''),
					'aria-pressed': (sp === state.speed) ? 'true' : 'false',
					'click': function() {
						state.speed = sp;
						speedBtns.forEach(function(x) {
							x.classList.toggle('active', x === b);
							x.setAttribute('aria-pressed', x === b ? 'true' : 'false');
						});
						if (!state.isLive) stageVideo.playbackRate = sp;
					}
				}, sp + 'x');
				speedBtns.push(b);
				return b;
			}));

			// Zoom pills (24h / 6h / 1h / 15m)
			var zoomSeg = E('div', { 'class': 'nvr-segmented' }, [
				{ h: 24, l: '24h' }, { h: 6, l: '6h' }, { h: 1, l: '1h' }, { h: 0.25, l: '15m' }
			].map(function(z) {
				var b = E('button', {
					'type': 'button',
					'class': 'nvr-seg-btn' + (z.h === state.zoomHours ? ' active' : ''),
					'aria-pressed': (z.h === state.zoomHours) ? 'true' : 'false',
					'click': function() {
						state.zoomHours = z.h;
						var anchor = (state.playheadSec !== null) ? state.playheadSec : localNowSecOfDay();
						state.viewStartSec = Math.max(0, Math.min(86400 - z.h * 3600, anchor - (z.h * 1800)));
						updateZoomActiveUI();
						drawTimeline();
					}
				}, z.l);
				zoomBtns.push({ h: z.h, el: b });
				return b;
			}));

			camSelect.addEventListener('change', function() {
				state.selectedCam = camSelect.value;
				renderTimelineStudio();
			});
			dateInput.addEventListener('change', function() {
				if (dateInput.value) {
					state.selectedDate = dateInput.value;
					loadTimelineData();
				}
			});
			liveNowBtn.addEventListener('click', startStageLive);

			var stageToast = E('div', { 'class': 'nvr-tile-toast', 'role': 'status', 'aria-live': 'polite' });
			var stageToastTimer = null;
			function showStageMsg(msg, needHttps) {
				if (stageToastTimer) { clearTimeout(stageToastTimer); stageToastTimer = null; }
				if (!msg) { stageToast.style.display = 'none'; return; }
				if (needHttps) {
					var httpsUrl = 'https://' + window.location.host + window.location.pathname + window.location.search;
					dom.content(stageToast, [E('span', {}, msg), E('a', { 'href': httpsUrl }, _('Switch to HTTPS ↗'))]);
				} else {
					dom.content(stageToast, E('span', {}, msg));
				}
				stageToast.style.display = 'block';
				if (!needHttps) stageToastTimer = setTimeout(function() { stageToast.style.display = 'none'; }, 4000);
			}

			var stageMuteBtn = E('button', {
				'type': 'button', 'class': 'nvr-icon-btn',
				'aria-label': _('Unmute stage audio'),
				'aria-pressed': 'false',
				'click': function() {
					stageVideo.muted = !stageVideo.muted;
					syncStageMuteUi();
				}
			}, '🔇 Muted');
			function syncStageMuteUi() {
				stageMuteBtn.textContent = stageVideo.muted ? '🔇 Muted' : '🔊 Audio';
				stageMuteBtn.setAttribute('aria-label', stageVideo.muted ? _('Unmute stage audio') : _('Mute stage audio'));
				stageMuteBtn.setAttribute('aria-pressed', stageVideo.muted ? 'false' : 'true');
			}
			stageVideo.addEventListener('volumechange', syncStageMuteUi);

			var ptzToggleBtn = '';
			var stageMicBtn = '';
			var stageAlarmBtn = '';
			var stageLightBtn = '';
			if (stageHasPtz) {
				ptzToggleBtn = E('button', {
					'type': 'button', 'class': 'nvr-icon-btn',
					'aria-label': _('Toggle PTZ controls'),
					'aria-pressed': 'false',
					'click': function() {
						state.showPtz = !state.showPtz;
						ptzOverlayEl.style.display = state.showPtz ? 'grid' : 'none';
						ptzToggleBtn.classList.toggle('is-active', state.showPtz);
						ptzToggleBtn.setAttribute('aria-pressed', state.showPtz ? 'true' : 'false');
					}
				}, '🕹️ PTZ');
			}
			if (stageHasTalkWs) {
				var stageAudio = new CameraAudioBackchannel(camObj.section, stageVideo, function(ast, msg) {
					var talking = (ast === 'talking' || ast === 'connecting_talk');
					var alarming = (ast === 'alarm' || ast === 'connecting_alarm');
					stageMicBtn.classList.toggle('is-talking', talking);
					stageMicBtn.setAttribute('aria-pressed', talking ? 'true' : 'false');
					stageMicBtn.textContent = (ast === 'talking') ? '🔴 Talking' : (ast === 'connecting_talk' ? '🎤 ...' : '🎤 Mic');
					stageAlarmBtn.classList.toggle('is-alarm', alarming);
					stageAlarmBtn.setAttribute('aria-pressed', alarming ? 'true' : 'false');
					stageAlarmBtn.textContent = (ast === 'alarm') ? '🚨 Stop' : (ast === 'connecting_alarm' ? '🚨 ...' : '🚨 Alarm');
					syncStageMuteUi();
					if (ast === 'need_https') showStageMsg(msg, true);
					else if (ast === 'error') showStageMsg(msg, false);
					else if (ast === 'talking' || ast === 'alarm') showStageMsg(msg, false);
					else showStageMsg('', false);
				});
				self.activeAudio.push(stageAudio);

				stageMicBtn = E('button', {
					'type': 'button', 'class': 'nvr-icon-btn',
					'aria-label': _('Toggle 2-way talk microphone'),
					'aria-pressed': 'false',
					'click': function() { stageAudio.toggleTalk(); }
				}, '🎤 Mic');

				stageAlarmBtn = E('button', {
					'type': 'button', 'class': 'nvr-icon-btn',
					'aria-label': _('Toggle alarm siren'),
					'aria-pressed': 'false',
					'click': function() { stageAudio.toggleAlarm(); }
				}, '🚨 Alarm');
			}
			if (stageHasFlood) {
				var stageBulbOn = null;
				stageLightBtn = E('button', {
					'type': 'button', 'class': 'nvr-icon-btn',
					'aria-label': _('Toggle E26 floodlight'),
					'aria-pressed': 'false',
					'click': function() {
						stageLightBtn.disabled = true;
						var applyStageLight = function(curOn) {
							var nextOn = !curOn;
							callSdSetConfig(camObj.section, { floodlight: nextOn ? '1' : '0' }).then(function(r) {
								stageLightBtn.disabled = false;
								if (r && r.code === 0) {
									stageBulbOn = nextOn;
									stageLightBtn.classList.toggle('is-active', stageBulbOn);
									stageLightBtn.setAttribute('aria-pressed', stageBulbOn ? 'true' : 'false');
									stageLightBtn.textContent = stageBulbOn ? '💡 Light ON' : '💡 Light OFF';
									showStageMsg(stageBulbOn ? _('E26 Floodlight ON') : _('E26 Floodlight OFF'), false);
								} else {
									showStageMsg((r && r.output) || _('Light toggle failed'), false);
								}
							}).catch(function(err) {
								stageLightBtn.disabled = false;
								showStageMsg(_('Light error: ') + String((err && err.message) || err), false);
							});
						};
						if (stageBulbOn === null) {
							callSdStatus(camObj.section).then(function(sr) {
								var ccf = (sr && sr.config) || {};
								var cst = (sr && sr.status) || {};
								var cur = !!(ccf.floodlight === true || ccf.floodlight === 1 || ccf.floodlight === '1' || cst.floodlight === true || cst.floodlight === 1 || cst.floodlight === '1');
								applyStageLight(cur);
							}).catch(function() { applyStageLight(false); });
						} else {
							applyStageLight(stageBulbOn);
						}
					}
				}, '💡 Light');
			}

			var nativeUrl = webrtcBase + '/' + encodeURIComponent(state.selectedCam) + '/';

			stageWrap = E('div', { 'class': 'nvr-stage-wrap' }, [
				stageVideo,
				stageToast,
				E('div', { 'class': 'nvr-tile-hud-top' }, [
					E('div', { 'class': 'nvr-glass-chip' }, [hudDot, hudText]),
					E('div', { 'style': 'display:flex;gap:6px;flex-wrap:wrap' }, [
						stageMuteBtn,
						stageLightBtn,
						ptzToggleBtn,
						stageMicBtn,
						stageAlarmBtn,
						E('button', { 'type': 'button', 'class': 'nvr-icon-btn', 'aria-label': _('Take snapshot'), 'click': function() { grabCanvasSnapshot(stageVideo, state.selectedCam); } }, '📷 Snapshot'),
						E('a', { 'class': 'nvr-icon-btn', 'href': nativeUrl, 'target': '_blank', 'rel': 'noopener noreferrer' }, 'WebRTC ↗'),
						E('button', {
							'type': 'button', 'class': 'nvr-icon-btn',
							'aria-label': _('Fullscreen stage video'),
							'click': function() { requestFsSafe(stageWrap, stageVideo); }
						}, '⛶ Fullscreen')
					])
				]),
				ptzOverlayEl
			]);

			dom.content(contentHost, E('div', { 'class': 'nvr-studio' }, [
				// Left: Main Stage + 24h Scrubbable Timeline
				E('div', {}, [
					stageWrap,
					E('div', { 'class': 'nvr-tl-panel' }, [
						E('div', { 'class': 'nvr-tl-controls' }, [
							E('div', { 'style': 'display:flex;gap:6px;align-items:center;flex-wrap:wrap' }, [
								camSelect,
								recSwitchSeg,
								liveNowBtn,
								E('button', { 'type': 'button', 'class': 'nvr-btn nvr-btn-sm', 'click': function() {
									var base = (state.playheadSec !== null) ? state.playheadSec : localNowSecOfDay();
									playAtSeconds(base - 300, 600);
								} }, '-5m'),
								E('button', { 'type': 'button', 'class': 'nvr-btn nvr-btn-sm', 'click': function() {
									var base = (state.playheadSec !== null) ? state.playheadSec : localNowSecOfDay();
									playAtSeconds(base - 30, 600);
								} }, '-30s'),
								plus30Btn,
								E('button', { 'type': 'button', 'class': 'nvr-btn nvr-btn-sm', 'click': function() {
									if (state.playheadSec === null) {
										ui.addNotification(null, E('p', {}, _('Click a blue/purple bar on the timeline first to export a 5-minute MP4 clip.')), 'info');
										return;
									}
									var iso = new Date(localDayStartMs(state.selectedDate) + state.playheadSec * 1000).toISOString();
									window.open(playbackBase + '/get?path=' +
										encodeURIComponent(recPath) + '&start=' + encodeURIComponent(iso) + '&duration=300&format=mp4', '_blank', 'noopener,noreferrer');
								} }, _('Export 5m MP4 ↓'))
							]),
							E('div', { 'style': 'display:flex;gap:8px;align-items:center;flex-wrap:wrap' }, [
								speedSeg, zoomSeg
							])
						]),
						tlTrack,
						E('div', { 'style': 'display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-top:8px;font-size:11.5px;color:var(--nvr-muted)' }, [
							E('span', {}, _('Click/drag to scrub · Scroll wheel to zoom · Keys: Space, ←/→ (±10s), L (Live) · Blue = SSD · Purple = HDD')),
							E('span', {}, [
								_('RTSP: '),
								apple.makeCopyPill(apple.rtspProxyUrl(host, ports.rtsp, state.selectedCam))
							])
						])
					])
				]),

				// Right: Scrypted Date Picker & Recorded Clip Rail
				E('div', { 'class': 'nvr-clip-rail' }, [
					E('div', { 'style': 'display:flex;justify-content:space-between;align-items:center;gap:8px' }, [
						E('strong', { 'style': 'font-size:14px' }, _('Recorded Clips')),
						dateInput
					]),
					datePillsWrap,
					clipListEl
				])
			]));

			// Listeners + DPR ResizeObserver + Live Playhead Clock (cleaned up automatically by stopAllStreams!)
			self._onResize = function() { drawTimeline(); };
			if (typeof ResizeObserver === 'function') {
				self._tlResizeObs = new ResizeObserver(function() { drawTimeline(); });
				self._tlResizeObs.observe(tlTrack);
			}
			self._onKeyDown = function(ev) {
				if (self._rootEl && !document.body.contains(self._rootEl)) {
					self.stopAllStreams();
					self._detachBeforeUnload();
					return;
				}
				if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
				var isInput = function(el) {
					if (!el) return false;
					if (el.isContentEditable) return true;
					var tag = el.tagName;
					return tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA';
				};
				if (isInput(ev.target) || isInput(document.activeElement)) return;
				if (ev.code === 'Space') {
					var isInteractive = function(el) {
						if (!el) return false;
						var tag = el.tagName;
						return tag === 'BUTTON' || tag === 'A' || tag === 'VIDEO' || el.getAttribute('role') === 'button';
					};
					if (isInteractive(ev.target) || isInteractive(document.activeElement)) return;
					ev.preventDefault();
					if (stageVideo.paused) stageVideo.play().catch(function() {});
					else stageVideo.pause();
				} else if (ev.key === 'ArrowLeft') {
					ev.preventDefault();
					var b = (state.playheadSec !== null) ? state.playheadSec : localNowSecOfDay();
					playAtSeconds(b - 10, 600);
				} else if (ev.key === 'ArrowRight' && state.playheadSec !== null) {
					ev.preventDefault();
					playAtSeconds(state.playheadSec + 10, 600);
				} else if (ev.key === 'l' || ev.key === 'L') {
					startStageLive();
				}
			};
			window.addEventListener('resize', self._onResize);
			window.addEventListener('keydown', self._onKeyDown);
			self._clockTimer = setInterval(function() {
				if (self._rootEl && !document.body.contains(self._rootEl)) {
					self.stopAllStreams();
					self._detachBeforeUnload();
					return;
				}
				if (document.hidden) return;
				if (state.isLive) drawTimeline();
			}, 10000);

			startStageLive();
			loadTimelineData();
		}

		function switchMode(newMode) {
			state.mode = newMode;
			modeWallBtn.classList.toggle('active', newMode === 'wall');
			modeTlBtn.classList.toggle('active', newMode === 'timeline');
			modeWallBtn.setAttribute('aria-pressed', newMode === 'wall' ? 'true' : 'false');
			modeTlBtn.setAttribute('aria-pressed', newMode === 'timeline' ? 'true' : 'false');
			if (newMode === 'wall') renderLiveWall();
			else renderTimelineStudio();
		}

		// Top Mode Switcher (Live Wall | 24h Timeline)
		modeWallBtn = E('button', { 'type': 'button', 'class': 'nvr-seg-btn active', 'aria-pressed': 'true', 'click': function() { switchMode('wall'); } }, _('Live Wall'));
		modeTlBtn = E('button', { 'type': 'button', 'class': 'nvr-seg-btn', 'aria-pressed': 'false', 'click': function() { switchMode('timeline'); } }, _('24h Timeline'));

		var colBtns = [];
		colsSeg = E('div', { 'class': 'nvr-segmented' }, [
			{ id: 'auto', l: 'Auto' }, { id: '1', l: '1×1' }, { id: '2', l: '2×2' }, { id: '3', l: '3×3' }
		].map(function(g) {
			var b = E('button', {
				'type': 'button',
				'class': 'nvr-seg-btn' + (g.id === 'auto' ? ' active' : ''),
				'aria-pressed': g.id === 'auto' ? 'true' : 'false',
				'click': function() {
					state.cols = g.id;
					colBtns.forEach(function(x) {
						x.classList.toggle('active', x === b);
						x.setAttribute('aria-pressed', x === b ? 'true' : 'false');
					});
					if (state.mode === 'wall' && wallEl && contentHost.contains(wallEl)) {
						wallEl.className = 'nvr-wall' + (state.cols !== 'auto' ? (' cols-' + state.cols) : '');
					} else if (state.mode === 'wall') {
						renderLiveWall();
					}
				}
			}, g.l);
			colBtns.push(b);
			return b;
		}));

		var readyMap = {};
		(st.paths || []).forEach(function(p) { if (p && p.ready) readyMap[p.name] = true; });
		var onlineCount = wallCams.filter(function(c) {
			return !!(readyMap[c.name] || (subMap[c.name] && readyMap[subMap[c.name]]));
		}).length;
		var rootEl = E('div', { 'class': 'nvr-apple nvr-scrypted' }, [
			E('div', { 'class': 'nvr-scrypted-bar' }, [
				E('div', { 'style': 'display:flex;align-items:center;gap:10px;flex-wrap:wrap' }, [
					E('h2', { 'class': 'nvr-hero-title', 'style': 'font-size:20px !important' }, _('NVR Live & Timeline')),
					E('span', { 'class': 'nvr-pill nvr-pill-green' }, [
						E('span', { 'class': 'nvr-dot', 'aria-hidden': 'true' }),
						onlineCount + ' / ' + wallCams.length + ' Live'
					])
				]),
				E('div', { 'style': 'display:flex;align-items:center;gap:10px;flex-wrap:wrap' }, [
					E('div', { 'class': 'nvr-segmented' }, [modeWallBtn, modeTlBtn]),
					colsSeg,
					E('button', {
						'type': 'button', 'class': 'nvr-btn nvr-btn-sm',
						'aria-label': _('Fullscreen live view'),
						'click': function() { requestFsSafe(rootEl, null); }
					}, _('⛶ Fullscreen'))
				])
			]),
			contentHost
		]);
		self._rootEl = rootEl;

		self._onBeforeUnload = function() { self.stopAllStreams(); };
		window.addEventListener('beforeunload', self._onBeforeUnload);

		renderLiveWall();
		return rootEl;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
