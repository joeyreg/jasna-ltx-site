/* LTX 登录门禁：首次初始化、登录、忘记密码、改密登出。凭据由 /api/auth 存 Cloudflare KV。 */
(function () {
  'use strict';
  var TOKEN_KEY = 'ltx.authToken';
  var USER_KEY = 'ltx.authUser';

  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  function lsDel(k) { try { localStorage.removeItem(k); } catch (e) {} }
  function getParam(name) { try { return new URLSearchParams(location.search).get(name) || ''; } catch (e) { return ''; } }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  async function api(path, body) {
    var opt = { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json' } };
    if (body) opt.body = JSON.stringify(body);
    var r = await fetch(path, opt);
    var j = {};
    try { j = await r.json(); } catch (e) {}
    return { ok: r.ok, j: j };
  }

  var gateEl = null;
  var bootFn = null;

  function buildGate() {
    if (gateEl) return gateEl;
    gateEl = document.createElement('div');
    gateEl.id = 'ltx-gate';
    gateEl.className = 'ltx-gate';
    gateEl.innerHTML = '';
    document.body.appendChild(gateEl);
    return gateEl;
  }
  function show(html) {
    var g = buildGate();
    g.innerHTML = html;
    g.hidden = false;
    document.documentElement.classList.add('ltx-gated');
    var first = g.querySelector('input, button');
    if (first) first.focus();
  }
  function hide() {
    if (gateEl) { gateEl.hidden = true; gateEl.innerHTML = ''; }
    document.documentElement.classList.remove('ltx-gated');
  }
  function notice(id, text, kind) {
    var el = document.getElementById(id);
    if (!el) return;
    el.textContent = text;
    el.className = 'ltx-gate-notice ' + (kind === 'err' ? 'err' : 'ok');
  }

  function card(inner) {
    return '<div class="ltx-gate-card">' +
      '<div class="ltx-gate-brand"><span class="ssr-mark">Jasna-LTX</span><span>资源库</span></div>' +
      '<p class="ltx-gate-sub">请登录后使用</p>' +
      inner +
      '</div>';
  }
  function field(id, label, type, ph, value) {
    return '<label class="ltx-gate-field"><span>' + esc(label) + '</span>' +
      '<input id="' + id + '" type="' + (type || 'text') + '" autocomplete="off" placeholder="' + esc(ph || '') + '" value="' + esc(value || '') + '"></label>';
  }
  function submitBtn(id, label) {
    return '<button type="submit" class="ltx-primary" id="' + id + '">' + esc(label) + '</button>';
  }

  function loginView() {
    show(card(
      '<form id="ltx-gate-form" class="ltx-gate-form" novalidate>' +
      field('gate-username', '用户名', 'text', '用户名') +
      field('gate-password', '密码', 'password', '密码') +
      '<div id="ltx-gate-notice" class="ltx-gate-notice" role="status"></div>' +
      submitBtn('ltx-gate-submit', '登录') +
      '<button type="button" class="ltx-link-btn" id="gate-forgot">忘记密码？</button>' +
      '</form>'
    ));
    var form = document.getElementById('ltx-gate-form');
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var u = document.getElementById('gate-username').value.trim();
      var p = document.getElementById('gate-password').value;
      var btn = document.getElementById('ltx-gate-submit');
      btn.disabled = true; btn.textContent = '登录中…';
      api('/api/auth/login', { username: u, password: p }).then(function (x) {
        btn.disabled = false; btn.textContent = '登录';
        if (x.ok && x.j.ok) {
          lsSet(TOKEN_KEY, x.j.token);
          lsSet(USER_KEY, x.j.username);
          hide();
          bootFn();
        } else {
          notice('ltx-gate-notice', (x.j && x.j.error) || '登录失败', 'err');
        }
      }).catch(function (err) {
        btn.disabled = false; btn.textContent = '登录';
        notice('ltx-gate-notice', '请求失败：' + err, 'err');
      });
    });
    document.getElementById('gate-forgot').addEventListener('click', forgotView);
  }

  function setupView() {
    show(card(
      '<p class="ltx-gate-tip">首次使用，请创建登录用户名与找回邮箱。</p>' +
      '<form id="ltx-gate-form" class="ltx-gate-form" novalidate>' +
      field('gate-username', '用户名', 'text', '3–32 个字符') +
      field('gate-password', '密码', 'password', '至少 6 位') +
      field('gate-password2', '确认密码', 'password', '再输入一次') +
      field('gate-email', '找回密码邮箱', 'email', '用于忘记密码时发送重置链接') +
      '<div id="ltx-gate-notice" class="ltx-gate-notice" role="status"></div>' +
      submitBtn('ltx-gate-submit', '创建并登录') +
      '</form>'
    ));
    var form = document.getElementById('ltx-gate-form');
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var u = document.getElementById('gate-username').value.trim();
      var p = document.getElementById('gate-password').value;
      var p2 = document.getElementById('gate-password2').value;
      var email = document.getElementById('gate-email').value.trim();
      var btn = document.getElementById('ltx-gate-submit');
      if (p !== p2) { notice('ltx-gate-notice', '两次输入的密码不一致', 'err'); return; }
      btn.disabled = true; btn.textContent = '创建中…';
      api('/api/auth/setup', { username: u, password: p, recoveryEmail: email }).then(function (x) {
        if (!x.ok || !x.j.ok) {
          btn.disabled = false; btn.textContent = '创建并登录';
          notice('ltx-gate-notice', (x.j && x.j.error) || '创建失败', 'err');
          return;
        }
        return api('/api/auth/login', { username: u, password: p }).then(function (y) {
          btn.disabled = false; btn.textContent = '创建并登录';
          if (y.ok && y.j.ok) {
            lsSet(TOKEN_KEY, y.j.token);
            lsSet(USER_KEY, y.j.username);
            hide();
            bootFn();
          } else {
            notice('ltx-gate-notice', (y.j && y.j.error) || '登录失败', 'err');
          }
        });
      }).catch(function (err) {
        btn.disabled = false; btn.textContent = '创建并登录';
        notice('ltx-gate-notice', '请求失败：' + err, 'err');
      });
    });
  }

  function forgotView() {
    show(card(
      '<p class="ltx-gate-tip">输入用户名，重置链接会发到你的找回邮箱（10 分钟内有效）。</p>' +
      '<form id="ltx-gate-form" class="ltx-gate-form" novalidate>' +
      field('gate-username', '用户名', 'text', '用户名') +
      '<div id="ltx-gate-notice" class="ltx-gate-notice" role="status"></div>' +
      submitBtn('ltx-gate-submit', '发送重置邮件') +
      '<button type="button" class="ltx-link-btn" id="gate-back">返回登录</button>' +
      '</form>'
    ));
    var form = document.getElementById('ltx-gate-form');
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var u = document.getElementById('gate-username').value.trim();
      var btn = document.getElementById('ltx-gate-submit');
      btn.disabled = true; btn.textContent = '发送中…';
      api('/api/auth/forgot', { username: u }).then(function (x) {
        btn.disabled = false; btn.textContent = '发送重置邮件';
        if (x.ok && x.j.ok) {
          notice('ltx-gate-notice', '重置邮件已发送，请到邮箱查收（垃圾箱也看一下）。', 'ok');
        } else {
          notice('ltx-gate-notice', (x.j && x.j.error) || '发送失败', 'err');
        }
      }).catch(function (err) {
        btn.disabled = false; btn.textContent = '发送重置邮件';
        notice('ltx-gate-notice', '请求失败：' + err, 'err');
      });
    });
    document.getElementById('gate-back').addEventListener('click', loginView);
  }

  function resetView(token) {
    show(card(
      '<p class="ltx-gate-tip">请设置新密码（至少 6 位）。</p>' +
      '<form id="ltx-gate-form" class="ltx-gate-form" novalidate>' +
      field('gate-password', '新密码', 'password', '至少 6 位') +
      field('gate-password2', '确认新密码', 'password', '再输入一次') +
      '<div id="ltx-gate-notice" class="ltx-gate-notice" role="status"></div>' +
      submitBtn('ltx-gate-submit', '设置新密码') +
      '</form>'
    ));
    var form = document.getElementById('ltx-gate-form');
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var p = document.getElementById('gate-password').value;
      var p2 = document.getElementById('gate-password2').value;
      var btn = document.getElementById('ltx-gate-submit');
      if (p !== p2) { notice('ltx-gate-notice', '两次输入的密码不一致', 'err'); return; }
      btn.disabled = true; btn.textContent = '设置中…';
      api('/api/auth/reset', { token: token, newPassword: p }).then(function (x) {
        btn.disabled = false; btn.textContent = '设置新密码';
        if (x.ok && x.j.ok) {
          lsSet(TOKEN_KEY, x.j.token);
          lsSet(USER_KEY, x.j.username);
          try { history.replaceState(null, '', location.pathname); } catch (err) {}
          hide();
          bootFn();
        } else {
          notice('ltx-gate-notice', (x.j && x.j.error) || '设置失败', 'err');
        }
      }).catch(function (err) {
        btn.disabled = false; btn.textContent = '设置新密码';
        notice('ltx-gate-notice', '请求失败：' + err, 'err');
      });
    });
  }

  window.LTXAuthGate = {
    ready: function (boot) {
      bootFn = boot;
      var token = lsGet(TOKEN_KEY);
      if (token) {
        api('/api/auth/verify', { token: token }).then(function (x) {
          if (x.ok && x.j.ok) {
            lsSet(USER_KEY, x.j.username);
            hide();
            boot();
          } else {
            lsDel(TOKEN_KEY);
            var resetToken = getParam('reset');
            if (resetToken) resetView(resetToken);
            else api('/api/auth/status').then(function (st) { if (st.j && st.j.setup) setupView(); else loginView(); });
          }
        }).catch(function () {
          var resetToken = getParam('reset');
          if (resetToken) resetView(resetToken);
          else api('/api/auth/status').then(function (st) { if (st.j && st.j.setup) setupView(); else loginView(); });
        });
        return;
      }
      var resetToken = getParam('reset');
      if (resetToken) { resetView(resetToken); return; }
      api('/api/auth/status').then(function (st) {
        if (st.j && st.j.setup) setupView(); else loginView();
      }).catch(function () { loginView(); });
    }
  };

  window.LTXAuth = {
    user: function () { return lsGet(USER_KEY) || ''; },
    logout: function () {
      lsDel(TOKEN_KEY);
      lsDel(USER_KEY);
      location.reload();
    },
    changeCredentials: function (patch) {
      return api('/api/auth/credentials', Object.assign({ token: lsGet(TOKEN_KEY) }, patch));
    }
  };
})();
