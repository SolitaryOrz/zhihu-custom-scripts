// ==UserScript==
// @name         知乎简易沉浸式阅读
// @namespace    https://github.com/SolitaryOrz/zhihu-custom-scripts
// @version      0.1.3
// @description  把知乎问题页换成可跳转、可续读的沉浸式阅读面板（非官方）
// @author       SolitaryOrz
// @match        https://www.zhihu.com/question/*
// @exclude      https://www.zhihu.com/question/*/answer/*
// @run-at       document-idle
// @grant        none
// @license      MIT
// @homepageURL  https://github.com/SolitaryOrz/zhihu-custom-scripts
// @supportURL   https://github.com/SolitaryOrz/zhihu-custom-scripts/issues
// @downloadURL  https://raw.githubusercontent.com/SolitaryOrz/zhihu-custom-scripts/main/scripts/zhihu-question-reader/zhihu-question-reader.user.js
// @updateURL    https://raw.githubusercontent.com/SolitaryOrz/zhihu-custom-scripts/main/scripts/zhihu-question-reader/zhihu-question-reader.user.js
// ==/UserScript==

(function () {
  'use strict';

  // ---------------- 參數 ----------------
  const VERSION = '0.1.3';
  const LIMITS_KEY = 'zhihu-question-reader:limits';
  const DEFAULT_LIMITS = { answer: 100, root: 20, child: 20 };
  const limits = Object.assign({}, DEFAULT_LIMITS);
  const PREFETCH_PX = 1500;
  const STORE_POS = 'zhihu-question-reader:';
  const CACHE_MAX = 400;
  const SAVE_THROTTLE_MS = 600;

  // feeds 的 data[*] 是「feed 卡片」，正文在 target 裡，所以按 target.* 試；
  // 官網原樣用的那串是扁平寫法，放第二個；最後留空。
  const OFFICIAL_INCLUDE =
    'data[*].is_normal,admin_closed_comment,reward_info,is_collapsed,annotation_action,' +
    'annotation_detail,collapse_reason,is_sticky,collapsed_by,suggest_edit,comment_count,' +
    'can_comment,content,editable_content,attachment,voteup_count,reshipment_settings,' +
    'comment_permission,created_time,updated_time,review_info,relevant_info,question,excerpt,' +
    'is_labeled,paid_info,paid_info_content,reaction,reaction_instruction,segment_infos,' +
    'allow_segment_interaction,hot_comment,relationship.is_authorized,is_author,voting,' +
    'is_thanked,is_nothelp;data[*].author.follower_count,vip_info,kvip_info,' +
    'badge[*].topics;data[*].settings.table_of_content.enabled';

  const INCLUDE_VARIANTS = [
    'data[*].target.content,data[*].target.author,data[*].target.voteup_count,data[*].target.comment_count',
    OFFICIAL_INCLUDE,
    '',
  ];

  if (!/^\/question\/\d+/.test(location.pathname) || /\/answer\/\d+/.test(location.pathname)) return;

  const qid = location.pathname.match(/^\/question\/(\d+)/)[1];
  const order = new URLSearchParams(location.search).get('sort') || 'default';

  // ---------------- 狀態 ----------------
  const state = {
    total: 0,
    base: 0,
    items: [],
    cursor: '',
    sessionId: '',
    loading: false,
    isEnd: false,
    variant: 0,      // 目前哪個 include 變體有效
    savedIndex: 0,
  };

  /** 清空已渲染緩衝：`items` 與 `base` 必須成對歸零（卡片序號 = base + items 內偏移），不可只清其一 */
  function resetBuffer() {
    state.items = [];
    state.base = 0;
  }

  // ---------------- 存檔 ----------------
  function loadJSON(key) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  function saveJSON(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
    } catch {
      // ignore
    }
  }

  function loadLimits() {
    const rec = loadJSON(LIMITS_KEY);
    if (!rec) return;
    for (const k of ['answer', 'root', 'child']) {
      const v = parseInt(rec[k], 10);
      if (Number.isFinite(v) && v > 0) limits[k] = Math.min(200, v);
    }
  }

  function persistLimits() {
    saveJSON(LIMITS_KEY, { answer: limits.answer, root: limits.root, child: limits.child });
  }

  function readPos() {
    const rec = loadJSON(STORE_POS + qid);
    return rec && typeof rec.index === 'number' ? rec : null;
  }

  function writePos(index) {
    const rec = state.items.find((it) => it.index === index);
    saveJSON(STORE_POS + qid, {
      index,
      id: rec ? String(rec.item.id) : '',   // 用 id 校正排序變動造成的偏移
      order,
      ts: Date.now(),
    });
  }

  // ---------------- 請求 ----------------
  /**
   * 自己拼 URL，只從服務端給的 next 裡取 cursor / session_id。
   * 原因：paging.next 會把 include 清空（實測 include=），跟著走就永遠拿不到正文。
   */
  function buildUrl(opts) {
    const p = new URLSearchParams();
    if (opts.cursor) p.set('cursor', opts.cursor);
    p.set('include', INCLUDE_VARIANTS[state.variant]);
    p.set('limit', String(limits.answer));
    if (opts.offset != null) p.set('offset', String(opts.offset));
    p.set('order', order);
    p.set('platform', 'desktop');
    if (opts.sessionId) p.set('session_id', opts.sessionId);
    return '/api/v4/questions/' + qid + '/feeds?' + p.toString();
  }

  async function fetchJson(url) {
    const res = await fetch(url, { credentials: 'include' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.json();
  }

  function unwrap(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const t = raw.target;
    if (t && typeof t === 'object' && (t.type === 'answer' || t.content != null || t.author)) return t;
    return raw;
  }

  function pickNext(json) {
    const next = json && json.paging && json.paging.next;
    if (!next) return { cursor: '', sessionId: '' };
    try {
      const u = new URL(next, location.origin);
      return {
        cursor: u.searchParams.get('cursor') || '',
        sessionId: u.searchParams.get('session_id') || '',
        offset: u.searchParams.get('offset'),
      };
    } catch {
      return { cursor: '', sessionId: '' };
    }
  }

  /** 換 include 變體直到拿到 target.content，拿不到就用 excerpt */
  async function fetchBatch(cursor, offset) {
    let lastErr = null;
    const gen = panelGen;
    for (let v = state.variant; v < INCLUDE_VARIANTS.length; v++) {
      if (isStale(gen)) {
        // 面板已關閉/換代：舊任務不得續走變體，否則會改寫新面板正持有的 state.variant
        // 並多發請求（空 include 會讓後續批次只剩摘要），見 SPEC §12.1
        console.info('[zhihu-question-reader] variant walk aborted: panel closed');
        break;
      }
      state.variant = v;
      try {
        const json = await fetchJson(buildUrl({ cursor, sessionId: state.sessionId, offset }));
        const items = (json && json.data) || [];
        const first = unwrap(items[0]);
        if (items.length && first && !first.content && v < INCLUDE_VARIANTS.length - 1) {
          console.info('[zhihu-question-reader] include 变体', v, '无正文，降级重试');
          continue;
        }
        return json;
      } catch (e) {
        lastErr = e;
        console.info('[zhihu-question-reader] include 变体', v, '失败:', String(e));
      }
    }
    throw lastErr || new Error('feeds 请求失败');
  }

  // ---------------- 渲染 ----------------
  const ui = { root: null, body: null, info: null, btn: null };

  function themePalette() {
    let dark = false;
    try {
      const root = document.documentElement;
      dark = (root && root.getAttribute('data-theme') === 'dark') ||
        !!(document.body && document.body.classList && document.body.classList.contains('dark')) ||
        !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    } catch {
      dark = false;
    }
    return dark
      ? { bg: '#1b1b1b', fg: '#e6e6e6', bar: '#242424', line: '#333', muted: '#9aa0a6', link: '#8ab4f8', hover: '#2e2e2e' }
      : { bg: '#fff', fg: '#121212', bar: '#fafafa', line: '#ebebeb', muted: '#8590a6', link: '#175199', hover: '#f2f2f2' };
  }

  function ensureStyle() {
    if (document.getElementById('zqr-style')) return;
    const c = themePalette();
    const dark = c.bg !== '#fff';
    const style = document.createElement('style');
    style.id = 'zqr-style';
    style.textContent = `
      #zqr-open { position: fixed; right: 18px; bottom: 18px; z-index: 2147483646;
        padding: 10px 14px; border-radius: 999px; border: 0; cursor: pointer;
        background: ${c.link}; color: #fff; box-shadow: 0 6px 20px rgba(0,0,0,.28);
        font: 13px/1 -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; }
      #zqr-panel { position: fixed; inset: 0; z-index: 2147483645; display: flex; flex-direction: column;
        background: ${c.bg}; color: ${c.fg}; color-scheme: ${dark ? 'dark' : 'light'};
        font: 15px/1.7 -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; }
      #zqr-bar { flex: 0 0 auto; display: flex; align-items: center; gap: 10px;
        padding: 10px 16px; border-bottom: 1px solid ${c.line}; background: ${c.bar};
        font-size: 13px; color: ${c.muted}; }
      #zqr-bar input { width: 90px; padding: 4px 8px; border: 1px solid ${c.line}; border-radius: 6px;
        background: ${c.bg}; color: ${c.fg}; font: inherit; text-align: center; }
      #zqr-bar button { padding: 4px 10px; border: 1px solid ${c.line}; border-radius: 6px;
        background: ${c.bg}; color: ${c.fg}; cursor: pointer; font: inherit; }
      #zqr-bar button:hover { background: ${c.hover}; }
      #zqr-panel, #zqr-body { overscroll-behavior: contain; }
      #zqr-body { flex: 1 1 auto; overflow-y: auto; padding: 0 0 40vh;
        max-width: 760px; margin: 0 auto; width: 100%; }
      .zqr-item { padding: 22px 20px; border-bottom: 1px solid ${c.line}; }
      .zqr-meta { display: flex; align-items: center; gap: 10px; margin-bottom: 10px;
        color: ${c.muted}; font-size: 13px; }
      .zqr-author { color: ${c.fg}; font-weight: 600; }
      .zqr-item img { max-width: 100%; height: auto; }
      .zqr-item a { color: ${c.link}; }
      .zqr-actions { margin-top: 12px; font-size: 12px; display: flex; gap: 16px; }
      .zqr-actions a, .zqr-actions button { color: ${c.muted}; background: none; border: 0;
        padding: 0; cursor: pointer; font: inherit; text-decoration: none; }
      .zqr-actions button:hover, .zqr-actions a:hover { color: ${c.link}; }
      .zqr-comments { margin-top: 12px; border-top: 1px dashed ${c.line}; padding-top: 10px;
        font-size: 13px; color: ${c.fg}; }
      .zqr-comment { padding: 6px 0; border-bottom: 1px solid ${c.line}; }
      .zqr-reply { margin-left: 16px; padding-left: 12px; border-left: 2px solid ${c.line}; border-bottom: 0; }
      .zqr-chead { color: ${c.fg}; font-size: 13px; margin-bottom: 4px; }
      .zqr-cname { font-weight: 600; }
      .zqr-cto { color: ${c.muted}; margin-left: 4px; }
      .zqr-ctag { display: inline-block; margin: 0 4px; padding: 0 4px; border-radius: 3px;
        font-size: 11px; line-height: 16px; vertical-align: 1px; }
      .zqr-ctag:first-child { margin-left: 0; }
      .zqr-ctag-top { color: ${c.muted}; border: 1px solid ${c.line}; }
      .zqr-ctag-author { color: ${c.link};
        background: ${dark ? 'rgba(138,180,248,.12)' : 'rgba(23,81,153,.08)'}; }
      .zqr-ctag-hot { color: ${c.muted}; background: ${c.hover}; }
      .zqr-cip { color: ${c.muted}; }
      .zqr-cmeta { color: ${c.muted}; font-size: 12px; margin: 4px 0 2px; }
      .zqr-status { padding: 18px 20px; color: ${c.muted}; font-size: 13px; text-align: center; }
      #zqr-mask { position: absolute; inset: 0; display: none; z-index: 9;
        align-items: center; justify-content: center; background: rgba(0,0,0,.45); }
      .zqr-mask-box { display: flex; flex-direction: column; align-items: center; gap: 12px;
        padding: 20px 26px; border-radius: 12px; background: ${c.bg}; color: ${c.fg};
        box-shadow: 0 10px 30px rgba(0,0,0,.35); font-size: 14px; }
      .zqr-mask-box button { padding: 6px 14px; border: 1px solid ${c.line}; border-radius: 8px;
        background: ${c.bg}; color: ${c.fg}; cursor: pointer; font: inherit; }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  function fixContent(el) {
    if (!el || !el.querySelectorAll) return;
    for (const img of el.querySelectorAll('img')) {
      // 預留高度：知乎的正文圖片帶 data-rawwidth/data-rawheight，先寫進 width/height
      // 屬性，瀏覽器會按比例先佔位，圖片遲到也不會把下面的內容頂走
      const rw = img.getAttribute('data-rawwidth');
      const rh = img.getAttribute('data-rawheight');
      if (rw && rh && !img.getAttribute('width') && !img.getAttribute('height')) {
        img.setAttribute('width', rw);
        img.setAttribute('height', rh);
        if (img.style) img.style.height = 'auto';
      }
      const real = img.getAttribute('data-original') || img.getAttribute('data-actualsrc') ||
        img.getAttribute('data-src');
      if (real) img.setAttribute('src', real);
      img.setAttribute('loading', 'lazy');
    }
    for (const a of el.querySelectorAll('a')) {
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noreferrer');
    }
  }

  const contentCache = {};

  /** 只有 excerpt 時，按鈕才去拉單條回答的正文 */
  async function fetchAnswerContent(id) {
    if (contentCache[id]) return contentCache[id];
    const url = '/api/v4/answers/' + id + '?include=' + encodeURIComponent('content');
    const json = await fetchJson(url);
    const html = (json && (json.content || (json.target && json.target.content))) || '';
    contentCache[id] = html;
    return html;
  }

  function renderItem(item, index, excerptOnly) {
    const wrap = document.createElement('article');
    wrap.className = 'zqr-item';
    wrap.setAttribute('data-zqr-index', String(index));

    const meta = document.createElement('div');
    meta.className = 'zqr-meta';
    const author = document.createElement('span');
    author.className = 'zqr-author';
    author.textContent = (item.author && item.author.name) || '匿名用户';
    meta.appendChild(author);
    const votes = document.createElement('span');
    votes.textContent = (item.voteup_count != null ? item.voteup_count : 0) + ' 赞';
    meta.appendChild(votes);
    wrap.appendChild(meta);

    const content = document.createElement('div');
    content.className = 'RichText ztext';
    content.setAttribute('data-zqr-content', '1');
    if (item.content) {
      content.innerHTML = item.content;
      fixContent(content);
    } else {
      const p = document.createElement('p');
      p.textContent = item.excerpt || '（这条没有可显示的正文）';
      content.appendChild(p);
    }
    wrap.appendChild(content);

    const actions = document.createElement('div');
    actions.className = 'zqr-actions';

    if (item.id) {
      const open = document.createElement('a');
      open.setAttribute('href', 'https://www.zhihu.com/question/' + qid + '/answer/' + item.id);
      open.setAttribute('target', '_blank');
      open.textContent = '在知乎打开 →';
      actions.appendChild(open);

      if (excerptOnly) {
        const more = document.createElement('button');
        more.textContent = '展开全文';
        more.addEventListener('click', async () => {
          more.disabled = true;
          more.textContent = '加载中…';
          try {
            const html = await fetchAnswerContent(item.id);
            if (html) {
              content.innerHTML = html;
              fixContent(content);
              more.remove();
            } else {
              more.textContent = '正文获取失败，点「在知乎打开」';
            }
          } catch (e) {
            more.textContent = '正文获取失败：' + e;
          }
        });
        actions.appendChild(more);
      }

      const btn = document.createElement('button');
      btn.textContent = '评论 ' + (item.comment_count != null ? item.comment_count : 0);
      btn.setAttribute('data-zqr-comments', String(item.id));
      btn.addEventListener('click', () => toggleComments(wrap, item));
      actions.appendChild(btn);
    }
    wrap.appendChild(actions);
    return wrap;
  }

  // ---------------- 評論 ----------------
  // 官方點開評論走的是 comment_v5 的 root_comment，不是舊的 /answers/<id>/comments
  const COMMENT_ORDER = 'score';
  const commentState = {};   // answerId -> { offset, total, isEnd }

  function commentUrl(answerId, offset) {
    const p = new URLSearchParams();
    p.set('order_by', COMMENT_ORDER);
    p.set('limit', String(limits.root));
    p.set('offset', offset == null ? '' : String(offset));
    return '/api/v4/comment_v5/answers/' + answerId + '/root_comment?' + p.toString();
  }

  async function fetchComments(answerId, offset) {
    try {
      return await fetchJson(commentUrl(answerId, offset));
    } catch (e) {
      // 舊接口兜底：有些帳號/場景 comment_v5 會 403
      console.info('[zhihu-question-reader] comment_v5 失敗，退回 /answers/<id>/comments', e);
      const off = offset === '' || offset == null ? 0 : offset;
      return fetchJson('/api/v4/answers/' + answerId + '/comments?limit=' + limits.root +
        '&offset=' + off + '&order=normal');
    }
  }

  /** 評論時間：Unix 秒 → 本地 YYYY-MM-DD（原站的展示粒度） */
  function formatCommentTime(sec) {
    const n = Number(sec);
    if (!Number.isFinite(n) || n <= 0) return '';
    const d = new Date(n * 1000);
    const pad = (v) => (v < 10 ? '0' + v : String(v));
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  /** IP 屬地：comment_v5 把它放在 comment_tag 裡，type = ip_info */
  function commentIpLocation(c) {
    const tags = Array.isArray(c.comment_tag) ? c.comment_tag : [];
    for (const tag of tags) {
      if (tag && tag.type === 'ip_info' && tag.text) return String(tag.text);
    }
    return '';
  }

  /** 帶 class 的 span；評論頭部、標籤與 meta 共用 */
  function textSpan(cls, text) {
    const el = document.createElement('span');
    el.className = cls;
    el.textContent = text;
    return el;
  }

  /** 體檢用：從一條評論對象摘出常用字段（root_comment / child_comment 共用） */
  function probeCommentFields(c) {
    const raw = c || {};
    return {
      isAuthor: raw.is_author,
      hot: raw.hot,
      top: raw.top,
      createdTime: raw.created_time,
      ip: commentIpLocation(raw),
      replyTo: raw.reply_to_author && raw.reply_to_author.name,
      replyIds: (raw.reply_comment_id || '-') + ' / ' + (raw.reply_root_comment_id || '-'),
    };
  }

  /** 欄位名做防禦：不同端點給的 key 不太一樣 */
  function normalizeComment(c) {
    const author = (c.author && (c.author.name || c.author.display_name)) || c.author_name || '匿名';
    const content = c.content || c.excerpt || c.text || '';
    const likes = c.like_count != null ? c.like_count
      : (c.voteup_count != null ? c.voteup_count : 0);
    const children = Array.isArray(c.child_comments) ? c.child_comments : [];
    const childCount = c.child_comment_count != null ? c.child_comment_count : children.length;

    // 樓中樓判定（SPEC §3.2 第 5 條）：直接回覆根評論時 reply_comment_id 與
    // reply_root_comment_id 相同，原站不顯示回覆對象；只有回覆別人的回覆才顯示。
    const replyId = c.reply_comment_id != null ? String(c.reply_comment_id) : '';
    const rootId = c.reply_root_comment_id != null ? String(c.reply_root_comment_id) : '';
    const replyToName = (c.reply_to_author && (c.reply_to_author.name || c.reply_to_author.display_name)) || '';
    const sameAsRoot = !!(replyId && rootId && replyId === rootId);

    return {
      id: c.id, author, content, likes, children, childCount,
      isAuthor: c.is_author === true,
      hot: c.hot === true || c.is_hot === true,
      top: c.top === true || c.is_author_top === true,
      time: formatCommentTime(c.created_time),
      ip: commentIpLocation(c),
      replyToName: replyToName && !sameAsRoot ? replyToName : '',
    };
  }

  /** 頭部：根評論「[置頂] 作者 [作者標籤]」；子回覆「作者 [作者標籤] 回覆 對象」 */
  function buildCommentHead(c, depth) {
    const head = document.createElement('div');
    head.className = 'zqr-chead';
    // 置頂只掛在根評論上；子回覆沒有置頂概念
    if (!depth && c.top) head.appendChild(textSpan('zqr-ctag zqr-ctag-top', '置顶'));
    head.appendChild(textSpan('zqr-cname', c.author));
    if (c.isAuthor) head.appendChild(textSpan('zqr-ctag zqr-ctag-author', '作者'));
    if (depth && c.replyToName) head.appendChild(textSpan('zqr-cto', '回复 ' + c.replyToName));
    return head;
  }

  /** 正文下方一行：時間 · N 贊 · 熱評 · IP 屬地（子回覆不顯示 IP） */
  function buildCommentMeta(c, depth) {
    const line = document.createElement('div');
    line.className = 'zqr-cmeta';
    const parts = [];
    if (c.time) parts.push(textSpan('zqr-ctime', c.time));
    parts.push(textSpan('zqr-clikes', c.likes + ' 赞'));
    if (c.hot) parts.push(textSpan('zqr-ctag zqr-ctag-hot', '热评'));
    if (!depth && c.ip) parts.push(textSpan('zqr-cip', c.ip));
    for (let i = 0; i < parts.length; i++) {
      if (i) line.appendChild(document.createTextNode(' · '));
      line.appendChild(parts[i]);
    }
    return line;
  }

  function buildComment(raw, depth) {
    const c = normalizeComment(raw);
    const row = document.createElement('div');
    row.className = depth ? 'zqr-comment zqr-reply' : 'zqr-comment';
    row.setAttribute('data-zqr-cid', String(c.id || ''));

    row.appendChild(buildCommentHead(c, depth));

    const body = document.createElement('div');
    body.className = 'RichText ztext';
    body.innerHTML = c.content || '';
    fixContent(body);
    row.appendChild(body);

    row.appendChild(buildCommentMeta(c, depth));
    return row;   // 回傳節點；資料另外用 normalizeComment 取
  }

  // 子回覆：/comment_v5/comment/<comment_id>/child_comment
  const childState = {};

  function childCommentUrl(commentId, offset) {
    const p = new URLSearchParams();
    p.set('order_by', 'ts');
    p.set('limit', String(limits.child));
    p.set('offset', offset == null ? '' : String(offset));
    return '/api/v4/comment_v5/comment/' + commentId + '/child_comment?' + p.toString();
  }

  async function fetchChildComments(commentId, offset) {
    return fetchJson(childCommentUrl(commentId, offset));
  }

  /**
   * 評論的 offset 不是數字，是服務端給的不透明游標（如 5_11382015520_0），
   * 只能從 paging.next 裡取。沒有 next 就代表到底。
   */
  /** is_end 有的在 paging 裡、有的在頂層，兩處都認 */
  function isEndFlag(json) {
    if (!json) return false;
    if (json.paging && json.paging.is_end === true) return true;
    return json.is_end === true;
  }

  function nextOffsetToken(json) {
    const next = json && json.paging && json.paging.next;
    if (!next) return null;
    try {
      return new URL(next, location.origin).searchParams.get('offset');
    } catch {
      return null;
    }
  }

  /** 首次點「查看全部」時整段重拉（清掉預覽），避免和內嵌的前幾條重複 */
  async function loadChildReplies(holder, commentId, btn, total) {
    const first = holder.getAttribute('data-zqr-loaded') !== '1';
    if (first) {
      holder.innerHTML = '';   // 整段替換，避免和預覽的前兩條重複
      holder.setAttribute('data-zqr-loaded', '1');
      childState[commentId] = { offset: '', loaded: 0 };
    }
    const st = childState[commentId] || { offset: '', loaded: 0 };
    const offset = first ? '' : st.offset;

    btn.disabled = true;
    const oldText = btn.textContent;
    btn.textContent = '加载中…';
    try {
      const json = await fetchChildComments(commentId, offset);
      const list = (json && json.data) || [];
      for (const ch of list) holder.appendChild(buildComment(ch, 1));

      const token = nextOffsetToken(json);
      st.offset = token;
      st.loaded = (st.loaded || 0) + list.length;
      childState[commentId] = st;

      const ended = isEndFlag(json) || token == null ||
        !list.length || (total != null && st.loaded >= total);
      if (ended) btn.remove();
      else btn.textContent = '加载更多回复';
    } catch (e) {
      btn.textContent = '加载失败，点重试';
      console.info('[zhihu-question-reader] child_comment failed', e);
    } finally {
      btn.disabled = false;
      if (btn.textContent === '加载中…') btn.textContent = oldText;
    }
  }

  function renderRootComment(box, raw) {
    const c = normalizeComment(raw);
    // 頭部 / 正文 / 時間·讚·熱評·IP 都走 buildComment，避免根評論與子回覆兩套頭部
    const wrap = buildComment(raw, 0);

    const holder = document.createElement('div');
    holder.className = 'zqr-children';
    holder.setAttribute('data-zqr-children', String(c.id || ''));

    const preview = c.children.slice(0, 2);
    for (const ch of preview) holder.appendChild(buildComment(ch, 1));
    wrap.appendChild(holder);

    const shown = preview.length;
    if (c.childCount > shown) {
      const btn = document.createElement('button');
      btn.className = 'zqr-more-replies';
      btn.textContent = '查看全部 ' + c.childCount + ' 条回复';
      btn.addEventListener('click', () => loadChildReplies(holder, c.id, btn, c.childCount));
      wrap.appendChild(btn);
    }

    box.appendChild(wrap);
    return c;
  }

  async function appendCommentPage(box, id, offset, st) {
    const json = await fetchComments(id, offset);
    const list = (json && json.data) || [];
    const paging = (json && json.paging) || {};

    let added = 0;
    for (const c of list) {
      renderRootComment(box, c);
      added++;
    }

    // 用服務端給的不透明游標，絕不自造數字 offset
    const token = nextOffsetToken(json);
    st.offset = token;
    st.loaded = (st.loaded || 0) + added;
    // is_end 優先：服務端說到底就是到底，哪怕它還帶了 next
    const ended = isEndFlag(json) || token == null || !list.length;
    st.isEnd = ended || (paging.totals != null && st.loaded >= paging.totals);
    if (paging.totals != null) st.total = paging.totals;
    console.info('[zhihu-question-reader] comments page', offset, 'added', added, 'isEnd', st.isEnd);
    return added;
  }

  function removeFooters(box) {
    for (const el of box.querySelectorAll('[data-zqr-foot]')) el.remove();
  }

  function commentFooter(box, id, total) {
    const foot = document.createElement('div');
    foot.className = 'zqr-cmeta';
    foot.setAttribute('data-zqr-foot', '1');
    foot.textContent = total != null ? '共 ' + total + ' 条评论' : '';
    box.appendChild(foot);
    return foot;
  }

  function addMoreButton(box, id, st) {
    for (const el of box.querySelectorAll('.zqr-more-comments')) el.remove();  // 別留重複按鈕
    if (st.isEnd) return;
    if (st.total != null && st.loaded >= st.total) return;
    const more = document.createElement('button');
    more.className = 'zqr-more-comments';
    more.textContent = '加载更多评论';
    more.style.cssText = 'margin-top:8px;color:inherit;background:none;border:0;padding:0;cursor:pointer;font:inherit;opacity:.75';
    more.addEventListener('click', async () => {
      more.disabled = true;
      more.textContent = '加载中…';
      try {
        more.remove();
        removeFooters(box);
        const added = await appendCommentPage(box, id, st.offset, st);
        commentFooter(box, id, st.total);
        if (added > 0) addMoreButton(box, id, st);
      } catch (e) {
        more.textContent = '加载失败：' + e;
        box.appendChild(more);
      }
    });
    box.appendChild(more);
  }

  async function toggleComments(card, item) {
    const existing = card.querySelector('[data-zqr-cbox]');
    if (existing) {
      existing.remove();
      return;
    }
    const id = String(item.id);
    const box = document.createElement('div');
    box.className = 'zqr-comments';
    box.setAttribute('data-zqr-cbox', '1');
    box.textContent = '评论加载中…';
    card.appendChild(box);

    const st = { offset: '', total: null, isEnd: false };
    commentState[id] = st;

    try {
      box.textContent = '';                          // 先清掉「评论加载中…」再追加
      const added = await appendCommentPage(box, id, '', st);
      if (!added) {
        box.textContent = '还没有评论';
        return;
      }
      commentFooter(box, id, st.total);
      addMoreButton(box, id, st);
    } catch (e) {
      box.textContent = '评论加载失败：' + String(e);
    }
  }

  /** 體檢：子回覆接口的欄位 */
  async function probeChildComments(commentId) {
    if (!commentId) {
      console.info('[zhihu-question-reader] 用法：zhihuQuestionReader.probeChildComments(<评论 id>)');
      return null;
    }
    try {
      const json = await fetchChildComments(commentId, '');
      const list = (json && json.data) || [];
      const first = list[0] || {};
      const info = Object.assign({
        n: list.length,
        isEnd: json.paging && json.paging.is_end,
        nextOffset: nextOffsetToken(json),
        keys: Object.keys(first).join(',').slice(0, 200),
        hasContent: !!first.content,
        childCount: first.child_comment_count,
      }, probeCommentFields(first));
      if (console.table) console.table([info]);
      return info;
    } catch (e) {
      console.info('[zhihu-question-reader] child_comment 失敗', e);
      return { error: String(e) };
    }
  }

  /** 體檢：印出 root_comment 的真實欄位，方便對接 */
  async function probeComments(answerId) {
    if (!answerId) {
      console.info('[zhihu-question-reader] 用法：zhihuQuestionReader.probeComments(<回答 id>)');
      return null;
    }
    try {
      const json = await fetchJson(commentUrl(answerId, ''));
      const list = (json && json.data) || [];
      const first = list[0] || {};
      const child = (first.child_comments || [])[0] || {};
      const childFields = probeCommentFields(child);
      const info = Object.assign({
        n: list.length,
        totals: json.paging && json.paging.totals,
        isEnd: json.paging && json.paging.is_end,
        nextOffset: nextOffsetToken(json),
        keys: Object.keys(first).join(',').slice(0, 200),
        hasContent: !!first.content,
        childCountKey: first.child_comment_count,
        childKeys: child && Object.keys(child).join(',').slice(0, 120),
      }, probeCommentFields(first), {
        childIsAuthor: childFields.isAuthor,
        childHot: childFields.hot,
        childReplyTo: childFields.replyTo,
        childReplyIds: childFields.replyIds,
      });
      if (console.table) console.table([info]);
      return info;
    } catch (e) {
      console.info('[zhihu-question-reader] comment_v5 失敗', e);
      return { error: String(e) };
    }
  }

  // ---------------- 加載 ----------------
  let toastEl = null;
  let toastTimer = 0;
  function toast(text) {
    if (!document.body) return;
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.id = 'zqr-toast';
      toastEl.style.cssText =
        'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:2147483647;' +
        'padding:8px 14px;border-radius:999px;background:rgba(0,0,0,.78);color:#fff;' +
        'font:13px/1.5 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;' +
        'pointer-events:none;opacity:0;transition:opacity .2s';
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = text;
    toastEl.style.opacity = '1';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.style.opacity = '0'; }, 3000);
  }

  function statusText(text) {
    if (!ui.body) return;
    let el = document.getElementById('zqr-status');
    if (!el) {
      el = document.createElement('div');
      el.id = 'zqr-status';
      el.className = 'zqr-status';
      ui.body.appendChild(el);
    }
    el.textContent = text;
  }

  function removeStatus() {
    const el = document.getElementById('zqr-status');
    if (el) el.remove();
  }

  function updateInfo() {
    if (!ui.info) return;
    const from = state.items.length ? state.base + 1 : 0;
    const to = state.base + state.items.length;
    ui.info.textContent = (state.total ? '共 ' + state.total + ' 条 · ' : '') +
      '已载 ' + from + '–' + to + (state.isEnd ? ' · 到底了' : '');
  }

  function appendItems(items, startIndex) {
    let added = 0;
    for (let i = 0; i < items.length; i++) {
      const idx = startIndex + added;
      const item = unwrap(items[i]);
      if (!item || !item.id) continue; // 廣告卡 / 非回答直接跳過
      if (items[i].target_type && items[i].target_type !== 'answer') continue;
      ui.body.appendChild(renderItem(item, idx, !item.content));
      state.items.push({ item, index: idx });
      added++;
    }
    return added;
  }

  function maybePrefetch() {
    if (!ui.body || state.isEnd || state.loading) return;
    const b = ui.body;
    if (!(b.scrollHeight > 0)) return;
    if (b.scrollTop + b.clientHeight >= b.scrollHeight - PREFETCH_PX) loadNext();
  }

  async function loadNext(opts) {
    const append = !opts || opts.append !== false;
    if (state.loading) return false;
    if (state.isEnd && append) return false;
    if (!ui.body) return false;
    const gen = panelGen;

    state.loading = true;
    if (append) statusText('加载中…');
    try {
      const json = await fetchBatch(state.cursor, undefined);
      if (isStale(gen)) {
        console.info('[zhihu-question-reader] load aborted: panel closed');
        return false;
      }
      const rawItems = (json && json.data) || [];
      const paging = (json && json.paging) || {};
      if (paging.totals != null) state.total = paging.totals;

      const next = pickNext(json);
      state.cursor = next.cursor;
      if (next.sessionId) state.sessionId = next.sessionId;

      if (!append) {
        ui.body.innerHTML = '';
        resetBuffer();
      }
      const batchStart = state.base + state.items.length;
      const added = appendItems(rawItems, batchStart);

      if (!state.cursor || paging.is_end || !rawItems.length) state.isEnd = true;
      removeStatus();
      updateInfo();
      setTimeout(maybePrefetch, 0);
      return added > 0 || rawItems.length > 0;
    } catch (e) {
      if (isStale(gen)) {
        // 舊任務的失敗收尾不得把「加载失败」寫進新面板（ui.body 已歸新面板所有），見 SPEC §12.1
        console.info('[zhihu-question-reader] load failed after panel closed, silent abort');
        return false;
      }
      statusText('加载失败：' + String(e) + '（滚一下重试）');
      console.info('[zhihu-question-reader] load failed', e);
      return false;
    } finally {
      // 只復位本代際的 loading：面板已關閉/換代時，loading 已由 closePanel 釋放並可能被新面板持有，
      // 舊加載若無條件復位，會蓋掉新面板的加載鎖（見 SPEC §12.1）
      if (gen === panelGen) state.loading = false;
    }
  }

  let jumping = false;
  let panelGen = 0;   // 每次開/關面板自增，舊的非同步任務據此放棄

  /** 面板是否已換代或已銷毀：舊面板的非同步任務據此放棄，不寫新面板或已拆掉的 DOM（見 SPEC §12.1） */
  function isStale(gen) {
    return gen !== panelGen || !ui.body;
  }

  /** 跳到第 index 條（1-based）；給了 targetId 就以 id 為準（排序變動也能落回同一條） */
  // ---- 跳轉遮罩 ----
  let maskEl = null;
  let jumpCancelled = false;

  function ensureMask() {
    if (maskEl || !ui.root) return;
    maskEl = document.createElement('div');
    maskEl.id = 'zqr-mask';

    const box = document.createElement('div');
    box.className = 'zqr-mask-box';

    const label = document.createElement('div');
    label.setAttribute('data-zqr-mask-text', '1');
    box.appendChild(label);

    const btn = document.createElement('button');
    btn.textContent = '取消跳转';
    btn.addEventListener('click', () => {
      jumpCancelled = true;
      label.textContent = '正在停止…';
      btn.disabled = true;
    });
    box.appendChild(btn);

    maskEl.appendChild(box);
    ui.root.appendChild(maskEl);
  }

  function showMask(text) {
    ensureMask();
    jumpCancelled = false;
    if (!maskEl) return;
    const label = maskEl.querySelector('[data-zqr-mask-text]');
    if (label) label.textContent = text;
    maskEl.style.display = 'flex';
  }

  function setMaskText(text) {
    if (!maskEl) return;
    const label = maskEl.querySelector('[data-zqr-mask-text]');
    if (label) label.textContent = text;
  }

  function hideMask() {
    if (maskEl) maskEl.style.display = 'none';
  }

  /**
   * 滾到第 idx 條。不能只信 scrollIntoView：面板的滾動容器未必是它認定的祖先，
   * 所以再用 getBoundingClientRect 算一次相對位移硬校正，並在 120ms 後補一次
   * （圖片/字體撐開高度後位置會變）。
   */
  // 跳轉後釘住目標卡片：圖片/字體陸續載入會把內容頂走，持續校正一小段時間
  let pinToken = 0;

  function pinCard(card, scroller, ms) {
    if (!card || !scroller) return;
    const raf = (window.requestAnimationFrame || ((fn) => setTimeout(fn, 16))).bind(window);
    const until = Date.now() + (ms || 2500);
    const token = ++pinToken;
    let stable = 0;
    let stop = false;

    const onUser = () => { stop = true; };
    for (const ev of ['wheel', 'touchstart', 'keydown']) {
      window.addEventListener(ev, onUser, { passive: true, once: true });
    }

    const tick = () => {
      if (stop || token !== pinToken) return;
      if (card.isConnected === false || scroller.isConnected === false) return;
      const delta = card.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      if (Math.abs(delta) > 2) {
        scroller.scrollTop += delta;
        stable = 0;
      } else if (++stable > 10) {
        return;   // 連續 ~160ms 沒變化，認為穩定了
      }
      if (Date.now() < until) raf(tick);
    };
    raf(tick);
  }

  /** 找真正的滾動容器：面板正常是 #zqr-body，但不寫死 */
  function getScroller() {
    try {
      let el = ui.body;
      while (el) {
        if (el.scrollHeight > el.clientHeight + 4) {
          const cs = window.getComputedStyle ? window.getComputedStyle(el) : null;
          if (!cs || /(auto|scroll)/.test(cs.overflowY || '')) return el;
        }
        el = el.parentElement;
      }
    } catch (e) {
      console.info('[zhihu-question-reader] getScroller failed', e);
    }
    return ui.body;
  }

  /**
   * 滾到第 idx 條。三層保險：
   * 1) scrollIntoView；
   * 2) getBoundingClientRect 算相對位移改 scrollTop；
   * 3) offsetTop 兜底硬設。
   * 並在 60ms / 400ms 後各校正一次（圖片、字體撐開高度後位置會變）。
   */
  function scrollToIndex(idx, retry) {
    if (!ui.body) {
      console.info('[zhihu-question-reader] scroll skipped: panel closed');
      return false;
    }
    // 注意：querySelectorAll 回傳 NodeList，沒有 .find，必須先轉陣列
    const card = Array.from(ui.body.querySelectorAll('[data-zqr-index]')).find(
      (el) => parseInt(el.getAttribute('data-zqr-index'), 10) === idx
    );
    if (!card) {
      console.info('[zhihu-question-reader] scroll target not found', idx);
      return false;
    }
    const scroller = getScroller();
    const before = scroller ? scroller.scrollTop : -1;

    if (card.scrollIntoView) {
      try {
        card.scrollIntoView({ block: 'start' });
      } catch (e) {
        console.info('[zhihu-question-reader] scrollIntoView threw', e);
      }
    }

    const fix = () => {
      if (!scroller || !card || card.isConnected === false) return;
      let cr = null;
      let sr = null;
      try {
        cr = card.getBoundingClientRect();
        sr = scroller.getBoundingClientRect();
      } catch (e) {
        cr = sr = null;
      }

      if (cr && sr) {
        const delta = cr.top - sr.top;
        if (Math.abs(delta) > 2) scroller.scrollTop += delta;
      }

      // 還是不對就用 offsetTop 直接定位
      try {
        const still = cr && sr ? card.getBoundingClientRect().top - scroller.getBoundingClientRect().top : 999;
        if (Math.abs(still) > 4 && typeof card.offsetTop === 'number') {
          scroller.scrollTop = card.offsetTop - (scroller.offsetTop || 0);
        }
      } catch (e) {
        // ignore
      }
    };

    fix();
    const after = scroller ? scroller.scrollTop : -1;
    console.info('[zhihu-question-reader] scroll to', idx, 'scroller', scroller && scroller.id,
      'scrollTop', Math.round(before), '->', Math.round(after));
    if (retry !== false) {
      setTimeout(fix, 60);
      setTimeout(fix, 400);
      pinCard(card, scroller, 2500);   // 之後 2.5 秒內跟著佈局變化微調
    }
    return true;
  }

  /**
   * 跳到第 index 條：已經在 DOM 裡的直接滾過去；不夠就繼續往後加載。
   * 全程顯示遮罩，可取消；不刪任何已渲染的卡片，往上滾天然可用。
   */
  async function jumpTo(index, targetId) {
    ensurePanel();
    const gen = panelGen;
    console.info('[zhihu-question-reader] jumpTo', index, 'id=' + (targetId || '-'),
      'loaded=' + state.items.length, 'jumping=' + jumping, 'isEnd=' + state.isEnd);
    if (jumping) {
      console.info('[zhihu-question-reader] jump skipped: another jump in progress');
      return false;
    }

    const want = Math.max(1, Math.floor(index) || 1) - 1;
    const hasId = !!targetId;

    // 已經載到目標之後：直接滾過去，一次請求都不發
    if (!hasId && state.items.length > want) {
      console.info('[zhihu-question-reader] target already loaded, just scroll');
      state.savedIndex = want;
      scrollToIndex(want);
      updateInfo();
      return true;
    }

    jumping = true;
    try {
      showMask('正在加载到第 ' + (want + 1) + ' 条… 已载 ' + state.items.length);
      for (let guard = 0; guard < 400; guard++) {
        if (isStale(gen)) {
          console.info('[zhihu-question-reader] jump aborted: panel closed');
          return false;
        }
        if (jumpCancelled) { toast('已取消跳转'); break; }
        if (state.isEnd) break;

        if (hasId) {
          const hit = state.items.find((it) => String(it.item.id) === String(targetId));
          if (hit) {
            if (hit.index !== want) {
              console.info('[zhihu-question-reader] 位置按回答 id 校正：第', want + 1, '条 ->', hit.index + 1, '条');
            }
            state.savedIndex = hit.index;
            scrollToIndex(hit.index);
            updateInfo();
            return true;
          }
        } else if (state.items.length > want) {
          state.savedIndex = want;
          scrollToIndex(want);
          updateInfo();
          return true;
        }

        const ok = await loadNext({ append: true });
        if (!ok) break;
        setMaskText('正在加载到第 ' + (want + 1) + ' 条… 已载 ' + state.items.length);
      }

      // 收尾前最後一次比對代際：面板已關閉/換代時，savedIndex 與捲動位置都屬於新面板，
      // 舊任務不得改寫，也不得把「没有加载到内容」寫進新面板（見 SPEC §12.1）
      if (isStale(gen)) {
        console.info('[zhihu-question-reader] jump finalize aborted: panel closed');
        return false;
      }

      const last = state.items.length - 1;
      console.info('[zhihu-question-reader] jump loop finished', 'loaded=' + state.items.length,
        'cancelled=' + jumpCancelled, 'isEnd=' + state.isEnd);
      if (last < 0) {
        statusText('没有加载到内容，稍后重试');
        console.info('[zhihu-question-reader] jump aborted: nothing loaded');
        return false;
      }
      const target = Math.min(want, last);
      state.savedIndex = target;
      scrollToIndex(target);
      if (!jumpCancelled && target < want) toast('只加载到第 ' + (last + 1) + ' 条');
      updateInfo();
      return true;
    } finally {
      // 只有本代際才能收尾：換代後遮罩與 jumping 鎖已歸新面板所有，舊任務不得蓋掉（見 SPEC §12.1）
      if (gen === panelGen) {
        hideMask();
        jumping = false;
      }
    }
  }

  // ---------------- 進度 ----------------
  function topVisibleIndex() {
    if (!ui.body) return state.savedIndex;
    const cards = ui.body.querySelectorAll('[data-zqr-index]');
    if (!cards.length) return state.savedIndex;
    const bodyTop = ui.body.offsetTop || 0;   // 卡片 offsetTop 相對面板，不是相對滾動容器
    const line = ui.body.scrollTop + 80;
    let pick = cards[0];
    for (const el of cards) {
      if (el.offsetTop - bodyTop <= line) pick = el;
      else break;
    }
    const qi = parseInt(pick.getAttribute('data-zqr-index'), 10);
    return Number.isFinite(qi) ? qi : state.savedIndex;
  }

  let saveTimer = 0;
  function scheduleSave() {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = 0;
      state.savedIndex = topVisibleIndex();
      writePos(state.savedIndex);
      updateOpenButton();
    }, SAVE_THROTTLE_MS);
  }

  // ---------------- 開關 ----------------
  function updateOpenButton() {
    if (!ui.btn) return;
    ui.btn.textContent = state.savedIndex > 1 ? '阅读模式 · 继续第 ' + (state.savedIndex + 1) + ' 条' : '阅读模式';
  }

  function buildButton() {
    const btn = document.createElement('button');
    btn.id = 'zqr-open';
    btn.addEventListener('click', () => openPanel());
    document.body.appendChild(btn);
    ui.btn = btn;
    updateOpenButton();
  }

  // ---- 背景滾動鎖：打開面板時凍結頁面，關閉時原樣還原 ----
  let lockedScroll = null;

  function lockScroll() {
    if (lockedScroll) return;
    const html = document.documentElement;
    const body = document.body;
    if (!html || !body) return;

    lockedScroll = {
      y: window.scrollY || 0,
      htmlOverflow: html.style.overflow || '',
      bodyOverflow: body.style.overflow || '',
      bodyPaddingRight: body.style.paddingRight || '',
    };
    // 補償消失的滾動條寬度，避免打開面板時整頁橫向一抖
    const sbw = (window.innerWidth || 0) - (html.clientWidth || 0);
    if (sbw > 0) body.style.paddingRight = sbw + 'px';
    html.style.overflow = 'hidden';
    body.style.overflow = 'hidden';
  }

  function unlockScroll() {
    if (!lockedScroll) return;
    const html = document.documentElement;
    const body = document.body;
    const saved = lockedScroll;
    lockedScroll = null;

    html.style.overflow = saved.htmlOverflow;
    body.style.overflow = saved.bodyOverflow;
    body.style.paddingRight = saved.bodyPaddingRight;

    // 某些瀏覽器在 overflow 切換時會把 scrollY 歸零，這裡補回去
    if (Math.abs((window.scrollY || 0) - saved.y) > 1) window.scrollTo(0, saved.y);
    console.debug('[zhihu-question-reader] background scroll unlocked');
  }

  function ensurePanel() {
    if (ui.root) return;
    panelGen += 1;
    lockScroll();
    ensureStyle();

    const root = document.createElement('div');
    root.id = 'zqr-panel';

    const bar = document.createElement('div');
    bar.id = 'zqr-bar';

    ui.info = document.createElement('span');
    ui.info.textContent = '准备加载…';
    bar.appendChild(ui.info);

    // 三個 limit：分別管 回答 / 根評論 / 子回覆，下一批請求生效
    const mkLimit = (label, key) => {
      const wrap = document.createElement('span');
      wrap.style.cssText = 'display:inline-flex;align-items:center;gap:4px';
      wrap.appendChild(document.createTextNode(label));

      const input = document.createElement('input');
      input.setAttribute('type', 'number');
      input.setAttribute('min', '1');
      input.setAttribute('max', '200');
      input.setAttribute('title', '每批加载条数，下一次请求生效');
      input.value = String(limits[key]);
      input.style.width = '62px';

      const commit = () => {
        const v = parseInt(input.value, 10);
        if (!Number.isFinite(v) || v < 1) {
          input.value = String(limits[key]);
          return;
        }
        limits[key] = Math.min(200, Math.floor(v));
        input.value = String(limits[key]);
        persistLimits();
        console.info('[zhihu-question-reader] limit', key, '=', limits[key], '（下一批生效）');
      };
      input.addEventListener('change', commit);
      input.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter') return;
        commit();
        if (input.blur) input.blur();
      });
      wrap.appendChild(input);
      return wrap;
    };

    bar.appendChild(mkLimit('答案', 'answer'));
    bar.appendChild(mkLimit('评论', 'root'));
    bar.appendChild(mkLimit('回复', 'child'));

    const close = document.createElement('button');
    close.textContent = '关闭';
    close.addEventListener('click', () => closePanel());
    bar.appendChild(close);

    const body = document.createElement('div');
    body.id = 'zqr-body';
    body.addEventListener('scroll', () => {
      scheduleSave();
      maybePrefetch();
    }, { passive: true });

    root.appendChild(bar);
    root.appendChild(body);
    document.body.appendChild(root);
    ui.root = root;
    ui.body = body;
  }

  /**
   * 打开面板。explicitIndex（0-based）用于 #reader=N 这类显式指定，
   * 优先于存档位置，并且不做 id 校正，避免覆盖用户意图。
   */
  async function openPanel(explicitIndex) {
    ensurePanel();
    const saved = readPos();
    const hasExplicit = Number.isFinite(explicitIndex);
    const idx = hasExplicit ? explicitIndex : (saved ? saved.index : state.savedIndex);
    console.info('[zhihu-question-reader] openPanel index=' + idx,
      hasExplicit ? '(explicit)' : '(saved)', 'savedId=' + (saved && saved.id));
    await jumpTo((idx || 0) + 1, hasExplicit ? '' : (saved ? saved.id : ''));
  }

  function closePanel() {
    unlockScroll();
    const idx = topVisibleIndex();
    state.savedIndex = idx;
    writePos(idx);              // 必須在清空 state.items 之前（writePos 會用 items 反查回答 id）

    // 重置執行期狀態：新面板是全新的 DOM，舊的 items/cursor 不能再被沿用，
    // 否則重開時 jumpTo 會命中「已載入範圍」而跳過加載，畫面空白（見 SPEC §12.1）
    panelGen += 1;
    resetBuffer();
    state.cursor = '';
    state.isEnd = false;
    state.loading = false;      // 釋放在途加載的鎖：舊請求未返回時重開，新面板首屏不能被殘留的 loading 擋住
    maskEl = null;
    jumpCancelled = false;
    jumping = false;

    if (ui.root) ui.root.remove();
    if (ui.btn) ui.btn.remove();
    ui.root = null;
    ui.body = null;
    ui.info = null;
    ui.btn = null;
    buildButton();
  }

  // ---------------- 檢測 ----------------
  /** 逐個 include 變體試同一頁，看哪個真的帶正文 */
  async function probeInclude() {
    const rows = [];
    for (let v = 0; v < INCLUDE_VARIANTS.length; v++) {
      const saved = state.variant;
      state.variant = v;
      try {
        const json = await fetchJson(buildUrl({ cursor: '', sessionId: '' }));
        const items = json.data || [];
        const first = unwrap(items[0]);
        rows.push({
          variant: v,
          include: (INCLUDE_VARIANTS[v] || '(empty)').slice(0, 60),
          n: items.length,
          type: items[0] && items[0].type,
          targetType: items[0] && items[0].target_type,
          hasContent: !!(first && first.content),
          contentLen: first && first.content ? String(first.content).length : 0,
          excerptLen: first && first.excerpt ? String(first.excerpt).length : 0,
          nextInclude: json.paging && json.paging.next
            ? (new URL(json.paging.next, location.origin)).searchParams.get('include')
            : null,
          totals: json.paging && json.paging.totals,
        });
      } catch (e) {
        rows.push({ variant: v, include: (INCLUDE_VARIANTS[v] || '(empty)').slice(0, 60), error: String(e) });
      }
      state.variant = saved;
    }
    if (console.table) console.table(rows);
    return rows;
  }

  // ---------------- 啟動 ----------------
  function boot() {
    loadLimits();
    ensureStyle();
    console.info('[zhihu-question-reader] v' + VERSION + ' boot');
    const pos = readPos();
    if (pos) state.savedIndex = pos.index;
    buildButton();

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && ui.root) closePanel();
    }, { capture: true });

    window.addEventListener('pagehide', () => {
      if (ui.root) writePos(topVisibleIndex());
    });

    const m = location.hash.match(/reader=(\d+)/);
    if (m) {
      state.savedIndex = Math.max(0, parseInt(m[1], 10) - 1);
      openPanel(state.savedIndex);   // #reader=N 显式优先于存档
    }
  }

  window.zhihuQuestionReader = {
    version: VERSION,
    openPanel,
    closePanel,
    ensurePanel,
    jumpTo,
    loadNext,
    cancelJump: () => { jumpCancelled = true; },
    probeInclude,
    probeComments,
    probeChildComments,
    get state() {
      return {
        total: state.total, base: state.base, loaded: state.items.length,
        isEnd: state.isEnd, variant: state.variant, cursor: state.cursor.slice(0, 8),
        savedIndex: state.savedIndex,
      };
    },
  };

  window.zqr = window.zhihuQuestionReader;   // zhihuQuestionReader 的简写（仅此对象）

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})();
