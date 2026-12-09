// Core Stream — مصادقة كور (Core Auth console).
//
// A project is what a developer registers: a name, the platform it runs on, its
// branding, who may use it, and the scopes it asked for. A client is the key
// pair that project signs people in with. Sign in itself is the one scope that
// is always on, because without it there is nothing to authorise.

import { ok, fail, body, str } from '../lib/http.js';
import { userFromRequest } from '../lib/auth.js';
import { now, id, token } from '../lib/store.js';

// نطاقات كور الأساسية. نطاق تسجيل الدخول ثابت ومش بيتشال.
export const LOGIN_SCOPE = 'openid';
export const SCOPES = [
  { id: 'openid', label: 'تسجيل الدخول الأساسي', group: 'login', required: true, sensitive: false,
    text: 'معرفة مين المستخدم واسمه وصورته، وإنشاء الجلسة.' },
  { id: 'email', label: 'البريد الإلكتروني', group: 'login', required: false, sensitive: false,
    text: 'قراءة البريد الإلكتروني المؤكد للحساب.' },
  { id: 'profile', label: 'الملف الشخصي', group: 'login', required: false, sensitive: false,
    text: 'الاسم والصورة واللغة والبلد.' },
  { id: 'files.read', label: 'قراءة الملفات', group: 'stream', required: false, sensitive: false,
    text: 'قراءة قائمة الملفات وبياناتها من مكتبة كور ستريم.' },
  { id: 'files.write', label: 'رفع وتعديل الملفات', group: 'stream', required: false, sensitive: true,
    text: 'رفع ملفات جديدة وتعديل الملفات الموجودة.' },
  { id: 'files.delete', label: 'حذف الملفات', group: 'stream', required: false, sensitive: true,
    text: 'حذف الملفات نهائيًا من المكتبة.' },
  { id: 'projects.read', label: 'قراءة المشاريع', group: 'stream', required: false, sensitive: false,
    text: 'قراءة المشاريع ومفاتيحها وإحصائياتها.' },
  { id: 'projects.write', label: 'إدارة المشاريع', group: 'stream', required: false, sensitive: true,
    text: 'إنشاء المشاريع وتدوير المفاتيح وتغيير الإعدادات.' },
  { id: 'account.profile', label: 'بيانات حساب كور', group: 'account', required: false, sensitive: true,
    text: 'الاسم الكامل ورقم الهاتف والبلد من حساب كور.' },
  { id: 'account.devices', label: 'أجهزة الحساب', group: 'account', required: false, sensitive: true,
    text: 'قائمة الأجهزة والجلسات النشطة على الحساب.' },
  { id: 'billing.read', label: 'قراءة الفواتير', group: 'account', required: false, sensitive: true,
    text: 'الخطة والاستعلامات المستهلكة وسجل المدفوعات.' },
];

// التطبيقات اللي المستخدم يقدر يوصّل مشروعه بيها من المكتبة.
export const LIBRARY = [
  {
    id: 'core-stream',
    name: 'كور ستريم',
    desc: 'المكتبة والمشاريع والروابط. توصيل المشروع بيها يخليه يرفع ويعرض ملفاته من غير مفتاح جديد.',
    scopes: ['openid', 'email', 'profile', 'files.read', 'files.write', 'files.delete', 'projects.read', 'projects.write'],
    live: true,
  },
  {
    id: 'core-account',
    name: 'حساب كور',
    desc: 'الحساب الموحد: الاسم والصورة والأجهزة والفواتير. دي البوابة اللي كل تسجيل دخول بيعدي منها.',
    scopes: ['openid', 'email', 'profile', 'account.profile', 'account.devices', 'billing.read'],
    live: true,
  },
  {
    id: 'core-search',
    name: 'بحث كور',
    desc: 'سجل البحث والاقتراحات. بيتفعّل لما تفتح صلاحية البحث للمستخدم.',
    scopes: ['openid', 'email', 'profile'],
    live: false,
  },
];

const APP_TYPES = ['web', 'android', 'ios', 'chrome', 'tv', 'desktop'];

function list(raw) {
  if (Array.isArray(raw)) return raw.map((x) => String(x).trim()).filter(Boolean);
  return String(raw || '').split(/[\n,]+/).map((x) => x.trim()).filter(Boolean);
}

function jsonList(raw) {
  try { return raw ? JSON.parse(raw) : []; } catch { return []; }
}

async function me(env, req) {
  const user = await userFromRequest(env, req);
  if (!user) return null;
  return user;
}

function projectOut(row, extra = {}) {
  return {
    id: row.id,
    name: row.name,
    appName: row.app_name || row.name,
    appType: row.app_type || 'web',
    jsOrigins: jsonList(row.js_origins),
    redirectUris: jsonList(row.redirect_uris),
    siteUrl: row.site_url || '',
    supportEmail: row.support_email || '',
    logoUrl: row.logo_url || '',
    homepageUrl: row.homepage_url || '',
    privacyUrl: row.privacy_url || '',
    termsUrl: row.terms_url || '',
    authorizedDomains: jsonList(row.authorized_domains),
    devName: row.dev_name || '',
    devEmail: row.dev_email || '',
    audience: row.audience || 'testing',
    verification: row.verification || 'none',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...extra,
  };
}

function clientOut(row) {
  return {
    id: row.id,
    clientId: row.client_id,
    secret: row.client_secret,
    label: row.label || '',
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at || null,
  };
}

// البراند ناقص لو أي حاجة من دول فاضية، والجمهور بيرجع تجريبي تلقائيًا.
export function brandMissing(p) {
  const need = [
    ['اسم التطبيق', p.appName],
    ['بريد الدعم', p.supportEmail],
    ['الشعار', p.logoUrl],
    ['الصفحة الرئيسية', p.homepageUrl],
    ['سياسة الخصوصية', p.privacyUrl],
    ['شروط الخدمة', p.termsUrl],
  ];
  return need.filter(([, v]) => !String(v || '').trim()).map(([k]) => k);
}

export async function summary(env, req) {
  const user = await me(env, req);
  if (!user) return fail(env, req, 401, 'unauthorized', 'سجّل دخول الأول.');
  const [projects, clients, users] = await Promise.all([
    env.d1.prepare('SELECT COUNT(*) AS n FROM oauth_projects WHERE user_id = ?').bind(user.id).first(),
    env.d1.prepare('SELECT COUNT(*) AS n FROM oauth_clients c JOIN oauth_projects p ON p.id = c.project_id WHERE p.user_id = ?').bind(user.id).first(),
    env.d1.prepare('SELECT COUNT(*) AS n FROM oauth_testers t JOIN oauth_projects p ON p.id = t.project_id WHERE p.user_id = ?').bind(user.id).first(),
  ]);
  return ok(env, req, {
    projects: projects?.n || 0,
    clients: clients?.n || 0,
    users: users?.n || 0,
    requests: 0,
    library: LIBRARY.length,
  });
}

export async function projects(env, req) {
  const user = await me(env, req);
  if (!user) return fail(env, req, 401, 'unauthorized', 'سجّل دخول الأول.');
  const rows = await env.d1
    .prepare('SELECT * FROM oauth_projects WHERE user_id = ? ORDER BY created_at DESC LIMIT 200')
    .bind(user.id).all();
  const out = [];
  for (const row of rows.results || []) {
    const c = await env.d1.prepare('SELECT COUNT(*) AS n FROM oauth_clients WHERE project_id = ?').bind(row.id).first();
    out.push(projectOut(row, { clients: c?.n || 0, missing: brandMissing(projectOut(row)).length }));
  }
  return ok(env, req, { projects: out });
}

export async function create(env, req) {
  const user = await me(env, req);
  if (!user) return fail(env, req, 401, 'unauthorized', 'سجّل دخول الأول.');
  const b = await body(req);
  const name = str(b.name, 80);
  if (!name) return fail(env, req, 400, 'name_required', 'اكتب اسم المشروع.');
  const appType = APP_TYPES.includes(b.appType) ? b.appType : 'web';
  const pid = id('op');
  const t = now();
  await env.d1.prepare(
    `INSERT INTO oauth_projects (id, user_id, name, app_name, app_type, js_origins, redirect_uris, site_url,
      support_email, logo_url, homepage_url, privacy_url, terms_url, authorized_domains, dev_name, dev_email,
      audience, verification, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
  ).bind(
    pid, user.id, name,
    str(b.appName, 80) || name, appType,
    JSON.stringify(list(b.jsOrigins)), JSON.stringify(list(b.redirectUris)), str(b.siteUrl, 300),
    str(b.supportEmail, 160), str(b.logoUrl, 300), str(b.homepageUrl, 300),
    str(b.privacyUrl, 300), str(b.termsUrl, 300), JSON.stringify(list(b.authorizedDomains)),
    str(b.devName, 120), str(b.devEmail, 160),
    'testing', 'none', t, t
  ).run();

  const wanted = list(b.scopes);
  const picked = new Set(wanted.length ? wanted : SCOPES.map((s) => s.id));
  picked.add(LOGIN_SCOPE);
  for (const s of SCOPES) {
    await env.d1.prepare('INSERT OR REPLACE INTO oauth_scopes (project_id, scope, granted) VALUES (?,?,?)')
      .bind(pid, s.id, picked.has(s.id) ? 1 : 0).run();
  }
  await env.d1.prepare('INSERT INTO oauth_events (id, project_id, kind, at) VALUES (?,?,?,?)')
    .bind(id('ev'), pid, 'project.created', t).run();

  const row = await env.d1.prepare('SELECT * FROM oauth_projects WHERE id = ?').bind(pid).first();
  return ok(env, req, { project: projectOut(row) }, 201);
}

export async function project(env, req, pid) {
  const user = await me(env, req);
  if (!user) return fail(env, req, 401, 'unauthorized', 'سجّل دخول الأول.');
  const row = await env.d1.prepare('SELECT * FROM oauth_projects WHERE id = ? AND user_id = ?').bind(pid, user.id).first();
  if (!row) return fail(env, req, 404, 'not_found', 'المشروع مش موجود.');
  const [clients, scopes, testers, events] = await Promise.all([
    env.d1.prepare('SELECT * FROM oauth_clients WHERE project_id = ? ORDER BY created_at ASC').bind(pid).all(),
    env.d1.prepare('SELECT scope, granted FROM oauth_scopes WHERE project_id = ?').bind(pid).all(),
    env.d1.prepare('SELECT email, added_at FROM oauth_testers WHERE project_id = ? ORDER BY added_at DESC').bind(pid).all(),
    env.d1.prepare('SELECT kind, at FROM oauth_events WHERE project_id = ? ORDER BY at DESC LIMIT 20').bind(pid).all(),
  ]);
  const granted = {};
  for (const s of scopes.results || []) granted[s.scope] = !!s.granted;
  const p = projectOut(row);
  return ok(env, req, {
    project: p,
    missing: brandMissing(p),
    clients: (clients.results || []).map(clientOut),
    scopes: granted,
    testers: (testers.results || []).map((x) => ({ email: x.email, addedAt: x.added_at })),
    events: events.results || [],
  });
}

export async function patch(env, req, pid) {
  const user = await me(env, req);
  if (!user) return fail(env, req, 401, 'unauthorized', 'سجّل دخول الأول.');
  const row = await env.d1.prepare('SELECT * FROM oauth_projects WHERE id = ? AND user_id = ?').bind(pid, user.id).first();
  if (!row) return fail(env, req, 404, 'not_found', 'المشروع مش موجود.');
  const b = await body(req);
  const map = {
    name: ['name', (v) => str(v, 80)],
    appName: ['app_name', (v) => str(v, 80)],
    appType: ['app_type', (v) => (APP_TYPES.includes(v) ? v : 'web')],
    jsOrigins: ['js_origins', (v) => JSON.stringify(list(v))],
    redirectUris: ['redirect_uris', (v) => JSON.stringify(list(v))],
    siteUrl: ['site_url', (v) => str(v, 300)],
    supportEmail: ['support_email', (v) => str(v, 160)],
    logoUrl: ['logo_url', (v) => str(v, 300)],
    homepageUrl: ['homepage_url', (v) => str(v, 300)],
    privacyUrl: ['privacy_url', (v) => str(v, 300)],
    termsUrl: ['terms_url', (v) => str(v, 300)],
    authorizedDomains: ['authorized_domains', (v) => JSON.stringify(list(v))],
    devName: ['dev_name', (v) => str(v, 120)],
    devEmail: ['dev_email', (v) => str(v, 160)],
    audience: ['audience', (v) => (v === 'production' ? 'production' : 'testing')],
  };
  const sets = [];
  const vals = [];
  for (const [key, [col, fn]] of Object.entries(map)) {
    if (b[key] !== undefined) { sets.push(col + ' = ?'); vals.push(fn(b[key])); }
  }
  if (Array.isArray(b.scopes)) {
    const picked = new Set(list(b.scopes));
    picked.add(LOGIN_SCOPE);
    for (const s of SCOPES) {
      await env.d1.prepare('INSERT OR REPLACE INTO oauth_scopes (project_id, scope, granted) VALUES (?,?,?)')
        .bind(pid, s.id, picked.has(s.id) ? 1 : 0).run();
    }
  }
  if (sets.length) {
    sets.push('updated_at = ?'); vals.push(now()); vals.push(pid);
    await env.d1.prepare(`UPDATE oauth_projects SET ${sets.join(', ')} WHERE id = ?`).bind(...vals).run();
  }
  // البراند لسه ناقص؟ يبقى الجمهور تجريبي مهما كان مكتوب.
  const fresh = await env.d1.prepare('SELECT * FROM oauth_projects WHERE id = ?').bind(pid).first();
  const p = projectOut(fresh);
  if (brandMissing(p).length && p.audience !== 'testing') {
    await env.d1.prepare('UPDATE oauth_projects SET audience = ? WHERE id = ?').bind('testing', pid).run();
    p.audience = 'testing';
  }
  return ok(env, req, { project: p, missing: brandMissing(p) });
}

export async function remove(env, req, pid) {
  const user = await me(env, req);
  if (!user) return fail(env, req, 401, 'unauthorized', 'سجّل دخول الأول.');
  const row = await env.d1.prepare('SELECT id FROM oauth_projects WHERE id = ? AND user_id = ?').bind(pid, user.id).first();
  if (!row) return fail(env, req, 404, 'not_found', 'المشروع مش موجود.');
  await env.d1.batch([
    env.d1.prepare('DELETE FROM oauth_clients WHERE project_id = ?').bind(pid),
    env.d1.prepare('DELETE FROM oauth_scopes WHERE project_id = ?').bind(pid),
    env.d1.prepare('DELETE FROM oauth_testers WHERE project_id = ?').bind(pid),
    env.d1.prepare('DELETE FROM oauth_events WHERE project_id = ?').bind(pid),
    env.d1.prepare('DELETE FROM oauth_projects WHERE id = ?').bind(pid),
  ]);
  return ok(env, req, { deleted: true });
}

export async function createClient(env, req, pid) {
  const user = await me(env, req);
  if (!user) return fail(env, req, 401, 'unauthorized', 'سجّل دخول الأول.');
  const row = await env.d1.prepare('SELECT * FROM oauth_projects WHERE id = ? AND user_id = ?').bind(pid, user.id).first();
  if (!row) return fail(env, req, 404, 'not_found', 'المشروع مش موجود.');
  const b = await body(req);
  const cid = 'cc_' + token(10);
  const secret = 'cs_' + token(24);
  const crid = id('oc');
  const t = now();
  await env.d1.prepare('INSERT INTO oauth_clients (id, project_id, client_id, client_secret, label, created_at) VALUES (?,?,?,?,?,?)')
    .bind(crid, pid, cid, secret, str(b.label, 80) || 'العميل الأساسي', t).run();
  await env.d1.prepare('INSERT INTO oauth_events (id, project_id, kind, at) VALUES (?,?,?,?)')
    .bind(id('ev'), pid, 'client.created', t).run();
  return ok(env, req, { client: { id: crid, clientId: cid, secret, label: str(b.label, 80) || 'العميل الأساسي', createdAt: t } }, 201);
}

export async function rotateClient(env, req, pid, crid) {
  const user = await me(env, req);
  if (!user) return fail(env, req, 401, 'unauthorized', 'سجّل دخول الأول.');
  const row = await env.d1.prepare('SELECT * FROM oauth_projects WHERE id = ? AND user_id = ?').bind(pid, user.id).first();
  if (!row) return fail(env, req, 404, 'not_found', 'المشروع مش موجود.');
  const secret = 'cs_' + token(24);
  await env.d1.prepare('UPDATE oauth_clients SET client_secret = ? WHERE id = ? AND project_id = ?').bind(secret, crid, pid).run();
  return ok(env, req, { secret });
}

export async function deleteClient(env, req, pid, crid) {
  const user = await me(env, req);
  if (!user) return fail(env, req, 401, 'unauthorized', 'سجّل دخول الأول.');
  const row = await env.d1.prepare('SELECT id FROM oauth_projects WHERE id = ? AND user_id = ?').bind(pid, user.id).first();
  if (!row) return fail(env, req, 404, 'not_found', 'المشروع مش موجود.');
  await env.d1.prepare('DELETE FROM oauth_clients WHERE id = ? AND project_id = ?').bind(crid, pid).run();
  return ok(env, req, { deleted: true });
}

export async function addTester(env, req, pid) {
  const user = await me(env, req);
  if (!user) return fail(env, req, 401, 'unauthorized', 'سجّل دخول الأول.');
  const row = await env.d1.prepare('SELECT id FROM oauth_projects WHERE id = ? AND user_id = ?').bind(pid, user.id).first();
  if (!row) return fail(env, req, 404, 'not_found', 'المشروع مش موجود.');
  const b = await body(req);
  const email = str(b.email, 160).toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return fail(env, req, 400, 'bad_email', 'اكتب بريد صحيح.');
  const count = await env.d1.prepare('SELECT COUNT(*) AS n FROM oauth_testers WHERE project_id = ?').bind(pid).first();
  if ((count?.n || 0) >= 200) return fail(env, req, 400, 'limit', 'الحد الأقصى 200 مستخدم تجريبي.');
  await env.d1.prepare('INSERT OR REPLACE INTO oauth_testers (project_id, email, added_at) VALUES (?,?,?)')
    .bind(pid, email, now()).run();
  return ok(env, req, { email }, 201);
}

export async function removeTester(env, req, pid, email) {
  const user = await me(env, req);
  if (!user) return fail(env, req, 401, 'unauthorized', 'سجّل دخول الأول.');
  const row = await env.d1.prepare('SELECT id FROM oauth_projects WHERE id = ? AND user_id = ?').bind(pid, user.id).first();
  if (!row) return fail(env, req, 404, 'not_found', 'المشروع مش موجود.');
  await env.d1.prepare('DELETE FROM oauth_testers WHERE project_id = ? AND email = ?').bind(pid, decodeURIComponent(email).toLowerCase()).run();
  return ok(env, req, { deleted: true });
}

export async function library(env, req) {
  return ok(env, req, { library: LIBRARY, scopes: SCOPES, loginScope: LOGIN_SCOPE });
}
