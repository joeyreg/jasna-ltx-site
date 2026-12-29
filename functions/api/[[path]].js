/**
 * Jasna-LTX API —— Cloudflare Pages Functions（同域 /api/*）
 * 数据存 KV 绑定 LTX_KV
 */
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type,Authorization',
  'Access-Control-Max-Age': '86400',
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...CORS,
    },
  });
}

function err(reason, status = 400, extra) {
  return json(Object.assign({ ok: false, reason }, extra || {}), status);
}

async function readJSON(request) {
  try {
    return await request.json();
  } catch (e) {
    return {};
  }
}

function str(v, max) {
  return String(v == null ? '' : v).trim().slice(0, max || 2000);
}

async function listKeys(KV, prefix) {
  const out = [];
  let cursor = null;
  for (let i = 0; i < 20; i++) {
    const page = await KV.list(cursor ? { prefix, cursor } : { prefix });
    for (const k of page.keys) out.push(k.name);
    if (page.list_complete) break;
    cursor = page.cursor;
  }
  return out;
}

async function listItems(KV, prefix) {
  const keys = await listKeys(KV, prefix);
  const items = [];
  for (const k of keys) {
    const v = await KV.get(k, 'json');
    if (v) items.push(v);
  }
  return items;
}

const authApi = {};
(function () {
// /api/auth — 登录门禁：初始化、登录、校验、改密、找回密码（凭据存 Cloudflare KV）
const CONFIG_KEY = 'auth:config';
const SECRET_KEY = 'auth:secret';
const RESET_KEY = 'auth:reset:';
const RESET_TTL = 10 * 60 * 1000;
const ITER = 100;

function b64(buf) {
  let bytes;
  if (buf instanceof ArrayBuffer) bytes = new Uint8Array(buf);
  else if (buf instanceof Uint8Array) bytes = buf;
  else bytes = new TextEncoder().encode(String(buf));
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}
function b64d(s) {
  const bin = atob(s);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}
async function pbkdf2Hex(password, saltB64, iterations) {
  // Pages CPU 限制下单次 SHA-256；salt 为随机 16 字节，仍防彩虹表。
  const data = new TextEncoder().encode(String(password) + ':' + saltB64);
  const bits = await crypto.subtle.digest('SHA-256', data);
  return b64(bits);
}
async function hmacHex(secret, msg) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(msg));
  return b64(sig);
}
function json(obj, status) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' },
  });
}
async function getSecret(env) {
  let s = await env.LTX_KV.get(SECRET_KEY);
  if (!s) { s = crypto.randomUUID(); await env.LTX_KV.put(SECRET_KEY, s); }
  return s;
}
async function getConfig(env) {
  const raw = await env.LTX_KV.get(CONFIG_KEY);
  return raw ? JSON.parse(raw) : null;
}
async function signToken(secret, username) {
  const payload = b64(JSON.stringify({ u: username, exp: Date.now() + 30 * 24 * 3600 * 1000 }));
  const sig = await hmacHex(secret, payload);
  return payload + '.' + sig;
}
async function verifyToken(secret, token) {
  if (!token || typeof token !== 'string') return null;
  const i = token.indexOf('.');
  if (i < 0) return null;
  const payload = token.slice(0, i);
  const sig = token.slice(i + 1);
  const expect = await hmacHex(secret, payload);
  if (sig !== expect) return null;
  try {
    const p = JSON.parse(atob(payload));
    if (!p.u || !p.exp || p.exp < Date.now()) return null;
    return p.u;
  } catch (e) { return null; }
}
async function sendEmail(to, subject, text) {
  const r = await fetch('https://formsubmit.co/ajax/' + encodeURIComponent(to), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
    body: JSON.stringify({ subject: subject, message: text }),
  });
  if (!r.ok) throw new Error('邮件服务 HTTP ' + r.status);
  const j = await r.json().catch(() => ({}));
  if (j.success === false) throw new Error(j.message || '邮件发送失败');
}
function validEmail(s) { return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(s || '')); }

authApi.onRequestOptions = async function () {
  return new Response(null, { status: 204, headers: { Allow: 'GET, POST, OPTIONS', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' } });
}

authApi.onRequestGet = async function ({ env }) {
  const cfg = await getConfig(env);
  return json({ setup: !cfg, ok: true });
}

authApi.onRequestPost = async function ({ request, env }) {
  const url = new URL(request.url);
  const path = url.pathname;
  let body = {};
  try { body = await request.json(); } catch (e) { body = {}; }

  if (path === '/api/auth/setup') {
    try {
    const cfg = await getConfig(env);
    if (cfg) return json({ ok: false, error: '账号已初始化，请直接登录' }, 400);
    const username = String(body.username || '').trim();
    const password = String(body.password || '');
    const recoveryEmail = String(body.recoveryEmail || '').trim();
    if (username.length < 3 || username.length > 32) return json({ ok: false, error: '用户名需 3–32 个字符' }, 400);
    if (password.length < 6 || password.length > 128) return json({ ok: false, error: '密码至少 6 位' }, 400);
    if (!validEmail(recoveryEmail)) return json({ ok: false, error: '请填写有效的找回密码邮箱' }, 400);
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const saltB64 = b64(salt);
    const hash = await pbkdf2Hex(password, saltB64, ITER);
    const config = { username: username, salt: saltB64, hash: hash, iterations: ITER, recoveryEmail: recoveryEmail, updatedAt: Date.now() };
    await env.LTX_KV.put(CONFIG_KEY, JSON.stringify(config));
    return json({ ok: true });
    } catch (e) { return json({ ok: false, error: 'SETUP_ERR: ' + (e && e.message || String(e)) }, 500); }
  }

  if (path === '/api/auth/login') {
    const cfg = await getConfig(env);
    if (!cfg) return json({ ok: false, error: '尚未初始化账号' }, 400);
    const username = String(body.username || '').trim();
    const password = String(body.password || '');
    if (username !== cfg.username) return json({ ok: false, error: '用户名或密码错误' }, 400);
    const hash = await pbkdf2Hex(password, cfg.salt, cfg.iterations || ITER);
    if (hash !== cfg.hash) return json({ ok: false, error: '用户名或密码错误' }, 400);
    const secret = await getSecret(env);
    const token = await signToken(secret, cfg.username);
    return json({ ok: true, token: token, username: cfg.username });
  }

  if (path === '/api/auth/verify') {
    const cfg = await getConfig(env);
    if (!cfg) return json({ ok: false, error: '尚未初始化' }, 400);
    const secret = await getSecret(env);
    const u = await verifyToken(secret, String(body.token || ''));
    if (!u || u !== cfg.username) return json({ ok: false, error: '登录已过期' }, 401);
    return json({ ok: true, username: cfg.username });
  }

  if (path === '/api/auth/credentials') {
    const cfg = await getConfig(env);
    if (!cfg) return json({ ok: false, error: '尚未初始化' }, 400);
    const secret = await getSecret(env);
    const u = await verifyToken(secret, String(body.token || ''));
    if (!u || u !== cfg.username) return json({ ok: false, error: '请先登录' }, 401);
    const currentPassword = String(body.currentPassword || '');
    const hash = await pbkdf2Hex(currentPassword, cfg.salt, cfg.iterations || ITER);
    if (hash !== cfg.hash) return json({ ok: false, error: '当前密码不正确' }, 400);
    const patch = {};
    if (body.newUsername !== undefined) {
      const un = String(body.newUsername || '').trim();
      if (un.length < 3 || un.length > 32) return json({ ok: false, error: '新用户名需 3–32 个字符' }, 400);
      patch.username = un;
    }
    if (body.newPassword !== undefined) {
      const pw = String(body.newPassword || '');
      if (pw.length < 6 || pw.length > 128) return json({ ok: false, error: '新密码至少 6 位' }, 400);
      const salt = crypto.getRandomValues(new Uint8Array(16));
      patch.salt = b64(salt);
      patch.hash = await pbkdf2Hex(pw, patch.salt, ITER);
    }
    if (body.recoveryEmail !== undefined) {
      const email = String(body.recoveryEmail || '').trim();
      if (!validEmail(email)) return json({ ok: false, error: '找回邮箱格式不正确' }, 400);
      patch.recoveryEmail = email;
    }
    patch.updatedAt = Date.now();
    const next = Object.assign({}, cfg, patch);
    await env.LTX_KV.put(CONFIG_KEY, JSON.stringify(next));
    return json({ ok: true, username: next.username });
  }

  if (path === '/api/auth/forgot') {
    const cfg = await getConfig(env);
    if (!cfg) return json({ ok: false, error: '尚未初始化' }, 400);
    const username = String(body.username || '').trim();
    // 不区分“用户名不存在/密码错误”，避免枚举用户名
    if (username && username !== cfg.username) return json({ ok: true });
    const token = crypto.getRandomValues(new Uint8Array(24));
    const tokenB64 = b64(token);
    await env.LTX_KV.put(RESET_KEY + tokenB64, JSON.stringify({ username: cfg.username, exp: Date.now() + RESET_TTL }));
    const origin = url.origin;
    const link = origin + '/?reset=' + encodeURIComponent(tokenB64);
    try {
      await sendEmail(cfg.recoveryEmail, 'Jasna-LTX 密码重置', '你的 Jasna-LTX 资源库密码重置链接（10 分钟内有效）：\n\n' + link + '\n\n如果不是你本人操作，请忽略此邮件。');
    } catch (e) {
      await env.LTX_KV.delete(RESET_KEY + tokenB64);
      return json({ ok: false, error: '找回邮件发送失败：' + (e && e.message || e) }, 502);
    }
    return json({ ok: true });
  }

  if (path === '/api/auth/reset') {
    const cfg = await getConfig(env);
    if (!cfg) return json({ ok: false, error: '尚未初始化' }, 400);
    const token = String(body.token || '');
    const raw = await env.LTX_KV.get(RESET_KEY + token);
    if (!raw) return json({ ok: false, error: '重置链接无效或已过期' }, 400);
    const data = JSON.parse(raw);
    if (data.exp < Date.now()) { await env.LTX_KV.delete(RESET_KEY + token); return json({ ok: false, error: '重置链接已过期' }, 400); }
    const password = String(body.newPassword || '');
    if (password.length < 6 || password.length > 128) return json({ ok: false, error: '新密码至少 6 位' }, 400);
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const next = Object.assign({}, cfg, { salt: b64(salt), hash: await pbkdf2Hex(password, b64(salt), ITER), updatedAt: Date.now() });
    await env.LTX_KV.put(CONFIG_KEY, JSON.stringify(next));
    await env.LTX_KV.delete(RESET_KEY + token);
    const secret = await getSecret(env);
    const newToken = await signToken(secret, next.username);
    return json({ ok: true, token: newToken, username: next.username });
  }

  return json({ ok: false, error: 'not found' }, 404);
}

authApi.getSecret = getSecret;
authApi.verifyToken = verifyToken;
})();
export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  let path = url.pathname;
  if (path.length > 1) path = path.replace(/\/+$/, '');
  const method = request.method;

  if (method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

  const KV = env && env.LTX_KV;
  if (!KV) return err('kv binding missing', 500);

  try {
    if (path === '/api/status' && method === 'GET') {
      const c = await listKeys(KV, 'comment:');
      const s = await listKeys(KV, 'submission:');
      const f = await listKeys(KV, 'feedback:');
      return json({
        ok: true,
        status: 'ok',
        deploy: 'authfix-3',
        data: {
          comments: c.length,
          submissions: s.length,
          feedback: f.length,
          updated_at: new Date().toISOString(),
          backend: 'pages-functions',
        },
      });
    }

    if (path === '/api/comments' && method === 'GET') {
      const code = str(url.searchParams.get('code') || url.searchParams.get('movie')
      || url.searchParams.get('id') || '', 64).toUpperCase();
      const client = str(url.searchParams.get('client'), 128);
      if (!code) return err('missing code');
      const items = await listItems(KV, 'comment:' + code + ':');
      items.sort((a, b) => Number(a.id) - Number(b.id));
      const out = items.map((v) => {
        const liked = Array.isArray(v.liked) ? v.liked : [];
        return Object.assign({}, v, {
          likes: liked.length,
          liked: client ? liked.indexOf(client) !== -1 : false,
          mine: client ? v.client === client : false,
        });
      });
      return json({ ok: true, data: { items: out } });
    }

    if (path === '/api/comments' && method === 'POST') {
      const b = await readJSON(request);
      const code = str(b.code || b.movie || b.id || '', 64).toUpperCase();
      const body = str(b.body, 1000);
      const client = str(b.client, 128) || 'anon';
      if (!code || !body) return err('missing code or body');

      const cdKey = 'cooldown:' + client;
      const last = await KV.get(cdKey);
      if (last) {
        const left = 60000 - (Date.now() - Number(last));
        if (left > 0) {
          const sec = Math.ceil(left / 1000);
          return err('cooldown', 429, { retryAfter: sec, retry_after: sec });
        }
      }

      const id = Date.now();
      const item = {
        id, code, body, client,
        likes: 0, liked: [],
        created_at: new Date().toISOString(),
        hp: str(b.hp, 200),
      };
      await KV.put('comment:' + code + ':' + id, JSON.stringify(item));
      await KV.put('idx:comment:' + id, 'comment:' + code + ':' + id);
      await KV.put(cdKey, String(Date.now()), { expirationTtl: 120 });
      return json({ ok: true, data: { item: Object.assign({}, item, { liked: false, mine: true }) } });
    }

    if (path === '/api/comments/like' && method === 'POST') {
      const b = await readJSON(request);
      const id = str(b.id, 40);
      const client = str(b.client, 128) || 'anon';
      if (!id) return err('missing id');
      const fullKey = await KV.get('idx:comment:' + id);
      if (!fullKey) return err('gone', 404);
      const item = await KV.get(fullKey, 'json');
      if (!item) return err('gone', 404);
      const liked = Array.isArray(item.liked) ? item.liked.slice() : [];
      const i = liked.indexOf(client);
      if (!!b.like && i === -1) liked.push(client);
      if (!b.like && i !== -1) liked.splice(i, 1);
      item.liked = liked;
      item.likes = liked.length;
      await KV.put(fullKey, JSON.stringify(item));
      return json({ ok: true, data: { id: item.id, likes: item.likes, liked: liked.indexOf(client) !== -1 } });
    }

    if (path === '/api/comments/delete' && method === 'POST') {
      const b = await readJSON(request);
      const id = str(b.id, 40);
      const client = str(b.client, 128);
      if (!id) return err('missing id');
      if (!client) return err('missing client', 401);
      const idxKey = 'idx:comment:' + id;
      const fullKey = await KV.get(idxKey);
      if (!fullKey) return err('gone', 404);
      const item = await KV.get(fullKey, 'json');
      if (!item) return err('gone', 404);
      if (item.client !== client) return err('forbidden', 401);
      await KV.delete(fullKey);
      await KV.delete(idxKey);
      return json({ ok: true, data: { deleted: true, id: item.id } });
    }

    if (path === '/api/submissions' && method === 'GET') {
      const items = await listItems(KV, 'submission:');
      items.sort((a, b) => Number(a.id) - Number(b.id));
      return json({ ok: true, data: { items } });
    }

    if (path === '/api/submissions' && method === 'POST') {
      const b = await readJSON(request);
      let list = [];
      if (Array.isArray(b)) list = b;
      else if (Array.isArray(b.items)) list = b.items;
      else if (Array.isArray(b.list)) list = b.list;
      else list = [b];
      const client = str(b.client, 128) || 'anon';
      const ids = [];
      for (const raw of list.slice(0, 20)) {
        const code = str(raw && (raw.code || raw.value), 64).toUpperCase();
        if (!code) continue;
        const id = Date.now() + ids.length;
        const item = {
          id, code,
          title: str(raw && raw.title, 300),
          link: str(raw && raw.link, 1000),
          note: str(raw && raw.note, 500),
          client,
          status: 'pending',
          created_at: new Date().toISOString(),
        };
        await KV.put('submission:' + id, JSON.stringify(item));
        ids.push(id);
      }
      if (!ids.length) return err('missing code');
      return json({ ok: true, data: { ids } });
    }

    if (path === '/api/submissions/block' && method === 'POST') {
      const b = await readJSON(request);
      const voter = str(b.voter || b.client, 128);
      if (!voter) return err('missing voter');
      const blocked = b.blocked === undefined ? true : !!b.blocked;
      if (blocked) await KV.put('block:' + voter, '1', { expirationTtl: 2592000 });
      else await KV.delete('block:' + voter);
      return json({ ok: true, data: { voter, blocked } });
    }

    if (path === '/api/feedback' && method === 'GET') {
      const items = await listItems(KV, 'feedback:');
      items.sort((a, b) => Number(a.id) - Number(b.id));
      return json({ ok: true, data: { items } });
    }

    if (path === '/api/feedback' && method === 'POST') {
      const b = await readJSON(request);
      const body = str(b.body || b.message || b.content, 2000);
      const client = str(b.client, 128) || 'anon';
      if (!body) return err('missing body');
      const id = Date.now();
      const item = {
        id,
        kind: str(b.kind || b.type, 40) || 'feedback',
        body,
        contact: str(b.contact, 200),
        client,
        status: 'new',
        created_at: new Date().toISOString(),
      };
      await KV.put('feedback:' + id, JSON.stringify(item));
      return json({ ok: true, data: { item } });
    }

    if (path === '/api/feedback/review' && method === 'POST') {
      const b = await readJSON(request);
      const actions = Array.isArray(b.actions) ? b.actions : [];
      const done = [];
      for (const a of actions.slice(0, 50)) {
        const id = str(a && (a.id || a.key), 40);
        if (!id) continue;
        const key = 'feedback:' + id;
        const item = await KV.get(key, 'json');
        if (!item) { done.push({ id, status: 'gone' }); continue; }
        const action = str(a.action, 20) || 'keep';
        if (action === 'delete') {
          await KV.delete(key);
          done.push({ id, status: 'deleted' });
        } else {
          item.status = action === 'approve' ? 'approved' : action === 'reject' ? 'rejected' : 'reviewed';
          item.reviewed_at = new Date().toISOString();
          await KV.put(key, JSON.stringify(item));
          done.push({ id, status: item.status });
        }
      }
      return json({ ok: true, data: { reviewed: done.length, results: done } });
    }

    if (path === '/api/verify' && method === 'POST') {
      return json({ ok: true, data: { items: [{ success: true }] } });
    }

    if (path === '/api/evidence' && method === 'GET') {
      const b64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
      const bin = atob(b64);
      const arr = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
      return new Response(arr, {
        headers: { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400', ...CORS },
      });
    }

    if (path === '/api/export' && method === 'GET') {
      const c = await listKeys(KV, 'comment:');
      return json({ ok: true, data: { comments: c.length } });
    }

    if (path.indexOf('/api/v2/') === 0) {
      if (path === '/api/v2/app/version') return json({ ok: true, version: 'v4.6.0' });
      return json({ ok: true, data: {} });
    }

    if (path === '/api/auth' || path.indexOf('/api/auth/') === 0) {
      if (method === 'GET') return await authApi.onRequestGet({ env });
      if (method === 'POST') return await authApi.onRequestPost({ request, env });
      return await authApi.onRequestOptions();
    }

    if (path === '/api/data' && (method === 'GET' || method === 'HEAD')) {
      const secret = await authApi.getSecret(env);
      const auth = request.headers.get('Authorization') || '';
      const token = auth.replace(/^Bearer\s+/i, '').trim() || request.headers.get('x-ltx-token') || '';
      const user = await authApi.verifyToken(secret, token);
      if (!user) return json({ ok: false, error: '请先登录' }, 401);
      try {
        const meta = await fetch(new URL('/data/movies.json', request.url), { method: method === 'HEAD' ? 'HEAD' : 'GET', cache: 'no-store' });
        if (!meta.ok) return json({ ok: false, error: '数据不存在' }, 404);
        const len = meta.headers.get('content-length') || '';
        if (method === 'HEAD') return new Response(null, { status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': len } });
        const body = await meta.text();
        return new Response(body, { status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': len } });
      } catch (e) { return json({ ok: false, error: '读取数据失败' }, 500); }
    }
    if (path === '/api/probe-crypto' && method === 'GET') {
      try {
        const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('probe'));
        return json({ ok: true, sha: Array.from(new Uint8Array(d)).map(x=>x.toString(16)).join(''), len: d.byteLength });
      } catch (e) { return json({ ok: false, error: 'crypto failed: ' + (e && e.message) }, 500); }
    }
    if (path === '/api/probe-grv' && method === 'GET') {
      try { const r = crypto.getRandomValues(new Uint8Array(4)); return json({ ok: true, rand: Array.from(r) }); } catch (e) { return json({ ok: false, error: 'grv failed: ' + (e && e.message) }, 500); }
    }
    return err('not found', 404);
  } catch (e) {
    return err('server error: ' + (e && e.message ? e.message : 'unknown'), 500);
  }
}
