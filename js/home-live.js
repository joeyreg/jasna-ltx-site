/* Jasna-LTX 首页：原站新版 SSR 样式 + 本地静态数据交互（不依赖原站 API） */
(function () {
  'use strict';

  var PAGE = 60;
  var ACTOR_LIMIT = 48;
  var DAY = 86400000;
  var WINDOWS = { day: DAY, week: 7 * DAY, month: 30 * DAY };
  var SORTS = ['score', 'added', 'date', 'votes', 'random'];
  var DMM_1_PREFIX = new Set('AEGE,AKDL,DANDY,DLDSS,DRPT,DVDES,FNS,FSDSS,FSET,FTAV,HAWA,HBAD,HNAMH,IENF,INDI,KIRE,MSFH,MTALL,NAMH,NAMHVR,NHDTA,NHDTB,NHDTC,NOSKN,PFT,PIH,RCTD,SDAB,SDAM,SDDE,SDEN,SDJS,SDMT,SDMU,SDNM,SDSI,SGKI,STAR,STARS,START,SUN,SVDVD,SVFLA,SVMGM,SVVRT,SW,SYBI'.split(','));
  var DMM_118_PREFIX = new Set('ABP,ABS,BGN,CHN,DOCP,EDD,EIKR,EVO,FRD,GNAB,INU,JBS,JOB,MAS,MEK,PXH,SGA,SRS,TEM,WAT,YRZ'.split(','));
  var PREF_DEFAULTS = { cleanNames: true, removeWantedOnDownload: false, askResourceOnDownload: true, originalTitle: false, showAdded: true, showDetail: true, showSubtitle: true, hideDownloaded: false, hideWanted: false, dmmCover: false, cleanCover: false, coverMode: 'portrait', browseMode: 'waterfall' };
  var STATUSES = ['all', 'ok', 'pending'];
  var state = { q: '', actor: '', status: 'all', win: 'day', sort: 'score', visible: PAGE, wantView: false, listId: '' };
  var data = null;
  var items = [];
  var byCode = new Map();
  var actorCounts = new Map();
  var dataSig = '';
  var reloading = false;
  var toastTimer = 0;
  var detailEl = null;
  var detailReturnFocus = null;
  var detailCode = '';
  var menuEl = null;
  var menuReturnFocus = null;
  var favorites = new Set();
  var expects = new Set();
  var playlists = [];
  var randomSalt = Date.now();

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
  // Older sync versions stored a pre-cropped /api/img?w=360&h=500 URL in data. Unwrap its
  // original source first, so portrait/landscape card sizes can request the proper image
  // instead of reusing that fixed portrait thumbnail forever.
  function unwrapImageUrl(value) {
    var s = String(value || '');
    for (var i = 0; i < 3; i++) {
      try {
        var u = new URL(s, location.origin);
        if (u.pathname === '/api/img') {
          var inner = u.searchParams.get('u');
          if (inner) { s = inner; continue; }
        }
      } catch (e) {}
      break;
    }
    return s;
  }

  function proxiedImage(value, w, h) {
    if (!value) return '';
    var u = unwrapImageUrl(value);
    if (!u) return '';
    if (u.indexOf('/api/img') === 0) return u;
    try {
      var host = new URL(u).hostname.toLowerCase();
      if (host === 'pics.dmm.co.jp' || host === 'cf.javfree.me' || host === 'javfree.me' ||
          host.endsWith('.jdbstatic.com') || host === 'pbs.twimg.com' || host === 'video.twimg.com') {
        return '/api/img?w=' + w + (h ? '&h=' + h : '') + '&u=' + encodeURIComponent(u);
      }
    } catch (e) {}
    return u;
  }

  function safeRead(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      if (!raw) return fallback;
      var value = JSON.parse(raw);
      return value == null ? fallback : value;
    } catch (e) { return fallback; }
  }
  function safeWrite(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) {}
  }
  function loadLocalState() {
    var f = safeRead('ltx.favs.v1', []);
    favorites = new Set(Array.isArray(f) ? f.filter(function (x) { return typeof x === 'string' && x; }) : []);
    var ex = safeRead('ltx.expects.v1', []);
    expects = new Set(Array.isArray(ex) ? ex.filter(function (x) { return typeof x === 'string' && x; }) : []);
    var pl = safeRead('ltx.playlists.v1', []);
    playlists = Array.isArray(pl) ? pl.filter(function (p) { return p && typeof p.id === 'string' && typeof p.name === 'string'; }).map(function (p) {
      return { id: p.id, name: p.name, codes: Array.isArray(p.codes) ? p.codes.filter(function (x) { return typeof x === 'string'; }) : [], created: p.created || 0 };
    }) : [];
  }
  function saveFavorites() { safeWrite('ltx.favs.v1', Array.from(favorites)); }
  function saveExpects() { safeWrite('ltx.expects.v1', Array.from(expects)); }
  function savePlaylists() { safeWrite('ltx.playlists.v1', playlists); }
  function getPrefs() {
    var stored = safeRead('ltx.prefs', {});
    var p = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
    var out = {};
    Object.keys(PREF_DEFAULTS).forEach(function (k) { out[k] = p[k] === undefined ? PREF_DEFAULTS[k] : p[k]; });
    return out;
  }
  function setPrefs(patch) { var p = getPrefs(); Object.keys(patch).forEach(function (k) { p[k] = patch[k]; }); safeWrite('ltx.prefs', p); }

  function hashCode(s) {
    var h = 2166136261;
    s = String(s);
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }

  function activeList() {
    if (!state.listId) return null;
    for (var i = 0; i < playlists.length; i++) if (playlists[i].id === state.listId) return playlists[i];
    return null;
  }

  function normalizeCode(value) {
    var c = String(value || '').trim().toUpperCase().replace(/[_\s]+/g, '-');
    if (/^[A-Z]+[0-9]+$/.test(c)) c = c.replace(/^([A-Z]+)([0-9]+)$/, '$1-$2');
    return c;
  }

  function dmmCoverUrls(code) {
    var m = /^([A-Za-z]+)-?(\d+)$/.exec(code || '');
    if (!m) return [];
    var prefix = m[1].toUpperCase();
    var stem = prefix.toLowerCase() + m[2].padStart(5, '0');
    var ids = DMM_1_PREFIX.has(prefix) ? ['1' + stem] : (DMM_118_PREFIX.has(prefix) ? ['118' + stem] : [stem, '1' + stem, '118' + stem]);
    return ids.map(function (id) { return 'https://pics.dmm.co.jp/digital/video/' + id + '/' + id + 'pl.jpg'; });
  }

  function coverCandidates(it) {
    var p = getPrefs();
    var portrait = { url: it._cover || proxiedImage(it.cover, 800, 0), dmm: false };
    var dmm = dmmCoverUrls(it.code).map(function (u) { return { url: proxiedImage(u, 800, 0), dmm: true }; });
    var ordered = p.dmmCover ? dmm.concat([portrait]) : [portrait].concat(dmm);
    var out = [];
    var seen = new Set();
    ordered.forEach(function (x) { if (x && x.url && !seen.has(x.url)) { seen.add(x.url); out.push(x); } });
    return out;
  }

  function fmtAdded(ms) {
    if (!ms) return '';
    var d = new Date(Number(ms));
    if (isNaN(d.getTime())) return '';
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function readUrl() {
    var p = new URLSearchParams(location.search);
    state.q = (p.get('q') || '').trim().slice(0, 120);
    state.actor = (p.get('actor') || '').trim();
    state.status = STATUSES.indexOf(p.get('status')) >= 0 ? p.get('status') : 'all';
    var w = p.get('win');
    state.win = ['day', 'week', 'month', 'all'].indexOf(w) >= 0 ? w : ((state.q || state.actor) ? 'all' : 'day');
    state.sort = SORTS.indexOf(p.get('sort')) >= 0 ? p.get('sort') : 'score';
    state.wantView = p.get('want') === '1';
    state.listId = p.get('list') || '';
  }

  function writeUrl() {
    var p = new URLSearchParams();
    if (state.q) p.set('q', state.q);
    if (state.actor) p.set('actor', state.actor);
    if (state.status !== 'all') p.set('status', state.status);
    if (state.win !== 'day') p.set('win', state.win);
    if (state.sort !== 'score') p.set('sort', state.sort);
    if (state.wantView) p.set('want', '1');
    if (state.listId) p.set('list', state.listId);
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
      // Keep the source aspect ratio and request a full-size 800px-wide source; the CSS then
      // crops with the original site's object-position rules for 竖图/横图.
      it._cover = proxiedImage(it.cover, 800, 0);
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
    if (state.wantView) out = out.filter(function (it) { return favorites.has(it.code); });
    else if (getPrefs().hideWanted) out = out.filter(function (it) { return !favorites.has(it.code); });
    if (getPrefs().hideDownloaded) {
      var downloadedCodes = safeRead('ltx.downloaded.v1', []);
      if (Array.isArray(downloadedCodes) && downloadedCodes.length) {
        var downloadedSet = new Set(downloadedCodes);
        out = out.filter(function (it) { return !downloadedSet.has(it.code); });
      }
    }
    if (state.listId) {
      var lp = activeList();
      if (lp) { var lpCodes = new Set(lp.codes); out = out.filter(function (it) { return lpCodes.has(it.code); }); }
    }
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
      else if (state.sort === 'random') d = hashCode(a.code + '|' + randomSalt) - hashCode(b.code + '|' + randomSalt);
      return d || b._added - a._added || String(a.code).localeCompare(String(b.code));
    });
    return out;
  }

  function cardHtml(it) {
    var p = getPrefs();
    var title = p.originalTitle ? (it.title || it.title_zh || it.code) : (it.title_zh || it.title || it.code);
    var meta = it.actors.slice(0, 3).join(' · ');
    if (it.date) meta += (meta ? ' · ' : '') + it.date;
    if (p.showAdded && it._added) meta += (meta ? ' · ' : '') + fmtAdded(it._added) + ' 入库';
    var fav = favorites.has(it.code);
    var candidates = coverCandidates(it);
    var cover = candidates[0] ? candidates[0].url : '';
    var coverIsDmm = candidates[0] && candidates[0].dmm ? '1' : '0';
    var coverQueue = JSON.stringify(candidates.slice(1));
    var subtitleBadge = p.showSubtitle && it.subtitle
      ? '<span class="ssr-subbadge" role="button" tabindex="0" data-subtitle-link="' + esc(it.subtitle) + '" title="下载中文字幕">字</span>' : '';
    var detailLink = p.showDetail && it.url
      ? '<span class="ltx-card-detail" role="link" tabindex="0" data-ext-link="' + esc(it.url) + '">详情 ↗</span>' : '';
    return '<div class="ltx-card-wrap"><a class="ssr-card" href="#movie=' + encodeURIComponent(it.code) + '" data-code="' + esc(it.code) + '">' +
      '<div class="ssr-thumb">' +
      (cover ? '<img src="' + esc(cover) + '" data-cover-queue="' + esc(coverQueue) + '" data-cover-dmm="' + coverIsDmm + '" alt="' + esc(it.code + ' ' + (it.title || '')) + '" loading="lazy" decoding="async">' : '') +
      '<span class="ssr-code">' + esc(it.code) + '</span>' +
      subtitleBadge +
      '<span class="ssr-score">★ ' + fmtScore(it.score) + '</span>' +
      '</div>' +
      '<div class="ssr-body">' +
      '<h2 class="ssr-title">' + esc(title) + '</h2>' +
      '<div class="ssr-meta">' + esc(meta) + '</div>' +
      detailLink +
      '</div></a>' +
      '<button type="button" class="ltx-card-fav' + (fav ? ' on' : '') + '" data-card-fav="' + esc(it.code) + '" aria-pressed="' + (fav ? 'true' : 'false') + '" aria-label="' + (fav ? '取消收藏 ' : '加入收藏 ') + esc(it.code) + '" title="' + (fav ? '取消收藏' : '加入收藏') + '">' + (fav ? '♥' : '♡') + '</button></div>';
  }

  function renderGrid(list, total, pager) {
    var grid = $('.ssr-grid');
    if (!grid) return;
    if (!list.length) {
      var emptyText = '没有找到匹配的作品。换个关键词、演员或时间范围试试。';
      if (state.wantView) emptyText = '还没有收藏作品。点卡片右上角的 ♡ 就可以把作品加入收藏。';
      else if (state.listId) emptyText = activeList() ? '这个片单里还没有作品。打开任意作品详情，在「收藏与片单」里加入这个片单。' : '这个片单不存在或已被删除。';
      grid.innerHTML = '<div class="ltx-empty">' + emptyText + '</div>';
    } else {
      grid.innerHTML = list.map(cardHtml).join('');
    }
    var more = $('#ltx-more');
    var info = $('#ltx-more-info');
    if (more) {
      if (pager) {
        more.hidden = total <= 0;
        more.innerHTML = '<button type="button" class="ltx-load-more" id="ltx-page-prev"' + (pager.page <= 1 ? ' disabled' : '') + '>上一页</button>' +
          '<span id="ltx-more-info">第 ' + pager.page + ' / ' + pager.pages + ' 页 · 共 ' + total + ' 部</span>' +
          '<button type="button" class="ltx-load-more" id="ltx-page-next"' + (pager.page >= pager.pages ? ' disabled' : '') + '>下一页</button>';
      } else {
        more.hidden = total <= state.visible;
        more.innerHTML = '<button class="ltx-load-more" id="ltx-load-more" type="button">显示更多</button><span id="ltx-more-info"></span>';
        info = $('#ltx-more-info');
        if (info) info.textContent = total ? ('已显示 ' + Math.min(state.visible, total) + ' / ' + total) : '';
      }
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
    if (state.wantView) info = '收藏 · ' + info;
    if (state.listId) info = '片单：' + esc(activeList() ? activeList().name : '已删除') + ' · ' + info;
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
    var prefs = getPrefs();
    if (prefs.browseMode === 'pagination') {
      var pages = Math.max(1, Math.ceil(list.length / PAGE));
      var page = Math.min(pages, Math.max(1, Math.ceil(state.visible / PAGE)));
      state.visible = page * PAGE;
      renderGrid(list.slice((page - 1) * PAGE, page * PAGE), list.length, { page: page, pages: pages });
    } else {
      renderGrid(list.slice(0, state.visible), list.length);
    }
    renderToolbar(list.length);
    renderScoreBar();
    updateTopMenuState();
  }

  function closeDetail() {
    if (!detailEl) return;
    detailEl.hidden = true;
    detailCode = '';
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
    detailCode = code;
    var title = it.title_zh || it.title || it.code;
    var alt = it.title && it.title !== title ? it.title : '';
    var meta = [it.maker, it.director, it.date].filter(Boolean).join(' · ');
    var genres = (it.genres || []).map(genreName).filter(Boolean);
    var isFav = favorites.has(code);
    var playlistPicker = playlists.length ? ('<select class="ltx-input" id="ltx-detail-list-select" aria-label="选择片单">' +
      playlists.map(function (pl) { return '<option value="' + esc(pl.id) + '">' + esc(pl.name) + '</option>'; }).join('') + '</select>' +
      '<button type="button" class="ltx-mini" data-detail-addlist="' + esc(code) + '">加入片单</button>') : '';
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
      '<div class="ltx-detail-field"><b>收藏与片单</b><div class="ltx-inline-row">' +
      '<button type="button" class="ltx-mini' + (isFav ? ' on' : '') + '" data-detail-fav="' + esc(code) + '">' + (isFav ? '♥ 已收藏' : '♡ 加入收藏') + '</button>' +
      playlistPicker +
      '<button type="button" class="ltx-mini" data-detail-newlist="' + esc(code) + '">新建片单</button>' +
      '</div></div>' +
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
      detailCode = '';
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
      var dfav = e.target.closest('[data-detail-fav]');
      if (dfav) { toggleFavorite(dfav.getAttribute('data-detail-fav')); return; }
      var dal = e.target.closest('[data-detail-addlist]');
      if (dal) {
        var pick = $('#ltx-detail-list-select');
        if (pick && pick.value) {
          addCodeToPlaylist(pick.value, dal.getAttribute('data-detail-addlist'));
          if (detailCode) showDetail(detailCode);
        }
        return;
      }
      var dnl = e.target.closest('[data-detail-newlist]');
      if (dnl) {
        var newName = window.prompt('新建片单名称', '');
        if (newName && newName.trim()) {
          var made = createPlaylist(newName.trim(), dnl.getAttribute('data-detail-newlist'));
          if (made) showToast('已新建片单「' + made.name + '」');
        }
        if (detailCode) showDetail(detailCode);
        return;
      }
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

  function updateTopMenuState() {
    var wb = $('#ltx-want-btn');
    if (wb) {
      wb.classList.toggle('on', !!state.wantView);
      wb.setAttribute('aria-pressed', state.wantView ? 'true' : 'false');
      wb.title = state.wantView ? '返回全部作品' : '只看收藏的作品';
    }
    var wc = $('#ltx-want-count'); if (wc) wc.textContent = favorites.size ? String(favorites.size) : '';
    var ec = $('#ltx-expect-count'); if (ec) ec.textContent = expects.size ? String(expects.size) : '';
    var lb = $('#ltx-lists-btn'); if (lb) lb.classList.toggle('on', !!state.listId);
    var st = $('#ltx-side-toggle');
    if (st) st.setAttribute('aria-expanded', document.documentElement.classList.contains('side-collapsed') ? 'false' : 'true');
    var pb = $('#ltx-profile-btn');
    if (pb) {
      var nick = '';
      try { nick = localStorage.getItem('ltx.nickname') || ''; } catch (e) {}
      var acc = (window.LTXAuth && window.LTXAuth.user()) || nick || '登录';
      pb.textContent = acc;
      pb.setAttribute('aria-label', acc === '登录' ? '登录' : '账号 · ' + acc);
    }
  }

  function toggleFavorite(code) {
    if (!code || !byCode.has(code)) return;
    if (favorites.has(code)) favorites.delete(code); else favorites.add(code);
    saveFavorites();
    refresh(false);
    if (detailEl && !detailEl.hidden && detailCode === code) showDetail(code);
    showToast(favorites.has(code) ? '已收藏 ' + code : '已取消收藏 ' + code, 1800);
  }

  function addCodeToPlaylist(listId, code) {
    var pl = null;
    for (var i = 0; i < playlists.length; i++) if (playlists[i].id === listId) pl = playlists[i];
    if (!pl) { showToast('片单不存在'); return false; }
    if (pl.codes.indexOf(code) >= 0) { showToast('已在片单「' + pl.name + '」里'); return false; }
    pl.codes.push(code);
    savePlaylists();
    showToast('已加入片单「' + pl.name + '」', 2000);
    return true;
  }

  function createPlaylist(name, initialCode) {
    name = String(name || '').trim().slice(0, 40);
    if (!name) { showToast('请输入片单名称'); return null; }
    for (var i = 0; i < playlists.length; i++) {
      if (playlists[i].name === name) {
        if (initialCode) addCodeToPlaylist(playlists[i].id, initialCode);
        else showToast('片单「' + name + '」已存在');
        return playlists[i];
      }
    }
    var pl = { id: 'pl' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name: name, codes: initialCode ? [initialCode] : [], created: Date.now() };
    playlists.push(pl);
    savePlaylists();
    updateTopMenuState();
    return pl;
  }

  function openMenuPanel(innerHtml) {
    if (!menuEl) return;
    menuReturnFocus = document.activeElement;
    menuEl.innerHTML = '<div class="ltx-dialog ltx-panel" role="dialog" aria-modal="true" aria-labelledby="ltx-panel-title">' +
      '<button type="button" class="ltx-detail-x" id="ltx-panel-close" aria-label="关闭">×</button>' + innerHtml + '</div>';
    menuEl.hidden = false;
    document.body.style.overflow = 'hidden';
    var close = $('#ltx-panel-close');
    if (close) close.focus();
  }

  function closeMenuPanel() {
    if (!menuEl) return;
    menuEl.hidden = true;
    document.body.style.overflow = (detailEl && !detailEl.hidden) ? 'hidden' : '';
    if (menuReturnFocus && typeof menuReturnFocus.focus === 'function') {
      try { menuReturnFocus.focus(); } catch (e) {}
    }
    menuReturnFocus = null;
  }

  function openExpectPanel() {
    var codes = Array.from(expects).sort();
    var arrived = codes.filter(function (c) { return byCode.has(c); }).length;
    var rows = codes.length ? codes.map(function (code) {
      var it = byCode.get(code);
      return '<div class="ltx-list-row"><div><code>' + esc(code) + '</code> ' +
        (it ? '<span class="ltx-badge ok">已入库</span>' : '<span class="ltx-badge">等待中</span>') +
        (it ? '<span class="ltx-muted">' + esc(it.title_zh || it.title || '') + '</span>' : '') +
        '</div><div class="ltx-row-actions">' +
        (it ? '<button type="button" class="ltx-mini" data-expect-view="' + esc(code) + '">查看</button>' : '') +
        '<button type="button" class="ltx-mini" data-expect-remove="' + esc(code) + '">取消期待</button>' +
        '</div></div>';
    }).join('') : '<p class="ltx-muted">还没有期待的番号。添加想等上架的番号，入库后会显示提醒。</p>';
    openMenuPanel('<h2 id="ltx-panel-title">期待</h2>' +
      '<p class="ltx-muted">已入库 ' + arrived + ' / 共 ' + codes.length + ' 部</p>' +
      '<form id="ltx-expect-form" class="ltx-field-row">' +
      '<input id="ltx-expect-input" class="ltx-input" type="text" placeholder="输入番号，如 SSIS-001（支持空格/逗号批量）" aria-label="添加期待番号">' +
      '<button class="ltx-primary" type="submit">添加</button></form>' +
      '<div class="ltx-list">' + rows + '</div>');
    var form = $('#ltx-expect-form');
    if (form) form.addEventListener('submit', function (e) {
      e.preventDefault();
      var input = $('#ltx-expect-input');
      addExpectCodes(input ? input.value : '');
      openExpectPanel();
    });
  }

  function addExpectCodes(text) {
    var parts = String(text || '').split(/[\s,，、;；]+/);
    var added = 0, skipped = 0;
    parts.forEach(function (part) {
      if (!part) return;
      var code = normalizeCode(part);
      if (!/^[A-Z0-9]+-[A-Z0-9]+$/.test(code)) { skipped++; return; }
      if (expects.has(code)) { skipped++; return; }
      if (expects.size >= 300) { skipped++; return; }
      expects.add(code);
      added++;
    });
    if (!added) { showToast('请输入有效的番号，例如 SSIS-001', 3000); return; }
    saveExpects();
    updateTopMenuState();
    showToast('已添加 ' + added + ' 个期待番号' + (skipped ? '，跳过 ' + skipped + ' 个' : ''), 3000);
  }

  function openListsPanel() {
    var rows = playlists.length ? playlists.map(function (pl) {
      var inCatalog = 0;
      pl.codes.forEach(function (c) { if (byCode.has(c)) inCatalog++; });
      return '<div class="ltx-list-row"><div><b>' + esc(pl.name) + '</b> <span class="ltx-muted">' + pl.codes.length + ' 部' + (inCatalog !== pl.codes.length ? '（' + inCatalog + ' 部在库）' : '') + '</span></div>' +
        '<div class="ltx-row-actions"><button type="button" class="ltx-mini" data-list-open="' + esc(pl.id) + '">打开</button>' +
        '<button type="button" class="ltx-mini" data-list-delete="' + esc(pl.id) + '">删除</button></div></div>';
    }).join('') : '<p class="ltx-muted">还没有片单。新建一个片单，然后在作品详情里点「加入片单」。</p>';
    openMenuPanel('<h2 id="ltx-panel-title">片单</h2>' +
      '<p class="ltx-muted">我的片单保存在此浏览器。打开片单后，可在顶部再点一次「片单」退出筛选。</p>' +
      '<form id="ltx-list-create-form" class="ltx-field-row">' +
      '<input id="ltx-new-list-name" class="ltx-input" type="text" maxlength="40" placeholder="新片单名称" aria-label="新片单名称">' +
      '<button class="ltx-primary" type="submit">新建片单</button></form>' +
      '<div class="ltx-list">' + rows + '</div>');
    var form = $('#ltx-list-create-form');
    if (form) form.addEventListener('submit', function (e) {
      e.preventDefault();
      var input = $('#ltx-new-list-name');
      createPlaylist(input ? input.value : '');
      openListsPanel();
    });
  }

  function getClientId() {
    var id = '';
    try { id = localStorage.getItem('ltx.clientId') || ''; } catch (e) {}
    if (!id) {
      id = 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
      try { localStorage.setItem('ltx.clientId', id); } catch (e) {}
    }
    return id;
  }

  function openSubmitPanel() {
    openMenuPanel('<h2 id="ltx-panel-title">提交资源</h2>' +
      '<p class="ltx-muted">每行一条：番号 + 链接。链接支持 ed2k、磁力链接和普通网址。提交后需要管理员审核。</p>' +
      '<form id="ltx-submit-form"><textarea id="ltx-submit-text" class="ltx-textarea" rows="8" placeholder="SSIS-001 ed2k://...&#10;SSIS-002 magnet:?xt=urn:btih:..."></textarea>' +
      '<div class="ltx-field-row"><button id="ltx-submit-action" class="ltx-primary" type="submit">提交</button><span id="ltx-submit-status" class="ltx-submit-status" role="status"></span></div></form>');
    var form = $('#ltx-submit-form');
    if (form) form.addEventListener('submit', function (e) {
      e.preventDefault();
      var box = $('#ltx-submit-text');
      var btn = $('#ltx-submit-action');
      var status = $('#ltx-submit-status');
      if (!box || !btn) return;
      var items = [];
      box.value.split(/\r?\n/).forEach(function (line) {
        line = line.trim();
        if (!line) return;
        var m = line.match(/^([^\s]+)\s+(.+)$/);
        if (!m) return;
        var code = normalizeCode(m[1]);
        if (!/^[A-Z0-9]+-[A-Z0-9]+$/.test(code)) return;
        items.push({ code: code, link: m[2].trim(), title: (byCode.get(code) && (byCode.get(code).title_zh || byCode.get(code).title)) || '' });
      });
      if (!items.length) { status.className = 'ltx-submit-status err'; status.textContent = '没有识别到有效行，请按“番号 链接”的格式填写。'; return; }
      if (items.length > 20) items = items.slice(0, 20);
      btn.disabled = true; status.className = 'ltx-submit-status'; status.textContent = '提交中…';
      fetch('/api/submissions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ items: items, client: getClientId() }) })
        .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j || {} }; }); })
        .then(function (x) {
          if (!x.ok || !x.j.ok) throw new Error(x.j.error || x.j.reason || ('HTTP ' + (x.ok ? 200 : '请求失败')));
          status.className = 'ltx-submit-status ok'; status.textContent = '已提交 ' + items.length + ' 条，等待审核。';
          box.value = '';
          showToast('资源已提交，等待审核', 3000);
        }).catch(function (err) {
          status.className = 'ltx-submit-status err'; status.textContent = '提交失败：' + (err && err.message || err);
        }).finally(function () { btn.disabled = false; });
    });
  }

  function openChangelogPanel() {
    openMenuPanel('<h2 id="ltx-panel-title">更新日志</h2>' +
      '<ul class="ltx-log">' +
      '<li><b>2026-12-25 · 顶部菜单补全</b>：补回收藏、期待、片单、提交资源、更新日志、设置、语言、登录 / 注册、女优栏开关等入口。</li>' +
      '<li><b>2026-12-25 · 设置面板对齐</b>：补齐浏览、卡片显示、过滤与联动、下载与数据等原站设置；封面可选竖图/横图并支持 DMM 横版封面候选。</li>' +
      '<li><b>2026-12-28 · 封面自适应</b>：取出被旧同步写死的 360×500 代理裁切地址，按卡片/模式重新请求 800px 原图；竖图按原站右侧裁切，横图完整铺满。</li>' +
      '<li><b>2026-12-28 · 登录门禁</b>：去掉注册，改为用户名 + 密码登录；设置里可修改用户名、密码与找回邮箱，忘记密码可向找回邮箱发送重置链接。</li>' +
      '<li><b>2026-12-28 · 数据鉴权</b>：作品数据改为登录后通过 /api/data 下发，未登录无法直接读取目录数据。</li>' +
      '<li><b>2026-12-25 · 数据与更新</b>：目录补齐到 1 万条以上；修复“点更新后 8 秒误刷新”，部署成功后自动检测新数据。</li>' +
      '<li><b>2026-12-25 · 原站首页样式</b>：按原站首页结构对齐搜索、排序、状态、评分时间窗口和卡片；女优栏只渲染前 48 位。</li>' +
      '</ul>');
  }

  function applyThemeMode(mode) {
    var t = mode === 'light' ? 'light' : (mode === 'system' ? ((window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches) ? 'light' : 'dark') : 'dark');
    document.documentElement.dataset.theme = t;
    var tc = document.querySelector('meta[name="theme-color"]');
    if (tc) tc.content = t === 'light' ? '#f5f6f8' : '#0f1013';
    var cs = document.querySelector('meta[name="color-scheme"]');
    if (cs) cs.content = t;
  }

  function applyCoverMode() {
    var p = getPrefs();
    if (p.coverMode === 'landscape') document.documentElement.dataset.cover = 'landscape';
    else delete document.documentElement.dataset.cover;
    document.documentElement.classList.toggle('ltx-clean-cover', !!p.cleanCover);
  }

  function openSettingsPanel() {
    var mode = 'dark';
    try { mode = localStorage.getItem('ltx.theme') || 'dark'; } catch (e) {}
    if (['dark', 'light', 'system'].indexOf(mode) < 0) mode = 'dark';
    var p = getPrefs();
    var cm = p.coverMode === 'landscape' ? 'landscape' : 'portrait';
    var bm = p.browseMode === 'pagination' ? 'pagination' : 'waterfall';
    function pb(attr, value, label, active) {
      return '<button type="button" class="ltx-pill-btn' + (active ? ' on' : '') + '" data-' + attr + '="' + value + '">' + label + '</button>';
    }
    function sw(key, label, tip) {
      var on = !!p[key];
      return '<button type="button" class="ltx-pill-btn ltx-switch-btn' + (on ? ' on' : '') + '" data-pref-toggle="' + key + '" role="switch" aria-checked="' + on + '" title="' + esc(tip) + '">' + label + '<i aria-hidden="true">' + (on ? '✓' : '') + '</i></button>';
    }
    openMenuPanel('<h2 id="ltx-panel-title">设置</h2>' +
      '<p class="ltx-muted">这些设置只保存在此浏览器。</p>' +
      '<div class="ltx-pref-group"><h3>浏览</h3>' +
      '<div class="ltx-pref-line"><span class="ltx-pref-label">外观主题</span><div class="ltx-btn-row">' +
      pb('theme-choice', 'dark', '深色', mode === 'dark') + pb('theme-choice', 'light', '浅色', mode === 'light') + pb('theme-choice', 'system', '系统', mode === 'system') + '</div></div>' +
      '<div class="ltx-pref-line"><span class="ltx-pref-label" title="主视图封面按竖图或横图显示">卡片封面</span><div class="ltx-btn-row">' +
      pb('cover-choice', 'portrait', '竖图', cm === 'portrait') + pb('cover-choice', 'landscape', '横图', cm === 'landscape') + '</div></div>' +
      '<div class="ltx-pref-line"><span class="ltx-pref-label" title="瀑布流连续加载，分页逐页浏览">翻页方式</span><div class="ltx-btn-row">' +
      pb('browse-choice', 'waterfall', '瀑布流', bm === 'waterfall') + pb('browse-choice', 'pagination', '分页', bm === 'pagination') + '</div></div>' +
      '</div>' +
      '<div class="ltx-pref-group"><h3>卡片显示</h3>' +
      '<div class="ltx-pref-subtitle">封面</div><div class="ltx-btn-row">' +
      sw('dmmCover', 'DMM 封面', '始终强制优先使用 DMM 封面') + sw('cleanCover', '纯净封面', '鼠标未移到封面上时隐藏番号、标记与操作按钮（评分保持显示）') + '</div>' +
      '<div class="ltx-pref-subtitle">信息</div><div class="ltx-btn-row">' +
      sw('originalTitle', '原标题', '显示日文原标题') + sw('showAdded', '入库时间', '卡片显示入库时间') + sw('showDetail', '详情链接', '显示 javdb / javbus 入口') + sw('showSubtitle', '字幕标识', '有中字时显示「字」角标，点击下载') + '</div>' +
      '<div class="ltx-pref-subtitle">过滤与联动</div><div class="ltx-btn-row">' +
      sw('hideDownloaded', '隐藏已下载', '列表中隐藏已下载作品（下次刷新时隐藏）') + sw('hideWanted', '隐藏收藏', '列表中隐藏收藏作品，收藏页保留（下次刷新时隐藏）') + sw('removeWantedOnDownload', '下载后移除收藏', '添加下载或设为已下载后自动移出收藏') + '</div>' +
      '</div>' +
      '<div class="ltx-pref-group"><h3>账号与安全</h3>' +
      '<div class="ltx-field-row"><button type="button" class="ltx-mini" id="ltx-account-btn">账号与登录</button><span class="ltx-muted">修改密码 / 找回邮箱 / 退出登录</span></div>' +
      '</div>' +
      '<div class="ltx-pref-group"><h3>下载与数据</h3>' +
      '<div class="ltx-btn-row">' + sw('cleanNames', '精简 ed2k 文件名', '仅保留番号与扩展名') + '</div>' +
      '<div class="ltx-field-row"><button type="button" class="ltx-mini" id="ltx-dl-settings">下载设置</button><span class="ltx-muted">115 / aria2 / qBittorrent / CloudDrive2</span></div>' +
      '<p class="ltx-pref-desc">本地数据：收藏 ' + favorites.size + ' 部 · 期待 ' + expects.size + ' 个 · 片单 ' + playlists.length + ' 个</p></div>');
    $$('[data-theme-choice]', menuEl).forEach(function (b) {
      b.addEventListener('click', function () {
        var v = b.getAttribute('data-theme-choice');
        try { localStorage.setItem('ltx.theme', v); } catch (e) {}
        applyThemeMode(v);
        openSettingsPanel();
        showToast('外观主题已切换', 1600);
      });
    });
    $$('[data-cover-choice]', menuEl).forEach(function (b) {
      b.addEventListener('click', function () {
        var v = b.getAttribute('data-cover-choice');
        setPrefs({ coverMode: v });
        applyCoverMode();
        refresh(true);
        openSettingsPanel();
        showToast('卡片封面已切换', 1600);
      });
    });
    $$('[data-browse-choice]', menuEl).forEach(function (b) {
      b.addEventListener('click', function () {
        setPrefs({ browseMode: b.getAttribute('data-browse-choice') });
        state.visible = PAGE;
        refresh(true);
        openSettingsPanel();
        showToast('翻页方式已切换', 1600);
      });
    });
    $$('[data-pref-toggle]', menuEl).forEach(function (b) {
      b.addEventListener('click', function () {
        var key = b.getAttribute('data-pref-toggle');
        var patch = {};
        patch[key] = !p[key];
        setPrefs(patch);
        applyCoverMode();
        refresh(false);
        openSettingsPanel();
        showToast('设置已保存', 1200);
      });
    });
    var accountBtn = $('#ltx-account-btn');
    if (accountBtn) accountBtn.addEventListener('click', openAccountPanel);
    var dlSettings = $('#ltx-dl-settings');
    if (dlSettings) dlSettings.addEventListener('click', function () {
      openMenuPanel('<h2 id="ltx-panel-title">下载设置</h2>' +
        '<p class="ltx-muted">原站的下载设置需要接入 115 网页云下载、aria2、qBittorrent 或 CloudDrive2。当前版本没有内置下载器连接，因此此处只保留入口。</p>' +
        '<p class="ltx-muted">已接入：收藏、期待、片单、提交资源、更新日志、外观与卡片显示设置。</p>');
    });
  }

  function openLanguagePanel() {
    openMenuPanel('<h2 id="ltx-panel-title">语言</h2>' +
      '<p class="ltx-muted">当前界面语言：简体中文</p>' +
      '<div class="ltx-btn-row"><button type="button" class="ltx-pill-btn on">简体中文</button></div>' +
      '<p class="ltx-muted">原站其他语言需要原站客户端的翻译接口；当前版本只提供简体中文界面。</p>');
  }

  function openAccountPanel() {
    var user = (window.LTXAuth && window.LTXAuth.user()) || '';
    openMenuPanel('<h2 id="ltx-panel-title">账号</h2>' +
      '<p class="ltx-muted">当前登录用户名：' + esc(user || '未登录') + '</p>' +
      '<div class="ltx-pref-group"><h3>修改密码 / 找回邮箱</h3>' +
      '<div class="ltx-field-row"><input id="acc-current" class="ltx-input" type="password" placeholder="当前密码" aria-label="当前密码">' +
      '<input id="acc-new" class="ltx-input" type="password" placeholder="新密码（至少 6 位，可留空不改）" aria-label="新密码"></div>' +
      '<div class="ltx-field-row"><input id="acc-email" class="ltx-input" type="email" placeholder="找回密码邮箱（可留空不改）" aria-label="找回密码邮箱">' +
      '<button type="button" class="ltx-primary" id="acc-save">保存</button></div>' +
      '<p class="ltx-muted" id="acc-status"></p></div>' +
      '<div class="ltx-pref-group"><h3>账号操作</h3>' +
      '<div class="ltx-btn-row"><button type="button" class="ltx-mini" id="acc-logout">退出登录</button></div></div>');
    var save = $('#acc-save');
    if (save) save.addEventListener('click', function () {
      var cur = $('#acc-current').value;
      var np = $('#acc-new').value;
      var em = $('#acc-email').value.trim();
      var status = $('#acc-status');
      var patch = {};
      if (np) {
        if (np.length < 6) { status.textContent = '新密码至少 6 位'; return; }
        patch.newPassword = np;
      }
      if (em) patch.recoveryEmail = em;
      if (!patch.newPassword && !patch.recoveryEmail) { status.textContent = '没有需要修改的内容'; return; }
      status.textContent = '保存中…';
      window.LTXAuth.changeCredentials(Object.assign({ currentPassword: cur }, patch)).then(function (x) {
        if (x.ok && x.j.ok) { status.textContent = '已保存，即将刷新'; showToast('账号设置已保存', 2000); setTimeout(function () { location.reload(); }, 900); }
        else { status.textContent = (x.j && x.j.error) || '保存失败'; }
      }).catch(function (e) { status.textContent = '请求失败：' + e; });
    });
    var logout = $('#acc-logout');
    if (logout) logout.addEventListener('click', function () { if (window.confirm('退出当前登录？')) window.LTXAuth.logout(); });
  }

  function toggleSidebar() {
    var collapsed = document.documentElement.classList.toggle('side-collapsed');
    try { localStorage.setItem('ltx.sideCollapsed', collapsed ? '1' : '0'); } catch (e) {}
    updateTopMenuState();
  }

  function toggleWantView() {
    state.wantView = !state.wantView;
    if (state.wantView) {
      state.q = ''; state.actor = ''; state.status = 'all'; state.win = 'all'; state.listId = '';
      var q = $('#ltx-q'); if (q) q.value = '';
      renderSidebar();
    }
    state.visible = PAGE;
    writeUrl();
    refresh(true);
    window.scrollTo(0, 0);
  }

  function openListById(id) {
    var pl = null;
    for (var i = 0; i < playlists.length; i++) if (playlists[i].id === id) pl = playlists[i];
    if (!pl) return;
    state.listId = id; state.wantView = false; state.status = 'all'; state.q = ''; state.actor = ''; state.win = 'all'; state.visible = PAGE;
    var q = $('#ltx-q'); if (q) q.value = '';
    closeMenuPanel();
    writeUrl();
    renderSidebar();
    refresh(true);
    window.scrollTo(0, 0);
    showToast('已打开片单「' + pl.name + '」', 1800);
  }

  function initTopMenu() {
    menuEl = document.createElement('div');
    menuEl.id = 'ltx-panel-modal';
    menuEl.className = 'ltx-modal';
    menuEl.hidden = true;
    document.body.appendChild(menuEl);
    menuEl.addEventListener('click', function (e) {
      if (e.target === menuEl || e.target.closest('#ltx-panel-close')) { closeMenuPanel(); return; }
      var exv = e.target.closest('[data-expect-view]');
      if (exv) { closeMenuPanel(); location.hash = '#movie=' + encodeURIComponent(exv.getAttribute('data-expect-view')); return; }
      var exr = e.target.closest('[data-expect-remove]');
      if (exr) {
        var ec = exr.getAttribute('data-expect-remove');
        expects.delete(ec); saveExpects(); updateTopMenuState(); openExpectPanel(); showToast('已取消期待 ' + ec, 1800); return;
      }
      var lo = e.target.closest('[data-list-open]');
      if (lo) { openListById(lo.getAttribute('data-list-open')); return; }
      var ld = e.target.closest('[data-list-delete]');
      if (ld) {
        var id = ld.getAttribute('data-list-delete');
        for (var i = 0; i < playlists.length; i++) if (playlists[i].id === id) {
          if (window.confirm('删除片单「' + playlists[i].name + '」？')) { playlists.splice(i, 1); savePlaylists(); if (state.listId === id) state.listId = ''; openListsPanel(); showToast('片单已删除', 1800); }
          break;
        }
        return;
      }
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && menuEl && !menuEl.hidden) closeMenuPanel();
    });
    function on(id, fn) { var el = $('#' + id); if (el) el.addEventListener('click', fn); }
    on('ltx-side-toggle', toggleSidebar);
    on('ltx-want-btn', toggleWantView);
    on('ltx-expect-btn', openExpectPanel);
    on('ltx-lists-btn', function () { if (state.listId) { state.listId = ''; writeUrl(); refresh(true); showToast('已退出片单筛选', 1500); } else { openListsPanel(); } });
    on('ltx-submit-btn', openSubmitPanel);
    on('ltx-changelog-btn', openChangelogPanel);
    on('ltx-settings-btn', openSettingsPanel);
    on('ltx-lang-btn', openLanguagePanel);
    on('ltx-profile-btn', openAccountPanel);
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

  function authToken() { try { return localStorage.getItem('ltx.authToken') || ''; } catch (e) { return ''; } }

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
    fetch('/api/data?ping=' + Date.now(), { method: 'HEAD', cache: 'no-store', headers: { Authorization: 'Bearer ' + authToken() } }).then(function (r) {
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
      sort.addEventListener('change', function () {
        state.sort = sort.value;
        if (state.sort === 'random') randomSalt = Date.now();
        state.visible = PAGE; writeUrl(); refresh(true);
      });
    }
    function advanceCover(img) {
      var queue = [];
      try { queue = JSON.parse(img.getAttribute('data-cover-queue') || '[]'); } catch (err) {}
      if (Array.isArray(queue) && queue.length) {
        var next = queue.shift();
        img.setAttribute('data-cover-queue', JSON.stringify(queue));
        img.setAttribute('data-cover-dmm', next.dmm ? '1' : '0');
        img.src = next.url;
      } else {
        img.style.display = 'none';
      }
    }
    document.addEventListener('error', function (e) {
      var img = e.target;
      if (!img || img.tagName !== 'IMG' || !img.hasAttribute('data-cover-queue')) return;
      advanceCover(img);
    }, true);
    document.addEventListener('load', function (e) {
      var img = e.target;
      if (!img || img.tagName !== 'IMG' || !img.hasAttribute('data-cover-queue')) return;
      // DMM serves a 590x800 placeholder for missing covers; skip it and try the next candidate.
      if (img.getAttribute('data-cover-dmm') === '1' && img.naturalWidth && img.naturalWidth < img.naturalHeight) {
        advanceCover(img);
        return;
      }
    }, true);
    document.addEventListener('click', function (e) {
      var subLink = e.target.closest('[data-subtitle-link]');
      if (subLink) { e.preventDefault(); e.stopPropagation(); window.open(subLink.getAttribute('data-subtitle-link'), '_blank', 'noopener,noreferrer'); return; }
      var extLink = e.target.closest('[data-ext-link]');
      if (extLink) { e.preventDefault(); e.stopPropagation(); window.open(extLink.getAttribute('data-ext-link'), '_blank', 'noopener,noreferrer'); return; }
      var favBtn = e.target.closest('[data-card-fav]');
      if (favBtn) { e.preventDefault(); e.stopPropagation(); toggleFavorite(favBtn.getAttribute('data-card-fav')); return; }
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
      var prevPage = e.target.closest('#ltx-page-prev');
      if (prevPage) { state.visible = Math.max(PAGE, state.visible - PAGE); refresh(false); window.scrollTo(0, 0); return; }
      var nextPage = e.target.closest('#ltx-page-next');
      if (nextPage) { state.visible += PAGE; refresh(false); window.scrollTo(0, 0); }
    });
  }

  function boot() {
    bindUpdate();
    fetch('/api/data?ts=' + Date.now(), { cache: 'no-store', headers: { Authorization: 'Bearer ' + authToken() } }).then(function (r) {
    if (!r.ok) throw new Error('HTTP ' + r.status);
    dataSig = signatureOf(r.headers);
    return r.json();
  }).then(function (raw) {
    prepareData(raw);
    loadLocalState();
    try { applyThemeMode(localStorage.getItem('ltx.theme') || 'dark'); } catch (e) {}
    applyCoverMode();
    var scoreBar = $('.ssr-score-bar');
    if (scoreBar) scoreBar.removeAttribute('aria-hidden');
    readUrl();
    bindControls();
    initDetail();
    initTopMenu();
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
  }

  if (window.LTXAuthGate) window.LTXAuthGate.ready(boot);
  else boot();
})();
