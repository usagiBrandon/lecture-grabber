/*
 * Canvas Slides Downloader
 * ------------------------------------------------------------
 * Click this bookmark on ANY page inside a Canvas course (Home, Modules, Files, a Page...).
 * It finds every file in the course wherever the instructor put it:
 *   - the Files area (if students can see it)
 *   - files attached to Modules
 *   - files linked inside course Pages (incl. the front page)
 * then shows a checklist. Tick what you want and press Download: you get ONE zip,
 * all files at the top level (no "allow multiple downloads" prompt).
 * Uses Canvas's own API with your existing login; nothing leaves your browser.
 */
(async () => {
  const m = location.pathname.match(/\/courses\/(\d+)/);
  if (!m) { alert('Open a page inside a Canvas course first (e.g. its Home or Modules page), then click the bookmark.'); return; }
  const course = m[1];
  const API = `${location.origin}/api/v1/courses/${course}`;
  document.getElementById('__cs_host')?.remove();

  // ---------- UI shell (shadow DOM so Canvas styles don't interfere) ----------
  const host = document.createElement('div');
  host.id = '__cs_host';
  host.style.cssText = 'position:fixed;inset:0;z-index:2147483647';
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `<style>
    .bg{position:fixed;inset:0;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;font:14px/1.45 system-ui,-apple-system,sans-serif}
    .card{background:#fff;color:#1b1b1a;width:min(760px,94vw);max-height:88vh;border-radius:14px;display:flex;flex-direction:column;box-shadow:0 20px 60px rgba(0,0,0,.3)}
    header{padding:16px 20px;border-bottom:1px solid #e5e2da;display:flex;align-items:center;gap:12px}
    h1{font-size:17px;margin:0;flex:1}
    .x{background:none;border:0;font-size:22px;cursor:pointer;color:#666}
    .tools{padding:10px 20px;display:flex;gap:8px;flex-wrap:wrap;border-bottom:1px solid #e5e2da;align-items:center}
    input[type=search]{flex:1;min-width:160px;padding:7px 10px;border:1px solid #ccc;border-radius:8px;font:inherit}
    .btn{padding:7px 12px;border:1px solid #ccc;background:#fff;border-radius:8px;cursor:pointer;font:inherit}
    .main{background:#2f5d50;color:#fff;border-color:#2f5d50;font-weight:600}
    .main:disabled{opacity:.5;cursor:default}
    .list{overflow:auto;padding:6px 12px 12px;flex:1}
    .grp{font-weight:600;font-size:12px;text-transform:uppercase;letter-spacing:.04em;color:#6b6862;margin:14px 8px 4px}
    label{display:flex;gap:10px;align-items:baseline;padding:5px 8px;border-radius:6px;cursor:pointer}
    label:hover{background:#f4f2ec}
    .nm{flex:1;word-break:break-word}
    .meta{color:#8a867d;font-size:12px;white-space:nowrap}
    .status{padding:12px 20px;border-top:1px solid #e5e2da;color:#555;min-height:20px}
    .tag{font-size:11px;border:1px solid #ccc;border-radius:5px;padding:0 5px;margin-left:6px;color:#666}
    .dl1{text-decoration:none;font-size:15px;padding:0 4px}
    .help{display:none;margin:0 20px 12px;padding:10px 12px;background:#fff6e0;border:1px solid #f0d58a;border-radius:8px;color:#5a4300}
    .help.show{display:block}
    .help ul{margin:6px 0 0;padding-left:18px;max-height:30vh;overflow:auto}
    a{color:#2f5d50}
  </style>
  <div class="bg"><div class="card">
    <header><h1>Course files</h1><button class="x" title="Close">×</button></header>
    <div class="tools">
      <input type="search" placeholder="Filter, e.g. lecture, pdf, week 3">
      <button class="btn" data-a="best" title="PPTX when there is one, plus annotated PDFs; PDF for decks without a PPTX">Best version</button>
      <button class="btn" data-a="pptx">Only PPTX</button>
      <button class="btn" data-a="pdf" title="Slide PDFs + annotated PDFs (no handouts)">Only PDF</button>
      <button class="btn" data-a="all">Tick shown</button>
      <button class="btn" data-a="none">Untick all</button>
      <button class="btn main" data-a="dl" disabled>Download zip</button>
    </div>
    <div class="list">Looking through the course…</div>
    <div class="status"></div>
    <div class="help"></div>
  </div></div>`;
  document.body.appendChild(host);
  const $ = s => root.querySelector(s);
  const status = t => ($('.status').textContent = t);
  $('.x').onclick = () => host.remove();
  $('.bg').onclick = e => { if (e.target === $('.bg')) host.remove(); };

  // ---------- Canvas API helpers ----------
  async function get(url) {
    const r = await fetch(url, { headers: { Accept: 'application/json' }, credentials: 'same-origin' });
    if (!r.ok) throw Object.assign(new Error(r.status), { status: r.status });
    const txt = (await r.text()).replace(/^while\(1\);/, '');
    const next = (r.headers.get('Link') || '').split(',').find(p => /rel="next"/.test(p));
    return { data: JSON.parse(txt), next: next && next.match(/<([^>]+)>/)[1] };
  }
  async function getAll(url) {
    let out = [], u = url;
    for (let i = 0; u && i < 50; i++) { const r = await get(u); out = out.concat(r.data); u = r.next; }
    return out;
  }

  const files = new Map();   // id -> {id,name,url,size,type,updated,where:Set}
  const links = [];          // external links {title,url,where}
  const add = (f, where) => {
    if (!f || !f.id) return;
    const ex = files.get(String(f.id));
    if (ex) { ex.where.add(where); return; }
    files.set(String(f.id), {
      id: String(f.id), name: f.display_name || f.filename || ('file ' + f.id), url: f.url,
      size: f.size, type: (f.filename || f.display_name || '').split('.').pop().toLowerCase(),
      updated: f.updated_at || f.created_at, locked: f.locked_for_user, where: new Set([where])
    });
  };
  const fileById = async (id, where) => {
    if (files.has(String(id))) { files.get(String(id)).where.add(where); return; }
    try { add((await get(`${API}/files/${id}`)).data, where); } catch (e) { /* not visible to you */ }
  };
  const found = [];

  // 1. Files area
  status('Checking the Files area…');
  try { (await getAll(`${API}/files?per_page=100&sort=name`)).forEach(f => add(f, 'Files')); found.push('Files'); }
  catch (e) { /* Files tab hidden for students — fall through */ }

  // 2. Modules
  status('Checking Modules…');
  try {
    const mods = await getAll(`${API}/modules?include[]=items&per_page=100`);
    let items = [];
    for (const mo of mods) {
      let its = mo.items;
      if (!its && mo.items_url) { try { its = await getAll(mo.items_url + '?per_page=100'); } catch (e) { its = []; } }
      for (const it of its || []) items.push([mo.name, it]);
    }
    const tasks = [];
    for (const [mname, it] of items) {
      const where = 'Module: ' + mname;
      if (it.type === 'File') tasks.push(() => fileById(it.content_id, where));
      else if (it.type === 'ExternalUrl' && it.external_url) links.push({ title: it.title, url: it.external_url, where });
      else if (it.type === 'Page' && it.page_url) tasks.push(async () => {   // files linked inside module pages
        try {
          const body = (await get(`${API}/pages/${encodeURIComponent(it.page_url)}`)).data.body || '';
          for (const id of new Set([...body.matchAll(/\/files\/(\d+)/g)].map(x => x[1]))) await fileById(id, where);
        } catch (e) {}
      });
    }
    let done = 0;
    const worker = async () => { while (tasks.length) { await tasks.shift()(); status(`Checking Modules… (${++done} items)`); } };
    await Promise.all([1, 2, 3, 4, 5, 6].map(worker));
    found.push('Modules');
  } catch (e) {}

  // 3. Pages (links to files inside page content)
  status('Checking course Pages…');
  try {
    const pages = await getAll(`${API}/pages?per_page=100`);
    let n = 0;
    for (const p of pages.slice(0, 150)) {
      status(`Checking course Pages… (${++n}/${Math.min(pages.length, 150)})`);
      try {
        const body = (await get(`${API}/pages/${encodeURIComponent(p.url)}`)).data.body || '';
        const ids = new Set([...body.matchAll(/\/files\/(\d+)/g)].map(x => x[1]));
        for (const id of ids) await fileById(id, 'Page: ' + p.title);
      } catch (e) {}
    }
    found.push('Pages');
  } catch (e) {
    // Pages list hidden: at least try the front page
    try {
      const body = (await get(`${API}/front_page`)).data.body || '';
      for (const id of new Set([...body.matchAll(/\/files\/(\d+)/g)].map(x => x[1]))) await fileById(id, 'Home page');
    } catch (e2) {}
  }

  // ---------- Render checklist ----------
  const DECK_EXT = /^(pptx?|key|odp)$/;
  const SLIDE_NAME = /lec|slide|week|class|chapter|ch\.?\s?\d|unit|topic|annotat/i;
  const stem = n => n.replace(/\.[^.]+$/, '').toLowerCase().replace(/\+/g, ' ');
  const base = n => stem(n).replace(/([_\s-]+(pdf|handouts?|ho|annotated( slides)?|print|notes))+$/,'').trim();
  const all = [...files.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const deckBases = new Set(all.filter(f => DECK_EXT.test(f.type)).map(f => base(f.name)));
  for (const f of all) {
    const st = stem(f.name);
    f.kind = DECK_EXT.test(f.type) ? 'deck'
      : f.type !== 'pdf' ? 'other'
      : /annotat/.test(st) ? 'annotated'
      : /handout|[_\s-]ho$/.test(st) ? 'handout'
      : (deckBases.has(base(f.name)) || SLIDE_NAME.test(f.name)) ? 'slidepdf' : 'other';
  }
  const PRESETS = {
    best: f => f.kind === 'deck' || f.kind === 'annotated' || (f.kind === 'slidepdf' && !deckBases.has(base(f.name))),
    pptx: f => f.kind === 'deck',
    pdf: f => f.kind === 'slidepdf' || f.kind === 'annotated',
  };
  const isSlide = PRESETS.best;
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const kb = n => n == null ? '' : n > 1e6 ? (n / 1e6).toFixed(1) + ' MB' : Math.ceil(n / 1e3) + ' KB';
  const groupOf = f => [...f.where][0].startsWith('Module: ') ? [...f.where][0] : [...f.where].find(w => w.startsWith('Module: ')) || [...f.where][0];

  if (!all.length && !links.length) {
    $('.list').innerHTML = '<p style="padding:8px">No files found that you can access in this course. The slides may be hosted outside Canvas (e.g. a prof\'s website or Google Drive).</p>';
    status(''); return;
  }
  const dlUrl = f => { const u = new URL(f.url, location.origin); u.searchParams.set('download_frd', '1'); return u.href; };
  const groups = {};
  for (const f of all) (groups[groupOf(f)] ||= []).push(f);
  const order = Object.keys(groups).sort((a, b) => (a === 'Files') - (b === 'Files') || a.localeCompare(b, undefined, { numeric: true }));
  let html = '';
  for (const g of order) {
    html += `<div class="grp" data-g>${esc(g)}</div>`;
    for (const f of groups[g]) html += `<label data-name="${esc((f.name + ' ' + g).toLowerCase())}"><input type="checkbox" data-id="${f.id}" ${isSlide(f) ? 'checked' : ''} ${f.url ? '' : 'disabled'}>
      <span class="nm">${esc(f.name)}${f.kind === 'handout' ? '<span class="tag">handout</span>' : f.kind === 'annotated' ? '<span class="tag">annotated</span>' : ''}${f.url ? '' : ' <i>(locked)</i>'}</span><span class="meta">${f.type.toUpperCase()} · ${kb(f.size)}</span>${f.url ? `<a class="dl1" title="Download just this file" href="${esc(dlUrl(f))}">⬇</a>` : ''}</label>`;
  }
  if (links.length) {
    html += `<details><summary class="grp" style="cursor:pointer">External links: ${links.length} (open these yourself)</summary>`;
    for (const l of links) html += `<label style="cursor:default"><span class="nm"><a href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.title)}</a></span><span class="meta">${esc(l.where)}</span></label>`;
    html += `</details>`;
  }
  $('.list').innerHTML = html;

  const boxes = () => [...root.querySelectorAll('input[data-id]')];
  const visible = b => b.closest('label').style.display !== 'none';
  const refresh = () => {
    const n = boxes().filter(b => b.checked).length;
    $('[data-a=dl]').disabled = !n;
    $('[data-a=dl]').textContent = n ? `Download ${n} as zip` : 'Download zip';
    status(`Found ${all.length} files (searched ${found.join(', ') || 'what was accessible'}).`);
  };
  root.addEventListener('change', refresh);
  $('input[type=search]').oninput = e => {
    const q = e.target.value.toLowerCase().trim().split(/\s+/);
    root.querySelectorAll('label[data-name]').forEach(l => (l.style.display = q.every(w => l.dataset.name.includes(w)) ? '' : 'none'));
  };
  for (const k of Object.keys(PRESETS)) $(`[data-a=${k}]`).onclick = () => { boxes().forEach(b => (b.checked = !b.disabled && PRESETS[k](files.get(b.dataset.id)))); refresh(); };
  $('[data-a=all]').onclick = () => { boxes().forEach(b => { if (visible(b) && !b.disabled) b.checked = true; }); refresh(); };
  $('[data-a=none]').onclick = () => { boxes().forEach(b => (b.checked = false)); refresh(); };

  // ---------- Download as ONE zip ----------
  // Browsers block a page from starting many downloads at once, so instead the files are
  // fetched in the background, packed into a single zip in your browser, and saved once.
  // If the browser can't fetch them directly, Canvas is asked to build the zip itself
  // (the same thing its own Files "Download" button does). Still one download either way.
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const safe = s => String(s).replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 120) || 'file';
  const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c; });
  const crc32 = b => { let c = -1; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
  const dos = s => {
    const d = new Date(s || Date.now());
    if (isNaN(d) || d.getFullYear() < 1980) return [0, 33];
    return [(d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()];
  };
  function makeZip(entries) {       // store-only (PDF/PPTX are already compressed)
    const enc = new TextEncoder(), parts = [], central = [];
    let offset = 0;
    for (const e of entries) {
      const name = enc.encode(e.path), [tm, dt] = dos(e.updated);
      const h = new DataView(new ArrayBuffer(30));
      h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true);
      h.setUint16(10, tm, true); h.setUint16(12, dt, true);
      h.setUint32(14, e.crc, true); h.setUint32(18, e.size, true); h.setUint32(22, e.size, true); h.setUint16(26, name.length, true);
      parts.push(h, name, e.data);
      const c = new DataView(new ArrayBuffer(46));
      c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);
      c.setUint16(12, tm, true); c.setUint16(14, dt, true);
      c.setUint32(16, e.crc, true); c.setUint32(20, e.size, true); c.setUint32(24, e.size, true);
      c.setUint16(28, name.length, true); c.setUint32(42, offset, true);
      central.push(c, name);
      offset += 30 + name.length + e.size;
    }
    const cen = central.reduce((t, p) => t + p.byteLength, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true);
    end.setUint32(12, cen, true); end.setUint32(16, offset, true);
    return new Blob([...parts, ...central, end], { type: 'application/zip' });
  }
  const save = (href, name) => {
    const a = document.createElement('a');
    a.href = href; a.download = name; a.rel = 'noopener'; a.style.display = 'none';
    document.body.appendChild(a); a.click(); a.remove();
  };
  let courseName = 'Canvas';
  try { const c = (await get(API)).data; courseName = c.course_code || c.name || courseName; } catch (e) {}
  const zipName = safe(courseName) + ' slides.zip';

  // Canvas wraps window.fetch and adds its own headers. With those, Canvas redirects many files to
  // canvas-user-content.com, which refuses to let the page read them. A clean fetch from a blank
  // hidden frame (same site, same login) avoids that and lands on Canvas's normal file server.
  const frame = document.createElement('iframe');
  document.getElementById('__cs_frame')?.remove();
  frame.id = '__cs_frame'; frame.style.display = 'none'; frame.setAttribute('aria-hidden', 'true');
  document.body.appendChild(frame);
  const W = frame.contentWindow, nfetch = W.fetch.bind(W);
  // Fetch one file's bytes. Gives up if no data arrives for 45s (then retried once).
  async function grab(f, onBytes) {
    const ac = new W.AbortController(); let timer;
    const kick = () => { clearTimeout(timer); timer = setTimeout(() => ac.abort(), 45000); };
    kick();
    try {
      const r = await nfetch(dlUrl(f), { credentials: 'same-origin', signal: ac.signal });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      if (/text\/html/.test(r.headers.get('Content-Type') || '') && f.type !== 'html') throw new Error('got a web page instead of the file (locked?)');
      const rd = r.body.getReader(), chunks = []; let n = 0;
      for (;;) {
        const { done, value } = await rd.read();
        if (done) break;
        chunks.push(value); n += value.length; onBytes(value.length); kick();
      }
      const buf = new Uint8Array(n); let o = 0;
      for (const c of chunks) { buf.set(c, o); o += c.length; }
      return { data: new Blob([buf]), size: n, crc: crc32(buf) };
    } catch (e) {
      if (e && e.name === 'AbortError') throw new Error('timed out');
      throw e;
    } finally { clearTimeout(timer); }
  }
  // Ask Canvas to zip the files on its side, then download that zip.
  async function canvasZip(pick) {
    const tok = decodeURIComponent((document.cookie.match(/(?:^|;\s*)_csrf_token=([^;]+)/) || [])[1] || '');
    const body = new URLSearchParams({ export_type: 'zip' });
    pick.forEach(f => body.append('select[files][]', f.id));
    const r = await fetch(`${API}/content_exports`, { method: 'POST', credentials: 'same-origin', body,
      headers: { Accept: 'application/json', 'X-CSRF-Token': tok } });
    if (!r.ok) throw new Error('Canvas zip refused (' + r.status + ')');
    let ex = JSON.parse((await r.text()).replace(/^while\(1\);/, ''));
    for (let i = 0; i < 400; i++) {
      if (ex.workflow_state === 'exported' && ex.attachment && ex.attachment.url) return ex.attachment.url;
      if (/fail/.test(ex.workflow_state || '')) throw new Error('Canvas zip failed');
      status(`Canvas is zipping ${pick.length} files… (${Math.round(i * 1.5)}s)`);
      await sleep(1500);
      ex = (await get(`${API}/content_exports/${ex.id}`)).data;
    }
    throw new Error('Canvas zip timed out');
  }

  let lastBatch = [];
  async function run(pick) {
    const btn = $('[data-a=dl]');
    btn.disabled = true; $('.help').classList.remove('show');
    const used = new Set(), entries = [], failed = [], zipped = new Set();
    const pathOf = f => {
      let nm = safe(f.name);   // flat zip: every file at the top level, no folders
      if (f.type && !nm.toLowerCase().endsWith('.' + f.type)) nm += '.' + f.type;
      let p = nm, i = 2;
      while (used.has(p.toLowerCase())) p = p.replace(/( \(\d+\))?(\.[^./]+)?$/, ` (${i++})$2`);
      used.add(p.toLowerCase()); return p;
    };
    let bytes = 0, done = 0, blocked = false;
    const total = pick.reduce((t, f) => t + (f.size || 0), 0);
    const show = () => status(`Fetching ${done}/${pick.length} files · ${kb(bytes) || '0 KB'}${total ? ' of ' + kb(total) : ''}`);
    const one = async f => {
      let got = 0;
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          const e = await grab(f, n => { got += n; bytes += n; show(); });
          entries.push({ ...e, path: pathOf(f), updated: f.updated }); zipped.add(f.id); break;
        } catch (err) {
          bytes -= got; got = 0;
          if (attempt === 2) { failed.push(f); if (err instanceof TypeError) blocked = true; console.warn('[slides zip]', f.name, err); }
        }
      }
      done++; show();
    };
    status(`Fetching 1/${pick.length}…`);
    await one(pick[0]);                                  // test the first one alone
    if (!blocked) {
      const q = pick.slice(1);
      await Promise.all([1, 2, 3, 4, 5].map(async () => { while (q.length && !blocked) await one(q.shift()); }));
    }
    const saveOurs = () => {
      status(`Packing ${entries.length} files…`);
      entries.sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }));
      const url = URL.createObjectURL(makeZip(entries));
      save(url, zipName); setTimeout(() => URL.revokeObjectURL(url), 120000);
      status(`Saved ${zipName}: ${entries.length} files, ${kb(bytes)}.`);
    };
    const listRest = why => {
      const rest = pick.filter(f => !zipped.has(f.id));
      if (!rest.length) return;
      $('.help').innerHTML = `<b>${entries.length ? `Zipped ${entries.length}. ` : ''}${rest.length} file${rest.length > 1 ? 's' : ''} couldn't go in the zip</b> (${esc(why)}). Grab ${rest.length > 1 ? 'them' : 'it'} one at a time:<ul>` +
        rest.map(f => `<li><a href="${esc(dlUrl(f))}">⬇ ${esc(f.name)}</a></li>`).join('') + '</ul>';
      $('.help').classList.add('show');
    };
    if (entries.length) {                    // got some or all: save one zip, list anything missing
      saveOurs();
      listRest('timed out or blocked; often a file locked until a later date');
    } else {                                 // got nothing: ask Canvas to build the zip itself
      try {
        status('Asking Canvas to build the zip…');
        save(await canvasZip(pick), zipName);
        status(`Canvas zip for ${pick.length} files is downloading.`);
      } catch (err) { status(''); listRest(err.message); }
    }
    btn.disabled = false;
  }
  $('[data-a=dl]').onclick = () => { lastBatch = boxes().filter(b => b.checked).map(b => files.get(b.dataset.id)); run(lastBatch); };
  refresh();
})();
