'use strict';
'require baseclass';

return baseclass.extend({
	injectCss: function() {
		if (document.getElementById('nvr-apple_ui-css')) return;
		var link = document.createElement('link');
		link.id = 'nvr-apple_ui-css';
		link.rel = 'stylesheet';
		link.href = L.resource('cctv_nvr/apple_ui.css');
		document.head.appendChild(link);
	},

	fmtBytes: function(b) {
		var n = Number(b || 0);
		if (n <= 0) return '0 B';
		var u = ['B', 'KB', 'MB', 'GB', 'TB'];
		var i = 0;
		while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
		return n.toFixed(i === 0 ? 0 : 1) + ' ' + u[i];
	},

	rtspProxyUrl: function(host, port, name) {
		var p = String(port || '554');
		return 'rtsp://' + host + (p === '554' ? '' : ':' + p) + '/' + encodeURIComponent(name);
	},

	makeCopyPill: function(text) {
		var label = E('span', {}, text);
		var tag = E('span', { 'style': 'font-family:inherit;font-size:11px;opacity:0.75' }, 'Copy');
		var btn = E('button', {
			'type': 'button',
			'class': 'nvr-copy-pill',
			'title': 'Click to copy URL',
			'click': function() {
				function flash() {
					tag.textContent = 'Copied ✓';
					setTimeout(function() { tag.textContent = 'Copy'; }, 1400);
				}
				if (navigator.clipboard && navigator.clipboard.writeText) {
					navigator.clipboard.writeText(text).then(flash).catch(function() {
						window.prompt('Copy RTSP URL:', text);
					});
				} else {
					var ta = document.createElement('textarea');
					ta.value = text;
					ta.style.position = 'fixed';
					ta.style.opacity = '0';
					document.body.appendChild(ta);
					ta.select();
					try { document.execCommand('copy'); flash(); } catch (e) { window.prompt('Copy RTSP URL:', text); }
					document.body.removeChild(ta);
				}
			}
		}, [label, tag]);
		return btn;
	},

	makeBar: function(pct) {
		var p = Math.max(0, Math.min(100, Number(pct || 0)));
		var color = p >= 85 ? '#ff3b30' : (p >= 70 ? '#ff9500' : '#34c759');
		return E('div', { 'class': 'nvr-bar-track' },
			E('div', { 'class': 'nvr-bar-fill', 'style': 'width:' + p + '%;background:' + color }));
	}
});
