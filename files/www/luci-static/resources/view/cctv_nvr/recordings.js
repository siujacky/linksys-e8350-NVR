'use strict';
'require view';
'require rpc';
'require ui';
'require dom';
'require cctv_nvr.apple_ui as apple';

var callListRecs = rpc.declare({ object: 'luci.cctv_nvr', method: 'list_recordings', params: ['tier', 'camera'], expect: {} });
var callDeleteRecs = rpc.declare({ object: 'luci.cctv_nvr', method: 'delete_recordings', params: ['action', 'tier', 'files', 'days', 'camera'], expect: {} });

function fmtDate(ts) {
	if (!ts) return '-';
	var d = new Date(ts * 1000);
	return d.toISOString().replace('T', ' ').substring(0, 19);
}

return view.extend({
	load: function() {
		apple.injectCss();
		return callListRecs('all', '');
	},

	doDelete: function(payload, label) {
		ui.showModal(_('Removing Media'), [
			E('p', { 'class': 'spinning' }, label + '...')
		]);
		return callDeleteRecs(
			payload.action, payload.tier || 'all',
			payload.files || [], payload.days || 0, payload.camera || ''
		).then(function(res) {
			ui.hideModal();
			var ok = !!(res && res.code === 0);
			ui.addNotification(null, E('p', {}, (res && res.output) || 'Done'), ok ? 'info' : 'danger');
			if (ok) setTimeout(function() { window.location.reload(); }, 900);
		}).catch(function(err) {
			ui.hideModal();
			ui.addNotification(null, E('p', {}, String(err)), 'danger');
		});
	},

	render: function(data) {
		apple.injectCss();
		var self = this;
		var d = data || {};
		var allFiles = d.files || [];
		var cameras = d.cameras || [];
		var activeTier = 'all';
		var activeCam = '';
		var searchQuery = '';
		var visibleCheckboxes = [];

		var tableWrap = E('div', {});
		var delSelBtn = E('button', {
			'class': 'nvr-btn nvr-btn-danger nvr-btn-sm',
			'click': function() {
				var chosen = visibleCheckboxes.filter(function(c) { return c.el.checked; }).map(function(c) {
					return { tier: c.item.tier, rel_path: c.item.rel_path };
				});
				if (chosen.length === 0) { alert('Select at least one recording first.'); return; }
				if (!confirm('Permanently delete ' + chosen.length + ' selected recording(s)?')) return;
				self.doDelete({ action: 'files', files: chosen }, 'Deleting ' + chosen.length + ' clips');
			}
		}, _('Delete Selected (0)'));

		function updateDelCount() {
			var n = visibleCheckboxes.filter(function(c) { return c.el.checked; }).length;
			delSelBtn.textContent = _('Delete Selected (') + n + ')';
		}

		function renderTable() {
			visibleCheckboxes = [];
			var filtered = allFiles.filter(function(f) {
				if (activeTier !== 'all' && f.tier !== activeTier) return false;
				if (activeCam && f.camera !== activeCam) return false;
				if (searchQuery && (f.name + ' ' + f.camera).toLowerCase().indexOf(searchQuery) < 0) return false;
				return true;
			});

			if (filtered.length === 0) {
				updateDelCount();
				dom.content(tableWrap, E('div', { 'class': 'nvr-empty' }, [
					E('strong', {}, _('No Matching Recordings')),
					allFiles.length === 0
						? _('No video segments found in /mnt/ssd/recordings or /mnt/hdd/recordings yet.')
						: _('Try clearing the search or tier filter above.')
				]));
				return;
			}

			var selectAll = E('input', {
				'type': 'checkbox',
				'change': function(ev) {
					visibleCheckboxes.forEach(function(cb) { cb.el.checked = ev.target.checked; });
					updateDelCount();
				}
			});

			var rows = filtered.map(function(f) {
				var cb = E('input', { 'type': 'checkbox', 'change': updateDelCount });
				visibleCheckboxes.push({ el: cb, item: f });

				var tierPill = f.tier === 'ssd'
					? E('span', { 'class': 'nvr-pill nvr-pill-blue' }, 'SSD')
					: E('span', { 'class': 'nvr-pill nvr-pill-gray' }, 'HDD');

				return E('tr', {}, [
					E('td', {}, cb),
					E('td', {}, tierPill),
					E('td', {}, E('strong', {}, f.camera)),
					E('td', {}, E('span', { 'class': 'nvr-code' }, f.name)),
					E('td', { 'style': 'font-variant-numeric:tabular-nums;color:var(--nvr-muted)' }, fmtDate(f.mtime)),
					E('td', { 'style': 'font-variant-numeric:tabular-nums' }, apple.fmtBytes(f.size)),
					E('td', { 'style': 'text-align:right' }, E('button', {
						'class': 'nvr-btn nvr-btn-danger nvr-btn-sm',
						'click': function() {
							if (!confirm('Delete ' + f.name + '?')) return;
							self.doDelete({ action: 'files', files: [{ tier: f.tier, rel_path: f.rel_path }] }, 'Deleting ' + f.name);
						}
					}, _('Delete')))
				]);
			});

			updateDelCount();
			dom.content(tableWrap, E('div', { 'class': 'nvr-table-wrap' }, E('table', { 'class': 'nvr-table' }, [
				E('thead', {}, E('tr', {}, [
					E('th', { 'width': '34px' }, selectAll),
					E('th', {}, _('Tier')),
					E('th', {}, _('Camera')),
					E('th', {}, _('Clip Filename')),
					E('th', {}, _('Recorded (UTC)')),
					E('th', {}, _('Size')),
					E('th', { 'style': 'text-align:right' }, _('Action'))
				])),
				E('tbody', {}, rows)
			])));
		}

		// Apple Segmented Control: All / SSD / HDD
		var segBtns = [];
		function makeSeg(id, label) {
			var b = E('button', {
				'type': 'button',
				'class': 'nvr-seg-btn' + (id === 'all' ? ' active' : ''),
				'click': function() {
					activeTier = id;
					segBtns.forEach(function(sb) { sb.classList.toggle('active', sb === b); });
					renderTable();
				}
			}, label);
			segBtns.push(b);
			return b;
		}
		var segBar = E('div', { 'class': 'nvr-segmented' }, [
			makeSeg('all', _('All Tiers')),
			makeSeg('ssd', _('SSD Cache')),
			makeSeg('hdd', _('HDD Archive'))
		]);

		var filterCamSelect = E('select', {
			'class': 'nvr-select',
			'change': function(ev) { activeCam = ev.target.value; renderTable(); }
		}, [E('option', { 'value': '' }, _('All Cameras'))].concat(
			cameras.map(function(c) { return E('option', { 'value': c }, c); })
		));

		var searchInput = E('input', {
			'type': 'text',
			'class': 'nvr-input',
			'placeholder': _('Search filename...'),
			'style': 'min-width:170px',
			'input': function(ev) { searchQuery = (ev.target.value || '').trim().toLowerCase(); renderTable(); }
		});

		var daysInput = E('input', { 'type': 'number', 'class': 'nvr-input', 'value': '7', 'min': '1', 'max': '365', 'style': 'width:76px' });
		var purgeCamSelect = E('select', { 'class': 'nvr-select' },
			[E('option', { 'value': '' }, _('Select Camera...'))].concat(
				cameras.map(function(c) { return E('option', { 'value': c }, c); })
			)
		);

		renderTable();

		return E('div', { 'class': 'nvr-apple' }, [
			E('div', { 'class': 'nvr-hero' }, [
				E('div', {}, [
					E('div', { 'style': 'display:flex;align-items:center;gap:10px;flex-wrap:wrap' }, [
						E('h2', { 'class': 'nvr-hero-title' }, _('Recordings & Cleanup')),
						E('span', { 'class': 'nvr-pill nvr-pill-blue' }, (d.total_count || 0) + ' clips · ' + apple.fmtBytes(d.total_bytes || 0))
					]),
					E('p', { 'class': 'nvr-hero-sub' },
						_('Browse clips across SSD Cache & HDD Archive') + (d.total_count > 500 ? _(' (showing newest 500)') : ''))
				]),
				E('div', { 'class': 'nvr-hero-actions' }, [
					E('button', { 'class': 'nvr-btn', 'click': function() { window.location.reload(); } }, _('Refresh'))
				])
			]),

			// Cleanup Actions Card
			E('div', { 'class': 'nvr-card' }, [
				E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between' }, [
					E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:10px;align-items:center' }, [
						segBar, filterCamSelect, searchInput
					]),
					delSelBtn
				]),
				E('div', { 'style': 'margin-top:12px;padding-top:12px;border-top:1px solid var(--nvr-divider);display:flex;flex-wrap:wrap;gap:16px;align-items:center' }, [
					E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap' }, [
						E('span', { 'style': 'font-size:13px;color:var(--nvr-muted)' }, _('Delete older than')),
						daysInput,
						E('span', { 'style': 'font-size:13px;color:var(--nvr-muted)' }, _('days')),
						E('button', {
							'class': 'nvr-btn nvr-btn-sm',
							'click': function() {
								var days = parseInt(daysInput.value, 10) || 7;
								if (!confirm('Delete ALL recordings older than ' + days + ' days across SSD & HDD?')) return;
								self.doDelete({ action: 'older_than', tier: 'all', days: days }, 'Deleting clips older than ' + days + 'd');
							}
						}, _('Clean Old Clips'))
					]),
					E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap' }, [
						E('span', { 'style': 'font-size:13px;color:var(--nvr-muted)' }, _('Purge camera:')),
						purgeCamSelect,
						E('button', {
							'class': 'nvr-btn nvr-btn-danger nvr-btn-sm',
							'click': function() {
								var cam = purgeCamSelect.value;
								if (!cam) { alert('Choose a camera first.'); return; }
								if (!confirm('PERMANENTLY DELETE ALL recordings for "' + cam + '"?')) return;
								self.doDelete({ action: 'purge_camera', tier: 'all', camera: cam }, 'Purging ' + cam);
							}
						}, _('Purge All'))
					])
				])
			]),

			// Clips Table Card
			E('div', { 'class': 'nvr-card' }, [tableWrap])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
