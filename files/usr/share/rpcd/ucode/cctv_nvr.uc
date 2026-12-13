#!/usr/bin/ucode
'use strict';

import { cursor } from 'uci';
import { popen, open, readfile, writefile, stat, lstat, lsdir, unlink, mkdir, realpath, rename, chmod } from 'fs';
import { sha1, md5 } from 'digest';
import * as socket from 'socket';

function run_cmd(cmd) {
	let p = popen(cmd + ' 2>&1', 'r');
	if (!p) return { code: 1, output: 'popen failed' };
	let out = p.read('all') || '';
	let rc = p.close();
	return { code: rc || 0, output: out };
}

function run_cmd_timeout(cmd, timeout_ms) {
	let id = sprintf('%d_%d', time(), int(clock()[1] || 0));
	let out_file = `/tmp/cctv_cmd_${id}.out`;
	let rc = system(['sh', '-c', cmd + ` >${out_file} 2>/dev/null`], timeout_ms || 4000);
	let data = readfile(out_file) || '';
	unlink(out_file);
	return { code: rc, output: data };
}

function sh_quote(s) {
	return "'" + replace(sprintf('%s', s), "'", "'\\''") + "'";
}

function xml_escape(s) {
	let r = sprintf('%s', s || '');
	r = replace(r, /&/g, '&amp;');
	r = replace(r, /</g, '&lt;');
	r = replace(r, />/g, '&gt;');
	r = replace(r, /"/g, '&quot;');
	return r;
}

function xml_unescape(s) {
	let r = sprintf('%s', s || '');
	r = replace(r, /&amp;/g, '&');
	r = replace(r, /&lt;/g, '<');
	r = replace(r, /&gt;/g, '>');
	r = replace(r, /&quot;/g, '"');
	r = replace(r, /&apos;/g, "'");
	return r;
}

function url_encode_cred(s) {
	let out = '';
	let str = sprintf('%s', s || '');
	for (let i = 0; i < length(str); i++) {
		let ch = substr(str, i, 1);
		if (match(ch, /^[A-Za-z0-9._~-]$/))
			out += ch;
		else
			out += sprintf('%%%02X', ord(ch));
	}
	return out;
}

function form_encode_obj(obj) {
	let parts = [];
	for (let k, v in obj) {
		if (v == null) continue;
		push(parts, url_encode_cred(k) + '=' + url_encode_cred(sprintf('%s', v)));
	}
	return join('&', parts);
}

function rand_bytes(n) {
	let f = open('/dev/urandom', 'r');
	if (!f) {
		let fallback = '';
		for (let i = 0; i < n; i++) fallback += chr((time() + i * 37) % 256);
		return fallback;
	}
	let b = f.read(n);
	f.close();
	return b || '';
}

function rand_uuid() {
	let h = hexenc(rand_bytes(16));
	return sprintf('%s-%s-%s-%s-%s',
		substr(h, 0, 8), substr(h, 8, 4), substr(h, 12, 4), substr(h, 16, 4), substr(h, 20, 12));
}

function safe_port_str(raw, def_str) {
	let s = trim(sprintf('%s', raw || ''));
	if (!match(s, /^[0-9]{1,5}$/)) return def_str;
	let n = int(s);
	return (n >= 1 && n <= 65535) ? sprintf('%d', n) : def_str;
}

function commit_cctv_nvr() {
	run_cmd('uci commit cctv_nvr');
	run_cmd('chmod 0600 /etc/config/cctv_nvr');
}

function normalize_uci_sec(raw_name, max_len) {
	let s = replace(trim(raw_name || ''), /-/g, '_');
	s = replace(s, /[^A-Za-z0-9_]/g, '');
	let lim = max_len || 28;
	if (length(s) == 0 || length(s) > lim) return '';
	if (s == 'main' || s == 'events' || s == 'remote') return '';
	return s;
}

function get_mounts() {
	let u = cursor();
	let ssd = u.get('cctv_nvr', 'main', 'ssd_mount') || '/mnt/ssd';
	let hdd = u.get('cctv_nvr', 'main', 'hdd_mount') || '/mnt/hdd';
	let pool = u.get('cctv_nvr', 'main', 'pool_mount') || '/mnt/nvr';
	let api_port = safe_port_str(u.get('cctv_nvr', 'main', 'api_port'), '9997');
	let webrtc_port = safe_port_str(u.get('cctv_nvr', 'main', 'webrtc_port'), '8889');
	let hls_port = safe_port_str(u.get('cctv_nvr', 'main', 'hls_port'), '8888');
	let playback_port = safe_port_str(u.get('cctv_nvr', 'main', 'playback_port'), '9996');
	let rtsp_port = safe_port_str(u.get('cctv_nvr', 'main', 'rtsp_port'), '554');
	let rtmp_port = safe_port_str(u.get('cctv_nvr', 'main', 'rtmp_port'), '1935');
	let srt_port = safe_port_str(u.get('cctv_nvr', 'main', 'srt_port'), '8890');
	u.unload();
	return { ssd, hdd, pool, api_port, webrtc_port, hls_port, playback_port, rtsp_port, rtmp_port, srt_port };
}

function is_mounted(mount_path) {
	let target = replace(mount_path || '', /\/+$/, '') || '/';
	let txt = readfile('/proc/mounts') || '';
	for (let line in split(txt, '\n')) {
		let cols = split(line, /\s+/);
		if (length(cols) >= 2 && cols[1] == target) return true;
	}
	return false;
}

function df_info(mount_path) {
	if (!is_mounted(mount_path)) {
		return { mounted: false, path: mount_path };
	}
	let r = run_cmd(`df -kP ${sh_quote(mount_path)}`);
	let lines = split(trim(r.output), '\n');
	if (length(lines) < 2) return { mounted: true, path: mount_path };
	let cols = split(lines[1], /\s+/);
	return {
		mounted: true,
		path: mount_path,
		device: cols[0] || '',
		total_kb: int(cols[1] || '0'),
		used_kb: int(cols[2] || '0'),
		avail_kb: int(cols[3] || '0'),
		used_pct: int(replace(cols[4] || '0', '%', ''))
	};
}

function valid_sd_dev(dev) {
	return (type(dev) == 'string' && match(dev, /^sd[a-z][0-9]*$/) != null);
}

function valid_camlan_ip(ip) {
	if (type(ip) != 'string') return false;
	let m = match(ip, /^10\.10\.20\.(\d{1,3})$/);
	if (!m) return false;
	let oct = int(m[1]);
	if (`10.10.20.${oct}` != ip) return false;
	return (oct >= 2 && oct <= 254);
}

function valid_private_cam_ip(ip) {
	if (type(ip) != 'string') return false;
	let m = match(ip, /^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$/);
	if (!m) return false;
	let a = int(m[1]);
	let b = int(m[2]);
	let c = int(m[3]);
	let d = int(m[4]);
	if (a > 255 || b > 255 || c > 255 || d > 255) return false;
	if (`${a}.${b}.${c}.${d}` != ip) return false;
	if (a == 10) return !(b == 0 && c == 0 && d == 0) && !(b == 255 && c == 255 && d == 255);
	if (a == 172 && b >= 16 && b <= 31) return !(b == 16 && c == 0 && d == 0) && !(b == 31 && c == 255 && d == 255);
	if (a == 192 && b == 168) return !(c == 0 && d == 0) && !(c == 255 && d == 255);
	return false;
}

function extract_ip_from_source(src) {
	if (type(src) != 'string' || !src) return '';
	let m = match(src, /:[/][/]([^/@]*@)?([0-9]+\.[0-9]+\.[0-9]+\.[0-9]+)([:/?]|$)/);
	return (m && valid_private_cam_ip(m[2])) ? m[2] : '';
}

function source_has_ip(src, ip) {
	if (!src || !ip) return false;
	return extract_ip_from_source(src) == ip;
}

function get_iface_ipv4s(dev) {
	let r = run_cmd(`ip -4 -o addr show dev ${sh_quote(dev)}`);
	let ips = [];
	if (r.code == 0) {
		for (let line in split(trim(r.output), '\n')) {
			let m = match(line, /inet\s+([0-9]+\.[0-9]+\.[0-9]+\.[0-9]+\/[0-9]+)/);
			if (m) push(ips, m[1]);
		}
	}
	return ips;
}

function get_camlan_mac_map() {
	let m = {};
	let lease_txt = readfile('/tmp/dhcp.leases') || '';
	for (let line in split(trim(lease_txt), '\n')) {
		let cols = split(line, /\s+/);
		if (length(cols) >= 3 && valid_camlan_ip(cols[2])) m[cols[2]] = lc(cols[1]);
	}
	let neigh = run_cmd('ip -4 neigh show dev br-camlan');
	if (neigh.code == 0) {
		for (let line in split(trim(neigh.output), '\n')) {
			let cols = split(line, /\s+/);
			if (!valid_camlan_ip(cols[0])) continue;
			for (let ci = 1; ci + 1 < length(cols); ci++) {
				if (cols[ci] == 'lladdr' && match(cols[ci + 1], /^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/)) {
					m[cols[0]] = lc(cols[ci + 1]);
					break;
				}
			}
		}
	}
	return m;
}

function url_decode_cred(s) {
	let str = sprintf('%s', s || '');
	let out = '';
	let i = 0;
	let n = length(str);
	while (i < n) {
		if (substr(str, i, 1) == '%' && i + 2 < n) {
			let hx = substr(str, i + 1, 2);
			if (match(hx, /^[0-9A-Fa-f]{2}$/)) {
				out += chr(hex(hx));
				i += 3;
				continue;
			}
		}
		out += substr(str, i, 1);
		i++;
	}
	return out;
}

function sanitize_rtsp_source(rtsp_url) {
	if (!rtsp_url) return '';
	let m = match(rtsp_url, /^(rtsps?:\/\/)([^\/@]+)@([^[:space:]]+)$/);
	if (m && (index(m[2], ':') < 0 || match(m[2], /^:|:$/) != null)) {
		// MediaMTX v1.21+ fatally rejects bare 'rtsp://user@host', 'rtsp://user:@host', or 'rtsp://:pass@host'
		return m[1] + m[3];
	}
	return rtsp_url;
}

function rewrite_camlan_url(url, ip) {
	if (!url || !valid_camlan_ip(ip)) return url;
	let m = match(url, /^(https?:\/\/|rtsps?:\/\/)([^\/@]+@)?(\[[^\]]+\]|[^\/:?#]+)(:[0-9]+)?(\/.*)?$/);
	if (!m) return url;
	if (valid_camlan_ip(m[3])) return url;
	return m[1] + (m[2] || '') + ip + (m[4] || '') + (m[5] || '');
}

function inject_rtsp_creds(rtsp_url, user, pass) {
	let clean = sanitize_rtsp_source(rtsp_url);
	if (!clean || !user || length(pass || '') == 0) return clean;
	if (match(clean, /^rtsps?:\/\/[^\/]+@/)) return clean;
	let auth = url_encode_cred(user) + ':' + url_encode_cred(pass) + '@';
	return replace(clean, /^(rtsps?:\/\/)/, '$1' + auth);
}

// --- Pure ucode HTTP/1.1 + Digest + ONVIF SOAP Client ---
function build_wsse_header(user, pass, allow_empty_pass) {
	if (!user) return '';
	if (!allow_empty_pass && length(pass || '') == 0) return '';
	let tm = gmtime();
	let created = sprintf('%04d-%02d-%02dT%02d:%02d:%02dZ',
		tm.year, tm.mon, tm.mday, tm.hour, tm.min, tm.sec);
	let nonce_raw = rand_bytes(16);
	let nonce_b64 = b64enc(nonce_raw);
	let digest_hex = sha1(nonce_raw + created + (pass || ''));
	let digest_b64 = b64enc(hexdec(digest_hex));
	return '<s:Header>' +
		'<Security s:mustUnderstand="1" xmlns="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd">' +
		'<UsernameToken>' +
		`<Username>${xml_escape(user)}</Username>` +
		`<Password Type="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordDigest">${digest_b64}</Password>` +
		`<Nonce EncodingType="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-soap-message-security-1.0#Base64Binary">${nonce_b64}</Nonce>` +
		`<Created xmlns="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd">${created}</Created>` +
		'</UsernameToken></Security></s:Header>';
}

function parse_http_url(u) {
	let m = match(u || '', /^http:\/\/([0-9]+\.[0-9]+\.[0-9]+\.[0-9]+)(:([0-9]+))?(\/.*)?$/);
	if (!m) return null;
	return { host: m[1], port: int(m[3] || '80'), path: m[4] || '/' };
}

function dechunk_http(body) {
	let out = '';
	let pos = 0;
	let total = length(body);
	let saw_chunk = false;
	while (pos < total) {
		let crlf = index(body, '\r\n', pos);
		if (crlf < 0) break;
		let sz_line = trim(split(substr(body, pos, crlf - pos), ';')[0] || '');
		if (!match(sz_line, /^[0-9A-Fa-f]+$/)) break;
		let sz = hex(sz_line);
		saw_chunk = true;
		if (!sz || sz <= 0) break;
		out += substr(body, crlf + 2, sz);
		pos = crlf + 2 + sz + 2;
	}
	return saw_chunk ? out : body;
}

function http_request_raw(method, host, port, path, content_type, body, headers_extra, timeout_ms) {
	let s = socket.create(socket.AF_INET, socket.SOCK_STREAM);
	if (!s) return { status: 0, headers: '', body: '' };
	let sec_to = int(((timeout_ms || 3000) + 999) / 1000);
	if (sec_to < 1) sec_to = 1;
	s.setopt(socket.SOL_SOCKET, socket.SO_RCVTIMEO, sec_to);
	s.setopt(socket.SOL_SOCKET, socket.SO_SNDTIMEO, sec_to);
	let ok = s.connect(host, port);
	if (!ok) {
		s.close();
		return { status: 0, headers: '', body: '' };
	}
	let b = body || '';
	let host_hdr = (port == 80) ? host : `${host}:${port}`;
	let req = `${method} ${path} HTTP/1.1\r\n` +
		`Host: ${host_hdr}\r\n` +
		`Connection: close\r\n`;
	if (method == 'POST') {
		req += `Content-Type: ${content_type || 'application/x-www-form-urlencoded'}\r\n`;
		req += `Content-Length: ${length(b)}\r\n`;
	}
	req += (headers_extra || '') + `\r\n` + b;
	let sent = s.send(req);
	if (sent == null || sent <= 0) {
		s.close();
		return { status: 0, headers: '', body: '' };
	}

	let raw = '';
	let deadline = time() + sec_to + 2;
	let hdr_end = -1;
	let content_len = -1;
	while (time() <= deadline) {
		let rem_ms = (deadline - time()) * 1000;
		if (rem_ms < 200) rem_ms = 200;
		if (rem_ms > 1500) rem_ms = 1500;
		let ev = socket.poll(rem_ms, [s, socket.POLLIN]);
		if (!ev || length(ev) == 0) continue;
		let flags = ev[0][1];
		if (flags & (socket.POLLERR | socket.POLLNVAL)) break;
		if (flags & (socket.POLLIN | socket.POLLHUP)) {
			let chunk = s.recv(8192);
			if (!chunk || length(chunk) == 0) break;
			raw += chunk;
			if (hdr_end < 0) {
				hdr_end = index(raw, '\r\n\r\n');
				if (hdr_end >= 0) {
					let clm = match(lc(substr(raw, 0, hdr_end)), /content-length:[[:space:]]*([0-9]+)/);
					if (clm) content_len = int(clm[1]);
				}
			}
			if (hdr_end >= 0 && content_len >= 0 && length(raw) >= hdr_end + 4 + content_len) break;
			if (length(raw) > 262144) break;
		}
	}
	s.close();

	let sep = index(raw, '\r\n\r\n');
	if (sep < 0) return { status: 0, headers: raw, body: '' };
	let hdrs = substr(raw, 0, sep);
	let resp_b = substr(raw, sep + 4);
	let sm = match(hdrs, /^HTTP\/[0-9.]+\s+([0-9]+)/);
	let status = sm ? int(sm[1]) : 0;
	if (match(lc(hdrs), /transfer-encoding:\s*chunked/)) {
		resp_b = dechunk_http(resp_b);
	} else if (content_len >= 0 && length(resp_b) > content_len) {
		resp_b = substr(resp_b, 0, content_len);
	}
	return { status: status, headers: hdrs, body: resp_b };
}

function build_digest_auth(www_hdr, method, uri, user, pass) {
	let rm = match(www_hdr, /realm="([^"]+)"/);
	let nm = match(www_hdr, /nonce="([^"]+)"/);
	if (!rm || !nm) return null;
	let realm = rm[1];
	let nonce = nm[1];
	let qm = match(www_hdr, /qop="([^"]+)"/) || match(www_hdr, /qop=([^,[:space:]]+)/);
	let om = match(www_hdr, /opaque="([^"]+)"/);
	let ha1 = md5(`${user}:${realm}:${pass}`);
	let ha2 = md5(`${method}:${uri}`);
	let auth = '';
	if (qm && index(qm[1], 'auth') >= 0) {
		let nc = '00000001';
		let cnonce = substr(hexenc(rand_bytes(8)), 0, 16);
		let resp = md5(`${ha1}:${nonce}:${nc}:${cnonce}:auth:${ha2}`);
		auth = `Digest username="${user}", realm="${realm}", nonce="${nonce}", uri="${uri}", qop=auth, nc=${nc}, cnonce="${cnonce}", response="${resp}"`;
	} else {
		let resp = md5(`${ha1}:${nonce}:${ha2}`);
		auth = `Digest username="${user}", realm="${realm}", nonce="${nonce}", uri="${uri}", response="${resp}"`;
	}
	if (om) auth += `, opaque="${om[1]}"`;
	return auth;
}

function cctv_sd_http(method, ip, path, form_body, user, pass, timeout_ms) {
	if (!valid_private_cam_ip(ip)) return { status: 0, headers: '', body: '', json: null };
	let extra = (method == 'POST') ? 'X-CCTV-Request: 1\r\n' : '';
	let ct = 'application/x-www-form-urlencoded';
	let res = http_request_raw(method, ip, 80, path, ct, form_body || '', extra, timeout_ms || 3000);
	if (res.status == 401 && user && pass) {
		let wm = match(res.headers, /WWW-Authenticate:\s*(Digest[^\r\n]+)/i);
		if (wm) {
			let auth = build_digest_auth(wm[1], method, path, user, pass);
			if (auth) {
				res = http_request_raw(method, ip, 80, path, ct, form_body || '', extra + `Authorization: ${auth}\r\n`, timeout_ms || 3000);
			}
		} else if (match(res.headers, /WWW-Authenticate:\s*Basic/i)) {
			let bauth = b64enc(`${user}:${pass}`);
			res = http_request_raw(method, ip, 80, path, ct, form_body || '', extra + `Authorization: Basic ${bauth}\r\n`, timeout_ms || 3000);
		}
	}
	let parsed = null;
	if (length(res.body) > 1 && substr(trim(res.body), 0, 1) == '{') {
		try { parsed = json(res.body); } catch (e) {}
	}
	res.json = parsed;
	return res;
}

function extract_thingino_cookie(hdrs) {
	for (let ln in split(hdrs || '', /\r?\n/)) {
		if (!match(lc(ln), /^set-cookie:/)) continue;
		let m = match(ln, /thingino_session=([^;[:space:]]+)/);
		if (m && length(m[1]) > 0) return m[1];
	}
	return '';
}

function thingino_login_cookie(ip, port, user, pass, timeout_ms) {
	let p = port || 80;
	let host_hdr = (p == 80) ? ip : `${ip}:${p}`;
	let extra = `Origin: http://${host_hdr}\r\nX-Requested-With: XMLHttpRequest\r\n`;
	// Thingino /x/login.cgi expects JSON with base64-encoded password
	let json_body = sprintf('%J', {
		username: user || 'root',
		password: b64enc(pass || ''),
		encoding: 'base64'
	});
	let r = http_request_raw('POST', ip, p, '/x/login.cgi', 'application/json', json_body, extra, timeout_ms || 3000);
	let ck = extract_thingino_cookie(r.headers);
	if (ck) return ck;
	// Fallback to form-urlencoded for older/custom login handlers
	let body = form_encode_obj({ username: user || 'root', password: pass || '' });
	let r2 = http_request_raw('POST', ip, p, '/x/login.cgi', 'application/x-www-form-urlencoded', body, extra, timeout_ms || 3000);
	return extract_thingino_cookie(r2.headers);
}

function thingino_http(method, ip, path, body, content_type, api_key, user, pass, timeout_ms, port) {
	if (!valid_private_cam_ip(ip)) return { status: 0, headers: '', body: '', json: null };
	let p = port || 80;
	let to = timeout_ms || 3000;
	let host_hdr = (p == 80) ? ip : `${ip}:${p}`;
	let extra = `Origin: http://${host_hdr}\r\nX-Requested-With: XMLHttpRequest\r\n`;
	if (api_key && length(api_key) > 0) {
		extra += `X-API-Key: ${api_key}\r\n`;
	} else if (user || pass) {
		let cookie = thingino_login_cookie(ip, p, user || 'root', pass || '', to);
		if (cookie) {
			extra += `Cookie: thingino_session=${cookie}\r\n`;
		}
	}
	let res = http_request_raw(method, ip, p, path, content_type || 'application/x-www-form-urlencoded', body || '', extra, to);
	let parsed = null;
	if (length(res.body) > 1 && substr(trim(res.body), 0, 1) == '{') {
		try { parsed = json(res.body); } catch (e) {}
	}
	res.json = parsed;
	return res;
}

function detect_cctv_sd_camera(ip) {
	if (!valid_camlan_ip(ip)) return { detected: false };
	// 1. Check dedicated /api/adopt/info endpoint (cctv-sd managed-mode capable)
	let r1 = cctv_sd_http('GET', ip, '/api/adopt/info', '', '', '', 1500);
	if (r1.status == 200 && r1.json && (r1.json.firmware || r1.json.model || r1.json.rtsp_hd)) {
		return {
			detected: true,
			supports_adopt: true,
			auth_required: !!r1.json.password_set,
			info: r1.json
		};
	}
	// 2. Fallback: check existing cctv-sd v0.8/v0.9 /api/status
	let r2 = cctv_sd_http('GET', ip, '/api/status', '', '', '', 1500);
	if (r2.status == 200 && r2.json && r2.json.firmware && (r2.json.ptz_cal || r2.json.rtsp)) {
		return {
			detected: true,
			supports_adopt: false,
			auth_required: !!r2.json.auth,
			info: {
				model: 'SWIFI-SE3KPT',
				firmware: r2.json.firmware || 'cctv-sd',
				name: r2.json.name || '',
				managed: !!r2.json.managed,
				nvr_host: r2.json.nvr_host || '',
				password_set: !!r2.json.auth,
				rtsp_hd: '/live/HD',
				rtsp_sd: '/live/profile.0'
			}
		};
	}
	if (r2.status == 401 && match(lc(r2.headers), /realm="[^"]*(cctv|swann|onvif)[^"]*"/)) {
		return {
			detected: true,
			supports_adopt: false,
			auth_required: true,
			info: {
				model: 'SWIFI-SE3KPT',
				firmware: 'cctv-sd (auth enabled)',
				managed: false,
				password_set: true,
				rtsp_hd: '/live/HD',
				rtsp_sd: '/live/profile.0'
			}
		};
	}
	return { detected: false };
}

function resolve_adopt_platform(ai, ota, cam) {
	let explicit = lc(trim(
		(ai && ai.platform) ||
		(ota && ota.platform) ||
		(cam && cam.cam_platform) ||
		''
	));
	if (explicit) return explicit;
	let hint_str = lc(sprintf('%s %s %s %s',
		(ai && ai.model) || '',
		(ai && ai.firmware) || '',
		(ota && ota.model) || '',
		(cam && cam.cam_model) || ''
	));
	if (match(hint_str, /wyze|bulbcam|t41/)) return 'wyze-bulbcam-t41nq';
	if (match(hint_str, /ak3918|open-ak3918/)) return 'open-ak3918';
	if (match(hint_str, /se3kpt|swann/)) return 'swann-se3kpt';
	if (cam && cam.cam_type == 'thingino') return 'thingino-t23';
	return 'unknown';
}

function build_cam_capabilities(sec, ai) {
	let plat = resolve_adopt_platform(ai, null, {
		cam_platform: (sec && sec.cam_platform) || '',
		cam_model: (sec && sec.cam_model) || '',
		cam_type: (sec && sec.cam_type) || ''
	});
	let aic = (ai && type(ai.capabilities) == 'object') ? ai.capabilities : null;
	let is_wyze = (plat == 'wyze-bulbcam-t41nq');
	let is_ak3918 = (plat == 'open-ak3918');
	let is_swann = (plat == 'swann-se3kpt');
	let ptz = (aic && aic.ptz != null) ? !!aic.ptz
		: ((sec && sec.cam_ptz != null && sec.cam_ptz != '') ? (sec.cam_ptz == '1')
		: (!is_wyze && (is_swann || (sec && sec.cam_type == 'cctv_sd' && !is_ak3918))));
	let floodlight = (aic && aic.floodlight != null) ? !!aic.floodlight
		: ((sec && sec.cam_floodlight != null && sec.cam_floodlight != '') ? (sec.cam_floodlight == '1')
		: (is_wyze || is_ak3918));
	let talk_ws = (aic && aic.talk_ws != null) ? !!aic.talk_ws
		: ((sec && sec.cam_talk_ws != null && sec.cam_talk_ws != '') ? (sec.cam_talk_ws == '1')
		: (!is_wyze && !is_ak3918 && (is_swann || (sec && sec.cam_type == 'cctv_sd'))));
	let ai_boxes = (aic && aic.ai_boxes != null) ? !!aic.ai_boxes : (is_swann || is_wyze);
	return {
		ptz: ptz,
		floodlight: floodlight,
		talk_ws: talk_ws,
		alarm_ws: talk_ws,
		ai_boxes: ai_boxes,
		platform: plat,
		model: (ai && ai.model) || (sec && sec.cam_model) || ''
	};
}

function load_managed_cam(section) {
	if (!section || !match(section, /^[A-Za-z0-9_-]{1,32}$/)) return null;
	let u = cursor();
	let sec = u.get_all('cctv_nvr', section);
	u.unload();
	if (!sec || sec['.type'] != 'camera') return null;
	let ip = sec.cam_ip || '';
	if (!ip && sec.source) {
		ip = extract_ip_from_source(sec.source);
	}
	if (!valid_private_cam_ip(ip)) return null;
	let plat = resolve_adopt_platform(null, null, sec);
	return {
		section: section,
		name: sec.name || section,
		ip: ip,
		port: int(sec.cam_port || '80') || 80,
		user: sec.cam_user || (sec.cam_type == 'thingino' ? 'root' : 'admin'),
		pass: sec.cam_pass || '',
		api_key: sec.cam_api_key || '',
		cam_platform: (plat != 'unknown') ? plat : (sec.cam_platform || ''),
		cam_model: sec.cam_model || '',
		cam_type: sec.cam_type || '',
		capabilities: build_cam_capabilities(sec, null),
		enabled: (sec.enabled == '1'),
		managed: (sec.cam_managed == '1'),
		webui_locked: (sec.cam_webui_locked == '1')
	};
}

function onvif_soap_call(url, body_inner, user, pass) {
	let p = parse_http_url(url);
	if (!p || !valid_camlan_ip(p.host)) return { status: 0, body: '' };
	let mk_env = function(allow_empty) {
		return '<?xml version="1.0" encoding="utf-8"?>' +
			'<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope" ' +
			'xmlns:tds="http://www.onvif.org/ver10/device/wsdl" ' +
			'xmlns:trt="http://www.onvif.org/ver10/media/wsdl" ' +
			'xmlns:tt="http://www.onvif.org/ver10/schema">' +
			build_wsse_header(user, pass, allow_empty) +
			`<s:Body>${body_inner}</s:Body></s:Envelope>`;
	};
	let env = mk_env(false);

	let res = http_request_raw('POST', p.host, p.port, p.path, 'application/soap+xml; charset=utf-8', env, '', 3000);
	if (res.status == 401 && user) {
		let wm = match(res.headers, /WWW-Authenticate:\s*(Digest[^\r\n]+)/i);
		if (wm) {
			let auth = build_digest_auth(wm[1], 'POST', p.path, user, pass || '');
			if (auth) {
				res = http_request_raw('POST', p.host, p.port, p.path, 'application/soap+xml; charset=utf-8', mk_env(true), `Authorization: ${auth}\r\n`, 3000);
			}
		} else if (match(res.headers, /WWW-Authenticate:\s*Basic/i)) {
			let bauth = b64enc(`${user}:${pass || ''}`);
			res = http_request_raw('POST', p.host, p.port, p.path, 'application/soap+xml; charset=utf-8', mk_env(true), `Authorization: Basic ${bauth}\r\n`, 3000);
		} else if (length(pass || '') == 0) {
			res = http_request_raw('POST', p.host, p.port, p.path, 'application/soap+xml; charset=utf-8', mk_env(true), '', 3000);
		}
	}
	return res;
}

function parse_rtsp_url(rtsp_url) {
	let m = match(rtsp_url || '', /^(rtsps?):\/\/([^\/]+)(\/.*)?$/);
	if (!m) return null;
	let scheme = m[1];
	let auth_host = m[2];
	let path = m[3] || '/';
	let user = '';
	let pass = '';
	let hostport = auth_host;
	let at = rindex(auth_host, '@');
	if (at >= 0) {
		let up = substr(auth_host, 0, at);
		hostport = substr(auth_host, at + 1);
		let cl = index(up, ':');
		if (cl >= 0) {
			user = url_decode_cred(substr(up, 0, cl));
			pass = url_decode_cred(substr(up, cl + 1));
		} else {
			user = url_decode_cred(up);
		}
	}
	let host = hostport;
	let port = (scheme == 'rtsps') ? 322 : 554;
	let hcl = index(hostport, ':');
	if (hcl >= 0) {
		host = substr(hostport, 0, hcl);
		port = int(substr(hostport, hcl + 1)) || port;
	}
	let clean_url = `${scheme}://${host}:${port}${path}`;
	return { scheme, host, port, path, user, pass, clean_url };
}

function rtsp_recv_response(s, timeout_ms) {
	let buf = '';
	let deadline = time() + int(((timeout_ms || 2000) + 999) / 1000);
	while (time() <= deadline && length(buf) < 65536) {
		let rem_ms = (deadline - time()) * 1000;
		if (rem_ms < 200) rem_ms = 200;
		if (rem_ms > 1200) rem_ms = 1200;
		let ev = socket.poll(rem_ms, [s, socket.POLLIN]);
		if (!ev || length(ev) == 0) continue;
		let flags = ev[0][1];
		if (flags & (socket.POLLERR | socket.POLLNVAL)) break;
		if (!(flags & (socket.POLLIN | socket.POLLHUP))) continue;
		let chunk = s.recv(4096);
		if (!chunk || length(chunk) == 0) break;
		buf += chunk;
		let hdr_end = index(buf, '\r\n\r\n');
		if (hdr_end >= 0) {
			let hdr = substr(buf, 0, hdr_end);
			let body = substr(buf, hdr_end + 4);
			let cl_m = match(hdr, /Content-Length:[[:space:]]*([0-9]+)/i);
			let cl = cl_m ? int(cl_m[1]) : 0;
			if (length(body) >= cl) break;
		}
	}
	return buf;
}

function rtsp_describe_probe(rtsp_url, timeout_ms) {
	let p = parse_rtsp_url(rtsp_url);
	if (!p || !p.host || !valid_private_cam_ip(p.host)) return null;
	if (p.scheme == 'rtsps') return null;
	let sec_to = int(((timeout_ms || 2000) + 999) / 1000);
	if (sec_to < 1) sec_to = 1;

	let open_sock = function() {
		let sock = socket.create(socket.AF_INET, socket.SOCK_STREAM);
		if (!sock) return null;
		sock.setopt(socket.SOL_SOCKET, socket.SO_RCVTIMEO, sec_to);
		sock.setopt(socket.SOL_SOCKET, socket.SO_SNDTIMEO, sec_to);
		if (!sock.connect(p.host, p.port)) {
			sock.close();
			return null;
		}
		return sock;
	};

	let s = open_sock();
	if (!s) return null;

	let send_desc = function(sock, cseq, auth_hdr) {
		let req = `DESCRIBE ${p.clean_url} RTSP/1.0\r\nCSeq: ${cseq}\r\nAccept: application/sdp\r\nUser-Agent: CCTV-NVR/1.0\r\n`;
		if (auth_hdr) req += `Authorization: ${auth_hdr}\r\n`;
		req += '\r\n';
		let n = sock.send(req);
		if (n == null || n <= 0) return '';
		return rtsp_recv_response(sock, timeout_ms || 1800);
	};

	let resp = send_desc(s, 1, '');
	let st_m = match(resp, /^RTSP\/[0-9.]+[[:space:]]+([0-9]{3})/);
	let code = st_m ? int(st_m[1]) : 0;

	if (code == 401 && p.user) {
		let auth_hdr = '';
		let wm = match(resp, /WWW-Authenticate:[[:space:]]*(Digest[^\r\n]+)/i);
		if (wm) {
			auth_hdr = build_digest_auth(wm[1], 'DESCRIBE', p.clean_url, p.user, p.pass) || '';
		}
		if (!auth_hdr) {
			let realm_m = match(resp, /realm="([^"]*)"/i);
			let nonce_m = match(resp, /nonce="([^"]*)"/i);
			if (realm_m && nonce_m) {
				auth_hdr = build_digest_auth(resp, 'DESCRIBE', p.clean_url, p.user, p.pass) || '';
			} else {
				auth_hdr = 'Basic ' + b64enc(`${p.user}:${p.pass}`);
			}
		}
		if (auth_hdr) {
			resp = send_desc(s, 2, auth_hdr);
			if (!resp || length(resp) == 0) {
				// Some RTSP servers close the TCP socket after 401; reconnect cleanly
				try { s.close(); } catch (e) {}
				s = open_sock();
				if (s) resp = send_desc(s, 2, auth_hdr);
			}
			st_m = match(resp || '', /^RTSP\/[0-9.]+[[:space:]]+([0-9]{3})/);
			code = st_m ? int(st_m[1]) : 0;
		}
	}
	if (s) try { s.close(); } catch (e) {}

	if (code != 200) return null;

	// Parse SDP video codec / dimensions / framerate cleanly (POSIX ERE!)
	let codec = 'h264';
	let width = 0;
	let height = 0;
	let fps = '';
	let lines = split(resp, /\r?\n/);
	let in_video = false;
	for (let ln in lines) {
		if (substr(ln, 0, 2) == 'm=') {
			in_video = (substr(ln, 0, 7) == 'm=video');
			continue;
		}
		if (!in_video) continue;
		let rm = match(ln, /^a=rtpmap:[0-9]+[[:space:]]+([A-Za-z0-9_-]+)/);
		if (rm) {
			let c = lc(rm[1]);
			if (c == 'h265' || c == 'hevc') codec = 'hevc';
			else if (c == 'h264' || c == 'avc') codec = 'h264';
			else if (c == 'jpeg' || c == 'mjpeg') codec = 'mjpeg';
			else codec = c;
		}
		let fm = match(ln, /^a=framesize:[0-9]+[[:space:]]+([0-9]+)-([0-9]+)/);
		if (fm) { width = int(fm[1]); height = int(fm[2]); }
		let xm = match(ln, /^a=x-dimensions:([0-9]+),([0-9]+)/);
		if (xm) { width = int(xm[1]); height = int(xm[2]); }
		let fr = match(ln, /^a=framerate:([0-9.]+)/);
		if (fr) fps = fr[1] + ' fps';
	}
	return { codec: codec, width: width, height: height, fps: fps };
}

function ffprobe_stream(rtsp_url) {
	// Fast pure-ucode RTSP DESCRIBE probe (~50ms; works on H.264/H.265/MJPEG without software decoder!)
	return rtsp_describe_probe(rtsp_url, 1800);
}

function fetch_http_jpeg_b64(url, user, pass) {
	if (!url || !match(url, /^https?:\/\//)) return '';
	let u = url;
	if (user && length(pass || '') > 0 && !match(url, /^https?:\/\/[^\/]+@/)) {
		let auth = url_encode_cred(user) + ':' + url_encode_cred(pass) + '@';
		u = replace(url, /^(https?:\/\/)/, `$1${auth}`);
	}
	let r = run_cmd_timeout(`uclient-fetch --no-check-certificate -qO- -T 2 ${sh_quote(u)}`, 2500);
	if (r.code == 0 && length(r.output) > 200 && substr(r.output, 0, 2) == '\xff\xd8') {
		return 'data:image/jpeg;base64,' + b64enc(r.output);
	}
	return '';
}

function grab_snapshot_b64(rtsp_url, codec_hint, ip, user, pass) {
	// 1. Try common fast HTTP JPEG snapshot URLs on the camera (<1.5s)
	if (ip) {
		for (let path in ['/snapshot.jpg', '/snap.jpg', '/api/snapshot.jpg', '/api/snapshot', '/jpg/image.jpg']) {
			let b64 = fetch_http_jpeg_b64(`http://${ip}${path}`, user || '', pass || '');
			if (b64) return b64;
		}
	}
	// 2. Only invoke ffmpeg if stream is MJPEG (OpenWrt libffmpeg-full lacks software H.264/HEVC decoders)
	if (codec_hint == 'mjpeg' && rtsp_url) {
		let r = run_cmd_timeout(
			`ffmpeg -hide_banner -loglevel error -rtsp_transport tcp -i ${sh_quote(rtsp_url)} -frames:v 1 -vf scale=480:-1 -q:v 6 -f image2pipe -vcodec mjpeg -`,
			3000
		);
		if (r.code == 0 && length(r.output) > 200 && substr(r.output, 0, 2) == '\xff\xd8') {
			return 'data:image/jpeg;base64,' + b64enc(r.output);
		}
	}
	return '';
}

function walk_recordings(base_dir, rel_dir, tier, camera_filter, out) {
	let dir = rel_dir ? (base_dir + '/' + rel_dir) : base_dir;
	let entries = lsdir(dir);
	if (!entries) return;
	for (let name in entries) {
		if (name == '.' || name == '..') continue;
		let rel = rel_dir ? (rel_dir + '/' + name) : name;
		let full = base_dir + '/' + rel;
		let st = lstat(full);
		if (!st) continue;
		if (st.type == 'directory') {
			if (!rel_dir && camera_filter && camera_filter != '' && name != camera_filter)
				continue;
			walk_recordings(base_dir, rel, tier, camera_filter, out);
		} else if (st.type == 'file') {
			let parts = split(rel, '/');
			let cam = length(parts) > 1 ? parts[0] : 'root';
			push(out, {
				tier: tier,
				camera: cam,
				rel_path: rel,
				name: name,
				size: st.size || 0,
				mtime: st.mtime || 0
			});
		}
	}
}


const NGINX_PROXY_DIR = '/etc/nginx/cam_proxies';

function normalize_mac_slug(mac, ip) {
	let hex = lc(replace(trim(mac || ''), /[^0-9a-fA-F]/g, ''));
	if (length(hex) == 12) {
		return substr(hex, 0, 2) + '-' + substr(hex, 2, 2) + '-' + substr(hex, 4, 2) + '-' +
		       substr(hex, 6, 2) + '-' + substr(hex, 8, 2) + '-' + substr(hex, 10, 2);
	}
	return replace(trim(ip || 'cam'), /[^0-9A-Za-z_-]/g, '-');
}

function lookup_mac_by_ip(ip) {
	let leases = readfile('/tmp/dhcp.leases') || '';
	for (let ln in split(leases, /\r?\n/)) {
		let f = split(trim(ln), /[[:space:]]+/);
		if (length(f) >= 3 && f[2] == ip && match(f[1], /^[0-9A-Fa-f:]{17}$/)) return lc(f[1]);
	}
	let arp = readfile('/proc/net/arp') || '';
	for (let ln in split(arp, /\r?\n/)) {
		let f = split(trim(ln), /[[:space:]]+/);
		if (length(f) >= 4 && f[0] == ip && match(f[3], /^[0-9A-Fa-f:]{17}$/) && f[3] != '00:00:00:00:00:00') return lc(f[3]);
	}
	return '';
}

function list_nginx_cam_proxies() {
	let out = [];
	let files = lsdir(NGINX_PROXY_DIR) || [];
	for (let fn in files) {
		if (!match(fn, /\.conf$/) || fn == '00-placeholder.conf') continue;
		let body = readfile(NGINX_PROXY_DIR + '/' + fn) || '';
		let first = split(body, /\r?\n/)[0] || '';
		// Format: # CAM_PROXY|slug|mac|ip|port|scheme
		if (substr(first, 0, 12) == '# CAM_PROXY|') {
			let parts = split(substr(first, 12), '|');
			if (length(parts) >= 5) {
				push(out, {
					section: parts[0],
					mac_slug: parts[0],
					mac: parts[1] || '',
					path: '/proxy/' + parts[0] + '/',
					dest_ip: parts[2] || '',
					dest_port: int(parts[3] || '80'),
					scheme: parts[4] || 'http',
					mode: 'nginx'
				});
			}
		}
	}
	sort(out, (a, b) => (a.mac_slug < b.mac_slug ? -1 : 1));
	return out;
}

function close_cam_proxy_by_ip(ip) {
	if (!valid_camlan_ip(ip)) return 0;
	let closed = 0;
	for (let p in list_nginx_cam_proxies()) {
		if (p.dest_ip == ip && p.mac_slug && match(p.mac_slug, /^[0-9a-zA-Z_-]+$/)) {
			if (unlink(`${NGINX_PROXY_DIR}/${p.mac_slug}.conf`)) closed++;
		}
	}
	if (closed > 0) {
		run_cmd('/etc/init.d/nginx running && nginx -s reload || true');
	}
	return closed;
}

function build_nginx_proxy_conf(slug, mac, ip, cport) {
	let scheme = (cport == 443) ? 'https' : 'http';
	let hex = replace(slug, /-/g, '');
	let colon_mac = (length(hex) == 12)
		? (substr(hex, 0, 2) + ':' + substr(hex, 2, 2) + ':' + substr(hex, 4, 2) + ':' +
		   substr(hex, 6, 2) + ':' + substr(hex, 8, 2) + ':' + substr(hex, 10, 2))
		: '';
	let base = `/proxy/${slug}`;
	let shim = `<head><script>(function(){var P="${base}";function fix(u){return(typeof u==="string"&&u.charAt(0)==="/"&&u.indexOf("/proxy/")!==0&&u.indexOf("//")!==0)?P+u:u;}var _f=window.fetch;if(_f){window.fetch=function(r,i){if(typeof r==="string")r=fix(r);else if(r&&typeof r.url==="string"&&r.url.indexOf(location.origin+"/")===0&&r.url.indexOf(location.origin+"/proxy/")!==0){try{r=new Request(location.origin+P+r.url.slice(location.origin.length),r);}catch(e){}}return _f.call(this,r,i);};}var _o=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(m,u){arguments[1]=fix(u);return _o.apply(this,arguments);};})();</script>`;

	let conf = `# CAM_PROXY|${slug}|${mac}|${ip}|${cport}|${scheme}\n`;
	conf += `location = ${base} { return 301 ${base}/; }\n`;
	if (length(hex) == 12 && hex != slug) {
		conf += `location = /proxy/${hex} { return 301 ${base}/; }\n`;
		conf += `location ^~ /proxy/${hex}/ { rewrite ^/proxy/${hex}/(.*)$ ${base}/$1 permanent; }\n`;
	}
	if (colon_mac && colon_mac != slug) {
		conf += `location = /proxy/${colon_mac} { return 301 ${base}/; }\n`;
		conf += `location ^~ /proxy/${colon_mac}/ { rewrite ^/proxy/${colon_mac}/(.*)$ ${base}/$1 permanent; }\n`;
	}
	conf += `location ^~ ${base}/ {\n`;
	conf += `	proxy_pass ${scheme}://${ip}:${cport}/;\n`;
	if (scheme == 'https') conf += `	proxy_ssl_verify off;\n`;
	conf += `	proxy_http_version 1.1;\n`;
	conf += `	proxy_set_header Host ${ip}:${cport};\n`;
	conf += `	proxy_set_header Upgrade $http_upgrade;\n`;
	conf += `	proxy_set_header Connection $connection_upgrade;\n`;
	conf += `	proxy_set_header Accept-Encoding "";\n`;
	conf += `	proxy_buffering off;\n`;
	conf += `	proxy_read_timeout 120s;\n`;
	conf += `	proxy_redirect ~^https?://[^/]+(/.*)$ ${base}$1;\n`;
	conf += `	proxy_redirect / ${base}/;\n`;
	conf += `	sub_filter_once off;\n`;
	conf += `	sub_filter_types text/html text/css application/javascript text/javascript;\n`;
	conf += `	sub_filter '<head>' '${shim}';\n`;
	conf += `	sub_filter 'href="/' 'href="${base}/';\n`;
	conf += `	sub_filter 'src="/' 'src="${base}/';\n`;
	conf += `	sub_filter 'action="/' 'action="${base}/';\n`;
	conf += `	sub_filter "href='/" "href='${base}/";\n`;
	conf += `	sub_filter "src='/" "src='${base}/";\n`;
	conf += `	sub_filter "'/api/" "'${base}/api/";\n`;
	conf += `	sub_filter '"/api/' '"${base}/api/';\n`;
	conf += `}\n`;
	return conf;
}


/* TELEMETRY_HELPERS_START */
function read_diskstats_for_dev(dev_path) {
	if (!dev_path || substr(dev_path, 0, 5) != '/dev/') return null;
	let dname = substr(dev_path, 5);
	let ds = readfile('/proc/diskstats') || '';
	for (let ln in split(ds, /\r?\n/)) {
		let f = split(trim(ln), /[[:space:]]+/);
		if (length(f) >= 12 && f[2] == dname) {
			return {
				device: dname,
				reads: int(f[3] || '0'),
				read_bytes: int(f[5] || '0') * 512,
				writes: int(f[7] || '0'),
				write_bytes: int(f[9] || '0') * 512,
				io_in_progress: int(f[11] || '0')
			};
		}
	}
	return null;
}

function read_cpu_stat() {
	let st = readfile('/proc/stat') || '';
	let first = split(st, /\r?\n/)[0] || '';
	let f = split(trim(first), /[[:space:]]+/);
	let total = 0;
	let idle = 0;
	let iowait = 0;
	if (length(f) >= 6 && f[0] == 'cpu') {
		for (let i = 1; i < length(f); i++) total += int(f[i] || '0');
		idle = int(f[4] || '0') + int(f[5] || '0');
		iowait = int(f[5] || '0');
	}
	let max_temp = null;
	let zones = lsdir('/sys/class/thermal') || [];
	for (let z in zones) {
		if (substr(z, 0, 12) != 'thermal_zone') continue;
		let tv = trim(readfile(`/sys/class/thermal/${z}/temp`) || '');
		if (match(tv, /^[0-9]+$/)) {
			let c = int(tv) / 1000;
			if (c > 0 && c < 130 && (max_temp == null || c > max_temp)) max_temp = c;
		}
	}
	return { total: total, idle: idle, iowait: iowait, temp_c: max_temp };
}

function read_net_dev_counters() {
	let out = { camlan: { rx_bytes: 0, tx_bytes: 0 }, homelan: { rx_bytes: 0, tx_bytes: 0 } };
	let txt = readfile('/proc/net/dev') || '';
	for (let ln in split(txt, /\r?\n/)) {
		let colon = index(ln, ':');
		if (colon < 0) continue;
		let ifn = trim(substr(ln, 0, colon));
		if (ifn != 'br-camlan' && ifn != 'wan') continue;
		let f = split(trim(substr(ln, colon + 1)), /[[:space:]]+/);
		if (length(f) >= 10) {
			let entry = { rx_bytes: int(f[0] || '0'), tx_bytes: int(f[8] || '0') };
			if (ifn == 'br-camlan') out.camlan = entry;
			else out.homelan = entry;
		}
	}
	return out;
}

function read_proc_rss_kb(proc_name) {
	let r = run_cmd(`pidof ${proc_name}`);
	if (r.code != 0 || length(trim(r.output)) == 0) return 0;
	let total = 0;
	for (let p in split(trim(r.output), /[[:space:]]+/)) {
		let st = readfile(`/proc/${p}/status`) || '';
		let m = match(st, /VmRSS:[[:space:]]+([0-9]+)[[:space:]]+kB/);
		if (m) total += int(m[1]);
	}
	return total;
}
/* TELEMETRY_HELPERS_END */

/* FIRMWARE_OTA_HELPERS_START */
const FW_UPLOAD_TMP = '/tmp/nvr_cam_fw.upload';
const FW_JOB_LOCK   = '/tmp/nvr_fw_job.lock';
const FW_JOB_REQ    = '/tmp/nvr_fw_job_req.json';
const FW_JOB_STATE  = '/tmp/nvr_fw_job.json';
const FW_JOB_LOG    = '/tmp/nvr_fw_job.log';
const FW_WORKER_BIN = '/usr/libexec/cctv-nvr-ota-worker';

const SWANN_AB_MAX_BYTES     = 3473408;
const SWANN_LEGACY_MAX_BYTES = 2097152;
const THINGINO_ROOTFS_MAX    = 5898240;
const THINGINO_FULL_BYTES    = 8388608;
const THINGINO_DEFAULT_MODEL = 'cinnado_d1_t23n_sc2331_atbm6012bx';

function valid_fw_id(id) {
	return (type(id) == 'string' && match(id, /^[A-Za-z0-9_-]{1,48}$/) != null);
}

function get_fw_store_dir() {
	let cfg = get_mounts();
	let pool = cfg.pool || '/mnt/nvr';
	if (is_mounted(pool)) {
		let dir = pool + '/.fw_store';
		mkdir(dir, 0755);
		let st = stat(dir);
		if (st && st.type == 'directory') return dir;
	}
	let fb = '/tmp/nvr_fw_store';
	mkdir(fb, 0755);
	return fb;
}

function dir_free_mb(dir) {
	let r = run_cmd(`df -kP ${sh_quote(dir)}`);
	let lines = split(trim(r.output || ''), '\n');
	if (length(lines) < 2) return 0;
	let cols = split(trim(lines[1]), /[[:space:]]+/);
	let avail_kb = int(cols[3] || '0');
	return int(avail_kb / 1024);
}

function fw_read_catalog(store_dir) {
	let raw = readfile(store_dir + '/catalog.json');
	if (!raw || length(trim(raw)) == 0) return [];
	try {
		let arr = json(raw);
		if (type(arr) == 'array') return arr;
	} catch (e) {}
	return [];
}

function fw_write_catalog(store_dir, items) {
	let tmp = store_dir + '/catalog.json.tmp';
	let dst = store_dir + '/catalog.json';
	if (!writefile(tmp, sprintf('%.2J\n', items))) return false;
	chmod(tmp, 0644);
	return !!rename(tmp, dst);
}

function fw_copy_file_stream(src, dst, expected_size) {
	let fin = open(src, 'r');
	if (!fin) return false;
	let tmp = dst + '.tmp';
	let fout = open(tmp, 'w');
	if (!fout) {
		fin.close();
		return false;
	}
	let total = 0;
	let ok = true;
	while (true) {
		let chunk = fin.read(65536);
		if (chunk == null) { ok = false; break; }
		if (length(chunk) == 0) break;
		let w = fout.write(chunk);
		if (w == null || w != length(chunk)) { ok = false; break; }
		total += w;
	}
	fin.close();
	fout.close();
	if (!ok || total != expected_size) {
		unlink(tmp);
		return false;
	}
	chmod(tmp, 0644);
	if (!rename(tmp, dst)) {
		unlink(tmp);
		return false;
	}
	return true;
}

function fw_sanitize_str(s, max_len) {
	let raw = trim(sprintf('%s', s || ''));
	let out = '';
	let n = length(raw);
	if (n > max_len) n = max_len;
	for (let i = 0; i < n; i++) {
		let ch = substr(raw, i, 1);
		let c = ord(ch);
		out += (c < 32 || c == 127) ? ' ' : ch;
	}
	return trim(out);
}

function fw_inspect_image(file_path, filename, platform_hint, target_model_arg) {
	let lst = lstat(file_path);
	if (!lst || lst.type != 'file') {
		return { ok: false, error: 'Uploaded file missing or not a regular file.' };
	}
	let sz = lst.size || 0;
	if (sz < 96) {
		return { ok: false, error: `Uploaded file is too small (${sz} B, minimum 96 B).` };
	}
	if (sz > 16777216) {
		return { ok: false, error: `Uploaded file exceeds 16 MiB maximum (${sz} B).` };
	}
	let fh = open(file_path, 'r');
	if (!fh) {
		return { ok: false, error: 'Failed to open uploaded file for header inspection.' };
	}
	let hdr = fh.read(96);
	if (!hdr || length(hdr) < 96) {
		fh.close();
		return { ok: false, error: 'Failed to read 96-byte firmware header.' };
	}
	let magic0 = lc(hexenc(substr(hdr, 0, 4)));
	let hint = lc(trim(platform_hint || 'auto'));
	let clean_model = replace(trim(target_model_arg || ''), /[^A-Za-z0-9._-]/g, '');

	// 1. Thingino T23 full 8 MiB SPI NOR image
	if (magic0 == '06050403' && sz == THINGINO_FULL_BYTES) {
		let k_magic = '';
		let r_magic = '';
		if (fh.seek(0x50000, 0)) {
			let kb = fh.read(4);
			if (kb && length(kb) == 4) k_magic = lc(hexenc(kb));
		}
		if (fh.seek(0x1E0000, 0)) {
			let rb = fh.read(4);
			if (rb && length(rb) == 4) r_magic = lc(hexenc(rb));
		}
		fh.close();
		if (k_magic != '27051956' || r_magic != '68737173') {
			return {
				ok: false,
				error: `Invalid 8 MiB full flash layout (kernel@0x50000=0x${k_magic || 'none'}, rootfs@0x1E0000=0x${r_magic || 'none'}).`
			};
		}
		if (hint == 'swann-se3kpt') {
			return { ok: false, error: 'Detected 8 MiB Thingino T23 full SPI image, which does not match platform hint swann-se3kpt.' };
		}
		return {
			ok: true,
			platform: 'thingino-t23',
			mode: 'full',
			target_model: clean_model || THINGINO_DEFAULT_MODEL,
			size: sz,
			legacy_ok: false
		};
	}

	fh.close();

	// 2. SquashFS v4 Little-Endian image ('hsqs' = 68737173)
	if (magic0 == '68737173') {
		// Check high 32 bits of LE uint64 bytes_used at offset 44..47 are zero (files <= 16 MiB)
		let hi = ord(substr(hdr, 44, 1)) + ord(substr(hdr, 45, 1)) + ord(substr(hdr, 46, 1)) + ord(substr(hdr, 47, 1));
		let bytes_used = ord(substr(hdr, 40, 1)) +
			(ord(substr(hdr, 41, 1)) * 256) +
			(ord(substr(hdr, 42, 1)) * 65536) +
			(ord(substr(hdr, 43, 1)) * 16777216);
		if (hi != 0 || bytes_used < 96 || bytes_used > sz) {
			return {
				ok: false,
				error: `Corrupt SquashFS superblock (bytes_used=${bytes_used}, file_size=${sz}).`
			};
		}

		let fn_model_lc = lc((filename || '') + ' ' + clean_model);
		if (match(fn_model_lc, /wyze|bulbcam|t41nq|t41[^0-9]|ak3918|open-ak3918/)) {
			return {
				ok: false,
				error: 'Cross-platform brick guard: Wyze Bulb Cam (T41NQ) and AK3918 firmware images cannot be uploaded into the Swann SE3KPT / Thingino T23 OTA library. Flash them via their own camera Web UI or USB/SD flasher.'
			};
		}

		let is_thingino = (hint == 'thingino-t23') ||
			(hint == 'auto' && (sz > SWANN_AB_MAX_BYTES || match(lc(filename || ''), /thingino|cinnado|t23/) != null));

		if (is_thingino) {
			if (sz > THINGINO_ROOTFS_MAX) {
				return {
					ok: false,
					error: `Thingino T23 rootfs image too large (${sz} B > ${THINGINO_ROOTFS_MAX} B max).`
				};
			}
			return {
				ok: true,
				platform: 'thingino-t23',
				mode: 'rootfs',
				target_model: clean_model || THINGINO_DEFAULT_MODEL,
				size: sz,
				legacy_ok: false
			};
		}

		if (hint != 'auto' && hint != 'swann-se3kpt') {
			return { ok: false, error: `Unsupported platform_hint "${hint}".` };
		}
		if (sz > SWANN_AB_MAX_BYTES) {
			return {
				ok: false,
				error: `Swann SE3KPT SquashFS image too large (${sz} B > ${SWANN_AB_MAX_BYTES} B max).`
			};
		}
		return {
			ok: true,
			platform: 'swann-se3kpt',
			mode: 'squashfs',
			target_model: clean_model || 'SWIFI-SE3KPT',
			size: sz,
			legacy_ok: (sz <= SWANN_LEGACY_MAX_BYTES)
		};
	}

	return {
		ok: false,
		error: `Unrecognized firmware header magic 0x${magic0} (${sz} B). Expected SquashFS v4 LE (.sq/.squashfs) or 8 MiB Thingino full flash (.bin).`
	};
}

function is_fw_job_running() {
	let raw = readfile(FW_JOB_LOCK);
	if (!raw) return false;
	let pid = trim(raw);
	if (!match(pid, /^[0-9]+$/)) return false;
	let st = stat(`/proc/${pid}`);
	if (!st) return false;
	let cmd = readfile(`/proc/${pid}/cmdline`) || '';
	if (index(cmd, 'cctv-nvr-ota-worker') >= 0) return true;
	return false;
}

function read_fw_job_state() {
	let raw = readfile(FW_JOB_STATE);
	if (!raw || length(trim(raw)) == 0) return null;
	try {
		return json(raw);
	} catch (e) {}
	return null;
}

function read_fw_job_log_tail() {
	let raw = readfile(FW_JOB_LOG) || '';
	if (length(raw) == 0) return '';
	if (length(raw) > 16384) {
		raw = substr(raw, length(raw) - 16384);
		let nl = index(raw, '\n');
		if (nl >= 0) raw = substr(raw, nl + 1);
	}
	let lines = split(raw, '\n');
	if (length(lines) > 120) {
		lines = slice(lines, length(lines) - 120);
	}
	return join('\n', lines);
}

function fw_probe_swann_cam(cam) {
	let ai_r = cctv_sd_http('GET', cam.ip, '/api/adopt/info', '', '', '', 2000);
	if (ai_r.status == 401 && cam.pass) {
		ai_r = cctv_sd_http('GET', cam.ip, '/api/adopt/info', '', cam.user, cam.pass, 2000);
	}
	let ota_r = cctv_sd_http('GET', cam.ip, '/api/ota/status', '', cam.user, cam.pass, 2500);
	let ai = (ai_r.status == 200 && ai_r.json) ? ai_r.json : null;
	let ota = (ota_r.status == 200 && ota_r.json) ? ota_r.json : null;
	let online = !!(ai || ota);
	let plat = resolve_adopt_platform(ai, ota, cam);
	let is_swann = (plat == 'swann-se3kpt');
	let running_slot = (is_swann && ota && ota.running_slot) ? sprintf('%s', ota.running_slot) : '';
	let slot_ver = (is_swann && ota && running_slot == 'b') ? (ota.ver_b || '') : ((is_swann && ota && running_slot == 'a') ? (ota.ver_a || '') : '');
	let slot_sha = (is_swann && ota && running_slot == 'b') ? (ota.sha_b || '') : ((is_swann && ota && running_slot == 'a') ? (ota.sha_a || '') : '');
	let cur_ver = (ota && ota.fw_version) || (ai && ai.fw_version) || slot_ver || (ai && ai.firmware) || '';
	let cur_sha = (ota && ota.fw_sha256) || (ai && ai.fw_sha256) || slot_sha || '';
	let ab_mode = is_swann && !!(ota && ota.ab_mode);
	let ota_mode = !is_swann
		? (online ? 'unsupported_platform' : 'offline')
		: (ota ? (ota.ota_mode || (ab_mode ? 'ab_slots' : 'legacy_mtd3_unavailable')) : (online ? 'unknown' : 'offline'));
	let max_b = (ota && ota.max_ota_bytes != null) ? int(ota.max_ota_bytes) : (ab_mode ? SWANN_AB_MAX_BYTES : SWANN_LEGACY_MAX_BYTES);
	let default_model = is_swann ? 'SWIFI-SE3KPT' : ((plat == 'wyze-bulbcam-t41nq') ? 'WYZE-BULBCAM-T41NQ' : ((plat == 'open-ak3918') ? 'OPEN-AK3918' : 'Unknown'));

	return {
		section: cam.section,
		name: cam.name,
		ip: cam.ip,
		enabled: cam.enabled,
		cam_type: cam.cam_type || 'cctv_sd',
		platform: plat,
		model: (ai && ai.model) || (ota && ota.model) || cam.cam_model || default_model,
		model_name: (ai && ai.model) || cam.cam_model || (is_swann ? 'Swann SWIFI-SE3KPT' : default_model),
		current_version: sprintf('%s', cur_ver),
		current_sha256: lc(sprintf('%s', cur_sha)),
		ota_mode: ota_mode,
		ota_supported: (is_swann && (ota_mode == 'ab_slots' || ota_mode == 'legacy_mtd3')),
		ab_mode: ab_mode,
		running_slot: running_slot,
		active_slot: (is_swann && ota && ota.active_slot) ? sprintf('%s', ota.active_slot) : '',
		try_slot: (is_swann && ota && ota.try_slot) ? sprintf('%s', ota.try_slot) : '',
		try_left: (is_swann && ota && ota.try_left != null) ? int(ota.try_left) : 0,
		max_ota_bytes: max_b,
		online: online,
		managed: cam.managed,
		webui_locked: cam.webui_locked,
		http_status: ota_r.status || ai_r.status || 0,
		error: online
			? (!is_swann ? `NVR OTA disabled for ${plat} (use camera local/USB/SD updater)` : ((ota_r.status != 200 && ota_r.status != 0) ? `OTA status HTTP ${ota_r.status}` : ''))
			: 'Camera unreachable'
	};
}

function fw_probe_thingino_cam(cam) {
	let r = thingino_http('GET', cam.ip, '/x/json-ota.cgi', '', '', cam.api_key, cam.user, cam.pass, 3000, cam.port);
	let j = (r.status == 200 && r.json && r.json.ok !== false) ? r.json : null;
	let online = !!j;
	let det_model = (j && j.model) || cam.cam_model || '';
	let det_plat = lc(trim((j && j.platform) || cam.cam_platform || ''));
	if (!det_plat) {
		if (match(lc(det_model), /wyze|bulbcam|t41/)) det_plat = 'wyze-bulbcam-t41nq';
		else if (match(lc(det_model), /ak3918/)) det_plat = 'open-ak3918';
		else if (match(lc(det_model), /se3kpt|swann/)) det_plat = 'swann-se3kpt';
		else det_plat = 'thingino-t23';
	}
	let is_t23 = (det_plat == 'thingino-t23');
	return {
		section: cam.section,
		name: cam.name,
		ip: cam.ip,
		enabled: cam.enabled,
		cam_type: 'thingino',
		platform: det_plat,
		model: det_model || (is_t23 ? THINGINO_DEFAULT_MODEL : det_plat),
		model_name: (j && j.model_name) || det_model || (is_t23 ? 'Thingino T23' : det_plat),
		current_version: (j && (j.fw_version || j.firmware)) ? sprintf('%s', j.fw_version || j.firmware) : '',
		current_sha256: (j && j.fw_sha256) ? lc(sprintf('%s', j.fw_sha256)) : '',
		ota_mode: is_t23 ? 'sysupgrade' : 'unsupported_platform',
		ota_supported: is_t23 ? (online ? (j.ota_supported !== false) : true) : false,
		ota_modes: (j && type(j.ota_modes) == 'array') ? j.ota_modes : ['rootfs', 'full'],
		flash_bytes: (j && j.flash_bytes != null) ? int(j.flash_bytes) : THINGINO_FULL_BYTES,
		rootfs_bytes: (j && j.rootfs_bytes != null) ? int(j.rootfs_bytes) : THINGINO_ROOTFS_MAX,
		free_tmp_bytes: (j && j.free_tmp_bytes != null) ? int(j.free_tmp_bytes) : 0,
		busy: !!(j && j.busy),
		online: online,
		http_status: r.status || 0,
		error: online
			? (!is_t23 ? `NVR Thingino T23 OTA blocked for ${det_plat}` : '')
			: ((r.status == 401 || r.status == 403) ? `Authentication failed (HTTP ${r.status})` : (r.status ? `HTTP ${r.status}` : 'Camera unreachable'))
	};
}
/* FIRMWARE_OTA_HELPERS_END */

function utc_date_str(ts) {
	let tm = gmtime(ts);
	return sprintf('%04d-%02d-%02d', tm.year, tm.mon, tm.mday);
}

function utc_iso_str(ts) {
	let tm = gmtime(ts);
	return sprintf('%04d-%02d-%02dT%02d:%02d:%02dZ', tm.year, tm.mon, tm.mday, tm.hour, tm.min, tm.sec);
}

function resolve_events_dir(cfg) {
	let cands = [cfg.pool, cfg.ssd, cfg.hdd];
	for (let m in cands) {
		if (!m || !stat(m)) continue;
		let r = run_cmd(`mountpoint -q ${sh_quote(m)} && echo 1`);
		if (trim(r.output || '') == '1') return m + '/events';
	}
	return '/tmp/nvr_events';
}

function list_event_dates(edir) {
	let out = [];
	let entries = lsdir(edir);
	if (!entries) return out;
	for (let fn in entries) {
		let m = match(fn, /^([0-9]{4}-[0-9]{2}-[0-9]{2})\.jsonl$/);
		if (m) push(out, m[1]);
	}
	sort(out, (a, b) => (a < b ? 1 : -1));
	return out;
}

function read_events_day(edir, date_str, cam_filter, type_filter, lim) {
	let out = [];
	if (!date_str || !match(date_str, /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/)) return out;
	let raw = readfile(`${edir}/${date_str}.jsonl`);
	if (!raw) return out;
	let lines = split(raw, '\n');
	for (let i = length(lines) - 1; i >= 0; i--) {
		let ln = trim(lines[i] || '');
		if (!ln) continue;
		let ev = null;
		try { ev = json(ln); } catch (e) {}
		if (type(ev) != 'object' || !ev.camera) continue;
		if (cam_filter && ev.camera != cam_filter) continue;
		if (type_filter && lc(ev.type || '') != type_filter) continue;
		push(out, ev);
		if (length(out) >= lim) break;
	}
	return out;
}

const methods = {
	status: {
		call: function() {
			let cfg = get_mounts();
			let pid_r = run_cmd('pidof mediamtx');
			let pid = trim(pid_r.output);
			let running = (pid_r.code == 0 && length(pid) > 0);
			let rss_kb = 0;
			if (running) {
				let first_pid = split(pid, /\s+/)[0];
				let st_txt = readfile(`/proc/${first_pid}/status`) || '';
				let m = match(st_txt, /VmRSS:\s+(\d+)\s+kB/);
				if (m) rss_kb = int(m[1]);
			}

			let enabled = !!stat('/etc/rc.d/S95mediamtx');

			// Map managed camera metadata & recording flag from UCI (never exposing cam_pass)
			let u = cursor();
			let nvr_all = u.get_all('cctv_nvr') || {};
			let managed_by_name = {};
			let record_by_name = {};
			let has_ext_storage = (is_mounted(cfg.pool) || is_mounted(cfg.ssd) || is_mounted(cfg.hdd));
			for (let sname, sec in nvr_all) {
				if (sec['.type'] != 'camera') continue;
				let cname = sec.name || sname;
				if (sec.record == '1' && sec.enabled == '1' && has_ext_storage) {
					record_by_name[cname] = true;
				}
				if (sec.cam_type == 'cctv_sd' || sec.cam_managed == '1') {
					let caps = build_cam_capabilities(sec, null);
					managed_by_name[cname] = {
						section: sname,
						cam_type: sec.cam_type || 'cctv_sd',
						cam_ip: sec.cam_ip || '',
						platform: caps.platform,
						model: caps.model,
						capabilities: caps,
						managed: (sec.cam_managed == '1'),
						webui_locked: (sec.cam_webui_locked == '1')
					};
				}
			}
			u.unload();

			let paths = [];
			if (running) {
				let api_r = run_cmd(`uclient-fetch -qO- -T 2 http://127.0.0.1:${cfg.api_port}/v3/paths/list`);
				if (api_r.code == 0 && length(api_r.output) > 0) {
					try {
						let j = json(api_r.output);
						if (j && type(j.items) == 'array') {
							for (let it in j.items) {
								let pname = it.name || '';
								let mg = managed_by_name[pname] || null;
								push(paths, {
									name: pname,
									ready: !!it.ready,
									tracks: it.tracks || [],
									bytesReceived: it.bytesReceived || 0,
									bytesSent: it.bytesSent || 0,
									readers: type(it.readers) == 'array' ? length(it.readers) : 0,
									record: !!((it.conf && it.conf.record) || record_by_name[pname]),
									managed_info: mg
								});
							}
						}
					} catch (e) {}
				}
			}

			let meminfo = readfile('/proc/meminfo') || '';
			let mt = match(meminfo, /MemTotal:\s+(\d+)/);
			let ma = match(meminfo, /MemAvailable:\s+(\d+)/);
			let loadavg = trim(readfile('/proc/loadavg') || '');

			let st_pool = df_info(cfg.pool);
			let st_ssd = df_info(cfg.ssd);
			let st_hdd = df_info(cfg.hdd);
			let up_raw = trim(readfile('/proc/uptime') || '');
			let uptime_s = int(split(up_raw, /[[:space:]]+/)[0] || '0');
			let clk = clock();
			let ts_ms = (clk[0] * 1000) + int((clk[1] || 0) / 1000000);

			// Physical camera grouping summary (cam1 + cam1_sub = 1 physical camera!)
			let p_by_name = {};
			let active_viewers = 0;
			let streams_online = 0;
			let streams_recording = 0;
			for (let it in paths) {
				p_by_name[it.name] = it;
				active_viewers += (it.readers || 0);
				if (it.ready) streams_online++;
				if (it.record) streams_recording++;
			}
			let cams_total = 0;
			let cams_online = 0;
			let cams_recording = 0;
			for (let it in paths) {
				if (match(it.name, /_sub$/)) {
					let base = replace(it.name, /_sub$/, '');
					if (p_by_name[base]) continue;
				}
				let sub = p_by_name[it.name + '_sub'];
				cams_total++;
				if (it.ready || (sub && sub.ready)) cams_online++;
				if (it.record || (sub && sub.record)) cams_recording++;
			}

			return {
				running: running,
				enabled: enabled,
				pid: pid,
				rss_kb: rss_kb,
				nginx_rss_kb: read_proc_rss_kb('nginx'),
				ports: {
					rtsp: cfg.rtsp_port,
					rtmp: cfg.rtmp_port,
					hls: cfg.hls_port,
					webrtc: cfg.webrtc_port,
					srt: cfg.srt_port,
					playback: cfg.playback_port
				},
				network: {
					home_lan_ips: get_iface_ipv4s('wan'),
					camlan_ips: get_iface_ipv4s('br-camlan')
				},
				paths: paths,
				system: {
					mem_total_kb: mt ? int(mt[1]) : 0,
					mem_avail_kb: ma ? int(ma[1]) : 0,
					loadavg: loadavg,
					uptime_s: uptime_s
				},
				storage: {
					pool: st_pool,
					ssd: st_ssd,
					hdd: st_hdd
				},
				telemetry: {
					timestamp_ms: ts_ms,
					cpu: read_cpu_stat(),
					disks: {
						ssd: st_ssd.mounted ? read_diskstats_for_dev(st_ssd.device) : null,
						hdd: st_hdd.mounted ? read_diskstats_for_dev(st_hdd.device) : null
					},
					net: read_net_dev_counters(),
					summary: {
						cameras_total: cams_total,
						cameras_online: cams_online,
						cameras_recording: cams_recording,
						streams_total: length(paths),
						streams_online: streams_online,
						streams_recording: streams_recording,
						active_viewers: active_viewers
					}
				}
			};
		}
	},

	service_action: {
		args: { action: 'string' },
		call: function(req) {
			let act = req.args.action;
			if (act == 'start') return run_cmd('/etc/init.d/nvr-mergerfs start; /etc/init.d/mediamtx start');
			if (act == 'stop') return run_cmd('/etc/init.d/mediamtx stop');
			if (act == 'restart') return run_cmd('/etc/init.d/mediamtx stop; /etc/init.d/nvr-mergerfs restart; /etc/init.d/mediamtx start');
			if (act == 'pool_mount') return run_cmd('/etc/init.d/nvr-mergerfs restart && /etc/init.d/mediamtx restart');
			if (act == 'pool_umount') return run_cmd('/etc/init.d/mediamtx stop; /etc/init.d/nvr-mergerfs stop');
			if (act == 'run_tier') return run_cmd('FORCE=1 /usr/sbin/nvr-tier-mover.sh');
			if (act == 'run_prune') return run_cmd('/usr/sbin/nvr-prune-hdd.sh');
			if (act == 'rescan_disks') return run_cmd('for h in /sys/class/scsi_host/host*/scan; do echo "- - -" > "$h" 2>/dev/null || true; done; for d in /sys/block/sd*/device/rescan; do echo 1 > "$d" 2>/dev/null || true; done; sleep 1; echo "Rescanned eSATA & USB SCSI buses."');
			return { code: 1, output: 'Unknown action: ' + sprintf('%s', act) };
		}
	},

	list_camlan_clients: {
		call: function() {
			run_cmd('/usr/sbin/cctv-onboard-reaper.sh');
			let cfg = get_mounts();
			let by_ip = {};

			let lease_txt = readfile('/tmp/dhcp.leases') || '';
			for (let line in split(trim(lease_txt), '\n')) {
				if (!line) continue;
				let cols = split(line, /\s+/);
				if (length(cols) < 4) continue;
				let ip = cols[2];
				if (!valid_camlan_ip(ip)) continue;
				by_ip[ip] = {
					ip: ip,
					mac: lc(cols[1]),
					hostname: (cols[3] && cols[3] != '*') ? cols[3] : '',
					source: 'DHCP',
					state: 'LEASED',
					static_lease: false,
					static_name: ''
				};
			}

			let neigh = run_cmd('ip -4 neigh show dev br-camlan');
			if (neigh.code == 0) {
				for (let line in split(trim(neigh.output), '\n')) {
					if (!line) continue;
					let cols = split(line, /\s+/);
					let ip = cols[0] || '';
					if (!valid_camlan_ip(ip)) continue;
					let mac = '';
					let state = cols[length(cols) - 1] || '';
					for (let k = 1; k < length(cols) - 1; k++) {
						if (cols[k] == 'lladdr') {
							mac = lc(cols[k + 1] || '');
							break;
						}
					}
					if (state == 'FAILED' && !by_ip[ip]) continue;
					if (!by_ip[ip]) {
						by_ip[ip] = {
							ip: ip,
							mac: mac,
							hostname: '',
							source: 'ARP (Static IP)',
							state: state,
							static_lease: false,
							static_name: ''
						};
					} else {
						if (mac && !by_ip[ip].mac) by_ip[ip].mac = mac;
						if (state) by_ip[ip].state = state;
					}
				}
			}

			let u = cursor();
			let static_macs = {};
			let dhcp_all = u.get_all('dhcp') || {};
			for (let sname, sec in dhcp_all) {
				if (sec['.type'] != 'host') continue;
				if (substr(sname, 0, 14) == 'cctv_onboard_h') continue;
				let ip = sec.ip || '';
				let mac = lc(type(sec.mac) == 'array' ? (sec.mac[0] || '') : (sec.mac || ''));
				if (mac) static_macs[mac] = true;
				if (!valid_camlan_ip(ip)) continue;
				if (!by_ip[ip]) {
					by_ip[ip] = {
						ip: ip,
						mac: mac,
						hostname: sec.name || '',
						source: 'Static Reservation',
						state: 'OFFLINE',
						static_lease: true,
						static_name: sec.name || ''
					};
				} else {
					by_ip[ip].static_lease = true;
					by_ip[ip].static_name = sec.name || '';
					if (!by_ip[ip].hostname && sec.name) by_ip[ip].hostname = sec.name;
					if (!by_ip[ip].mac && mac) by_ip[ip].mac = mac;
				}
			}

			let fw_all = u.get_all('firewall') || {};
			let proxies = list_nginx_cam_proxies();
			let camlan_forward_ok = true;
			let camlan_zone_found = false;
			for (let sname, sec in fw_all) {
				if (sec['.type'] == 'zone' && sec.name == 'camlan') {
					camlan_zone_found = true;
					if (sec.forward == 'ACCEPT') camlan_forward_ok = false;
				}
				if (sec['.type'] == 'forwarding' && sec.src == 'camlan') {
					camlan_forward_ok = false;
				}
				if (sec['.type'] == 'rule' && substr(sname, 0, 13) == 'cctv_onboard_' && sec.dest == 'lan' && sec.target == 'ACCEPT' && sec.enabled != '0') {
					camlan_forward_ok = false;
				}
				if (sec['.type'] == 'redirect' && substr(sname, 0, 14) == 'cctv_camproxy_') {
					push(proxies, {
						section: sname,
						name: sec.name || sname,
						ext_port: int(sec.src_dport || '0'),
						dest_ip: sec.dest_ip || '',
						dest_port: int(sec.dest_port || '80')
					});
				}
			}

			let nvr_all = u.get_all('cctv_nvr') || {};
			let cams = [];
			for (let sname, sec in nvr_all) {
				if (sec['.type'] != 'camera') continue;
				let caps = build_cam_capabilities(sec, null);
				let safe_src = replace(sec.source || '', /(rtsps?:\/\/[^\/@:'"\s]+):[^@'"\s]+@/g, '$1:****@');
				push(cams, {
					section: sname,
					name: sec.name || sname,
					source: safe_src,
					enabled: (sec.enabled == '1'),
					record: (sec.record == '1'),
					cam_type: sec.cam_type || '',
					cam_ip: sec.cam_ip || '',
					cam_platform: caps.platform,
					cam_model: caps.model,
					capabilities: caps,
					managed: (sec.cam_managed == '1'),
					webui_locked: (sec.cam_webui_locked == '1')
				});
			}

			let wl_all = u.get_all('wireless') || {};
			let wifi = { exists: false, enabled: false, ssid: 'CCTV-CamNet', key: '', channel: 'auto', network: 'camlan', device: 'radio0', iface_sec: '' };
			for (let sname, sec in wl_all) {
				if (sec['.type'] == 'wifi-iface') {
					let dev = sec.device || 'radio0';
					let dev_sec = wl_all[dev] || {};
					wifi = {
						exists: true,
						iface_sec: sname,
						device: dev,
						enabled: (sec.disabled != '1' && dev_sec.disabled != '1'),
						ssid: sec.ssid || 'CCTV-CamNet',
						key: sec.key || '',
						channel: dev_sec.channel || 'auto',
						network: sec.network || ''
					};
					break;
				}
			}
			u.unload();

			let onboarding = [];
			let ob_entries = lsdir('/tmp/cctv_onboard') || [];
			let now = time();
			for (let fn in ob_entries) {
				if (!match(fn, /\.meta$/)) continue;
				let txt = trim(readfile('/tmp/cctv_onboard/' + fn) || '');
				let parts = split(txt, '|');
				if (length(parts) >= 3) {
					let exp = int(parts[2] || '0');
					if (exp > now) {
						push(onboarding, {
							ip: parts[0],
							mac: parts[1] || '',
							expires_at: exp,
							remaining_sec: exp - now
						});
					}
				}
			}

			let new_devices = [];
			let new_entries = lsdir('/tmp/camlan_new') || [];
			for (let fn in new_entries) {
				if (!match(fn, /\.txt$/)) continue;
				let txt = trim(readfile('/tmp/camlan_new/' + fn) || '');
				let parts = split(txt, '|');
				if (length(parts) < 2) continue;
				let mac = lc(parts[0]);
				let ip = parts[1];
				let hname = parts[2] || '';
				let seen = int(parts[3] || '0');
				let already = !!static_macs[mac];
				if (!already) {
					for (let cm in cams) {
						if (cm.enabled && source_has_ip(cm.source, ip)) { already = true; break; }
					}
				}
				if (!already && valid_camlan_ip(ip)) {
					push(new_devices, { mac: mac, ip: ip, hostname: hname, seen_at: seen });
				}
			}

			let clients = [];
			for (let ip, c in by_ip) {
				let matched_cams = [];
				let managed_section = '';
				let webui_locked = false;
				let cam_type = '';
				let cam_platform = '';
				let cam_model = '';
				let capabilities = null;
				for (let cm in cams) {
					if (source_has_ip(cm.source, ip) || cm.cam_ip == ip) {
						push(matched_cams, cm.name);
						if (!managed_section && cm.managed) {
							managed_section = cm.section;
							webui_locked = !!cm.webui_locked;
							cam_type = cm.cam_type || 'cctv_sd';
							cam_platform = cm.cam_platform || '';
							cam_model = cm.cam_model || '';
							capabilities = cm.capabilities || null;
						}
					}
				}
				c.cameras = matched_cams;
				c.managed_section = managed_section;
				c.webui_locked = webui_locked;
				c.cam_type = cam_type;
				c.cam_platform = cam_platform;
				c.cam_model = cam_model;
				c.capabilities = capabilities;
				push(clients, c);
			}
			sort(clients, (a, b) => (a.ip < b.ip ? -1 : (a.ip > b.ip ? 1 : 0)));

			return {
				home_lan_ips: get_iface_ipv4s('wan'),
				camlan_ips: get_iface_ipv4s('br-camlan'),
				isolated: (camlan_zone_found && camlan_forward_ok),
				rtsp_port: cfg.rtsp_port,
				webrtc_port: cfg.webrtc_port,
				wifi: wifi,
				clients: clients,
				proxies: proxies,
				cameras: cams,
				new_devices: new_devices,
				onboarding: onboarding
			};
		}
	},

	cctv_sd_detect: {
		args: { ip: 'string' },
		call: function(req) {
			let ip = trim(req.args.ip || '');
			if (!valid_camlan_ip(ip)) return { code: 1, detected: false, output: 'Invalid Camera LAN IP.' };
			let d = detect_cctv_sd_camera(ip);
			d.code = 0;
			return d;
		}
	},

	cctv_sd_adopt: {
		args: {
			name: 'string',
			ip: 'string',
			mac: 'string',
			static_ip: 'string',
			cur_user: 'string',
			cur_pass: 'string',
			lock_webui: true,
			record: true,
			storage: 'string'
		},
		call: function(req) {
			let cfg = get_mounts();
			let name = replace(trim(req.args.name || ''), /[^A-Za-z0-9_-]/g, '');
			let ip = trim(req.args.ip || '');
			let mac = lc(trim(req.args.mac || ''));
			let static_ip = trim(req.args.static_ip || '');
			let cur_user = trim(req.args.cur_user || 'admin');
			let cur_pass = req.args.cur_pass || '';
			let lock_webui = (req.args.lock_webui !== false);
			let rec = req.args.record ? '1' : '0';
			let storage = req.args.storage || 'pool';

			let sec_id = normalize_uci_sec(name, 28);
			if (length(name) == 0 || length(name) > 28 || !sec_id) {
				return { code: 1, output: 'Camera name must be 1-28 alphanumeric/underscore/dash characters (and not main, events, or remote).' };
			}
			if (!valid_camlan_ip(ip)) {
				return { code: 1, output: 'Camera IP must be inside isolated Camera LAN (10.10.20.2 - 10.10.20.254).' };
			}
			if (storage != 'pool' && storage != 'ssd' && storage != 'hdd') storage = 'pool';

			// Home LAN display address shown on the camera's locked "Adopted" splash page
			let home_ips = get_iface_ipv4s('wan');
			let nvr_host = 'CCTV-NVR';
			for (let hip in home_ips) {
				let bare = replace(hip, /\/\d+$/, '');
				if (bare != '192.168.199.1') { nvr_host = bare; break; }
			}
			let tz = trim(readfile('/etc/TZ') || 'UTC0');
			let mgmt_user = lock_webui ? 'admin' : (cur_user || 'admin');
			let mgmt_pass = substr(hexenc(rand_bytes(16)), 0, 24);

			// Always pre-detect camera capabilities & RTSP paths (/ch0+/ch1 vs /live/HD+/live/profile.0)
			let pre_det = detect_cctv_sd_camera(ip);
			let adopt_info = (pre_det.detected && pre_det.info) ? pre_det.info : null;
			let webui_locked = false;
			let adopt_note = '';
			let hd_path = (adopt_info && adopt_info.rtsp_hd && match(adopt_info.rtsp_hd, /^\//)) ? adopt_info.rtsp_hd : '/live/HD';
			let sd_path = (adopt_info && adopt_info.rtsp_sd && match(adopt_info.rtsp_sd, /^\//)) ? adopt_info.rtsp_sd : '/live/profile.0';
			let rotated_creds = false;

			if (lock_webui) {
				let form = form_encode_obj({
					nvr_host: nvr_host,
					nvr_ip: '10.10.20.1',
					admin_user: 'admin',
					admin_pass: mgmt_pass,
					name: name,
					ntp: '10.10.20.1',
					tz: tz,
					disable_mediad: '1'
				});
				let r = cctv_sd_http('POST', ip, '/api/adopt', form, cur_user, cur_pass, 10000);
				if (r.status == 200) {
					webui_locked = true;
					rotated_creds = true;
					adopt_note = `Camera Web UI disabled & locked to NVR (${nvr_host}).`;
					if (r.json) {
						if (r.json.streams) {
							if (r.json.streams.hd && match(r.json.streams.hd, /^\//)) hd_path = r.json.streams.hd;
							if (r.json.streams.sd && match(r.json.streams.sd, /^\//)) sd_path = r.json.streams.sd;
						}
						if (!adopt_info) adopt_info = {};
						if (r.json.platform) adopt_info.platform = r.json.platform;
						if (r.json.model) adopt_info.model = r.json.model;
						if (r.json.capabilities) adopt_info.capabilities = r.json.capabilities;
					}
					close_cam_proxy_by_ip(ip);
				} else if (r.status == 409) {
					return {
						code: 1,
						output: 'This camera is already adopted by another NVR (HTTP 409). Hold its physical Reset button to factory-reset and release it.'
					};
				} else if (r.status == 401) {
					return {
						code: 1,
						output: 'Authentication failed (HTTP 401). Enter the camera\'s current password to adopt it.'
					};
				} else if (r.status == 404) {
					// Graceful fallback for legacy cctv-sd v0.8/v0.9 before /api/adopt patch is installed
					let cform = form_encode_obj({
						name: name,
						ntp: '10.10.20.1',
						tz: tz,
						admin_user: 'admin',
						admin_pass: mgmt_pass
					});
					let rc = cctv_sd_http('POST', ip, '/api/config', cform, cur_user, cur_pass, 10000);
					if (rc.status == 401) {
						return { code: 1, output: 'Camera requires its current password (HTTP 401).' };
					} else if (rc.status != 200) {
						return { code: 1, output: `Camera did not accept /api/config (HTTP ${rc.status}): ${rc.body}` };
					}
					webui_locked = false;
					rotated_creds = true;
					adopt_note = 'Adopted into NVR (camera firmware does not have /api/adopt yet — once upgraded, click "Lock Camera WebUI" in Manage Camera).';
				} else {
					return { code: 1, output: `Could not reach camera /api/adopt (HTTP ${r.status}): ${r.body || 'timeout'}` };
				}
			} else {
				// Adopt into NVR management without locking local WebUI
				mgmt_pass = cur_pass;
				adopt_note = 'Adopted into NVR without locking camera Web UI.';
			}

			// Pin permanent static DHCP lease on camlan if MAC provided
			if (mac && static_ip && match(mac, /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/) && valid_camlan_ip(static_ip)) {
				let hsec = 'camhost_' + replace(mac, /:/g, '');
				run_cmd(`uci set dhcp.${hsec}=host`);
				run_cmd(`uci set dhcp.${hsec}.name=${sh_quote(name)}`);
				run_cmd(`uci set dhcp.${hsec}.mac=${sh_quote(mac)}`);
				run_cmd(`uci set dhcp.${hsec}.ip=${sh_quote(static_ip)}`);
				run_cmd(`uci set dhcp.${hsec}.dns='0'`);
				run_cmd('uci commit dhcp');
				run_cmd('/etc/init.d/dnsmasq reload');
				unlink('/tmp/camlan_new/' + replace(mac, /:/g, '') + '.txt');
				if (static_ip != ip) {
					adopt_note += ` Static lease pinned to ${static_ip} (active on ${ip} until camera renews DHCP).`;
				}
			} else if (mac && match(mac, /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/)) {
				unlink('/tmp/camlan_new/' + replace(mac, /:/g, '') + '.txt');
			}

			let cam_plat = resolve_adopt_platform(adopt_info, null, null);
			let caps = build_cam_capabilities(null, adopt_info);
			let cam_model = fw_sanitize_str((adopt_info && adopt_info.model) || '', 96);

			// Configure MediaMTX main HD + sub SD with NVR-managed creds (never bare user@)
			let main_src = sanitize_rtsp_source(inject_rtsp_creds(`rtsp://${ip}:554${hd_path}`, mgmt_user, mgmt_pass));
			let sub_src = sanitize_rtsp_source(inject_rtsp_creds(`rtsp://${ip}:554${sd_path}`, mgmt_user, mgmt_pass));
			let sub_sec = sec_id + '_sub';
			let sub_name = name + '_sub';

			run_cmd(`uci set cctv_nvr.${sec_id}=camera`);
			run_cmd(`uci set cctv_nvr.${sec_id}.enabled='1'`);
			run_cmd(`uci set cctv_nvr.${sec_id}.name=${sh_quote(name)}`);
			run_cmd(`uci set cctv_nvr.${sec_id}.source=${sh_quote(main_src)}`);
			run_cmd(`uci set cctv_nvr.${sec_id}.transport='tcp'`);
			if (rec == '1') {
				let _b = replace(lc(name), /[_-]sub$/, '');
				let _u = cursor();
				let _all = _u.get_all('cctv_nvr') || {};
				for (let _sn, _sc in _all) {
					if (_sc['.type'] != 'camera' || _sn == sec_id) continue;
					if (!match(_sn, /^[A-Za-z0-9_]+$/)) continue;
					let _cn = _sc.name || _sn;
					if (replace(lc(_cn), /[_-]sub$/, '') == _b && _sc.record == '1') run_cmd(`uci set cctv_nvr.${_sn}.record='0'`);
				}
				_u.unload();
			}
			run_cmd(`uci set cctv_nvr.${sec_id}.record=${sh_quote(rec)}`);
			run_cmd(`uci set cctv_nvr.${sec_id}.storage=${sh_quote(storage)}`);
			run_cmd(`uci set cctv_nvr.${sec_id}.segment='10m'`);
			run_cmd(`uci set cctv_nvr.${sec_id}.delete_after='0s'`);
			run_cmd(`uci set cctv_nvr.${sec_id}.cam_type='cctv_sd'`);
			run_cmd(`uci set cctv_nvr.${sec_id}.cam_ip=${sh_quote(ip)}`);
			run_cmd(`uci set cctv_nvr.${sec_id}.cam_user=${sh_quote(mgmt_user)}`);
			run_cmd(`uci set cctv_nvr.${sec_id}.cam_pass=${sh_quote(mgmt_pass)}`);
			run_cmd(`uci set cctv_nvr.${sec_id}.cam_managed='1'`);
			run_cmd(`uci set cctv_nvr.${sec_id}.cam_webui_locked=${webui_locked ? "'1'" : "'0'"}`);
			if (cam_plat && cam_plat != 'unknown') run_cmd(`uci set cctv_nvr.${sec_id}.cam_platform=${sh_quote(cam_plat)}`);
			else run_cmd(`uci -q delete cctv_nvr.${sec_id}.cam_platform`);
			if (cam_model) run_cmd(`uci set cctv_nvr.${sec_id}.cam_model=${sh_quote(cam_model)}`);
			run_cmd(`uci set cctv_nvr.${sec_id}.cam_ptz=${caps.ptz ? "'1'" : "'0'"}`);
			run_cmd(`uci set cctv_nvr.${sec_id}.cam_floodlight=${caps.floodlight ? "'1'" : "'0'"}`);
			run_cmd(`uci set cctv_nvr.${sec_id}.cam_talk_ws=${caps.talk_ws ? "'1'" : "'0'"}`);

			run_cmd(`uci set cctv_nvr.${sub_sec}=camera`);
			run_cmd(`uci set cctv_nvr.${sub_sec}.enabled='1'`);
			run_cmd(`uci set cctv_nvr.${sub_sec}.name=${sh_quote(sub_name)}`);
			run_cmd(`uci set cctv_nvr.${sub_sec}.source=${sh_quote(sub_src)}`);
			run_cmd(`uci set cctv_nvr.${sub_sec}.transport='tcp'`);
			run_cmd(`uci set cctv_nvr.${sub_sec}.record='0'`);
			run_cmd(`uci set cctv_nvr.${sub_sec}.storage=${sh_quote(storage)}`);
			run_cmd(`uci set cctv_nvr.${sub_sec}.segment='10m'`);
			run_cmd(`uci set cctv_nvr.${sub_sec}.delete_after='0s'`);

			commit_cctv_nvr();
			if (rotated_creds) {
				// Allow camera RTSP/HTTP daemons to finish applying rotated credentials before MediaMTX reconnects
				sleep(1500);
				for (let tri = 0; tri < 3; tri++) {
					if (rtsp_describe_probe(main_src, 1500)) break;
					sleep(800);
				}
			}
			let mr = run_cmd('/etc/init.d/mediamtx restart');
			let port_suf = (cfg.rtsp_port == '554') ? '' : (':' + cfg.rtsp_port);

			return {
				code: mr.code,
				section: sec_id,
				name: name,
				sub_name: sub_name,
				platform: cam_plat,
				capabilities: caps,
				webui_locked: webui_locked,
				rtsp_port: cfg.rtsp_port,
				webrtc_port: cfg.webrtc_port,
				output: `${adopt_note} Home LAN RTSP: rtsp://<NVR-IP>${port_suf}/${name} (Sub: /${sub_name})`
			};
		}
	},

	cctv_sd_status: {
		args: { section: 'string' },
		call: function(req) {
			let cam = load_managed_cam(req.args.section || '');
			if (!cam) return { code: 1, output: 'Managed camera section not found.' };
			let st = cctv_sd_http('GET', cam.ip, '/api/status', '', cam.user, cam.pass, 3000);
			if (st.status != 200) {
				return { code: 1, ip: cam.ip, status_code: st.status, output: `Camera ${cam.ip} unreachable or auth error (HTTP ${st.status}).` };
			}
			let cf = cctv_sd_http('GET', cam.ip, '/api/config', '', cam.user, cam.pass, 3000);
			let db = cctv_sd_http('GET', cam.ip, '/api/debug', '', cam.user, cam.pass, 3000);
			let ai = cctv_sd_http('GET', cam.ip, '/api/adopt/info', '', '', '', 2000);
			if (ai.status == 401 && cam.pass) {
				ai = cctv_sd_http('GET', cam.ip, '/api/adopt/info', '', cam.user, cam.pass, 2000);
			}
			let webui_locked = cam.webui_locked;
			if (ai.status == 200 && ai.json && ai.json.managed != null) {
				webui_locked = !!ai.json.managed;
			}
			let caps = build_cam_capabilities({
				cam_platform: cam.cam_platform,
				cam_model: cam.cam_model,
				cam_type: cam.cam_type,
				cam_ptz: cam.capabilities.ptz ? '1' : '0',
				cam_floodlight: cam.capabilities.floodlight ? '1' : '0',
				cam_talk_ws: cam.capabilities.talk_ws ? '1' : '0'
			}, ai.json || null);
			return {
				code: 0,
				section: cam.section,
				name: cam.name,
				ip: cam.ip,
				platform: caps.platform,
				model: caps.model,
				capabilities: caps,
				webui_locked: webui_locked,
				supports_adopt: (ai.status == 200 && !!ai.json),
				adopt_info: ai.json || null,
				status: st.json || {},
				config: cf.json || {},
				debug: db.json ? {
					wifi_rssi_dbm: db.json.wifi_rssi_dbm,
					wifi_linkspeed_mbps: db.json.wifi_linkspeed_mbps,
					wifi_quality: db.json.wifi_quality,
					watchdog: db.json.watchdog,
					router_ping: db.json.router_ping,
					mem_free_kb: db.json.mem_free_kb,
					uptime_s: db.json.uptime_s
				} : {}
			};
		}
	},

	cctv_sd_talk_token: {
		args: { section: 'string' },
		call: function(req) {
			let cam = load_managed_cam(req.args.section || '');
			if (!cam) return { code: 1, output: 'Managed camera not found.' };

			// 1. Mint single-use 60s HMAC talk token from camera (Digest auth via stored NVR credentials)
			let r = cctv_sd_http('GET', cam.ip, '/api/media/token', '', cam.user, cam.pass, 3000);
			if (r.status != 200 || !r.json || !r.json.tokens || !r.json.tokens.talk) {
				let reason = (r.json && (r.json.error || r.json.msg))
					? (r.json.error || r.json.msg)
					: (r.status == 404
						? 'Camera firmware does not expose /api/media/token (cctv-mediad required).'
						: `Camera talk token failed (HTTP ${r.status}). Ensure mediad is enabled & camera password is set.`);
				return { code: 1, http_status: r.status, output: reason };
			}

			let ws_port = int(r.json.ws_port || 8081);
			if (ws_port < 1 || ws_port > 65535) ws_port = 8081;
			let sec_id = replace(cam.section, /[^A-Za-z0-9_-]/g, '');
			let ws_path = `/talk/${sec_id}`;

			// 2. Ensure Nginx WebSocket proxy block exists for /talk/<section> -> http://<cam_ip>:<ws_port>/ws/talk
			let talk_dir = '/etc/nginx/cam_talk';
			mkdir(talk_dir, 0755);
			let conf_path = `${talk_dir}/${sec_id}.conf`;
			let desired = `# CAM_TALK|${sec_id}|${cam.ip}|${ws_port}\n` +
				`location = ${ws_path} {\n` +
				`	proxy_pass http://${cam.ip}:${ws_port}/ws/talk;\n` +
				`	proxy_http_version 1.1;\n` +
				`	proxy_set_header Upgrade $http_upgrade;\n` +
				`	proxy_set_header Connection $connection_upgrade;\n` +
				`	proxy_set_header Host ${cam.ip}:${ws_port};\n` +
				`	proxy_set_header Origin http://${cam.ip};\n` +
				`	proxy_read_timeout 360s;\n` +
				`	proxy_send_timeout 360s;\n` +
				`	proxy_buffering off;\n` +
				`}\n`;

			let cur = readfile(conf_path) || '';
			if (cur != desired) {
				writefile(conf_path, desired);
				let chk = run_cmd('nginx -t -c /etc/nginx/nginx.conf');
				if (chk.code != 0) {
					unlink(conf_path);
					return { code: 1, output: 'Nginx talk proxy config error: ' + chk.output };
				}
				run_cmd('/etc/init.d/nginx running && nginx -s reload || /etc/init.d/nginx start');
			}

			return {
				code: 0,
				ws_path: ws_path,
				token: r.json.tokens.talk,
				ws_port: ws_port,
				output: 'Talkback token ready.'
			};
		}
	},

	cctv_sd_ptz: {
		args: { section: 'string', action: 'string', speed: 0.0 },
		call: function(req) {
			let cam = load_managed_cam(req.args.section || '');
			if (!cam) return { code: 1, output: 'Managed camera not found.' };
			let act = trim(req.args.action || '');
			let sp = req.args.speed || 0.6;
			if (sp <= 0 || sp > 1) sp = 0.6;

			let r;
			if (act == 'left' || act == 'right' || act == 'up' || act == 'down' || act == 'stop' || act == 'home') {
				r = cctv_sd_http('POST', cam.ip, '/api/ptz',
					form_encode_obj({ move: act, speed: sprintf('%.2f', sp) }),
					cam.user, cam.pass, 3000);
			} else if (act == 'calibrate') {
				r = cctv_sd_http('POST', cam.ip, '/api/ptz/calibrate', 'action=start', cam.user, cam.pass, 3000);
			} else if (act == 'calibrate_abort') {
				r = cctv_sd_http('POST', cam.ip, '/api/ptz/calibrate', 'action=abort', cam.user, cam.pass, 3000);
			} else if (act == 'reboot') {
				r = cctv_sd_http('POST', cam.ip, '/api/reboot', '', cam.user, cam.pass, 3000);
			} else {
				return { code: 1, output: 'Unknown PTZ/control action.' };
			}
			return {
				code: (r.status == 200) ? 0 : 1,
				http_status: r.status,
				json: r.json,
				output: (r.json && (r.json.msg || r.json.error)) ? (r.json.msg || r.json.error) : (r.status == 200 ? `OK (${act})` : `HTTP ${r.status}`)
			};
		}
	},

	cctv_sd_set_config: {
		args: { section: 'string', params: {} },
		call: function(req) {
			let cam = load_managed_cam(req.args.section || '');
			if (!cam) return { code: 1, output: 'Managed camera not found.' };
			let p = req.args.params || {};

			// Special action: Lock Camera WebUI on a previously adopted camera after camera firmware upgrade
			if (p.lock_webui) {
				let home_ips = get_iface_ipv4s('wan');
				let nvr_host = 'CCTV-NVR';
				for (let hip in home_ips) {
					let bare = replace(hip, /\/\d+$/, '');
					if (bare != '192.168.199.1') { nvr_host = bare; break; }
				}
				let pw = cam.pass || substr(hexenc(rand_bytes(16)), 0, 24);
				let pw_changed = (pw != cam.pass);
				let form = form_encode_obj({
					nvr_host: nvr_host,
					nvr_ip: '10.10.20.1',
					admin_user: cam.user || 'admin',
					admin_pass: pw,
					disable_mediad: '1'
				});
				let r = cctv_sd_http('POST', cam.ip, '/api/adopt', form, cam.user, cam.pass, 10000);
				if (r.status == 200) {
					run_cmd(`uci set cctv_nvr.${cam.section}.cam_pass=${sh_quote(pw)}`);
					run_cmd(`uci set cctv_nvr.${cam.section}.cam_webui_locked='1'`);
					if (r.json && r.json.platform) {
						run_cmd(`uci set cctv_nvr.${cam.section}.cam_platform=${sh_quote(r.json.platform)}`);
					}
					if (pw_changed) {
						let u2 = cursor();
						let cur_src = u2.get('cctv_nvr', cam.section, 'source') || '';
						let sub_src = u2.get('cctv_nvr', cam.section + '_sub', 'source') || '';
						u2.unload();
						let updated_main = '';
						if (cur_src) {
							let bare_m = replace(cur_src, /^(rtsps?:\/\/)[^\/@]+@/, '$1');
							updated_main = sanitize_rtsp_source(inject_rtsp_creds(bare_m, cam.user || 'admin', pw));
							run_cmd(`uci set cctv_nvr.${cam.section}.source=${sh_quote(updated_main)}`);
						}
						if (sub_src) {
							let bare_s = replace(sub_src, /^(rtsps?:\/\/)[^\/@]+@/, '$1');
							let updated_sub = sanitize_rtsp_source(inject_rtsp_creds(bare_s, cam.user || 'admin', pw));
							run_cmd(`uci set cctv_nvr.${cam.section}_sub.source=${sh_quote(updated_sub)}`);
						}
						commit_cctv_nvr();
						close_cam_proxy_by_ip(cam.ip);
						sleep(1500);
						if (updated_main) {
							for (let tri = 0; tri < 3; tri++) {
								if (rtsp_describe_probe(updated_main, 1500)) break;
								sleep(800);
							}
						}
						run_cmd('/etc/init.d/mediamtx restart');
					} else {
						commit_cctv_nvr();
						close_cam_proxy_by_ip(cam.ip);
					}
					return { code: 0, output: `Camera Web UI is now locked (displays "Adopted by ${nvr_host}").` };
				}
				return {
					code: 1,
					output: (r.status == 404)
						? 'Camera firmware does not yet implement POST /api/adopt (HTTP 404). Update the camera firmware first.'
						: `Lock WebUI failed (HTTP ${r.status}): ${r.body}`
				};
			}

			let allowed = ['name', 'label', 'tz', 'ntp', 'tracking', 'highlight', 'led', 'pan_invert', 'tilt_invert', 'ptz_calibrate', 'floodlight', 'brightness', 'osd_enabled', 'hflip', 'vflip'];
			let clean = {};
			for (let k in allowed) {
				if (p[k] != null) clean[k] = p[k];
			}
			let body = form_encode_obj(clean);
			if (length(body) == 0) return { code: 1, output: 'No valid settings supplied.' };
			let r = cctv_sd_http('POST', cam.ip, '/api/config', body, cam.user, cam.pass, 5000);
			return {
				code: (r.status == 200) ? 0 : 1,
				http_status: r.status,
				json: r.json,
				output: (r.json && (r.json.msg || r.json.error))
					? (r.json.msg || r.json.error)
					: (r.status == 200 ? 'Camera settings saved.' : `HTTP ${r.status}: ${r.body}`)
			};
		}
	},

	cctv_sd_unadopt: {
		args: { section: 'string', clear_auth: true, remove_from_nvr: true },
		call: function(req) {
			let cam = load_managed_cam(req.args.section || '');
			if (!cam) return { code: 1, output: 'Managed camera not found.' };
			let clear_auth = !!req.args.clear_auth;
			let remove_nvr = !!req.args.remove_from_nvr;

			let r = cctv_sd_http('POST', cam.ip, '/api/unadopt',
				form_encode_obj({ clear_auth: clear_auth ? '1' : '0' }),
				cam.user, cam.pass, 8000);
			let note = '';
			if (r.status == 200) {
				note = 'Camera unadopted — local camera Web UI is now re-enabled.';
			} else if (r.status == 404) {
				if (clear_auth) {
					cctv_sd_http('POST', cam.ip, '/api/config', 'clear_auth=1', cam.user, cam.pass, 5000);
				}
				note = 'Released from NVR management (camera firmware did not have /api/unadopt).';
			} else {
				note = `Camera did not respond cleanly to /api/unadopt (HTTP ${r.status}); cleared NVR managed flag locally.`;
			}

			let sec_id = replace(cam.section, /[^A-Za-z0-9_-]/g, '');
			if (remove_nvr) {
				run_cmd(`uci -q delete cctv_nvr.${cam.section}`);
				run_cmd(`uci -q delete cctv_nvr.${cam.section}_sub`);
				commit_cctv_nvr();
				if (sec_id && unlink(`/etc/nginx/cam_talk/${sec_id}.conf`)) {
					run_cmd('/etc/init.d/nginx running && nginx -s reload || true');
				}
				run_cmd('/etc/init.d/mediamtx restart');
				note += ` Removed "${cam.name}" from MediaMTX.`;
			} else {
				run_cmd(`uci set cctv_nvr.${cam.section}.cam_managed='0'`);
				run_cmd(`uci set cctv_nvr.${cam.section}.cam_webui_locked='0'`);
				if (clear_auth) {
					run_cmd(`uci -q delete cctv_nvr.${cam.section}.cam_pass`);
					let u2 = cursor();
					let cur_src = u2.get('cctv_nvr', cam.section, 'source') || '';
					let sub_src = u2.get('cctv_nvr', cam.section + '_sub', 'source') || '';
					u2.unload();
					if (cur_src) {
						let stripped_m = replace(cur_src, /^(rtsps?:\/\/)[^\/@]+@/, '$1');
						run_cmd(`uci set cctv_nvr.${cam.section}.source=${sh_quote(stripped_m)}`);
					}
					if (sub_src) {
						let stripped_s = replace(sub_src, /^(rtsps?:\/\/)[^\/@]+@/, '$1');
						run_cmd(`uci set cctv_nvr.${cam.section}_sub.source=${sh_quote(stripped_s)}`);
					}
					commit_cctv_nvr();
					sleep(2000);
					run_cmd('/etc/init.d/mediamtx restart');
				} else {
					commit_cctv_nvr();
				}
			}
			return { code: 0, output: note };
		}
	},

	discover_onvif: {
		call: function() {
			let s = socket.create(socket.AF_INET, socket.SOCK_DGRAM);
			if (!s) return { code: 1, devices: [], output: 'Failed to create UDP socket.' };
			s.setopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, true);
			s.setopt(socket.SOL_SOCKET, socket.SO_BINDTODEVICE, 'br-camlan');
			s.bind({ family: socket.AF_INET, address: '0.0.0.0', port: 0 });

			let probes = [
				'<?xml version="1.0" encoding="utf-8"?>' +
				'<e:Envelope xmlns:e="http://www.w3.org/2003/05/soap-envelope" ' +
				'xmlns:w="http://schemas.xmlsoap.org/ws/2004/08/addressing" ' +
				'xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery" ' +
				'xmlns:dn="http://www.onvif.org/ver10/network/wsdl">' +
				`<e:Header><w:MessageID>uuid:${rand_uuid()}</w:MessageID>` +
				'<w:To e:mustUnderstand="true">urn:schemas-xmlsoap-org:ws:2005:04:discovery</w:To>' +
				'<w:Action e:mustUnderstand="true">http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</w:Action></e:Header>' +
				'<e:Body><d:Probe><d:Types>dn:NetworkVideoTransmitter</d:Types></d:Probe></e:Body></e:Envelope>',

				'<?xml version="1.0" encoding="utf-8"?>' +
				'<e:Envelope xmlns:e="http://www.w3.org/2003/05/soap-envelope" ' +
				'xmlns:w="http://schemas.xmlsoap.org/ws/2004/08/addressing" ' +
				'xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery" ' +
				'xmlns:tds="http://www.onvif.org/ver10/device/wsdl">' +
				`<e:Header><w:MessageID>uuid:${rand_uuid()}</w:MessageID>` +
				'<w:To e:mustUnderstand="true">urn:schemas-xmlsoap-org:ws:2005:04:discovery</w:To>' +
				'<w:Action e:mustUnderstand="true">http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</w:Action></e:Header>' +
				'<e:Body><d:Probe><d:Types>tds:Device</d:Types></d:Probe></e:Body></e:Envelope>'
			];

			let mac_map = get_camlan_mac_map();
			for (let px in probes) {
				s.send(px, 0, { family: socket.AF_INET, address: '239.255.255.250', port: 3702 });
				// Also send unicast WS-Discovery Probes to known CamLAN clients so netfilter
				// conntrack matches replies as ESTABLISHED even with camlan input='REJECT'
				// and without Wi-Fi multicast/DTIM packet loss.
				for (let cip in mac_map) {
					if (valid_camlan_ip(cip)) {
						s.send(px, 0, { family: socket.AF_INET, address: cip, port: 3702 });
					}
				}
			}

			let found = {};
			let t0 = clock()[0] * 1000 + int(clock()[1] / 1000000);
			let deadline = t0 + 2200;

			while (true) {
				let now_ms = clock()[0] * 1000 + int(clock()[1] / 1000000);
				let rem = deadline - now_ms;
				if (rem <= 0) break;
				let ev = socket.poll(rem, [s, socket.POLLIN]);
				if (!ev || length(ev) == 0 || !(ev[0][1] & socket.POLLIN)) break;
				let msg = s.recvmsg(8192);
				if (!msg || !msg.data) continue;
				let xml = msg.data;
				let src_ip = (msg.address && msg.address.address) ? msg.address.address : '';

				let xm = match(xml, /<[A-Za-z0-9_-]*:?XAddrs[^>]*>([^<]+)<\/[A-Za-z0-9_-]*:?XAddrs>/);
				let xaddr = '';
				if (xm) {
					let first_http = '';
					for (let tok in split(trim(xm[1]), /\s+/)) {
						let hm = match(tok, /^http:\/\/([0-9]+\.[0-9]+\.[0-9]+\.[0-9]+)/);
						if (hm) {
							if (!first_http) first_http = tok;
							if (valid_camlan_ip(hm[1])) {
								xaddr = tok;
								break;
							}
						}
					}
					if (!xaddr) xaddr = first_http || split(trim(xm[1]), /\s+/)[0] || '';
				}
				if (!src_ip && xaddr) {
					let im = match(xaddr, /^http:\/\/([0-9]+\.[0-9]+\.[0-9]+\.[0-9]+)/);
					if (im) src_ip = im[1];
				}
				if (!src_ip) continue;
				if (xaddr && valid_camlan_ip(src_ip)) {
					xaddr = rewrite_camlan_url(xaddr, src_ip);
				}

				let sm = match(xml, /<[A-Za-z0-9_-]*:?Scopes[^>]*>([^<]+)<\/[A-Za-z0-9_-]*:?Scopes>/);
				let scopes = sm ? trim(sm[1]) : '';
				let model = '';
				let hw_m = match(scopes, /onvif:\/\/www\.onvif\.org\/hardware\/([^\s]+)/i);
				let nm_m = match(scopes, /onvif:\/\/www\.onvif\.org\/name\/([^\s]+)/i);
				if (hw_m) model = replace(hw_m[1], /%20/g, ' ');
				else if (nm_m) model = replace(nm_m[1], /%20/g, ' ');

				let mac = mac_map[src_ip] || '';
				if (!mac) {
					let mm = match(scopes, /([0-9a-fA-F]{2}[:-]){5}[0-9a-fA-F]{2}/);
					if (mm) mac = lc(replace(mm[0], /-/g, ':'));
				}

				if (!found[src_ip] || (!found[src_ip].xaddr && xaddr)) {
					found[src_ip] = {
						ip: src_ip,
						xaddr: xaddr,
						model: model || 'ONVIF Camera',
						scopes: scopes,
						mac: mac
					};
				}
			}
			s.close();

			// Also check active CamLAN clients that did not reply to UDP WS-Discovery for /api/adopt/info
			for (let cip, cmac in mac_map) {
				if (found[cip] || !valid_camlan_ip(cip)) continue;
				let sd_only = detect_cctv_sd_camera(cip);
				if (sd_only.detected) {
					let plat = resolve_adopt_platform(sd_only.info, null, null);
					found[cip] = {
						ip: cip,
						xaddr: `http://${cip}:80/onvif/device_service`,
						model: (sd_only.info && sd_only.info.model) || 'Managed Camera',
						scopes: '',
						mac: cmac || '',
						_sd: sd_only,
						platform: plat
					};
				}
			}

			let devices = [];
			for (let k, v in found) {
				// Fast check if this ONVIF camera is a cctv-sd / adopt-capable camera
				let sd = v._sd || detect_cctv_sd_camera(v.ip);
				delete v._sd;
				v.is_cctv_sd = !!sd.detected;
				v.supports_adopt = !!sd.supports_adopt;
				if (sd.detected && sd.info) {
					v.platform = resolve_adopt_platform(sd.info, null, null);
					v.capabilities = build_cam_capabilities(null, sd.info);
					if (sd.info.firmware) {
						v.model = sd.info.model ? `${sd.info.model} (${sd.info.firmware})` : sd.info.firmware;
					}
				}
				push(devices, v);
			}
			sort(devices, (a, b) => (a.ip < b.ip ? -1 : 1));
			return { code: 0, devices: devices, count: length(devices) };
		}
	},

	probe_camera: {
		args: { ip: 'string', user: 'string', pass: 'string', xaddr: 'string', sync_ntp: true },
		call: function(req) {
			let ip = trim(req.args.ip || '');
			let user = trim(req.args.user || '');
			let pass = req.args.pass || '';
			let xaddr = trim(req.args.xaddr || '');
			let sync_ntp = !!req.args.sync_ntp;

			if (!valid_camlan_ip(ip)) {
				return { code: 1, streams: [], output: 'Target IP must be inside isolated Camera LAN (10.10.20.2 - 10.10.20.254).' };
			}

			let streams = [];
			let notes = [];
			let ntp_synced = false;

			// Step 0: Check if this is an adopt-capable camera (/api/adopt/info) -> auto-pick reported HD/SD paths
			let sd = detect_cctv_sd_camera(ip);
			if (sd.detected) {
				let hd_p = (sd.info && sd.info.rtsp_hd && match(sd.info.rtsp_hd, /^\//)) ? sd.info.rtsp_hd : '/live/HD';
				let sd_p = (sd.info && sd.info.rtsp_sd && match(sd.info.rtsp_sd, /^\//)) ? sd.info.rtsp_sd : '/live/profile.0';
				let plat = resolve_adopt_platform(sd.info, null, null);
				let caps = build_cam_capabilities(null, sd.info);
				let is_swann = (plat == 'swann-se3kpt');
				let fw_lbl = (sd.info && (sd.info.model || sd.info.firmware)) ? `${sd.info.model || ''}${sd.info.model && sd.info.firmware ? ' · ' : ''}${sd.info.firmware || ''}` : 'Managed Camera';
				let auth = (user && length(pass) > 0) ? (url_encode_cred(user) + ':' + url_encode_cred(pass) + '@') : '';
				let hd_url = `rtsp://${auth}${ip}:554${hd_p}`;
				let sd_url = `rtsp://${auth}${ip}:554${sd_p}`;
				let hinfo = ffprobe_stream(hd_url);
				push(streams, {
					label: `Main HD Stream (${hd_p})`,
					profile: hd_p,
					rtsp_url: hd_url,
					method: plat != 'unknown' ? plat : 'cctv-sd',
					codec: hinfo ? hinfo.codec : 'h264',
					width: (hinfo && hinfo.width > 0) ? hinfo.width : (is_swann ? 2560 : 0),
					height: (hinfo && hinfo.height > 0) ? hinfo.height : (is_swann ? 1920 : 0),
					fps: (hinfo && hinfo.fps) ? hinfo.fps : ''
				});
				let sinfo = ffprobe_stream(sd_url);
				push(streams, {
					label: `Sub SD Stream (${sd_p})`,
					profile: sd_p,
					rtsp_url: sd_url,
					method: plat != 'unknown' ? plat : 'cctv-sd',
					codec: sinfo ? sinfo.codec : 'h264',
					width: (sinfo && sinfo.width > 0) ? sinfo.width : (is_swann ? 960 : 0),
					height: (sinfo && sinfo.height > 0) ? sinfo.height : (is_swann ? 720 : 0),
					fps: (sinfo && sinfo.fps) ? sinfo.fps : ''
				});
				push(notes, `Detected managed camera (${fw_lbl}).`);
				let snap = grab_snapshot_b64(hd_url, hinfo ? hinfo.codec : 'h264', ip, user, pass);
				return {
					code: 0,
					ip: ip,
					is_cctv_sd: true,
					supports_adopt: !!sd.supports_adopt,
					platform: plat,
					capabilities: caps,
					cctv_sd_info: sd.info || {},
					streams: streams,
					snapshot_b64: snap,
					ntp_synced: false,
					notes: notes,
					output: `Detected ${fw_lbl} — Main HD (${hd_p}) + Sub SD (${sd_p}) ready!`
				};
			}

			// Step 1: Standard ONVIF SOAP (GetCapabilities -> GetProfiles -> GetStreamUri)
			let candidate_xaddrs = [];
			let seen_cx = {};
			let add_cx = function(u) {
				if (u && !seen_cx[u]) { seen_cx[u] = true; push(candidate_xaddrs, u); }
			};
			if (xaddr && match(xaddr, /^http:\/\//)) add_cx(rewrite_camlan_url(xaddr, ip));
			add_cx(`http://${ip}:80/onvif/device_service`);
			add_cx(`http://${ip}:8000/onvif/device_service`);
			add_cx(`http://${ip}:8899/onvif/device_service`);
			add_cx(`http://${ip}:2020/onvif/device_service`);

			let working_dev_xaddr = '';
			let media_xaddr = '';
			for (let cx in candidate_xaddrs) {
				let cap = onvif_soap_call(cx,
					'<tds:GetCapabilities><tds:Category>Media</tds:Category></tds:GetCapabilities>',
					user, pass);
				if (cap.status == 200 && length(cap.body) > 50) {
					working_dev_xaddr = cx;
					let mtag = match(cap.body, /<[A-Za-z0-9_-]*:?Media([[:space:]>\/])/);
					let sub_cap = mtag ? substr(cap.body, index(cap.body, mtag[0])) : cap.body;
					let mx = match(sub_cap, /<[A-Za-z0-9_-]*:?XAddr[^>]*>([^<]+)<\/[A-Za-z0-9_-]*:?XAddr>/);
					media_xaddr = rewrite_camlan_url(mx ? xml_unescape(trim(mx[1])) : replace(cx, /device_service/, 'media_service'), ip);
					push(notes, `ONVIF device responded at ${cx}`);
					break;
				}
			}

			if (media_xaddr) {
				let prof_res = onvif_soap_call(media_xaddr, '<trt:GetProfiles/>', user, pass);
				if (prof_res.status == 200 && length(prof_res.body) > 50) {
					let tokens = [];
					let rest = prof_res.body;
					while (length(tokens) < 3) {
						let pm = match(rest, /<[A-Za-z0-9_-]*:?Profiles[^>]*[[:space:]]token="([^"]+)"/);
						if (!pm) break;
						push(tokens, pm[1]);
						let idx = index(rest, pm[0]);
						rest = substr(rest, idx + length(pm[0]));
					}

					for (let i = 0; i < length(tokens) && length(streams) < 2; i++) {
						let tok = tokens[i];
						let uri_body = '<trt:GetStreamUri>' +
							'<trt:StreamSetup><tt:Stream>RTP-Unicast</tt:Stream>' +
							'<tt:Transport><tt:Protocol>RTSP</tt:Protocol></tt:Transport></trt:StreamSetup>' +
							`<trt:ProfileToken>${xml_escape(tok)}</trt:ProfileToken></trt:GetStreamUri>`;
						let ur = onvif_soap_call(media_xaddr, uri_body, user, pass);
						if (ur.status == 200) {
							let um = match(ur.body, /<[A-Za-z0-9_-]*:?Uri[^>]*>([^<]+)<\/[A-Za-z0-9_-]*:?Uri>/);
							if (um) {
								let raw_rtsp = rewrite_camlan_url(xml_unescape(trim(um[1])), ip);
								let rtsp = inject_rtsp_creds(raw_rtsp, user, pass);
								push(streams, {
									label: (length(streams) == 0) ? 'Main Stream (ONVIF)' : 'Sub Stream (ONVIF)',
									profile: tok,
									rtsp_url: rtsp,
									method: 'onvif',
									codec: '',
									width: 0,
									height: 0,
									fps: ''
								});
							}
						}
					}
				}
			}

			if (sync_ntp && working_dev_xaddr) {
				let ntp_r = onvif_soap_call(working_dev_xaddr,
					'<tds:SetNTP><tds:FromDHCP>false</tds:FromDHCP>' +
					'<tds:NTPManual><tt:Type>IPv4</tt:Type><tt:IPv4Address>10.10.20.1</tt:IPv4Address></tds:NTPManual></tds:SetNTP>',
					user, pass);
				let tm = gmtime();
				let dt_r = onvif_soap_call(working_dev_xaddr,
					'<tds:SetSystemDateAndTime><tds:DateTimeType>NTP</tds:DateTimeType><tds:DaylightSavings>false</tds:DaylightSavings>' +
					`<tds:UTCDateTime><tt:Time><tt:Hour>${tm.hour}</tt:Hour><tt:Minute>${tm.min}</tt:Minute><tt:Second>${tm.sec}</tt:Second></tt:Time>` +
					`<tt:Date><tt:Year>${tm.year}</tt:Year><tt:Month>${tm.mon}</tt:Month><tt:Day>${tm.mday}</tt:Day></tt:Date></tds:UTCDateTime></tds:SetSystemDateAndTime>`,
					user, pass);
				if (ntp_r.status == 200 || dt_r.status == 200) {
					ntp_synced = true;
					push(notes, 'Synced camera NTP clock to router (10.10.20.1).');
				}
			}

			if (length(streams) > 0) {
				for (let si = 0; si < length(streams) && si < 2; si++) {
					let info = ffprobe_stream(streams[si].rtsp_url);
					if (info) {
						streams[si].codec = info.codec;
						streams[si].width = info.width;
						streams[si].height = info.height;
						streams[si].fps = info.fps;
					}
				}
			} else {
				push(notes, 'ONVIF returned no stream URL; probing common RTSP paths with ffprobe...');
				let auth = (user && length(pass) > 0) ? (url_encode_cred(user) + ':' + url_encode_cred(pass) + '@') : '';
				let candidates = [
					{ main: '/live/HD', sub: '/live/profile.0', name: 'cctv-sd' },
					{ main: '/ch0', sub: '/ch1', name: 'Thingino / Prudynt' },
					{ main: '/stream1', sub: '/stream2', name: 'TP-Link Tapo / Generic' },
					{ main: '/h264Preview_01_main', sub: '/h264Preview_01_sub', name: 'Reolink' },
					{ main: '/Streaming/Channels/101', sub: '/Streaming/Channels/102', name: 'Hikvision' },
					{ main: '/cam/realmonitor?channel=1&subtype=0', sub: '/cam/realmonitor?channel=1&subtype=1', name: 'Dahua / Amcrest' },
					{ main: '/live/ch00_0', sub: '/live/ch00_1', name: 'Generic / OpenIPC' },
					{ main: '/onvif1', sub: '/onvif2', name: 'ONVIF / Yi / V380' }
				];
				for (let c in candidates) {
					let url = `rtsp://${auth}${ip}:554${c.main}`;
					let info = ffprobe_stream(url);
					if (info) {
						push(streams, {
							label: `Main Stream (${c.name})`,
							profile: c.main,
							rtsp_url: url,
							method: 'ffprobe',
							codec: info.codec,
							width: info.width,
							height: info.height,
							fps: info.fps
						});
						let sub_url = `rtsp://${auth}${ip}:554${c.sub}`;
						let sinfo = ffprobe_stream(sub_url);
						if (sinfo) {
							push(streams, {
								label: `Sub Stream (${c.name})`,
								profile: c.sub,
								rtsp_url: sub_url,
								method: 'ffprobe',
								codec: sinfo.codec,
								width: sinfo.width,
								height: sinfo.height,
								fps: sinfo.fps
							});
						}
						break;
					}
				}
			}

			let snapshot_b64 = '';
			if (length(streams) > 0) {
				snapshot_b64 = grab_snapshot_b64(streams[0].rtsp_url, streams[0].codec, ip, user, pass);
			}

			return {
				code: (length(streams) > 0) ? 0 : 1,
				ip: ip,
				is_cctv_sd: false,
				supports_adopt: false,
				streams: streams,
				snapshot_b64: snapshot_b64,
				ntp_synced: ntp_synced,
				notes: notes,
				output: (length(streams) > 0)
					? `Detected ${length(streams)} RTSP stream(s) on ${ip}.`
					: `Could not auto-detect RTSP stream on ${ip}. Verify username/password or enter RTSP path manually.`
			};
		}
	},

	adopt_camera: {
		args: {
			name: 'string',
			mac: 'string',
			static_ip: 'string',
			main_source: 'string',
			sub_source: 'string',
			transport: 'string',
			record: true,
			storage: 'string'
		},
		call: function(req) {
			let cfg = get_mounts();
			let name = replace(trim(req.args.name || ''), /[^A-Za-z0-9_-]/g, '');
			let mac = lc(trim(req.args.mac || ''));
			let static_ip = trim(req.args.static_ip || '');
			let main_src = sanitize_rtsp_source(trim(req.args.main_source || ''));
			let sub_src = sanitize_rtsp_source(trim(req.args.sub_source || ''));
			let tr = req.args.transport || 'tcp';
			let storage = req.args.storage || 'pool';
			let rec = req.args.record ? '1' : '0';

			let sec_id = normalize_uci_sec(name, 28);
			if (length(name) == 0 || length(name) > 28 || !sec_id) {
				return { code: 1, output: 'Camera name must be 1-28 alphanumeric/underscore/dash characters (and not main, events, or remote).' };
			}
			if (!match(main_src, /^(rtsp|rtsps|rtmp|http|https|srt):\/\/\S+$/)) {
				return { code: 1, output: 'Main stream source URL must start with rtsp://, rtmp://, http://, or srt://.' };
			}
			if (tr != 'tcp' && tr != 'udp' && tr != 'automatic') tr = 'tcp';
			if (storage != 'pool' && storage != 'ssd' && storage != 'hdd') storage = 'pool';

			let pinned_msg = '';
			if (mac && static_ip && match(mac, /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/) && valid_camlan_ip(static_ip)) {
				let hsec = 'camhost_' + replace(mac, /:/g, '');
				run_cmd(`uci set dhcp.${hsec}=host`);
				run_cmd(`uci set dhcp.${hsec}.name=${sh_quote(name)}`);
				run_cmd(`uci set dhcp.${hsec}.mac=${sh_quote(mac)}`);
				run_cmd(`uci set dhcp.${hsec}.ip=${sh_quote(static_ip)}`);
				run_cmd(`uci set dhcp.${hsec}.dns='0'`);
				run_cmd('uci commit dhcp');
				run_cmd('/etc/init.d/dnsmasq reload');
				pinned_msg = ` Pinned static IP ${static_ip} for MAC ${mac}.`;
				unlink('/tmp/camlan_new/' + replace(mac, /:/g, '') + '.txt');
			} else if (mac && match(mac, /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/)) {
				unlink('/tmp/camlan_new/' + replace(mac, /:/g, '') + '.txt');
			}

			run_cmd(`uci set cctv_nvr.${sec_id}=camera`);
			run_cmd(`uci set cctv_nvr.${sec_id}.enabled='1'`);
			run_cmd(`uci set cctv_nvr.${sec_id}.name=${sh_quote(name)}`);
			run_cmd(`uci set cctv_nvr.${sec_id}.source=${sh_quote(main_src)}`);
			run_cmd(`uci set cctv_nvr.${sec_id}.transport=${sh_quote(tr)}`);
			if (rec == '1') {
				let _b = replace(lc(name), /[_-]sub$/, '');
				let _u = cursor();
				let _all = _u.get_all('cctv_nvr') || {};
				for (let _sn, _sc in _all) {
					if (_sc['.type'] != 'camera' || _sn == sec_id) continue;
					if (!match(_sn, /^[A-Za-z0-9_]+$/)) continue;
					let _cn = _sc.name || _sn;
					if (replace(lc(_cn), /[_-]sub$/, '') == _b && _sc.record == '1') run_cmd(`uci set cctv_nvr.${_sn}.record='0'`);
				}
				_u.unload();
			}
			run_cmd(`uci set cctv_nvr.${sec_id}.record=${sh_quote(rec)}`);
			run_cmd(`uci set cctv_nvr.${sec_id}.storage=${sh_quote(storage)}`);
			run_cmd(`uci set cctv_nvr.${sec_id}.segment='10m'`);
			run_cmd(`uci set cctv_nvr.${sec_id}.delete_after='0s'`);
			run_cmd(`uci -q delete cctv_nvr.${sec_id}.cam_type`);
			run_cmd(`uci -q delete cctv_nvr.${sec_id}.cam_managed`);
			run_cmd(`uci -q delete cctv_nvr.${sec_id}.cam_webui_locked`);
			run_cmd(`uci -q delete cctv_nvr.${sec_id}.cam_platform`);
			run_cmd(`uci -q delete cctv_nvr.${sec_id}.cam_model`);
			run_cmd(`uci -q delete cctv_nvr.${sec_id}.cam_ptz`);
			run_cmd(`uci -q delete cctv_nvr.${sec_id}.cam_floodlight`);
			run_cmd(`uci -q delete cctv_nvr.${sec_id}.cam_talk_ws`);

			let sub_name = '';
			if (sub_src && match(sub_src, /^(rtsp|rtsps|rtmp|http|https|srt):\/\/\S+$/)) {
				let sub_sec = sec_id + '_sub';
				sub_name = name + '_sub';
				run_cmd(`uci set cctv_nvr.${sub_sec}=camera`);
				run_cmd(`uci set cctv_nvr.${sub_sec}.enabled='1'`);
				run_cmd(`uci set cctv_nvr.${sub_sec}.name=${sh_quote(sub_name)}`);
				run_cmd(`uci set cctv_nvr.${sub_sec}.source=${sh_quote(sub_src)}`);
				run_cmd(`uci set cctv_nvr.${sub_sec}.transport=${sh_quote(tr)}`);
				run_cmd(`uci set cctv_nvr.${sub_sec}.record='0'`);
				run_cmd(`uci set cctv_nvr.${sub_sec}.storage=${sh_quote(storage)}`);
				run_cmd(`uci set cctv_nvr.${sub_sec}.segment='10m'`);
				run_cmd(`uci set cctv_nvr.${sub_sec}.delete_after='0s'`);
			}

			commit_cctv_nvr();
			let r = run_cmd('/etc/init.d/mediamtx restart');
			let port_suf = (cfg.rtsp_port == '554') ? '' : (':' + cfg.rtsp_port);
			return {
				code: r.code,
				name: name,
				sub_name: sub_name,
				rtsp_port: cfg.rtsp_port,
				webrtc_port: cfg.webrtc_port,
				output: (r.code == 0)
					? `Adopted "${name}"!${pinned_msg} Proxied Home LAN RTSP: rtsp://<NVR-IP>${port_suf}/${name}` +
					  (sub_name ? ` (Sub: /${sub_name})` : '')
					: r.output
			};
		}
	},

	dismiss_new_device: {
		args: { mac: 'string' },
		call: function(req) {
			let mac = lc(trim(req.args.mac || ''));
			if (mac == 'all') {
				for (let fn in (lsdir('/tmp/camlan_new') || [])) {
					if (match(fn, /\.txt$/)) unlink('/tmp/camlan_new/' + fn);
				}
				return { code: 0, output: 'Dismissed all new-camera banners.' };
			}
			let key = replace(mac, /[^0-9a-f]/g, '');
			if (length(key) != 12) return { code: 1, output: 'Invalid MAC address.' };
			unlink(`/tmp/camlan_new/${key}.txt`);
			return { code: 0, output: `Dismissed banner for ${mac}.` };
		}
	},

	enable_onboarding_window: {
		args: { ip: 'string', mac: 'string', minutes: 0 },
		call: function(req) {
			let ip = trim(req.args.ip || '');
			let mac = lc(trim(req.args.mac || ''));
			let mins = int(req.args.minutes || 10);
			if (!valid_camlan_ip(ip)) {
				return { code: 1, output: 'IP must be inside isolated Camera LAN (10.10.20.2 - 10.10.20.254).' };
			}
			if (mins < 1) mins = 1;
			if (mins > 30) mins = 30;

			let fw_key = replace(ip, /\./g, '_');
			let exp = time() + (mins * 60);

			// Higher-priority RFC1918 block prevents onboarding camera from touching Home LAN hosts
			run_cmd(`uci -q delete firewall.cctv_onboard_lan_${fw_key}`);
			run_cmd(`uci -q delete firewall.cctv_onboard_${fw_key}`);
			run_cmd(`uci set firewall.cctv_onboard_lan_${fw_key}=rule`);
			run_cmd(`uci set firewall.cctv_onboard_lan_${fw_key}.name=${sh_quote('CCTV-Onboard-Block-LAN-' + ip)}`);
			run_cmd(`uci set firewall.cctv_onboard_lan_${fw_key}.src='camlan'`);
			run_cmd(`uci set firewall.cctv_onboard_lan_${fw_key}.dest='lan'`);
			run_cmd(`uci set firewall.cctv_onboard_lan_${fw_key}.src_ip=${sh_quote(ip)}`);
			run_cmd(`uci add_list firewall.cctv_onboard_lan_${fw_key}.dest_ip='10.0.0.0/8'`);
			run_cmd(`uci add_list firewall.cctv_onboard_lan_${fw_key}.dest_ip='172.16.0.0/12'`);
			run_cmd(`uci add_list firewall.cctv_onboard_lan_${fw_key}.dest_ip='192.168.0.0/16'`);
			run_cmd(`uci set firewall.cctv_onboard_lan_${fw_key}.proto='all'`);
			run_cmd(`uci set firewall.cctv_onboard_lan_${fw_key}.target='REJECT'`);
			run_cmd(`uci set firewall.cctv_onboard_lan_${fw_key}.enabled='1'`);

			run_cmd(`uci set firewall.cctv_onboard_${fw_key}=rule`);
			run_cmd(`uci set firewall.cctv_onboard_${fw_key}.name=${sh_quote('CCTV-Onboard-' + ip)}`);
			run_cmd(`uci set firewall.cctv_onboard_${fw_key}.src='camlan'`);
			run_cmd(`uci set firewall.cctv_onboard_${fw_key}.dest='lan'`);
			run_cmd(`uci set firewall.cctv_onboard_${fw_key}.src_ip=${sh_quote(ip)}`);
			run_cmd(`uci set firewall.cctv_onboard_${fw_key}.proto='all'`);
			run_cmd(`uci set firewall.cctv_onboard_${fw_key}.target='ACCEPT'`);
			run_cmd(`uci set firewall.cctv_onboard_${fw_key}.enabled='1'`);

			run_cmd(`uci set firewall.cctv_onboard_dns_${fw_key}=rule`);
			run_cmd(`uci set firewall.cctv_onboard_dns_${fw_key}.name=${sh_quote('CCTV-Onboard-DNS-' + ip)}`);
			run_cmd(`uci set firewall.cctv_onboard_dns_${fw_key}.src='camlan'`);
			run_cmd(`uci set firewall.cctv_onboard_dns_${fw_key}.src_ip=${sh_quote(ip)}`);
			run_cmd(`uci set firewall.cctv_onboard_dns_${fw_key}.proto='tcp udp'`);
			run_cmd(`uci set firewall.cctv_onboard_dns_${fw_key}.dest_port='53'`);
			run_cmd(`uci set firewall.cctv_onboard_dns_${fw_key}.target='ACCEPT'`);
			run_cmd(`uci set firewall.cctv_onboard_dns_${fw_key}.enabled='1'`);
			run_cmd('uci commit firewall');

			let dhcp_key = '';
			if (mac && match(mac, /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/)) {
				dhcp_key = 'cctv_onboard_h_' + replace(mac, /:/g, '');
				run_cmd(`uci set dhcp.cctv_onboard_tag=tag`);
				run_cmd(`uci -q delete dhcp.cctv_onboard_tag.dhcp_option`);
				run_cmd(`uci add_list dhcp.cctv_onboard_tag.dhcp_option='3,10.10.20.1'`);
				run_cmd(`uci add_list dhcp.cctv_onboard_tag.dhcp_option='6,10.10.20.1'`);
				run_cmd(`uci set dhcp.${dhcp_key}=host`);
				run_cmd(`uci set dhcp.${dhcp_key}.mac=${sh_quote(mac)}`);
				run_cmd(`uci set dhcp.${dhcp_key}.ip=${sh_quote(ip)}`);
				run_cmd(`uci set dhcp.${dhcp_key}.tag='cctv_onboard_tag'`);
				run_cmd('uci commit dhcp');
				run_cmd('/etc/init.d/dnsmasq reload');
			}

			mkdir('/tmp/cctv_onboard', 0755);
			writefile(`/tmp/cctv_onboard/${fw_key}.meta`, `${ip}|${mac}|${exp}|${fw_key}|${dhcp_key}\n`);
			run_cmd(`mkdir -p /etc/crontabs; touch /etc/crontabs/root; grep -q '# cctv-nvr-onboard$' /etc/crontabs/root || echo '* * * * * /usr/sbin/cctv-onboard-reaper.sh # cctv-nvr-onboard' >> /etc/crontabs/root; /etc/init.d/cron reload`);

			let r = run_cmd('/etc/init.d/firewall reload');
			return {
				code: r.code,
				ip: ip,
				expires_at: exp,
				output: (r.code == 0)
					? `Opened ${mins}-minute Internet onboarding window ONLY for ${ip}. It will automatically lock back down in ${mins} min (or click "Lock Down Now").`
					: r.output
			};
		}
	},

	lockdown_onboarding: {
		args: { ip: 'string' },
		call: function(req) {
			let target = trim(req.args.ip || 'ALL');
			let entries = lsdir('/tmp/cctv_onboard') || [];
			let count = 0;
			for (let fn in entries) {
				if (!match(fn, /\.meta$/)) continue;
				let full = '/tmp/cctv_onboard/' + fn;
				let txt = trim(readfile(full) || '');
				let parts = split(txt, '|');
				if (length(parts) >= 4) {
					if (target == 'ALL' || parts[0] == target) {
						writefile(full, `${parts[0]}|${parts[1]}|0|${parts[3]}|${parts[4] || ''}\n`);
						count++;
					}
				}
			}
			run_cmd('/usr/sbin/cctv-onboard-reaper.sh');
			return {
				code: 0,
				output: (count > 0)
					? `Locked down ${count} onboarding window(s). Camera LAN is 100% air-gapped again.`
					: 'No active onboarding windows found.'
			};
		}
	},

	set_static_lease: {
		args: { mac: 'string', ip: 'string', name: 'string' },
		call: function(req) {
			let mac = lc(trim(req.args.mac || ''));
			let ip = trim(req.args.ip || '');
			let name = replace(trim(req.args.name || ''), /[^A-Za-z0-9_-]/g, '');
			if (!match(mac, /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/)) {
				return { code: 1, output: 'Invalid MAC address format (expected aa:bb:cc:dd:ee:ff).' };
			}
			if (!valid_camlan_ip(ip)) {
				return { code: 1, output: 'IP must be inside isolated Camera LAN 10.10.20.2 - 10.10.20.254.' };
			}
			if (length(name) == 0) name = 'cam_' + replace(ip, /^10\.10\.20\./, '');
			if (length(name) > 32) name = substr(name, 0, 32);

			let sec = 'camhost_' + replace(mac, /:/g, '');
			run_cmd(`uci set dhcp.${sec}=host`);
			run_cmd(`uci set dhcp.${sec}.name=${sh_quote(name)}`);
			run_cmd(`uci set dhcp.${sec}.mac=${sh_quote(mac)}`);
			run_cmd(`uci set dhcp.${sec}.ip=${sh_quote(ip)}`);
			run_cmd(`uci set dhcp.${sec}.dns='0'`);
			run_cmd('uci commit dhcp');
			let r = run_cmd('/etc/init.d/dnsmasq reload');
			return {
				code: r.code,
				output: (r.code == 0)
					? `Pinned static IP ${ip} (${name}) for MAC ${mac}. Reconnect/reboot the camera to pick up the new IP.`
					: r.output
			};
		}
	},

	open_cam_proxy: {
		args: { ip: 'string', cam_port: 0, mac: 'string' },
		call: function(req) {
			let ip = trim(req.args.ip || '');
			let cport = int(req.args.cam_port || 80);
			let mac = lc(trim(req.args.mac || ''));
			if (!valid_camlan_ip(ip)) {
				return { code: 1, output: 'Target IP must be inside isolated Camera LAN (10.10.20.2 - 10.10.20.254).' };
			}
			if (cport < 1 || cport > 65535) {
				return { code: 1, output: 'Invalid camera port (1-65535).' };
			}
			// Reject opening a Web-UI proxy to a camera whose local Web UI is locked by NVR adoption
			let u_chk = cursor();
			let nvr_chk = u_chk.get_all('cctv_nvr') || {};
			u_chk.unload();
			for (let sname, sec in nvr_chk) {
				if (sec['.type'] != 'camera') continue;
				if (sec.cam_webui_locked == '1' && (sec.cam_ip == ip || source_has_ip(sec.source || '', ip))) {
					return { code: 1, output: 'Camera Web UI is locked by NVR adoption. Use Manage Camera or unadopt it first.' };
				}
			}
			if (mac && !match(mac, /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/)) {
				mac = '';
			}
			if (!mac) mac = lookup_mac_by_ip(ip);
			let slug = normalize_mac_slug(mac, ip);

			mkdir(NGINX_PROXY_DIR, 0755);
			let conf_path = `${NGINX_PROXY_DIR}/${slug}.conf`;
			let conf = build_nginx_proxy_conf(slug, mac, ip, cport);
			if (!writefile(conf_path, conf)) {
				return { code: 1, output: `Failed to write ${conf_path}` };
			}

			let chk = run_cmd('nginx -t -c /etc/nginx/nginx.conf');
			if (chk.code != 0) {
				unlink(conf_path);
				return { code: 1, output: 'Nginx config test failed: ' + chk.output };
			}

			let rel = run_cmd('/etc/init.d/nginx running && nginx -s reload || /etc/init.d/nginx start');
			return {
				code: rel.code,
				section: slug,
				mac_slug: slug,
				mac: mac,
				path: `/proxy/${slug}/`,
				dest_ip: ip,
				dest_port: cport,
				output: (rel.code == 0)
					? `Opened Nginx Web-UI proxy at /proxy/${slug}/ -> ${ip}:${cport} (camera remains 100% air-gapped).`
					: rel.output
			};
		}
	},

	close_cam_proxy: {
		args: { section: 'string' },
		call: function(req) {
			let sec = trim(req.args.section || 'ALL');
			let count = 0;

			if (sec == 'ALL') {
				let files = lsdir(NGINX_PROXY_DIR) || [];
				for (let fn in files) {
					if (!match(fn, /\.conf$/) || fn == '00-placeholder.conf') continue;
					if (unlink(`${NGINX_PROXY_DIR}/${fn}`)) count++;
				}
				// Clean up any legacy firewall DNAT proxy rules too
				let u = cursor();
				let fw_all = u.get_all('firewall') || {};
				let fw_del = [];
				for (let sname, s in fw_all) {
					if (s['.type'] == 'redirect' && substr(sname, 0, 14) == 'cctv_camproxy_') push(fw_del, sname);
				}
				u.unload();
				if (length(fw_del) > 0) {
					for (let d in fw_del) { run_cmd(`uci -q delete firewall.${d}`); count++; }
					run_cmd('uci commit firewall && /etc/init.d/firewall reload');
				}
			} else if (match(sec, /^[0-9a-zA-Z_-]+$/)) {
				if (unlink(`${NGINX_PROXY_DIR}/${sec}.conf`)) count++;
				if (substr(sec, 0, 14) == 'cctv_camproxy_') {
					run_cmd(`uci -q delete firewall.${sec} && uci commit firewall && /etc/init.d/firewall reload`);
					count++;
				}
			} else {
				return { code: 1, output: 'Invalid proxy identifier.' };
			}

			let rel = run_cmd('/etc/init.d/nginx running && nginx -s reload || true');
			return {
				code: 0,
				output: `Closed ${count} Nginx camera Web-UI proxy rule(s).`
			};
		}
	},

	quick_add_camera: {
		args: { name: 'string', source: 'string', transport: 'string', record: true, storage: 'string' },
		call: function(req) {
			let cfg = get_mounts();
			let name = replace(trim(req.args.name || ''), /[^A-Za-z0-9_-]/g, '');
			let src = sanitize_rtsp_source(trim(req.args.source || ''));
			let tr = req.args.transport || 'tcp';
			let storage = req.args.storage || 'pool';
			let rec = req.args.record ? '1' : '0';

			let sec_id = normalize_uci_sec(name, 32);
			if (length(name) == 0 || length(name) > 32 || !sec_id) {
				return { code: 1, output: 'Camera name must be 1-32 alphanumeric/underscore/dash characters (and not main, events, or remote).' };
			}
			if (!match(src, /^(rtsp|rtsps|rtmp|http|https|srt):\/\/\S+$/)) {
				return { code: 1, output: 'Source URL must start with rtsp://, rtsps://, rtmp://, http://, https://, or srt://.' };
			}
			if (tr != 'tcp' && tr != 'udp' && tr != 'automatic') tr = 'tcp';
			if (storage != 'pool' && storage != 'ssd' && storage != 'hdd') storage = 'pool';

			run_cmd(`uci set cctv_nvr.${sec_id}=camera`);
			run_cmd(`uci set cctv_nvr.${sec_id}.enabled='1'`);
			run_cmd(`uci set cctv_nvr.${sec_id}.name=${sh_quote(name)}`);
			run_cmd(`uci set cctv_nvr.${sec_id}.source=${sh_quote(src)}`);
			run_cmd(`uci set cctv_nvr.${sec_id}.transport=${sh_quote(tr)}`);
			run_cmd(`uci set cctv_nvr.${sec_id}.record=${sh_quote(rec)}`);
			run_cmd(`uci set cctv_nvr.${sec_id}.storage=${sh_quote(storage)}`);
			run_cmd(`uci set cctv_nvr.${sec_id}.segment='10m'`);
			run_cmd(`uci set cctv_nvr.${sec_id}.delete_after='0s'`);
			commit_cctv_nvr();
			let r = run_cmd('/etc/init.d/mediamtx restart');
			return {
				code: r.code,
				name: name,
				rtsp_port: cfg.rtsp_port,
				output: (r.code == 0)
					? `Added "${name}" and reloaded MediaMTX. Proxied Home LAN stream: rtsp://<NVR-IP>${cfg.rtsp_port == '554' ? '' : ':' + cfg.rtsp_port}/${name}`
					: r.output
			};
		}
	},

	set_cam_wifi: {
		args: { enabled: true, ssid: 'string', key: 'string', channel: 'string' },
		call: function(req) {
			let ssid = trim(req.args.ssid || '');
			let key = req.args.key || '';
			let chan = trim(req.args.channel || 'auto');
			let en = req.args.enabled ? '0' : '1';

			if (length(ssid) < 1 || length(ssid) > 32) {
				return { code: 1, output: 'Wi-Fi SSID must be 1 to 32 characters.' };
			}
			if (length(key) < 8 || length(key) > 63) {
				return { code: 1, output: 'WPA2 Password must be 8 to 63 characters.' };
			}
			if (chan != 'auto' && !match(chan, /^([1-9]|1[0-1])$/)) {
				return { code: 1, output: 'Channel must be "auto" or 1-11 (2.4 GHz).' };
			}

			let u = cursor();
			let wl_all = u.get_all('wireless') || {};
			let iface_sec = '';
			let dev_sec = 'radio0';
			for (let sname, sec in wl_all) {
				if (sec['.type'] == 'wifi-iface') {
					iface_sec = sname;
					dev_sec = sec.device || 'radio0';
					break;
				}
			}
			u.unload();

			if (!iface_sec || !match(iface_sec, /^[A-Za-z0-9_]+$/) || !match(dev_sec, /^[A-Za-z0-9_]+$/)) {
				return { code: 1, output: 'No valid 2.4 GHz Wi-Fi radio detected in /etc/config/wireless.' };
			}

			run_cmd(`uci set wireless.${dev_sec}.channel=${sh_quote(chan)}`);
			run_cmd(`uci -q delete wireless.${dev_sec}.disabled`);
			run_cmd(`uci set wireless.${iface_sec}.network='camlan'`);
			run_cmd(`uci set wireless.${iface_sec}.mode='ap'`);
			run_cmd(`uci set wireless.${iface_sec}.ssid=${sh_quote(ssid)}`);
			run_cmd(`uci set wireless.${iface_sec}.encryption='psk2'`);
			run_cmd(`uci set wireless.${iface_sec}.key=${sh_quote(key)}`);
			run_cmd(`uci set wireless.${iface_sec}.disabled=${en}`);
			run_cmd('uci commit wireless');
			writefile('/etc/cctv-nvr-wifi-init', '1\n');
			let r = run_cmd('/sbin/wifi reload');
			return {
				code: r.code,
				output: (r.code == 0)
					? `Camera Wi-Fi AP updated (SSID="${ssid}", Channel=${chan}, ${req.args.enabled ? 'ENABLED' : 'DISABLED'}, isolated on camlan).`
					: r.output
			};
		}
	},

	list_disks: {
		call: function() {
			let cfg = get_mounts();
			// Auto-rescan any 0-byte USB-SATA bridge (e.g. ASMedia ASM1153E slow SATA power-up)
			let rescanned = false;
			for (let dn in (lsdir('/sys/block') || [])) {
				if (!match(dn, /^sd[a-z]+$/)) continue;
				let sz = trim(readfile(`/sys/block/${dn}/size`) || '0');
				if (sz == '0') {
					writefile(`/sys/block/${dn}/device/rescan`, '1\n');
					rescanned = true;
				}
			}
			if (rescanned) run_cmd('sleep 1');
			let r = run_cmd('lsblk -J -b -o NAME,TYPE,SIZE,FSTYPE,MOUNTPOINT,MODEL,SERIAL,TRAN,ROTA,LABEL,UUID');
			let disks = [];
			if (r.code == 0 && length(r.output) > 0) {
				try {
					let j = json(r.output);
					for (let b in (j.blockdevices || [])) {
						if (!match(b.name || '', /^sd[a-z]+$/)) continue;
						let sm = run_cmd(`smartctl -n standby -H -A /dev/${b.name}`);
						if (index(sm.output, 'specify device type') >= 0 || index(sm.output, 'Unknown USB bridge') >= 0) {
							sm = run_cmd(`smartctl -d sat -n standby -H -A /dev/${b.name}`);
						}
						let power_state = 'ACTIVE';
						let health = 'N/A';
						let temp_c = null;
						if (index(sm.output, 'STANDBY') >= 0 || index(sm.output, 'SLEEP') >= 0) {
							power_state = 'STANDBY (Sleeping)';
							health = 'Sleeping';
						} else {
							if (index(sm.output, 'PASSED') >= 0 || index(sm.output, 'OK') >= 0)
								health = 'PASSED';
							else if (index(sm.output, 'FAILED') >= 0)
								health = 'FAILED';
							for (let sl in split(sm.output, '\n')) {
								if (index(sl, 'Temperature_Celsius') >= 0 || index(sl, 'Airflow_Temperature_Cel') >= 0) {
									let scols = split(trim(sl), /\s+/);
									if (length(scols) >= 10 && match(scols[9], /^[0-9]{1,3}$/)) {
										temp_c = int(scols[9]);
										break;
									}
								}
							}
						}
						b.power_state = power_state;
						b.smart_health = health;
						b.temp_c = temp_c;
						push(disks, b);
					}
				} catch (e) {}
			}
			return {
				disks: disks,
				pool_mount: cfg.pool,
				ssd_mount: cfg.ssd,
				hdd_mount: cfg.hdd,
				pool_df: df_info(cfg.pool),
				ssd_df: df_info(cfg.ssd),
				hdd_df: df_info(cfg.hdd)
			};
		}
	},

	disk_action: {
		args: { action: 'string', device: 'string', label: 'string' },
		call: function(req) {
			let act = req.args.action;
			let dev = req.args.device;
			if (!valid_sd_dev(dev)) {
				return { code: 1, output: 'Invalid or protected device name (only /dev/sd* allowed).' };
			}
			let dev_path = '/dev/' + dev;
			let cfg = get_mounts();

			if (act == 'unmount') {
				run_cmd('/etc/init.d/mediamtx stop');
				run_cmd('/etc/init.d/nvr-mergerfs stop');
				run_cmd('sync');
				let u = run_cmd(`umount ${sh_quote(dev_path)}`);
				run_cmd('/etc/init.d/nvr-mergerfs start');
				return { code: u.code, output: (u.code == 0) ? `Safely unmounted ${dev_path} (pool updated).` : u.output };
			}

			if (act == 'spindown') {
				let base = replace(dev, /[0-9]+$/, '');
				run_cmd('sync');
				let r1 = run_cmd(`hd-idle -t ${sh_quote(base)}`);
				if (r1.code != 0) {
					r1 = run_cmd(`smartctl -s standby,now /dev/${base}`);
					if (r1.code != 0) r1 = run_cmd(`smartctl -d sat -s standby,now /dev/${base}`);
				}
				return { code: r1.code, output: r1.output || `Sent standby command to /dev/${base}.` };
			}

			if (act == 'mount_ssd' || act == 'mount_hdd') {
				let target = (act == 'mount_ssd') ? cfg.ssd : cfg.hdd;
				mkdir(target, 0755);
				run_cmd('/etc/init.d/mediamtx stop');
				run_cmd('/etc/init.d/nvr-mergerfs stop');
				run_cmd(`umount ${sh_quote(dev_path)} 2>/dev/null || true`);
				run_cmd(`umount ${sh_quote(target)} 2>/dev/null || true`);
				let m = run_cmd(`mount -o noatime ${sh_quote(dev_path)} ${sh_quote(target)}`);
				if (m.code != 0) return m;
				mkdir(target + '/recordings', 0755);

				let uuid = trim(run_cmd(`blkid -s UUID -o value ${sh_quote(dev_path)}`).output);
				if (length(uuid) > 0) {
					let sec_name = (act == 'mount_ssd') ? 'nvr_ssd' : 'nvr_hdd';
					run_cmd(`uci set fstab.${sec_name}=mount`);
					run_cmd(`uci set fstab.${sec_name}.uuid=${sh_quote(uuid)}`);
					run_cmd(`uci set fstab.${sec_name}.target=${sh_quote(target)}`);
					run_cmd(`uci set fstab.${sec_name}.options='noatime'`);
					run_cmd(`uci set fstab.${sec_name}.enabled='1'`);
					run_cmd('uci commit fstab');
				}
				run_cmd('/etc/init.d/nvr-mergerfs start');
				run_cmd('/etc/init.d/mediamtx start');
				return { code: 0, output: `Mounted ${dev_path} at ${target} (UUID=${uuid}), refreshed mergerfs pool ${cfg.pool}, and started MediaMTX.` };
			}

			if (act == 'format_ext4') {
				let lbl = replace(req.args.label || 'NVR_DATA', /[^A-Za-z0-9_-]/g, '');
				if (length(lbl) == 0) lbl = 'NVR_DATA';
				if (length(lbl) > 16) lbl = substr(lbl, 0, 16);

				run_cmd('/etc/init.d/mediamtx stop');
				run_cmd('/etc/init.d/nvr-mergerfs stop');
				run_cmd('sync');
				let base = replace(dev, /[0-9]+$/, '');
				run_cmd(`for p in /dev/${base}*; do umount "$p" 2>/dev/null || true; done`);

				let fmt = run_cmd(`mkfs.ext4 -F -m 1 -L ${sh_quote(lbl)} ${sh_quote(dev_path)}`);
				run_cmd('sync');
				return {
					code: fmt.code,
					output: (fmt.code == 0)
						? `Formatted ${dev_path} as ext4 (label=${lbl}). You can now mount it as SSD Cache or HDD Archive.\n${fmt.output}`
						: `Format failed:\n${fmt.output}`
				};
			}

			return { code: 1, output: 'Unknown disk action' };
		}
	},

	get_timeline: {
		args: { camera: 'string', date: 'string' },
		call: function(req) {
			let cfg = get_mounts();
			let cam = replace(trim(req.args.camera || ''), /[^A-Za-z0-9_-]/g, '');
			let date_filter = trim(req.args.date || '');

			// Determine router timezone offset (e.g. +0000 -> +00:00) for accurate filename timestamps
			let tz_iso = 'Z';
			let tz_r = run_cmd('date +%z');
			let tz_m = match(trim(tz_r.output || ''), /^([+-][0-9]{2})([0-9]{2})$/);
			if (tz_m) tz_iso = `${tz_m[1]}:${tz_m[2]}`;

			// Collect configured enabled cameras
			let u = cursor();
			let nvr_all = u.get_all('cctv_nvr') || {};
			let cams = [];
			let cam_seen = {};
			for (let sname, sec in nvr_all) {
				if (sec['.type'] != 'camera') continue;
				let cname = sec.name || sname;
				if (sec.enabled != '1') continue;
				cam_seen[cname] = true;
				let caps = build_cam_capabilities(sec, null);
				push(cams, {
					section: sname,
					name: cname,
					record: (sec.record == '1'),
					cam_type: sec.cam_type || '',
					cam_platform: caps.platform,
					cam_model: caps.model,
					capabilities: caps,
					managed: (sec.cam_managed == '1'),
					webui_locked: (sec.cam_webui_locked == '1')
				});
			}
			u.unload();

			// Also discover any archived camera folders on SSD/HDD so old recordings stay searchable
			for (let t in ['ssd', 'hdd']) {
				let rdir = (t == 'ssd' ? cfg.ssd : cfg.hdd) + '/recordings';
				let dirs = lsdir(rdir);
				if (!dirs) continue;
				for (let dn in dirs) {
					if (dn == '.' || dn == '..' || cam_seen[dn]) continue;
					let dst = stat(rdir + '/' + dn);
					if (!dst || dst.type != 'directory') continue;
					cam_seen[dn] = true;
					push(cams, { section: '', name: dn, record: false, cam_type: 'archive', managed: false, webui_locked: false });
				}
			}

			if (!cam && length(cams) > 0) cam = cams[0].name;

			// 1. Query MediaMTX Playback API (:9996/list) on loopback (fast, immune to CORS/HTTPS)
			let spans = [];
			if (cam) {
				let pb = run_cmd(`uclient-fetch -qO- -T 3 ${sh_quote('http://127.0.0.1:' + cfg.playback_port + '/list?path=' + cam)}`);
				if (pb.code == 0 && length(pb.output) > 1 && substr(trim(pb.output), 0, 1) == '[') {
					try {
						let arr = json(pb.output);
						if (type(arr) == 'array') {
							for (let sp in arr) {
								if (sp && sp.start) {
									push(spans, {
										start: sp.start,
										duration: sp.duration || 0
									});
								}
							}
						}
					} catch (e) {}
				}
			}

			// 2. Scan SSD + HDD recordings for this camera (calendar dates, sizes & SSD/HDD tier tags)
			let files = [];
			let dates_map = {};
			if (cam) {
				for (let t in ['ssd', 'hdd']) {
					let base = (t == 'ssd' ? cfg.ssd : cfg.hdd) + '/recordings/' + cam;
					let entries = lsdir(base);
					if (!entries) continue;
					for (let fn in entries) {
						if (fn == '.' || fn == '..') continue;
						let st = stat(base + '/' + fn);
						if (!st || st.type != 'file') continue;
						let dm = match(fn, /^([0-9]{4}-[0-9]{2}-[0-9]{2})_([0-9]{2})-([0-9]{2})-([0-9]{2})/);
						let dstr = dm ? dm[1] : '';
						let iso = dm ? `${dm[1]}T${dm[2]}:${dm[3]}:${dm[4]}${tz_iso}` : '';
						if (dstr) dates_map[dstr] = (dates_map[dstr] || 0) + 1;
						push(files, {
							name: fn,
							tier: t,
							date: dstr,
							start_iso: iso,
							size: st.size || 0,
							mtime: st.mtime || 0
						});
					}
				}
			}
			sort(files, (a, b) => (a.name < b.name ? 1 : -1));
			let avail_dates = keys(dates_map);
			sort(avail_dates, (a, b) => (a < b ? 1 : -1));

			// Keep up to 400 most recent files matching optional date_filter (including neighbor day for TZ overlap)
			let out_files = files;
			if (date_filter && length(files) > 400) {
				out_files = filter(files, f => (f.date == date_filter));
			}
			if (length(out_files) > 400) out_files = slice(out_files, 0, 400);

			// 3. Load captured camera events (webhooks + ONVIF PullPoint) for this camera & date
			let ev_dir = resolve_events_dir(cfg);
			let ev_day = date_filter || (length(avail_dates) > 0 ? avail_dates[0] : utc_date_str(time()));
			let day_events = read_events_day(ev_dir, ev_day, cam, '', 200);

			return {
				camera: cam,
				cameras: cams,
				spans: spans,
				events: day_events,
				files: out_files,
				dates: avail_dates,
				tz_offset: tz_iso,
				ports: {
					rtsp: cfg.rtsp_port,
					webrtc: cfg.webrtc_port,
					hls: cfg.hls_port,
					playback: cfg.playback_port
				},
				now_epoch: time()
			};
		}
	},

	list_events: {
		args: { date: 'string', camera: 'string', type: 'string', limit: 100 },
		call: function(req) {
			let cfg = get_mounts();
			let edir = resolve_events_dir(cfg);
			let date_str = trim(req.args.date || '');
			let cam = trim(req.args.camera || '');
			let etype = lc(trim(req.args.type || ''));
			let lim = int(req.args.limit || 100);
			if (lim < 1) lim = 50;
			if (lim > 300) lim = 300;

			let dates = list_event_dates(edir);
			if (!date_str || !match(date_str, /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/)) {
				date_str = length(dates) > 0 ? dates[0] : utc_date_str(time());
			}
			let events = read_events_day(edir, date_str, cam, etype, lim);
			return {
				ok: true,
				date: date_str,
				dates: dates,
				events_dir: edir,
				playback_port: cfg.playback_port,
				events: events
			};
		}
	},

	ingest_test_event: {
		args: { camera: 'string', type: 'string', detail: 'string' },
		call: function(req) {
			let cfg = get_mounts();
			let edir = resolve_events_dir(cfg);
			mkdir(edir, 0755);
			let now = time();
			let cam = replace(trim(req.args.camera || 'cam1'), /[^A-Za-z0-9_-]/g, '_');
			if (!cam) cam = 'cam1';
			let etype = lc(trim(req.args.type || 'doorbell'));
			if (!match(etype, /^(doorbell|motion|person|sound|test)$/)) etype = 'test';
			let detail = substr(replace(trim(req.args.detail || 'LuCI test event'), /[\r\n]+/g, ' '), 0, 160);
			let day = utc_date_str(now);
			let ev = {
				id: sprintf('%d-test', now),
				ts: now,
				iso: utc_iso_str(now),
				camera: cam,
				type: etype,
				source: 'luci_test',
				detail: detail,
				snapshot: '',
				clip_start: utc_iso_str(now - 10),
				clip_duration: 30
			};
			let fh = open(`${edir}/${day}.jsonl`, 'a');
			if (!fh) return { ok: false, error: 'Cannot write event log in ' + edir };
			fh.write(sprintf('%J\n', ev));
			fh.close();
			return { ok: true, event: ev, events_dir: edir };
		}
	},

	list_recordings: {
		args: { tier: 'string', camera: 'string' },
		call: function(req) {
			let cfg = get_mounts();
			let tier = req.args.tier || 'all';
			let cam = req.args.camera || '';
			let files = [];
			if (tier == 'all' || tier == 'ssd') {
				let ssd_rec = cfg.ssd + '/recordings';
				if (stat(ssd_rec)) walk_recordings(ssd_rec, '', 'ssd', cam, files);
			}
			if (tier == 'all' || tier == 'hdd') {
				let hdd_rec = cfg.hdd + '/recordings';
				if (stat(hdd_rec)) walk_recordings(hdd_rec, '', 'hdd', cam, files);
			}
			sort(files, (a, b) => b.mtime - a.mtime);

			let total_bytes = 0;
			let cams_map = {};
			for (let f in files) {
				total_bytes += f.size;
				cams_map[f.camera] = (cams_map[f.camera] || 0) + 1;
			}
			let total_count = length(files);
			if (length(files) > 500) {
				files = slice(files, 0, 500);
			}
			return {
				total_count: total_count,
				total_bytes: total_bytes,
				cameras: keys(cams_map),
				files: files,
				playback_port: cfg.playback_port
			};
		}
	},

	delete_recordings: {
		args: { action: 'string', tier: 'string', files: [], days: 0, camera: 'string' },
		call: function(req) {
			let cfg = get_mounts();
			let act = req.args.action || '';
			let removed = 0;
			let failed = 0;

			function safe_base(t) {
				if (t == 'ssd') return realpath(cfg.ssd + '/recordings');
				if (t == 'hdd') return realpath(cfg.hdd + '/recordings');
				return null;
			}

			if (act == 'files') {
				let items = req.args.files || [];
				for (let it in items) {
					let base = safe_base(it.tier);
					let rel = it.rel_path || '';
					if (!base || !rel || index(rel, '..') >= 0 || substr(rel, 0, 1) == '/') {
						failed++;
						continue;
					}
					let full = realpath(base + '/' + rel);
					if (!full || substr(full, 0, length(base) + 1) != base + '/') {
						failed++;
						continue;
					}
					if (unlink(full)) removed++; else failed++;
				}
				return { code: 0, removed: removed, failed: failed, output: `Deleted ${removed} file(s) (${failed} failed).` };
			}

			if (act == 'older_than') {
				let days = int(req.args.days || 7);
				if (days < 0) days = 0;
				let cutoff = time() - (days * 86400);
				let tiers = (req.args.tier == 'ssd' || req.args.tier == 'hdd') ? [req.args.tier] : ['ssd', 'hdd'];
				for (let t in tiers) {
					let base = safe_base(t);
					if (!base) continue;
					let list = [];
					walk_recordings(base, '', t, req.args.camera || '', list);
					for (let f in list) {
						if (f.mtime <= cutoff) {
							if (unlink(base + '/' + f.rel_path)) removed++; else failed++;
						}
					}
				}
				return { code: 0, removed: removed, failed: failed, output: `Deleted ${removed} file(s) older than ${days} day(s).` };
			}

			if (act == 'purge_camera') {
				let cam = req.args.camera || '';
				if (!cam || index(cam, '..') >= 0 || index(cam, '/') >= 0) {
					return { code: 1, output: 'Invalid camera name.' };
				}
				let tiers = (req.args.tier == 'ssd' || req.args.tier == 'hdd') ? [req.args.tier] : ['ssd', 'hdd'];
				for (let t in tiers) {
					let base = safe_base(t);
					if (!base) continue;
					let list = [];
					walk_recordings(base, '', t, cam, list);
					for (let f in list) {
						if (unlink(base + '/' + f.rel_path)) removed++; else failed++;
					}
				}
				return { code: 0, removed: removed, failed: failed, output: `Purged ${removed} recording file(s) for camera "${cam}".` };
			}

			return { code: 1, output: 'Unknown delete action.' };
		}
	},

	get_logs: {
		call: function() {
			let r = run_cmd("logread | grep -iE 'mediamtx|cctv-nvr|nvr-tier|nvr-prune|nvr-mergerfs|hd-idle|ata[0-9]|sd[a-z]' | tail -n 100");
			return { logs: r.output || '(no matching NVR log lines yet)' };
		}
	},

	get_yaml: {
		call: function() {
			let redact = function(txt) {
				if (!txt) return '';
				return replace(txt, /(rtsps?:\/\/[^\/@:'"\s]+):[^@'"\s]+@/g, '$1:****@');
			};
			let active_y = redact(readfile('/etc/mediamtx/mediamtx.yml') || '');
			let custom_y = redact(readfile('/etc/mediamtx/mediamtx.custom.yml') || '');
			let u = cursor();
			let custom_en = (u.get('cctv_nvr', 'main', 'custom_yaml') == '1');
			u.unload();
			return {
				active_yaml: active_y,
				custom_yaml: custom_y,
				content: custom_y || active_y,
				custom_enabled: custom_en
			};
		}
	},

	save_custom_yaml: {
		args: { content: 'string', enable: true },
		call: function(req) {
			let content = req.args.content || '';
			if (length(content) < 10) return { code: 1, output: 'YAML content is empty.' };
			if (req.args.enable && match(content, /rtsps?:\/\/[^\/@:'"\s]+:\*\*\*\*@/)) {
				return { code: 1, output: 'Custom YAML still contains redacted ":****@" RTSP passwords. Replace them with real credentials before enabling raw YAML override.' };
			}
			writefile('/etc/mediamtx/mediamtx.custom.yml', content);
			chmod('/etc/mediamtx/mediamtx.custom.yml', 0600);
			let en = req.args.enable ? '1' : '0';
			run_cmd(`uci set cctv_nvr.main.custom_yaml=${en}`);
			commit_cctv_nvr();
			let r = run_cmd('/etc/init.d/mediamtx restart');
			return { code: r.code, output: (r.code == 0) ? 'Saved /etc/mediamtx/mediamtx.custom.yml and reloaded MediaMTX.' : r.output };
		}
	},

	fw_list_library: {
		call: function() {
			let store_dir = get_fw_store_dir();
			let catalog = fw_read_catalog(store_dir);
			let out = [];
			for (let img in catalog) {
				if (!img || !valid_fw_id(img.id)) continue;
				let fp = `${store_dir}/${img.id}.img`;
				let st = stat(fp);
				push(out, {
					id: img.id,
					platform: img.platform || '',
					mode: img.mode || '',
					target_model: img.target_model || '',
					version: img.version || '',
					filename: img.filename || '',
					size: img.size || (st ? st.size : 0),
					sha256: img.sha256 || '',
					uploaded_at: img.uploaded_at || 0,
					recommended: !!img.recommended,
					legacy_ok: !!img.legacy_ok,
					notes: img.notes || '',
					file_exists: !!(st && st.type == 'file')
				});
			}
			sort(out, (a, b) => (b.uploaded_at || 0) - (a.uploaded_at || 0));
			return {
				ok: true,
				store_dir: store_dir,
				free_mb: dir_free_mb(store_dir),
				images: out
			};
		}
	},

	fw_register_upload: {
		args: {
			tmp_path: 'string',
			filename: 'string',
			version: 'string',
			platform_hint: 'string',
			target_model: 'string',
			notes: 'string'
		},
		call: function(req) {
			let tmp_path = trim(req.args.tmp_path || '');
			if (tmp_path != FW_UPLOAD_TMP) {
				return { ok: false, error: `Invalid upload path (must be ${FW_UPLOAD_TMP}).` };
			}
			let filename = fw_sanitize_str(req.args.filename || 'firmware.bin', 120);
			filename = replace(filename, /^.*[\/\\]/, '');
			let version = fw_sanitize_str(req.args.version || '', 64);
			let hint = trim(req.args.platform_hint || 'auto');
			let target_model = trim(req.args.target_model || '');
			let notes = fw_sanitize_str(req.args.notes || '', 240);

			let info = fw_inspect_image(FW_UPLOAD_TMP, filename, hint, target_model);
			if (!info.ok) {
				unlink(FW_UPLOAD_TMP);
				return { ok: false, error: info.error };
			}

			let sh_r = run_cmd(`/usr/bin/sha256sum ${sh_quote(FW_UPLOAD_TMP)}`);
			let sha_m = match(trim(sh_r.output || ''), /^([0-9a-fA-F]{64})/);
			if (sh_r.code != 0 || !sha_m) {
				unlink(FW_UPLOAD_TMP);
				return { ok: false, error: 'Failed to compute SHA-256 checksum.' };
			}
			let sha256 = lc(sha_m[1]);
			let store_dir = get_fw_store_dir();
			let id = sprintf('fw_%d_%s', time(), substr(sha256, 0, 10));
			if (!valid_fw_id(id)) {
				unlink(FW_UPLOAD_TMP);
				return { ok: false, error: 'Internal firmware ID validation error.' };
			}
			let dest_path = `${store_dir}/${id}.img`;

			if (!fw_copy_file_stream(FW_UPLOAD_TMP, dest_path, info.size)) {
				unlink(FW_UPLOAD_TMP);
				return { ok: false, error: `Failed to store firmware image in ${store_dir}.` };
			}
			unlink(FW_UPLOAD_TMP);

			if (!version) {
				let v_guess = replace(filename, /\.(sq|squashfs|bin|img)$/i, '');
				version = fw_sanitize_str(v_guess || id, 64);
			}

			let entry = {
				id: id,
				platform: info.platform,
				mode: info.mode,
				target_model: info.target_model,
				version: version,
				filename: filename,
				size: info.size,
				sha256: sha256,
				uploaded_at: time(),
				recommended: false,
				legacy_ok: !!info.legacy_ok,
				notes: notes
			};

			let catalog = fw_read_catalog(store_dir);
			push(catalog, entry);
			if (!fw_write_catalog(store_dir, catalog)) {
				unlink(dest_path);
				return { ok: false, error: 'Failed to persist firmware catalog.json.' };
			}
			return { ok: true, image: entry };
		}
	},

	fw_set_recommended: {
		args: { id: 'string' },
		call: function(req) {
			let id = trim(req.args.id || '');
			if (!valid_fw_id(id)) return { ok: false, error: 'Invalid firmware ID.' };
			let store_dir = get_fw_store_dir();
			let catalog = fw_read_catalog(store_dir);
			let target = null;
			for (let img in catalog) {
				if (img && img.id == id) { target = img; break; }
			}
			if (!target) return { ok: false, error: 'Firmware image not found.' };
			for (let img in catalog) {
				if (img && img.platform == target.platform) {
					img.recommended = (img.id == id);
				}
			}
			if (!fw_write_catalog(store_dir, catalog)) {
				return { ok: false, error: 'Failed to update catalog.json.' };
			}
			return { ok: true, id: id, platform: target.platform };
		}
	},

	fw_delete_image: {
		args: { id: 'string' },
		call: function(req) {
			let id = trim(req.args.id || '');
			if (!valid_fw_id(id)) return { ok: false, error: 'Invalid firmware ID.' };
			if (is_fw_job_running()) {
				return { ok: false, error: 'Cannot delete firmware images while an OTA update job is running.' };
			}
			let store_dir = get_fw_store_dir();
			let catalog = fw_read_catalog(store_dir);
			let next = [];
			let found = false;
			for (let img in catalog) {
				if (img && img.id == id) { found = true; continue; }
				push(next, img);
			}
			if (!found) return { ok: false, error: 'Firmware image not found.' };
			unlink(`${store_dir}/${id}.img`);
			if (!fw_write_catalog(store_dir, next)) {
				return { ok: false, error: 'Failed to update catalog.json.' };
			}
			return { ok: true, id: id };
		}
	},

	fw_fleet_status: {
		call: function() {
			let store_dir = get_fw_store_dir();
			let catalog = fw_read_catalog(store_dir);
			let rec_by_plat = {};
			for (let img in catalog) {
				if (img && img.recommended && img.platform) {
					rec_by_plat[img.platform] = img;
				}
			}

			let u = cursor();
			let nvr_all = u.get_all('cctv_nvr') || {};
			u.unload();

			// Collect primary camera sections first so _sub companions sharing the same IP are deduplicated
			let primary_secs = [];
			let sub_secs = [];
			for (let sname, sec in nvr_all) {
				if (!sec || sec['.type'] != 'camera') continue;
				if (match(lc(sname), /[_-]sub$/)) push(sub_secs, sname);
				else push(primary_secs, sname);
			}
			sort(primary_secs);
			sort(sub_secs);

			let ordered = [];
			for (let s in primary_secs) push(ordered, s);
			for (let s in sub_secs) push(ordered, s);

			let seen_ips = {};
			let cameras = [];
			for (let sname in ordered) {
				let cam = load_managed_cam(sname);
				if (!cam) continue;
				if (seen_ips[cam.ip]) continue;

				let entry = null;
				if (cam.cam_type == 'thingino') {
					seen_ips[cam.ip] = true;
					entry = fw_probe_thingino_cam(cam);
				} else if (cam.cam_type == 'cctv_sd') {
					seen_ips[cam.ip] = true;
					entry = fw_probe_swann_cam(cam);
				} else {
					// Untyped UCI camera: probe Swann /api/adopt/info first, then Thingino /x/json-ota.cgi
					let sw_try = cctv_sd_http('GET', cam.ip, '/api/adopt/info', '', cam.user, cam.pass, 1500);
					if (sw_try.status == 200 && sw_try.json && (sw_try.json.model || sw_try.json.firmware)) {
						seen_ips[cam.ip] = true;
						entry = fw_probe_swann_cam(cam);
					} else {
						let th_try = thingino_http('GET', cam.ip, '/x/json-ota.cgi', '', '', cam.api_key, cam.user, cam.pass, 1500, cam.port);
						if (th_try.status == 200 && th_try.json && (th_try.json.platform == 'thingino-t23' || th_try.json.model)) {
							seen_ips[cam.ip] = true;
							entry = fw_probe_thingino_cam(cam);
						}
					}
				}

				if (entry) {
					let rec = rec_by_plat[entry.platform];
					entry.recommended_fw_id = (entry.ota_supported && rec) ? rec.id : '';
					entry.recommended_version = (entry.ota_supported && rec) ? rec.version : '';
					entry.recommended_sha256 = (entry.ota_supported && rec) ? rec.sha256 : '';
					entry.update_available = !!(entry.ota_supported && rec && (!entry.current_sha256 || lc(entry.current_sha256) != lc(rec.sha256)));
					entry.legacy_too_large = !!(entry.ota_supported && rec && entry.ota_mode == 'legacy_mtd3' && !rec.legacy_ok);
					push(cameras, entry);
				}
			}

			let rec_summary = {};
			for (let plat, img in rec_by_plat) {
				rec_summary[plat] = {
					id: img.id,
					version: img.version,
					sha256: img.sha256,
					mode: img.mode,
					legacy_ok: !!img.legacy_ok
				};
			}

			return {
				ok: true,
				cameras: cameras,
				recommended: rec_summary,
				job_running: is_fw_job_running(),
				active_job: read_fw_job_state()
			};
		}
	},

	fw_start_update: {
		args: { cameras: [], stop_on_error: true, dry_run: true },
		call: function(req) {
			if (is_fw_job_running()) {
				return { ok: false, error: 'A firmware update job is already running.' };
			}
			let targets = req.args.cameras;
			if (type(targets) != 'array' || length(targets) == 0) {
				return { ok: false, error: 'No target cameras specified.' };
			}
			if (length(targets) > 32) {
				return { ok: false, error: 'Maximum 32 cameras per batch job.' };
			}

			let store_dir = get_fw_store_dir();
			let catalog = fw_read_catalog(store_dir);
			let fw_by_id = {};
			for (let img in catalog) {
				if (img && valid_fw_id(img.id)) fw_by_id[img.id] = img;
			}

			let validated = [];
			let seen_sec = {};
			for (let it in targets) {
				if (type(it) != 'object') return { ok: false, error: 'Invalid camera update entry.' };
				let section = trim(it.section || '');
				let fw_id = trim(it.fw_id || '');
				if (!section || seen_sec[section]) {
					return { ok: false, error: `Invalid or duplicate camera section "${section}".` };
				}
				seen_sec[section] = true;

				let cam = load_managed_cam(section);
				if (!cam) return { ok: false, error: `Camera section "${section}" not found or has invalid LAN IP.` };
				if (!valid_fw_id(fw_id) || !fw_by_id[fw_id]) {
					return { ok: false, error: `Firmware "${fw_id}" not found in library.` };
				}
				let img = fw_by_id[fw_id];
				let img_path = `${store_dir}/${fw_id}.img`;
				let st = stat(img_path);
				if (!st || st.type != 'file') {
					return { ok: false, error: `Firmware binary missing on disk for "${fw_id}".` };
				}

				let cam_platform = '';
				if (cam.cam_type == 'thingino') {
					let th_live = thingino_http('GET', cam.ip, '/x/json-ota.cgi', '', '', cam.api_key, cam.user, cam.pass, 2000, cam.port);
					let j = (th_live.status == 200 && th_live.json) ? th_live.json : null;
					let dm = (j && j.model) || cam.cam_model || '';
					let dp = lc(trim((j && j.platform) || cam.cam_platform || ''));
					if (dp) cam_platform = dp;
					else if (match(lc(dm), /wyze|bulbcam|t41/)) cam_platform = 'wyze-bulbcam-t41nq';
					else if (match(lc(dm), /ak3918/)) cam_platform = 'open-ak3918';
					else if (match(lc(dm), /se3kpt|swann/)) cam_platform = 'swann-se3kpt';
					else cam_platform = 'thingino-t23';
				} else {
					let sw_try = cctv_sd_http('GET', cam.ip, '/api/adopt/info', '', '', '', 2000);
					if (sw_try.status == 401 && cam.pass) {
						sw_try = cctv_sd_http('GET', cam.ip, '/api/adopt/info', '', cam.user, cam.pass, 2000);
					}
					let ai = (sw_try.status == 200 && sw_try.json) ? sw_try.json : null;
					let ota_try = cctv_sd_http('GET', cam.ip, '/api/ota/status', '', cam.user, cam.pass, 2000);
					let ota = (ota_try.status == 200 && ota_try.json) ? ota_try.json : null;
					let resolved_p = resolve_adopt_platform(ai, ota, cam);
					if (resolved_p != 'unknown') {
						cam_platform = resolved_p;
					} else {
						let th_try = thingino_http('GET', cam.ip, '/x/json-ota.cgi', '', '', cam.api_key, cam.user, cam.pass, 2000, cam.port);
						if (th_try.status == 200 && th_try.json) {
							let dm = th_try.json.model || '';
							if (match(lc(dm), /wyze|bulbcam|t41/)) cam_platform = 'wyze-bulbcam-t41nq';
							else if (match(lc(dm), /ak3918/)) cam_platform = 'open-ak3918';
							else cam_platform = lc(trim(th_try.json.platform || 'thingino-t23'));
						}
					}
				}
				if (!cam_platform || cam_platform == 'unknown') {
					return { ok: false, error: `Cannot safely determine camera platform for "${cam.name}".` };
				}
				if (cam_platform != 'swann-se3kpt' && cam_platform != 'thingino-t23') {
					return {
						ok: false,
						error: `Cross-platform brick guard: NVR remote OTA is disabled for "${cam.name}" (${cam_platform}). Use the camera's own updater.`
					};
				}
				if (cam_platform != img.platform) {
					return {
						ok: false,
						error: `Cross-platform brick guard: camera "${cam.name}" is ${cam_platform}, but firmware "${img.version}" (${img.id}) is for ${img.platform}.`
					};
				}
				push(validated, {
					section: cam.section,
					fw_id: img.id,
					platform: cam_platform
				});
			}

			let w_st = stat(FW_WORKER_BIN);
			if (!w_st || w_st.type != 'file') {
				return { ok: false, error: `OTA worker binary missing at ${FW_WORKER_BIN}.` };
			}

			let job_id = sprintf('ota_%d_%s', time(), substr(hexenc(rand_bytes(4)), 0, 8));
			let spec = {
				job_id: job_id,
				store_dir: store_dir,
				stop_on_error: (req.args.stop_on_error !== false),
				dry_run: !!req.args.dry_run,
				created_at: time(),
				cameras: validated
			};
			let req_tmp = FW_JOB_REQ + '.tmp';
			if (!writefile(req_tmp, sprintf('%.2J\n', spec))) {
				return { ok: false, error: 'Failed to write job request file.' };
			}
			chmod(req_tmp, 0600);
			if (!rename(req_tmp, FW_JOB_REQ)) {
				unlink(req_tmp);
				return { ok: false, error: 'Failed to stage job request file.' };
			}

			system(['sh', '-c', `(${FW_WORKER_BIN} ${FW_JOB_REQ} </dev/null >/dev/null 2>&1 &)`]);
			return {
				ok: true,
				job_id: job_id,
				dry_run: !!req.args.dry_run,
				count: length(validated)
			};
		}
	},

	fw_job_status: {
		call: function() {
			return {
				ok: true,
				running: is_fw_job_running(),
				job: read_fw_job_state(),
				log: read_fw_job_log_tail()
			};
		}
	},

	fw_rollback_camera: {
		args: { section: 'string' },
		call: function(req) {
			if (is_fw_job_running()) {
				return { ok: false, error: 'Cannot trigger rollback while an OTA update job is running.' };
			}
			let cam = load_managed_cam(trim(req.args.section || ''));
			if (!cam) return { ok: false, error: 'Managed camera section not found.' };
			let ai_rb = cctv_sd_http('GET', cam.ip, '/api/adopt/info', '', cam.user, cam.pass, 2000);
			let rb_plat = resolve_adopt_platform((ai_rb.status == 200 && ai_rb.json) ? ai_rb.json : null, null, cam);
			if (cam.cam_type == 'thingino' || rb_plat != 'swann-se3kpt') {
				return { ok: false, error: `A/B rollback is only supported on dual-slot Swann SE3KPT cameras (detected: ${rb_plat}).` };
			}
			let st = cctv_sd_http('GET', cam.ip, '/api/ota/status', '', cam.user, cam.pass, 3000);
			if (st.status != 200 || !st.json) {
				return { ok: false, error: `Camera ${cam.ip} unreachable or auth error (HTTP ${st.status}).` };
			}
			if (!st.json.ab_mode) {
				return { ok: false, error: `Camera "${cam.name}" is not running in A/B dual-slot mode (rollback unavailable).` };
			}
			let rb = cctv_sd_http('POST', cam.ip, '/api/ota/rollback', '', cam.user, cam.pass, 4000);
			if (rb.status != 200) {
				let msg = (rb.json && (rb.json.error || rb.json.msg)) ? (rb.json.error || rb.json.msg) : `HTTP ${rb.status}`;
				return { ok: false, error: `Rollback rejected by camera: ${msg}` };
			}
			cctv_sd_http('POST', cam.ip, '/api/reboot', '', cam.user, cam.pass, 3000);
			return {
				ok: true,
				section: cam.section,
				name: cam.name,
				message: `Rollback triggered on "${cam.name}". Camera is rebooting into the previous A/B slot.`
			};
		}
	},

	add_thingino_camera: {
		args: {
			name: 'string',
			ip: 'string',
			user: 'string',
			pass: 'string',
			api_key: 'string',
			ota_only: true
		},
		call: function(req) {
			let name = trim(req.args.name || '');
			let ip = trim(req.args.ip || '');
			let user = trim(req.args.user || 'root');
			let pass = req.args.pass || '';
			let api_key = trim(req.args.api_key || '');
			let ota_only = (req.args.ota_only !== false);

			let sec_id = normalize_uci_sec(name, 24);
			if (!match(name, /^[A-Za-z0-9_-]{1,24}$/) || !sec_id) {
				return { ok: false, error: 'Camera name must be 1-24 alphanumeric, underscore, or dash characters (and not "main", "events", or "remote").' };
			}
			if (!valid_private_cam_ip(ip)) {
				return { ok: false, error: 'IP address must be a private LAN IPv4 address (10.x, 172.16-31.x, or 192.168.x).' };
			}

			let probe = thingino_http('GET', ip, '/x/json-ota.cgi', '', '', api_key, user, pass, 4000, 80);
			if (probe.status == 401 || probe.status == 403) {
				return { ok: false, error: `Authentication failed on ${ip} (HTTP ${probe.status}). Verify X-API-Key or username/password.` };
			}
			if (probe.status != 200 || !probe.json || probe.json.ok === false) {
				return { ok: false, error: `Could not reach Thingino OTA API (/x/json-ota.cgi) on ${ip} (HTTP ${probe.status}).` };
			}
			let info = probe.json;
			let model = fw_sanitize_str(info.model || THINGINO_DEFAULT_MODEL, 96);
			let info_plat = lc(trim(info.platform || ''));
			if ((info_plat && info_plat != 'thingino-t23') || match(lc(model), /wyze|bulbcam|t41|ak3918|se3kpt|swann/)) {
				return { ok: false, error: `Cross-platform brick guard: device "${model || info_plat}" is not a Thingino T23 camera.` };
			}

			run_cmd(`uci set cctv_nvr.${sec_id}=camera`);
			run_cmd(`uci set cctv_nvr.${sec_id}.name=${sh_quote(name)}`);
			run_cmd(`uci set cctv_nvr.${sec_id}.cam_type='thingino'`);
			run_cmd(`uci set cctv_nvr.${sec_id}.cam_platform='thingino-t23'`);
			run_cmd(`uci set cctv_nvr.${sec_id}.cam_ip=${sh_quote(ip)}`);
			run_cmd(`uci set cctv_nvr.${sec_id}.cam_user=${sh_quote(user || 'root')}`);
			if (length(pass) > 0) run_cmd(`uci set cctv_nvr.${sec_id}.cam_pass=${sh_quote(pass)}`);
			else run_cmd(`uci -q delete cctv_nvr.${sec_id}.cam_pass`);
			if (length(api_key) > 0) run_cmd(`uci set cctv_nvr.${sec_id}.cam_api_key=${sh_quote(api_key)}`);
			else run_cmd(`uci -q delete cctv_nvr.${sec_id}.cam_api_key`);
			run_cmd(`uci set cctv_nvr.${sec_id}.cam_model=${sh_quote(model)}`);
			run_cmd(`uci set cctv_nvr.${sec_id}.enabled=${ota_only ? "'0'" : "'1'"}`);
			run_cmd(`uci set cctv_nvr.${sec_id}.record='0'`);
			if (!ota_only) {
				let rtsp_src = `rtsp://${ip}:554/ch0`;
				run_cmd(`uci set cctv_nvr.${sec_id}.source=${sh_quote(rtsp_src)}`);
				run_cmd(`uci set cctv_nvr.${sec_id}.transport='tcp'`);
			}
			commit_cctv_nvr();
			if (!ota_only) {
				run_cmd('/etc/init.d/mediamtx restart');
			}

			return {
				ok: true,
				section: sec_id,
				name: name,
				ip: ip,
				platform: 'thingino-t23',
				model: model,
				model_name: fw_sanitize_str(info.model_name || model, 120),
				firmware: fw_sanitize_str(info.fw_version || info.firmware || '', 120),
				ota_only: ota_only
			};
		}
	}
};

return { 'luci.cctv_nvr': methods };
