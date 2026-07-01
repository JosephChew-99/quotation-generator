#!/usr/bin/env node
// Mini quotation viewer — 零依赖 Node server。
// 扫描上一层目录（quotation generator/）里的 project folder，提供 3-pane viewer。
// 运行: node _viewer/server.js   然后开 http://localhost:4321

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');

const PORT = process.env.PORT || 4321;
const BASE_DIR = path.resolve(__dirname, '..'); // = quotation generator/

// 用来把报价单 HTML 转成 PDF 的浏览器（headless），取第一个存在的
const CHROME_CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser'
];
function findChrome() { return CHROME_CANDIDATES.find(p => fs.existsSync(p)) || null; }

// ---- helpers ----------------------------------------------------------------

// 只允许简单的 folder/file 名，挡 path traversal
function safeName(name) {
  return typeof name === 'string' && /^[A-Za-z0-9._-]+$/.test(name) && !name.includes('..');
}

function listProjects() {
  return fs.readdirSync(BASE_DIR, { withFileTypes: true })
    .filter(d => d.isDirectory() && !d.name.startsWith('_') && !d.name.startsWith('.')) // 跳过 _schema / _viewer / 隐藏目录
    .map(d => {
      const projectFile = path.join(BASE_DIR, d.name, 'project.json');
      let title = d.name;
      let totals = null;
      try {
        const p = JSON.parse(fs.readFileSync(projectFile, 'utf8'));
        title = p.title || d.name;
        totals = p.totals || null;
      } catch (_) { /* 没有 project.json 就用 folder 名 */ }
      return { id: d.name, title, totals };
    })
    .sort((a, b) => a.id.localeCompare(b.id));
}

function listModules(project) {
  const dir = path.join(BASE_DIR, project, 'modules');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter(f => f.endsWith('.json'))
    .map(f => {
      let module_id = '', name = f;
      try {
        const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
        module_id = j.module_id || '';
        name = j.name || f;
      } catch (_) { /* ignore parse error, still list file */ }
      return { file: f, module_id, name };
    })
    .sort((a, b) => a.file.localeCompare(b.file));
}

function readModule(project, file) {
  const fp = path.join(BASE_DIR, project, 'modules', file);
  return JSON.parse(fs.readFileSync(fp, 'utf8'));
}

function readProject(project) {
  const fp = path.join(BASE_DIR, project, 'project.json');
  return JSON.parse(fs.readFileSync(fp, 'utf8'));
}

// server-side HTML escape
function escHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// 数字加千分位；字符串（TBD / Actual Cost 等）原样输出
function fmt(n) {
  if (n == null || n === '') return '';
  if (typeof n === 'string') return escHtml(n);
  return Number(n).toLocaleString('en-US');
}

// 依 Excel 报价格式生成一页可打印的报价单 HTML
function buildQuotationHtml(project) {
  const p = readProject(project);
  const dayRate = p.inputs ? p.inputs.day_rate_rm : null;
  const riskPct = p.inputs ? p.inputs.risk_buffer_pct : null;
  const modules = (p.modules || []).map(rel =>
    JSON.parse(fs.readFileSync(path.join(BASE_DIR, project, rel), 'utf8')));

  let rows = '';
  for (const m of modules) {
    const num = String(m.module_id || '').replace(/^M/, '');
    rows += `<tr class="mod">
      <td colspan="4">Module ${escHtml(num)} — ${escHtml(m.name)}</td>
      <td class="num">${fmt(m.estimated_days)}</td>
      <td class="num">${fmt(m.price_rm)}</td>
    </tr>`;
    for (const f of (m.features || [])) {
      rows += `<tr>
        <td>${escHtml(f.no)}</td>
        <td>${escHtml(f.name)}</td>
        <td class="desc">${escHtml(f.description)}</td>
        <td>${escHtml(f.platform || '')}</td>
        <td class="num">${fmt(f.est_days)}</td>
        <td class="num">${fmt(f.price_rm)}</td>
      </tr>`;
    }
  }

  const t = p.totals || {};
  const totalsRows = `
    <tr class="subtotal">
      <td colspan="4">SUBTOTAL — Development + Deployment</td>
      <td class="num">${fmt(t.subtotal_days)}</td><td class="num">${fmt(t.subtotal_price_rm)}</td>
    </tr>
    <tr><td colspan="5">Risk Buffer</td><td class="num">${fmt(t.risk_buffer_rm || 0)}</td></tr>
    <tr class="total">
      <td colspan="5">TOTAL DEVELOPMENT + DEPLOYMENT (RM)</td>
      <td class="num">${fmt(t.total_price_rm)}</td>
    </tr>`;

  const sepRows = (p.separate_recurring || []).map(r =>
    `<tr><td>${escHtml(r.item)}</td><td class="desc">${escHtml(r.note)}</td><td class="num">${fmt(r.price_rm)}</td></tr>`
  ).join('');

  const phase2 = (p.phase_2_excluded || []).map(x => `<li>${escHtml(x)}</li>`).join('');
  const notes = (p.assumptions || []).map(x => `<li>${escHtml(x)}</li>`).join('');

  return `<!DOCTYPE html><html lang="zh"><head><meta charset="utf-8" />
<title>Quotation — ${escHtml(p.title || project)}</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; background: #f4f5f7; color: #1a1a1a;
    font: 12px/1.5 -apple-system, "PingFang SC", "Microsoft YaHei", Segoe UI, sans-serif; }
  .sheet { background: #fff; max-width: 800px; margin: 20px auto; padding: 28px 32px;
    box-shadow: 0 1px 6px rgba(0,0,0,.15); }
  .bar { position: sticky; top: 0; background: #222; color: #fff; padding: 10px 16px;
    display: flex; gap: 10px; align-items: center; justify-content: flex-end; }
  .bar button { background: #ffce54; color: #1a1400; border: none; border-radius: 6px;
    padding: 7px 16px; font-weight: 700; cursor: pointer; }
  .bar span { margin-right: auto; color: #bbb; font-size: 12px; }
  h1 { font-size: 18px; margin: 0 0 2px; }
  .vendor { color: #555; font-size: 12px; }
  .note { color: #888; font-size: 11px; margin: 6px 0 0; }
  .meta { font-size: 11px; color: #555; margin: 10px 0 14px; }
  table { width: 100%; border-collapse: collapse; margin: 8px 0 18px; }
  th, td { border: 1px solid #ccc; padding: 5px 8px; text-align: left; vertical-align: top; }
  th { background: #333; color: #fff; font-size: 10.5px; text-transform: uppercase; letter-spacing: .04em; }
  td.num { text-align: right; white-space: nowrap; }
  td.desc { color: #444; font-size: 11px; }
  tr.mod td { background: #ececec; font-weight: 700; }
  tr.subtotal td { background: #f6f6f6; font-weight: 700; }
  tr.total td { background: #fff7e0; font-weight: 800; font-size: 13px; }
  h2 { font-size: 12px; text-transform: uppercase; letter-spacing: .05em; color: #333;
    border-bottom: 2px solid #333; padding-bottom: 4px; margin: 22px 0 8px; }
  ul { margin: 6px 0 16px; padding-left: 20px; }
  li { margin: 3px 0; }
  @media print {
    body { background: #fff; }
    .bar { display: none; }
    .sheet { box-shadow: none; margin: 0; max-width: none; padding: 0; }
    tr { break-inside: avoid; }
    @page { size: A4; margin: 14mm; }
  }
</style></head>
<body>
  <div class="bar">
    <span>浏览器打印对话框里选「目的地 → 存储为 PDF」即可导出</span>
    <button onclick="window.print()">打印 / 存成 PDF</button>
  </div>
  <div class="sheet">
    <h1>QUOTATION — ${escHtml(p.title || project)}</h1>
    <div class="vendor">${escHtml(p.vendor || '')}</div>
    ${p.note ? `<div class="note">${escHtml(p.note)}</div>` : ''}
    <div class="meta">
      ${dayRate != null ? `Day Rate: RM ${fmt(dayRate)}/day` : ''}
      ${riskPct != null ? ` &nbsp;·&nbsp; Risk Buffer: ${escHtml(riskPct)}%` : ''}
    </div>

    <table>
      <thead><tr>
        <th style="width:38px">No.</th><th>Feature</th><th>Description / Remarks</th>
        <th style="width:88px">Platform</th><th style="width:56px">Est. Days</th><th style="width:78px">Price (RM)</th>
      </tr></thead>
      <tbody>${rows}${totalsRows}</tbody>
    </table>

    ${sepRows ? `<h2>另计 / Separate &amp; Recurring</h2>
    <table><thead><tr><th>Item</th><th>Remarks</th><th style="width:100px">Price (RM)</th></tr></thead>
    <tbody>${sepRows}</tbody></table>` : ''}

    ${phase2 ? `<h2>Phase 2（另行报价，不含在上方总价）</h2><ul>${phase2}</ul>` : ''}
    ${notes ? `<h2>假设与提醒</h2><ul>${notes}</ul>` : ''}
  </div>
</body></html>`;
}

function sendJson(res, code, data) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

// ---- server -----------------------------------------------------------------

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const parts = url.pathname.split('/').filter(Boolean);

  try {
    // GET /
    if (url.pathname === '/' || url.pathname === '/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(HTML);
    }

    // GET /export/:project  -> headless Chrome 直接生成 PDF 存到 ~/Downloads
    if (parts[0] === 'export' && parts[1]) {
      if (!safeName(parts[1])) return sendJson(res, 400, { error: 'bad project name' });
      const chrome = findChrome();
      if (!chrome) return sendJson(res, 500, { error: '找不到 Chrome/Chromium，无法生成 PDF' });
      try { readProject(parts[1]); }
      catch (_) { return sendJson(res, 404, { error: '找不到这个 project' }); }

      const d = new Date();
      const pad = n => String(n).padStart(2, '0');
      const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
      const outFile = path.join(os.homedir(), 'Downloads', `quotation-${parts[1]}-${stamp}.pdf`);
      const srcUrl = `http://localhost:${PORT}/quotation/${encodeURIComponent(parts[1])}`;
      const args = [
        '--headless', '--disable-gpu', '--no-sandbox',
        '--no-first-run', '--no-default-browser-check',
        `--user-data-dir=${path.join(os.tmpdir(), 'qv-chrome-profile')}`,
        '--no-pdf-header-footer',
        `--print-to-pdf=${outFile}`, srcUrl
      ];
      execFile(chrome, args, { timeout: 30000 }, (err, _stdout, stderr) => {
        if (!fs.existsSync(outFile)) {
          return sendJson(res, 500, { error: 'PDF 生成失败: ' + String(stderr || (err && err.message) || err) });
        }
        sendJson(res, 200, { ok: true, file: outFile, name: path.basename(outFile) });
      });
      return;
    }

    // GET /quotation/:project  -> 可打印的报价单 HTML（存成 PDF）
    if (parts[0] === 'quotation' && parts[1]) {
      if (!safeName(parts[1])) return sendJson(res, 400, { error: 'bad project name' });
      try {
        const html = buildQuotationHtml(parts[1]);
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(html);
      } catch (e) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('无法生成报价单: ' + String(e.message || e));
      }
    }

    // GET /api/projects
    if (url.pathname === '/api/projects') {
      return sendJson(res, 200, listProjects());
    }

    // GET /api/project/:project  -> project.json
    if (parts[0] === 'api' && parts[1] === 'project' && parts[2]) {
      if (!safeName(parts[2])) return sendJson(res, 400, { error: 'bad project name' });
      try { return sendJson(res, 200, readProject(parts[2])); }
      catch (_) { return sendJson(res, 404, { error: 'no project.json' }); }
    }

    // GET /api/modules/:project
    if (parts[0] === 'api' && parts[1] === 'modules' && parts[2]) {
      if (!safeName(parts[2])) return sendJson(res, 400, { error: 'bad project name' });
      return sendJson(res, 200, listModules(parts[2]));
    }

    // GET /api/module/:project/:file
    if (parts[0] === 'api' && parts[1] === 'module' && parts[2] && parts[3]) {
      if (!safeName(parts[2]) || !safeName(parts[3]))
        return sendJson(res, 400, { error: 'bad name' });
      try { return sendJson(res, 200, readModule(parts[2], parts[3])); }
      catch (e) { return sendJson(res, 404, { error: String(e.message || e) }); }
    }

    sendJson(res, 404, { error: 'not found' });
  } catch (e) {
    sendJson(res, 500, { error: String(e.message || e) });
  }
});

server.listen(PORT, () => {
  console.log(`Quotation viewer running: http://localhost:${PORT}`);
  console.log(`Serving projects from: ${BASE_DIR}`);
});

// ---- frontend (single-file) -------------------------------------------------

const HTML = /* html */ `<!DOCTYPE html>
<html lang="zh">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Quotation Viewer</title>
<style>
  :root {
    --bg: #0f1115; --panel: #171a21; --panel2: #1d2129; --border: #2a2f3a;
    --text: #e6e9ef; --muted: #8b93a3; --accent: #ffce54; --accent2: #5aa9ff;
    --green: #6cc070; --chip: #262b35;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; font: 14px/1.5 -apple-system, "PingFang SC", "Microsoft YaHei", Segoe UI, sans-serif;
    background: var(--bg); color: var(--text); height: 100vh; overflow: hidden;
  }
  .topbar {
    height: 46px; display: flex; align-items: center; gap: 12px; padding: 0 16px;
    border-bottom: 1px solid var(--border); background: var(--panel);
  }
  .topbar b { color: var(--accent); }
  .topbar .sub { color: var(--muted); font-size: 12px; }
  .layout { display: flex; height: calc(100vh - 46px); }
  .pane { height: 100%; overflow-y: auto; border-right: 1px solid var(--border); }
  .pane1 { width: 240px; background: var(--panel); flex: none; }
  .pane2 { width: 300px; background: var(--panel2); flex: none; }
  .pane3 { flex: 1; background: var(--bg); }
  .pane-title {
    position: sticky; top: 0; background: inherit; padding: 10px 14px;
    font-size: 11px; letter-spacing: .08em; text-transform: uppercase; color: var(--muted);
    border-bottom: 1px solid var(--border); z-index: 2;
  }
  .pane-title.row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .mini-btn {
    background: var(--accent); color: #1a1400; border: none; border-radius: 6px;
    padding: 4px 10px; font-size: 11px; font-weight: 700; cursor: pointer;
    letter-spacing: .02em; text-transform: none;
  }
  .mini-btn:disabled { background: var(--chip); color: var(--muted); cursor: not-allowed; }
  .mini-btn:not(:disabled):hover { filter: brightness(1.08); }
  .item {
    padding: 10px 14px; cursor: pointer; border-bottom: 1px solid rgba(255,255,255,.03);
  }
  .item:hover { background: rgba(255,255,255,.04); }
  .item.active { background: rgba(90,169,255,.14); box-shadow: inset 3px 0 0 var(--accent2); }
  .item .name { font-weight: 600; }
  .item .meta { color: var(--muted); font-size: 12px; margin-top: 2px; }
  .mid { color: var(--accent); font-size: 12px; font-weight: 700; margin-right: 6px; }
  .empty { padding: 20px 14px; color: var(--muted); }

  /* preview */
  .preview { padding: 22px 26px; max-width: 900px; }
  .preview h1 { margin: 0 0 4px; font-size: 22px; }
  .preview h1 .tag { color: var(--accent); font-size: 14px; margin-right: 8px; }
  .row-chips { display: flex; flex-wrap: wrap; gap: 8px; margin: 14px 0; }
  .chip {
    background: var(--chip); border: 1px solid var(--border); border-radius: 999px;
    padding: 3px 10px; font-size: 12px; color: var(--muted);
  }
  .chip b { color: var(--green); }
  .chip.price b { color: var(--accent); }
  .block { margin: 22px 0; }
  .block > h2 {
    font-size: 12px; letter-spacing: .08em; text-transform: uppercase; color: var(--accent2);
    border-bottom: 1px solid var(--border); padding-bottom: 6px; margin: 0 0 12px;
  }
  .field-label { color: var(--muted); font-size: 12px; text-transform: uppercase; letter-spacing:.05em; }
  .field-val { margin: 2px 0 14px; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td { text-align: left; padding: 7px 10px; border-bottom: 1px solid var(--border); vertical-align: top; }
  th { color: var(--muted); font-weight: 600; font-size: 11px; text-transform: uppercase; letter-spacing:.04em; }
  td code { background: var(--panel2); padding: 1px 5px; border-radius: 4px; color: var(--accent2); }
  .card { background: var(--panel); border: 1px solid var(--border); border-radius: 8px; padding: 14px 16px; margin-bottom: 12px; }
  .card > .card-h { font-weight: 700; margin-bottom: 2px; }
  .card > .card-d { color: var(--muted); font-size: 12.5px; margin-bottom: 10px; }
  .constraint { display: inline-block; background: #2a2320; color: var(--accent); border-radius: 4px; padding: 0 6px; margin: 0 3px 3px 0; font-size: 11px; }
  .rel { color: var(--muted); font-size: 12.5px; margin: 3px 0; }
  .rel b { color: var(--green); }
  .toolbar { display:flex; gap:8px; margin: 4px 0 16px; }
  .btn {
    background: var(--panel2); border: 1px solid var(--border); color: var(--text);
    border-radius: 6px; padding: 5px 12px; cursor: pointer; font-size: 12.5px;
  }
  .btn.active { border-color: var(--accent2); color: var(--accent2); }
  pre.raw { background: #0b0d11; border: 1px solid var(--border); border-radius: 8px; padding: 16px; overflow: auto; font: 12.5px/1.6 "SF Mono", Menlo, monospace; color: #c7d0dd; }
  .placeholder { padding: 60px 26px; color: var(--muted); text-align:center; }
  #toast {
    position: fixed; bottom: 22px; left: 50%; transform: translateX(-50%) translateY(20px);
    background: #1f2530; border: 1px solid var(--border); color: var(--text);
    padding: 11px 18px; border-radius: 8px; font-size: 13px; box-shadow: 0 6px 24px rgba(0,0,0,.4);
    opacity: 0; pointer-events: none; transition: opacity .2s, transform .2s; z-index: 50; max-width: 70vw;
  }
  #toast.show { opacity: 1; transform: translateX(-50%) translateY(0); }
  #toast.ok { border-color: var(--green); }
  #toast.err { border-color: #d9534f; }
  #toast b { color: var(--accent); }
</style>
</head>
<body>
  <div class="topbar">
    <b>Quotation Viewer</b>
    <span class="sub" id="basePath"></span>
  </div>
  <div class="layout">
    <div class="pane pane1">
      <div class="pane-title">Projects</div>
      <div id="projects"></div>
    </div>
    <div class="pane pane2">
      <div class="pane-title row">
        <span>Modules</span>
        <button id="exportBtn" class="mini-btn" disabled title="导出当前 project 的报价 PDF">导出 PDF</button>
      </div>
      <div id="modules"><div class="empty">← 先选一个 project</div></div>
    </div>
    <div class="pane pane3">
      <div class="pane-title">Preview</div>
      <div id="preview"><div class="placeholder">选一个 module 查看详情</div></div>
    </div>
  </div>
  <div id="toast"></div>

<script>
const state = { project: null, file: null, tab: 'overview' };

const esc = s => String(s == null ? '' : s)
  .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');

async function api(p) { const r = await fetch(p); if (!r.ok) throw new Error(await r.text()); return r.json(); }

async function loadProjects() {
  const list = await api('/api/projects');
  const el = document.getElementById('projects');
  if (!list.length) { el.innerHTML = '<div class="empty">没有 project</div>'; return; }
  el.innerHTML = list.map(p => \`
    <div class="item" data-id="\${esc(p.id)}">
      <div class="name">\${esc(p.title)}</div>
      <div class="meta">\${esc(p.id)}\${p.totals ? ' · RM ' + Number(p.totals.total_price_rm||0).toLocaleString() : ''}</div>
    </div>\`).join('');
  el.querySelectorAll('.item').forEach(it =>
    it.onclick = () => selectProject(it.dataset.id, it));
}

async function selectProject(id, node) {
  state.project = id; state.file = null;
  document.querySelectorAll('#projects .item').forEach(i => i.classList.remove('active'));
  if (node) node.classList.add('active');
  document.getElementById('exportBtn').disabled = false;
  document.getElementById('preview').innerHTML = '<div class="placeholder">选一个 module 查看详情</div>';
  const mods = await api('/api/modules/' + encodeURIComponent(id));
  const el = document.getElementById('modules');
  if (!mods.length) { el.innerHTML = '<div class="empty">这个 project 没有 module</div>'; return; }
  el.innerHTML = mods.map(m => \`
    <div class="item" data-file="\${esc(m.file)}">
      <div class="name"><span class="mid">\${esc(m.module_id)}</span>\${esc(m.name)}</div>
      <div class="meta">\${esc(m.file)}</div>
    </div>\`).join('');
  el.querySelectorAll('.item').forEach(it =>
    it.onclick = () => selectModule(it.dataset.file, it));
}

async function selectModule(file, node) {
  state.file = file;
  document.querySelectorAll('#modules .item').forEach(i => i.classList.remove('active'));
  if (node) node.classList.add('active');
  const data = await api('/api/module/' + encodeURIComponent(state.project) + '/' + encodeURIComponent(file));
  renderPreview(data);
}

function renderPreview(d) {
  const el = document.getElementById('preview');
  const chips = [];
  if (Array.isArray(d.platform)) d.platform.forEach(p => chips.push('<span class="chip">'+esc(p)+'</span>'));
  if (d.estimated_days != null) chips.push('<span class="chip"><b>'+esc(d.estimated_days)+'</b> days</span>');
  if (d.price_rm != null) chips.push('<span class="chip price">RM <b>'+Number(d.price_rm).toLocaleString()+'</b></span>');

  const featureTable = Array.isArray(d.features) && d.features.length ? \`
    <div class="block"><h2>Features</h2>
    <table><thead><tr><th>No</th><th>Name</th><th>Description</th><th>Platform</th><th>Days</th><th>RM</th></tr></thead>
    <tbody>\${d.features.map(f => \`<tr>
      <td>\${esc(f.no)}</td><td>\${esc(f.name)}</td><td>\${esc(f.description)}</td>
      <td>\${esc(f.platform||'')}</td><td>\${esc(f.est_days??'')}</td><td>\${f.price_rm!=null?Number(f.price_rm).toLocaleString():''}</td>
    </tr>\`).join('')}</tbody></table></div>\` : '';

  const modelCards = Array.isArray(d.models) && d.models.length ? \`
    <div class="block"><h2>Models (\${d.models.length})</h2>
    \${d.models.map(m => \`<div class="card">
      <div class="card-h">\${esc(m.name)}</div>
      <div class="card-d">\${esc(m.description||'')}</div>
      \${Array.isArray(m.fields)&&m.fields.length ? \`<table><thead><tr><th>Field</th><th>Type</th><th>Description</th></tr></thead>
        <tbody>\${m.fields.map(f=>\`<tr><td><code>\${esc(f.name)}</code></td><td>\${esc(f.type)}</td><td>\${esc(f.description||'')}</td></tr>\`).join('')}</tbody></table>\`:''}
      \${Array.isArray(m.relations)&&m.relations.length ? m.relations.map(r=>\`<div class="rel">↳ <b>\${esc(r.type)}</b> \${esc(r.target)} \${r.description?'— '+esc(r.description):''}</div>\`).join(''):''}
    </div>\`).join('')}</div>\` : '';

  const tableCards = Array.isArray(d.tables) && d.tables.length ? \`
    <div class="block"><h2>Tables (\${d.tables.length})</h2>
    \${d.tables.map(t => \`<div class="card">
      <div class="card-h"><code>\${esc(t.name)}</code></div>
      <div class="card-d">\${esc(t.description||'')}</div>
      \${Array.isArray(t.columns)&&t.columns.length ? \`<table><thead><tr><th>Column</th><th>Type</th><th>Constraints</th><th>Description</th></tr></thead>
        <tbody>\${t.columns.map(c=>\`<tr><td><code>\${esc(c.name)}</code></td><td>\${esc(c.type)}</td>
          <td>\${Array.isArray(c.constraints)?c.constraints.map(x=>'<span class="constraint">'+esc(x)+'</span>').join(''):''}</td>
          <td>\${esc(c.description||'')}</td></tr>\`).join('')}</tbody></table>\`:''}
    </div>\`).join('')}</div>\` : (Array.isArray(d.tables) && d.tables.length===0 ? '<div class="block"><h2>Tables</h2><div class="card-d">（此模块无数据表）</div></div>' : '');

  const overviewHtml = \`
      <div class="row-chips">\${chips.join('')}</div>
      \${d.summary ? '<div class="block"><span class="field-label">Summary</span><div class="field-val">'+esc(d.summary)+'</div></div>' : ''}
      \${d.background ? '<div class="block"><span class="field-label">Background</span><div class="field-val">'+esc(d.background)+'</div></div>' : ''}
      \${featureTable}\`;

  const tabs = [
    { id: 'overview', label: '概览', body: overviewHtml },
    { id: 'models', label: 'Models', body: modelCards || '<div class="block"><h2>Models</h2><div class="card-d">（此模块无 models）</div></div>' },
    { id: 'tables', label: 'Tables', body: tableCards || '<div class="block"><h2>Tables</h2><div class="card-d">（此模块无 tables）</div></div>' },
    { id: 'raw', label: 'Raw JSON', body: '<pre class="raw">' + esc(JSON.stringify(d, null, 2)) + '</pre>' }
  ];
  if (!tabs.some(t => t.id === state.tab)) state.tab = 'overview';

  function paint(active){
    state.tab = active;
    el.innerHTML = \`
    <div class="preview">
      <h1><span class="tag">\${esc(d.module_id||'')}</span>\${esc(d.name||'')}</h1>
      <div class="toolbar">\${tabs.map(t =>
        '<button class="btn ' + (t.id === active ? 'active' : '') + '" data-tab="' + t.id + '">' + t.label + '</button>'
      ).join('')}</div>
      <div class="tabbody">\${tabs.find(t => t.id === active).body}</div>
    </div>\`;
    el.querySelectorAll('.btn').forEach(b => b.onclick = () => paint(b.dataset.tab));
  }
  paint(state.tab);
}

let toastTimer;
function toast(msg, kind) {
  const t = document.getElementById('toast');
  t.innerHTML = msg;
  t.className = 'show' + (kind ? ' ' + kind : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = ''; }, kind === 'err' ? 6000 : 4000);
}

document.getElementById('exportBtn').onclick = async () => {
  if (!state.project) return;
  const btn = document.getElementById('exportBtn');
  const label = btn.textContent;
  btn.disabled = true; btn.textContent = '生成中…';
  try {
    const r = await fetch('/export/' + encodeURIComponent(state.project));
    const j = await r.json();
    if (j.ok) toast('已存到 Downloads：<b>' + esc(j.name) + '</b>', 'ok');
    else toast('导出失败：' + esc(j.error || 'unknown'), 'err');
  } catch (e) {
    toast('导出失败：' + esc(e.message), 'err');
  } finally {
    btn.disabled = false; btn.textContent = label;
  }
};

loadProjects();
</script>
</body>
</html>`;
