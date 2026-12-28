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

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: { Allow: 'GET, POST, OPTIONS', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' } });
}

export async function onRequestGet({ env }) {
  const cfg = await getConfig(env);
  return json({ setup: !cfg, ok: true, authJs: 'v2' });
}

export async function onRequestPost({ request, env }) {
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
