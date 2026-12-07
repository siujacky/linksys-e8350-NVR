'use strict';
'require view';
'require rpc';
'require ui';
'require cctv_nvr.apple_ui as apple';

var callListDisks = rpc.declare({ object: 'luci.cctv_nvr', method: 'list_disks', expect: {} });
var callDiskAction = rpc.declare({ object: 'luci.cctv_nvr', method: 'disk_action', params: ['action', 'device', 'label'], expect: {} });
var callServiceAction = rpc.declare({ object: 'luci.cctv_nvr', method: 'service_action', params: ['action'], expect: {} });
var SR_ONLY_STYLE = 'position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0';

function makeTierCard(title, sub, df) {
	var mounted = !!(df && df.mounted);
	return E('div', { 'class': 'nvr-kpi' }, [
		E('div', { 'style': 'display:flex;justify-content:space-between;align-items:center;gap:6px' }, [
			E('div', { 'class': 'nvr-kpi-label' }, title),
			mounted
				? E('span', { 'class': 'nvr-pill nvr-pill-green' }, [E('span', { 'class': 'nvr-dot' }), 'Mounted'])
				: E('span', { 'class': 'nvr-pill nvr-pill-gray' }, 'Unmounted')
		]),
		E('div', { 'class': 'nvr-kpi-value' }, mounted ? (df.used_pct + '% Used') : (df ? df.path : sub)),
		mounted ? apple.makeBar(df.used_pct) : '',
		E('div', { 'class': 'nvr-kpi-meta' }, mounted
			? (apple.fmtBytes((df.used_kb || 0) * 1024) + ' / ' + apple.fmtBytes((df.total_kb || 0) * 1024) + ' · ' + df.path)
			: sub)
	]);
}

return view.extend({
	load: function() {
		apple.injectCss();
		return callListDisks();
	},

	execDiskAction: function(action, dev, label, desc) {
		ui.showModal(_('Storage Operation'), [
			E('p', { 'class': 'spinning' }, desc + ' (/dev/' + dev + ')...')
		]);
		return callDiskAction(action, dev, label || '').then(function(res) {
			ui.hideModal();
			var ok = !!(res && res.code === 0);
			ui.addNotification(null, E('pre', {}, (res && res.output) ? res.output : (ok ? 'Done' : 'Action failed.')), ok ? 'info' : 'danger');
			if (ok) setTimeout(function() { window.location.reload(); }, 900);
		}).catch(function(err) {
			ui.hideModal();
			ui.addNotification(null, E('p', {}, String(err)), 'danger');
		});
	},

	execPoolAction: function(action, desc) {
		ui.showModal(_('Seamless Storage Pool'), [E('p', { 'class': 'spinning' }, desc + '...')]);
		return callServiceAction(action).then(function(res) {
			ui.hideModal();
			var ok = !!(res && res.code === 0);
			ui.addNotification(null, E('pre', {}, (res && res.output) ? res.output : 'Done'), ok ? 'info' : 'danger');
			if (ok) setTimeout(function() { window.location.reload(); }, 900);
		}).catch(function(err) {
			ui.hideModal();
			ui.addNotification(null, E('p', {}, String(err)), 'danger');
		});
	},

	confirmFormat: function(dev, model, sizeStr) {
		var self = this;
		var confirmInput = E('input', { 'id': 'nvr-fmt-confirm', 'type': 'text', 'class': 'cbi-input-text', 'placeholder': dev, 'style': 'width:180px' });
		var labelInput = E('input', { 'id': 'nvr-fmt-label', 'type': 'text', 'class': 'cbi-input-text', 'value': 'NVR_DATA', 'maxlength': '16', 'style': 'width:180px' });

		ui.showModal(_('Erase & Format Drive as ext4'), [
			E('p', { 'style': 'color:#d70015;font-weight:600' },
				_('All data on /dev/') + dev + ' (' + model + ', ' + sizeStr + _(') will be permanently erased.')),
			E('div', { 'class': 'nvr-form-grid', 'style': 'margin-top:10px' }, [
				E('label', { 'for': 'nvr-fmt-label' }, _('Volume Label')), labelInput,
				E('label', { 'for': 'nvr-fmt-confirm' }, _('Type "') + dev + _('" to confirm')), confirmInput
			]),
			E('div', { 'class': 'right', 'style': 'margin-top:14px' }, [
				E('button', { 'type': 'button', 'class': 'btn', 'click': ui.hideModal }, _('Cancel')), ' ',
				E('button', {
					'type': 'button',
					'class': 'btn cbi-button-negative',
					'click': function() {
						if (confirmInput.value.trim() !== dev) {
							alert('Type "' + dev + '" exactly to confirm formatting.');
							return;
						}
						ui.hideModal();
						self.execDiskAction('format_ext4', dev, labelInput.value.trim(), 'Formatting ext4');
					}
				}, _('Erase & Format ext4'))
			])
		]);
	},

	render: function(data) {
		apple.injectCss();
		var self = this;
		var d = data || {};
		var disks = d.disks || [];

		var driveBody;
		if (disks.length === 0) {
			driveBody = E('div', { 'class': 'nvr-empty' }, [
				E('strong', {}, _('No External eSATA or USB 3.0 Drives Detected')),
				_('Connect a powered eSATA or USB 3.0 SSD/HDD to your Linksys router and click Refresh. Internal NAND flash is protected and never shown here.')
			]);
		} else {
			var rows = [];
			disks.forEach(function(disk) {
				var parts = (disk.children && disk.children.length > 0) ? disk.children : [disk];
				parts.forEach(function(p) {
					var devName = p.name;
					var isMounted = !!(p.mountpoint && p.mountpoint.length > 0);
					var sizeStr = apple.fmtBytes(p.size);
					var model = (disk.model || 'External Drive').trim();
					var isHdd = !!disk.rota;
					var tran = (disk.tran || 'sata/usb').toUpperCase();

					var powerPill;
					if (disk.power_state && disk.power_state.indexOf('STANDBY') >= 0) {
						powerPill = E('span', { 'class': 'nvr-pill nvr-pill-purple' }, [E('span', { 'class': 'nvr-dot' }), 'Sleeping (Standby)']);
					} else {
						var healthTxt = (disk.smart_health || 'Active') + (disk.temp_c !== null && disk.temp_c !== undefined ? (' · ' + disk.temp_c + '°C') : '');
						var pCls = (disk.smart_health === 'FAILED') ? 'nvr-pill-red' : 'nvr-pill-green';
						powerPill = E('span', { 'class': 'nvr-pill ' + pCls }, [E('span', { 'class': 'nvr-dot' }), healthTxt]);
					}

					var btns = [];
					if (!isMounted) {
						btns.push(E('button', {
							'type': 'button',
							'class': 'nvr-btn nvr-btn-primary nvr-btn-sm',
							'click': function() { self.execDiskAction('mount_ssd', devName, '', 'Mounting as SSD Cache'); }
						}, _('Mount SSD')));
						btns.push(E('button', {
							'type': 'button',
							'class': 'nvr-btn nvr-btn-soft-blue nvr-btn-sm',
							'click': function() { self.execDiskAction('mount_hdd', devName, '', 'Mounting as HDD Archive'); }
						}, _('Mount HDD')));
					} else {
						btns.push(E('button', {
							'type': 'button',
							'class': 'nvr-btn nvr-btn-sm',
							'click': function() {
								if (!confirm('Safely stop recording and unmount /dev/' + devName + '?')) return;
								self.execDiskAction('unmount', devName, '', 'Safely unmounting');
							}
						}, _('Safe Unmount')));
					}
					if (isHdd) {
						btns.push(E('button', {
							'type': 'button',
							'class': 'nvr-btn nvr-btn-sm',
							'click': function() { self.execDiskAction('spindown', devName, '', 'Spinning down HDD'); }
						}, _('Sleep HDD')));
					}
					btns.push(E('button', {
						'type': 'button',
						'class': 'nvr-btn nvr-btn-danger nvr-btn-sm',
						'click': function() { self.confirmFormat(devName, model, sizeStr); }
					}, _('Format ext4')));

					rows.push(E('tr', {}, [
						E('td', {}, [
							E('strong', {}, '/dev/' + devName),
							p.label ? E('div', { 'style': 'font-size:12px;color:var(--nvr-muted)' }, p.label) : ''
						]),
						E('td', {}, [
							E('div', { 'style': 'font-weight:500' }, model),
							E('div', { 'style': 'margin-top:3px;display:flex;gap:5px' }, [
								E('span', { 'class': isHdd ? 'nvr-pill nvr-pill-gray' : 'nvr-pill nvr-pill-blue' }, isHdd ? 'HDD' : 'SSD'),
								E('span', { 'class': 'nvr-pill nvr-pill-gray' }, tran)
							])
						]),
						E('td', { 'style': 'font-variant-numeric:tabular-nums' }, [
							E('strong', {}, sizeStr),
							E('div', { 'style': 'font-size:12px;color:var(--nvr-muted)' }, p.fstype || 'Unformatted')
						]),
						E('td', {}, isMounted
							? E('span', { 'class': 'nvr-pill nvr-pill-green' }, p.mountpoint)
							: E('span', { 'class': 'nvr-pill nvr-pill-gray' }, _('Not Mounted'))),
						E('td', {}, powerPill),
						E('td', {}, E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:6px' }, btns))
					]));
				});
			});

			driveBody = E('div', {
				'class': 'nvr-table-wrap',
				'tabindex': '0',
				'role': 'region',
				'aria-label': _('Detected eSATA and USB 3.0 drives')
			}, E('table', { 'class': 'nvr-table' }, [
				E('caption', { 'style': SR_ONLY_STYLE }, _('Detected external eSATA and USB 3.0 storage drives')),
				E('thead', {}, E('tr', {}, [
					E('th', { 'scope': 'col' }, _('Device')),
					E('th', { 'scope': 'col' }, _('Drive & Bus')),
					E('th', { 'scope': 'col' }, _('Capacity / FS')),
					E('th', { 'scope': 'col' }, _('Mount')),
					E('th', { 'scope': 'col' }, _('Power & SMART')),
					E('th', { 'scope': 'col' }, _('Actions'))
				])),
				E('tbody', {}, rows)
			]));
		}

		return E('div', { 'class': 'nvr-apple' }, [
			E('div', { 'class': 'nvr-hero' }, [
				E('div', {}, [
					E('h2', { 'class': 'nvr-hero-title' }, _('Storage & Format')),
					E('p', { 'class': 'nvr-hero-sub' }, _('Seamless Single Folder (mergerfs) · SSD Hot Cache + Sleeping HDD Archive · Non-Waking SMART'))
				]),
				E('div', { 'class': 'nvr-hero-actions' }, [
					E('button', { 'type': 'button', 'class': 'nvr-btn nvr-btn-primary', 'click': function() { self.execPoolAction('pool_mount', 'Remounting Seamless Pool'); } }, _('Remount Pool')),
					E('button', { 'type': 'button', 'class': 'nvr-btn', 'click': function() { self.execPoolAction('run_tier', 'Moving SSD -> HDD'); } }, _('Move SSD → HDD')),
					E('button', { 'type': 'button', 'class': 'nvr-btn', 'click': function() { self.execPoolAction('rescan_disks', 'Rescanning eSATA & USB drives'); } }, _('Rescan Drives')),
					E('button', { 'type': 'button', 'class': 'nvr-btn', 'click': function() { window.location.reload(); } }, _('Refresh'))
				])
			]),

			E('div', { 'class': 'nvr-kpi-grid' }, [
				makeTierCard(_('Seamless Pool (mergerfs)'), _('Mount SSD and/or HDD below'), d.pool_df),
				makeTierCard(_('SSD Hot Cache'), _('All live writes land here first'), d.ssd_df),
				makeTierCard(_('HDD Cold Archive'), _('Sleeps via hd-idle until mover bursts'), d.hdd_df)
			]),

			E('div', { 'class': 'nvr-card' }, [
				E('div', { 'class': 'nvr-card-head' }, [
					E('div', {}, [
						E('h3', { 'class': 'nvr-card-title' }, _('Detected eSATA & USB 3.0 Drives')),
						E('p', { 'class': 'nvr-card-sub' }, _('SMART checks use "-n standby" so sleeping archive hard drives are never woken up'))
					]),
					E('button', {
						'type': 'button',
						'class': 'nvr-btn nvr-btn-danger nvr-btn-sm',
						'click': function() {
							if (!confirm('Stop MediaMTX and unmount the Seamless Pool (/mnt/nvr)?')) return;
							self.execPoolAction('pool_umount', 'Unmounting Pool');
						}
					}, _('Unmount Pool'))
				]),
				driveBody
			])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
