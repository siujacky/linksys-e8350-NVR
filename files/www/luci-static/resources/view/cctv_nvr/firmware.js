'use strict';
'require view';
'require rpc';
'require ui';
'require cctv_nvr.apple_ui as apple';

const callListLibrary    = rpc.declare({ object: 'luci.cctv_nvr', method: 'fw_list_library', expect: {} });
const callRegisterUpload = rpc.declare({ object: 'luci.cctv_nvr', method: 'fw_register_upload', params: ['tmp_path', 'filename', 'version', 'platform_hint', 'target_model', 'notes'], expect: {} });
const callSetRecommended = rpc.declare({ object: 'luci.cctv_nvr', method: 'fw_set_recommended', params: ['id'], expect: {} });
const callDeleteImage    = rpc.declare({ object: 'luci.cctv_nvr', method: 'fw_delete_image', params: ['id'], expect: {} });
const callFleetStatus    = rpc.declare({ object: 'luci.cctv_nvr', method: 'fw_fleet_status', expect: {} });
const callStartUpdate    = rpc.declare({ object: 'luci.cctv_nvr', method: 'fw_start_update', params: ['cameras', 'stop_on_error', 'dry_run'], expect: {} });
const callJobStatus      = rpc.declare({ object: 'luci.cctv_nvr', method: 'fw_job_status', expect: {} });
const callRollbackCamera = rpc.declare({ object: 'luci.cctv_nvr', method: 'fw_rollback_camera', params: ['section'], expect: {} });
const callAddThingino    = rpc.declare({ object: 'luci.cctv_nvr', method: 'add_thingino_camera', params: ['name', 'ip', 'user', 'pass', 'api_key', 'ota_only'], expect: {} });

const UPLOAD_TMP_PATH = '/tmp/nvr_cam_fw.upload';

function injectFirmwareCss() {
	if (document.getElementById('nvr-fw-view-css')) return;
	const style = document.createElement('style');
	style.id = 'nvr-fw-view-css';
	style.textContent = [
		'.nvr-sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}',
		'.nvr-fw-root button:focus-visible,.nvr-fw-root input:focus-visible,.nvr-fw-root select:focus-visible,.nvr-fw-root [tabindex="0"]:focus-visible{outline:2px solid var(--nvr-blue);outline-offset:2px}',
		'.nvr-fw-actions{display:flex;flex-wrap:wrap;gap:6px;align-items:center}',
		'.nvr-fw-subtext{display:block;font-size:12px;color:var(--nvr-muted);margin-top:2px}',
		'.nvr-fw-mono{font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:12px}',
		'.nvr-fw-sha-btn{display:inline-flex;align-items:center;gap:6px;padding:3px 9px;border-radius:8px;border:1px solid var(--nvr-border);background:var(--nvr-gray-bg);color:var(--nvr-text);font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:12px;cursor:pointer}',
		'.nvr-fw-sha-btn:hover{background:var(--nvr-blue-bg);color:var(--nvr-blue)}',
		'.nvr-fw-banner{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;padding:12px 16px;border-radius:12px;border:1px solid var(--nvr-border);background:var(--nvr-card-subtle);margin-bottom:14px;font-size:13.5px}',
		'.nvr-fw-banner[data-state="running"]{background:var(--nvr-blue-bg);border-color:rgba(0,113,227,0.35)}',
		'.nvr-fw-banner[data-state="done"]{background:var(--nvr-green-bg);border-color:rgba(52,199,89,0.35)}',
		'.nvr-fw-banner[data-state="failed"]{background:var(--nvr-red-bg);border-color:rgba(255,59,48,0.35)}',
		'.nvr-fw-job-list{display:flex;flex-direction:column;gap:10px;margin-bottom:14px}',
		'.nvr-fw-job-item{padding:12px 14px;border-radius:12px;border:1px solid var(--nvr-border);background:var(--nvr-card-subtle)}',
		'.nvr-fw-job-row{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px}',
		'.nvr-fw-progress{width:100%;height:8px;border-radius:980px;overflow:hidden;border:none;background:var(--nvr-gray-bg);accent-color:var(--nvr-blue)}',
		'.nvr-fw-progress::-webkit-progress-bar{background:var(--nvr-gray-bg);border-radius:980px}',
		'.nvr-fw-progress::-webkit-progress-value{background:var(--nvr-blue);border-radius:980px}',
		'.nvr-fw-progress::-moz-progress-bar{background:var(--nvr-blue);border-radius:980px}',
		'dialog.nvr-fw-dialog{padding:0;border:1px solid var(--nvr-border);border-radius:18px;background:var(--nvr-card);color:var(--nvr-text);max-width:520px;width:calc(100% - 32px);box-shadow:0 18px 48px rgba(0,0,0,0.28);overscroll-behavior:contain}',
		'dialog.nvr-fw-dialog::backdrop{background:rgba(0,0,0,0.52);backdrop-filter:blur(4px)}',
		'.nvr-fw-dlg-head{display:flex;align-items:center;justify-content:space-between;padding:16px 20px;border-bottom:1px solid var(--nvr-divider)}',
		'.nvr-fw-dlg-title{margin:0;font-size:17px;font-weight:700;color:var(--nvr-text)}',
		'.nvr-fw-dlg-body{padding:18px 20px;display:flex;flex-direction:column;gap:12px;font-size:13.5px;line-height:1.45}',
		'.nvr-fw-dlg-foot{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:8px;padding:14px 20px;border-top:1px solid var(--nvr-divider);background:var(--nvr-card-subtle)}',
		'.nvr-fw-field{display:flex;flex-direction:column;gap:4px}',
		'.nvr-fw-field label{font-size:12px;font-weight:600;color:var(--nvr-muted)}',
		'.nvr-fw-field input,.nvr-fw-field select{width:100%}',
		'.nvr-fw-check-row{display:flex;align-items:center;gap:8px;font-size:13px;color:var(--nvr-text)}',
		'.nvr-fw-warn-box{padding:10px 12px;border-radius:10px;background:var(--nvr-orange-bg);color:var(--nvr-orange);font-size:12.5px;font-weight:500}',
		'.nvr-fw-root pre code{background:transparent;color:inherit;padding:0;border:0;font:inherit}',
		'@media (prefers-reduced-motion: reduce){.nvr-fw-root *,.nvr-fw-root *::before,.nvr-fw-root *::after{animation-duration:0.01ms !important;transition-duration:0.01ms !important}}'
	].join('\n');
	document.head.appendChild(style);
}

function shortSha(sha) {
	const s = String(sha || '');
	return s.length > 12 ? (s.slice(0, 12) + '…') : (s || '—');
}

function fmtDate(epoch) {
	const n = Number(epoch || 0);
	if (!n) return '—';
	try {
		return new Date(n * 1000).toLocaleString();
	} catch (e) {
		return String(n);
	}
}

function platformBadge(plat) {
	if (plat === 'thingino-t23') {
		return E('span', { class: 'nvr-pill nvr-pill-purple' }, [_('Thingino T23')]);
	}
	if (plat === 'swann-se3kpt') {
		return E('span', { class: 'nvr-pill nvr-pill-blue' }, [_('Swann SE3KPT')]);
	}
	if (plat === 'wyze-bulbcam-t41nq') {
		return E('span', { class: 'nvr-pill nvr-pill-orange' }, [_('Wyze Bulb T41NQ')]);
	}
	if (plat === 'open-ak3918') {
		return E('span', { class: 'nvr-pill nvr-pill-orange' }, [_('Open AK3918')]);
	}
	return E('span', { class: 'nvr-pill nvr-pill-gray' }, [plat ? String(plat) : _('Unknown')]);
}

function modeBadge(img) {
	if (img.platform === 'thingino-t23') {
		return img.mode === 'full'
			? E('span', { class: 'nvr-pill nvr-pill-orange' }, [_('Full 8 MiB')])
			: E('span', { class: 'nvr-pill nvr-pill-green' }, [_('RootFS')]);
	}
	if (img.platform === 'swann-se3kpt') {
		return img.legacy_ok
			? E('span', { class: 'nvr-pill nvr-pill-green' }, [_('A/B & Legacy')])
			: E('span', { class: 'nvr-pill nvr-pill-orange' }, [_('A/B Only (>2 MiB)')]);
	}
	return E('span', { class: 'nvr-pill nvr-pill-gray' }, [String(img.mode || 'custom')]);
}

function otaModeLabel(cam) {
	if (cam.ota_mode === 'unsupported_platform') {
		return _('Local / USB / SD Updater Only');
	}
	if (cam.platform === 'thingino-t23') {
		const modes = Array.isArray(cam.ota_modes) && cam.ota_modes.length ? cam.ota_modes.join('/') : 'rootfs/full';
		return _('Sysupgrade (') + modes + ')';
	}
	if (cam.ota_mode === 'ab_slots') {
		const slot = cam.running_slot ? ('Slot ' + String(cam.running_slot).toUpperCase()) : 'A/B';
		const trial = (cam.try_slot && Number(cam.try_left || 0) > 0) ? (' · trial ' + cam.try_slot.toUpperCase() + ' (' + cam.try_left + ')') : '';
		return 'A/B · ' + slot + trial;
	}
	if (cam.ota_mode === 'legacy_mtd3') return _('Legacy mtd3 (RAM-staged)');
	if (cam.ota_mode === 'legacy_mtd3_unavailable') return _('Legacy (Update via SD once)');
	return String(cam.ota_mode || 'unknown');
}

function isValidPrivateIpv4(ip) {
	const m = /^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$/.exec(String(ip || '').trim());
	if (!m) return false;
	const a = Number(m[1]), b = Number(m[2]), c = Number(m[3]), d = Number(m[4]);
	if (a > 255 || b > 255 || c > 255 || d > 255) return false;
	if (`${a}.${b}.${c}.${d}` !== String(ip || '').trim()) return false;
	if (a === 10) return !(b === 0 && c === 0 && d === 0) && !(b === 255 && c === 255 && d === 255);
	if (a === 172 && b >= 16 && b <= 31) return !(b === 16 && c === 0 && d === 0) && !(b === 31 && c === 255 && d === 255);
	if (a === 192 && b === 168) return !(c === 0 && d === 0) && !(c === 255 && d === 255);
	return false;
}

function phasePill(phase) {
	const p = String(phase || 'queued');
	const map = {
		queued:      ['nvr-pill-gray',   _('Queued')],
		preflight:   ['nvr-pill-blue',   _('Preflight')],
		uploading:   ['nvr-pill-blue',   _('Uploading')],
		flashing:    ['nvr-pill-purple', _('Flashing')],
		rebooting:   ['nvr-pill-orange', _('Rebooting')],
		verifying:   ['nvr-pill-blue',   _('Verifying')],
		committing:  ['nvr-pill-purple', _('Committing')],
		done:        ['nvr-pill-green',  _('Done')],
		rolled_back: ['nvr-pill-orange', _('Rolled Back')],
		failed:      ['nvr-pill-red',    _('Failed')],
		skipped:     ['nvr-pill-gray',   _('Skipped')]
	};
	const info = map[p] || ['nvr-pill-gray', p];
	return E('span', { class: 'nvr-pill ' + info[0] }, [info[1]]);
}

function makeShaCopyButton(sha) {
	if (!sha) return E('span', { class: 'nvr-fw-subtext' }, ['—']);
	const tag = E('span', { style: 'font-family:inherit;font-size:11px;opacity:0.75' }, [_('Copy')]);
	return E('button', {
		type: 'button',
		class: 'nvr-fw-sha-btn',
		title: String(sha),
		'aria-label': _('Copy SHA-256 ') + String(sha),
		click: () => {
			if (navigator.clipboard && navigator.clipboard.writeText) {
				navigator.clipboard.writeText(String(sha)).then(() => {
					tag.textContent = _('Copied');
					window.setTimeout(() => { tag.textContent = _('Copy'); }, 1500);
				}).catch(() => {
					tag.textContent = _('Unavailable');
					window.setTimeout(() => { tag.textContent = _('Copy'); }, 1500);
				});
			} else {
				tag.textContent = _('No clipboard');
				window.setTimeout(() => { tag.textContent = _('Copy'); }, 1500);
			}
		}
	}, [E('span', {}, [shortSha(sha)]), tag]);
}

function guessVersionFromFilename(fname) {
	return String(fname || '')
		.replace(/^.*[\\/]/, '')
		.replace(/\.(sq|squashfs|bin|img)$/i, '')
		.slice(0, 64);
}

return view.extend({
	load: function() {
		apple.injectCss();
		injectFirmwareCss();
		return Promise.all([callListLibrary(), callFleetStatus(), callJobStatus()]);
	},

	render: function(data) {
		apple.injectCss();
		injectFirmwareCss();

		let libData   = data[0] || { store_dir: '/mnt/nvr/.fw_store', free_mb: 0, images: [] };
		let fleetData = data[1] || { cameras: [], recommended: {}, job_running: false };
		let jobData   = data[2] || { running: false, job: null, log: '' };

		const selectedFwBySec = {};
		let pollTimer = null;
		let isRefreshing = false;

		// Containers updated dynamically via replaceChildren()
		const kpiGrid        = E('div', { class: 'nvr-kpi-grid' });
		const libMetaEl      = E('p', { class: 'nvr-card-sub' });
		const libTbody       = E('tbody', {});
		const fleetTbody     = E('tbody', {});
		const jobBanner      = E('div', { class: 'nvr-fw-banner', role: 'status', 'aria-live': 'polite', 'data-state': 'idle' });
		const jobItemsWrap   = E('div', { class: 'nvr-fw-job-list' });
		const jobLogCode     = E('code', {});
		const rootEl         = E('div', { class: 'nvr-apple nvr-fw-root cbi-map' });

		// --- Native Dialog 1: Confirm Action Modal ---
		const confirmTitleEl = E('h4', { class: 'nvr-fw-dlg-title' }, [_('Confirm Action')]);
		const confirmBodyEl  = E('div', { class: 'nvr-fw-dlg-body' });
		const confirmOkBtn   = E('button', { type: 'button', class: 'nvr-btn nvr-btn-primary' }, [_('Confirm')]);
		const confirmCancel  = E('button', { type: 'button', class: 'nvr-btn' }, [_('Cancel')]);
		const confirmDlg     = E('dialog', { class: 'nvr-fw-dialog', 'aria-labelledby': 'nvr-fw-confirm-title' }, [
			E('div', { class: 'nvr-fw-dlg-head' }, [
				confirmTitleEl,
				E('button', { type: 'button', class: 'nvr-btn nvr-btn-sm', 'aria-label': _('Close dialog'), click: () => confirmDlg.close() }, ['×'])
			]),
			confirmBodyEl,
			E('div', { class: 'nvr-fw-dlg-foot' }, [confirmCancel, confirmOkBtn])
		]);
		confirmTitleEl.id = 'nvr-fw-confirm-title';

		let pendingConfirmFn = null;
		confirmCancel.addEventListener('click', () => {
			pendingConfirmFn = null;
			confirmDlg.close();
		});
		confirmOkBtn.addEventListener('click', () => {
			const fn = pendingConfirmFn;
			pendingConfirmFn = null;
			confirmDlg.close();
			if (fn) fn();
		});

		function openConfirm(opts) {
			confirmTitleEl.textContent = opts.title || _('Confirm Action');
			confirmBodyEl.replaceChildren(...(opts.nodes || []));
			confirmOkBtn.textContent = opts.okLabel || _('Confirm');
			confirmOkBtn.className = opts.danger ? 'nvr-btn nvr-btn-danger' : 'nvr-btn nvr-btn-primary';
			pendingConfirmFn = opts.onConfirm || null;
			confirmDlg.showModal();
		}

		// --- Native Dialog 2: Register Uploaded Firmware Modal ---
		let pendingUploadMeta = null;
		const regSummaryEl  = E('div', { class: 'nvr-fw-subtext' });
		const regVerInp     = E('input', { id: 'nvr-fw-reg-ver', type: 'text', class: 'nvr-input', maxlength: 64, required: true });
		const regPlatSel    = E('select', { id: 'nvr-fw-reg-plat', class: 'nvr-select' }, [
			E('option', { value: 'auto' }, [_('Auto-detect from binary header')]),
			E('option', { value: 'swann-se3kpt' }, [_('Swann SE3KPT (SquashFS)')]),
			E('option', { value: 'thingino-t23' }, [_('Thingino T23 (RootFS / Full 8 MiB)')])
		]);
		const regModelInp   = E('input', { id: 'nvr-fw-reg-model', type: 'text', class: 'nvr-input', maxlength: 96, placeholder: _('Auto (SWIFI-SE3KPT / cinnado_d1_...)') });
		const regNotesInp   = E('input', { id: 'nvr-fw-reg-notes', type: 'text', class: 'nvr-input', maxlength: 240, placeholder: _('Optional release notes') });
		const regErrEl      = E('div', { class: 'nvr-fw-warn-box', style: 'display:none', role: 'alert' });
		const regSubmitBtn  = E('button', { type: 'button', class: 'nvr-btn nvr-btn-primary' }, [_('Validate & Save to Library')]);
		const regDlg        = E('dialog', { class: 'nvr-fw-dialog', 'aria-labelledby': 'nvr-fw-reg-title' }, [
			E('div', { class: 'nvr-fw-dlg-head' }, [
				E('h4', { id: 'nvr-fw-reg-title', class: 'nvr-fw-dlg-title' }, [_('Register Uploaded Firmware')]),
				E('button', { type: 'button', class: 'nvr-btn nvr-btn-sm', 'aria-label': _('Close dialog'), click: () => regDlg.close() }, ['×'])
			]),
			E('div', { class: 'nvr-fw-dlg-body' }, [
				regSummaryEl,
				regErrEl,
				E('div', { class: 'nvr-fw-field' }, [E('label', { for: 'nvr-fw-reg-ver' }, [_('Version Label')]), regVerInp]),
				E('div', { class: 'nvr-fw-field' }, [E('label', { for: 'nvr-fw-reg-plat' }, [_('Target Platform')]), regPlatSel]),
				E('div', { class: 'nvr-fw-field' }, [E('label', { for: 'nvr-fw-reg-model' }, [_('Target Model (Optional)')]), regModelInp]),
				E('div', { class: 'nvr-fw-field' }, [E('label', { for: 'nvr-fw-reg-notes' }, [_('Notes (Optional)')]), regNotesInp])
			]),
			E('div', { class: 'nvr-fw-dlg-foot' }, [
				E('button', { type: 'button', class: 'nvr-btn', click: () => regDlg.close() }, [_('Cancel')]),
				regSubmitBtn
			])
		]);

		regSubmitBtn.addEventListener('click', () => {
			if (!pendingUploadMeta) return;
			regErrEl.style.display = 'none';
			const verStr = regVerInp.value.trim();
			if (!verStr) {
				regErrEl.textContent = _('Please enter a version label for this firmware image.');
				regErrEl.style.display = 'block';
				regVerInp.focus();
				return;
			}
			regSubmitBtn.disabled = true;
			callRegisterUpload(
				UPLOAD_TMP_PATH,
				pendingUploadMeta.name,
				verStr,
				regPlatSel.value,
				regModelInp.value.trim(),
				regNotesInp.value.trim()
			).then((res) => {
				regSubmitBtn.disabled = false;
				if (!res || !res.ok) {
					regErrEl.textContent = String((res && res.error) || _('Firmware validation failed.'));
					regErrEl.style.display = 'block';
					return;
				}
				regDlg.close();
				pendingUploadMeta = null;
				const img = res.image || {};
				ui.addNotification(null, E('p', {}, [
					_('Stored ') + String(img.version || img.filename || '') + ' (' + String(img.platform || '') + ' · ' + String(img.mode || '') + ', SHA-256 ' + shortSha(img.sha256) + ').'
				]), 'info');
				refreshAll();
			}).catch((err) => {
				regSubmitBtn.disabled = false;
				regErrEl.textContent = String((err && err.message) || err || _('Upload registration failed.'));
				regErrEl.style.display = 'block';
			});
		});

		// --- Native Dialog 3: Add Thingino Camera Modal ---
		const addNameInp   = E('input', { id: 'nvr-th-name', type: 'text', class: 'nvr-input', maxlength: 24, placeholder: 'cinnado1' });
		const addIpInp     = E('input', { id: 'nvr-th-ip', type: 'text', class: 'nvr-input', maxlength: 15, placeholder: '192.168.1.117' });
		const addKeyInp    = E('input', { id: 'nvr-th-key', type: 'password', class: 'nvr-input', autocomplete: 'off', placeholder: _('Preferred: Thingino X-API-Key') });
		const addUserInp   = E('input', { id: 'nvr-th-user', type: 'text', class: 'nvr-input', value: 'root', maxlength: 32 });
		const addPassInp   = E('input', { id: 'nvr-th-pass', type: 'password', class: 'nvr-input', autocomplete: 'off', placeholder: _('Used if X-API-Key is empty') });
		const addOtaChk    = E('input', { id: 'nvr-th-ota-only', type: 'checkbox', checked: true });
		const addErrEl     = E('div', { class: 'nvr-fw-warn-box', style: 'display:none', role: 'alert' });
		const addSubmitBtn = E('button', { type: 'button', class: 'nvr-btn nvr-btn-primary' }, [_('Verify & Register Camera')]);
		const addThinginoDlg = E('dialog', { class: 'nvr-fw-dialog', 'aria-labelledby': 'nvr-th-dlg-title' }, [
			E('div', { class: 'nvr-fw-dlg-head' }, [
				E('h4', { id: 'nvr-th-dlg-title', class: 'nvr-fw-dlg-title' }, [_('Add Thingino T23 Camera')]),
				E('button', { type: 'button', class: 'nvr-btn nvr-btn-sm', 'aria-label': _('Close dialog'), click: () => addThinginoDlg.close() }, ['×'])
			]),
			E('div', { class: 'nvr-fw-dlg-body' }, [
				E('div', { class: 'nvr-fw-subtext' }, [
					_('Connects over private LAN (CamLAN 10.10.20.x or Home LAN 192.168.x.x) and verifies GET /x/json-ota.cgi before saving. Credentials are stored mode 0600 on the NVR and never returned to the browser.')
				]),
				addErrEl,
				E('div', { class: 'nvr-fw-field' }, [E('label', { for: 'nvr-th-name' }, [_('Camera Name (UCI Section)')]), addNameInp]),
				E('div', { class: 'nvr-fw-field' }, [E('label', { for: 'nvr-th-ip' }, [_('Private LAN IP Address')]), addIpInp]),
				E('div', { class: 'nvr-fw-field' }, [E('label', { for: 'nvr-th-key' }, [_('X-API-Key (Recommended)')]), addKeyInp]),
				E('div', { class: 'nvr-fw-field' }, [E('label', { for: 'nvr-th-user' }, [_('WebUI Username (Fallback)')]), addUserInp]),
				E('div', { class: 'nvr-fw-field' }, [E('label', { for: 'nvr-th-pass' }, [_('WebUI Password (Fallback)')]), addPassInp]),
				E('label', { for: 'nvr-th-ota-only', class: 'nvr-fw-check-row' }, [
					addOtaChk,
					E('span', {}, [_('OTA-only management (keep disabled in MediaMTX RTSP)')])
				])
			]),
			E('div', { class: 'nvr-fw-dlg-foot' }, [
				E('button', { type: 'button', class: 'nvr-btn', click: () => addThinginoDlg.close() }, [_('Cancel')]),
				addSubmitBtn
			])
		]);

		addThinginoDlg.addEventListener('close', () => {
			addKeyInp.value = '';
			addPassInp.value = '';
		});

		addSubmitBtn.addEventListener('click', () => {
			addErrEl.style.display = 'none';
			const cname = addNameInp.value.trim();
			const cip = addIpInp.value.trim();
			if (!/^[A-Za-z0-9_-]{1,24}$/.test(cname)) {
				addErrEl.textContent = _('Camera name must be 1–24 letters, numbers, underscores, or dashes.');
				addErrEl.style.display = 'block';
				return;
			}
			if (!isValidPrivateIpv4(cip)) {
				addErrEl.textContent = _('Enter a valid private IPv4 address (10.x.x.x, 172.16-31.x.x, or 192.168.x.x).');
				addErrEl.style.display = 'block';
				return;
			}
			addSubmitBtn.disabled = true;
			callAddThingino(cname, cip, addUserInp.value.trim() || 'root', addPassInp.value, addKeyInp.value.trim(), !!addOtaChk.checked)
				.then((res) => {
					addSubmitBtn.disabled = false;
					if (!res || !res.ok) {
						addErrEl.textContent = String((res && res.error) || _('Failed to register Thingino camera.'));
						addErrEl.style.display = 'block';
						return;
					}
					addKeyInp.value = '';
					addPassInp.value = '';
					addThinginoDlg.close();
					ui.addNotification(null, E('p', {}, [
						_('Registered Thingino camera "') + String(res.name || cname) + '" (' + String(res.model_name || res.model || '') + ').'
					]), 'info');
					refreshAll();
				}).catch((err) => {
					addSubmitBtn.disabled = false;
					addErrEl.textContent = String((err && err.message) || err || _('Request failed.'));
					addErrEl.style.display = 'block';
				});
		});

		// --- Top & Card Action Buttons ---
		const uploadBtn = E('button', {
			id: 'nvr-fw-upload-btn',
			type: 'button',
			class: 'nvr-btn nvr-btn-primary',
			click: () => {
				ui.uploadFile(UPLOAD_TMP_PATH, null).then((reply) => {
					pendingUploadMeta = {
						name: String((reply && reply.name) || 'firmware.bin'),
						size: Number((reply && reply.size) || 0)
					};
					regSummaryEl.textContent = _('Uploaded ') + pendingUploadMeta.name + ' (' + apple.fmtBytes(pendingUploadMeta.size) + ') → ' + UPLOAD_TMP_PATH;
					regVerInp.value = guessVersionFromFilename(pendingUploadMeta.name);
					regPlatSel.value = 'auto';
					regModelInp.value = '';
					regNotesInp.value = '';
					regErrEl.style.display = 'none';
					regDlg.showModal();
					regVerInp.focus();
				}).catch((err) => {
					const msg = String((err && err.message) || err || '');
					if (msg && msg.indexOf('cancel') < 0 && msg.indexOf('Cancel') < 0) {
						ui.addNotification(null, E('p', {}, [_('Upload failed: ') + msg]), 'error');
					}
				});
			}
		}, [_('Upload Firmware (.sq / .bin)')]);

		const addThinginoBtn = E('button', {
			id: 'nvr-fw-add-thingino-btn',
			type: 'button',
			class: 'nvr-btn',
			click: () => {
				addErrEl.style.display = 'none';
				addThinginoDlg.showModal();
				addNameInp.focus();
			}
		}, [_('+ Add Thingino Camera')]);

		const refreshBtn = E('button', {
			id: 'nvr-fw-refresh-btn',
			type: 'button',
			class: 'nvr-btn',
			click: () => refreshAll()
		}, [_('Refresh Fleet')]);

		const updateAllBtn = E('button', {
			id: 'nvr-fw-update-all-btn',
			type: 'button',
			class: 'nvr-btn nvr-btn-primary',
			click: () => startRollingOutdated()
		}, [_('Update All Outdated (Rolling)')]);

		function startJob(camerasSpec, stopOnError, dryRun) {
			callStartUpdate(camerasSpec, stopOnError, dryRun).then((res) => {
				if (!res || !res.ok) {
					ui.addNotification(null, E('p', {}, [_('Could not start OTA job: ') + String((res && res.error) || 'unknown')]), 'error');
					return;
				}
				ui.addNotification(null, E('p', {}, [
					(dryRun ? _('Started non-destructive dry-run ') : _('Started OTA update job ')) + String(res.job_id || '') + '.'
				]), 'info');
				pollJobNow();
				ensurePolling();
			}).catch((err) => {
				ui.addNotification(null, E('p', {}, [_('OTA start error: ') + String((err && err.message) || err || 'unknown')]), 'error');
			});
		}

		function getEligibleBatch() {
			const cams = fleetData.cameras || [];
			const images = libData.images || [];
			const imgMap = {};
			images.forEach((im) => { if (im && im.file_exists !== false) imgMap[im.id] = im; });
			const batch = [];
			cams.forEach((c) => {
				if (!c.online || !c.update_available || !c.ota_supported) return;
				const chosenId = selectedFwBySec[c.section] || c.recommended_fw_id;
				const img = imgMap[chosenId];
				if (!img || img.platform !== c.platform) return;
				if (c.ota_mode === 'legacy_mtd3' && !img.legacy_ok) return;
				batch.push({ cam: c, img: img });
			});
			return batch;
		}

		function startRollingOutdated() {
			const batch = getEligibleBatch();
			if (!batch.length) {
				ui.addNotification(null, E('p', {}, [_('No eligible online outdated cameras with a compatible firmware selected.')]), 'info');
				return;
			}
			const stopChk = E('input', { id: 'nvr-fw-stop-err', type: 'checkbox', checked: true });
			const listNodes = batch.map((b) => E('li', {}, [
				E('strong', {}, [b.cam.name]), ' (' + b.cam.ip + ') → ',
				E('span', { class: 'nvr-fw-mono' }, [b.img.version + ' · ' + shortSha(b.img.sha256)])
			]));
			openConfirm({
				title: _('Start Rolling Batch Firmware Update?'),
				okLabel: _('Flash ') + batch.length + _(' Camera(s)'),
				nodes: [
					E('p', { style: 'margin:0' }, [_('Cameras will be updated sequentially one at a time. Each camera is verified online before moving to the next.')]),
					E('ul', { style: 'margin:0;padding-left:18px' }, listNodes),
					E('label', { for: 'nvr-fw-stop-err', class: 'nvr-fw-check-row' }, [
						stopChk,
						E('span', {}, [_('Stop batch immediately if any camera fails or rolls back')])
					])
				],
				onConfirm: () => {
					startJob(batch.map((b) => ({ section: b.cam.section, fw_id: b.img.id })), !!stopChk.checked, false);
				}
			});
		}

		function renderKpis() {
			const imgs = libData.images || [];
			const cams = fleetData.cameras || [];
			const onlineCount = cams.filter((c) => c.online).length;
			const outdatedCount = cams.filter((c) => c.online && c.update_available).length;
			const running = !!(jobData.running || (jobData.job && jobData.job.state === 'running'));
			const jobStateText = running
				? ((jobData.job && jobData.job.dry_run) ? _('Dry-Run Active') : _('Updating'))
				: (jobData.job ? (jobData.job.state === 'done' ? _('Last Job Done') : (jobData.job.state === 'failed' ? _('Last Job Failed') : _('Idle'))) : _('Idle'));

			kpiGrid.replaceChildren(
				E('div', { class: 'nvr-kpi' }, [
					E('div', { class: 'nvr-kpi-label' }, [_('Firmware Library')]),
					E('div', { class: 'nvr-kpi-value' }, [imgs.length + (imgs.length === 1 ? _(' Image') : _(' Images'))]),
					E('div', { class: 'nvr-kpi-meta' }, [String(libData.store_dir || '/mnt/nvr/.fw_store') + ' · ' + Number(libData.free_mb || 0) + ' MB free'])
				]),
				E('div', { class: 'nvr-kpi' }, [
					E('div', { class: 'nvr-kpi-label' }, [_('Managed Cameras')]),
					E('div', { class: 'nvr-kpi-value' }, [onlineCount + ' / ' + cams.length + _(' Online')]),
					E('div', { class: 'nvr-kpi-meta' }, [
						[
							cams.filter((c) => c.platform === 'swann-se3kpt').length + _(' Swann'),
							cams.filter((c) => c.platform === 'thingino-t23').length + _(' Thingino'),
							cams.filter((c) => c.platform === 'wyze-bulbcam-t41nq').length ? (cams.filter((c) => c.platform === 'wyze-bulbcam-t41nq').length + _(' Wyze')) : '',
							cams.filter((c) => c.platform !== 'swann-se3kpt' && c.platform !== 'thingino-t23' && c.platform !== 'wyze-bulbcam-t41nq').length ? (cams.filter((c) => c.platform !== 'swann-se3kpt' && c.platform !== 'thingino-t23' && c.platform !== 'wyze-bulbcam-t41nq').length + _(' Other')) : ''
						].filter(Boolean).join(' · ')
					])
				]),
				E('div', { class: 'nvr-kpi' }, [
					E('div', { class: 'nvr-kpi-label' }, [_('Fleet Status')]),
					E('div', { class: 'nvr-kpi-value' }, [outdatedCount > 0 ? (outdatedCount + _(' Outdated')) : _('Up to date')]),
					E('div', { class: 'nvr-kpi-meta' }, [_('Compared against recommended SHA-256 per platform')])
				]),
				E('div', { class: 'nvr-kpi' }, [
					E('div', { class: 'nvr-kpi-label' }, [_('OTA Worker')]),
					E('div', { class: 'nvr-kpi-value' }, [jobStateText]),
					E('div', { class: 'nvr-kpi-meta' }, [(jobData.job && jobData.job.job_id) ? ('Job ' + jobData.job.job_id) : _('Ready (LAN-only, 16 KiB stream)')])
				])
			);
		}

		function renderLibrary() {
			const imgs = libData.images || [];
			const running = !!jobData.running;
			libMetaEl.textContent = _('Store: ') + String(libData.store_dir || '/mnt/nvr/.fw_store') + ' · ' + Number(libData.free_mb || 0) + _(' MB available');

			if (!imgs.length) {
				libTbody.replaceChildren(E('tr', {}, [
					E('td', { colspan: 6, class: 'nvr-empty' }, [
						E('strong', {}, [_('No firmware images in library yet')]),
						_('Upload a Swann SquashFS (.sq) or Thingino T23 RootFS/Full (.squashfs / .bin) image to get started.')
					])
				]));
				return;
			}

			const rows = imgs.map((img) => {
				const actions = [];
				if (!img.recommended) {
					const recBtn = E('button', {
						type: 'button',
						class: 'nvr-btn nvr-btn-sm nvr-btn-soft-blue',
						disabled: running ? '' : null,
						click: () => {
							recBtn.disabled = true;
							callSetRecommended(img.id).then((res) => {
								recBtn.disabled = false;
								if (!res || !res.ok) {
									ui.addNotification(null, E('p', {}, [_('Failed: ') + String((res && res.error) || 'unknown')]), 'error');
									return;
								}
								refreshAll();
							}).catch((err) => {
								recBtn.disabled = false;
								ui.addNotification(null, E('p', {}, [_('Set recommended failed: ') + String((err && err.message) || err || 'unknown')]), 'error');
							});
						}
					}, [_('Set Recommended')]);
					actions.push(recBtn);
				}
				const delBtn = E('button', {
					type: 'button',
					class: 'nvr-btn nvr-btn-sm nvr-btn-danger',
					disabled: running ? '' : null,
					click: () => {
						openConfirm({
							title: _('Delete Firmware Image?'),
							okLabel: _('Delete Image'),
							danger: true,
							nodes: [
								E('p', { style: 'margin:0' }, [
									_('Permanently remove '),
									E('strong', {}, [String(img.version || img.filename)]),
									' (', E('span', { class: 'nvr-fw-mono' }, [shortSha(img.sha256)]), ') ',
									_('from the NVR firmware library?')
								])
							],
							onConfirm: () => {
								delBtn.disabled = true;
								callDeleteImage(img.id).then((res) => {
									delBtn.disabled = false;
									if (!res || !res.ok) {
										ui.addNotification(null, E('p', {}, [_('Delete failed: ') + String((res && res.error) || 'unknown')]), 'error');
										return;
									}
									refreshAll();
								}).catch((err) => {
									delBtn.disabled = false;
									ui.addNotification(null, E('p', {}, [_('Delete error: ') + String((err && err.message) || err || 'unknown')]), 'error');
								});
							}
						});
					}
				}, [_('Delete')]);
				actions.push(delBtn);

				return E('tr', {}, [
					E('td', {}, [
						E('div', { style: 'display:flex;align-items:center;gap:6px;flex-wrap:wrap' }, [
							E('strong', {}, [String(img.version || img.id)]),
							img.recommended ? E('span', { class: 'nvr-pill nvr-pill-green' }, [_('Recommended')]) : '',
							img.file_exists === false ? E('span', { class: 'nvr-pill nvr-pill-red' }, [_('Missing File')]) : ''
						]),
						E('span', { class: 'nvr-fw-subtext' }, [
							String(img.filename || '') + (img.notes ? (' — ' + img.notes) : '') + ' · ' + fmtDate(img.uploaded_at)
						])
					]),
					E('td', {}, [
						platformBadge(img.platform),
						E('span', { class: 'nvr-fw-subtext' }, [String(img.target_model || '')])
					]),
					E('td', {}, [modeBadge(img)]),
					E('td', { style: 'font-variant-numeric:tabular-nums' }, [apple.fmtBytes(img.size)]),
					E('td', {}, [makeShaCopyButton(img.sha256)]),
					E('td', {}, [E('div', { class: 'nvr-fw-actions' }, actions)])
				]);
			});
			libTbody.replaceChildren(...rows);
		}

		function renderFleet() {
			const cams = fleetData.cameras || [];
			const imgs = libData.images || [];
			const running = !!jobData.running;

			updateAllBtn.disabled = running || (getEligibleBatch().length === 0);

			if (!cams.length) {
				fleetTbody.replaceChildren(E('tr', {}, [
					E('td', { colspan: 6, class: 'nvr-empty' }, [
						E('strong', {}, [_('No managed cameras detected')]),
						_('Adopt a Swann camera in Camera Network & Setup or click "+ Add Thingino Camera" above.')
					])
				]));
				return;
			}

			const rows = cams.map((cam) => {
				const compatImgs = imgs.filter((im) => im.platform === cam.platform && im.file_exists !== false);
				let curSel = selectedFwBySec[cam.section];
				if (!curSel || !compatImgs.some((im) => im.id === curSel)) {
					const rec = compatImgs.find((im) => im.recommended);
					curSel = rec ? rec.id : (compatImgs.length ? compatImgs[0].id : '');
					selectedFwBySec[cam.section] = curSel;
				}

				const selId = 'nvr-fw-sel-' + String(cam.section).replace(/[^A-Za-z0-9_-]/g, '_');
				const selEl = E('select', {
					id: selId,
					class: 'nvr-select',
					style: 'min-width:190px;max-width:260px',
					disabled: (running || compatImgs.length === 0) ? '' : null,
					change: (ev) => {
						selectedFwBySec[cam.section] = ev.target.value;
						updateAllBtn.disabled = running || (getEligibleBatch().length === 0);
					}
				}, compatImgs.length ? compatImgs.map((im) => {
					const warn = (cam.ota_mode === 'legacy_mtd3' && !im.legacy_ok) ? ' [>2 MiB!]' : '';
					const recTag = im.recommended ? ' ★' : '';
					return E('option', { value: im.id, selected: (im.id === curSel) ? 'selected' : null }, [
						im.version + ' (' + im.mode + ')' + recTag + warn
					]);
				}) : [E('option', { value: '' }, [_('No matching firmware')])]);

				const getSelectedImg = () => compatImgs.find((im) => im.id === (selectedFwBySec[cam.section] || selEl.value));

				const statusPill = !cam.online
					? E('span', { class: 'nvr-pill nvr-pill-red' }, [E('span', { class: 'nvr-dot', 'aria-hidden': 'true' }), _('Offline')])
					: (cam.update_available
						? E('span', { class: 'nvr-pill nvr-pill-orange' }, [E('span', { class: 'nvr-dot', 'aria-hidden': 'true' }), _('Update available')])
						: E('span', { class: 'nvr-pill nvr-pill-green' }, [E('span', { class: 'nvr-dot', 'aria-hidden': 'true' }), _('Up to date')]));

				const canOta = !running && cam.online && cam.ota_supported && compatImgs.length > 0;

				const dryBtn = E('button', {
					type: 'button',
					class: 'nvr-btn nvr-btn-sm nvr-btn-soft-blue',
					disabled: !canOta ? '' : null,
					click: () => {
						const img = getSelectedImg();
						if (!img) return;
						startJob([{ section: cam.section, fw_id: img.id }], true, true);
					}
				}, [_('Dry-Run')]);

				const updBtn = E('button', {
					type: 'button',
					class: 'nvr-btn nvr-btn-sm nvr-btn-primary',
					disabled: !canOta ? '' : null,
					click: () => {
						const img = getSelectedImg();
						if (!img) return;
						const warnNodes = [];
						if (cam.ota_mode === 'legacy_mtd3') {
							if (!img.legacy_ok) {
								ui.addNotification(null, E('p', {}, [_('Selected image exceeds 2 MiB limit for legacy mtd3 cameras.')]), 'error');
								return;
							}
							warnNodes.push(E('div', { class: 'nvr-fw-warn-box' }, [
								_('Legacy mtd3 camera: image is staged in RAM, verified with SHA-256, and written to single-slot mtd3 with read-back verify before auto-reboot. Do not unplug power during flashing.')
							]));
						}
						if (img.platform === 'thingino-t23' && img.mode === 'full') {
							warnNodes.push(E('div', { class: 'nvr-fw-warn-box' }, [
								_('Full 8 MiB SPI flash mode: runs sysupgrade -x -B across boot/kernel/rootfs and reboots. Do not remove power until boot completes.')
							]));
						}
						openConfirm({
							title: _('Flash Firmware to ') + cam.name + '?',
							okLabel: _('Flash & Reboot'),
							nodes: [
								E('p', { style: 'margin:0' }, [
									_('Target camera: '), E('strong', {}, [cam.name]), ' (', E('span', { class: 'nvr-fw-mono' }, [cam.ip]), ') · ',
									otaModeLabel(cam)
								]),
								E('p', { style: 'margin:0' }, [
									_('Firmware: '), E('strong', {}, [img.version]), ' (', apple.fmtBytes(img.size), ') · SHA-256 ',
									E('span', { class: 'nvr-fw-mono' }, [shortSha(img.sha256)])
								]),
								...warnNodes
							],
							onConfirm: () => startJob([{ section: cam.section, fw_id: img.id }], true, false)
						});
					}
				}, [_('Update')]);

				const actBtns = [dryBtn, updBtn];
				if (cam.platform === 'swann-se3kpt' && cam.ab_mode) {
					const rbBtn = E('button', {
						type: 'button',
						class: 'nvr-btn nvr-btn-sm nvr-btn-danger',
						disabled: (running || !cam.online) ? '' : null,
						click: () => {
							openConfirm({
								title: _('Rollback ') + cam.name + _(' to Previous A/B Slot?'),
								okLabel: _('Rollback & Reboot'),
								danger: true,
								nodes: [
									E('p', { style: 'margin:0' }, [
										_('Triggers POST /api/ota/rollback followed by reboot on '),
										E('strong', {}, [cam.name]), ' (' + cam.ip + ').'
									])
								],
								onConfirm: () => {
									rbBtn.disabled = true;
									callRollbackCamera(cam.section).then((res) => {
										rbBtn.disabled = false;
										if (!res || !res.ok) {
											ui.addNotification(null, E('p', {}, [_('Rollback failed: ') + String((res && res.error) || 'unknown')]), 'error');
											return;
										}
										ui.addNotification(null, E('p', {}, [String(res.message || _('Rollback triggered.'))]), 'info');
										refreshAll();
									}).catch((err) => {
										rbBtn.disabled = false;
										ui.addNotification(null, E('p', {}, [_('Rollback error: ') + String((err && err.message) || err || 'unknown')]), 'error');
									});
								}
							});
						}
					}, [_('Rollback')]);
					actBtns.push(rbBtn);
				}

				return E('tr', {}, [
					E('td', {}, [
						E('strong', {}, [String(cam.name || cam.section)]),
						E('span', { class: 'nvr-fw-subtext nvr-fw-mono' }, [
							String(cam.ip || '') + (cam.enabled === false ? ' · OTA-only' : '')
						])
					]),
					E('td', {}, [
						platformBadge(cam.platform),
						E('span', { class: 'nvr-fw-subtext' }, [String(cam.model_name || cam.model || '')])
					]),
					E('td', {}, [
						E('div', {}, [String(cam.current_version || '—')]),
						E('span', { class: 'nvr-fw-subtext' }, [
							otaModeLabel(cam) + (cam.current_sha256 ? (' · ' + shortSha(cam.current_sha256)) : '')
						])
					]),
					E('td', {}, [
						statusPill,
						cam.error ? E('span', { class: 'nvr-fw-subtext' }, [String(cam.error)]) : ''
					]),
					E('td', {}, [
						E('label', { for: selId, class: 'nvr-sr-only' }, [_('Target firmware for ') + String(cam.name || cam.section)]),
						selEl
					]),
					E('td', {}, [E('div', { class: 'nvr-fw-actions' }, actBtns)])
				]);
			});
			fleetTbody.replaceChildren(...rows);
		}

		function renderJob() {
			const job = jobData.job;
			const running = !!jobData.running;
			const st = running ? 'running' : ((job && job.state) ? job.state : 'idle');
			jobBanner.setAttribute('data-state', st);

			if (!job) {
				jobBanner.replaceChildren(
					E('strong', {}, [_('Idle — No firmware update job has run yet')]),
					E('span', { class: 'nvr-fw-subtext', style: 'margin:0' }, [_('Select a camera above to run a non-destructive Dry-Run or push an OTA update.')])
				);
				jobItemsWrap.replaceChildren();
			} else {
				const heading = running
					? ((job.dry_run ? _('Dry-Run in progress') : _('OTA Update in progress')) + ' · ' + String(job.job_id || ''))
					: ((job.state === 'done' ? _('Completed') : _('Finished with errors')) + (job.dry_run ? _(' (Dry-Run)') : '') + ' · ' + String(job.job_id || ''));
				jobBanner.replaceChildren(
					E('div', {}, [
						E('strong', {}, [heading]),
						E('span', { class: 'nvr-fw-subtext' }, [String(job.summary || '')])
					]),
					E('span', { class: 'nvr-fw-subtext', style: 'margin:0' }, [
						job.finished_at ? (_('Finished ') + fmtDate(job.finished_at)) : (_('Started ') + fmtDate(job.started_at))
					])
				);

				const items = Array.isArray(job.items) ? job.items : [];
				jobItemsWrap.replaceChildren(...items.map((it) => {
					const pct = Math.max(0, Math.min(100, Number(it.percent || 0)));
					const byteInfo = it.total_bytes ? (apple.fmtBytes(it.bytes_sent || 0) + ' / ' + apple.fmtBytes(it.total_bytes)) : '';
					return E('div', { class: 'nvr-fw-job-item' }, [
						E('div', { class: 'nvr-fw-job-row' }, [
							E('div', {}, [
								E('strong', {}, [String(it.name || it.section)]),
								' ',
								E('span', { class: 'nvr-fw-mono', style: 'color:var(--nvr-muted)' }, [String(it.ip || '')]),
								it.target_version ? E('span', { class: 'nvr-fw-subtext' }, [_('Target: ') + String(it.target_version) + ' · ' + shortSha(it.target_sha256)]) : ''
							]),
							E('div', { class: 'nvr-fw-actions' }, [
								byteInfo ? E('span', { class: 'nvr-fw-mono', style: 'color:var(--nvr-muted)' }, [byteInfo]) : '',
								phasePill(it.phase),
								E('span', { class: 'nvr-fw-mono', style: 'min-width:36px;text-align:right;font-weight:600' }, [pct + '%'])
							])
						]),
						E('progress', {
							class: 'nvr-fw-progress',
							max: 100,
							value: pct,
							'aria-label': String(it.name || it.section) + _(' update progress')
						}),
						E('div', {
							class: 'nvr-fw-subtext',
							style: it.error ? 'color:var(--nvr-red);font-weight:500' : ''
						}, [String(it.error || it.message || '')])
					]);
				}));
			}

			jobLogCode.textContent = String(jobData.log || _('(No firmware update logs yet)'));
		}

		function renderAll() {
			renderKpis();
			renderLibrary();
			renderFleet();
			renderJob();
		}

		function refreshAll() {
			if (isRefreshing) return;
			isRefreshing = true;
			refreshBtn.disabled = true;
			Promise.all([callListLibrary(), callFleetStatus(), callJobStatus()]).then((res) => {
				isRefreshing = false;
				refreshBtn.disabled = false;
				libData = res[0] || libData;
				fleetData = res[1] || fleetData;
				jobData = res[2] || jobData;
				renderAll();
				if (jobData.running) ensurePolling();
			}).catch((err) => {
				isRefreshing = false;
				refreshBtn.disabled = false;
				ui.addNotification(null, E('p', {}, [_('Refresh failed: ') + String((err && err.message) || err || 'unknown')]), 'error');
			});
		}

		function stopPolling() {
			if (pollTimer !== null) {
				window.clearTimeout(pollTimer);
				pollTimer = null;
			}
		}

		function pollJobNow() {
			if (!rootEl.isConnected) {
				stopPolling();
				document.removeEventListener('visibilitychange', onVisChange);
				return;
			}
			callJobStatus().then((res) => {
				const wasRunning = !!jobData.running;
				jobData = res || jobData;
				renderKpis();
				renderJob();
				if (jobData.running) {
					if (!document.hidden && rootEl.isConnected) {
						stopPolling();
						pollTimer = window.setTimeout(pollJobNow, 1500);
					}
				} else {
					stopPolling();
					if (wasRunning) {
						refreshAll();
					}
				}
			}).catch(() => {
				stopPolling();
			});
		}

		function ensurePolling() {
			if (document.hidden || !rootEl.isConnected) return;
			stopPolling();
			pollTimer = window.setTimeout(pollJobNow, 1500);
		}

		function onVisChange() {
			if (!rootEl.isConnected) {
				stopPolling();
				document.removeEventListener('visibilitychange', onVisChange);
				return;
			}
			if (document.hidden) {
				stopPolling();
			} else if (jobData.running) {
				pollJobNow();
			}
		}

		document.addEventListener('visibilitychange', onVisChange);
		window.addEventListener('pagehide', () => {
			stopPolling();
			document.removeEventListener('visibilitychange', onVisChange);
		}, { once: true });

		rootEl.replaceChildren(
			E('div', { class: 'nvr-hero' }, [
				E('div', {}, [
					E('h2', { class: 'nvr-hero-title' }, [_('Firmware & OTA Updates')]),
					E('p', { class: 'nvr-hero-sub' }, [_('Centralized LAN-only firmware library and rolling OTA manager for Swann SE3KPT (A/B & legacy mtd3) and Thingino T23 cameras.')])
				]),
				E('div', { class: 'nvr-hero-actions' }, [refreshBtn, addThinginoBtn, uploadBtn])
			]),

			kpiGrid,

			E('div', { class: 'nvr-card' }, [
				E('div', { class: 'nvr-card-head' }, [
					E('div', {}, [
						E('h3', { class: 'nvr-card-title' }, [_('Firmware Library')]),
						libMetaEl
					]),
					E('div', { class: 'nvr-fw-actions' }, [
						E('button', {
							type: 'button',
							class: 'nvr-btn nvr-btn-soft-blue',
							click: () => uploadBtn.click()
						}, [_('Upload Image')])
					])
				]),
				E('div', { class: 'nvr-table-wrap', tabindex: '0', role: 'region', 'aria-label': _('Stored firmware library images') }, [
					E('table', { class: 'nvr-table' }, [
						E('caption', { class: 'nvr-sr-only' }, [_('Firmware images stored on the NVR')]),
						E('thead', {}, [
							E('tr', {}, [
								E('th', { scope: 'col' }, [_('Version & File')]),
								E('th', { scope: 'col' }, [_('Platform')]),
								E('th', { scope: 'col' }, [_('Mode')]),
								E('th', { scope: 'col' }, [_('Size')]),
								E('th', { scope: 'col' }, [_('SHA-256')]),
								E('th', { scope: 'col' }, [_('Actions')])
							])
						]),
						libTbody
					])
				])
			]),

			E('div', { class: 'nvr-card' }, [
				E('div', { class: 'nvr-card-head' }, [
					E('div', {}, [
						E('h3', { class: 'nvr-card-title' }, [_('Managed Camera Fleet')]),
						E('p', { class: 'nvr-card-sub' }, [_('Platform-locked target firmware selection prevents cross-platform flashing. Run Dry-Run first to verify checksum and header without writing flash.')])
					]),
					E('div', { class: 'nvr-fw-actions' }, [updateAllBtn])
				]),
				E('div', { class: 'nvr-table-wrap', tabindex: '0', role: 'region', 'aria-label': _('Managed camera fleet firmware status') }, [
					E('table', { class: 'nvr-table' }, [
						E('caption', { class: 'nvr-sr-only' }, [_('Managed Swann and Thingino cameras and firmware update actions')]),
						E('thead', {}, [
							E('tr', {}, [
								E('th', { scope: 'col' }, [_('Camera')]),
								E('th', { scope: 'col' }, [_('Platform & Model')]),
								E('th', { scope: 'col' }, [_('Installed')]),
								E('th', { scope: 'col' }, [_('Status')]),
								E('th', { scope: 'col' }, [_('Target Firmware')]),
								E('th', { scope: 'col' }, [_('Actions')])
							])
						]),
						fleetTbody
					])
				])
			]),

			E('div', { class: 'nvr-card' }, [
				E('div', { class: 'nvr-card-head' }, [
					E('div', {}, [
						E('h3', { class: 'nvr-card-title' }, [_('Live Update Progress & Audit Log')]),
						E('p', { class: 'nvr-card-sub' }, [_('Auto-polls every 1.5 s while an OTA job is active and pauses automatically when the tab is hidden.')])
					])
				]),
				jobBanner,
				jobItemsWrap,
				E('pre', { class: 'nvr-console', tabindex: '0', role: 'region', 'aria-label': _('Firmware update log') }, [jobLogCode])
			]),

			confirmDlg,
			regDlg,
			addThinginoDlg
		);

		renderAll();
		if (jobData.running) ensurePolling();

		return rootEl;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
