import { label, meaning, size, percent } from './domain.js';
const call = globalThis.tanaoroshiCall, $ = (id) => document.getElementById(id);
let vols = [], at = { volume: null, path: null }, mode = 'list', seq = 0;

function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) { if (v === undefined || v === null) continue; if (k === 'on') n.addEventListener('click', v); else if (k in n) n[k] = v; else n.setAttribute(k, v); }
  n.append(...kids.flat().filter((x) => x !== null && x !== undefined)); return n;
}
const say = (t) => { $('status').textContent = t; };
const day = (t) => t ? new Intl.DateTimeFormat('ja-JP', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(t)) : '不明';
const num = (n) => new Intl.NumberFormat('ja-JP').format(n);
const key = (g) => el('span', { className: 'key g' + g, ariaHidden: 'true' });
const image = (v) => v.container !== null && v.container !== undefined;
const diskName = (v) => v.id === 'gad:/' ? 'gad の 1TB ディスク' : v.id === 'gad:sda1' ? 'gad の 2TB SSD' : image(v) ? v.container.split('/').pop() : v.id;

function merge(list) {
  const g = new Map();
  for (const v of list) for (const r of v.grades) { const o = g.get(r.grade) ?? { grade: r.grade, entries: 0, bytes: 0 }; o.entries += r.entries; o.bytes += r.bytes; g.set(r.grade, o); }
  return [4, 3, 2, 1, 0].map((n) => g.get(n) ?? { grade: n, entries: 0, bytes: 0 });
}
function bar(grades) {
  const total = grades.reduce((s, r) => s + r.bytes, 0) || 1;
  const n = el('div', { className: 'bar', role: 'img', ariaLabel: grades.map((r) => `${label(r.grade)} ${percent(r.bytes / total)}`).join('、') });
  for (const r of grades) if (r.bytes) { const s = el('span', { className: 'g' + r.grade, title: `${label(r.grade)}: ${size(r.bytes)}（${num(r.entries)} 件）\n${meaning(r.grade)}` }); s.style.flex = `${r.bytes} 0 0`; n.append(s); }
  return n;
}
function legend(grades) {
  const total = grades.reduce((s, r) => s + r.bytes, 0) || 1;
  return el('ul', { className: 'legend' }, grades.map((r) => el('li', { title: meaning(r.grade) }, key(r.grade), el('span', { textContent: label(r.grade) }), el('span', { textContent: size(r.bytes) }), el('span', { textContent: percent(r.bytes / total) }))));
}
/** Files the scan did not look into. Their size is counted; what is inside them is not known. */
function unopened(volumes) {
  const files = volumes.flatMap((v) => v.unopened ?? []);
  if (!files.length) return '';
  return el('details', {}, el('summary', { textContent: `中身を調べていないファイル ${num(files.length)} 個（${size(files.reduce((s, f) => s + f.bytes, 0))}）` }),
    el('ul', {}, files.slice(0, 20).map((f) => el('li', { textContent: `${f.path}（${size(f.bytes)}、${f.reason === 'encrypted' ? '暗号化' : 'イメージ'}）` }))));
}
function disks() {
  $('disks').replaceChildren(...vols.filter((v) => !image(v)).map((v) => {
    // An image on this disk is opened up: its contents are counted in place of the image file.
    const inside = vols.filter((x) => image(x) && x.container.startsWith(v.root.replace(/\/$/, '') + '/') && x.id.startsWith(v.id + '/'));
    const grades = merge(inside.length ? inside : [v]), bytes = grades.reduce((s, r) => s + r.bytes, 0);
    const unknown = grades.find((r) => r.grade === 0).bytes;
    return el('article', { className: 'disk' }, el('h2', { textContent: diskName(v) }),
      el('p', { className: 'big', textContent: percent(bytes ? 1 - unknown / bytes : null) }), el('p', { className: 'awai-muted awai-caption', textContent: inside.length ? `の来歴が判明（イメージ ${inside.length} 個の中身、${size(bytes)}）` : `の来歴が判明（${size(bytes)}）` }),
      bar(grades), legend(grades),
      el('p', { className: 'awai-muted awai-caption', textContent: `空き ${size(v.free)} / ${size(v.size)}・${num(inside.reduce((s, x) => s + x.coverage.entries, v.coverage.entries))} 件・${day(v.scannedAt)} に棚卸し${v.unreadable ? `・読めなかった場所 ${num(v.unreadable)} 件` : ''}` }),
      unopened([v, ...inside]),
      el('div', { className: 'row' }, el('button', { type: 'button', className: 'primary', textContent: '中を見る', on: () => go(v.id, v.root) })));
  }));
}
const volumeOf = (id) => vols.find((v) => v.id === id);
function crumbs() {
  const v = volumeOf(at.volume), out = [el('button', { type: 'button', textContent: 'ディスク一覧', on: () => home() })];
  const trail = [];
  if (image(v)) { const p = vols.find((x) => !image(x) && v.id.startsWith(x.id) && v.container.startsWith(x.root)); if (p) trail.push([diskName(p), p.id, p.root]); }
  trail.push([diskName(v), v.id, v.root]);
  const root = v.root.replace(/\/$/, ''); let here = root;
  for (const part of at.path.slice(root.length).split('/').filter(Boolean)) { here += '/' + part; trail.push([part, v.id, here]); }
  trail.forEach(([name, id, path], i) => out.push(el('span', { ariaHidden: 'true', textContent: '›' }), el('button', { type: 'button', textContent: name, 'aria-current': i === trail.length - 1 ? 'page' : null, on: () => go(id, path) })));
  $('crumbs').replaceChildren(...out);
}
function claims(list, where) {
  return el('ul', { className: 'claims' }, list.map((c) => el('li', {}, key(c.grade), el('p', { textContent: c.origin }), el('small', { textContent: [where ? c.path : null, c.label, c.at ? day(c.at) : null, c.issue, c.evidence].filter(Boolean).join('・') }))));
}
function detail(w) {
  const first = w.own[0] ?? w.above[0], v = volumeOf(w.volume), root = w.path === v.root; // a disk as a whole has no origin
  $('detail').replaceChildren(...[
    el('h2', { id: 'place-name', textContent: root ? diskName(v) : w.path.split('/').pop() }),
    root ? el('p', { textContent: `中身の ${percent(w.bytes ? 1 - w.unknownBytes / w.bytes : null)} は来歴がわかっています。` }) : el('p', {}, key(w.grade), ' ', el('strong', { textContent: w.said[0]?.origin ?? first?.origin ?? '来歴は不明です' })),
    root ? null : el('p', { className: 'awai-muted awai-caption', textContent: `${w.label}：${w.meaning}` }),
    el('dl', {}, [['大きさ', `${size(w.bytes)}${w.kind === 'フォルダー' ? `（${num(w.files)} ファイル、うち不明 ${size(w.unknownBytes)}）` : ''}`], ...(root ? [['棚卸し', day(w.scannedAt)]] : [['作成', day(w.created)], ['更新', day(w.modified)], ['所有者', w.owner ?? '不明']])].flatMap(([k, v]) => [el('dt', { textContent: k }), el('dd', { textContent: v })])),
    w.said.length ? el('ul', { className: 'claims' }, w.said.map((s) => el('li', {}, el('span'), el('p', { textContent: '書き足した来歴: ' + s.origin }), el('small', { textContent: `${s.path}・${day(s.at)}` })))) : null,
    w.own.length ? claims(w.own) : null,
    w.above.length ? el('details', { open: !w.own.length }, el('summary', { textContent: `上のフォルダーの記録（${w.above.length}）` }), claims(w.above, true)) : null,
    w.events.length ? el('ul', { className: 'claims' }, w.events.map((e) => el('li', {}, el('span'), el('p', { textContent: `${EVENTS[e.kind]}${e.was ? `（元: ${e.was}）` : ''}` }), el('small', { textContent: day(e.at) })))) : null,
    el('div', { className: 'row' }, el('button', { type: 'button', textContent: '来歴を書き足す', on: () => note(w) }))].filter(Boolean));
}
const EVENTS = { created: '増えた', changed: '変わった', moved: '移動した', removed: 'なくなった' };
function item(i, bytes = i.bytes, full = false) {
  const open = () => i.inside ? go(i.inside, volumeOf(i.inside).root) : go(at.volume, i.path);
  return el('li', {}, el('button', { type: 'button', on: open }, key(i.grade), el('span', { className: 'name', textContent: (full ? i.path : i.name) + (i.kind === 'd' && !full ? '/' : '') }), el('span', { className: 'size', textContent: size(bytes ?? 0) }),
    el('span', { className: 'from', textContent: [i.label, i.origin, i.inside ? 'イメージの中を見る' : null, i.kind === 'd' && i.unknownBytes && i.grade ? `不明 ${size(i.unknownBytes)}` : null].filter(Boolean).join('・') })));
}
async function go(volume, path, keep = false) {
  const my = ++seq;
  if (!keep) { mode = 'list'; $('q').value = ''; }
  say('読み込んでいます…');
  try {
    const w = await call('why', { volume, path });
    if (my !== seq) return;
    at = { volume, path: w.path };
    $('disks').hidden = $('supervise').hidden = $('activity').hidden = true; $('place').hidden = false; crumbs(); detail(w); await show(my, w.kind === 'フォルダー');
    if (my === seq) { say(''); if (!keep) scrollTo({ top: 0 }); }
  } catch (e) { if (my === seq) say(e.message); }
}
async function show(my, folder = true) {
  const q = $('q').value.trim();
  for (const m of ['list', 'gaps', 'history']) $('tab-' + m).setAttribute('aria-pressed', String(!q && mode === m));
  let rows = [], more = '';
  if (q) { const r = await call('find', { volume: at.volume, name: q }); rows = r.items.map((i) => item(i, i.bytes, true)); more = r.items.length === 100 ? '大きい順に 100 件まで表示しています。' : r.items.length ? '' : '見つかりません。'; }
  else if (mode === 'gaps') { const r = await call('gaps', { volume: at.volume }); rows = r.items.map((i) => item(i, i.unknownBytes, true)); more = r.items.length ? 'このディスクで、根拠が見つからない場所を大きい順に表示しています。' : '不明な場所はありません。'; }
  else if (mode === 'history') { const r = await call('history', { volume: at.volume }); rows = r.items.map((i) => el('li', {}, el('p', { textContent: `${EVENTS[i.kind]}　${size(i.size)}　${i.path}` }))); more = r.counts.length ? r.counts.map((c) => `${EVENTS[c.kind]} ${num(c.n)} 件`).join('、') : '比べる前回の棚卸しがまだありません。次の棚卸しから表示します。'; }
  else if (folder) { const r = await call('list', { volume: at.volume, path: at.path }); rows = r.items.map((i) => item(i)); more = r.total > r.items.length ? `${num(r.total)} 件のうち、大きい順に ${r.items.length} 件を表示しています。` : r.total ? '' : '空のフォルダーです。'; }
  if (my !== seq) return;
  $('items').replaceChildren(...rows); $('more').textContent = more;
}
async function refresh() { const my = ++seq; say('読み込んでいます…'); try { await show(my); if (my === seq) say(''); } catch (e) { if (my === seq) say(e.message); } }
function note(w) {
  const t = el('textarea', { id: 'origin', maxLength: 400, rows: 4, required: true }), d = el('dialog', { 'aria-labelledby': 'note-title' });
  const save = el('button', { type: 'button', className: 'primary', textContent: '書き足す', on: async () => {
    if (!t.value.trim()) { t.focus(); return; } save.disabled = true;
    try { const x = await call('record', { volume: w.volume, path: w.path, origin: t.value.trim() }); detail(x); d.close(); say('書き足しました。'); } catch (e) { err.textContent = e.message; save.disabled = false; } } });
  const err = el('p', { role: 'status' });
  d.append(el('h2', { id: 'note-title', textContent: '来歴を書き足す' }), el('p', { className: 'awai-muted awai-caption', textContent: w.path }), el('label', { htmlFor: 'origin', textContent: 'どこから来たか' }), t, err, el('div', { className: 'row' }, save, el('button', { type: 'button', textContent: 'やめる', on: () => d.close() })));
  d.addEventListener('close', () => d.remove()); document.body.append(d); d.showModal(); t.focus();
}
const LEVELS = { over: '上限を超過', busy: '片付けを優先', urgent: '最優先で片付け', low: '片付けを優先', watch: '理想より少ない', ok: '目標内', unknown: '測定できず' };
const STAGES = { remove: '外せる', merge: 'マージできる', 'finish-pr': 'PR を仕上げる', 'open-pr': 'PR を出す', push: 'push する', commit: '未コミットの変更がある', held: '今は触らない' };
const NEXT = { 'disk-cleanup-now': '空き容量を作ることを最優先にします。', 'disk-cleanup': '空き容量を作ることを優先します。', 'worktree-finish': 'worktree を終わらせること（push、PR、マージ）を優先します。', normal: '通常どおりです。' };
/** How much of the limit is in use, with the owner's target marked. */
function gauge(name, value, unit, max, mark, level, target) {
  const meter = el('div', { className: 'gauge', ariaHidden: 'true' }, el('span', { className: 'fill' }), el('span', { className: 'mark' }));
  meter.children[0].style.inlineSize = `${Math.min(100, ((value ?? 0) / max) * 100)}%`; meter.children[1].style.insetInlineStart = `${(mark / max) * 100}%`;
  return el('div', { className: 'measure' }, el('p', { textContent: name }), el('p', { className: 'big', textContent: value === null ? '不明' : `${num(value)} ${unit}` }), meter, el('p', { className: 'awai-muted awai-caption', textContent: `${LEVELS[level]}。${target}` }));
}
function supervise(r) {
  if (!r) return;
  const w = r.levels.worktrees, l = r.limits, stages = Object.entries(r.stages).filter(([, n]) => n);
  $('supervise').replaceChildren(el('article', { className: 'disk' }, el('h2', { textContent: '片付けの監督' }), el('p', { textContent: NEXT[r.priorities[0]] }),
    el('div', { className: 'measures' }, gauge('worktree', w.count, '件', Math.max(w.count ?? 0, l.worktrees.max * 2), l.worktrees.max, w.level, `平均 ${l.worktrees.mean} 件、最大 ${l.worktrees.max} 件`),
      ...r.disks.map((d, i) => gauge(d.name + ' の空き', d.freeGiB, 'GB', l.freeGiB.ideal * 1.2, l.freeGiB.mean, r.levels.disks[i].level, `理想 ${l.freeGiB.ideal} GB、最低 ${l.freeGiB.min} GB`))),
    el('details', {}, el('summary', { textContent: 'worktree の内訳' }), el('ul', { className: 'legend' }, stages.map(([s, n]) => el('li', {}, el('span', {}), el('span', { textContent: STAGES[s] }), el('span', {}), el('span', { textContent: `${num(n)} 件` }))))),
    el('p', { className: 'awai-muted awai-caption', textContent: `${day(r.at)} に測定${r.mean.readings > 1 ? `。1 週間の平均は worktree ${r.mean.worktrees} 件、Mac の空き ${r.mean.mac} GB、gad の空き ${r.mean.gad} GB` : ''}` })));
  $('supervise').hidden = false;
}
const RESOURCES = { cpu: ['CPU', 'cores', (n) => `${num(n)} コア`], memory: ['メモリ', 'memoryBytes', size], disk: ['ディスク', 'diskBytesPerSec', (n) => `${size(n)}/秒`], network: ['ネットワーク', 'networkBytesPerSec', (n) => `${size(n)}/秒`], energy: ['エネルギー', 'energy', num] };
const HOST = { urgent: '足りません', busy: '余裕が少ない', watch: '注意', ok: '余裕あり', unknown: '測定できず', unjudged: '上限が不明のため判定なし' };
function activity(r) {
  if (!r) return;
  const p = r.plan, e = r.energy, now = { cpu: r.cpu.free === null ? '不明' : `空き ${Math.round(r.cpu.free * 100)}%`, memory: `スワップ ${r.memory.swapUsedBytes === null ? '不明' : size(r.memory.swapUsedBytes)}`,
    disk: r.disk ? `${size(r.disk.readBytesPerSec + r.disk.writeBytesPerSec)}/秒` : '不明', network: r.network ? `${size(r.network.bytesPerSec)}/秒` : '不明', energy: e.batteryPercent === null ? 'バッテリーなし' : `バッテリー ${e.batteryPercent}%${e.onBattery ? '' : e.batteryMilliamps < 0 ? '（充電が追いつかない）' : ''}` };
  $('activity').replaceChildren(el('article', { className: 'disk' }, el('h2', { textContent: 'Mac の動作' }),
    el('p', { textContent: p.constraint === 'energy' ? 'いまの制約は電源です。バッテリーが減っています。' : p.constraint ? `いまの制約は${RESOURCES[p.constraint][0]}です。最も使っているのは ${p.users[p.constraint][0]?.name ?? '不明'}。` : '足りないものはありません。' }),
    el('div', { className: 'measures' }, Object.entries(RESOURCES).map(([k, [name, field, show]]) => el('div', { className: 'measure' }, el('p', { textContent: name }), el('p', { className: 'big', textContent: now[k] }), el('p', { className: 'awai-muted awai-caption', textContent: HOST[p.levels[k]] }),
      el('ol', { className: 'uses', ariaLabel: `${name}の使用が多い順` }, p.users[k].map((g) => el('li', {}, el('span', { textContent: g.name === 'macOS' ? 'macOS（その他）' : g.name }), el('span', { textContent: show(g[field]) }))))))),
    el('p', { className: 'awai-muted awai-caption', textContent: `${day(r.at)} に測定。ディスクの内訳は、${r.processes} 個中 ${r.readable} 個のプロセスの分です。` })));
  $('activity').hidden = false;
}
function home() { $('activity').hidden = !$('activity').childElementCount; seq++; $('disks').hidden = false; $('supervise').hidden = !$('supervise').childElementCount; $('place').hidden = true; say(''); }
for (const m of ['list', 'gaps', 'history']) $('tab-' + m).addEventListener('click', () => { mode = m; $('q').value = ''; refresh(); });
let timer; $('q').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(refresh, 400); });
try { vols = (await call('volumes', {})).volumes; disks(); say(vols.length ? '' : '台帳がまだありません。棚卸しを実行してください。'); } catch (e) { say(e.message); }
try { supervise((await call('supervise', {})).reading); } catch (e) { say(e.message); }
try { activity((await call('activity', {})).reading); } catch (e) { say(e.message); }
