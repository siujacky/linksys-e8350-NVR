#!/usr/bin/ucode
'use strict';
import { cursor } from 'uci';
import { lsdir, stat, unlink, popen } from 'fs';

const uci = cursor();
const hdd_mount = uci.get('cctv_nvr', 'main', 'hdd_mount') || '/mnt/hdd';
const max_pct = int(uci.get('cctv_nvr', 'main', 'prune_threshold') || '88');
const hdd_dir = hdd_mount + '/recordings';

function get_used_pct(path) {
	let p = popen(`df -P '${path}' 2>/dev/null`, 'r');
	if (!p) return -1;
	let out = p.read('all');
	p.close();
	let lines = split(trim(out), '\n');
	if (length(lines) < 2) return -1;
	let cols = split(lines[1], /\s+/);
	return int(replace(cols[4] || '', '%', ''));
}

function collect_files(dir, out) {
	let entries = lsdir(dir);
	if (!entries) return;
	for (let name in entries) {
		if (name == '.' || name == '..') continue;
		let full = dir + '/' + name;
		let st = stat(full);
		if (!st) continue;
		if (st.type == 'directory') {
			collect_files(full, out);
		} else if (st.type == 'file') {
			push(out, { path: full, mtime: st.mtime, size: st.size });
		}
	}
}

let used = get_used_pct(hdd_mount);
if (used < 0) {
	print(`HDD mount ${hdd_mount} not accessible.\n`);
	exit(1);
}
if (used < max_pct) {
	print(`HDD usage ${used}% is below ${max_pct}%; nothing pruned.\n`);
	exit(0);
}

let files = [];
collect_files(hdd_dir, files);
sort(files, (a, b) => a.mtime - b.mtime);

let removed = 0;
for (let f in files) {
	unlink(f.path);
	removed++;
	if (removed % 5 == 0 || removed == length(files)) {
		used = get_used_pct(hdd_mount);
		if (used < max_pct) break;
	}
}
print(`Pruned ${removed} oldest recording files; HDD usage now ${get_used_pct(hdd_mount)}%.\n`);
