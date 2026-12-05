const vm = require('vm');
const fs = require('fs');
const path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'zhihu-question-reader.user.js'), 'utf8');

function matchOne(node, sel) {
  if (/^[a-z][a-z0-9-]*$/i.test(sel)) return String(node.tagName || '').toLowerCase() === sel.toLowerCase();
  if (sel.startsWith('[') && sel.endsWith(']')) {
    const m = sel.slice(1, -1).match(/^([\w-]+)$/);
    return !!m && node.getAttribute(m[1]) != null;
  }
  if (sel.startsWith('.')) return String(node.className || '').split(/\s+/).includes(sel.slice(1));
  return false;
}
function makeNodeList(arr) {
  const list = {
    length: arr.length,
    item: (i) => arr[i] || null,
    forEach: (fn, thisArg) => arr.forEach(fn, thisArg),
    [Symbol.iterator]: () => arr[Symbol.iterator](),
  };
  arr.forEach((n, i) => { list[i] = n; });
  return list;
}

function makeNode(tag) {
  const n = {
    tagName: tag.toUpperCase(), className: '', id: '', attributes: Object.create(null),
    children: [], parentNode: null, _text: '', _html: '', style: { cssText: '' },
    offsetTop: 0, scrollTop: 0, clientHeight: 800, scrollHeight: 1e9, disabled: false, value: '',
    get textContent() { return this._text; }, set textContent(v) { this._text = String(v); },
    get innerHTML() { return this._html; },
    set innerHTML(v) { this._html = String(v); this.children.length = 0; },
    appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
    remove() { if (this.parentNode) { const i = this.parentNode.children.indexOf(this); if (i >= 0) this.parentNode.children.splice(i, 1); } },
    setAttribute(k, v) { this.attributes[k] = String(v); if (k === 'id') this.id = String(v); if (k === 'data-zqr-index') this.offsetTop = parseInt(v, 10) * 100; },
    getAttribute(k) { return k in this.attributes ? this.attributes[k] : null; },
    removeAttribute(k) { delete this.attributes[k]; },
    addEventListener(t, fn) { (this._ev || (this._ev = {}))[t] = fn; },
    click() { if (this._ev && this._ev.click) this._ev.click({ target: this }); },
    scrollTo(_x, y) { this.scrollTop = y; },
    getBoundingClientRect() {
      const p = this.parentNode;
      const sc = (p && typeof p.scrollTop === 'number') ? p.scrollTop : 0;
      return { top: this.offsetTop - sc, bottom: this.offsetTop + 40 - sc, height: 40, width: 700 };
    },
    querySelectorAll(sel) { const out = []; const walk = (node) => { for (const c of node.children) { if (matchOne(c, sel)) out.push(c); walk(c); } }; walk(this); return makeNodeList(out); },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    get isConnected() { let p = this; while (p.parentNode) p = p.parentNode; return !!(p && p.tagName === 'HTML'); },
  };
  return n;
}

const TOTAL = 5128;
const PAGE_SIZE = 100;

function makeEnv(opts) {
  const env = { contentMode: (opts && opts.contentMode) || 'official', commentMode: (opts && opts.commentMode) || 'normal', calls: [] };
  const html = makeNode('html'), head = makeNode('head'), body = makeNode('body');
  html.appendChild(head); html.appendChild(body);
  global.__root = html;
  global.__env = env;
  env.bodyScrollTop = 0;
  Object.defineProperty(body, 'scrollTop', {
    get: () => env.bodyScrollTop,
    set: (v) => { env.bodyScrollTop = v; },
  });
  body.getBoundingClientRect = () => ({ top: 0, bottom: 800, height: 800, width: 760 });

  function page(start, withContent) {
    const n = Math.min(PAGE_SIZE, TOTAL - start);
    return {
      data: Array.from({ length: n }, (_, k) => ({
        type: 'question_feed_card',
        target_type: 'answer',
        target: {
          id: 900000 + start + k,
          type: 'answer',
          content: withContent ? '<p>正文 ' + (start + k) + '</p>' : undefined,
          excerpt: '摘要 ' + (start + k),
          author: { name: '作者' + (start + k) },
          voteup_count: 1,
          comment_count: 2,
        },
      })),
      paging: {
        page: Math.floor(start / PAGE_SIZE) + 1,
        is_end: start + n >= TOTAL,
        // 關鍵：include 被清空
        next: start + n < TOTAL
          ? 'https://www.zhihu.com/api/v4/questions/263824222/feeds?cursor=c' + (start + n) +
            '&include=&limit=100&offset=1&order=default&platform=desktop&session_id=1796267643716388827'
          : null,
      },
    };
  }

  const fetchMock = async (url) => {
    env.calls.push(url);
    if (url.indexOf('/child_comment') >= 0) {
      return { ok: true, status: 200, json: async () => ({
        data: [
          { id: 111, content: '子回复A', author: { name: '乙' }, like_count: 1,
            is_author: true, hot: true, created_time: 1700007200,
            comment_tag: [{ type: 'ip_info', text: '四川' }],
            reply_to_author: { name: '甲' }, reply_comment_id: '999', reply_root_comment_id: '1' },
          { id: 112, content: '子回复B', author: { name: '戊' }, like_count: 0,
            created_time: 1700010800, reply_comment_id: '1', reply_root_comment_id: '1' },
        ],
        paging: env.commentMode === 'endButNext'
          ? { is_end: true, next: 'https://www.zhihu.com/api/v4/comment_v5/comment/1/child_comment?order_by=ts&limit=20&offset=5_999_0' }
          : { is_end: true },
      }) };
    }
    if (url.indexOf('/comment_v5/') >= 0) {
      if (env.commentMode === 'legacy') return { ok: false, status: 403 };
      const u = new URL(url, 'https://www.zhihu.com');
      const off = u.searchParams.get('offset') || '';
      if (off === '5_11382015520_0') {
        return { ok: true, status: 200, json: async () => ({
          data: [{ id: 3, content: '第二页评论', author: { name: '丁' }, like_count: 0 }],
          paging: { totals: 42, is_end: true },
        }) };
      }
      return { ok: true, status: 200, json: async () => ({
        data: [
          { id: 1, content: '评论一', author: { name: '甲' }, like_count: 5,
            is_author: true, hot: true, top: true,
            created_time: 1700000000,
            comment_tag: [{ type: 'ip_info', text: '广东' }],
            child_comments: [
              { id: 11, content: '回复一条', author: { name: '乙' }, like_count: 1,
                is_author: true, hot: true, created_time: 1700003600,
                comment_tag: [{ type: 'ip_info', text: '四川' }],
                reply_to_author: { name: '甲' }, reply_comment_id: '999', reply_root_comment_id: '1' },
              { id: 12, content: '直接回复根评论', author: { name: '己' }, like_count: 0,
                created_time: 1700006800, reply_comment_id: '1', reply_root_comment_id: '1' },
            ],
            child_comment_count: 3 },
          { id: 2, content: '评论二', author: { name: '丙' }, like_count: 2,
            created_time: 1700010400,
            comment_tag: [{ type: 'ip_info', text: '湖南' }] },
          { id: 4, content: '评论三', author: { name: '庚' }, like_count: 0,
            is_author_top: true, is_hot: true,
            created_time: 1700014000,
            reply_to_author: { name: '某人' },
            child_comments: [
              { id: 41, content: '缺 reply id 的楼中楼', author: { name: '辛' }, like_count: 0,
                created_time: 1700014400, reply_to_author: { name: '庚' } },
            ],
            child_comment_count: 1 },
        ],
        paging: env.commentMode === 'endButNext'
          ? { totals: 42, is_end: true, next: 'https://www.zhihu.com/api/v4/comment_v5/answers/900000/root_comment?order_by=score&limit=20&offset=5_11382015520_0' }
          : env.commentMode === 'totalsReached'
            ? { totals: 2, is_end: false, next: 'https://www.zhihu.com/api/v4/comment_v5/answers/900000/root_comment?order_by=score&limit=20&offset=5_11382015520_0' }
            : { totals: 42, is_end: false, next: 'https://www.zhihu.com/api/v4/comment_v5/answers/900000/root_comment?order_by=score&limit=20&offset=5_11382015520_0' },
      }) };
    }
    if (url.indexOf('/answers/900000/comments') >= 0) {
      // 旧接口兜底：只有作者/赞数这类基础字段，没有作者标识、热评、时间、IP
      return { ok: true, status: 200, json: async () => ({
        data: [{ id: 21, content: '旧接口评论', author: { name: '旧甲' }, voteup_count: 7 }],
        paging: { is_end: true },
      }) };
    }
    if (url.indexOf('/answers/') >= 0) {
      return { ok: true, status: 200, json: async () => ({ content: '<p>展开后的全文</p>' }) };
    }
    const u = new URL(url, 'https://www.zhihu.com');
    const cursor = u.searchParams.get('cursor') || '';
    const start = cursor ? parseInt(cursor.slice(1), 10) : 0;
    const include = u.searchParams.get('include') || '';
    let withContent = false;
    if (env.contentMode === 'official') withContent = include.indexOf('is_normal') >= 0;
    if (env.contentMode === 'none') withContent = false;
    return { ok: true, status: 200, json: async () => page(start, withContent) };
  };

  const document = {
    readyState: 'complete', head, body, documentElement: html, activeElement: null,
    createElement: (t) => makeNode(t),
    createTextNode: (t) => { const n = makeNode('#text'); n._text = String(t); return n; },
    getElementById(id) { const walk = (n) => { if (n.id === id) return n; for (const c of n.children) { const r = walk(c); if (r) return r; } return null; }; return walk(html); },
    querySelectorAll(sel) { const out = []; const walk = (n) => { for (const c of n.children) { if (matchOne(c, sel)) out.push(c); walk(c); } }; walk(html); return makeNodeList(out); },
    addEventListener() {},
  };
  const localStorage = { store: {}, getItem(k) { return k in this.store ? this.store[k] : null; }, setItem(k, v) { this.store[k] = String(v); }, removeItem(k) { delete this.store[k]; } };
  if (opts && opts.preset) Object.assign(localStorage.store, opts.preset);
  const loc = { pathname: '/question/263824222', search: '', hash: '' };

  const ctx = {
    window: { addEventListener() {}, open() {}, innerHeight: 900 },
    document, localStorage, location: loc,
    fetch: opts && opts.fetchInterceptor ? opts.fetchInterceptor(fetchMock) : fetchMock,
    URLSearchParams, URL, WeakMap, Set, Math, JSON, Date, Number, String, parseInt, isFinite,
    setTimeout, clearTimeout,
    console: { info: (...a) => console.log('INFO', ...a), log() {}, debug() {}, warn() {}, error: console.error, table() {} },
  };
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  return { api: vm.runInContext('window.zhihuQuestionReader', ctx), calls: env.calls, document, localStorage, env };
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const ok = (n, c, extra) => { c ? pass++ : fail++; console.log((c ? 'PASS' : 'FAIL') + '  ' + n + (c ? '' : '  ← ' + JSON.stringify(extra))); };

// 假 DOM 的 textContent 不會聚合子節點，這裡手動把整棵子樹的文本拼起來再斷言
function textOf(node) {
  if (!node) return '';
  let out = typeof node.textContent === 'string' ? node.textContent : '';
  for (const child of node.children || []) out += textOf(child);
  return out;
}

// 假 DOM 的 querySelector 只支援 [attr] 存在性，按評論 id 取節點只能自己遍歷
function findComment(root, cid) {
  if (!root) return null;
  const rows = Array.from(root.querySelectorAll('.zqr-comment'));
  return rows.find((n) => n.getAttribute('data-zqr-cid') === String(cid)) || null;
}

(async () => {
  // 1) 首次请求用 target.content 变体；无正文自动降级到官方 include
  let E = makeEnv({ contentMode: 'official' });
  await E.api.jumpTo(1);
  const firstUrl = new URL(E.calls[0], 'https://www.zhihu.com');
  ok('首次请求 include 用 target.content 变体', firstUrl.searchParams.get('include').indexOf('target.content') >= 0);
  ok('首个请求不带 cursor', !firstUrl.searchParams.get('cursor'));
  ok('降级后 variant = 1（官方 include）', E.api.state.variant === 1, E.api.state);
  ok('共请求 2 次（变体0 + 变体1）', E.calls.length === 2, E.calls.length);
  ok('渲染 100 条', E.api.state.loaded === 100, E.api.state.loaded);

  // 2) 第二条请求的 include 不能为空（服务端 next 里是空的）
  await E.api.loadNext();
  const secondUrl = new URL(E.calls[E.calls.length - 1], 'https://www.zhihu.com');
  ok('第二批 include 仍保留', (secondUrl.searchParams.get('include') || '').indexOf('is_normal') >= 0, secondUrl.searchParams.get('include'));
  ok('第二批带上 cursor=c100', secondUrl.searchParams.get('cursor') === 'c100', secondUrl.searchParams.get('cursor'));

  // 3) 广告卡/非 answer 过滤
  ok('只统计 answer 卡', E.api.state.loaded === 200, E.api.state.loaded);

  // 4) 正文缺失时渲染摘要 + 展开按钮
  const E2 = makeEnv({ contentMode: 'none' });
  await E2.api.jumpTo(1);
  const body2 = E2.document.getElementById('zqr-body');
  const card2 = body2.querySelectorAll('[data-zqr-index]')[0];
  const actions2 = card2.children.filter((c) => c.className === 'zqr-actions')[0];
  ok('excerpt 模式下有「展开全文」按钮',
    !!actions2 && actions2.children.some((c) => c.textContent === '展开全文'),
    actions2 && actions2.children.map((c) => c.textContent));
  const content2 = card2.children.filter((c) => /RichText/.test(c.className || ''))[0];
  ok('渲染的是摘要而不是「没有正文」',
    !!content2 && content2.children[0] && String(content2.children[0].textContent).indexOf('摘要') >= 0,
    content2 && content2.children[0] && content2.children[0].textContent);

  // 4.5) 评论：走 comment_v5/root_comment
  const body1 = E.document.getElementById('zqr-body');
  const card1 = body1.querySelectorAll('[data-zqr-index]')[0];
  const acts1 = card1.children.filter((c) => c.className === 'zqr-actions')[0];
  const cbtn = acts1.children.find((c) => /^评论/.test(c.textContent));
  ok('卡片上有评论按钮', !!cbtn, acts1.children.map((c) => c.textContent));
  cbtn.click();
  await wait(50);
  const box1 = card1.querySelector('[data-zqr-cbox]');
  ok('评论请求打到 comment_v5/root_comment',
    E.calls.some((u) => u.indexOf('/api/v4/comment_v5/answers/900000/root_comment') === 0 || u.indexOf('/api/v4/comment_v5/answers/900000/root_comment') > 0),
    E.calls.filter((u) => u.indexOf('comment') >= 0).slice(-2));
  const cUrl = E.calls.filter((u) => u.indexOf('comment_v5') >= 0).slice(-1)[0];
  ok('带了 order_by=score', /order_by=score/.test(cUrl), cUrl);
  ok('首屏 offset 为空', /offset=$/.test(cUrl), cUrl);
  ok('渲染了两条评论', box1 && box1.querySelectorAll('.zqr-comment').length >= 3, box1 && box1.querySelectorAll('.zqr-comment').length);
  ok('渲染了子回复', box1 && box1.querySelectorAll('.zqr-reply').length >= 1, box1 && box1.querySelectorAll('.zqr-reply').length);

  // 4.5.1) 評論標識與信息層級：作者 / 置頂 / 熱評 / 時間 / IP 屬地 / 回覆對象
  const rootRows = Array.from(box1.querySelectorAll('.zqr-comment'))
    .filter((n) => String(n.className || '').indexOf('zqr-reply') < 0);
  const firstRoot = rootRows[0];
  const firstHead = firstRoot && firstRoot.querySelector('.zqr-chead');
  ok('根评论头部有「置顶」与「作者」标识',
    textOf(firstHead).indexOf('置顶') >= 0 && textOf(firstHead).indexOf('作者') >= 0, textOf(firstHead));
  const firstMeta = firstRoot && firstRoot.querySelector('.zqr-cmeta');
  ok('根评论 meta 有赞数 / 热评 / IP 属地',
    textOf(firstMeta).indexOf('5 赞') >= 0 && textOf(firstMeta).indexOf('热评') >= 0 &&
    textOf(firstMeta).indexOf('广东') >= 0, textOf(firstMeta));
  const firstTime = firstRoot && firstRoot.querySelector('.zqr-ctime');
  ok('根评论显示 YYYY-MM-DD 时间',
    !!firstTime && /^\d{4}-\d{2}-\d{2}$/.test(firstTime.textContent), firstTime && firstTime.textContent);
  const previewReplies = firstRoot ? Array.from(firstRoot.querySelectorAll('.zqr-reply')) : [];
  const replyRow = findComment(firstRoot, 11);
  const replyHead = replyRow && replyRow.querySelector('.zqr-chead');
  ok('首屏子回复有「作者」标识',
    textOf(replyHead).indexOf('作者') >= 0, textOf(replyHead));
  ok('子回复头部标出回复对象（A 回复 B）',
    textOf(replyHead).indexOf('回复 甲') >= 0, textOf(replyHead));
  const replyMeta = replyRow && replyRow.querySelector('.zqr-cmeta');
  ok('子回复 meta 有热评、不渲染 IP 属地',
    textOf(replyMeta).indexOf('热评') >= 0 && textOf(replyMeta).indexOf('四川') < 0, textOf(replyMeta));
  const directRow = findComment(firstRoot, 12);
  ok('直接回复根评论不显示回复对象',
    textOf(directRow && directRow.querySelector('.zqr-chead')).indexOf('回复') < 0,
    textOf(directRow && directRow.querySelector('.zqr-chead')));
  ok('首屏预览了两条子回复', previewReplies.length === 2, previewReplies.length);
  const secondRoot = rootRows[1];
  ok('无标识的根评论不渲染置顶 / 作者 / 热评',
    textOf(secondRoot && secondRoot.querySelector('.zqr-chead')).indexOf('作者') < 0 &&
    textOf(secondRoot && secondRoot.querySelector('.zqr-chead')).indexOf('置顶') < 0 &&
    textOf(secondRoot && secondRoot.querySelector('.zqr-cmeta')).indexOf('热评') < 0,
    textOf(secondRoot && secondRoot.querySelector('.zqr-chead')));
  ok('无标识的根评论仍显示 IP 属地',
    textOf(secondRoot && secondRoot.querySelector('.zqr-cmeta')).indexOf('湖南') >= 0,
    textOf(secondRoot && secondRoot.querySelector('.zqr-cmeta')));

  // 4.5.2) 兜底映射与边界：is_author_top / is_hot、根评论不标回复对象、缺 reply id 的楼中楼
  const badgeRoot = rootRows[2];
  const badgeHead = badgeRoot && badgeRoot.querySelector('.zqr-chead');
  const badgeMeta = badgeRoot && badgeRoot.querySelector('.zqr-cmeta');
  ok('is_author_top / is_hot 兜底映射出生效（置顶 + 热评）',
    textOf(badgeHead).indexOf('置顶') >= 0 && textOf(badgeMeta).indexOf('热评') >= 0,
    textOf(badgeHead) + ' | ' + textOf(badgeMeta));
  ok('根评论不渲染回复对象（depth=0 防御）',
    textOf(badgeHead).indexOf('回复') < 0, textOf(badgeHead));
  const noIdReply = findComment(badgeRoot, 41);
  ok('两个 reply id 都缺但 reply_to_author 有名字时仍标出对象',
    textOf(noIdReply && noIdReply.querySelector('.zqr-chead')).indexOf('回复 庚') >= 0,
    textOf(noIdReply && noIdReply.querySelector('.zqr-chead')));

  const foot1 = box1 && box1.querySelector('[data-zqr-foot]');
  ok('显示评论总数 42', foot1 && /42/.test(foot1.textContent), foot1 && foot1.textContent);
  const moreC = box1 && Array.from(box1.querySelectorAll('button')).find((b) => b.textContent === '加载更多评论');
  ok('有「加载更多评论」', !!moreC);
  if (moreC) {
    moreC.click();
    await wait(50);
    const cUrl2 = E.calls.filter((u) => u.indexOf('comment_v5') >= 0).slice(-1)[0];
    ok('翻页用的是 paging.next 里的不透明游标',
      /offset=5_11382015520_0/.test(cUrl2), cUrl2);
  }

  // 4.6) 子回复：查看全部 N 条回复 -> child_comment
  const replyBtn = Array.from(box1.querySelectorAll('button')).find((b) => /^查看全部/.test(b.textContent));
  ok('有「查看全部 3 条回复」按钮', !!replyBtn, Array.from(box1.querySelectorAll('button')).map((b) => b.textContent));
  if (replyBtn) {
    replyBtn.click();
    await wait(50);
    const childUrl = E.calls.filter((u) => u.indexOf('child_comment') >= 0).slice(-1)[0];
    ok('子回复走 /comment_v5/comment/<id>/child_comment',
      !!childUrl && /\/comment_v5\/comment\/1\/child_comment/.test(childUrl), childUrl);
    ok('子回复带 order_by=ts', /order_by=ts/.test(childUrl), childUrl);
    ok('首屏 offset 为空', /offset=$/.test(childUrl), childUrl);
    const holder = card1.querySelector('.zqr-children');
    ok('回覆容器被整段替换为 2 条', holder && holder.children.length === 2, holder && holder.children.length);
    const loadedRows = holder ? Array.from(holder.querySelectorAll('.zqr-comment')) : [];
    const rowA = findComment(holder, 111);
    const headA = rowA && rowA.querySelector('.zqr-chead');
    ok('分页加载的子回复同样有「作者」与回复对象',
      textOf(headA).indexOf('作者') >= 0 && textOf(headA).indexOf('回复 甲') >= 0, textOf(headA));
    const metaA = rowA && rowA.querySelector('.zqr-cmeta');
    ok('分页加载的子回复 meta 有热评、不渲染 IP 属地',
      textOf(metaA).indexOf('热评') >= 0 && textOf(metaA).indexOf('四川') < 0, textOf(metaA));
    const rowB = findComment(holder, 112);
    ok('分页里回复根评论的子回复不显示回复对象',
      textOf(rowB && rowB.querySelector('.zqr-chead')).indexOf('回复') < 0,
      textOf(rowB && rowB.querySelector('.zqr-chead')));
    ok('分页后仍只有两条子回复', loadedRows.length === 2, loadedRows.length);
    ok('到底后按钮消失',
      !Array.from(box1.querySelectorAll('button')).some((b) => /^查看全部|加载更多回复/.test(b.textContent)),
      Array.from(box1.querySelectorAll('button')).map((b) => b.textContent));
  }

  // 4.7) 旧接口兜底：字段缺失时静默省略标识，不影响渲染
  const E16 = makeEnv({ contentMode: 'official', commentMode: 'legacy' });
  await E16.api.jumpTo(1);
  const card16 = E16.document.getElementById('zqr-body').querySelectorAll('[data-zqr-index]')[0];
  const acts16 = card16.children.filter((c) => c.className === 'zqr-actions')[0];
  acts16.children.find((c) => /^评论/.test(c.textContent)).click();
  await wait(80);
  ok('comment_v5 403 时退回旧接口',
    E16.calls.some((u) => u.indexOf('/api/v4/answers/900000/comments') >= 0),
    E16.calls.filter((u) => u.indexOf('comment') >= 0));
  const box16 = card16.querySelector('[data-zqr-cbox]');
  const legacyRow = findComment(box16, 21);
  ok('旧接口评论无标识也不报错',
    !!legacyRow && box16.querySelectorAll('.zqr-ctag').length === 0,
    legacyRow && textOf(legacyRow.querySelector('.zqr-chead')));
  ok('旧接口评论仍显示作者与赞数',
    !!legacyRow && textOf(legacyRow.querySelector('.zqr-chead')).indexOf('旧甲') >= 0 &&
    textOf(legacyRow.querySelector('.zqr-cmeta')).indexOf('7 赞') >= 0,
    legacyRow && textOf(legacyRow.querySelector('.zqr-cmeta')));

  // 5) 展开全文：按需拉单条回答
  const moreBtn = actions2.children.find((c) => c.textContent === '展开全文');
  moreBtn.click();
  await wait(50);
  ok('展开后请求 /answers/<id>', E2.calls.some((u) => /\/api\/v4\/answers\/900000\?include=/.test(u)), E2.calls.slice(-2));
  ok('展开后正文被替换', String(content2.innerHTML).indexOf('展开后的全文') >= 0, content2.innerHTML);

  // 6) 跳转到第 281 条：cursor 链要发 3 次
  const before = E.calls.length;
  await E.api.jumpTo(281);
  ok('跳转不删前面的卡片（base=0，全留着）', E.api.state.base === 0, E.api.state);
  ok('前面已经载入的卡片都还在', E.api.state.loaded >= 300, E.api.state.loaded);
  const bodyJ = E.document.getElementById('zqr-body');
  ok('目标卡片仍在 DOM 里',
    Array.from(bodyJ.querySelectorAll('[data-zqr-index]')).some((c) => c.getAttribute('data-zqr-index') === '280'));
  ok('savedIndex 指向 280', E.api.state.savedIndex === 280, E.api.state.savedIndex);
  ok('面板真的滚到了第 281 条',
    E.document.getElementById('zqr-body').scrollTop === 280 * 100,
    E.document.getElementById('zqr-body').scrollTop);

  // 7) 工具條三個 limit
  const bar = E.document.getElementById('zqr-bar');
  const inputs = Array.from(bar.querySelectorAll('input'));
  ok('工具条有 3 个 limit 输入（答案/评论/回复）', inputs.length === 3, inputs.length);
  ok('默认值 100 / 20 / 20',
    inputs[0].value === '100' && inputs[1].value === '20' && inputs[2].value === '20',
    inputs.map((i) => i.value));
  inputs[0].value = '50';
  inputs[0]._ev.change();
  await E.api.loadNext();
  const lastUrl = new URL(E.calls[E.calls.length - 1], 'https://www.zhihu.com');
  ok('改「答案」为 50 后下一批请求 limit=50', lastUrl.searchParams.get('limit') === '50', lastUrl.searchParams.get('limit'));
  const stored = JSON.parse(E.localStorage.store['zhihu-question-reader:limits'] || '{}');
  ok('limit 已持久化', stored.answer === 50, stored);

  // 8) is_end=true 但還帶 next：不能再顯示「加载更多评论」
  const E3 = makeEnv({ contentMode: 'official', commentMode: 'endButNext' });
  await E3.api.jumpTo(1);
  const body3 = E3.document.getElementById('zqr-body');
  const card3 = body3.querySelectorAll('[data-zqr-index]')[0];
  const acts3 = card3.children.filter((c) => c.className === 'zqr-actions')[0];
  acts3.children.find((c) => /^评论/.test(c.textContent)).click();
  await wait(80);
  const box3 = card3.querySelector('[data-zqr-cbox]');
  const more3 = box3 && Array.from(box3.querySelectorAll('button')).some((b) => b.textContent === '加载更多评论');
  ok('is_end=true 时不再显示「加载更多评论」', !more3, box3 && Array.from(box3.querySelectorAll('button')).map((b) => b.textContent));

  // 9) 已載條數 >= totals：也不再顯示
  const E4 = makeEnv({ contentMode: 'official', commentMode: 'totalsReached' });
  await E4.api.jumpTo(1);
  const card4 = E4.document.getElementById('zqr-body').querySelectorAll('[data-zqr-index]')[0];
  const acts4 = card4.children.filter((c) => c.className === 'zqr-actions')[0];
  acts4.children.find((c) => /^评论/.test(c.textContent)).click();
  await wait(80);
  const box4 = card4.querySelector('[data-zqr-cbox]');
  ok('已载满 totals 后不再显示「加载更多评论」',
    !Array.from(box4.querySelectorAll('button')).some((b) => b.textContent === '加载更多评论'),
    Array.from(box4.querySelectorAll('button')).map((b) => b.textContent));

  // 10) 子回覆 is_end=true 但帶 next：按鈕要消失
  const E5 = makeEnv({ contentMode: 'official', commentMode: 'endButNext' });
  await E5.api.jumpTo(1);
  const card5 = E5.document.getElementById('zqr-body').querySelectorAll('[data-zqr-index]')[0];
  const acts5 = card5.children.filter((c) => c.className === 'zqr-actions')[0];
  acts5.children.find((c) => /^评论/.test(c.textContent)).click();
  await wait(80);
  const body5 = card5.querySelector('[data-zqr-cbox]');
  const reply5 = Array.from(body5.querySelectorAll('button')).find((b) => /^查看全部/.test(b.textContent));
  ok('有「查看全部」按钮', !!reply5);
  if (reply5) {
    reply5.click();
    await wait(80);
    const stillThere = Array.from(body5.querySelectorAll('button')).some((b) => /^查看全部|加载更多回复/.test(b.textContent));
    ok('子回覆 is_end=true 后按钮消失', !stillThere, Array.from(body5.querySelectorAll('button')).map((b) => b.textContent));
  }

  // 11) 位置按回答 id 校正（存檔 index 偏了也能落回同一條）
  const E6 = makeEnv({
    contentMode: 'official',
    preset: {
      'zhihu-question-reader:263824222': JSON.stringify({ index: 100, id: '900003', order: 'default', ts: Date.now() }),
    },
  });
  await E6.api.openPanel();
  ok('按 id 校正：savedIndex=3 而不是 100', E6.api.state.savedIndex === 3, E6.api.state);

  // 12) 越界跳转：夹到最后一条，不清空面板
  const E7 = makeEnv({ contentMode: 'official' });
  const okClamp = await E7.api.jumpTo(99999);
  ok('越界跳转返回 true 且不崩', okClamp === true);
  ok('越界跳转后全部保留（base=0）', E7.api.state.base === 0, E7.api.state);
  ok('没有裁剪已载内容', E7.api.state.loaded === 5128, E7.api.state.loaded);
  ok('savedIndex 指向最后一条', E7.api.state.savedIndex === 5127, E7.api.state.savedIndex);

  // 13) 背景滾動鎖
  const E8 = makeEnv({ contentMode: 'official' });
  await E8.api.jumpTo(1);
  ok('打开面板后 body 锁定 overflow:hidden', E8.document.body.style.overflow === 'hidden', E8.document.body.style.overflow);
  ok('html 也被锁定', E8.document.documentElement.style.overflow === 'hidden', E8.document.documentElement.style.overflow);
  E8.api.closePanel();
  ok('关闭后 body 恢复', E8.document.body.style.overflow === '', E8.document.body.style.overflow);
  ok('关闭后 html 恢复', E8.document.documentElement.style.overflow === '', E8.document.documentElement.style.overflow);

  // 14) 跳到已載入範圍：一次請求都不發
  const beforeJump = E.calls.length;
  await E.api.jumpTo(100);
  ok('跳到已載範圍不發請求', E.calls.length === beforeJump, E.calls.length - beforeJump);
  ok('savedIndex=99', E.api.state.savedIndex === 99, E.api.state.savedIndex);

  // 15) 跳轉遮罩 + 可取消
  const E9 = makeEnv({ contentMode: 'official' });
  const jumpPromise = E9.api.jumpTo(5000);
  E9.api.cancelJump();
  await jumpPromise;
  ok('取消後沒有載滿 5128 條', E9.api.state.loaded < 5128, E9.api.state.loaded);
  ok('取消後遮罩已隱藏',
    (E9.document.getElementById('zqr-mask') || { style: {} }).style.display === 'none',
    (E9.document.getElementById('zqr-mask') || { style: {} }).style.display);

  // 16) #reader=N 这类显式位置优先于存档
  const E10 = makeEnv({
    contentMode: 'official',
    preset: {
      'zhihu-question-reader:263824222': JSON.stringify({ index: 10, id: '900010', order: 'default', ts: Date.now() }),
    },
  });
  await E10.api.openPanel(320);
  ok('显式位置覆盖存档位置（320 而非 10）', E10.api.state.savedIndex === 320, E10.api.state.savedIndex);
  ok('显式位置加载到 320 条以上', E10.api.state.loaded > 320, E10.api.state.loaded);

  // 17) 关闭面板后重新打开不应空白（SPEC §12.1 回归）
  const E11 = makeEnv({ contentMode: 'official' });
  await E11.api.openPanel();
  ok('首次打开有内容', E11.api.state.loaded > 0, E11.api.state.loaded);
  E11.api.closePanel();
  ok('关闭后内存状态被重置', E11.api.state.loaded === 0, E11.api.state);
  await E11.api.openPanel();
  ok('重新打开后重新加载了内容', E11.api.state.loaded > 0, E11.api.state);
  const body11 = E11.document.getElementById('zqr-body');
  ok('重新打开后面板里有卡片',
    !!body11 && body11.querySelectorAll('[data-zqr-index]').length > 0,
    body11 && body11.querySelectorAll('[data-zqr-index]').length);

  // 18) 關閉時有在途加載：重開應自動重新拉取，不被殘留的 loading 卡住（SPEC §12.1 競態回歸）
  let release18;
  const gate18 = new Promise((r) => { release18 = r; });
  let gated18 = false;
  const E12 = makeEnv({
    contentMode: 'official',
    fetchInterceptor: (base) => async (url) => {
      const p = base(url);
      if (!gated18) { gated18 = true; await gate18; }   // 只掛住第一個請求（首屏探測）
      return p;
    },
  });
  const pending18 = E12.api.openPanel();   // 首屏加載掛在半途（刻意不 await）
  await wait(10);
  ok('首屏请求已发出且被挂住', E12.calls.length === 1, E12.calls.length);
  E12.api.closePanel();                    // 在途時關閉
  release18();                             // 放行舊請求，並立刻重開（不等舊鏈收尾）
  await E12.api.openPanel();
  await wait(20);                          // 讓舊 abort 路徑與新首屏加載都走完
  ok('重开后自动重新加载（loading 锁已释放）', E12.api.state.loaded === 100, E12.api.state);
  const body12 = E12.document.getElementById('zqr-body');
  ok('重开后面板里有卡片',
    !!body12 && body12.querySelectorAll('[data-zqr-index]').length > 0,
    body12 && body12.querySelectorAll('[data-zqr-index]').length);
  ok('重开后有发出新的请求', E12.calls.length >= 3, E12.calls.length);
  void pending18;

  // 19) 關閉時有在途跳轉：舊 jumpTo 的收尾與 finally 不得蓋掉新面板的遮罩與狀態文案（SPEC §12.1 競態回歸）
  let release19a, release19b;
  const gate19a = new Promise((r) => { release19a = r; });
  const gate19b = new Promise((r) => { release19b = r; });
  let gated19 = 0;
  const E13 = makeEnv({
    contentMode: 'official',
    fetchInterceptor: (base) => async (url) => {
      const p = base(url);                                    // 先記錄請求，再決定是否掛住
      if (gated19 === 0) { gated19 = 1; await gate19a; }      // 掛住舊面板的在途請求
      else if (gated19 === 1) { gated19 = 2; await gate19b; } // 掛住新面板的首屏請求
      return p;
    },
  });
  const pending19a = E13.api.openPanel();  // 舊面板首屏掛在半途（刻意不 await）
  await wait(10);
  ok('舊面板首屏請求已掛住', E13.calls.length === 1, E13.calls.length);
  E13.api.closePanel();                    // 在途時關閉
  const pending19b = E13.api.openPanel();  // 重開：新面板首屏同樣掛住（不 await，避免死鎖）
  await wait(10);
  ok('重開後新面板首屏請求已掛住', E13.calls.length === 2, E13.calls.length);
  ok('重開後緩衝仍為空（未被舊任務污染）', E13.api.state.loaded === 0, E13.api.state.loaded);
  release19a();                            // 放行舊任務，讓它走到收尾與 finally
  await wait(30);
  const mask19 = E13.document.getElementById('zqr-mask');
  ok('舊任務收尾後新面板遮罩仍在（舊 finally 不得 hideMask）',
    !!mask19 && mask19.style.display !== 'none', mask19 && mask19.style.display);
  const status19 = E13.document.getElementById('zqr-status');
  ok('舊任務收尾不得給新面板寫「没有加载到内容」',
    !!status19 && status19.textContent !== '没有加载到内容，稍后重试', status19 && status19.textContent);
  // 鎖守衛（SPEC §12.1）：舊 finally 跳過復位後，jumping 仍歸新首屏任務，第二次跳轉應被立即拒絕
  const lock19 = await E13.api.jumpTo(5);
  ok('jumping 鎖仍由新首屏持有：jumpTo(5) 立即被拒', lock19 === false, lock19);
  const status19b = E13.document.getElementById('zqr-status');
  ok('jumpTo(5) 不得污染新面板狀態文案（仍為「加载中…」）',
    !!status19b && status19b.textContent === '加载中…', status19b && status19b.textContent);
  const mask19b = E13.document.getElementById('zqr-mask');
  ok('jumpTo(5) 不得藏掉新面板遮罩',
    !!mask19b && mask19b.style.display !== 'none', mask19b && mask19b.style.display);
  release19b();                            // 放行新面板，確認最終狀態乾淨
  await pending19b;
  await wait(20);
  ok('放行後新面板正常載入 100 條', E13.api.state.loaded === 100, E13.api.state.loaded);
  ok('新面板 savedIndex 仍為 0', E13.api.state.savedIndex === 0, E13.api.state.savedIndex);
  void pending19a;

  // 20) 關閉時在途跳轉、重開載滿後才放行：舊收尾不得改寫新面板的 savedIndex / 捲動位置（SPEC §12.1 競態回歸）
  let release20;
  const gate20 = new Promise((r) => { release20 = r; });
  let gated20 = false;
  const E14 = makeEnv({
    contentMode: 'official',
    fetchInterceptor: (base) => async (url) => {
      const p = base(url);
      if (!gated20) { gated20 = true; await gate20; }        // 只掛住第一個請求（舊面板的在途跳轉）
      return p;
    },
  });
  const pending20 = E14.api.jumpTo(151);   // want=150：若收尾失控，savedIndex 會被寫成 min(150, 99)=99
  await wait(10);
  ok('在途跳轉請求已掛住', E14.calls.length === 1, E14.calls.length);
  E14.api.closePanel();                    // 跳轉在途時關閉
  await E14.api.openPanel();               // 重開：新面板不受攔截，自己載滿
  await wait(20);
  ok('重開後新面板已載入 100 條', E14.api.state.loaded === 100, E14.api.state.loaded);
  release20();                             // 新面板載滿後才放行舊任務
  await pending20;
  await wait(20);
  ok('舊收尾不得改寫 savedIndex（應保持 0）', E14.api.state.savedIndex === 0, E14.api.state.savedIndex);
  ok('舊收尾不得改寫捲動位置（應保持 0）',
    E14.document.getElementById('zqr-body').scrollTop === 0, E14.document.getElementById('zqr-body').scrollTop);
  ok('新面板內容保持 100 條', E14.api.state.loaded === 100, E14.api.state.loaded);
  void pending20;

  // 21) 舊任務的 include 降級遊走與失敗收尾不得越代：不得改寫 state.variant、不得再發請求、
  //     不得把「加载失败」寫進新面板（SPEC §12.1 競態回歸）
  let release21;
  const gate21 = new Promise((r) => { release21 = r; });
  let n21 = 0;
  const E15 = makeEnv({
    contentMode: 'official',
    fetchInterceptor: (base) => async (url) => {
      n21 += 1;
      const p = base(url);                                       // 先記錄請求
      if (n21 === 1) { await gate21; return p; }                 // #1 舊面板首請求：掛住，放行後回無正文（觸發降級）
      if (n21 === 4 || n21 === 5) throw new Error('force fail'); // 舊任務續走的請求一律失敗（僅未修復時會發出）
      return p;                                                  // #2/#3 新面板 v0→v1 正常載滿
    },
  });
  const pending21 = E15.api.jumpTo(151);   // 舊面板在途跳轉，掛在 variant 0 的請求上
  await wait(10);
  ok('舊面板在途跳轉請求已掛住', E15.calls.length === 1, E15.calls.length);
  E15.api.closePanel();                    // 跳轉在途時關閉
  await E15.api.openPanel();               // 重開：新面板自己走 v0→v1 載滿
  await wait(20);
  ok('重開後新面板已載入 100 條', E15.api.state.loaded === 100, E15.api.state.loaded);
  ok('重開後 variant = 1（新面板自己的降級結果）', E15.api.state.variant === 1, E15.api.state.variant);
  release21();                             // 新面板載滿後才放行舊任務
  await pending21;
  await wait(20);
  ok('舊任務不得續走變體（不得再發請求）', E15.calls.length === 3, E15.calls.length);
  ok('舊任務不得改寫 state.variant（不得遊走到 2）', E15.api.state.variant === 1, E15.api.state.variant);
  const status21 = E15.document.getElementById('zqr-status');
  ok('舊任務失敗收尾不得給新面板寫「加载失败」',
    !status21 || status21.textContent.indexOf('加载失败') < 0, status21 && status21.textContent);
  ok('新面板內容保持 100 條', E15.api.state.loaded === 100, E15.api.state.loaded);
  void pending21;

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
