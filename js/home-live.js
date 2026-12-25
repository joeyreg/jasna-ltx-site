/* Jasna-LTX 首页：原站新版 SSR 样式 + 本地静态数据交互（不依赖原站 API） */
(function () {
  'use strict';

  var PAGE = 60;
  var ACTOR_LIMIT = 48;
  var DAY = 86400000;
  var WINDOWS = { day: DAY, week: 7 * DAY, month: 30 * DAY };
  var SORTS = ['score', 'added', 'date', 'votes'];
  var STATUSES = ['all', 'ok', 'pending'];
  var state = { q: '', actor: '', status: 'all', win: 'day', sort: 'score', visible: PAGE };
  var data = null;
  var items = [];
  var byCode = new Map();
  var actorCounts = new Map();
  var dataSig = '';
  var reloading = false;
  var toastTimer = 0;
  var detailEl = null;
  var detailReturnFocus = null;

  function $(selector, root) { return (root || document).querySelector(selector); }
  function $$(selector, root) { return Array.prototype.slice.call((root || document).querySelectorAll(selector)); }

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function num(v) { var n = Number(v); return Number.isFinite(n) ? n : 0; }
  function fmtScore(v) { var n = num(v); return n > 0 ? n.toFixed(2) : '0.00'; }

  function genreName(g) {
    var m = data && data.genres ? data.genres[g] : null;
    if (Array.isArray(m)) return m[0] || g;
    if (typeof m === 'string') return m;
    return g;
  }

  // jdbstatic/DMM reject ordinary image requests from this site with a Cloudflare block.
  // Route catalog covers and avatars through the existing same-origin image proxy.
  function proxiedImage(value, w, h) {
    if (!value) return '';
    var u = String(value);
    if (u.indexOf('/api/img') === 0) return u;
    try {
      var host = new URL(u).hostname.toLowerCase();
      if (host === 'pics.dmm.co.jp' || host === 'cf.javfree.me' || host === 'javfree.me' ||
          host.endsWith('.jdbstatic.com') || host === 'pbs.twimg.com' || host === 'video.twimg.com') {
        return '/api/img?w=' + w + '&h=' + h + '&u=' + encodeURIComponent(u);
      }
    } catch (e) {}
    return u;
  }

  function readUrl() {
    var p = new URLSearchParams(location.search);
    state.q = (p.get('q') || '').trim().slice(0, 120);
    state.actor = (p.get('actor') || '').trim();
    state.status = STATUSES.indexOf(p.get('status')) >= 0 ? p.get('status') : 'all';
    var w = p.get('win');
    state.win = ['day', 'week', 'month', 'all'].indexOf(w) >= 0 ? w : ((state.q || state.actor) ? 'all' : 'day');
    state.sort = SORTS.indexOf(p.get('sort')) >= 0 ? p.get('sort') : 'score';
  }

  function writeUrl() {
    var p = new URLSearchParams();
    if (state.q) p.set('q', state.q);
    if (state.actor) p.set('actor', state.actor);
    if (state.status !== 'all') p.set('status', state.status);
    if (state.win !== 'day') p.set('win', state.win);
    if (state.sort !== 'score') p.set('sort', state.sort);
    var qs = p.toString();
    history.replaceState(null, '', location.pathname + (qs ? '?' + qs : '') + location.hash);
  }

  function isPlaceholderActor(name) {
    return !name || name === 'N' || name === 'A' || name === 'N/A';
  }

  function prepareData(raw) {
    data = raw;
    items = (raw && Array.isArray(raw.items)) ? raw.items.filter(function (it) { return it && it.code; }) : [];
    var counts = new Map();
    items.forEach(function (it) {
      if (Array.isArray(it.actors)) it.actors = it.actors.filter(function (a) { return !isPlaceholderActor(a); });
      else it.actors = [];
      it._score = num(it.score);
      it._added = num(it.added_at);
      it._votes = num(it.votes);
      it._cover = proxiedImage(it.cover, 360, 500);
      var gs = [];
      if (Array.isArray(it.genres)) {
        it.genres.forEach(function (g) { var n = genreName(g); if (n) gs.push(n); });
      }
      it._genres = gs;
      it._hay = [it.code, String(it.code || '').replace(/-/g, ''), it.title, it.title_zh, it.actors.join(' '), it.maker, gs.join(' ')]
        .join(' ').toLowerCase();
      it.actors.forEach(function (a) { counts.set(a, (counts.get(a) || 0) + 1); });
      byCode.set(it.code, it);
    });
    actorCounts = counts;
  }

  function countByStatus() {
    var ok = 0;
    for (var i = 0; i < items.length; i++) if (!items[i].pending) ok++;
    return { all: items.length, ok: ok, pending: items.length - ok };
  }

  function filteredItems() {
    var out = items;
    if (state.status === 'ok') out = out.filter(function (it) { return !it.pending; });
    else if (state.status === 'pending') out = out.filter(function (it) { return !!it.pending; });
    if (state.actor) out = out.filter(function (it) { return it.actors.indexOf(state.actor) >= 0; });
    if (state.q) {
      var tokens = state.q.toLowerCase().split(/\s+/).filter(Boolean);
      out = out.filter(function (it) { return tokens.every(function (t) { return it._hay.indexOf(t) >= 0; }); });
    }
    if (state.win !== 'all') {
      var cutoff = Date.now() - WINDOWS[state.win];
      out = out.filter(function (it) { return it._added >= cutoff; });
    }
    out = out.slice();
    out.sort(function (a, b) {
      var d = 0;
      if (state.sort === 'score') d = b._score - a._score;
      else if (state.sort === 'added') d = b._added - a._added;
      else if (state.sort === 'votes') d = b._votes - a._votes;
      else if (state.sort === 'date') d = String(b.date || '').localeCompare(String(a.date || ''));
      return d || b._added - a._added || String(a.code).localeCompare(String(b.code));
    });
    return out;
  }

  function cardHtml(it) {
    var title = it.title_zh || it.title || it.code;
    var meta = it.actors.slice(0, 3).join(' · ');
    if (it.date) meta += (meta ? ' · ' : '') + it.date;
    return '<a class="ssr-card" href="#movie=' + encodeURIComponent(it.code) + '" data-code="' + esc(it.code) + '">' +
      '<div class="ssr-thumb">' +
      (it._cover ? '<img src="' + esc(it._cover) + '" alt="' + esc(it.code + ' ' + (it.title || '')) + '" loading="lazy" decoding="async">' : '') +
      '<span class="ssr-code">' + esc(it.code) + '</span>' +
      '<span class="ssr-score">★ ' + fmtScore(it.score) + '</span>' +
      '</div>' +
      '<div class="ssr-body">' +
      '<h2 class="ssr-title">' + esc(title) + '</h2>' +
      '<div class="ssr-meta">' + esc(meta) + '</div>' +
      '</div></a>';
  }

  function renderGrid(list, total) {
    var grid = $('.ssr-grid');
    if (!grid) return;
    if (!list.length) {
      grid.innerHTML = '<div class="ltx-empty">没有找到匹配的作品。换个关键词、演员或时间范围试试。</div>';
    } else {
      grid.innerHTML = list.map(cardHtml).join('');
    }
    var more = $('#ltx-more');
    var info = $('#ltx-more-info');
    if (more) {
      more.hidden = total <= state.visible;
      if (info) info.textContent = total ? ('已显示 ' + Math.min(state.visible, total) + ' / ' + total) : '';
    }
  }

  function renderToolbar(total) {
    var bar = $('.ssr-toolbar');
    if (!bar) return;
    var c = countByStatus();
    var segs = [
      ['all', '全部 ' + c.all],
      ['ok', '已确认 ' + c.ok],
      ['pending', '待确认 ' + c.pending]
    ].map(function (x) {
      return '<button type="button" class="ssr-seg' + (state.status === x[0] ? ' on' : '') + '" data-status="' + x[0] + '">' + x[1] + '</button>';
    }).join('');
    var info = '找到 ' + total + ' 部';
    if (state.q) info += ' · 搜索：' + esc(state.q);
    if (state.actor) info += ' · 演员：' + esc(state.actor);
    bar.innerHTML = '<div class="ssr-segs">' + segs + '</div>' +
      '<span class="ltx-result-info" id="ltx-result-info">' + info + '</span>';
  }

  function renderScoreBar() {
    var bar = $('.ssr-score-bar');
    if (!bar) return;
    var desc = {
      day: '近 24 小时入库的高分作品 · 按评分排序',
      week: '近 7 天入库的高分作品 · 按评分排序',
      month: '近 30 天入库的高分作品 · 按评分排序',
      all: '全部作品 · 按评分排序'
    }[state.win] || '';
    var wins = [['day', '今日'], ['week', '本周'], ['month', '本月'], ['all', '全部']].map(function (x) {
      return '<button type="button" class="ssr-score-win' + (state.win === x[0] ? ' on' : '') + '" data-win="' + x[0] + '">' + x[1] + '</button>';
    }).join('');
    bar.innerHTML = '<div class="ssr-score-info"><span class="ssr-score-head"><span class="ssr-score-star">★</span><span>综合评分</span></span>' +
      '<span class="ssr-score-desc">' + desc + '</span></div><div class="ssr-score-wins">' + wins + '</div>';
  }

  function renderSidebar() {
    var nav = $('.ssr-side-list');
    if (!nav) return;
    var q = ($('#ltx-actor-q') && $('#ltx-actor-q').value ? $('#ltx-actor-q').value : '').trim().toLowerCase();
    var arr = Array.from(actorCounts.entries()).sort(function (a, b) { return b[1] - a[1] || a[0].localeCompare(b[0], 'ja'); });
    if (q) arr = arr.filter(function (x) { return x[0].toLowerCase().indexOf(q) >= 0; });
    var show = arr.slice(0, ACTOR_LIMIT);
    var avatars = (data && data.avatars) || {};
    var html = '<a class="ssr-actor-row sep' + (!state.actor ? ' on' : '') + '" data-actor="" href="?">' +
      '<span class="ssr-ava ssr-ava-all">★</span><span class="ssr-actor-name">全部</span>' +
      '<span class="ssr-actor-cnt">' + items.length + '</span></a>';
    html += show.map(function (x) {
      var name = x[0];
      var av = proxiedImage(avatars[name], 72, 72);
      var avHtml = av ? '<img class="ssr-ava" src="' + esc(av) + '" alt="" loading="lazy" decoding="async">' :
        '<span class="ssr-ava ssr-ava-all">' + esc(name.slice(0, 1)) + '</span>';
      return '<a class="ssr-actor-row' + (state.actor === name ? ' on' : '') + '" data-actor="' + esc(name) + '" href="?actor=' + encodeURIComponent(name) + '">' +
        avHtml + '<span class="ssr-actor-name">' + esc(name) + '</span><span class="ssr-actor-cnt">' + x[1] + '</span></a>';
    }).join('');
    nav.innerHTML = html;
    var note = $('#ltx-actor-note');
    if (note) {
      note.textContent = q
        ? '找到 ' + arr.length + ' 位 · 仅显示前 ' + show.length + ' 位'
        : '共 ' + actorCounts.size + ' 位，只渲染前 ' + ACTOR_LIMIT + ' 位热门女优 · 可用上方搜索';
    }
  }

  function refresh(reset) {
    if (reset) state.visible = PAGE;
    if (!data) return;
    var list = filteredItems();
    renderGrid(list.slice(0, state.visible), list.length);
    renderToolbar(list.length);
    renderScoreBar();
  }

  function closeDetail() {
    if (!detailEl) return;
    detailEl.hidden = true;
    document.body.style.overflow = '';
    if (detailReturnFocus && typeof detailReturnFocus.focus === 'function') {
      try { detailReturnFocus.focus(); } catch (e) {}
    }
    detailReturnFocus = null;
    if (location.hash.indexOf('#movie=') === 0) history.replaceState(null, '', location.pathname + location.search);
  }

  function showDetail(code) {
    if (!detailEl || !byCode.has(code)) return;
    var it = byCode.get(code);
    var title = it.title_zh || it.title || it.code;
    var alt = it.title && it.title !== title ? it.title : '';
    var meta = [it.maker, it.director, it.date].filter(Boolean).join(' · ');
    var genres = (it.genres || []).map(genreName).filter(Boolean);
    var actors = (it.actors || []).map(function (a) {
      return '<button type="button" class="ltx-chip" data-detail-actor="' + esc(a) + '">' + esc(a) + '</button>';
    }).join(' ');
    var links = Array.from(new Set([].concat(it.links || [], it.link ? [it.link] : []).filter(function (x) { return typeof x === 'string' && x; })));
    var linksHtml = links.length ? links.map(function (l) {
      return '<div class="ltx-link-row"><code>' + esc(l) + '</code><button type="button" class="ltx-mini" data-copy-link="' + esc(l) + '">复制</button></div>';
    }).join('') : '<span class="ltx-muted">暂无链接</span>';
    detailEl.innerHTML = '<div class="ltx-dialog" role="dialog" aria-modal="true" aria-labelledby="ltx-detail-title">' +
      '<button type="button" class="ltx-detail-x" id="ltx-detail-x" aria-label="关闭详情">×</button>' +
      '<div class="ltx-detail-grid">' +
      (it.cover ? '<img class="ltx-detail-cover" src="' + esc(proxiedImage(it.cover, 640, 900)) + '" alt="' + esc(it.code + ' ' + (it.title || '')) + '">' : '') +
      '<div class="ltx-detail-main">' +
      '<div class="ltx-detail-code">' + esc(it.code) + ' <span>★ ' + fmtScore(it.score) + '</span></div>' +
      '<h2 id="ltx-detail-title">' + esc(title) + '</h2>' +
      (alt ? '<div class="ltx-detail-alt">' + esc(alt) + '</div>' : '') +
      (meta ? '<div class="ltx-detail-meta">' + esc(meta) + '</div>' : '') +
      (actors ? '<div class="ltx-detail-field"><b>演员</b><div>' + actors + '</div></div>' : '') +
      (genres.length ? '<div class="ltx-detail-field"><b>类别</b><div>' + genres.map(function (g) { return '<span class="ltx-chip">' + esc(g) + '</span>'; }).join(' ') + '</div></div>' : '') +
      '<div class="ltx-detail-field ltx-detail-links"><b>资源链接</b><div>' + linksHtml + '</div></div>' +
      '<div class="ltx-detail-actions">' +
      (it.url ? '<a class="ltx-mini" href="' + esc(it.url) + '" target="_blank" rel="noopener noreferrer">JavDB 页面 ↗</a>' : '') +
      (it.subtitle ? '<a class="ltx-mini" href="' + esc(it.subtitle) + '" target="_blank" rel="noopener noreferrer">字幕文件 ↗</a>' : '') +
      '</div></div></div></div>';
    detailEl.hidden = false;
    document.body.style.overflow = 'hidden';
    var x = $('#ltx-detail-x');
    if (x) x.focus();
  }

  function syncDetailFromHash() {
    var m = /^#movie=(.+)$/.exec(location.hash || '');
    if (m) {
      var code = m[1];
      try { code = decodeURIComponent(code); } catch (e) {}
      if (byCode.has(code)) showDetail(code); else { closeDetail(); showToast('没有找到这部作品'); }
    } else {
      if (detailEl) detailEl.hidden = true;
      document.body.style.overflow = '';
    }
  }

  function initDetail() {
    detailEl = document.createElement('div');
    detailEl.id = 'ltx-detail-modal';
    detailEl.className = 'ltx-modal';
    detailEl.hidden = true;
    document.body.appendChild(detailEl);
    detailEl.addEventListener('click', function (e) {
      if (e.target === detailEl || e.target.closest('#ltx-detail-x')) { closeDetail(); return; }
      var a = e.target.closest('[data-detail-actor]');
      if (a) {
        state.actor = a.getAttribute('data-detail-actor');
        state.win = 'all';
        state.visible = PAGE;
        closeDetail();
        writeUrl();
        renderSidebar();
        refresh(true);
        window.scrollTo(0, 0);
        return;
      }
      var cp = e.target.closest('[data-copy-link]');
      if (cp) {
        var text = cp.getAttribute('data-copy-link');
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(function () { showToast('链接已复制'); }, function () { showToast('复制失败，请手动选择文本'); });
        }
      }
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && detailEl && !detailEl.hidden) closeDetail();
    });
    window.addEventListener('hashchange', syncDetailFromHash);
  }

  function showToast(text, ms) {
    var el = $('#ltx-toast');
    if (!el) return;
    el.textContent = text;
    el.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.hidden = true; }, ms || 6000);
  }

  function bindUpdate() {
    var btn = $('#ltx-update');
    if (!btn) return;
    var label = btn.textContent;
    btn.addEventListener('click', function () {
      if (btn.disabled) return;
      btn.disabled = true;
      btn.textContent = '更新中…';
      fetch('/api/sync', { method: 'POST' }).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); }).then(function (x) {
        var j = x.j || {};
        if (j.ok) {
          showToast('已触发更新：抓取和部署约需 5～15 分钟，完成后页面会自动刷新', 10000);
          setTimeout(function () { btn.disabled = false; btn.textContent = label; }, 1200000);
        } else {
          showToast('更新失败：' + (j.error || '未知错误'), 8000);
          btn.disabled = false;
          btn.textContent = label;
        }
      }).catch(function (e) {
        showToast('请求失败：' + e, 6000);
        btn.disabled = false;
        btn.textContent = label;
      });
    });
  }

  function signatureOf(h) {
    return [h.get('etag') || '', h.get('last-modified') || '', h.get('content-length') || ''].join('|');
  }

  function reloadNotice() {
    if (reloading) return;
    reloading = true;
    var el = document.createElement('div');
    el.className = 'ltx-toast ltx-reload-toast';
    el.setAttribute('role', 'status');
    document.body.appendChild(el);
    var left = 3;
    el.textContent = '资源库有更新，' + left + ' 秒后自动刷新…';
    var t = setInterval(function () {
      left -= 1;
      if (left <= 0) { clearInterval(t); location.reload(); return; }
      el.textContent = '资源库有更新，' + left + ' 秒后自动刷新…';
    }, 1000);
  }

  function checkDataChanged() {
    if (reloading) return;
    fetch('data/movies.json?ping=' + Date.now(), { method: 'HEAD', cache: 'no-store' }).then(function (r) {
      if (!r.ok) return;
      var s = signatureOf(r.headers);
      if (!dataSig) { dataSig = s; return; }
      if (s && s !== dataSig) reloadNotice();
    }).catch(function () {});
  }

  function bindControls() {
    var q = $('#ltx-q');
    if (q) {
      q.value = state.q;
      var timer = 0;
      q.addEventListener('input', function () {
        clearTimeout(timer);
        timer = setTimeout(function () {
          state.q = q.value.trim().slice(0, 120);
          if (state.q) state.win = 'all';
          state.visible = PAGE;
          writeUrl();
          renderSidebar();
          refresh(true);
        }, 160);
      });
    }
    var aq = $('#ltx-actor-q');
    if (aq) {
      var at = 0;
      aq.addEventListener('input', function () { clearTimeout(at); at = setTimeout(renderSidebar, 120); });
    }
    var sort = $('#ltx-sort');
    if (sort) {
      sort.value = state.sort;
      sort.addEventListener('change', function () { state.sort = sort.value; state.visible = PAGE; writeUrl(); refresh(true); });
    }
    document.addEventListener('click', function (e) {
      var seg = e.target.closest('.ssr-seg');
      if (seg) { state.status = seg.getAttribute('data-status'); state.visible = PAGE; writeUrl(); refresh(true); return; }
      var win = e.target.closest('.ssr-score-win');
      if (win) { state.win = win.getAttribute('data-win'); state.visible = PAGE; writeUrl(); refresh(true); return; }
      var actor = e.target.closest('[data-actor]');
      if (actor) {
        if (actor.tagName === 'A' && e.metaKey) return;
        e.preventDefault();
        state.actor = actor.getAttribute('data-actor') || '';
        if (state.actor) state.win = 'all';
        state.visible = PAGE;
        writeUrl();
        renderSidebar();
        refresh(true);
        window.scrollTo(0, 0);
        return;
      }
      var more = e.target.closest('#ltx-load-more');
      if (more) { state.visible += PAGE; refresh(false); }
    });
  }

  fetch('data/movies.json?ts=' + Date.now(), { cache: 'no-store' }).then(function (r) {
    if (!r.ok) throw new Error('HTTP ' + r.status);
    dataSig = signatureOf(r.headers);
    return r.json();
  }).then(function (raw) {
    prepareData(raw);
    var scoreBar = $('.ssr-score-bar');
    if (scoreBar) scoreBar.removeAttribute('aria-hidden');
    readUrl();
    bindControls();
    initDetail();
    renderSidebar();
    refresh(true);
    syncDetailFromHash();
    var aq = $('#ltx-actor-q');
    if (aq) aq.value = '';
    setTimeout(checkDataChanged, 4000);
    setInterval(checkDataChanged, 60000);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) checkDataChanged(); });
  }).catch(function (e) {
    var grid = $('.ssr-grid');
    if (grid) grid.innerHTML = '<div class="ltx-empty">数据加载失败：' + esc(e && e.message || e) + '，请刷新重试。</div>';
    showToast('数据加载失败，请刷新重试', 6000);
  });

  bindUpdate();
})();
