// Core Stream — the viewer pages.
//
// One page per file family, all with the same quiet chrome: an image opens like
// it does in a browser tab, a PDF fills the page, text and HTML get a real editor
// with save, and an archive shows its tree before you download it.

import * as g from '../lib/google.js';
import { escapeHtml } from '../lib/media-util.js';

const MAX_TEXT = 2 * 1024 * 1024;
const MAX_ZIP = 24 * 1024 * 1024;

function fmt(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
  return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB';
}

export function shell({ title, head = '', body, accent = '#4f7cff' }) {
  return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  :root { color-scheme: dark; --accent: ${accent}; --line: #1b1b25; }
  * { box-sizing: border-box; }
  html, body { margin: 0; background: #08080c; color: #ececf3;
    font-family: system-ui, -apple-system, "Segoe UI", Tahoma, sans-serif; }
  a { color: inherit; }
  .bar { display: flex; align-items: center; gap: 12px; padding: 10px 14px;
    border-bottom: 1px solid var(--line); background: #0a0a10; position: sticky; top: 0; z-index: 5; }
  .bar .name { font-size: 13.5px; font-weight: 600; white-space: nowrap; overflow: hidden;
    text-overflow: ellipsis; max-width: 46vw; }
  .bar .size { font-size: 11.5px; color: #8b8b9e; }
  .bar .sp { flex: 1; }
  .btn { border: 1px solid #24242f; background: #12121a; color: #d8d8e4; border-radius: 9px;
    padding: 7px 12px; font-size: 12.5px; cursor: pointer; text-decoration: none; }
  .btn:hover { border-color: var(--accent); color: #fff; }
  .btn.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
  .btn[disabled] { opacity: .5; cursor: default; }
  .stage { display: grid; place-items: center; min-height: calc(100dvh - 53px); padding: 0; }
  .stage img { max-width: 100vw; max-height: calc(100dvh - 53px); object-fit: contain; }
  iframe.doc { width: 100%; height: calc(100dvh - 53px); border: 0; background: #111; }
  .wrap { max-width: 1040px; margin: 0 auto; padding: 18px 16px 40px; }
  .card { border: 1px solid var(--line); border-radius: 14px; background: #0c0c12; overflow: hidden; }
  .card + .card { margin-top: 14px; }
  .card h2 { font-size: 13px; margin: 0; padding: 11px 14px; border-bottom: 1px solid var(--line);
    color: #b9b9c9; font-weight: 600; }
  textarea { width: 100%; min-height: 62dvh; border: 0; background: #0b0b11; color: #e7e7f1;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 13px;
    line-height: 1.6; padding: 14px; resize: vertical; outline: none; direction: ltr; text-align: left; }
  .tabs { display: flex; gap: 6px; padding: 10px 14px; border-bottom: 1px solid var(--line); }
  .tab { border: 1px solid #24242f; background: #101018; color: #b9b9c9; border-radius: 8px;
    padding: 6px 12px; font-size: 12.5px; cursor: pointer; }
  .tab.on { background: var(--accent); border-color: var(--accent); color: #fff; }
  .pane { display: none; }
  .pane.on { display: block; }
  .rows { display: grid; }
  .row { display: flex; align-items: center; gap: 10px; padding: 9px 14px; border-top: 1px solid #14141c;
    font-size: 12.5px; }
  .row:first-child { border-top: 0; }
  .row .p { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    direction: ltr; text-align: left; font-family: ui-monospace, Menlo, Consolas, monospace; }
  .row .s { color: #8b8b9e; font-variant-numeric: tabular-nums; }
  .toast { position: fixed; inset-inline: 0; bottom: 16px; display: flex; justify-content: center;
    pointer-events: none; }
  .toast span { background: #14351f; border: 1px solid #1f6b3a; color: #b7f7c9; border-radius: 999px;
    padding: 8px 16px; font-size: 12.5px; opacity: 0; transition: opacity .25s; }
  .toast span.on { opacity: 1; }
  .empty { padding: 46px 20px; text-align: center; color: #8b8b9e; font-size: 13.5px; }
  .foot { padding: 14px; text-align: center; font-size: 11.5px; color: #6f6f82; }
  .foot a { color: #8b8b9e; text-decoration: none; margin: 0 7px; }
</style>
${head}
</head>
<body>
${body}
</body>
</html>`;
}

function bar({ title, size, actions }) {
  return `<div class="bar">
  <span class="name">${escapeHtml(title)}</span>
  <span class="size">${escapeHtml(size)}</span>
  <span class="sp"></span>
  ${actions}
</div>`;
}

const foot = `<div class="foot">Core Stream <a href="https://dev.core.kz.ci/docs" target="_blank" rel="noopener">التوثيق</a><a href="https://dev.core.kz.ci/privacy" target="_blank" rel="noopener">الخصوصية</a></div>`;

export function imagePage({ item, rawUrl, downloadUrl }) {
  const body = `
${bar({ title: item.title || 'صورة', size: fmt(item.size), actions: `<a class="btn" href="${downloadUrl}">تحميل</a>` })}
<div class="stage"><img src="${rawUrl}" alt="${escapeHtml(item.title || '')}"></div>
${foot}`;
  return shell({ title: item.title || 'صورة', body });
}

export function pdfPage({ item, rawUrl, downloadUrl }) {
  const body = `
${bar({ title: item.title || 'مستند', size: fmt(item.size), actions: `<a class="btn" href="${downloadUrl}">تحميل</a>` })}
<iframe class="doc" src="${rawUrl}#view=FitH" title="${escapeHtml(item.title || 'PDF')}"></iframe>`;
  return shell({ title: item.title || 'PDF', body });
}

export function textPage({ item, rawUrl, downloadUrl, content, saveUrl, kind }) {
  const isHtml = kind === 'html';
  const body = `
${bar({
    title: item.title || 'ملف',
    size: fmt(item.size),
    actions: `<span id="state" class="size">تم تحميل الملف</span>
      ${isHtml ? `<button class="btn" id="copy">نسخ</button>` : ''}
      <button class="btn primary" id="save">حفظ</button>
      <a class="btn" href="${downloadUrl}">تحميل</a>`,
  })}
<div class="wrap">
  ${isHtml ? `<div class="tabs"><button class="tab on" data-pane="preview">معاينة</button><button class="tab" data-pane="code">الكود</button></div>` : ''}
  ${isHtml ? `<div class="pane on" id="pane-preview"><iframe class="doc" id="pv" sandbox="allow-scripts allow-popups" style="height:56dvh;border-radius:12px"></iframe></div>` : ''}
  <div class="card ${isHtml ? 'pane' : ''}" ${isHtml ? 'id="pane-code"' : ''}>
    <textarea id="ta" spellcheck="false">${escapeHtml(content)}</textarea>
  </div>
  <div class="toast"><span id="toast"></span></div>
</div>
${foot}
<script>
(function () {
  var ta = document.getElementById('ta');
  var pv = document.getElementById('pv');
  var save = document.getElementById('save');
  var state = document.getElementById('state');
  var toast = document.getElementById('toast');
  var copy = document.getElementById('copy');

  function paint() { if (pv) pv.srcdoc = ta.value; }
  paint();

  document.querySelectorAll('.tab').forEach(function (t) {
    t.addEventListener('click', function () {
      document.querySelectorAll('.tab').forEach(function (x) { x.classList.toggle('on', x === t); });
      var want = t.dataset.pane;
      document.getElementById('pane-preview').classList.toggle('on', want === 'preview');
      document.getElementById('pane-code').classList.toggle('on', want === 'code');
      paint();
    });
  });

  if (ta) ta.addEventListener('input', function () { if (state) state.textContent = 'فيه تعديلات مش محفوظة'; });

  if (copy) copy.addEventListener('click', function () {
    navigator.clipboard.writeText(ta.value).then(function () {
      toast.textContent = 'تم نسخ الكود';
      toast.classList.add('on');
      setTimeout(function () { toast.classList.remove('on'); }, 1600);
    });
  });

  if (save) save.addEventListener('click', function () {
    save.disabled = true;
    state.textContent = 'جاري الحفظ…';
    fetch(${JSON.stringify(saveUrl)}, { method: 'POST', headers: { 'Content-Type': 'text/plain; charset=utf-8' }, body: ta.value })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        save.disabled = false;
        if (d && d.ok) { state.textContent = 'تم الحفظ'; toast.textContent = 'تم حفظ الملف'; }
        else { state.textContent = 'الحفظ فشل'; toast.textContent = 'مش قادر أحفظ، جرب تاني'; }
        toast.classList.add('on');
        setTimeout(function () { toast.classList.remove('on'); }, 2000);
        paint();
      })
      .catch(function () {
        save.disabled = false;
        state.textContent = 'الحفظ فشل';
      });
  });
})();
</script>`;
  return shell({ title: item.title || 'ملف', body });
}

export function zipPage({ item, downloadUrl, entries, truncated }) {
  const rows = entries.length
    ? entries
        .map(
          (e) => `<div class="row"><span class="p">${escapeHtml(e.name)}</span><span class="s">${e.dir ? 'مجلد' : fmt(e.size)}</span></div>`,
        )
        .join('')
    : `<div class="empty">مش قادر أقرأ محتويات الحزمة، بس تقدر تحملها.</div>`;
  const body = `
${bar({ title: item.title || 'حزمة', size: fmt(item.size), actions: `<a class="btn primary" href="${downloadUrl}">تحميل</a>` })}
<div class="wrap">
  <div class="card">
    <h2>تم تحميل الحزمة · ${entries.length} عنصر${truncated ? ' (أول 500)' : ''}</h2>
    <div class="rows">${rows}</div>
  </div>
</div>
${foot}`;
  return shell({ title: item.title || 'ZIP', body });
}

export function otherPage({ item, downloadUrl, rawUrl, mime }) {
  const body = `
${bar({ title: item.title || 'ملف', size: fmt(item.size), actions: `<a class="btn primary" href="${downloadUrl}">تحميل</a>` })}
<div class="wrap">
  <div class="card">
    <h2>ملف للتحميل</h2>
    <div class="rows">
      <div class="row"><span class="p">${escapeHtml(item.title || 'ملف')}</span><span class="s">${fmt(item.size)}</span></div>
      <div class="row"><span class="p">${escapeHtml(mime || 'application/octet-stream')}</span><span class="s">النوع</span></div>
    </div>
  </div>
  <p class="foot">الملف ده مش بيتعرض في المتصفح، فبنعرض لك معلوماته ورابط تحميله. <a href="${rawUrl}">فتح خام</a></p>
</div>
${foot}`;
  return shell({ title: item.title || 'ملف', body });
}

// --- reading helpers -------------------------------------------------------

export async function readText(env, item) {
  if (Number(item.size) > MAX_TEXT) return { error: 'too_big' };
  const owner = await env.d1.prepare('SELECT * FROM users WHERE id = ?').bind(item.user_id).first();
  const at = await g.accessToken(env, owner, 'core');
  if (!at) return { error: 'drive_not_connected' };
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(item.source_id)}?alt=media`,
    { headers: { Authorization: 'Bearer ' + at } },
  );
  if (!res.ok) return { error: 'drive_failed' };
  return { text: await res.text() };
}

export async function saveText(env, item, text) {
  const owner = await env.d1.prepare('SELECT * FROM users WHERE id = ?').bind(item.user_id).first();
  const at = await g.accessToken(env, owner, 'core');
  if (!at) return { error: 'drive_not_connected' };
  const res = await fetch(
    `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(item.source_id)}?uploadType=media`,
    {
      method: 'PATCH',
      headers: { Authorization: 'Bearer ' + at, 'Content-Type': item.mime || 'text/plain; charset=utf-8' },
      body: text,
    },
  );
  if (!res.ok) return { error: 'drive_failed', detail: await res.text() };
  await env.d1
    .prepare('UPDATE items SET size = ?, updated_at = ? WHERE id = ?')
    .bind(new TextEncoder().encode(text).length, Math.floor(Date.now() / 1000), item.id)
    .run();
  return { ok: true };
}

export async function readZipEntries(env, item) {
  if (Number(item.size) > MAX_ZIP) return { entries: [], truncated: false };
  const owner = await env.d1.prepare('SELECT * FROM users WHERE id = ?').bind(item.user_id).first();
  const at = await g.accessToken(env, owner, 'core');
  if (!at) return { entries: [], truncated: false };
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(item.source_id)}?alt=media`,
    { headers: { Authorization: 'Bearer ' + at } },
  );
  if (!res.ok) return { entries: [], truncated: false };
  const buf = new Uint8Array(await res.arrayBuffer());
  return parseZip(buf);
}

// Minimal zip reader: the central directory is enough for a tree listing, and it
// avoids pulling a decompression library into the worker.
export function parseZip(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let eocd = -1;
  const stop = Math.max(0, buf.length - 66000);
  for (let i = buf.length - 22; i >= stop; i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return { entries: [], truncated: false };
  const count = dv.getUint16(eocd + 10, true);
  let off = dv.getUint32(eocd + 16, true);
  const dec = new TextDecoder('utf-8');
  const entries = [];
  for (let i = 0; i < count && i < 500 && off + 46 <= buf.length; i++) {
    if (dv.getUint32(off, true) !== 0x02014b50) break;
    const nameLen = dv.getUint16(off + 28, true);
    const extraLen = dv.getUint16(off + 30, true);
    const commentLen = dv.getUint16(off + 32, true);
    const size = dv.getUint32(off + 24, true);
    const name = dec.decode(buf.subarray(off + 46, off + 46 + nameLen));
    entries.push({ name, size, dir: name.endsWith('/') });
    off += 46 + nameLen + extraLen + commentLen;
  }
  return { entries, truncated: count > 500 };
}
