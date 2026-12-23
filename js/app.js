/* ============================================================
   知微 · 数学学习助手  —  交互层
   参考「序时」的本地优先与轻量 PWA 理念；密钥只在本地服务端。
   ============================================================ */
(function () {
  'use strict';

  const I = window.I;
  const Store = window.ZWStore;
  const MD = window.ZWMarkdown;
  const APP_VERSION = '2.2.0';
  const esc = (v) => MD.escapeHtml(v);
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  let D = Store.makeDefaultState();
  const state = {
    page: 'chat',
    backend: null,
    backendError: '',
    upstreamStatus: null,
    historyQuery: '',
    notesFilter: 'all',
    notesQuery: '',
    symbolsOpen: false,
    autoScroll: true,
    settingsBusy: false,
    modal: null,
    lightbox: null,
    imageCtxCache: new Map(),
    uploadedIds: new Set(),
    uploadIdCache: new Map(),
    threadLimits: new Map(),
    preserveScroll: null,
    reviewSession: null,
    aiAnalysis: {},
  };

  let activeStream = null;
  const runningJobs = new Map(); // jobId -> stream（电脑端后台思考任务）
  const jobByConv = new Map();   // convId -> stream
  const resumeInFlight = new Set();
  const summaryInFlight = new Set();
  const PENDING_JOBS_KEY = 'zhiwei.pending.jobs.v1';
  // 轻量恢复索引：即使整库 IndexedDB 写盘很慢/失败，jobId 也能同步存进 localStorage，刷新后仍可接续
  function readPendingJobs() {
    try { const o = JSON.parse(localStorage.getItem(PENDING_JOBS_KEY) || '{}'); return o && typeof o === 'object' && !Array.isArray(o) ? o : {}; } catch (e) { return {}; }
  }
  function rememberPendingJob(jobId, convId, msgId) {
    try { const o = readPendingJobs(); o[jobId] = { convId, msgId, at: Date.now() }; localStorage.setItem(PENDING_JOBS_KEY, JSON.stringify(o)); } catch (e) { /* ignore */ }
  }
  function forgetPendingJob(jobId) {
    try { const o = readPendingJobs(); if (o[jobId]) { delete o[jobId]; localStorage.setItem(PENDING_JOBS_KEY, JSON.stringify(o)); } } catch (e) { /* ignore */ }
  }
  function restorePendingJobRefs(stateObj) {
    const o = readPendingJobs();
    let changed = false;
    for (const [jobId, e] of Object.entries(o)) {
      if (!e || Date.now() - Number(e.at || 0) > 7 * 24 * 3600 * 1000) { delete o[jobId]; continue; }
      const conv = (stateObj.conversations || []).find((c) => c.id === e.convId);
      if (!conv) { delete o[jobId]; continue; }
      const msgs = conv.messages || (conv.messages = []);
      let msg = msgs.find((m) => m.id === e.msgId);
      if (!msg) {
        msg = { id: String(e.msgId || uid('msg')), role: 'assistant', content: '', createdAt: Number(e.at) || Date.now(), model: 'gpt-6.3-astra', jobId };
        msgs.push(msg);
        changed = true;
      } else if (msg.role === 'assistant' && !msg.error && !msg.jobId) {
        msg.jobId = jobId;
        changed = true;
      }
    }
    try { localStorage.setItem(PENDING_JOBS_KEY, JSON.stringify(o)); } catch (e) { /* ignore */ }
    return changed;
  }
  const drafts = new Map();
  let saveTimer = null;
  let toastTimer = null;
  const mediaDark = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

  const STARTERS = {
    solve: [
      { tag: '高等数学 · 极限', title: '等价无穷小别用错', preview: '求 tan x − sin x 除以 x³ 在 0 处的极限，说明每一步用了什么等价无穷小。', prompt: String.raw`求极限 $\lim\limits_{x\to 0}\frac{\tan x-\sin x}{x^3}$，并说明每一步用了什么等价无穷小。` },
      { tag: '线性代数 · 特征值', title: '对称矩阵的对角化', preview: '求二阶对称矩阵的特征值与特征向量，并解释为什么可以对角化。', prompt: String.raw`设 $A=\begin{pmatrix}2&1\\1&2\end{pmatrix}$，求它的特征值与特征向量，并解释为什么可以对角化。` },
      { tag: '概率统计 · 条件概率', title: '从“至少一个”入手', preview: '已知两地各自降雨和“至少一地降雨”的概率，求同时降雨与条件概率。', prompt: '甲、乙两地降雨的概率分别为 0.6 和 0.5，已知至少一地降雨的概率为 0.8。求两地同时降雨的概率；若已知甲地降雨，求乙地也降雨的概率。' },
      { tag: '证明题 · 数列极限', title: '用 ε-N 语言写一次', preview: '用 ε-N 语言严格证明一个分式数列的极限是 2/3。', prompt: String.raw`用 $\varepsilon$-$N$ 语言证明：$\lim\limits_{n\to\infty}\frac{2n+1}{3n-2}=\frac{2}{3}$。` },
    ],
    chat: [
      { tag: '概念直觉', title: '为什么一个发散、一个收敛？', preview: '调和级数与平方倒数和：先讲直觉，再给严格一点的解释。', prompt: String.raw`为什么调和级数 $\sum 1/n$ 发散，而 $\sum 1/n^2$ 收敛？先讲讲直觉，再给严格一点的解释。` },
      { tag: '线代答疑', title: '特征向量到底在做什么', preview: '用几何直觉解释特征值与特征向量，再配一个二阶矩阵的例子。', prompt: '特征值和特征向量到底在“做什么”？能不能用几何直觉解释，再配一个二阶矩阵的例子？' },
      { tag: '学习方法', title: '看懂答案 ≠ 自己会做', preview: '分析“看答案都懂、自己做就不会”的原因，给一个今晚能开始的练法。', prompt: '我复习数学时总是“看答案都懂，自己做就不会”。帮我分析原因，并给一个可以今晚就开始的练习方法。' },
      { tag: '随手聊聊', title: '把刷题变成有反馈的练习', preview: '最近学数学有点没劲，聊聊怎样让刷题变成有反馈的练习。', prompt: '最近学数学有点没劲，陪我聊聊：怎样把“刷题”变成真正有反馈的练习？' },
    ],
  };

  const FOLLOWUPS = {
    solve: ['再讲细一点', '给我一道变式题', '只看关键步骤'],
    chat: ['举个例子', '帮我自测一下', '换个角度解释'],
  };

  const SYMBOLS = [
    ['分式', '\\frac{a}{b}'], ['根号', '\\sqrt{x}'], ['上标', 'x^{2}'], ['下标', 'x_{1}'],
    ['积分', '\\int_{a}^{b} '], ['求和', '\\sum_{i=1}^{n} '], ['极限', '\\lim_{x\\to 0} '],
    ['π', '\\pi '], ['θ', '\\theta '], ['≤', '\\le '], ['≥', '\\ge '], ['≠', '\\ne '],
    ['∞', '\\infty '], ['矩阵', '\\begin{pmatrix}a&b\\\\c&d\\end{pmatrix}'],
  ];

  /* ---------------- 小工具 ---------------- */
  function uid(prefix) { return Store.uid(prefix); }
  function getConv(id) { return D.conversations.find((c) => c.id === id) || null; }
  function getActiveConv() { return getConv(D.activeId); }
  function getDraft(convId) {
    if (!drafts.has(convId)) drafts.set(convId, { text: '', images: [] });
    return drafts.get(convId);
  }
  function getActiveDraft() { return getDraft(ensureActiveConversation().id); }
  function apiUrl(p) { return './api/' + String(p || '').replace(/^\/+/, ''); }
  function isClientMode() { return Boolean(state.backend && state.backend.name === 'client'); }
  function clientAi() { return window.ZWClientAI; }
  function clientDiag(event, data) {
    try {
      if (isClientMode()) return;
      const payload = { version: APP_VERSION, event: String(event || ''), ...(data || {}) };
      fetch(apiUrl('client-diag'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), keepalive: true }).catch(() => {});
    } catch (e) { /* diagnostics must never break UI */ }
  }
  function prettyModel(id) {
    const s = String(id || 'gpt-6.3-astra');
    return s === 'gpt-6.3-astra' ? 'GPT-6.3 Astra' : s;
  }
  function modeLabel(m) { return m === 'chat' ? '畅聊' : '讲题'; }
  function pad2(n) { return String(n).padStart(2, '0'); }
  function dayKey(ts) {
    const d = new Date(ts);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }
  function startOfDay(ts) { const d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime(); }
  function formatClock(ts) { const d = new Date(ts); return pad2(d.getHours()) + ':' + pad2(d.getMinutes()); }
  function formatShortDate(ts) { const d = new Date(ts); return (d.getMonth() + 1) + '月' + d.getDate() + '日'; }
  function formatFullDate(ts) { const d = new Date(ts); return d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + formatClock(ts); }
  function formatLatency(ms) {
    if (!Number.isFinite(Number(ms)) || ms <= 0) return '';
    return ms < 1000 ? Math.round(ms) + ' ms' : (ms / 1000).toFixed(1) + ' s';
  }
  function historyGroup(ts) {
    const diff = Math.round((startOfDay(Date.now()) - startOfDay(ts)) / 86400000);
    if (diff <= 0) return '今天';
    if (diff === 1) return '昨天';
    if (diff <= 7) return '近 7 天';
    return '更早';
  }
  function cleanTitle(text, mode, hasImages) {
    let raw = String(text || '').replace(/```[\s\S]*?```/g, ' ');
    raw = raw.replace(/\$\$[\s\S]*?\$\$/g, '…')
      .replace(/\\\[[\s\S]*?\\\]/g, '…')
      .replace(/\\\([\s\S]*?\\\)/g, '…')
      .replace(/\$[^$\n]+\$/g, '…');
    let t = raw.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/[#>*_`~]/g, ' ')
      .replace(/\\[a-zA-Z]+/g, ' ')
      .replace(/[{}^_]/g, ' ')
      .replace(/\s+/g, ' ')
      .replace(/\s+([，。；：、！？,.!?])/g, '$1')
      .replace(/…+/g, '…')
      .replace(/^[\s，。；：、,.!?]+/g, '')
      .trim();
    if (t.replace(/[\s…，。；：、,.!?！？]/g, '').length < 2) t = '';
    if (!t) t = (hasImages ? (mode === 'chat' ? '图片消息 · ' : '图片题 · ') : (mode === 'chat' ? '对话 · ' : '数学题 · ')) + formatShortDate(Date.now());
    return t.length > 28 ? t.slice(0, 28) + '…' : t;
  }
  function sourceLabel(source) {
    return { config: '本机设置', env: '环境变量', dsh: '本机 DSH 凭据', cloud: '云端密钥', browser: '本机浏览器', none: '未配置' }[source] || '未配置';
  }
  function keySourceSentence(source) {
    return {
      config: '当前使用本机保存的密钥（覆盖了环境变量 / DSH 凭据）',
      dsh: '已自动复用本机 DSH 中保存的北辰 GPT 密钥',
      env: '当前使用环境变量 BEICHEN_GPT_API_KEY',
      cloud: '云端常开版：北辰 API Key 已保存在 Cloudflare 云端加密变量中',
      browser: '纯前端模式：API Key 只保存在这台设备的浏览器 localStorage 中',
      none: '还没有可用密钥，请粘贴北辰 API Key',
    }[source] || '还没有可用密钥';
  }
  function showToast(msg, type) {
    const el = $('#toast');
    if (!el) return;
    clearTimeout(toastTimer);
    el.textContent = String(msg || '');
    el.dataset.type = type || '';
    el.classList.add('on');
    toastTimer = setTimeout(() => el.classList.remove('on'), 2800);
  }
  function persistSoon(delay) {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      Store.saveNow(D).catch((err) => showToast(err.message || '保存失败', 'error'));
    }, delay == null ? 180 : delay);
  }
  async function persistNow() {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    try { await Store.saveNow(D); return true; }
    catch (err) { showToast(err.message || '保存失败', 'error'); return false; }
  }

  /* ---------------- 主题与阅读 ---------------- */
  function resolvedTheme(pref) {
    if (pref === 'light' || pref === 'dark') return pref;
    return mediaDark && mediaDark.matches ? 'dark' : 'light';
  }
  function applyTheme(pref, opts) {
    opts = opts || {};
    const p = ['auto', 'light', 'dark'].includes(pref) ? pref : 'auto';
    if (opts.persist !== false) {
      D.settings.theme = p;
      persistSoon();
    }
    const actual = resolvedTheme(p);
    document.documentElement.dataset.theme = actual;
    try { localStorage.setItem('zhiwei.theme', p); } catch (e) { /* ignore */ }
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', actual === 'dark' ? '#0d1412' : '#f3f0e7');
    updateThemeButtons();
    updateThemeIcon();
  }
  function applyReading(level) {
    const v = ['normal', 'comfortable', 'large'].includes(level) ? level : 'normal';
    document.documentElement.dataset.reading = v;
    updatePrefButtons();
  }
  function updateThemeIcon() {
    const btn = $('#themeBtn');
    if (!btn) return;
    const dark = document.documentElement.dataset.theme === 'dark';
    btn.innerHTML = I(dark ? 'sun' : 'moon');
    btn.title = dark ? '切换到浅色' : '切换到深色';
    btn.setAttribute('aria-label', btn.title);
  }
  function updateThemeButtons() {
    $$('[data-action="set-theme"]').forEach((b) => b.classList.toggle('active', b.dataset.theme === D.settings.theme));
  }
  function updatePrefButtons() {
    updateThemeButtons();
    $$('[data-action="set-reading"]').forEach((b) => b.classList.toggle('active', b.dataset.reading === D.settings.reading));
  }
  if (mediaDark && mediaDark.addEventListener) {
    mediaDark.addEventListener('change', () => { if (D.settings.theme === 'auto') applyTheme('auto', { persist: false }); });
  }

  /* ---------------- 后端连接与模型状态 ---------------- */
  function enterClientMode() {
    state.backend = {
      ok: true, app: 'zhiwei', version: APP_VERSION, name: 'client',
      config: clientAi().publicConfig(),
      capabilities: { vision: true, streaming: true, math: true, client: true },
    };
    state.backendError = '';
  }
  async function refreshBackend() {
    const atRoot = location.pathname === '/' || location.pathname === '/index.html';
    const staticHost = location.protocol === 'file:' || /\.github\.io$/i.test(location.hostname) || !atRoot || /[?&]client=1(?:&|$)/.test(location.search);
    if (!staticHost) {
      let res = null;
      try {
        res = await fetch(apiUrl('health'), { cache: 'no-store' });
      } catch (e) {
        state.backend = null;
        state.backendError = '无法连接本地服务，请确认知微正在运行。';
        updateModelUI();
        return null;
      }
      if (res.ok) {
        try {
          const data = await res.json();
          if (data && data.app === 'zhiwei') {
            state.backend = data;
            state.backendError = '';
            updateModelUI();
            return state.backend;
          }
        } catch (e) { /* 非 JSON 响应按异常处理，不静默切换为纯前端配置 */ }
        state.backend = null;
        state.backendError = '知微服务返回了无法识别的响应，请刷新重试。';
        updateModelUI();
        return null;
      }
      if (res.status !== 404) {
        // 已经确定是服务端入口时，401/403/5xx 只代表暂时不可用/需要重新验证，绝不切换成纯前端模式
        state.backend = null;
        state.backendError = (res.status === 401 || res.status === 403) ? '需要重新验证访问码，验证后会自动恢复。' : '知微服务暂时不可用（HTTP ' + res.status + '）。';
        updateModelUI();
        return null;
      }
    }
    enterClientMode();
    updateModelUI();
    return state.backend;
  }
  function modelStatus() {
    const fallback = { model: 'gpt-6.3-astra', hasKey: false, keySource: 'none', keyHint: '' };
    const cfg = state.backend && state.backend.config ? state.backend.config : fallback;
    const name = prettyModel(cfg.model);
    const isCloud = cfg.keySource === 'cloud' || (state.backend && state.backend.name === 'cloud');
    if (!state.backend) return { dot: 'err', pill: '服务未连接', sub: '本地服务未连接', name, cfg };
    if (!cfg.hasKey) return { dot: 'warn', pill: '待配置', sub: '尚未配置 API Key', name, cfg };
    if (state.upstreamStatus && state.upstreamStatus.ok === false) {
      return { dot: 'err', pill: '连接异常', sub: '连接异常 · 点此检查', name, cfg };
    }
    if (state.upstreamStatus && state.upstreamStatus.ok === true) {
      return { dot: 'ok', pill: '已连接', sub: isCloud ? '云端常开 · 已连接' : '北辰 API · 已连接', name, cfg };
    }
    return { dot: 'ok', pill: '密钥就绪', sub: isCloud ? '云端常开 · 已就绪' : '北辰 API · 密钥已就绪', name, cfg };
  }
  function updateModelUI() {
    const st = modelStatus();
    const nameEl = $('#modelName');
    const subEl = $('#modelSub');
    const dot = $('#modelStatusDot');
    if (nameEl) nameEl.textContent = st.name;
    if (subEl) {
      subEl.textContent = st.sub;
      subEl.title = state.upstreamStatus && state.upstreamStatus.message ? state.upstreamStatus.message : '';
    }
    if (dot) dot.dataset.dot = st.dot;
    const card = $('#modelCard');
    if (card) card.dataset.dot = st.dot;
    const privacy = privacyLabels();
    const pn = $('#privacyNoteText');
    if (pn) pn.textContent = privacy.note;
  }
  function privacyLabels() {
    const b = state.backend;
    if (b && b.name === 'client') return { note: '本机保存 · 密钥只存当前浏览器', short: '密钥只存本机浏览器' };
    if (b && (b.name === 'cloud' || (b.config && b.config.keySource === 'cloud'))) return { note: '对话存在本机 · 密钥只在云端加密变量', short: '密钥在云端加密变量' };
    return { note: '本地保存 · 密钥只在电脑端', short: '密钥只在电脑端' };
  }
  function preflightError() {
    if (!state.backend) return '无法连接本地服务，请确认知微正在运行后刷新页面。';
    if (!state.backend.config.hasKey) return '还没有配置北辰 API Key，请先完成连接设置。';
    return '';
  }

  /* ---------------- 统计 ---------------- */
  function getStats() {
    const activeDays = new Set();
    let todayCount = 0;
    const today = dayKey(Date.now());
    for (const c of D.conversations) {
      for (const m of c.messages) {
        if (m.role === 'user' && (m.content || (m.images && m.images.length))) activeDays.add(dayKey(m.createdAt));
        if (m.role === 'assistant' && m.content && !m.error && dayKey(m.createdAt) === today) todayCount++;
      }
    }
    let streak = 0;
    let cursor = startOfDay(Date.now());
    if (!activeDays.has(dayKey(cursor))) cursor -= 86400000;
    while (activeDays.has(dayKey(cursor))) { streak++; cursor -= 86400000; }
    return { activeDays, todayCount, streak };
  }
  function renderWeekPulse() {
    const el = $('#weekPulse');
    if (!el) return;
    const stats = getStats();
    const now = new Date();
    const todayStart = startOfDay(now.getTime());
    const names = ['日', '一', '二', '三', '四', '五', '六'];
    let cells = '';
    for (let i = 6; i >= 0; i--) {
      const ts = todayStart - i * 86400000;
      const d = new Date(ts);
      const active = stats.activeDays.has(dayKey(ts));
      cells += '<span class="week-day' + (active ? ' on' : '') + (i === 0 ? ' today' : '') + '" title="' + (d.getMonth() + 1) + '月' + d.getDate() + '日' + (active ? ' · 已学习' : '') + '"><i></i><em>' + names[d.getDay()] + '</em></span>';
    }
    el.innerHTML = '<div class="week-head"><span>近 7 天</span><small>' + (stats.todayCount ? '今日 ' + stats.todayCount + ' 轮' : '今天还没开始') +
      (stats.streak ? ' · 连续 ' + stats.streak + ' 天' : '') + '</small></div><div class="week-days">' + cells + '</div>';
  }

  /* ---------------- 导航 / 顶栏 / 侧栏 ---------------- */
  function renderTopbar() {
    const conv = getActiveConv();
    const stats = getStats();
    const onNotes = state.page === 'notes';
    const onReview = state.page === 'review';
    const onLearning = state.page === 'learning';
    const solveBtn = $('#modeSolve');
    const chatBtn = $('#modeChat');
    if (solveBtn) solveBtn.classList.toggle('active', !onNotes && !onReview && !onLearning && conv && conv.mode === 'solve');
    if (chatBtn) chatBtn.classList.toggle('active', !onNotes && !onReview && !onLearning && conv && conv.mode === 'chat');
    const titleEl = $('#topTitle');
    const kickEl = $('#topKicker');
    if (titleEl) titleEl.textContent = onLearning ? '我的学习' : (onReview ? '闭卷再战' : (onNotes ? '错题本' : (conv && conv.messages.length ? conv.title : '新对话')));
    if (kickEl) kickEl.textContent = onLearning ? 'MEMORY · 知微如何理解你' : (onReview ? 'RECALL · 先自己想，再看答案' : (onNotes ? 'REVIEW · 错题回顾' : (conv ? modeLabel(conv.mode) + '模式 · ' + (stats.todayCount ? '今日已学 ' + stats.todayCount + ' 轮' : '随时开始') : '数学学习助手')));
    const exportBtn = $('#exportBtn');
    if (exportBtn) exportBtn.hidden = onNotes || onReview || onLearning || !conv || !conv.messages.some((m) => m.role === 'assistant' && m.content && !m.error);
    const notesBtn = $('#notesBtn');
    if (notesBtn) notesBtn.classList.toggle('active', onNotes);
    updateThemeIcon();
  }
  function renderSidebar() {
    const conv = getActiveConv();
    const onNotes = state.page === 'notes';
    const onReview = state.page === 'review';
    const onLearning = state.page === 'learning';
    const ns = $('#navSolve'), nc = $('#navChat'), nn = $('#navNotes'), nr = $('#navReview');
    if (ns) ns.classList.toggle('active', !onNotes && !onReview && !onLearning && conv && conv.mode === 'solve');
    if (nc) nc.classList.toggle('active', !onNotes && !onReview && !onLearning && conv && conv.mode === 'chat');
    if (nn) nn.classList.toggle('active', onNotes);
    if (nr) nr.classList.toggle('active', onReview);
    const nl = $('#navLearning'); if (nl) nl.classList.toggle('active', onLearning);
    const due = D.notes.filter((n) => !n.mastered).length;
    const badge = $('#notesBadge');
    if (badge) {
      badge.hidden = D.notes.length === 0;
      badge.textContent = due > 0 ? String(due) : '✓';
      badge.title = due > 0 ? '待复习 ' + due + ' 道' : '全部已掌握';
      badge.classList.toggle('all-done', due === 0 && D.notes.length > 0);
    }
    const reviewDue = dueReviewCount();
    const rbadge = $('#reviewBadge');
    if (rbadge) {
      rbadge.hidden = reviewDue === 0;
      rbadge.textContent = String(reviewDue);
      rbadge.title = '今日到期 ' + reviewDue + ' 道';
    }
    renderWeekPulse();
    updateModelUI();
    renderHistory();
  }
  function renderHistory() {
    const listEl = $('#historyList');
    const countEl = $('#historyCount');
    if (!listEl) return;
    const q = state.historyQuery.trim().toLowerCase();
    const all = D.conversations.filter((c) => c.messages.length > 0);
    const filtered = all.filter((c) => {
      if (!q) return true;
      if (c.title.toLowerCase().includes(q)) return true;
      return c.messages.some((m) => (m.content || '').toLowerCase().includes(q));
    }).sort((a, b) => (Number(b.pinned) - Number(a.pinned)) || (b.updatedAt - a.updatedAt));
    if (countEl) countEl.textContent = all.length ? (q ? filtered.length + '/' + all.length : String(all.length)) : '';
    if (!filtered.length) {
      listEl.innerHTML = '<div class="history-empty">' + I(all.length ? 'search' : 'chat') + '<p>' + (all.length ? '没有找到匹配的对话' : '还没有对话<br>从一道题开始吧') + '</p></div>';
      return;
    }
    let html = '';
    let lastGroup = '';
    for (const c of filtered) {
      const group = c.pinned ? '置顶' : historyGroup(c.updatedAt);
      if (group !== lastGroup) {
        html += '<div class="hist-group-title">' + group + '</div>';
        lastGroup = group;
      }
      const lastMsg = c.messages[c.messages.length - 1];
      let snippet = lastMsg ? (lastMsg.role === 'assistant' && lastMsg.error && !lastMsg.content ? '上次回答未完成' : MD.plainText(lastMsg.content || '')) : '';
      if (!snippet && lastMsg && lastMsg.images && lastMsg.images.length) snippet = '[图片]';
      if (jobByConv.has(c.id)) {
        const runningStream = jobByConv.get(c.id);
        snippet = runningStream && runningStream.jobId ? '⏳ 后台思考中…切换页面或开新对话不会中断'
          : (state.backend && state.backend.capabilities && state.backend.capabilities.jobs ? '⏳ 正在准备后台任务…' : '⏳ 正在生成…');
      }
      if (snippet.length > 42) snippet = snippet.slice(0, 42) + '…';
      const active = state.page === 'chat' && c.id === D.activeId;
      html += '<div class="hist-row' + (active ? ' active' : '') + (c.pinned ? ' pinned' : '') + '" data-conv-id="' + esc(c.id) + '">' +
        '<button type="button" class="hist-main" data-action="open-conv" data-id="' + esc(c.id) + '" title="' + esc(c.title) + '">' +
        '<span class="hist-mode">' + I(c.mode === 'chat' ? 'chat' : 'pen') + '</span>' +
        '<span class="hist-text"><span class="hist-title">' + esc(c.title) + '</span><span class="hist-snippet">' + esc(snippet || '空白对话') + '</span></span>' +
        '</button>' +
        '<div class="hist-actions">' +
        '<button type="button" data-action="toggle-pin" data-id="' + esc(c.id) + '" class="' + (c.pinned ? 'on' : '') + '" title="' + (c.pinned ? '取消置顶' : '置顶') + '" aria-label="' + (c.pinned ? '取消置顶' : '置顶') + '">' + I('pin') + '</button>' +
        '<button type="button" data-action="delete-conv" data-id="' + esc(c.id) + '" title="删除对话" aria-label="删除对话">' + I('trash') + '</button>' +
        '</div></div>';
    }
    listEl.innerHTML = html;
  }
  function closeSidebar() {
    document.body.classList.remove('sidebar-open');
  }
  function openSidebar() {
    document.body.classList.add('sidebar-open');
    const sb = $('#sidebar');
    if (sb && window.matchMedia('(max-width: 899px)').matches) {
      const focusable = sb.querySelector('button, input');
      if (focusable) setTimeout(() => focusable.focus(), 60);
    }
  }
  function ensureActiveConversation() {
    let conv = getConv(D.activeId);
    if (!conv) {
      conv = {
        id: uid('conv'), title: '新对话', mode: D.settings.mode === 'chat' ? 'chat' : 'solve',
        pinned: false, createdAt: Date.now(), updatedAt: Date.now(), messages: [],
      };
      D.conversations.unshift(conv);
      D.activeId = conv.id;
      persistSoon();
    }
    return conv;
  }
  function pruneOtherEmpties(keepId) {
    D.conversations = D.conversations.filter((c) => c.messages.length > 0 || c.id === keepId);
  }
  function renderAll() {
    ensureActiveConversation();
    renderTopbar();
    renderSidebar();
    renderMain();
  }
  function renderMain() {
    if (state.page === 'notes') renderNotesPage();
    else if (state.page === 'review') renderReviewPage();
    else if (state.page === 'learning') renderLearningPage();
    else renderChatPage();
  }
  function focusComposer() {
    if (!window.matchMedia('(min-width: 900px)').matches) return;
    const ta = $('#composer');
    if (ta) ta.focus();
  }
  function startNewChat(mode, opts) {
    opts = opts || {};
    closeSidebar();
    D.conversations = D.conversations.filter((c) => c.messages.length > 0);
    const m = mode === 'chat' ? 'chat' : 'solve';
    const conv = {
      id: uid('conv'), title: '新对话', mode: m, pinned: false,
      createdAt: Date.now(), updatedAt: Date.now(), messages: [],
    };
    D.conversations.unshift(conv);
    D.activeId = conv.id;
    activeStream = jobByConv.get(conv.id) || null;
    D.settings.mode = m;
    state.page = 'chat';
    state.autoScroll = true;
    state.symbolsOpen = false;
    persistSoon();
    renderAll();
    if (!opts.skipFocus) focusComposer();
  }
  function requestMode(mode) {
    const m = mode === 'chat' ? 'chat' : 'solve';
    const cur = getActiveConv();
    if (state.page === 'chat' && cur && cur.mode === m) {
      closeSidebar();
      focusComposer();
      return;
    }
    closeSidebar();
    if (state.page === 'chat' && cur && cur.messages.length === 0) {
      cur.mode = m;
      cur.updatedAt = Date.now();
      D.settings.mode = m;
      persistSoon();
      renderAll();
      focusComposer();
      return;
    }
    startNewChat(m, { skipFocus: false });
  }
  function openPage(page) {
    closeSidebar();
    state.page = ['notes', 'review', 'learning'].includes(page) ? page : 'chat';
    state.notesFilter = state.notesFilter || 'all';
    renderAll();
    const np = $('.notes-page');
    if (np) np.scrollTop = 0;
    const rp = $('.review-page');
    if (rp) rp.scrollTop = 0;
  }
  function switchConversation(id) {
    const conv = getConv(id);
    if (!conv) return;
    closeSidebar();
    D.activeId = conv.id;
    activeStream = jobByConv.get(conv.id) || null;
    D.settings.mode = conv.mode;
    state.page = 'chat';
    state.autoScroll = true;
    state.symbolsOpen = false;
    persistSoon();
    renderAll();
  }

  /* ---------------- 空状态 ---------------- */
  function renderEmptyState(conv) {
    const formula = MD.renderMarkdown(String.raw`$$\int_0^1 x^2\,dx=\frac{1}{3}$$`);
    const cards = STARTERS[conv.mode].map((s) =>
      '<button type="button" class="starter-card" data-action="use-starter" data-text="' + esc(s.prompt) + '">' +
      '<span class="starter-top"><span class="starter-tag">' + esc(s.tag) + '</span>' + I('arrowRight') + '</span>' +
      '<strong>' + esc(s.title) + '</strong>' +
      '<span class="starter-preview">' + esc(s.preview) + '</span>' +
      '</button>'
    ).join('');
    return '<div class="empty-state">' +
      '<section class="hero-card">' +
      '<div class="hero-copy">' +
      '<div class="hero-eyebrow"><span class="eyebrow-dot"></span>你的 AI 数学学习搭子 · GPT-6.3 Astra</div>' +
      '<h2>把每一步，<em>算明白。</em></h2>' +
      '<p>拍下题目，或者把文字贴进来。知微先读懂条件，再把思路、推导和验算一步一步讲清楚。</p>' +
      '<div class="hero-tags"><span>' + I('image') + '图片识题</span><span>' + I('pen') + '分步推导</span><span>' + I('bookmark') + '错题回顾</span></div>' +
      '</div>' +
      '<div class="hero-art" aria-hidden="true"><div class="hero-orbit orbit-a"></div><div class="hero-orbit orbit-b"></div><div class="hero-formula">' + formula + '</div><span class="hero-art-note">每一步，都有来处</span></div>' +
      '</section>' +
      '<div class="mode-cards">' +
      '<button type="button" class="mode-card' + (conv.mode === 'solve' ? ' active' : '') + '" data-action="set-mode" data-mode="solve">' +
      '<span class="mode-icon">' + I('pen') + '</span><span class="mode-copy"><b>讲题模式</b><span>思路 · 完整步骤 · 验算与易错点</span></span><span class="mode-check">' + (conv.mode === 'solve' ? I('check') : '') + '</span></button>' +
      '<button type="button" class="mode-card' + (conv.mode === 'chat' ? ' active' : '') + '" data-action="set-mode" data-mode="chat">' +
      '<span class="mode-icon chat">' + I('chat') + '</span><span class="mode-copy"><b>畅聊模式</b><span>概念 · 学习方法 · 像搭子一样聊</span></span><span class="mode-check">' + (conv.mode === 'chat' ? I('check') : '') + '</span></button>' +
      '</div>' +
      '<div class="starter-head"><span>' + (conv.mode === 'solve' ? '从一道题开始' : '从一个好奇的问题开始') + '</span><small>点击填入输入框，可以再修改</small></div>' +
      '<div class="starter-grid">' + cards + '</div>' +
      '</div>';
  }

  /* ---------------- 消息渲染 ---------------- */
  function renderUserMessage(m) {
    const imgs = m.images && m.images.length
      ? '<div class="msg-images count-' + Math.min(4, m.images.length) + '">' + m.images.map((img, idx) =>
        '<button type="button" class="msg-image" data-action="preview-msg-image" data-msg-id="' + esc(m.id) + '" data-index="' + idx + '" aria-label="查看图片 ' + (idx + 1) + '"><img src="' + esc(img.dataUrl) + '" alt="' + esc(img.name || '题目图片') + '" loading="lazy"></button>'
      ).join('') + '</div>'
      : '';
    const text = m.content ? '<div class="bubble-user markdown">' + MD.renderMarkdown(m.content) + '</div>' : '';
    return '<article class="msg msg-user" data-msg-id="' + esc(m.id) + '"><div class="msg-user-wrap">' + imgs + text +
      '<time class="msg-time">' + formatClock(m.createdAt) + '</time></div></article>';
  }
  function renderReasoningBox(reasoning, streaming, hasContent) {
    if (!reasoning) return '';
    return '<details class="reasoning-box"' + (streaming && !hasContent ? ' open' : '') + '><summary>' + I('bulb') +
      '<span class="r-label">' + (streaming && !hasContent ? '正在思考…' : '思考过程') + '</span><span class="r-hint">' + (streaming && !hasContent ? '' : '展开查看') + '</span></summary>' +
      '<div class="reasoning-body markdown">' + MD.renderMarkdown(reasoning) + '</div></details>';
  }
  function renderErrorCard(m, isLast, conv) {
    if (!m.error) return '';
    const settingsBtn = '<button type="button" class="btn tiny ghost" data-action="open-settings">' + I('sliders') + '检查设置</button>';
    const retryBtn = isLast ? '<button type="button" class="btn tiny primary" data-action="regenerate" data-msg-id="' + esc(m.id) + '">' + I('refresh') + '重试</button>' : '';
    const continueBtn = isLast && conv ? '<button type="button" class="btn tiny soft" data-action="continue-new" data-conv-id="' + esc(conv.id) + '" title="保留原对话不动，只带最近一道题和最近一张图开新对话继续">' + I('arrowRight') + '用新对话继续</button>' : '';
    return '<div class="error-card"><span class="error-icon">' + I('alert') + '</span><div class="error-copy"><b>这次没有答上来</b><p>' + esc(m.error) + '</p></div><div class="error-actions">' + retryBtn + continueBtn + settingsBtn + '</div></div>';
  }
  function renderFollowups(mode) {
    const items = D.settings.progressiveHints ? ['继续提示', '请给完整解答'] : (FOLLOWUPS[mode] || FOLLOWUPS.solve);
    return '<div class="followups"><span class="followup-label">' + I('spark') + '接着问</span>' + items.map((t) =>
      '<button type="button" class="followup-chip" data-action="followup" data-text="' + esc(t) + '">' + esc(t) + '</button>'
    ).join('') + '</div>';
  }
  function artifactSvgPlotFunction(a) {
    const W = 640, H = 360, P = 46;
    const xMin = Number(a.xMin), xMax = Number(a.xMax), yMin = Number(a.yMin), yMax = Number(a.yMax);
    if (![xMin, xMax, yMin, yMax].every(Number.isFinite) || !(xMax > xMin) || !(yMax > yMin)) return '';
    const sx = (x) => P + ((x - xMin) / (xMax - xMin)) * (W - 2 * P);
    const sy = (y) => H - P - ((y - yMin) / (yMax - yMin)) * (H - 2 * P);
    const pts = Array.isArray(a.points) ? a.points : [];
    let d = '', pen = false;
    for (const pt of pts) {
      if (!Array.isArray(pt) || !Number.isFinite(Number(pt[0])) || !Number.isFinite(Number(pt[1]))) { pen = false; continue; }
      const px = sx(Number(pt[0])), py = sy(Number(pt[1]));
      if (!Number.isFinite(px) || !Number.isFinite(py) || py < P - 240 || py > H - P + 240) { pen = false; continue; }
      d += (pen ? 'L' : 'M') + px.toFixed(1) + ' ' + py.toFixed(1) + ' '; pen = true;
    }
    if (!d) return '';
    let grid = '';
    for (let i = 0; i <= 4; i++) {
      const gx = P + ((W - 2 * P) * i) / 4, gy = P + ((H - 2 * P) * i) / 4;
      grid += '<line x1="' + gx.toFixed(1) + '" y1="' + P + '" x2="' + gx.toFixed(1) + '" y2="' + (H - P) + '"/><line x1="' + P + '" y1="' + gy.toFixed(1) + '" x2="' + (W - P) + '" y2="' + gy.toFixed(1) + '"/>';
    }
    const x0 = xMin <= 0 && xMax >= 0 ? sx(0) : null, y0 = yMin <= 0 && yMax >= 0 ? sy(0) : null;
    const axes = (x0 !== null ? '<line class="axis" x1="' + x0.toFixed(1) + '" y1="' + P + '" x2="' + x0.toFixed(1) + '" y2="' + (H - P) + '"/>' : '') +
      (y0 !== null ? '<line class="axis" x1="' + P + '" y1="' + y0.toFixed(1) + '" x2="' + (W - P) + '" y2="' + y0.toFixed(1) + '"/>' : '');
    const clip = 'clip_' + String(a.id || 'f').replace(/[^a-zA-Z0-9_]/g, '').slice(-20);
    const yLabels = '<text x="' + (P + 4) + '" y="' + (H - P + 14) + '">x: ' + esc(fmtNum(xMin)) + ' → ' + esc(fmtNum(xMax)) + '</text><text x="' + (P + 4) + '" y="' + (P - 10) + '">y: ' + esc(fmtNum(yMin)) + ' → ' + esc(fmtNum(yMax)) + '</text>';
    return '<svg class="artifact-svg" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="函数图像 ' + esc(a.expression || '') + '"><defs><clipPath id="' + clip + '"><rect x="' + P + '" y="' + P + '" width="' + (W - 2 * P) + '" height="' + (H - 2 * P) + '"/></clipPath></defs><g class="grid">' + grid + '</g><g class="axes">' + axes + '</g><path class="curve" clip-path="url(#' + clip + ')" d="' + d.trim() + '"/><g class="labels">' + yLabels + '</g></svg>';
  }
  function artifactSvgPlotVectors(a) {
    const vectors = (Array.isArray(a.vectors) ? a.vectors : []).filter((v) => v && Number.isFinite(Number(v.x)) && Number.isFinite(Number(v.y))).slice(0, 8);
    if (!vectors.length) return '';
    const W = 430, H = 360, P = 30, cx = W / 2, cy = H / 2;
    let R = 1; for (const v of vectors) R = Math.max(R, Math.abs(Number(v.x)), Math.abs(Number(v.y)));
    R *= 1.25;
    const sx = (x) => cx + (Number(x) / R) * (W / 2 - P), sy = (y) => cy - (Number(y) / R) * (H / 2 - P);
    const colors = ['#176b5b', '#c48536', '#b84b6b', '#3b6ea8', '#7a5bb3', '#2b8b8b', '#9b6b2f', '#4a6d3a'];
    let grid = '';
    for (let i = -2; i <= 2; i++) { const gx = cx + (i / 2) * (W / 2 - P), gy = cy + (i / 2) * (H / 2 - P); grid += '<line x1="' + gx.toFixed(1) + '" y1="' + P + '" x2="' + gx.toFixed(1) + '" y2="' + (H - P) + '"/><line x1="' + P + '" y1="' + gy.toFixed(1) + '" x2="' + (W - P) + '" y2="' + gy.toFixed(1) + '"/>'; }
    const markerId = 'arrow_' + String(a.id || 'v').replace(/[^a-zA-Z0-9_]/g, '').slice(-20);
    let span = '';
    if (a.showSpan) {
      const f = vectors.find((v) => Math.abs(Number(v.x)) + Math.abs(Number(v.y)) > 1e-12);
      if (f) { const len = Math.hypot(Number(f.x), Number(f.y)); const ex = (Number(f.x) / len) * R, ey = (Number(f.y) / len) * R; span = '<line class="span" x1="' + sx(-ex).toFixed(1) + '" y1="' + sy(-ey).toFixed(1) + '" x2="' + sx(ex).toFixed(1) + '" y2="' + sy(ey).toFixed(1) + '"/>'; }
    }
    let arrows = '', defsInner = '';
    vectors.forEach((v, i) => {
      const col = colors[i % colors.length]; const tx = sx(v.x), ty = sy(v.y); const label = String(v.label || '').trim() || ('v' + (i + 1));
      defsInner += '<marker id="' + markerId + '_' + i + '" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" fill="' + col + '"/></marker>';
      arrows += '<line x1="' + cx + '" y1="' + cy + '" x2="' + tx.toFixed(1) + '" y2="' + ty.toFixed(1) + '" stroke="' + col + '" marker-end="url(#' + markerId + '_' + i + ')"/>' +
        '<circle cx="' + tx.toFixed(1) + '" cy="' + ty.toFixed(1) + '" r="3.2" fill="' + col + '"/>' +
        '<text x="' + (tx + (tx >= cx ? 8 : -8)).toFixed(1) + '" y="' + (ty + (ty <= cy ? -8 : 16)).toFixed(1) + '" text-anchor="' + (tx >= cx ? 'start' : 'end') + '" fill="' + col + '">' + esc(label) + ' (' + esc(fmtNum(v.x)) + ', ' + esc(fmtNum(v.y)) + ')</text>';
    });
    return '<svg class="artifact-svg" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="向量示意图"><defs>' + defsInner + '</defs><g class="grid">' + grid + '</g><line class="axis" x1="' + (P - 10) + '" y1="' + cy + '" x2="' + (W - P + 10) + '" y2="' + cy + '"/><line class="axis" x1="' + cx + '" y1="' + (P - 10) + '" x2="' + cx + '" y2="' + (H - P + 10) + '"/>' + span + arrows + '</svg>';
  }
  function renderArtifacts(list) {
    if (!Array.isArray(list) || !list.length) return '';
    return list.map((a) => {
      if (!a || typeof a !== 'object') return '';
      if (a.type === 'plot_function') {
        const svg = artifactSvgPlotFunction(a); if (!svg) return '';
        return '<div class="artifact-card" data-artifact-type="plot_function"><div class="artifact-head"><span class="artifact-badge">' + I('check') + '确定性绘图</span><b>' + esc(a.title || '函数图像') + '</b></div>' + svg + '<div class="artifact-cap">由 plot_function 计算坐标并绘制；曲线表达式：<code>' + esc(a.expression || '') + '</code></div></div>';
      }
      if (a.type === 'plot_vectors') {
        const svg = artifactSvgPlotVectors(a); if (!svg) return '';
        return '<div class="artifact-card" data-artifact-type="plot_vectors"><div class="artifact-head"><span class="artifact-badge">' + I('check') + '确定性绘图</span><b>' + esc(a.title || '向量示意图') + '</b></div>' + svg + (a.showSpan ? '<div class="artifact-cap">半透明直线表示这些向量张成的 span（线性组合的所有可能方向）。</div>' : '') + '</div>';
      }
      return '';
    }).join('');
  }
  function fmtNum(v) { const n = Number(v); if (!Number.isFinite(n)) return ''; return String(Math.round(n * 1000) / 1000); }
  function renderAssistantMessage(conv, m, isLast, streaming) {
    const hasContent = Boolean(m.content);
    const saved = D.notes.some((n) => n.sourceMsgId === m.id);
    const body = hasContent ? MD.renderMarkdown(m.content) : '';
    const reasoningHtml = renderReasoningBox(m.reasoning || '', streaming, hasContent);
    let foot = '';
    if (streaming) {
      foot = '<div class="assistant-foot streaming-foot"><span class="stream-status"><i></i>' + esc(m.statusText || (conv.mode === 'solve' ? '正在理清思路，推导中' : '正在组织回答')) + '</span></div>';
    } else if (hasContent) {
      const metaParts = [prettyModel(m.model || (state.backend && state.backend.config.model) || 'gpt-6.3-astra')];
      if (m.latencyMs) metaParts.push(formatLatency(m.latencyMs));
      if (m.usage && m.usage.total_tokens) metaParts.push(Number(m.usage.total_tokens).toLocaleString('zh-CN') + ' tokens');
      metaParts.push(formatClock(m.createdAt));
      const retry = isLast && !m.error ? '<button type="button" data-action="regenerate" data-msg-id="' + esc(m.id) + '" title="重新生成回答">' + I('refresh') + '<span>重试</span></button>' : '';
      foot = '<div class="assistant-foot"><span class="assistant-meta">' + esc(metaParts.join(' · ')) + '</span><div class="msg-actions">' +
        '<button type="button" data-action="copy-msg" data-msg-id="' + esc(m.id) + '" title="复制回答">' + I('copy') + '<span>复制</span></button>' +
        '<button type="button" data-action="save-note" data-msg-id="' + esc(m.id) + '" class="' + (saved ? 'saved' : '') + '" title="' + (saved ? '移出错题本' : '收入错题本') + '">' + I('bookmark') + '<span>' + (saved ? '已收藏' : '错题本') + '</span></button>' +
        retry + '</div></div>';
      if (m.finishReason === 'length') foot += '<div class="msg-note">' + I('info') + '达到模型自身的输出长度限制，回答可能还没写完；可以发送「继续」让它接着写。</div>';
      if (m.finishReason === 'incomplete') foot += '<div class="msg-note">' + I('info') + '回答传输提前结束，已保留收到的部分，内容可能不完整。</div>';
      if (m.stopped) foot += '<div class="msg-note">' + I('info') + '已停止生成，保留当前内容。</div>';
      if (isLast && !m.error && !m.stopped) foot += renderFollowups(conv.mode);
    } else if (!m.error && !streaming) {
      foot = '<div class="assistant-foot"><span class="assistant-meta">' + formatClock(m.createdAt) + '</span></div>';
    }
    return '<article class="msg msg-assistant' + (streaming ? ' streaming' : '') + '" data-msg-id="' + esc(m.id) + '">' +
      '<div class="assistant-avatar" aria-hidden="true"><img src="./icons/favicon.svg" alt=""></div>' +
      '<div class="assistant-main">' +
      '<div class="assistant-head"><span class="assistant-name">知微</span><span class="assistant-tag">' + (conv.mode === 'solve' ? '讲题' : '畅聊') + '</span></div>' +
      '<div class="reasoning-slot">' + reasoningHtml + '</div>' +
      '<div class="md-body markdown' + (!hasContent ? ' is-pending' : '') + '">' + (hasContent ? body : (streaming && !m.reasoning ? '<div class="typing-indicator"><span></span><span></span><span></span><em>' + (conv.mode === 'solve' ? '正在读题、理清思路' : '知微正在想') + '</em></div>' : '')) + '</div>' +
      '<div class="artifact-slot">' + renderArtifacts(m.artifacts) + '</div>' +
      '<div class="msg-error-slot">' + (m.error ? renderErrorCard(m, isLast, conv) : '') + '</div>' +
      '<div class="assistant-foot-slot">' + foot + '</div>' +
      '</div></article>';
  }
  function renderThread(conv) {
    const total = conv.messages.length;
    const lastIdx = total - 1;
    const INITIAL = 8, STEP = 8;
    let limit = state.threadLimits.get(conv.id) || INITIAL;
    if (activeStream) limit = Math.max(limit, INITIAL);
    const start = Math.max(0, total - limit);
    let html = '';
    if (start > 0) {
      const more = Math.min(STEP, start);
      html += '<div class="thread-more"><button type="button" class="btn tiny ghost" data-action="load-earlier" data-conv-id="' + esc(conv.id) + '">' + I('chevronDown') + '显示更早的 ' + more + ' 条消息</button><span>为保持流畅，只先显示最近 ' + (total - start) + ' 条；共 ' + total + ' 条，完整原文保存在本地。发给模型的工作上下文见下方「上下文」。</span></div>';
    }
    html += conv.messages.slice(start).map((m, offset) => {
      const idx = start + offset;
      if (m.role === 'user') return renderUserMessage(m);
      const streaming = Boolean(activeStream && activeStream.msgId === m.id);
      return renderAssistantMessage(conv, m, idx === lastIdx, streaming);
    }).join('');
    return '<div class="thread">' + html + '</div><div class="thread-tail" aria-hidden="true"></div>';
  }

  /* ---------------- 输入区 ---------------- */
  function pendingImagesHtml(draft) {
    if (!draft.images.length) return '';
    return draft.images.map((img) => {
      if (img.loading) {
        return '<div class="pending-thumb loading" title="正在处理图片"><span class="mini-spinner"></span><button type="button" class="thumb-remove" data-action="remove-draft-image" data-img-id="' + esc(img.id) + '" aria-label="取消这张图片">' + I('x') + '</button></div>';
      }
      return '<div class="pending-thumb"><button type="button" class="thumb-preview" data-action="preview-draft-image" data-img-id="' + esc(img.id) + '" aria-label="查看图片"><img src="' + esc(img.dataUrl) + '" alt="' + esc(img.name || '图片') + '"></button><button type="button" class="thumb-remove" data-action="remove-draft-image" data-img-id="' + esc(img.id) + '" aria-label="移除图片">' + I('x') + '</button></div>';
    }).join('');
  }
  function symbolPaletteHtml() {
    return SYMBOLS.map((s) => '<button type="button" class="symbol-chip" data-action="insert-symbol" data-insert="' + esc(s[1]) + '" title="' + esc(s[1]) + '">' + esc(s[0]) + '</button>').join('');
  }
  function renderComposer(conv, draft) {
    const hasLoading = draft.images.some((i) => i.loading);
    const canSend = !activeStream && !hasLoading && (draft.text.trim().length > 0 || draft.images.some((i) => !i.loading));
    const btnAction = activeStream ? 'stop' : 'send';
    const btnIcon = activeStream ? I('stop') : I('arrowUp');
    const btnDisabled = activeStream ? '' : (canSend ? '' : ' disabled');
    const placeholder = conv.mode === 'solve'
      ? '输入或粘贴数学题，也可以直接添加题目图片…'
      : '想聊什么？学习困惑、概念问题，或者随便聊聊…';
    return '<div class="composer-shell" id="composerShell">' +
      '<div class="pending-images" id="pendingImages"' + (draft.images.length ? '' : ' hidden') + '>' + pendingImagesHtml(draft) + '</div>' +
      '<textarea id="composer" rows="1" placeholder="' + esc(placeholder) + '" aria-label="输入消息" spellcheck="false">' + esc(draft.text) + '</textarea>' +
      '<div class="composer-tools">' +
      '<div class="composer-left">' +
      '<button type="button" class="tool-btn" data-action="attach-image" title="添加题目图片（最多 4 张）">' + I('image') + '<span>图片</span></button>' +
      '<button type="button" class="tool-btn" id="symbolToggle" data-action="toggle-symbols" aria-expanded="' + (state.symbolsOpen ? 'true' : 'false') + '">' + I('calculator') + '<span>数学符号</span></button>' +
      '</div>' +
      '<div class="composer-right">' +
      '<span class="composer-hint"><kbd>Enter</kbd> 发送 <span class="dot-sep">·</span> <kbd>Shift</kbd>+<kbd>Enter</kbd> 换行</span>' +
      '<button type="button" class="send-btn' + (activeStream ? ' is-stop' : '') + '" id="sendBtn" data-action="' + btnAction + '" aria-label="' + (activeStream ? '停止生成' : '发送') + '" title="' + (activeStream ? '停止生成' : (hasLoading ? '图片处理中…' : '发送')) + '"' + btnDisabled + '>' + btnIcon + '</button>' +
      '</div></div>' +
      '<div class="symbol-palette" id="symbolPalette"' + (state.symbolsOpen ? '' : ' hidden') + '><span class="symbol-tip">点一下插入 LaTeX：</span>' + symbolPaletteHtml() + '</div>' +
      '</div>' +
      '<div class="composer-foot"><span>' + (activeStream ? '正在生成，可随时停止' : '回答由 AI 生成，重要结论请自行验算') + '</span><span class="composer-meta"><button type="button" class="hint-toggle' + (D.settings.progressiveHints ? ' on' : '') + '" data-action="toggle-progressive-hints" title="渐进提示：先只给下一步方向，不直接给完整解答">' + I('bulb') + '渐进提示 · ' + (D.settings.progressiveHints ? '开' : '关') + '</button>' + contextChipHtml(conv) + '<span class="composer-secure">' + I('lock') + privacyLabels().short + '</span></span></div>';
  }
  function autosize(ta) {
    if (!ta) return;
    ta.style.height = 'auto';
    const max = 200;
    const h = Math.min(max, Math.max(46, ta.scrollHeight));
    ta.style.height = h + 'px';
    ta.style.overflowY = ta.scrollHeight > max ? 'auto' : 'hidden';
  }
  function refreshPendingUI() {
    const conv = getActiveConv();
    if (!conv) return;
    const draft = getDraft(conv.id);
    const el = $('#pendingImages');
    if (el) {
      el.innerHTML = pendingImagesHtml(draft);
      el.hidden = draft.images.length === 0;
    }
    refreshSendButton();
  }
  function refreshSendButton() {
    const btn = $('#sendBtn');
    if (!btn) return;
    const conv = getActiveConv();
    if (!conv) return;
    const draft = getDraft(conv.id);
    if (activeStream) {
      btn.dataset.action = 'stop';
      btn.innerHTML = I('stop');
      btn.disabled = false;
      btn.classList.add('is-stop');
      btn.setAttribute('aria-label', '停止生成');
      btn.title = '停止生成';
      return;
    }
    const hasLoading = draft.images.some((i) => i.loading);
    const ready = draft.text.trim().length > 0 || draft.images.some((i) => !i.loading);
    btn.dataset.action = 'send';
    btn.innerHTML = I('arrowUp');
    btn.classList.remove('is-stop');
    btn.disabled = hasLoading || !ready;
    btn.title = hasLoading ? '图片处理中…' : '发送 (Enter)';
    btn.setAttribute('aria-label', '发送');
  }
  function mountChat(hasMsgs) {
    const scroll = $('#chatScroll');
    if (scroll) {
      scroll.addEventListener('scroll', () => {
        state.autoScroll = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 140;
      }, { passive: true });
      const preserve = state.preserveScroll;
      state.preserveScroll = null;
      if (preserve) requestAnimationFrame(() => { scroll.scrollTop = scroll.scrollHeight - preserve.height + preserve.top; state.autoScroll = false; });
      else if (hasMsgs) requestAnimationFrame(() => { scroll.scrollTop = scroll.scrollHeight; });
    }
    const ta = $('#composer');
    if (ta) autosize(ta);
    MD.enhance($('#mainContent'));
    refreshPendingUI();
    refreshSendButton();
  }
  function renderChatPage() {
    const conv = ensureActiveConversation();
    const draft = getDraft(conv.id);
    const hasMsgs = conv.messages.length > 0;
    const main = $('#mainContent');
    if (!main) return;
    main.innerHTML = '<div class="chat-page"><div class="chat-scroll" id="chatScroll" tabindex="-1">' +
      (hasMsgs ? renderThread(conv) : renderEmptyState(conv)) +
      '</div><div class="composer-area" id="composerArea">' + renderComposer(conv, draft) + '</div></div>';
    mountChat(hasMsgs);
  }

  /* ---------------- 图片处理 ---------------- */
  const ALLOWED_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif', 'image/bmp'];
  function loadImageElement(url, timeoutMs = 10000) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      let settled = false;
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        img.onload = null; img.onerror = null;
        fn(value);
      };
      const timer = setTimeout(() => finish(reject, new Error('图片解码超时，请重试或换一张图片。')), timeoutMs);
      img.onload = () => finish(resolve, img);
      img.onerror = () => finish(reject, new Error('这张图片打不开，请换一张图片。'));
      img.src = url;
    });
  }
  async function prepareImageFile(file) {
    const name = file && file.name ? file.name : '图片';
    const type = String((file && file.type) || '').toLowerCase();
    if (type === 'image/heic' || type === 'image/heif' || /\.(heic|heif)$/i.test(name)) {
      throw new Error('暂不支持 HEIC，请用截图或转成 JPG / PNG 后再添加。');
    }
    if (!ALLOWED_IMAGE_TYPES.includes(type)) {
      throw new Error('只支持 PNG、JPG、WebP、GIF 或 BMP 图片。');
    }
    if (file.size > 25 * 1024 * 1024) throw new Error('单张图片不能超过 25MB。');
    const url = URL.createObjectURL(file);
    try {
      const img = await loadImageElement(url);
      const w0 = img.naturalWidth;
      const h0 = img.naturalHeight;
      if (!w0 || !h0) throw new Error('图片尺寸无效。');
      let cw = w0, ch = h0;
      const maxDim = 1600;
      const scale = Math.min(1, maxDim / Math.max(cw, ch));
      cw = Math.max(1, Math.round(cw * scale));
      ch = Math.max(1, Math.round(ch * scale));
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('当前浏览器无法处理图片。');
      let dataUrl = '';
      let quality = 0.88;
      for (let attempt = 0; attempt < 3; attempt++) {
        canvas.width = cw;
        canvas.height = ch;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, cw, ch);
        ctx.drawImage(img, 0, 0, cw, ch);
        dataUrl = canvas.toDataURL('image/jpeg', quality);
        if (dataUrl.length <= 1100000) break;
        if (attempt === 0) { cw = Math.max(400, Math.round(cw * 0.82)); ch = Math.max(400, Math.round(ch * 0.82)); quality = 0.82; }
        else { cw = Math.max(320, Math.round(cw * 0.8)); ch = Math.max(320, Math.round(ch * 0.8)); quality = 0.75; }
      }
      if (!dataUrl || dataUrl.length > 3800000) throw new Error('图片压缩后仍然太大，请裁剪后再试。');
      // 额外的轻量上下文副本：原图仍完整保存在 dataUrl；较长的多图对话里，较早的图片会用这份小图随请求发送
      let ctxDataUrl = '';
      try {
        const cScale = Math.min(1, 960 / Math.max(w0, h0));
        let ccw = Math.max(1, Math.round(w0 * cScale));
        let cch = Math.max(1, Math.round(h0 * cScale));
        let cq = 0.7;
        const cCanvas = document.createElement('canvas');
        const cCtx = cCanvas.getContext('2d');
        if (cCtx) {
          for (let attempt = 0; attempt < 2; attempt++) {
            cCanvas.width = ccw; cCanvas.height = cch;
            cCtx.fillStyle = '#ffffff'; cCtx.fillRect(0, 0, ccw, cch);
            cCtx.drawImage(img, 0, 0, ccw, cch);
            ctxDataUrl = cCanvas.toDataURL('image/jpeg', cq);
            if (ctxDataUrl.length <= 360000) break;
            ccw = Math.max(256, Math.round(ccw * 0.82)); cch = Math.max(256, Math.round(cch * 0.82)); cq = 0.62;
          }
        }
      } catch (e) { ctxDataUrl = ''; }
      try { canvas.width = 0; canvas.height = 0; } catch (e) { /* ignore */ }
      return { id: uid('img'), name, dataUrl, width: cw, height: ch, ...(ctxDataUrl && ctxDataUrl.length < dataUrl.length ? { ctxDataUrl } : {}) };
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  function addImageFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    if (state.page !== 'chat') return;
    const conv = getActiveConv();
    if (!conv) return;
    const draft = getDraft(conv.id);
    const slots = 4 - draft.images.length;
    if (slots <= 0) { showToast('每条消息最多添加 4 张图片。'); return; }
    const accepted = files.slice(0, slots);
    if (files.length > slots) showToast('每条消息最多 4 张图片，多余的已忽略。');
    const items = [];
    for (const file of accepted) {
      const id = uid('img');
      draft.images.push({ id, name: file && file.name ? file.name : '图片', loading: true });
      items.push({ id, file });
    }
    state.autoScroll = true;
    if (state.page === 'chat' && D.activeId === conv.id) refreshPendingUI();
    items.forEach(({ id, file }) => {
      prepareImageFile(file).then((img) => {
        const idx = draft.images.findIndex((x) => x.id === id);
        if (idx < 0) return;
        draft.images[idx] = img;
        if (state.page === 'chat' && D.activeId === conv.id) refreshPendingUI();
      }).catch((err) => {
        const idx = draft.images.findIndex((x) => x.id === id);
        if (idx >= 0) draft.images.splice(idx, 1);
        showToast((file && file.name ? file.name + '：' : '') + (err.message || '图片处理失败，请换一张。'), 'error');
        if (state.page === 'chat' && D.activeId === conv.id) refreshPendingUI();
      });
    });
  }
  function removeDraftImage(imgId) {
    const draft = getActiveDraft();
    draft.images = draft.images.filter((x) => x.id !== imgId);
    refreshPendingUI();
  }
  function insertAtCursor(snippet) {
    const ta = $('#composer');
    if (!ta) return;
    const conv = getActiveConv();
    if (!conv) return;
    const draft = getDraft(conv.id);
    const start = typeof ta.selectionStart === 'number' ? ta.selectionStart : ta.value.length;
    const end = typeof ta.selectionEnd === 'number' ? ta.selectionEnd : start;
    ta.value = ta.value.slice(0, start) + snippet + ta.value.slice(end);
    const pos = start + snippet.length;
    draft.text = ta.value;
    ta.focus();
    try { ta.setSelectionRange(pos, pos); } catch (e) { /* ignore */ }
    autosize(ta);
    refreshSendButton();
  }

  /* ---------------- 发送与流式回答 ---------------- */
  function buildHistoryPayload(conv, excludeId, metaOut) {
    const src = conv.messages.filter((m) => m.id !== excludeId && (m.role === 'user' || m.role === 'assistant') && !m.error);
    const raw = [];
    for (const m of src) {
      const item = { role: m.role, content: m.content || '' };
      if (m.role === 'user' && m.images && m.images.length) {
        item.images = m.images.map((img) => ({
          id: img.id || '',
          dataUrl: img.dataUrl,
          ctxDataUrl: img.ctxDataUrl || (img.id && state.imageCtxCache ? state.imageCtxCache.get(img.id) : '') || undefined,
        }));
      }
      if (!item.content.trim() && !(item.images && item.images.length)) continue;
      if (m.id) item.id = m.id;
      raw.push(item);
    }
    // 完整历史永远保存在 IndexedDB；这里只构造「本轮发给模型的工作上下文」
    // 原生畅聊：不注入系统提示、记忆背景、检查点摘要、渐进提示或压缩规则，原样发送对话消息（仅过滤错误占位）
    if (conv.mode === 'chat') {
      if (metaOut) {
        const est = window.ZWContext ? window.ZWContext.estimateMessagesTokens(raw) : 0;
        Object.assign(metaOut, { rawChat: true, estimatedTokens: est, fullTokens: est, savedTokens: 0, compressed: false, needsSummary: false, summarizeMessages: [] });
      }
      return raw.map((m) => ({ role: m.role, content: m.content || '', ...(m.images && m.images.length ? { images: m.images.map((img) => ({ ...img })) } : {}) }));
    }
    let working = raw;
    if (window.ZWContext) {
      try {
        const ctx = window.ZWContext.buildWorkingContext({ messages: raw, contextSummary: conv.contextSummary }, { compress: D.settings.contextCompress !== false });
        working = ctx.messages;
        if (metaOut) Object.assign(metaOut, ctx.meta);
      } catch (e) {
        working = raw;
        if (metaOut) metaOut.error = String((e && e.message) || e);
      }
    }
    // 跨对话学习记忆：按当前问题检索相关知识点/错因/自述目标，作为独立背景消息，不并入用户题干
    try {
      if (window.ZWMemory) {
        const lastQuestion = [...raw].reverse().find((m) => m.role === 'user');
        const memoryText = window.ZWMemory.buildContext(D, lastQuestion ? lastQuestion.content || '' : '', Date.now());
        if (memoryText) {
          working = [{ role: 'user', content: memoryText, background: true }, ...working];
          if (metaOut && window.ZWContext) metaOut.estimatedTokens = (Number(metaOut.estimatedTokens) || 0) + window.ZWContext.estimateTextTokens(memoryText);
        }
      }
    } catch (e) { /* 记忆引擎失败不应阻塞对话 */ }
    const out = [];
    for (const m of working) {
      const item = { role: m.role, content: m.content || '' };
      if (m.background) item.background = true;
      if (m.role === 'user' && m.images && m.images.length) item.images = m.images.map((img) => ({ ...img }));
      // 连续的用户消息（例如上一轮失败后用户补发「继续」）合并成一条发给模型，避免模型只看到最后一句「继续」
      const prev = out[out.length - 1];
      if (item.role === 'user' && prev && prev.role === 'user' && !item.background && !prev.background) {
        const mergedImages = (prev.images ? prev.images.length : 0) + (item.images ? item.images.length : 0);
        if (mergedImages <= 4) {
          if (item.content.trim()) prev.content = prev.content.trim() ? prev.content + '\n\n' + item.content : item.content;
          if (item.images && item.images.length) prev.images = [...(prev.images || []), ...item.images];
          continue;
        }
      }
      out.push(item);
    }
    while (out.length > 1 && out[0].role !== 'user') out.shift();
    if (D.settings.progressiveHints) {
      const lastUser = [...out].reverse().find((m) => m.role === 'user' && !m.background);
      if (lastUser) lastUser.content = (lastUser.content ? lastUser.content + '\n\n' : '') + '【本次请使用「渐进提示」模式：只给出下一步的思考方向或一个引导问题，最多给一个关键公式或第一步，不要给出完整解答、后续步骤或最终答案。回答结尾请提示：想继续可发送「继续提示」，想看完整解答请先关闭渐进提示。】';
    }
    return out;
  }
  function payloadCharSize(payload) {
    let n = 0;
    for (const m of payload) {
      n += (m.content || '').length;
      if (m.images) for (const img of m.images) n += (img.dataUrl || '').length;
    }
    return n;
  }
  // 线上传输只带 role/content/images[].dataUrl；图片 id、ctxDataUrl 等内部字段绝不随请求重复上传
  function toWireMessages(payload) {
    return payload.map((m) => ({
      role: m.role, content: m.content || '',
      ...(m.images && m.images.length ? { images: m.images.map((img) => ({ dataUrl: img.dataUrl })) } : {}),
    }));
  }
  function buildWireBody(mode, messages) {
    return JSON.stringify({ mode, messages: toWireMessages(messages) });
  }
  async function downscaleDataUrl(dataUrl, maxDim, quality) {
    let img = null;
    let canvas = null;
    try {
      img = await loadImageElement(dataUrl, 4000);
      const w0 = img.naturalWidth || img.width, h0 = img.naturalHeight || img.height;
      if (!w0 || !h0) return '';
      const scale = Math.min(1, maxDim / Math.max(w0, h0));
      const cw = Math.max(1, Math.round(w0 * scale)), ch = Math.max(1, Math.round(h0 * scale));
      canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      if (!ctx) return '';
      canvas.width = cw; canvas.height = ch;
      ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, cw, ch);
      ctx.drawImage(img, 0, 0, cw, ch);
      const out = canvas.toDataURL('image/jpeg', quality);
      return out && out.length < dataUrl.length ? out : '';
    } catch (e) { return ''; }
    finally {
      try { if (img) img.src = ''; } catch (e) { /* ignore */ }
      try { if (canvas) { canvas.width = 0; canvas.height = 0; } } catch (e) { /* ignore */ }
    }
  }
  function throwIfCancelled(stream) {
    if (stream && (stream.cancelRequested || stream.abortKind === 'user' || (stream.controller && stream.controller.signal.aborted))) {
      const e = new Error('已停止生成。');
      e.name = 'AbortError';
      e.code = 'aborted';
      throw e;
    }
  }
  // 长对话默认携带全部文字与图片；只有多图导致请求过大时，才把「较早」的图片换成轻量上下文副本，
  // 最近两条带图消息始终保持原清晰度；全部文字和图片条目都保留，只有在超过 28MB 传输上限时才省略最老的图片并注明。
  async function optimizeHistoryPayload(payload, stream) {
    throwIfCancelled(stream);
    let total = payloadCharSize(payload);
    if (total <= 5_000_000) return payload;
    const imageMsgs = [];
    payload.forEach((m, idx) => { if (m.images && m.images.length) imageMsgs.push({ m, idx }); });
    if (imageMsgs.length <= 2) return payload;
    const keepFull = new Set(imageMsgs.slice(-2).map((x) => x.idx));
    const older = imageMsgs.filter((x) => !keepFull.has(x.idx));
    const optStarted = Date.now();
    // 手机解码大图可能非常慢甚至永不回调：单张 4 秒超时（loadImageElement）+ 本轮总预算 15 秒；
    // 本轮无法处理的「较早图片」从本次请求中省略并写明原因，保证任务一定能发出去；本地原图与全部文字不动。
    const OPT_BUDGET_MS = 15000;
    const totalImages = older.reduce((n, x) => n + x.m.images.length, 0);
    let seenImages = 0;
    const setStatus = (text) => {
      if (!stream) return;
      stream.assistant.statusText = text;
      scheduleStreamPaint(stream);
    };
    setStatus('正在整理长对话的较早图片…');
    let touched = 0;
    let dropped = 0;
    const notedMsgs = new Set();
    const failedOld = [];
    const noteDropped = (m) => {
      if (notedMsgs.has(m)) return;
      notedMsgs.add(m);
      m.content = (m.content ? m.content + '\n' : '') + '[较早的图片本次未能压缩发送；原图仍完整保存在本地对话中]';
    };
    // 第一轮：优先使用上传时生成的轻量副本（960px / JPEG 0.7）；旧历史里的图片按需生成并缓存
    for (const { m } of older) {
      for (const img of m.images) {
        throwIfCancelled(stream);
        seenImages++;
        setStatus('正在整理长对话的较早图片（' + seenImages + '/' + totalImages + '）…');
        if (!img.ctxDataUrl) {
          const cached = img.id && state.imageCtxCache ? state.imageCtxCache.get(img.id) : '';
          if (cached) img.ctxDataUrl = cached;
          else if (Date.now() - optStarted < OPT_BUDGET_MS) {
            const made = await downscaleDataUrl(img.dataUrl, 960, 0.7);
            throwIfCancelled(stream);
            if (made) { img.ctxDataUrl = made; if (img.id && state.imageCtxCache) state.imageCtxCache.set(img.id, made); }
          }
        }
        if (img.ctxDataUrl && img.ctxDataUrl.length < img.dataUrl.length) {
          total += img.ctxDataUrl.length - img.dataUrl.length;
          img.dataUrl = img.ctxDataUrl;
          touched++;
        } else if (!img.ctxDataUrl) {
          // 没有可用的轻量副本（解码失败/超时/超出本轮预算）：不把原始大图硬塞进请求，否则手机上传会再次卡死
          failedOld.push({ m, img });
        }
      }
    }
    for (const { m, img } of failedOld) {
      const idx = m.images.indexOf(img);
      if (idx < 0) continue;
      total -= (img.dataUrl || '').length;
      m.images.splice(idx, 1);
      noteDropped(m);
      dropped++;
    }
    // 第二轮：如果还是偏大，再把较早图片降一级（仍保留图片，不丢消息）
    const limits = [[720, 0.62], [560, 0.56], [420, 0.5]];
    let outOfTime = false;
    for (let level = 0; level < limits.length && total > 4_000_000 && !outOfTime; level++) {
      const [edge, quality] = limits[level];
      setStatus('长对话图片较多，正在进一步压缩较早的图片…');
      for (const { m } of older) {
        for (const img of m.images) {
          throwIfCancelled(stream);
          if (Date.now() - optStarted >= OPT_BUDGET_MS) { outOfTime = true; break; }
          const made = await downscaleDataUrl(img.dataUrl, edge, quality);
          throwIfCancelled(stream);
          if (made && made.length < img.dataUrl.length) {
            total += made.length - img.dataUrl.length;
            img.dataUrl = made;
            if (img.id && state.imageCtxCache) state.imageCtxCache.set(img.id, made);
            touched++;
          }
        }
        if (outOfTime) break;
      }
    }
    // 最后保底：仍超过 28MB 时，从最老的图片开始省略，并明确写入文字说明（文字与本地原图均不丢）
    if (total > 28_000_000) {
      setStatus('长对话内容非常多，正在精简最早期的图片附件…');
      for (const { m } of older) {
        throwIfCancelled(stream);
        if (total <= 28_000_000) break;
        for (const img of m.images) { total -= (img.dataUrl || '').length; dropped++; }
        m.images = [];
        noteDropped(m);
      }
    }
    if (dropped > 0) showToast('长对话已优化：本次有 ' + dropped + ' 张较早的图片未随请求发送（已在原位置注明）；原图仍保存在本地。', 'info');
    stream && (stream.assistant.statusText = '');
    return payload;
  }
  function submitMessage(textOverride, opts) {
    opts = opts || {};
    if (activeStream) { showToast('正在生成中，请稍候，或先点停止。'); return; }
    if (state.page !== 'chat') { state.page = 'chat'; renderAll(); }
    const conv = ensureActiveConversation();
    const pre = preflightError();
    if (pre) {
      showToast(pre, 'error');
      if (state.backend && state.backend.config && !state.backend.config.hasKey) openSettingsModal();
      return;
    }
    const draft = getDraft(conv.id);
    if (draft.images.some((i) => i.loading) && textOverride == null) {
      showToast('图片还在处理中，稍等一下再发送。');
      return;
    }
    const isOverride = textOverride != null;
    const text = String(isOverride ? textOverride : draft.text).trim();
    let images;
    if (opts.imagesOverride) images = opts.imagesOverride.map((img) => ({ id: img.id || uid('img'), name: img.name || '题目图片', dataUrl: img.dataUrl, width: img.width || 0, height: img.height || 0, ...(img.ctxDataUrl ? { ctxDataUrl: img.ctxDataUrl } : {}) })).filter((img) => /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,/i.test(img.dataUrl)).slice(0, 4);
    else images = isOverride ? [] : draft.images.filter((i) => !i.loading).map((img) => ({ id: img.id, name: img.name, dataUrl: img.dataUrl, width: img.width || 0, height: img.height || 0, ...(img.ctxDataUrl ? { ctxDataUrl: img.ctxDataUrl } : {}) }));
    if (!text && !images.length) {
      showToast(conv.mode === 'solve' ? '先输入题目，或添加一张题目图片。' : '想聊点什么？输入文字或添加图片。');
      const ta = $('#composer'); if (ta) ta.focus();
      return;
    }
    if (!isOverride) { draft.text = ''; draft.images = []; }
    const now = Date.now();
    const isFirst = conv.messages.length === 0;
    if (isFirst) {
      conv.title = opts.title || cleanTitle(text, conv.mode, images.length > 0);
      conv.createdAt = now;
    }
    conv.updatedAt = now;
    const userMsg = { id: uid('msg'), role: 'user', content: text, createdAt: now };
    if (images.length) userMsg.images = images;
    conv.messages.push(userMsg);
    D.settings.mode = conv.mode;
    D.activeId = conv.id;
    renderAssistantStart(conv);
  }
  function renderAssistantStart(conv) {
    const now = Date.now();
    const assistant = {
      id: uid('msg'), role: 'assistant', content: '', createdAt: now,
      model: state.backend && state.backend.config ? state.backend.config.model : 'gpt-6.3-astra',
    };
    conv.messages.push(assistant);
    conv.updatedAt = now;
    let payload;
    try {
      const contextMeta = {};
      payload = buildHistoryPayload(conv, assistant.id, contextMeta);
      const controller = new AbortController();
      const stream = { convId: conv.id, msgId: assistant.id, controller, conv, assistant, paintScheduled: false, done: null, cancelRequested: false, requestId: 'req_' + uid('r'), contextMeta };
      activeStream = stream;
      // 发送的同步阶段就登记会话级任务：图片整理、提交后台任务期间切换会话/停止/清空也能找到它
      jobByConv.set(conv.id, stream);
      state.autoScroll = true;
      state.symbolsOpen = false;
      persistSoon();
      renderTopbar();
      renderSidebar();
      renderChatPage();
      runStream(stream, payload);
      return;
    } catch (err) {
      assistant.error = '整理对话上下文时出错：' + ((err && err.message) || '未知错误');
      assistant.errorCode = 'context_error';
      clientDiag('build-payload-error', { phase: 'preparing', code: assistant.errorCode, message: (err && err.message) || '', stack: (err && err.stack) || '' });
      persistSoon();
      renderTopbar(); renderSidebar(); renderChatPage();
      return;
    }
  }
  function scheduleStreamPaint(stream) {
    if (stream.paintScheduled || document.hidden) return;
    stream.paintScheduled = true;
    stream.rafId = requestAnimationFrame(() => {
      stream.paintScheduled = false;
      stream.rafId = 0;
      paintStream(stream);
    });
  }
  function paintStream(stream) {
    if (state.page !== 'chat' || D.activeId !== stream.convId) return;
    const a = stream.assistant;
    const nodes = $$('.msg-assistant[data-msg-id]');
    const node = nodes.find((n) => n.getAttribute('data-msg-id') === a.id);
    if (!node) return;
    const body = $('.md-body', node);
    if (body) {
      if (a.content) {
        body.classList.remove('is-pending');
        body.innerHTML = MD.renderMarkdown(a.content);
        MD.enhance(body);
      } else if (!a.reasoning) {
        body.innerHTML = '<div class="typing-indicator"><span></span><span></span><span></span><em>' + (stream.conv.mode === 'solve' ? '正在读题、理清思路' : '知微正在想') + '</em></div>';
      } else {
        body.innerHTML = '';
        body.classList.add('is-pending');
      }
    }
    const rslot = $('.reasoning-slot', node);
    if (rslot) {
      if (a.reasoning) {
        let box = $('.reasoning-box', rslot);
        if (!box) {
          rslot.innerHTML = '<details class="reasoning-box" open><summary>' + I('bulb') + '<span class="r-label">正在思考…</span><span class="r-hint"></span></summary><div class="reasoning-body markdown"></div></details>';
          box = $('.reasoning-box', rslot);
        }
        const label = $('.r-label', box);
        if (label) label.textContent = a.content ? '思考过程' : '正在思考…';
        const rb = $('.reasoning-body', box);
        if (rb) { rb.innerHTML = MD.renderMarkdown(a.reasoning); MD.enhance(rb); }
      } else {
        rslot.innerHTML = '';
      }
    }
    const statusEl = $('.stream-status', node);
    if (statusEl) statusEl.innerHTML = '<i></i>' + esc(a.statusText || (stream.conv.mode === 'solve' ? '正在理清思路，推导中' : '正在组织回答'));
    const scroll = $('#chatScroll');
    if (scroll && state.autoScroll) scroll.scrollTop = scroll.scrollHeight;
  }
  function handleStreamEvent(ev, stream) {
    const a = stream.assistant;
    if (!ev || typeof ev !== 'object') return;
    if (ev.type === 'meta') {
      if (ev.model) a.model = String(ev.model);
      if (a.statusText) { a.statusText = ''; scheduleStreamPaint(stream); }
      return;
    }
    if (ev.type === 'status' && typeof ev.text === 'string') {
      a.statusText = ev.text;
      scheduleStreamPaint(stream);
      return;
    }
    if (ev.type === 'heartbeat') { // 仅用于保持连接与客户端看门狗复位
      if (a.statusText) { a.statusText = ''; scheduleStreamPaint(stream); }
      return;
    }
    if (ev.type === 'reasoning' && typeof ev.text === 'string') {
      a.statusText = '';
      a.reasoning = (a.reasoning || '') + ev.text;
      scheduleStreamPaint(stream);
      return;
    }
    if (ev.type === 'content' && typeof ev.text === 'string') {
      a.statusText = '';
      a.content += ev.text;
      scheduleStreamPaint(stream);
      return;
    }
    if (ev.type === 'done') { stream.done = ev; return; }
    if (ev.type === 'error') {
      const err = new Error(ev.message || '生成中断了，请重试。');
      err.code = ev.code || 'stream_error';
      throw err;
    }
  }

  /* ---------------- 电脑端后台任务：轮询快照 + 重连 ---------------- */
  function applyJobSnapshot(stream, job) {
    if (!stream || !job) return;
    const artifactsKey = Array.isArray(job.artifacts) ? job.artifacts.map((a) => (a && a.id) || '').join(',') : '';
    const key = [job.status, job.updatedAt, job.model, (job.content || '').length, (job.reasoning || '').length, job.statusText || '', artifactsKey].join('|');
    if (stream.lastSnapshotKey === key) return;
    stream.lastSnapshotKey = key;
    const a = stream.assistant;
    if (typeof job.content === 'string' && job.content !== a.content) a.content = job.content;
    if (typeof job.reasoning === 'string' && job.reasoning !== a.reasoning) a.reasoning = job.reasoning;
    if (Array.isArray(job.artifacts)) a.artifacts = job.artifacts;
    if (job.model) a.model = String(job.model);
    if (job.status === 'running') {
      a.statusText = job.statusText || (!a.content && !a.reasoning ? '已交给电脑端后台思考，切换页面或开新对话都不会中断…' : '');
    } else {
      a.statusText = '';
    }
    scheduleStreamPaint(stream);
  }
  function waitForJob(stream) {
    return new Promise((resolve, reject) => {
      let timer = null;
      let finished = false;
      let polling = false;
      let again = false;
      const cleanup = () => { if (timer) { clearTimeout(timer); timer = null; } stream.jobPollNow = null; stream.jobWaiter = null; };
      const finish = (err, job) => {
        if (finished) return;
        finished = true;
        cleanup();
        if (err) reject(err); else resolve(job);
      };
      const schedule = (ms) => {
        if (finished) return;
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => { timer = null; tick(); }, ms);
      };
      const tick = async () => {
        if (finished) return;
        if (polling) { again = true; return; }
        polling = true;
        const ctl = new AbortController();
        const timeout = setTimeout(() => { try { ctl.abort(); } catch (e) { /* ignore */ } }, 10000);
        try {
          // 用户已点停止但当时可能断网：每次轮询前都补发一次取消请求，直到电脑端确认 cancelled
          if (stream.cancelRequested) {
            try { await fetch(apiUrl('jobs/' + encodeURIComponent(stream.jobId) + '/cancel'), { method: 'POST', signal: ctl.signal }); } catch (e) { /* 下一轮再试 */ }
          }
          const res = await fetch(apiUrl('jobs/' + encodeURIComponent(stream.jobId)), { cache: 'no-store', signal: ctl.signal });
          if (res.status === 404) {
            const e = new Error('后台任务不存在或已过期，请点击重试。');
            e.code = 'job_not_found';
            e.fatal = true;
            throw e;
          }
          const data = await res.json().catch(() => ({}));
          if (!res.ok || !data.ok) {
            const e = new Error((data.error && data.error.message) || ('读取后台进度失败（HTTP ' + res.status + '）'));
            e.code = (data.error && data.error.code) || 'job_poll_error';
            e.httpStatus = res.status;
            e.transient = res.status >= 500 || res.status === 429 || res.status === 408 || res.status === 401 || res.status === 403;
            throw e;
          }
          const job = data.job;
          applyJobSnapshot(stream, job);
          if (job.status === 'done') { finish(null, job); return; }
          if (job.status === 'error') {
            const e = new Error((job.error && job.error.message) || '生成失败，请重试。');
            e.code = (job.error && job.error.code) || 'error';
            finish(e); return;
          }
          if (job.status === 'cancelled') {
            const e = new Error('已停止生成。');
            e.code = 'aborted';
            e.name = 'AbortError';
            finish(e); return;
          }
          schedule(document.hidden ? 2000 : 800);
        } catch (err) {
          if (err && err.fatal) { finish(err); return; }
          // 连接失败绝不删除 jobId、绝不判定生成失败：电脑端任务仍在运行，回到前台/联网后自动重连
          stream.reconnecting = true;
          if (stream.cancelRequested) stream.assistant.statusText = '已请求停止，等待电脑端确认…';
          else if (err && (err.httpStatus === 401 || err.httpStatus === 403)) stream.assistant.statusText = '需要重新验证访问码，验证后会自动继续（后台任务仍在运行）…';
          else stream.assistant.statusText = '暂时连不上电脑端，后台任务仍在运行；联网后会自动重连…';
          try { scheduleStreamPaint(stream); } catch (e) { /* ignore */ }
          schedule(document.hidden ? 4000 : 1500);
        } finally {
          clearTimeout(timeout);
          polling = false;
          if (again && !finished) { again = false; tick(); }
        }
      };
      stream.jobPollNow = () => {
        if (finished) return;
        if (timer) { clearTimeout(timer); timer = null; }
        if (polling) { again = true; return; }
        tick();
      };
      stream.jobWaiter = { resolve: (job) => finish(null, job), reject: (err) => finish(err) };
      tick();
    });
  }
  function detachJobStream(stream) {
    if (!stream) return;
    if (stream.jobId) {
      runningJobs.delete(stream.jobId);
      if (jobByConv.get(stream.convId) === stream) jobByConv.delete(stream.convId);
    }
    if (activeStream === stream) activeStream = null;
    if (stream.rafId) { try { cancelAnimationFrame(stream.rafId); } catch (e) { /* ignore */ } stream.rafId = 0; stream.paintScheduled = false; }
  }
  function cancelJobStream(stream) {
    if (!stream) return;
    stream.cancelRequested = true;
    stream.abortKind = 'user';
    try { stream.controller.abort(); } catch (e) { /* ignore */ }
    if (stream.jobId) {
      fetch(apiUrl('jobs/' + encodeURIComponent(stream.jobId) + '/cancel'), { method: 'POST' }).catch(() => {});
    }
  }
  function cancelAllJobs() {
    const all = new Set([...jobByConv.values(), ...runningJobs.values()]);
    if (activeStream) all.add(activeStream);
    for (const s of all) cancelJobStream(s);
    runningJobs.clear();
    jobByConv.clear();
    activeStream = null;
  }
  async function finishResumedJob(stream) {
    const { conv, assistant } = stream;
    try {
      const job = await waitForJob(stream);
      if (job.model) assistant.model = String(job.model);
      if (job.usage && typeof job.usage === 'object') assistant.usage = job.usage;
      if (Number.isFinite(Number(job.latencyMs))) assistant.latencyMs = Number(job.latencyMs);
      if (job.finishReason) assistant.finishReason = String(job.finishReason);
      assistant.statusText = '';
      assistant.stopped = false;
      delete assistant.jobId;
      state.upstreamStatus = { ok: true, at: Date.now() };
    } catch (err) {
      assistant.statusText = '';
      assistant.stopped = false;
      delete assistant.jobId;
      if (err && (err.name === 'AbortError' || err.code === 'aborted')) {
        if (assistant.content || assistant.reasoning) assistant.stopped = true;
        else { const idx = conv.messages.findIndex((m) => m.id === assistant.id); if (idx >= 0) conv.messages.splice(idx, 1); }
      } else {
        assistant.error = (err && err.message) || '生成失败，请重试。';
        assistant.errorCode = (err && err.code) || 'error';
        if (['auth', 'no_key', 'forbidden', 'balance', 'network', 'timeout', 'rate_limit', 'upstream', 'interrupted'].includes(assistant.errorCode)) {
          state.upstreamStatus = { ok: false, message: assistant.error, code: assistant.errorCode, at: Date.now() };
        }
      }
    } finally {
      if (stream.jobId) forgetPendingJob(stream.jobId);
      detachJobStream(stream);
      if (D.conversations.includes(conv)) { conv.updatedAt = Date.now(); persistSoon(20); }
      renderTopbar(); renderSidebar();
      if (state.page === 'chat' && D.activeId === conv.id) renderChatPage();
    }
  }
  async function resumePendingJobs() {
    if (!state.backend) return;
    const supported = !isClientMode() && Boolean(state.backend.capabilities && state.backend.capabilities.jobs);
    let changed = false;
    for (const conv of (D.conversations || [])) {
      for (const msg of (conv.messages || [])) {
        if (!msg || msg.role !== 'assistant' || !msg.jobId || (msg.error && msg.errorCode !== 'needs_node')) continue;
        if (runningJobs.has(msg.jobId) || resumeInFlight.has(msg.jobId)) continue;
        const jobId = msg.jobId;
        if (!supported) {
          // 不在纯前端/暂时不可用模式下删除恢复凭据；回到支持 Jobs 的电脑端仍可继续
          if (msg.errorCode !== 'needs_node') {
            msg.error = '这个后台任务需要在电脑端旧版服务上继续；当前模式无法接续，原任务编号已保留。';
            msg.errorCode = 'needs_node';
            changed = true;
          }
          continue;
        }
        if (msg.error && msg.errorCode === 'needs_node') { delete msg.error; delete msg.errorCode; changed = true; }
        resumeInFlight.add(jobId);
        let job = null;
        try {
          const res = await fetch(apiUrl('jobs/' + encodeURIComponent(jobId)), { cache: 'no-store', signal: AbortSignal.timeout(10000) });
          const data = await res.json().catch(() => ({}));
          if (res.status === 404) {
            delete msg.jobId;
            msg.error = '后台任务已过期或不存在，请点击重试。';
            msg.errorCode = 'job_not_found';
            changed = true;
            continue;
          }
          if (!res.ok || !data.ok) continue; // 暂时性错误：保留 jobId，回到前台时再试
          job = data.job;
        } catch (e) {
          continue;
        } finally {
          resumeInFlight.delete(jobId);
        }
        if (!job || msg.jobId !== jobId) continue;
        const stream = { convId: conv.id, msgId: msg.id, conv, assistant: msg, controller: new AbortController(), paintScheduled: false, done: null, jobId };
        runningJobs.set(stream.jobId, stream);
        jobByConv.set(conv.id, stream);
        applyJobSnapshot(stream, job);
        if (job.status === 'running' && D.activeId === conv.id && state.page === 'chat') {
          activeStream = stream;
          renderChatPage();
        }
        finishResumedJob(stream);
      }
    }
    if (changed) persistSoon(20);
  }

  /* ---------------- 分块上传（电脑端 Jobs 模式）：每个请求 ≤32KiB，避免手机大 POST 被 Tailscale/网络掐断 ---------------- */
  const UPLOAD_CHUNK_SIZE = 32768;
  function dataUrlToBytes(dataUrl) {
    const m = /^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i.exec(String(dataUrl || ''));
    if (!m) throw new Error('图片数据格式不正确，请重新添加图片。');
    const mime = m[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : m[1].toLowerCase();
    const bin = atob(m[2].replace(/\s+/g, ''));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return { bytes, mime };
  }
  async function sha256Hex(bytes) {
    if (!(window.crypto && window.crypto.subtle && typeof window.crypto.subtle.digest === 'function')) throw new Error('当前浏览器环境不支持安全哈希，请在 HTTPS 或本机地址打开。');
    const digest = await window.crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  async function timedFetch(url, opts, timeoutMs, stream) {
    const ctl = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; try { ctl.abort(); } catch (e) { /* ignore */ } }, timeoutMs);
    const onAbort = () => { try { ctl.abort(); } catch (e) { /* ignore */ } };
    if (stream && stream.controller) {
      if (stream.controller.signal.aborted) ctl.abort();
      else stream.controller.signal.addEventListener('abort', onAbort, { once: true });
    }
    try {
      return await fetch(url, { ...opts, signal: ctl.signal });
    } catch (err) {
      if (stream && (stream.cancelRequested || stream.abortKind === 'user' || (stream.controller && stream.controller.signal.aborted))) {
        const e = new Error('已停止生成。'); e.name = 'AbortError'; e.code = 'aborted'; throw e;
      }
      if (timedOut) { const e = new Error('请求超时'); e.code = 'timeout'; throw e; }
      throw err;
    } finally {
      clearTimeout(timer);
      if (stream && stream.controller) stream.controller.signal.removeEventListener('abort', onAbort);
    }
  }
  async function uploadChunkWithRetry(id, bytes, index, chunkTotal, mime, stream) {
    const start = index * UPLOAD_CHUNK_SIZE;
    const end = Math.min(bytes.length, start + UPLOAD_CHUNK_SIZE);
    let lastErr = null;
    for (let attempt = 0; attempt < 4; attempt++) {
      throwIfCancelled(stream);
      try {
        const res = await timedFetch(apiUrl('uploads/chunk'), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/octet-stream', 'X-Upload-Id': id, 'X-Chunk-Index': String(index),
            'X-Chunk-Total': String(chunkTotal), 'X-Chunk-Size': String(UPLOAD_CHUNK_SIZE),
            'X-Total-Bytes': String(bytes.length), 'X-Upload-Mime': mime,
          },
          body: bytes.subarray(start, end),
        }, 20000, stream);
        if (res.ok) { await res.json().catch(() => ({})); return; }
        let data = null; try { data = await res.json(); } catch (e) { /* ignore */ }
        const message = (data && data.error && data.error.message) || ('分块上传失败（HTTP ' + res.status + '）');
        if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) {
          const err = new Error(message); err.code = (data && data.error && data.error.code) || 'upload_rejected'; err.fatal = true; throw err;
        }
        lastErr = new Error(message);
      } catch (err) {
        if (err && err.fatal) throw err;
        if (stream.cancelRequested || stream.abortKind === 'user' || stream.controller.signal.aborted) throwIfCancelled(stream);
        lastErr = err;
      }
      if (attempt < 3) await sleep(1000 * Math.pow(2, attempt) + Math.floor(Math.random() * 400));
      throwIfCancelled(stream);
    }
    const err = new Error('图片分块上传失败，网络可能不稳定。已上传的分块会保留，点「重试」只补缺失部分。');
    err.code = 'upload_failed';
    err.detail = (lastErr && lastErr.message) || '';
    throw err;
  }
  async function ensureUploads(items, stream, describe) {
    if (!items.length) return [];
    const unique = new Map();
    for (const item of items) {
      throwIfCancelled(stream);
      const id = await sha256Hex(item.bytes);
      item.id = id;
      if (!unique.has(id)) unique.set(id, item);
    }
    const ids = [...unique.keys()];
    const postStatus = async (wanted) => {
      const res = await timedFetch(apiUrl('uploads/status'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: wanted }) }, 15000, stream);
      if (!res.ok) throw new Error('查询上传状态失败（HTTP ' + res.status + '）');
      const data = await res.json();
      if (!data || !data.ok) throw new Error('查询上传状态失败');
      return data.uploads || {};
    };
    const unknown = ids.filter((id) => !state.uploadedIds.has(id));
    const statusInfo = {};
    if (unknown.length) {
      let uploads = null; let lastErr = null;
      for (let attempt = 0; attempt < 3 && !uploads; attempt++) {
        throwIfCancelled(stream);
        try { uploads = await postStatus(unknown); } catch (e) {
          if (e && (e.name === 'AbortError' || stream.cancelRequested)) throwIfCancelled(stream);
          lastErr = e; if (attempt < 2) await sleep(700 * (attempt + 1));
        }
      }
      if (!uploads) { const err = new Error('无法连接电脑端检查已上传内容，请稍后重试。'); err.code = 'upload_status_failed'; err.detail = (lastErr && lastErr.message) || ''; throw err; }
      for (const id of unknown) {
        const info = uploads[id] || { complete: false, received: [] };
        if (info.complete) state.uploadedIds.add(id); else statusInfo[id] = info;
      }
    }
    const pending = ids.filter((id) => !state.uploadedIds.has(id)).map((id) => [id, unique.get(id), statusInfo[id] || { received: [] }]);
    let totalChunks = 0; let doneChunks = 0; let completedBlobs = 0;
    for (const [, item, info] of pending) totalChunks += Math.max(0, Math.ceil(item.bytes.length / UPLOAD_CHUNK_SIZE) - ((info.received && info.received.length) || 0));
    let lastReport = 0;
    const report = (force) => {
      const now = Date.now();
      if (!force && now - lastReport < 140) return;
      lastReport = now;
      stream.assistant.statusText = describe(completedBlobs, pending.length, doneChunks, totalChunks);
      scheduleStreamPaint(stream);
    };
    if (pending.length) report(true);
    for (let bi = 0; bi < pending.length; bi++) {
      const [id, item, info] = pending[bi];
      const bytes = item.bytes;
      const chunkTotal = Math.ceil(bytes.length / UPLOAD_CHUNK_SIZE);
      const have = new Set(Array.isArray(info.received) ? info.received : []);
      const queue = [];
      for (let i = 0; i < chunkTotal; i++) if (!have.has(i)) queue.push(i);
      let next = 0;
      const worker = async () => {
        for (;;) {
          throwIfCancelled(stream);
          const ci = queue[next++];
          if (ci === undefined) return;
          await uploadChunkWithRetry(id, bytes, ci, chunkTotal, item.mime, stream);
          doneChunks++;
          report(false);
        }
      };
      await Promise.all(Array.from({ length: Math.min(2, Math.max(1, queue.length)) }, () => worker()));
      if (!queue.length) {
        // 所有分块其实都已在电脑端，但上次拼装响应可能丢失：重发最后一块触发幂等拼装/校验
        try { await uploadChunkWithRetry(id, bytes, chunkTotal - 1, chunkTotal, item.mime, stream); } catch (e) { if (e && e.fatal) throw e; }
      }
      // 以服务端 complete=true 为准；并发最后一块可能由另一个请求完成拼装，所以重新确认一次
      let complete = false;
      for (let attempt = 0; attempt < 4 && !complete; attempt++) {
        throwIfCancelled(stream);
        try { const st = await postStatus([id]); complete = Boolean(st[id] && st[id].complete); } catch (e) { if (e && e.name === 'AbortError') throwIfCancelled(stream); }
        if (!complete) await sleep(500 + attempt * 400);
      }
      if (!complete) { const err = new Error('上传内容还未完整到达电脑端，请点重试（已传分块会自动复用）。'); err.code = 'upload_incomplete'; throw err; }
      state.uploadedIds.add(id);
      completedBlobs++;
      report(true);
    }
    return items.map((it) => it.id);
  }

  /* ---------------- 上下文工作区：token 估算、检查点摘要与可视化（v1.4.0） ---------------- */
  function formatTokenCount(n) {
    n = Math.max(0, Number(n) || 0);
    return n >= 1000 ? (n / 1000).toFixed(n >= 10000 ? 0 : 1) + 'k' : String(n);
  }
  function rawSummaryMessages(conv) {
    return (conv && conv.messages || []).filter((m) => m && (m.role === 'user' || m.role === 'assistant') && !m.error && (String(m.content || '').trim() || (m.role === 'user' && m.images && m.images.length)))
      .map((m) => ({ id: m.id || '', role: m.role, content: m.content || '', imageCount: m.images ? m.images.length : 0 }));
  }
  function summaryEndpointSupported() {
    return Boolean(state.backend && !isClientMode() && state.backend.capabilities && state.backend.capabilities.jobs);
  }
  async function generateSummaryFor(conv, targetMessages, sourceHash, throughMessageId, manual) {
    if (!conv || !window.ZWContext) return false;
    if (!Array.isArray(targetMessages) || !targetMessages.length) return false;
    if (!summaryEndpointSupported()) {
      if (manual) showToast('当前模式暂不支持自动摘要（电脑端服务模式支持）；仍会按需省略旧图，不改本地历史。', 'info');
      return false;
    }
    if (summaryInFlight.has(conv.id)) { if (manual) showToast('正在生成摘要，请稍候…'); return false; }
    summaryInFlight.add(conv.id);
    conv.summaryStatus = 'generating';
    if (state.page === 'chat' && D.activeId === conv.id) renderChatPage();
    clientDiag('summary-start', { phase: 'summarizing', messageCount: targetMessages.length, bytes: new Blob([JSON.stringify(targetMessages)]).size });
    try {
      const res = await timedFetch(apiUrl('summarize'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ messages: targetMessages.map((m) => ({ id: m.id || '', role: m.role, content: m.content || '', imageCount: m.imageCount || 0 })) }) }, 300000, null);
      const data = await res.json().catch(() => null);
      if (!res.ok || !data || !data.ok || !data.summary) {
        const err = new Error((data && data.error && data.error.message) || ('摘要生成失败（HTTP ' + res.status + '）'));
        err.code = (data && data.error && data.error.code) || 'summary_failed';
        throw err;
      }
      if (!D.conversations.includes(conv)) return false;
      // 摘要只覆盖当时那批旧消息：保存前核对来源哈希与截止消息，期间消息被改/删就丢弃旧摘要，绝不套用错位内容
      const validNow = rawSummaryMessages(conv);
      const idx = validNow.findIndex((m) => m.id === throughMessageId);
      if (idx < 0 || window.ZWContext.sourceHash(validNow.slice(0, idx + 1)) !== sourceHash) {
        clientDiag('summary-stale', { phase: 'summarizing', messageCount: targetMessages.length });
        if (manual) showToast('对话刚有更新，摘要未保存；请再点一次重新生成。', 'info');
        return false;
      }
      const src = data.summary || {};
      const stored = { version: 1, throughMessageId, sourceHash, updatedAt: Date.now(), model: (state.backend && state.backend.config && state.backend.config.model) || '' };
      for (const k of ['topics', 'facts', 'formulas', 'mistakes', 'unresolved', 'imageRefs']) stored[k] = Array.isArray(src[k]) ? src[k].filter((x) => typeof x === 'string' && x.trim()).slice(0, 30) : [];
      if (!window.ZWContext.summaryHasContent(stored)) throw new Error('摘要没有产生有效内容，已保留完整历史。');
      conv.contextSummary = stored;
      conv.summaryStatus = '';
      persistSoon();
      clientDiag('summary-done', { phase: 'done', messageCount: targetMessages.length, bytes: new Blob([JSON.stringify(stored)]).size });
      if (manual) showToast('检查点摘要已更新：下一轮只发送摘要 + 最近原文/必要图片，本地完整历史不变。');
      return true;
    } catch (err) {
      conv.summaryStatus = '';
      clientDiag('summary-error', { phase: 'summarizing', code: (err && err.code) || '', message: (err && err.message) || '' });
      if (manual) showToast((err && err.message) || '摘要生成失败，已继续使用完整历史。', 'error');
      return false;
    } finally {
      summaryInFlight.delete(conv.id);
      if (state.page === 'chat' && D.activeId === conv.id) renderChatPage();
    }
  }
  function maybeGenerateSummary(conv, meta) {
    if (!conv || !meta || !meta.needsSummary || !Array.isArray(meta.summarizeMessages) || !meta.summarizeMessages.length) return;
    generateSummaryFor(conv, meta.summarizeMessages, meta.sourceHash, meta.throughMessageId, false).catch(() => {});
  }
  async function regenerateSummaryForActive() {
    const conv = getActiveConv();
    if (!conv || !window.ZWContext) return;
    const valid = rawSummaryMessages(conv);
    const plan = window.ZWContext.summarizePlan(valid, window.ZWContext.DEFAULTS);
    if (!plan.covered.length) { showToast('当前对话还不需要摘要：消息数量还少，直接完整发送更准确。', 'info'); return; }
    if (!summaryEndpointSupported()) { showToast('当前模式暂不支持自动摘要（电脑端服务模式支持）；仍会按需省略旧图，不改本地历史。', 'info'); return; }
    closeModal();
    const ok = await generateSummaryFor(conv, plan.covered, window.ZWContext.sourceHash(plan.covered), plan.covered[plan.covered.length - 1].id, true);
    if (ok) openContextInfo();
  }
  function contextInfoFor(conv) {
    if (!conv || !window.ZWContext) return null;
    if (conv.mode === 'chat') {
      const msgs = (conv.messages || []).filter((m) => m && (m.role === 'user' || m.role === 'assistant') && !m.error && (String(m.content || '').trim() || (m.role === 'user' && m.images && m.images.length)));
      const est = window.ZWContext.estimateMessagesTokens(msgs);
      return { meta: { rawChat: true, estimatedTokens: est, fullTokens: est, savedTokens: 0, compressed: false, needsSummary: false, droppedImages: 0, keptImageMessages: msgs.filter((m) => m.role === 'user' && m.images && m.images.length).length, summarizeMessages: [] } };
    }
    try { return window.ZWContext.buildWorkingContext({ messages: conv.messages, contextSummary: conv.contextSummary }, { compress: D.settings.contextCompress !== false }); } catch (e) { return null; }
  }
  function contextChipHtml(conv) {
    const ctx = contextInfoFor(conv);
    if (!ctx) return '';
    const m = ctx.meta;
    const label = m.rawChat ? '原生畅聊 · 原文直通' : (conv.summaryStatus === 'generating' ? '正在生成摘要…' : (m.compressed ? '已压缩历史' : (m.needsSummary ? '长对话 · 待生成摘要' : '上下文')));
    return '<button type="button" class="context-chip' + (m.compressed ? ' compressed' : '') + '" data-action="open-context-info" title="查看本轮发给模型的上下文与 token 估算（本地完整历史不变）">' + I('archive') + label + ' · 约 ' + formatTokenCount(m.estimatedTokens) + ' tokens</button>';
  }
  function openContextInfo() {
    const conv = getActiveConv();
    if (!conv || !window.ZWContext) return;
    const ctx = contextInfoFor(conv);
    const m = ctx.meta;
    const s = conv.contextSummary;
    const pct = m.fullTokens > 0 ? Math.max(0, Math.round((m.savedTokens / m.fullTokens) * 100)) : 0;
    const sec = (title, arr) => Array.isArray(s && s[title]) && s[title].length ? '<section class="ctx-section"><h4>' + title + '</h4><ul>' + s[title].map((x) => '<li>' + esc(x) + '</li>').join('') + '</ul></section>' : '';
    const summaryHtml = s ? ('<div class="ctx-summary">' + sec('topics', '主题') + sec('facts', '已确认的结论') + sec('formulas', '关键公式（LaTeX）') + sec('mistakes', '错误与易混点') + sec('unresolved', '尚未解决') + sec('imageRefs', '图片线索') + '</div>') : '<p class="ctx-empty">还没有检查点摘要。' + (m.needsSummary ? '下一次回答完成后会自动在后台生成。' : '当历史估算超过约 16k tokens（或超过 30 条且超过 10k）时才会触发。') + '</p>';
    const body = '<div class="ctx-modal">' +
      '<div class="ctx-stats"><div><span>本地完整历史</span><b>' + rawSummaryMessages(conv).length + ' 条消息</b></div><div><span>完整历史估算</span><b>约 ' + formatTokenCount(m.fullTokens) + ' tokens</b></div><div><span>本轮实际发送估算</span><b>约 ' + formatTokenCount(m.estimatedTokens) + ' tokens</b></div><div><span>预计节省</span><b>' + (m.savedTokens > 0 ? pct + '%' : '—') + '</b></div></div>' +
      '<p class="ctx-explain">压缩只影响「发给模型的工作上下文」，<b>不改 IndexedDB 里的任何原文，不删界面消息，不设置 max_tokens</b>。本轮发送：' + (m.compressed ? '检查点摘要 + 未覆盖原文 + ' : '') + '最近原文（默认最近 6 轮）' + (m.keptImageMessages ? ' + 最近 ' + m.keptImageMessages + ' 组题目图片' : '') + '。' + (m.droppedImages ? '已省略 ' + m.droppedImages + ' 张较早图片，本地原图仍可回看。' : '') + ' 当前工作上下文估算 ' + formatTokenCount(m.estimatedTokens) + ' tokens，其中保留图片 ' + (m.keptImageMessages || 0) + ' 组。</p>' +
      '<p class="ctx-explain">摘要：' + (s ? '截止消息 <code>' + esc(String(s.throughMessageId).slice(0, 24)) + '…</code>，更新于 ' + formatShortDate(s.updatedAt) + '。' : '暂无。自动触发条件：历史估算 > 16k tokens，或超过 30 条且 > 10k tokens；摘要失败会回退完整历史，不会静默丢内容。') + (conv.summaryStatus === 'generating' ? ' 正在后台生成摘要…' : '') + '</p>' +
      '<p class="ctx-explain">' + (D.meta && Number(D.meta.lastPromptTokens) ? '上次接口实际输入：<b>' + Number(D.meta.lastPromptTokens).toLocaleString('zh-CN') + ' tokens</b>' + (Number(D.meta.lastContextEstimate) ? '（本地估算 ' + formatTokenCount(D.meta.lastContextEstimate) + '；实际值还包含系统提示、工具定义等，所以可能更高）' : '') + '。' : '还没有收到接口的 usage 数据；上方为本地估算（中文字符≈1 token、ASCII≈1/3.6、每张图≈800 tokens）。') + '</p>' +
      summaryHtml + '</div>';
    const footer = '<button type="button" class="btn primary" data-action="regen-summary">' + I('refresh') + '重新生成摘要</button>' +
      '<button type="button" class="btn soft" data-action="toggle-context-compress">' + I(D.settings.contextCompress !== false ? 'eye' : 'check') + (D.settings.contextCompress !== false ? '本轮使用完整历史' : '重新启用上下文压缩') + '</button>' +
      '<button type="button" class="btn ghost" data-action="close-modal">关闭</button>';
    openModal({ title: '本轮发送给模型的上下文', kicker: 'CONTEXT · 本地历史完整保留', body, footer, className: 'modal-wide note-modal ctx-modal-card', kind: 'generic' });
    MD.enhance($('#modalLayer'));
  }

  async function runStream(stream, payload) {
    const { conv, assistant, controller } = stream;
    const runStarted = Date.now();
    stream.phase = 'optimizing';
    clientDiag('run-start', { phase: 'optimizing', mode: conv.mode, messageCount: conv.messages.length });
    let watchdog = null;
    const armWatchdog = () => {
      if (watchdog) clearTimeout(watchdog);
      watchdog = setTimeout(() => {
        stream.abortKind = 'watchdog';
        try { controller.abort(); } catch (e) { /* ignore */ }
      }, 150000);
    };
    armWatchdog();
    try {
      if (conv.mode !== 'chat') payload = await optimizeHistoryPayload(payload, stream);
      throwIfCancelled(stream);
      stream.phase = 'encoding';
      const useJobs = !isClientMode() && Boolean(state.backend && state.backend.capabilities && state.backend.capabilities.jobs);
      let wireMessages = null, wireBody = null, wireBytes = 0;
      if (!useJobs) {
        wireMessages = toWireMessages(payload);
        wireBody = JSON.stringify({ mode: conv.mode, messages: wireMessages });
        wireBytes = new Blob([wireBody]).size;
        clientDiag('phase', { phase: 'submitting', bytes: wireBytes, messageCount: wireMessages.length, elapsedMs: Date.now() - runStarted });
        armWatchdog();
        assistant.statusText = '正在发送上下文（约 ' + (wireBytes / 1048576).toFixed(1) + ' MB）…';
        scheduleStreamPaint(stream);
        throwIfCancelled(stream);
      }
      if (useJobs) {
        if (watchdog) { clearTimeout(watchdog); watchdog = null; }
        throwIfCancelled(stream);
        stream.phase = 'uploading';
        // 1) 先以 32KiB 原始二进制分块上传所有「较早图片已降采样后的」最终图片；服务器按 SHA-256 去重并返回 uploadId
        const dataUrlToId = new Map();
        const uploadItems = [];
        const seenDataUrls = new Set();
        let imageCount = 0;
        for (const m of payload) {
          if (m.role !== 'user' || !m.images || !m.images.length) continue;
          for (const img of m.images) {
            imageCount++;
            const d = img.dataUrl;
            if (!d || seenDataUrls.has(d)) continue;
            seenDataUrls.add(d);
            const cachedId = state.uploadIdCache.get(d);
            if (cachedId) { dataUrlToId.set(d, cachedId); continue; }
            const parsed = dataUrlToBytes(d);
            uploadItems.push({ dataUrl: d, bytes: parsed.bytes, mime: parsed.mime });
          }
        }
        clientDiag('phase', { phase: 'uploading', imageCount, messageCount: payload.length, elapsedMs: Date.now() - runStarted });
        if (uploadItems.length) {
          assistant.statusText = '正在分块上传图片…'; scheduleStreamPaint(stream);
          const uploaded = await ensureUploads(uploadItems, stream, (done, total, dc, tc) => '正在分块上传图片（' + done + '/' + total + '，分块 ' + Math.min(dc, tc) + '/' + tc + '）…');
          uploadItems.forEach((it, i) => { const id = uploaded[i] || it.id; dataUrlToId.set(it.dataUrl, id); state.uploadIdCache.set(it.dataUrl, id); });
        }
        const refMessages = [];
        for (const m of payload) {
          const item = { role: m.role, content: m.content || '' };
          if (m.role === 'user' && m.images && m.images.length) {
            item.images = m.images.map((img) => {
              const uploadId = dataUrlToId.get(img.dataUrl);
              if (!uploadId) throw new Error('图片上传引用缺失，请重试。');
              return { uploadId };
            });
          }
          refMessages.push(item);
        }
        // 2) 纯文字 + uploadId 引用的请求如果仍超过 64KiB（例如 108k 字长对话），把整份请求 JSON 也分块上传
        const requestPayload = { mode: conv.mode, messages: refMessages };
        const reqJson = JSON.stringify(requestPayload);
        const reqBytes = new TextEncoder().encode(reqJson);
        const jobBody = { clientRequestId: stream.requestId || ('req_' + uid('r')) };
        let wireTransport = 'inline';
        if (reqBytes.length > 65536) {
          stream.phase = 'uploading';
          assistant.statusText = '正在分块上传长对话文字（约 ' + (reqBytes.length / 1048576).toFixed(1) + ' MB）…'; scheduleStreamPaint(stream);
          const pids = await ensureUploads([{ bytes: reqBytes, mime: 'application/json' }], stream, (done, total, dc, tc) => '正在分块上传长对话文字（分块 ' + Math.min(dc, tc) + '/' + tc + '）…');
          jobBody.payloadId = pids[0];
          wireTransport = 'payloadId';
        } else {
          jobBody.mode = conv.mode;
          jobBody.messages = refMessages;
        }
        const bodyStr = JSON.stringify(jobBody);
        const bodyBytes = new TextEncoder().encode(bodyStr).length;
        stream.phase = 'submitting';
        assistant.statusText = '分块上传完成，正在提交后台任务…'; scheduleStreamPaint(stream);
        clientDiag('phase', { phase: 'submitting', bytes: bodyBytes, messageCount: refMessages.length, imageCount, transport: wireTransport, elapsedMs: Date.now() - runStarted });
        // 3) 提交只有几十~几百字节的引用：网络抖动自动重试；同一个 clientRequestId 由服务端幂等返回同一个 jobId
        let res = null, data = null, lastErr = null;
        for (let attempt = 0; attempt < 3; attempt++) {
          throwIfCancelled(stream);
          try {
            res = await timedFetch(apiUrl('jobs/chat'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: bodyStr }, 20000, stream);
            data = await res.json().catch(() => null);
            if (res.ok && data && data.ok) break;
            const code = (data && data.error && data.error.code) || 'http_error';
            const err = new Error((data && data.error && data.error.message) || ('请求失败（HTTP ' + res.status + '）'));
            err.code = code;
            if (code === 'upload_missing' || code === 'upload_type') { state.uploadedIds.clear(); state.uploadIdCache.clear(); throw err; }
            if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) throw err;
            lastErr = err; res = null; data = null;
          } catch (err) {
            if (err && err.name === 'AbortError') throw err;
            if (stream.cancelRequested || stream.abortKind === 'user' || controller.signal.aborted) throwIfCancelled(stream);
            if (err && ['upload_missing', 'upload_type', 'bad_request', 'invalid_request', 'too_large'].includes(err.code)) throw err;
            lastErr = err; res = null; data = null;
          }
          if (attempt < 2) await sleep(800 * (attempt + 1) + Math.floor(Math.random() * 300));
        }
        if (!res || !res.ok || !data || !data.ok) {
          const err = lastErr || new Error('提交后台任务失败，请点重试（已上传的分块会自动复用）。');
          if (!err.code) err.code = 'submit_failed';
          throw err;
        }
        const job = data.job;
        // 提交期间用户已经点了停止/删除/清空：电脑端可能已经创建任务，必须补发取消，不能留下孤儿任务
        if (stream.cancelRequested || stream.abortKind === 'user' || controller.signal.aborted) {
          try { await fetch(apiUrl('jobs/' + encodeURIComponent(job.id) + '/cancel'), { method: 'POST' }); } catch (e) { /* 下一轮由任务清理/过期处理 */ }
          const ae = new Error('已停止生成。'); ae.name = 'AbortError'; ae.code = 'aborted'; throw ae;
        }
        stream.jobId = job.id;
        assistant.jobId = job.id;
        rememberPendingJob(job.id, conv.id, assistant.id);
        stream.phase = 'persisting';
        runningJobs.set(job.id, stream);
        jobByConv.set(conv.id, stream);
        applyJobSnapshot(stream, job);
        // jobId 已同步写入轻量 localStorage 索引；整库保存放到后台异步做，绝不阻塞轮询/停止/刷新接续
        persistSoon(30);
        stream.phase = 'polling';
        clientDiag('job-created', { phase: 'polling', jobId: job.id, bytes: bodyBytes, transport: wireTransport, elapsedMs: Date.now() - runStarted });
        renderSidebar();
        const finalJob = await waitForJob(stream);
        delete assistant.jobId;
        stream.done = { type: 'done', model: finalJob.model, usage: finalJob.usage, finishReason: finalJob.finishReason, latencyMs: finalJob.latencyMs };
      } else if (isClientMode()) {
        const clientCfg = window.ZWClientAI.loadConfig();
        await window.ZWClientAI.streamChat({
          cfg: clientCfg,
          mode: conv.mode,
          messages: wireMessages,
          signal: controller.signal,
          onEvent: (ev) => { armWatchdog(); handleStreamEvent(ev, stream); },
        });
      } else {
        const res = await fetch(apiUrl('chat'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: wireBody,
          signal: controller.signal,
        });
        if (!res.ok) {
          let data = null;
          try { data = await res.json(); } catch (e) { /* ignore */ }
          const err = new Error((data && data.error && data.error.message) || ('请求失败（HTTP ' + res.status + '）'));
          err.code = (data && data.error && data.error.code) || 'http_error';
          throw err;
        }
        if (!res.body) throw new Error('服务没有返回数据流，请重试。');
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let fatal = null;
        const consume = (line) => {
          const t = line.trim();
          if (!t) return;
          let ev;
          try { ev = JSON.parse(t); } catch (e) { return; }
          try { handleStreamEvent(ev, stream); }
          catch (err) { fatal = err; }
        };
        try {
          while (!fatal) {
            const { value, done } = await reader.read();
            armWatchdog();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            let nl;
            while ((nl = buffer.indexOf('\n')) >= 0) {
              const line = buffer.slice(0, nl);
              buffer = buffer.slice(nl + 1);
              consume(line);
              if (fatal) break;
            }
          }
          if (!fatal) {
            buffer += decoder.decode();
            if (buffer.trim()) consume(buffer);
          }
        } finally {
          try { await reader.cancel(); } catch (e) { /* closed */ }
        }
        if (fatal) throw fatal;
      }
      if (stream.done) {
        if (stream.done.model) assistant.model = String(stream.done.model);
        if (stream.done.usage && typeof stream.done.usage === 'object') assistant.usage = stream.done.usage;
        if (Number.isFinite(Number(stream.done.latencyMs))) assistant.latencyMs = Number(stream.done.latencyMs);
        if (stream.done.finishReason) assistant.finishReason = String(stream.done.finishReason);
        state.upstreamStatus = { ok: true, at: Date.now() };
      } else if (assistant.content) {
        // 传输在服务端 done 事件前结束：保留已收到内容，但明确标记为不完整，避免数学推导被误当作最终答案
        assistant.finishReason = 'incomplete';
        state.upstreamStatus = { ok: true, at: Date.now() };
      } else {
        throw new Error('连接提前结束，没有收到回答，请重试。');
      }
      if (!assistant.content) throw new Error('模型没有返回正文，请重试。');
    } catch (err) {
      assistant.statusText = '';
      clientDiag('run-error', { phase: stream.phase || 'unknown', code: (err && err.code) || '', name: (err && err.name) || '', message: (err && err.message) || '', stack: (err && err.stack) || '', elapsedMs: Date.now() - runStarted });
      if (stream.abortKind === 'watchdog') {
        assistant.error = '长时间没有收到任何响应，连接可能已断开，已自动停止。请点击「重试」。';
        assistant.errorCode = 'timeout';
        state.upstreamStatus = { ok: false, message: assistant.error, code: 'timeout', at: Date.now() };
      } else if (controller.signal.aborted || (err && err.name === 'AbortError')) {
        if (assistant.content || assistant.reasoning) {
          assistant.stopped = true;
        } else {
          const idx = conv.messages.findIndex((m) => m.id === assistant.id);
          if (idx >= 0) conv.messages.splice(idx, 1);
        }
      } else {
        assistant.error = (err && err.message) || '生成失败，请重试。';
        assistant.errorCode = (err && err.code) || 'error';
        if (['auth', 'no_key', 'forbidden', 'balance', 'network', 'timeout', 'rate_limit', 'upstream', 'cors_or_network'].includes(assistant.errorCode)) {
          state.upstreamStatus = { ok: false, message: assistant.error, code: assistant.errorCode, at: Date.now() };
        }
      }
    } finally {
      if (watchdog) { clearTimeout(watchdog); watchdog = null; }
      if (stream.jobId) {
        forgetPendingJob(stream.jobId);
        runningJobs.delete(stream.jobId);
        if (assistant.jobId) delete assistant.jobId;
      }
      if (jobByConv.get(conv.id) === stream) jobByConv.delete(conv.id);
      if (stream.rafId) { try { cancelAnimationFrame(stream.rafId); } catch (e) { /* ignore */ } stream.rafId = 0; stream.paintScheduled = false; }
      if (activeStream === stream) activeStream = null;
      if (D.conversations.includes(conv)) {
        conv.updatedAt = Date.now();
        persistSoon(20);
      }
      renderTopbar();
      renderSidebar();
      if (state.page === 'chat' && D.activeId === conv.id) renderChatPage();
      if (!assistant.error) {
        if (assistant.usage && Number.isFinite(Number(assistant.usage.prompt_tokens))) {
          D.meta.lastPromptTokens = Number(assistant.usage.prompt_tokens); D.meta.lastPromptAt = Date.now();
          if (stream.contextMeta && Number.isFinite(Number(stream.contextMeta.estimatedTokens))) D.meta.lastContextEstimate = Number(stream.contextMeta.estimatedTokens);
        }
        clientDiag('run-done', { phase: 'done', jobId: stream.jobId || '', elapsedMs: Date.now() - runStarted, contentChars: assistant.content ? assistant.content.length : 0 });
        maybeGenerateSummary(conv, stream.contextMeta);
      }
    }
  }
  function stopStream() {
    if (activeStream) {
      activeStream.cancelRequested = true;
      activeStream.abortKind = 'user';
      activeStream.controller.abort();
      if (activeStream.jobId) {
        const stream = activeStream;
        fetch(apiUrl('jobs/' + encodeURIComponent(stream.jobId) + '/cancel'), { method: 'POST' })
          .catch(() => {})
          .finally(() => { try { if (stream.jobPollNow) stream.jobPollNow(); } catch (e) { /* ignore */ } });
      }
      const btn = $('#sendBtn');
      if (btn) btn.disabled = true;
      showToast('正在停止…');
    }
  }
  function regenerate(msgId) {
    clientDiag('regenerate-click', { phase: activeStream ? 'busy' : 'ok', messageCount: (getActiveConv() && getActiveConv().messages.length) || 0 });
    if (activeStream) { showToast('正在生成中，请稍候，或先点停止。'); return; }
    const pre = preflightError();
    if (pre) { showToast(pre, 'error'); if (state.backend && !state.backend.config.hasKey) openSettingsModal(); return; }
    const conv = getActiveConv();
    if (!conv) return;
    const idx = conv.messages.findIndex((m) => m.id === msgId && m.role === 'assistant');
    if (idx < 0 || idx !== conv.messages.length - 1) { showToast('只能重新生成最后一条回答。'); return; }
    conv.messages.splice(idx, 1);
    if (!conv.messages.length || conv.messages[conv.messages.length - 1].role !== 'user') { showToast('找不到对应的问题，请重新提问。'); return; }
    state.autoScroll = true;
    renderAssistantStart(conv);
  }
  async function continueInNewConversation(convId) {
    if (activeStream) { showToast('正在生成中，请稍候，或先点停止。'); return; }
    const source = getConv(convId);
    if (!source) return;
    const msgs = source.messages || [];
    // 只取「最后一条成功的 assistant 上下文 + 之后的用户消息（含最近一轮题目图片）」，开一个干净的新对话继续；
    // 原对话和全部历史完全不动，也不会丢任何内容。
    let lastAssistant = -1;
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i].role === 'assistant' && !msgs[i].error && msgs[i].content) { lastAssistant = i; break; }
    }
    const start = lastAssistant >= 0 ? lastAssistant : Math.max(0, msgs.length - 4);
    const seed = [];
    for (let i = start; i < msgs.length; i++) {
      const m = msgs[i];
      if (m.role === 'assistant') {
        if (m.error || !m.content) continue;
        seed.push({ id: uid('msg'), role: 'assistant', content: m.content, createdAt: Date.now(), model: m.model || 'gpt-6.3-astra' });
      } else if (m.role === 'user') {
        seed.push({
          id: uid('msg'), role: 'user', content: m.content || '', createdAt: Date.now(),
          ...(m.images && m.images.length ? { images: m.images.map((img) => ({ id: uid('img'), name: img.name || '题目图片', dataUrl: img.dataUrl, width: img.width || 0, height: img.height || 0, ...(img.ctxDataUrl ? { ctxDataUrl: img.ctxDataUrl } : {}) })) } : {}),
        });
      }
    }
    while (seed.length && seed[seed.length - 1].role !== 'user') seed.pop();
    if (!seed.length || seed[seed.length - 1].role !== 'user') { showToast('没有找到可继续的问题，请重新提问。'); return; }
    const conv = {
      id: uid('conv'), title: ('继续 · ' + (source.title || '新对话')).slice(0, 80), mode: source.mode === 'chat' ? 'chat' : 'solve', pinned: false,
      createdAt: Date.now(), updatedAt: Date.now(), messages: seed,
    };
    D.conversations.unshift(conv);
    D.activeId = conv.id;
    D.settings.mode = conv.mode;
    state.page = 'chat';
    state.autoScroll = true;
    state.symbolsOpen = false;
    activeStream = null;
    state.threadLimits.set(conv.id, 8);
    closeSidebar();
    persistSoon();
    renderTopbar(); renderSidebar(); renderChatPage();
    clientDiag('continue-new', { phase: 'start', messageCount: source.messages.length, imageCount: seed.reduce((n, m) => n + (m.images ? m.images.length : 0), 0) });
    renderAssistantStart(conv);
  }
  async function copyText(text) {
    const value = String(text == null ? '' : text);
    try {
      if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(value); return true; }
    } catch (e) { /* fallback below */ }
    try {
      const ta = document.createElement('textarea');
      ta.value = value;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed'; ta.style.left = '-9999px'; ta.style.top = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (e) { return false; }
  }

  /* ---------------- 错题本 ---------------- */
  /* ---------------- 我的学习：跨对话长期记忆（v1.8.0，按 GPT 架构设计第一阶段） ---------------- */
  function renderLearningPage() {
    const main = $('#mainContent'); if (!main) return;
    if (!window.ZWMemory) { main.innerHTML = '<div class="notes-page"><div class="notes-wrap"><p class="muted">学习记忆模块未加载。</p></div></div>'; return; }
    const M = window.ZWMemory; M.syncLearningEvents(D);
    const enabled = Boolean(D.settings.memoryEnabled);
    const p = D.learner.profile || {};
    const concepts = (D.memory.conceptStates || []).slice().sort((a, b) => (b.failed + b.hinted + b.independent) - (a.failed + a.hinted + a.independent));
    const nowTs = Date.now();
    const evaluated = concepts.map((c) => ({ ...c, evaluation: M.evaluateConceptState(c, nowTs) }));
    const dueConcepts = evaluated.filter((c) => c.evaluation.reviewDue);
    const patterns = D.memory.mistakePatterns || [];
    const candidates = (D.memory.events || []).filter((e) => e.status === 'candidate');
    const episodes = (D.memory.episodes || []).slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    const events = (D.memory.events || []).slice(-8).reverse();
    const conceptCards = evaluated.length ? '<div class="memory-grid">' + evaluated.map((c) => '<article class="memory-card"><div class="memory-card-top"><b>' + esc(M.conceptLabel(c.conceptId)) + '</b><span class="memory-status ' + esc(c.evaluation.effectiveState) + '">' + esc(c.evaluation.effectiveLabel) + '</span></div><div class="memory-counts"><span>阶段：' + esc(c.evaluation.stageLabel) + '</span><span>独立做对 ' + c.independent + '</span><span>提示后会 ' + c.hinted + '</span><span>不会 ' + c.failed + '</span>' + (c.reported ? '<span>主动困难 ' + c.reported + '</span>' : '') + '</div><small class="memory-meta">上次独立验证：' + (c.lastVerifiedAt ? esc(formatShortDate(c.lastVerifiedAt)) + ' · 连续 ' + (c.verificationStreak || 0) + ' 次' : '未知（不推测遗忘）') + (c.prerequisites && c.prerequisites.length ? ' · 前置：' + esc(c.prerequisites.map(M.conceptLabel).join('、')) : '') + '</small>' + (c.evaluation.reviewReason ? '<small class="memory-meta warn">' + esc(c.evaluation.reviewReason) + '</small>' : '') + '<ul class="memory-evidence">' + c.evidence.slice().reverse().map((e) => '<li>' + esc(formatShortDate(e.at)) + ' · ' + esc(e.result === 'good' && !e.hintUsed ? '独立做对' : (e.result === 'hard' || e.hintUsed ? '提示/解析后会' : '不会')) + (e.errorTag ? ' · ' + esc(M.ERROR_LABELS[e.errorTag] || e.errorTag) : '') + '</li>').join('') + '</ul></article>').join('') + '</div>'
      : '<div class="memory-empty">还没有学习证据。完成错题复习并标注错因后，知微会按知识点汇总你的独立完成、提示后会、不会等真实记录；或点击上方「重新分析本地记录」。</div>';
    const dueHtml = dueConcepts.length ? '<div class="memory-due-list">' + dueConcepts.map((c) => '<div class="memory-due-row"><div><b>' + esc(M.conceptLabel(c.conceptId)) + '</b><small>' + esc(c.evaluation.reviewReason) + ' · 上次独立验证 ' + esc(formatShortDate(c.lastVerifiedAt)) + ' · 前置：' + esc((c.prerequisites || []).map(M.conceptLabel).join('、') || '无') + '（重新验证只进入学习对话，不会直接改掌握状态）</small></div><button type="button" class="btn tiny primary" data-action="revalidate-concept" data-id="' + esc(c.conceptId) + '">重新验证</button></div>').join('') + '</div>' : '';
    const patternHtml = patterns.length ? '<div class="memory-patterns">' + patterns.map((m) => '<div class="memory-pattern"><b>' + esc(m.label) + '</b><span>' + m.count + ' 次证据</span><small>涉及：' + esc(m.conceptIds.map(M.conceptLabel).join('、') || '未关联知识点') + '</small></div>').join('') + '</div>' : '<div class="memory-empty small">暂无重复错因模式（需要至少出现在复习记录中并选择错因）。</div>';
    const eventHtml = events.length ? '<ul class="memory-events">' + events.map((e) => '<li><code>' + esc(e.sourceKey) + '</code><span>复习结果：' + esc(e.observation.result === 'good' && !e.observation.hintUsed ? '独立做对' : (e.observation.result === 'hard' || e.observation.hintUsed ? '提示/解析后会' : '不会')) + ' · 知识点：' + esc(e.conceptIds.map(M.conceptLabel).join('、')) + ' · ' + esc(formatShortDate(e.occurredAt)) + '</span></li>').join('') + '</ul>' : '<div class="memory-empty small">还没有学习事件。事件由复习日志确定性生成，带 sourceKey 幂等，不会重复计入。</div>';
    const candHtml = candidates.length ? '<div class="memory-candidates">' + candidates.map((e) => {
      const kind = e.type === 'goal_declared' ? '可能的学习目标' : (e.type === 'preference_stated' ? '可能的学习偏好' : '可能的学习困难');
      const srcConv = e.source && e.source.convId;
      return '<div class="memory-candidate"><div><b>' + (e.provenance === 'ai' ? '<span class="memory-ai-tag">AI 提取</span>' : '<span class="memory-rule-tag">本地规则</span>') + esc(kind) + (e.conceptIds && e.conceptIds.length ? ' · ' + esc(e.conceptIds.map(M.conceptLabel).join('、')) : '') + '</b><p>' + esc(e.observation.note || e.value || '') + '</p>' + (e.evidence ? '<small>证据原文：「' + esc(e.evidence) + '」' + (e.confidence ? ' · 置信度 ' + e.confidence : '') + '</small>' : '') + '<small>来源：对话消息 ' + esc(e.source && e.source.messageId || '') + (srcConv ? ' <button type="button" class="link-btn memory-source-link" data-action="open-source-conv" data-conv-id="' + esc(srcConv) + '">查看来源对话</button>' : '') + ' · 需你确认后才会生效</small></div><div class="memory-candidate-actions"><button type="button" class="btn tiny soft" data-action="memory-candidate" data-id="' + esc(e.id) + '" data-decision="confirm">确认</button><button type="button" class="btn tiny ghost" data-action="memory-candidate" data-id="' + esc(e.id) + '" data-decision="delete">忽略并删除</button></div></div>';
    }).join('') + '</div>' : '<div class="memory-empty small">暂无候选记忆。可先用「分析历史对话（本地）」确定性提取，或对某个对话手动点「AI 深度分析」理解隐含困难/目标/偏好（AI 只提议，必须你确认）。</div>';
    const epHtml = episodes.length ? '<div class="memory-episodes">' + episodes.slice(0, 12).map((e) => '<div class="memory-episode"><b>' + esc(e.summary) + '</b><small>来源对话：' + esc(e.source && e.source.convId || '') + ' · 更新 ' + esc(formatShortDate(e.updatedAt || e.createdAt)) + ' · 仅作低置信经历线索</small></div>').join('') + '</div>' : '<div class="memory-empty small">还没有学习经历。启用记忆后点击「分析历史对话」，可以逐步处理所有已有对话；来源未变化的对话不会重复分析。</div>';
    const aiConvs = (D.conversations || []).filter((c) => (c.messages || []).some((m) => m && (m.role === 'user' || m.role === 'assistant') && !m.error && String(m.content || '').trim())).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, 10);
    const aiHtml = aiConvs.length ? '<div class="memory-ai-list">' + aiConvs.map((c) => { const st = state.aiAnalysis[c.id]; const running = st && st.status === 'running'; return '<div class="memory-ai-row"><div><b>' + esc(c.title || '未命名对话') + '</b><small>' + (st ? esc(st.message || st.status) : '手动触发 · 仅发送该对话必要文字，不发送图片/附件/记忆档案') + '</small></div><button type="button" class="btn tiny ' + (st && st.status === 'error' ? 'soft' : 'ghost') + '" data-action="ai-analyze-conversation" data-conv-id="' + esc(c.id) + '"' + (running || !enabled ? ' disabled' : '') + '>' + (running ? '分析中…' : (st && st.status === 'error' ? '失败，重试' : 'AI 深度分析')) + '</button></div>'; }).join('') + '</div>' : '<div class="memory-empty small">还没有可分析的对话。</div>';
    const plan = M.generateLearningPlan(D, { now: nowTs, minutes: D.settings.studyMinutes || 20 });
    const planTypeLabel = { review: '闭卷复习', verify: '独立验证', repair: '纠偏/补前置', practice: '练习', continue: '继续学习' };
    const planStatusLabel = { proposed: '待接受', accepted: '已接受', completed: '已完成', skipped: '已跳过' };
    const planHtml = plan.items.length ? '<div class="memory-plan-list">' + plan.items.map((it) => '<div class="memory-plan-item ' + esc(it.status) + '"><div><div class="memory-plan-top"><span class="memory-plan-type">' + esc(planTypeLabel[it.type] || it.type) + '</span><b>' + esc(it.title) + '</b><em>约 ' + it.estimatedMinutes + ' 分钟</em></div><small>原因：' + esc(it.reason) + '</small><div class="memory-plan-actions">' + (it.status !== 'completed' && it.status !== 'skipped' ? '<button type="button" class="btn tiny primary" data-action="plan-start" data-id="' + esc(it.id) + '" data-type="' + esc(it.type) + '" data-target="' + esc(it.targetIds.join('+')) + '">开始</button>' : '') + (it.status === 'proposed' ? '<button type="button" class="btn tiny soft" data-action="plan-item-action" data-id="' + esc(it.id) + '" data-status="accepted">接受</button>' : '') + (it.status !== 'completed' && it.status !== 'skipped' ? '<button type="button" class="btn tiny soft" data-action="plan-item-action" data-id="' + esc(it.id) + '" data-status="completed">完成</button><button type="button" class="btn tiny ghost" data-action="plan-item-action" data-id="' + esc(it.id) + '" data-status="skipped">今天跳过</button>' : '') + '<span class="memory-plan-status">' + esc(planStatusLabel[it.status] || it.status) + '</span></div></div></div>').join('') + '</div>' : '<div class="memory-empty small">今天暂无待安排的到期复习/验证/纠偏任务；完成错题复习或留下学习记录后，这里会自动生成 3~5 个有限、有依据的本地建议。</div>';
    const metrics = M.learningMetrics(D, { now: nowTs, days: 7 });
    const metricCard = (label, value, detail) => '<div class="memory-metric"><span>' + esc(label) + '</span><b>' + esc(value) + '</b><small>' + esc(detail) + '</small></div>';
    const metricsHtml = '<div class="memory-metrics-grid">' +
      metricCard('近 7 天首答独立做对率', metrics.rates.firstIndependent, metrics.firstIndependent + ' / ' + metrics.firstAttempts + ' 题（每题每日只看首答）') +
      metricCard('近 7 天独立做对占比', metrics.rates.independentRate, metrics.independent + ' / ' + metrics.attempts + ' 次复习尝试（含重做）') +
      metricCard('近 7 天提示依赖率', metrics.rates.hintDependency, metrics.hinted + ' / ' + metrics.attempts + ' 次使用提示') +
      metricCard('稳定知识点', String(metrics.stageCounts.stable), '至少两次跨日独立做对；阶段分布：未知 ' + metrics.stageCounts.unknown + ' / 接触 ' + metrics.stageCounts.learning + ' / 练习 ' + metrics.stageCounts.practicing + ' / 独立 ' + metrics.stageCounts.independent + ' / 稳定 ' + metrics.stageCounts.stable) +
      metricCard('待重新验证', String(metrics.dueVerifications), '达到 14/30 天验证周期的知识点') +
      metricCard('当前到期复习', String(metrics.dueReviews), '到期且未掌握的错题卡（实时快照）') + '</div>' +
      '<details class="memory-metric-defs"><summary>指标口径与数据来源（可追溯）</summary><ul><li>统计窗口：' + esc(formatFullDate(metrics.windowStart)) + ' → ' + esc(formatFullDate(metrics.windowEnd)) + '（近 ' + metrics.windowDays + ' 天）</li><li>数据来源：本地 ' + esc(metrics.sources.join('、')) + '</li>' + Object.values(metrics.definitions).map((d) => '<li>' + esc(d) + '</li>').join('') + '</ul></details>';
    const subjName = { linear_algebra: '线性代数', calculus: '高等数学', probability: '概率统计' };
    const mapIds = [...new Set([...M.CONCEPTS.map((c) => c.id), ...(D.memory.conceptStates || []).map((c) => c.conceptId)])];
    const mapHtml = '<div class="memory-map-groups">' + Object.keys(subjName).map((subj) => { const ids = M.CONCEPTS.filter((c) => c.subject === subj).map((c) => c.id); if (!ids.length) return ''; return '<div class="memory-map-group"><h4>' + esc(subjName[subj]) + '</h4><div class="memory-map-grid">' + ids.map((cid) => { const d = M.conceptDetail(D, cid, nowTs); const c = d.state; const noteCount = d.relatedNotes.length; return '<button type="button" class="memory-map-node stage-' + esc(d.evaluation.stage) + (d.evaluation.reviewDue ? ' due' : '') + '" data-action="open-concept-detail" data-id="' + esc(cid) + '"><b>' + esc(d.label) + '</b><small>阶段：' + esc(d.evaluation.stageLabel) + (d.evaluation.reviewDue ? ' · 待重新验证' : '') + ' · 错题 ' + noteCount + ' · 证据 ' + (c.independent + c.hinted + c.failed + c.reported) + '</small><small>前置：' + esc((d.prerequisites.map(M.conceptLabel).join('、') || '无')) + '</small></button>'; }).join('') + '</div></div>'; }).join('') + '</div>';
    main.innerHTML = '<div class="notes-page"><div class="notes-wrap memory-page">' +
      '<section class="notes-hero"><div class="notes-hero-copy"><span class="kicker">LEARNING MEMORY · 以学习者为中心</span><h2>知微<em>如何理解你。</em></h2><p>这不是聊天记录，而是从所有对话与复习证据中积累的学习档案。它只用于调整教学背景：当前题原文与本轮要求永远优先；不由模型直接修改你的画像。默认关闭，开启后才向模型发送相关背景。</p></div>' +
      '<div class="notes-stats"><div class="note-stat"><span>记忆状态</span><b>' + (enabled ? '已开启' : '已关闭') + '</b></div><div class="note-stat"><span>学习事件</span><b>' + (D.memory.events || []).length + '</b></div><div class="note-stat"><span>知识点</span><b>' + concepts.length + '</b></div><div class="note-stat"><span>待重新验证</span><b>' + dueConcepts.length + '</b></div></div></section>' +
      '<div class="review-toolbar"><button type="button" class="btn ' + (enabled ? 'soft' : 'primary') + '" data-action="toggle-learning-memory">' + I('spark') + (enabled ? '暂停跨对话记忆' : '启用跨对话记忆') + '</button><button type="button" class="btn soft" data-action="analyze-history-memory"' + (enabled ? '' : ' disabled') + '>' + I('book') + '分析历史对话（本地）</button><button type="button" class="btn soft" data-action="rebuild-learning-memory">' + I('refresh') + '重新分析复习记录</button><button type="button" class="btn ghost danger" data-action="clear-learning-memory">' + I('trash') + '清空学习记忆</button></div>' +
      '<p class="review-footnote">历史分析当前采用 GPT 设计的「路径 A：本地确定性提取」——只扫描已有对话标题、用户自述和目标/困难关键词，生成低置信学习经历与候选记忆；不调用模型、不上传历史原文、不把 AI 的回答当证据，未匹配知识点的对话不会硬贴标签。候选记忆必须由你确认后才生效，忽略/删除会写入屏蔽记录，重新分析不会复活。</p>' +
      '<section class="memory-section"><h3>' + I('clock') + ' 今日学习建议（本地规则，不调用模型）</h3><div class="memory-plan-head"><span>建议学习时长：约 ' + plan.estimatedMinutes + ' 分钟（预算 ' + plan.minutes + ' 分钟）</span><div class="seg-control">' + [10, 20, 30].map((m) => '<button type="button" class="' + ((D.settings.studyMinutes || 20) === m ? 'active' : '') + '" data-action="set-study-minutes" data-minutes="' + m + '">' + m + ' 分钟</button>').join('') + '</div></div>' + planHtml + '<p class="review-footnote">优先级：已到期且影响当前目标的复习 > 近期重复关键错因 > 阻碍学习的前置知识 > 待独立验证 > 继续最近学习。最多 5 项、适配所选时长；不构造无限待办；AI 离线也能生成。</p></section>' +
      '<section class="memory-section"><h3>' + I('calculator') + ' 学习指标（近 ' + metrics.windowDays + ' 天 · 每个数字可追溯口径）</h3>' + metricsHtml + '</section>' +
      '<section class="memory-section"><h3>我的目标与讲解偏好（由我确认，优先于推断）</h3><div class="memory-form"><label><span>学习目标</span><input id="learningGoal" type="text" maxlength="200" placeholder="例如：线性代数期末能独立做出二次型大题" value="' + esc(p.goal || '') + '"></label><label><span>考试日期</span><input id="learningDate" type="date" value="' + esc(p.examDate || '') + '"></label><label><span>讲解偏好</span><input id="learningPreference" type="text" maxlength="240" placeholder="例如：先用反例讲清定理条件，再给 formal 推导" value="' + esc(p.preference || '') + '"></label><button type="button" class="btn primary" data-action="save-learning-memory">' + I('check') + '保存到学习档案</button></div></section>' +
      '<section class="memory-section"><h3>待重新验证（' + dueConcepts.length + '）</h3>' + (dueHtml || '<div class="memory-empty small">目前没有超过验证周期的知识点。独立答对 1~2 次后 14 天待验证；连续独立答对 3 次后 30 天待验证；时间流逝不会直接判定遗忘。</div>') + '</section>' +
      '<section class="memory-section"><h3>知识掌握证据（不显示虚假百分比，只列可追溯证据）</h3>' + conceptCards + '</section>' +
      '<section class="memory-section"><h3>知识地图（列表视图 · 点击查看证据与关联）</h3>' + mapHtml + '</section>' +
      '<section class="memory-section"><h3>错因模式（来自复习日志，不由模型猜测）</h3>' + patternHtml + '</section>' +
      '<section class="memory-section"><h3>候选记忆（需你确认 · ' + candidates.length + ' 条）</h3>' + candHtml + '</section>' +
      '<section class="memory-section"><h3>学习经历 · 来自所有对话的本地索引（' + episodes.length + ' 段）</h3>' + epHtml + '</section>' +
      '<section class="memory-section"><h3>AI 深度分析（手动逐对话 · 默认不自动扫描）</h3><p class="review-footnote" style="margin-top:0">首次使用会先说明发送范围并征求同意；仅调用电脑端 /api/memory/extract，不发送图片、附件或完整记忆档案，服务端不持久化原文。AI 只产生候选，确认前不影响教学；无效/低置信/隐私/伪造来源的结果会被丢弃。</p>' + aiHtml + '</section>' +
      '<section class="memory-section"><h3>最近学习事件（幂等 sourceKey）</h3>' + eventHtml + '</section>' +
      '<p class="review-footnote">隐私：所有对话、错题、学习事件与记忆只保存在本机 IndexedDB，随 JSON 备份导出；开启后只把与当前问题相关的目标/偏好/证据摘要注入当前对话上下文，不把所有聊天记录上传。关闭记忆后下一轮不再发送（当前正在发送的请求不受影响）。清空会移除学习档案与记忆事件，但对话、错题和复习记录保持不变；重新分析可再次生成。</p>' +
      '</div></div>';
    const rp = $('.memory-page'); if (rp) rp.scrollTop = 0;
  }
  function startRevalidation(conceptId) {
    if (!window.ZWMemory) return;
    const label = window.ZWMemory.conceptLabel(conceptId);
    const conv = [...D.conversations].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).find((c) => {
      const text = (c.title || '') + ' ' + (c.messages || []).filter((m) => m.role === 'user' && !m.error).slice(-4).map((m) => m.content || '').join(' ');
      return window.ZWMemory.detectConcepts(text).includes(conceptId);
    });
    if (conv) {
      switchConversation(conv.id);
      const ta = $('#composer');
      if (ta) { ta.value = '请针对「' + label + '」先出 1 道题，先不要给答案；等我独立完成后再核对，不要直接修改掌握状态。'; ta.dispatchEvent(new Event('input', { bubbles: true })); ta.focus(); }
      showToast('已进入相关学习对话，可编辑后发送重新验证请求（不会直接修改掌握状态）。');
      return;
    }
    startNewChat('solve');
    const ta = $('#composer');
    if (ta) { ta.value = '请针对「' + label + '」先出 1 道题，先不要给答案；等我独立完成后再核对，不要直接修改掌握状态。'; ta.dispatchEvent(new Event('input', { bubbles: true })); ta.focus(); }
    showToast('已打开新的学习对话，可编辑后发送重新验证请求（不会直接修改掌握状态）。');
  }
  async function analyzeConversationWithAI(convId) {
    if (!window.ZWMemory) return;
    if (!D.settings.memoryEnabled) { showToast('请先启用跨对话记忆，再使用 AI 深度分析。', 'info'); return; }
    const conv = (D.conversations || []).find((c) => c.id === convId); if (!conv) return;
    if (state.aiAnalysis[convId] && state.aiAnalysis[convId].status === 'running') return;
    if (!D.settings.memoryAiConsent) {
      confirmDialog({ title: '允许 AI 深度分析这个对话？', message: '将仅发送该对话最近最多 30 条、12000 字符内的必要文字（不含图片、附件、其他对话或完整记忆档案）到电脑端配置的模型，提取候选学习困难/目标/偏好。服务端不保存这次请求原文；结果只是候选，必须你确认后才生效。', confirmLabel: '同意并分析', onConfirm: () => { D.settings.memoryAiConsent = true; persistSoon(); closeModal(); analyzeConversationWithAI(convId); } });
      return;
    }
    let msgs = (conv.messages || []).filter((m) => m && (m.role === 'user' || m.role === 'assistant') && !m.error && String(m.content || '').trim()).map((m) => ({ id: m.id, role: m.role, text: String(m.content || '').trim() }));
    if (msgs.length > 30) msgs = msgs.slice(-30);
    let total = msgs.reduce((n, m) => n + m.text.length, 0); while (msgs.length && total > 11800) { total -= msgs.shift().text.length; }
    if (!msgs.some((m) => m.role === 'user')) { showToast('这个对话没有可分析的用户文字消息。', 'info'); return; }
    state.aiAnalysis[convId] = { status: 'running', message: '正在分析中…（可离开页面，结果回来后会提示）' }; renderLearningPage();
    try {
      const res = await timedFetch(apiUrl('memory/extract'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ conversationId: convId, messages: msgs }) }, 120000, null);
      const data = await res.json().catch(() => null);
      if (!res.ok || !data || !data.ok) throw new Error((data && data.error && data.error.message) || ('分析失败（HTTP ' + res.status + '）'));
      const r = window.ZWMemory.ingestAiCandidates(D, convId, data.candidates || []); persistSoon();
      state.aiAnalysis[convId] = { status: r.added ? 'done' : 'empty', message: r.added ? ('发现 ' + r.added + ' 条候选，等待你确认' + (r.dupes ? '，' + r.dupes + ' 条重复已忽略' : '')) : (r.dupes ? '没有新候选（' + r.dupes + ' 条已存在）' : (r.suppressed ? '没有新候选（已屏蔽的不会复活）' : 'AI 没有发现可靠的候选记忆')) };
      renderLearningPage(); showToast(state.aiAnalysis[convId].message);
    } catch (err) {
      state.aiAnalysis[convId] = { status: 'error', message: '分析失败：' + ((err && err.message) || '网络错误') + '；可点击重试' }; renderLearningPage(); showToast(state.aiAnalysis[convId].message, 'error');
    }
  }
  function openConceptDetail(conceptId) {
    if (!window.ZWMemory) return; const M = window.ZWMemory; const d = M.conceptDetail(D, conceptId, Date.now()); const s = d.state; const ev = d.evaluation;
    const notesHtml = d.relatedNotes.length ? '<ul>' + d.relatedNotes.slice(0, 8).map((n) => '<li>' + esc(n.title || '未命名错题') + (n.mastered ? '（已掌握）' : '') + '</li>').join('') + '</ul>' : '<p class="muted">暂无关联错题。可在错题本收藏题目，系统会按标题/题干关键词关联知识点。</p>';
    const misHtml = d.relatedMistakes.length ? '<ul>' + d.relatedMistakes.map((m) => '<li>' + esc(m.label) + ' · ' + m.count + ' 次证据</li>').join('') + '</ul>' : '<p class="muted">暂无重复错因。</p>';
    const epHtml = d.relatedEpisodes.length ? '<ul>' + d.relatedEpisodes.map((e) => '<li>' + esc(e.summary) + '</li>').join('') + '</ul>' : '<p class="muted">暂无相关学习经历（可先启用记忆并分析历史对话）。</p>';
    const body = '<div class="memory-detail"><div class="ctx-stats"><div><span>当前阶段</span><b>' + esc(ev.stageLabel) + '</b></div><div><span>验证状态</span><b>' + esc(ev.effectiveLabel) + '</b></div><div><span>独立做对</span><b>' + s.independent + ' 次</b></div><div><span>提示/失败</span><b>' + s.hinted + ' / ' + s.failed + '</b></div></div>' +
      '<p class="ctx-explain">我的掌握依据：近30天独立做对 ' + s.independent + ' 次、提示后会 ' + s.hinted + ' 次、不会 ' + s.failed + ' 次、主动表达困难 ' + (s.reported || 0) + ' 次；连续独立验证 ' + (s.verificationStreak || 0) + ' 次；上次独立验证：' + (s.lastVerifiedAt ? esc(formatFullDate(s.lastVerifiedAt)) : '未知（不推测遗忘）') + '。' + (ev.reviewReason ? ' 待验证原因：' + esc(ev.reviewReason) + '。' : '') + '</p>' +
      '<h3>前置知识</h3><p>' + esc((d.prerequisites || []).map((id) => { const pd = M.conceptDetail(D, id, Date.now()); return M.conceptLabel(id) + '（' + pd.evaluation.stageLabel + (pd.evaluation.reviewDue ? '，待验证' : '') + '）'; }).join('、') || '无') + '</p>' +
      '<h3>最近证据（来自复习日志）</h3>' + (s.evidence && s.evidence.length ? '<ul>' + s.evidence.slice().reverse().map((e) => '<li>' + esc(formatFullDate(e.at)) + ' · ' + esc(e.result === 'good' && !e.hintUsed ? '独立做对' : (e.result === 'hard' || e.hintUsed ? '提示/解析后会' : (e.result === 'reported' ? '主动表达困难' : '不会'))) + (e.errorTag ? ' · ' + esc(M.ERROR_LABELS[e.errorTag] || e.errorTag) : '') + '</li>').join('') + '</ul>' : '<p class="muted">暂无复习证据；可点击下方「立即独立验证」开始一道题。</p>') +
      '<h3>相关错因</h3>' + misHtml + '<h3>关联题目</h3>' + notesHtml + '<h3>最近学习经历（低置信）</h3>' + epHtml + '</div>';
    const footer = '<button type="button" class="btn primary" data-action="revalidate-concept" data-id="' + esc(conceptId) + '">' + I('refresh') + '立即独立验证 / 练习</button><button type="button" class="btn ghost" data-action="close-modal">关闭</button>';
    openModal({ title: d.label + ' · 知识详情', kicker: 'KNOWLEDGE MAP · 可解释证据', body, footer, className: 'modal-wide note-modal', kind: 'generic' });
    MD.enhance($('#modalLayer'));
  }

  /* ---------------- 闭卷再战：错题主动回忆与间隔复习（v1.3.0，GPT 产品建议 P0） ---------------- */
  const REVIEW_LADDER_DAYS = [1, 3, 7, 14, 30];
  const REVIEW_RESULT_LABEL = { again: '不会', hard: '提示/解析后会', good: '独立做对' };
  const REVIEW_ERROR_TAGS = [
    { id: 'concept', label: '概念不清', tip: '回看定义、定理的条件与反例，再合上书写一遍。' },
    { id: 'formula', label: '公式记错', tip: '把公式和适用条件一起默写，尤其是符号与重数。' },
    { id: 'calc', label: '计算失误', tip: '每写完一步立刻回头验算，放慢符号与系数运算。' },
    { id: 'condition', label: '条件遗漏', tip: '先圈出定义域、可逆、正定、重根等限制条件。' },
    { id: 'method', label: '思路不会', tip: '先写已知与所求，再找一个定理把两者搭桥。' },
    { id: 'other', label: '其他', tip: '对照解析，回忆自己当时具体想到哪一步。' },
  ];
  function ensureReviewData() {
    if (!Array.isArray(D.reviews)) D.reviews = [];
    if (!Array.isArray(D.reviewLogs)) D.reviewLogs = [];
  }
  function findReview(questionId) {
    ensureReviewData();
    return D.reviews.find((r) => r.questionId === questionId) || null;
  }
  function dueReviewCount(now = Date.now()) {
    ensureReviewData();
    return D.reviews.filter((r) => r.dueAt <= now && D.notes.some((n) => n.id === r.questionId && !n.mastered)).length;
  }
  function reviewQueue() {
    ensureReviewData();
    const now = Date.now();
    return D.reviews.filter((r) => r.dueAt <= now && D.notes.some((n) => n.id === r.questionId && !n.mastered))
      .sort((a, b) => (a.dueAt - b.dueAt) || (b.lapses - a.lapses));
  }
  function formatReviewDue(ts, now = Date.now()) {
    const diff = Number(ts) - now;
    if (!Number.isFinite(diff) || diff <= 0) return '现在到期';
    if (diff < 60 * 60 * 1000) return Math.max(1, Math.ceil(diff / 60000)) + ' 分钟后';
    if (diff < 24 * 60 * 60 * 1000) return Math.ceil(diff / 3600000) + ' 小时后';
    return Math.ceil(diff / 86400000) + ' 天后';
  }
  function addToReview(noteId, dueAt) {
    ensureReviewData();
    const note = D.notes.find((n) => n.id === noteId);
    if (!note) return null;
    let r = findReview(noteId);
    if (!r) {
      r = { id: uid('rev'), questionId: noteId, stage: 0, dueAt: dueAt != null ? dueAt : Date.now(), lastReviewedAt: 0, lapses: 0, createdAt: Date.now() };
      D.reviews.push(r);
      persistSoon();
      renderSidebar();
      if (state.page === 'notes') renderNotesList();
    } else if (dueAt != null) {
      r.dueAt = dueAt; persistSoon();
    }
    return r;
  }
  function effectiveReviewResult(result, hintUsed) {
    return hintUsed && result === 'good' ? 'hard' : result;
  }
  function scheduleReviewResult(questionId, result, meta = {}) {
    ensureReviewData();
    result = effectiveReviewResult(result, meta.hintUsed);
    const now = Date.now();
    let r = findReview(questionId);
    if (!r) r = addToReview(questionId, now) || { id: uid('rev'), questionId, stage: 0, dueAt: now, lastReviewedAt: 0, lapses: 0, createdAt: now };
    if (!D.reviews.includes(r)) D.reviews.push(r);
    const oldStage = Number(r.stage) || 0;
    if (result === 'again') {
      r.stage = 0; r.lapses = (Number(r.lapses) || 0) + 1; r.dueAt = now + 10 * 60 * 1000; // 10 分钟后再来
    } else if (result === 'hard') {
      r.dueAt = now + 1 * 86400000; // 明天再见
      r.stage = Math.min(5, Math.max(0, oldStage));
    } else {
      r.stage = Math.min(5, oldStage + 1);
      r.dueAt = now + (REVIEW_LADDER_DAYS[r.stage - 1] || 30) * 86400000;
    }
    r.lastReviewedAt = now;
    D.reviewLogs.push({
      id: uid('rlog'), questionId, at: now, result: ['again', 'hard', 'good'].includes(result) ? result : 'again',
      hintUsed: Boolean(meta.hintUsed), durationMs: Math.max(0, now - (Number(meta.startedAt) || now)),
      ...(typeof meta.errorTag === 'string' && meta.errorTag.trim() ? { errorTag: meta.errorTag.trim().slice(0, 24) } : {}),
    });
    if (D.reviewLogs.length > 5000) D.reviewLogs = D.reviewLogs.slice(-5000);
    persistSoon();
    return { review: r, nextDue: r.dueAt, stage: r.stage };
  }
  function reviewOverviewStats() {
    ensureReviewData();
    const now = Date.now();
    const today = startOfDay(now);
    const logs = D.reviewLogs.filter((l) => l.at >= today && l.at <= now);
    // 导入的日志不一定按时间排列；同日重做不覆盖每题首答。
    const firstByQuestion = new Map();
    for (const log of logs) {
      const first = firstByQuestion.get(log.questionId);
      if (!first || log.at < first.at) firstByQuestion.set(log.questionId, log);
    }
    const independent = (l) => effectiveReviewResult(l.result, l.hintUsed) === 'good';
    const good = logs.filter(independent).length;
    const firstGood = [...firstByQuestion.values()].filter(independent).length;
    const active = D.reviews.filter((r) => D.notes.some((n) => n.id === r.questionId && !n.mastered));
    const upcoming = active.filter((r) => r.dueAt > Date.now()).sort((a, b) => a.dueAt - b.dueAt)[0] || null;
    const since = Date.now() - 30 * 86400000;
    const tagCounts = {};
    for (const l of D.reviewLogs) if (l.at >= since && l.errorTag) tagCounts[l.errorTag] = (tagCounts[l.errorTag] || 0) + 1;
    const patterns = Object.entries(tagCounts).map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count);
    return {
      due: dueReviewCount(), activeCards: active.length, todayCount: logs.length, goodToday: good,
      accuracy: logs.length ? Math.round((good / logs.length) * 100) + '%' : '—',
      firstCount: firstByQuestion.size, firstGood,
      firstAccuracy: firstByQuestion.size ? Math.round(100 * firstGood / firstByQuestion.size) + '%' : '—',
      upcoming, patterns,
    };
  }
  function startReviewSession(ids) {
    ensureReviewData();
    let queue = Array.isArray(ids) ? ids.filter((id) => { const n = D.notes.find((x) => x.id === id); return n && !n.mastered; }) : reviewQueue().map((r) => r.questionId);
    queue = [...new Set(queue)];
    if (!queue.length) { showToast('今天没有到期的复习题。可以先把未掌握的错题加入复习。'); return false; }
    state.reviewSession = { ids: queue, idx: 0, showAnswer: false, hintUsed: false, startedAt: Date.now(), results: [] };
    state.page = 'review';
    closeSidebar();
    renderAll();
    return true;
  }
  function reviewNoteNow(noteId) {
    const note = D.notes.find((n) => n.id === noteId);
    if (!note) return;
    if (note.mastered) { showToast('这道题已标记为掌握，先在错题本里「标回待复习」再闭卷考自己。'); return; }
    const r = addToReview(noteId, Date.now());
    if (!r) return;
    closeModal();
    if (!startReviewSession([noteId])) { renderAll(); }
  }
  function reviewQuestionPaper(note) {
    const imgs = note.images && note.images.length
      ? '<div class="review-images">' + note.images.map((img, idx) => '<button type="button" data-action="review-image" data-note-id="' + esc(note.id) + '" data-index="' + idx + '" aria-label="放大题目图片"><img src="' + esc(img.dataUrl) + '" alt="' + esc(img.name || '题目图片') + '"></button>').join('') + '</div>'
      : '';
    return '<section class="review-paper"><div class="review-paper-label"><span>' + I('pen') + '题目 · 先自己在纸上做</span></div>' + imgs +
      '<div class="review-question markdown">' + (note.question ? MD.renderMarkdown(note.question) : '<p class="muted">（图片题，请直接看上方题目图片）</p>') + '</div></section>';
  }
  function renderReviewSession(session) {
    // 跳过已删除或已手动标为掌握的卡片
    while (session.idx < session.ids.length) {
      const n = D.notes.find((x) => x.id === session.ids[session.idx]);
      if (!n || n.mastered) session.idx++; else break;
    }
    if (session.idx >= session.ids.length) return renderReviewDone(session);
    const note = D.notes.find((x) => x.id === session.ids[session.idx]);
    const card = findReview(note.id);
    const pct = Math.round((session.idx / session.ids.length) * 100);
    const head = '<div class="review-progress"><div class="review-progress-top"><button type="button" class="link-btn" data-action="review-exit">' + I('left') + '暂时离开</button><span>第 <b>' + (session.idx + 1) + '</b> / ' + session.ids.length + ' 题</span></div><div class="review-bar"><i style="width:' + pct + '%"></i></div></div>';
    const meta = '<div class="review-card-head"><span class="note-chip">闭卷再战</span><span class="review-title">' + esc(note.title) + '</span>' + (card ? '<span class="note-date">' + (card.lastReviewedAt ? '上次复习 ' + formatShortDate(card.lastReviewedAt) : '首次复习') + (card.lapses ? ' · 曾忘 ' + card.lapses + ' 次' : '') + '</span>' : '') + '</div>';
    let body;
    if (!session.showAnswer) {
      const hint = session.hintUsed
        ? '<div class="review-hint">' + I('bulb') + '<div><b>只给方向，不剧透答案：</b>先把已知条件和所求目标逐条写出来；想想它属于哪一章、对应哪个定义或定理，再尝试写出第一步。</div></div>'
        : '';
      body = reviewQuestionPaper(note) + hint +
        '<div class="review-actions"><button type="button" class="btn soft" data-action="review-hint">' + I('bulb') + '需要一点提示</button>' +
        '<button type="button" class="btn primary" data-action="review-reveal">我写完了，对照答案 ' + I('arrowRight') + '</button></div>' +
        '<p class="review-reminder">先独立动笔，哪怕只写出第一步，也比直接看解析记得牢。</p>';
    } else {
      const answerBlock = reviewQuestionPaper(note) +
        '<section class="review-answer"><h3>' + I('book') + ' 对照解析</h3><div class="markdown">' + MD.renderMarkdown(note.answer) + '</div></section>';
      if (session.pendingResult) {
        body = answerBlock + '<div class="review-rate review-tag-panel"><h3>主要是哪里卡住了？</h3><p>选一个最贴近的错因（只保存在本机），之后会汇总成你的考前易错清单。</p><div class="review-tag-grid">' +
          REVIEW_ERROR_TAGS.map((t) => '<button type="button" class="review-tag-btn" data-action="review-error-tag" data-tag="' + t.id + '">' + esc(t.label) + '</button>').join('') +
          '<button type="button" class="review-tag-btn skip" data-action="review-error-tag" data-tag="">跳过，直接记录</button></div></div>';
      } else {
        body = answerBlock +
          '<div class="review-rate"><h3>诚实评价这一步</h3><p>不是评价自己聪明不聪明，只是决定下次什么时候再见到它。</p><div class="review-rate-grid">' +
          '<button type="button" class="review-rate-btn again" data-action="review-rate" data-result="again"><b>' + I('refresh') + '还是不会</b><small>10 分钟后再来，重新打基础</small></button>' +
          '<button type="button" class="review-rate-btn hard" data-action="review-rate" data-result="hard"><b>' + I('bulb') + '提示/解析后会</b><small>明天再独立做一遍</small></button>' +
          (session.hintUsed
            ? '<p>本题已看提示，这次不计为独立做对。若已做对，选「提示/解析后会」，明天再闭卷试试。</p>'
            : '<button type="button" class="review-rate-btn good" data-action="review-rate" data-result="good"><b>' + I('check') + '独立做对</b><small>下次按 ' + (REVIEW_LADDER_DAYS[Math.min(4, Number(card && card.stage) || 0)] || 30) + ' 天后复习</small></button>') +
          '</div></div>';
      }
    }
    return '<div class="review-page"><div class="review-wrap">' + head + '<article class="review-card">' + meta + body + '</article></div></div>';
  }
  function renderReviewDone(session) {
    const counts = { again: 0, hard: 0, good: 0 };
    for (const r of session.results || []) counts[r.result] = (counts[r.result] || 0) + 1;
    const rows = (session.results || []).map((r) => '<li><span>' + esc(r.title) + '</span><em class="rate-' + r.result + '">' + REVIEW_RESULT_LABEL[r.result] + '</em></li>').join('');
    const dueAfter = dueReviewCount();
    return '<div class="review-page"><div class="review-wrap"><article class="review-card review-done">' +
      '<div class="review-done-mark">' + I('check') + '</div><h2>这一轮，闭卷完成。</h2><p>结果已经记下，下一次复习时间也已排好。做错的题不用沮丧——现在暴露出来，比考场上才发现好。</p>' +
      '<div class="review-result-chips"><span class="good">独立做对 ' + counts.good + '</span><span class="hard">提示/解析后会 ' + counts.hard + '</span><span class="again">不会 ' + counts.again + '</span></div>' +
      (rows ? '<ul class="review-result-list">' + rows + '</ul>' : '') +
      '<div class="review-actions"><button type="button" class="btn primary" data-action="review-exit">' + I('left') + '返回复习首页</button>' +
      (dueAfter > 0 ? '<button type="button" class="btn soft" data-action="start-review">还有 ' + dueAfter + ' 道到期，继续再战</button>' : '') +
      '<button type="button" class="btn ghost" data-action="page" data-page="notes">' + I('bookmark') + '去错题本看看</button></div></article></div></div>';
  }
  function renderReviewOverview() {
    ensureReviewData();
    const st = reviewOverviewStats();
    const dueCards = reviewQueue();
    const notEnrolled = D.notes.filter((n) => !n.mastered && !findReview(n.id)).length;
    const dueList = dueCards.length
      ? '<div class="review-due-list"><div class="review-due-head"><h3>今日到期</h3><span>' + dueCards.length + ' 道</span></div>' + dueCards.slice(0, 8).map((r) => {
        const n = D.notes.find((x) => x.id === r.questionId);
        if (!n) return '';
        const overdue = r.dueAt < startOfDay(Date.now());
        return '<button type="button" class="review-due-row" data-action="review-note-now" data-id="' + esc(n.id) + '"><span class="review-due-icon">' + I('refresh') + '</span><span class="review-due-copy"><b>' + esc(n.title) + '</b><small>' + (overdue ? '已逾期 · ' : '') + '到期 ' + formatReviewDue(r.dueAt) + (r.lapses ? ' · 曾忘 ' + r.lapses + ' 次' : '') + '</small></span><span class="review-due-go">开始 ' + I('arrowRight') + '</span></button>';
      }).join('') + '</div>'
      : '';
    const empty = !D.notes.length
      ? '<div class="review-empty"><div class="review-empty-art">' + I('refresh') + '</div><h3>先收下一两道值得再做的题</h3><p>在讲题回答下方点「错题本」，它就会出现在这里；到期后我们隐藏答案，陪你闭卷再做一遍。</p><button type="button" class="btn primary" data-action="go-solve">' + I('pen') + '去讲一道题</button></div>'
      : (st.due === 0 && !dueList ? '<div class="review-empty small"><div class="review-empty-art">' + I('check') + '</div><h3>今天没有到期的题</h3><p>' + (st.upcoming ? '下一道将在 <b>' + formatReviewDue(st.upcoming.dueAt) + '</b> 到期。现在可以复习错题本，或让知微讲一道新题。' : (notEnrolled > 0 ? '还有 ' + notEnrolled + ' 道未掌握的错题没有加入复习，点上面的按钮即可安排。' : '把错题加入复习后，到期时这里会提醒你闭卷重做。')) + '</p></div>' : '');
    const patternsHtml = st.patterns.length
      ? '<div class="review-error-patterns"><div class="review-due-head"><h3>' + I('alert') + ' 错因防复发清单</h3><span>最近 30 天 · 只在本机统计</span></div><div class="error-pattern-grid">' + st.patterns.slice(0, 6).map((p) => {
        const def = REVIEW_ERROR_TAGS.find((t) => t.id === p.tag) || { label: p.tag, tip: '' };
        return '<div class="error-pattern-card"><b>' + esc(def.label) + '<em>' + p.count + ' 次</em></b><small>' + esc(def.tip) + '</small></div>';
      }).join('') + '</div><p class="review-footnote">考前优先看自己反复出现的错因，比盲目刷新题更有效。</p></div>'
      : '';
    return '<div class="review-page"><div class="review-wrap">' +
      '<section class="notes-hero review-hero"><div class="notes-hero-copy"><span class="kicker">ACTIVE RECALL · 主动回忆</span><h2>先闭卷做一遍，<em>再把答案交给知微。</em></h2><p>看懂答案不等于会做。到期了就先在纸上独立完成，再对照解析，按真实情况安排下一次复习——这是把「看懂」变成「做对」的关键一步。</p></div>' +
      '<div class="notes-stats"><div class="note-stat"><span>今日到期</span><b id="reviewDueStat">' + st.due + '</b></div><div class="note-stat"><span>在复习计划</span><b>' + st.activeCards + '</b></div><div class="note-stat"><span>今日已复习</span><b>' + st.todayCount + '</b></div><div class="note-stat"><span>今日独立做对率</span><b>' + st.accuracy + '</b></div></div></section>' +
      '<div class="review-toolbar"><button type="button" class="btn primary" data-action="start-review"' + (st.due ? '' : ' disabled') + '>' + I('refresh') + '开始今日再战（' + st.due + ' 题）</button>' +
      (notEnrolled > 0 ? '<button type="button" class="btn soft" data-action="enroll-notes-review">' + I('plus') + '把 ' + notEnrolled + ' 道未掌握错题加入复习</button>' : '') +
      '<button type="button" class="btn ghost" data-action="page" data-page="notes">' + I('bookmark') + '打开错题本</button></div>' +
      (st.firstCount ? '<p class="review-footnote">今日首答独立做对率：<b>' + st.firstAccuracy + '（' + st.firstGood + '/' + st.firstCount + ' 题）</b>。每题只看今天第一次自评，使用提示不算独立做对。上方统计包含重做。</p>' : '') +
      empty + dueList + patternsHtml +
      '<p class="review-footnote">间隔规则：不会 → 10 分钟后再来；提示或解析后会 → 明天再做；独立做对 → 按 1、3、7、14、30 天逐步拉长。所有复习记录只保存在本机，并随备份一起导出。</p>' +
      '</div></div>';
  }
  function renderReviewPage() {
    const main = $('#mainContent');
    if (!main) return;
    ensureReviewData();
    const session = state.reviewSession;
    main.innerHTML = session ? (session.idx < session.ids.length ? renderReviewSession(session) : renderReviewDone(session)) : renderReviewOverview();
    MD.enhance(main);
  }
  function rateReview(result) {
    const s = state.reviewSession;
    if (!s || s.idx >= s.ids.length) return;
    if (!s.showAnswer || s.pendingResult || !['again', 'hard', 'good'].includes(result)) return;
    result = effectiveReviewResult(result, s.hintUsed);
    // 「不会 / 提示后会」先问一个错因标签，再写入调度；「独立做对」直接记录
    if (result === 'again' || result === 'hard') { s.pendingResult = result; renderReviewPage(); return; }
    finishReviewRating(result, '');
  }
  function chooseReviewErrorTag(tag) {
    const s = state.reviewSession;
    if (!s || !s.pendingResult) return;
    finishReviewRating(s.pendingResult, typeof tag === 'string' ? tag : '');
  }
  function finishReviewRating(result, errorTag) {
    const s = state.reviewSession;
    if (!s || s.idx >= s.ids.length) return;
    const questionId = s.ids[s.idx];
    const note = D.notes.find((n) => n.id === questionId);
    if (!note) { s.idx++; renderReviewPage(); return; }
    const info = scheduleReviewResult(questionId, result, { hintUsed: s.hintUsed, startedAt: s.startedAt, errorTag });
    try { if (window.ZWMemory) { window.ZWMemory.syncLearningEvents(D); window.ZWMemory.completeMatchingPlanItems(D, 'review', [questionId]); } } catch (e) { /* memory optional */ }
    s.results.push({ questionId, title: note.title, result, ...(errorTag ? { errorTag } : {}) });
    s.idx++;
    s.showAnswer = false;
    s.hintUsed = false;
    s.pendingResult = null;
    s.startedAt = Date.now();
    persistSoon();
    renderSidebar();
    showToast('已记录：' + REVIEW_RESULT_LABEL[result] + ' · ' + formatReviewDue(info.nextDue) + '复习');
    renderReviewPage();
  }
  function enrollAllNotesForReview() {
    ensureReviewData();
    let count = 0;
    for (const n of D.notes) {
      if (n.mastered || findReview(n.id)) continue;
      D.reviews.push({ id: uid('rev'), questionId: n.id, stage: 0, dueAt: Date.now(), lastReviewedAt: 0, lapses: 0, createdAt: Date.now() });
      count++;
    }
    if (count) { persistSoon(); showToast('已把 ' + count + ' 道未掌握错题加入闭卷复习'); }
    renderAll();
  }

  function noteMatches(note, q) {
    if (!q) return true;
    const hay = [note.title, note.question, MD.plainText(note.answer)].join(' ').toLowerCase();
    return hay.includes(q);
  }
  function filteredNotes() {
    const q = state.notesQuery.trim().toLowerCase();
    return D.notes.filter((n) => {
      if (state.notesFilter === 'due' && n.mastered) return false;
      if (state.notesFilter === 'mastered' && !n.mastered) return false;
      return noteMatches(n, q);
    });
  }
  function notesSummaryHtml() {
    const due = D.notes.filter((n) => !n.mastered).length;
    return '<div class="notes-stats">' +
      '<div class="note-stat"><span>待复习</span><b id="statDue">' + due + '</b></div>' +
      '<div class="note-stat"><span>已掌握</span><b id="statMastered">' + (D.notes.length - due) + '</b></div>' +
      '<div class="note-stat"><span>累计收藏</span><b id="statTotal">' + D.notes.length + '</b></div>' +
      '</div>';
  }
  function noteCardHtml(n) {
    const qHtml = n.question ? MD.renderMarkdown(n.question) : '<p class="muted">（图片题）</p>';
    const imgs = n.images && n.images.length
      ? '<div class="note-thumbs">' + n.images.slice(0, 3).map((img) => '<img src="' + esc(img.dataUrl) + '" alt="">').join('') + (n.images.length > 3 ? '<span>+' + (n.images.length - 3) + '</span>' : '') + '</div>'
      : '';
    return '<article class="note-card' + (n.mastered ? ' mastered' : '') + '" data-note-id="' + esc(n.id) + '">' +
      '<div class="note-open" role="button" tabindex="0" data-action="open-note" data-id="' + esc(n.id) + '">' +
      '<div class="note-top"><span class="note-chip ' + (n.mode === 'chat' ? 'chat' : '') + '">' + modeLabel(n.mode) + ' · 收藏</span><span class="note-date">' + formatShortDate(n.createdAt) + '</span><span class="note-mastery' + (n.mastered ? ' done' : '') + '">' + (n.mastered ? I('check') + '已掌握' : '待复习') + '</span></div>' +
      '<h3>' + esc(n.title) + '</h3>' +
      imgs +
      '<div class="note-question markdown">' + qHtml + '</div>' +
      '<span class="note-read">查看完整解答 ' + I('arrowRight') + '</span>' +
      '</div>' +
      '<div class="note-actions">' +
      (!n.mastered ? (findReview(n.id) ? '<span class="note-review-status">' + I('refresh') + ' 闭卷复习：' + formatReviewDue(findReview(n.id).dueAt) + '</span>' : '<button type="button" data-action="add-review" data-id="' + esc(n.id) + '">' + I('refresh') + '加入闭卷复习</button>') : '') +
      '<button type="button" data-action="toggle-mastered" data-id="' + esc(n.id) + '">' + I(n.mastered ? 'refresh' : 'check') + (n.mastered ? '标回待复习' : '标为已掌握') + '</button>' +
      '<button type="button" class="danger" data-action="delete-note" data-id="' + esc(n.id) + '" title="删除收藏" aria-label="删除收藏">' + I('trash') + '</button>' +
      '</div></article>';
  }
  function renderNotesList() {
    const container = $('#notesList');
    if (!container) return;
    if (!D.notes.length) {
      container.innerHTML = '<div class="notes-empty">' +
        '<div class="notes-empty-art">' + I('bookmark') + '</div>' +
        '<h3>错题本还是空的</h3>' +
        '<p>遇到值得再做的题，点回答下方的「错题本」，它就会留在这里，等你过几天再来挑战。</p>' +
        '<button type="button" class="btn primary" data-action="go-solve">' + I('pen') + '去讲一道题</button>' +
        '</div>';
      return;
    }
    const list = filteredNotes();
    if (!list.length) {
      container.innerHTML = '<div class="notes-empty small"><div class="notes-empty-art">' + I('search') + '</div><h3>没有符合条件的题目</h3><p>换一个关键词，或者切回「全部」看看。</p><button type="button" class="btn soft" data-action="reset-note-filter">' + I('refresh') + '清除筛选</button></div>';
      return;
    }
    container.innerHTML = '<div class="notes-grid">' + list.map(noteCardHtml).join('') + '</div>';
    MD.enhance(container);
  }
  function updateNotesSummary() {
    const due = D.notes.filter((n) => !n.mastered).length;
    const a = $('#statDue'), b = $('#statMastered'), c = $('#statTotal');
    if (a) a.textContent = String(due);
    if (b) b.textContent = String(D.notes.length - due);
    if (c) c.textContent = String(D.notes.length);
    $$('#notesFilters [data-action="set-note-filter"]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.filter === state.notesFilter);
    });
  }
  function renderNotesPage() {
    const main = $('#mainContent');
    if (!main) return;
    const filterBtn = (val, label) => '<button type="button" class="' + (state.notesFilter === val ? 'active' : '') + '" data-action="set-note-filter" data-filter="' + val + '">' + label + '</button>';
    main.innerHTML = '<div class="notes-page"><div class="notes-wrap">' +
      '<section class="notes-hero"><div class="notes-hero-copy"><span class="kicker">REVIEW &amp; MASTER</span><h2>把卡住的题，<em>变成会的题。</em></h2><p>收藏的回答会自动放进这里。隔几天重做一遍，比再看十遍更有用。</p></div>' + notesSummaryHtml() + '</section>' +
      '<div class="notes-toolbar"><div class="seg-control notes-filter" id="notesFilters" role="group" aria-label="筛选收藏">' + filterBtn('all', '全部') + filterBtn('due', '待复习') + filterBtn('mastered', '已掌握') + '</div>' +
      '<label class="notes-search">' + I('search') + '<input type="search" id="notesSearch" placeholder="搜题目或关键词" aria-label="搜索错题本" autocomplete="off" value="' + esc(state.notesQuery) + '"></label></div>' +
      '<div id="notesList" class="notes-list"></div>' +
      '</div></div>';
    renderNotesList();
    MD.enhance(main);
  }
  function openNoteModal(id) {
    const note = D.notes.find((n) => n.id === id);
    if (!note) return;
    const imgs = note.images && note.images.length
      ? '<div class="note-detail-images">' + note.images.map((img, idx) => '<button type="button" data-action="preview-note-image" data-note-id="' + esc(note.id) + '" data-index="' + idx + '"><img src="' + esc(img.dataUrl) + '" alt="' + esc(img.name || '题目图片') + '"></button>').join('') + '</div>'
      : '';
    const body = '<div class="note-detail">' +
      '<div class="note-detail-meta"><span class="note-chip ' + (note.mode === 'chat' ? 'chat' : '') + '">' + modeLabel(note.mode) + ' · 收藏</span><span>' + formatFullDate(note.createdAt) + '</span><span class="note-mastery' + (note.mastered ? ' done' : '') + '">' + (note.mastered ? I('check') + '已掌握' : '待复习') + '</span></div>' +
      imgs +
      '<section class="note-section"><h3>题目</h3><div class="markdown">' + (note.question ? MD.renderMarkdown(note.question) : '<p class="muted">（图片题，请查看上方图片）</p>') + '</div></section>' +
      '<section class="note-section answer"><h3>收藏的解答</h3><div class="markdown">' + MD.renderMarkdown(note.answer) + '</div></section>' +
      '</div>';
    const footer = (!note.mastered ? '<button type="button" class="btn soft" data-action="review-note-now" data-id="' + esc(note.id) + '">' + I('refresh') + (findReview(note.id) ? '现在闭卷考我' : '加入闭卷复习') + '</button>' : '') +
      '<button type="button" class="btn primary" data-action="practice-note" data-id="' + esc(note.id) + '">' + I('spark') + '出一道变式题</button>' +
      '<button type="button" class="btn soft" data-action="toggle-note-mastered-modal" data-id="' + esc(note.id) + '">' + I(note.mastered ? 'refresh' : 'check') + (note.mastered ? '标为待复习' : '标为已掌握') + '</button>' +
      '<button type="button" class="btn ghost danger" data-action="delete-note-modal" data-id="' + esc(note.id) + '">' + I('trash') + '删除</button>';
    openModal({ title: note.title, kicker: '错题回顾', body, footer, className: 'modal-wide note-modal', kind: 'note' });
    if (state.modal) state.modal.noteId = note.id;
    MD.enhance($('#modalLayer'));
  }
  function findQuestionForAssistant(conv, assistantId) {
    const idx = conv.messages.findIndex((m) => m.id === assistantId);
    for (let i = idx - 1; i >= 0; i--) if (conv.messages[i].role === 'user') return conv.messages[i];
    return null;
  }
  function updateNoteButton(btn, saved) {
    if (!btn) return;
    btn.classList.toggle('saved', saved);
    btn.title = saved ? '移出错题本' : '收入错题本';
    btn.innerHTML = I('bookmark') + '<span>' + (saved ? '已收藏' : '错题本') + '</span>';
  }
  function toggleNoteForMessage(convId, msgId, btn) {
    const conv = getConv(convId);
    if (!conv) return;
    const assistant = conv.messages.find((m) => m.id === msgId && m.role === 'assistant');
    if (!assistant || !assistant.content) return;
    const existing = D.notes.findIndex((n) => n.sourceMsgId === msgId);
    if (existing >= 0) {
      D.notes.splice(existing, 1);
      updateNoteButton(btn, false);
      showToast('已移出错题本');
    } else {
      const user = findQuestionForAssistant(conv, msgId);
      if (!user) { showToast('找不到对应的问题，无法收藏。', 'error'); return; }
      D.notes.unshift({
        id: uid('note'), title: conv.title, question: user.content || '', answer: assistant.content,
        images: (user.images || []).map((img) => ({ id: img.id, name: img.name, dataUrl: img.dataUrl, width: img.width, height: img.height })),
        mode: conv.mode, createdAt: Date.now(), mastered: false, sourceConvId: conv.id, sourceMsgId: msgId,
      });
      updateNoteButton(btn, true);
      showToast('已收入错题本，之后可以出变式题');
    }
    persistSoon();
    renderSidebar();
    if (state.page === 'notes') { updateNotesSummary(); renderNotesList(); }
  }
  function toggleMastered(id) {
    const note = D.notes.find((n) => n.id === id);
    if (!note) return;
    note.mastered = !note.mastered;
    persistSoon();
    showToast(note.mastered ? '已标记为掌握，真不错。' : '已放回待复习');
    renderSidebar();
    if (state.page === 'notes') { updateNotesSummary(); renderNotesList(); }
  }
  function deleteNoteConfirmed(id) {
    D.notes = D.notes.filter((n) => n.id !== id);
    ensureReviewData();
    D.reviews = D.reviews.filter((r) => r.questionId !== id);
    D.reviewLogs = D.reviewLogs.filter((l) => l.questionId !== id);
    if (state.reviewSession) state.reviewSession.ids = state.reviewSession.ids.filter((x) => x !== id);
    persistSoon();
    renderSidebar();
    if (state.page === 'notes') { updateNotesSummary(); renderNotesList(); }
    else if (state.page === 'review') renderReviewPage();
    showToast('已删除这道收藏');
  }
  function practiceFromNote(id) {
    const note = D.notes.find((n) => n.id === id);
    if (!note) return;
    closeModal();
    const rawQ = String(note.question || '').trim();
    let text = rawQ
      ? '请根据下面这道题，给我出一道同类型的变式题（先不要给答案），等我做完再帮我批改：\n\n' + rawQ
      : '请根据图片里的题目，给我出一道同类型的变式题（先不要给答案），等我做完再帮我批改。';
    if (note.mode === 'chat' && !note.images.length) text = '我们来做个小练习。请根据下面的内容出一道帮助巩固理解的小题（先不要给答案），等我回答后再帮我批改：\n\n' + rawQ;
    startNewChat('solve', { skipFocus: true });
    submitMessage(text, {
      title: '变式 · ' + note.title,
      imagesOverride: (note.images || []).map((img) => ({ id: uid('img'), name: img.name || '题目图片', dataUrl: img.dataUrl, width: img.width || 0, height: img.height || 0 })),
    });
  }

  /* ---------------- 模态框 / 轻提示 ---------------- */
  function openModal({ title, kicker, body, footer, className, kind }) {
    const layer = $('#modalLayer');
    if (!layer) return;
    const lastFocus = state.modal && state.modal.lastFocus ? state.modal.lastFocus : document.activeElement;
    state.modal = { kind: kind || 'generic', lastFocus };
    layer.innerHTML = '<div class="modal-scrim" data-action="modal-backdrop"><section class="modal-card ' + (className || '') + '" role="dialog" aria-modal="true" aria-labelledby="modalTitle" tabindex="-1">' +
      '<header class="modal-head"><div><div class="modal-kicker">' + esc(kicker || 'ZHIWEI') + '</div><h2 id="modalTitle">' + esc(title) + '</h2></div><button type="button" class="icon-btn modal-close" data-action="close-modal" aria-label="关闭">' + I('x') + '</button></header>' +
      '<div class="modal-body">' + body + '</div>' + (footer ? '<footer class="modal-foot">' + footer + '</footer>' : '') + '</section></div>';
    document.body.classList.add('modal-open');
    const card = $('.modal-card', layer);
    if (card) card.focus({ preventScroll: true });
  }
  function closeModal() {
    const layer = $('#modalLayer');
    const current = state.modal;
    const lb = state.lightbox;
    if (current && current.kind === 'lightbox' && lb && lb.returnNote && D.notes.some((n) => n.id === lb.returnNote)) {
      const returnId = lb.returnNote;
      state.lightbox = null;
      openNoteModal(returnId);
      return;
    }
    const prev = current && current.lastFocus;
    if (layer) layer.innerHTML = '';
    document.body.classList.remove('modal-open');
    state.modal = null;
    state.lightbox = null;
    if (prev && prev.isConnected && typeof prev.focus === 'function') { try { prev.focus({ preventScroll: true }); } catch (e) { /* ignore */ } }
  }
  function confirmDialog(opts) {
    const footer = '<button type="button" class="btn soft" data-action="close-modal">取消</button><button type="button" class="btn ' + (opts.danger ? 'danger-solid' : 'primary') + '" id="confirmYesBtn" data-action="confirm-yes">' + esc(opts.confirmLabel || '确定') + '</button>';
    openModal({ title: opts.title, kicker: opts.kicker || '请确认', body: '<p class="confirm-text">' + esc(opts.message) + '</p>', footer, className: 'confirm-modal', kind: 'confirm' });
    state.modal.onConfirm = opts.onConfirm;
  }
  function openLightbox(images, index) {
    const imgs = (images || []).filter((img) => img && typeof img.dataUrl === 'string');
    if (!imgs.length) return;
    const idx = Math.max(0, Math.min(imgs.length - 1, Number(index) || 0));
    const returnNote = state.modal && state.modal.kind === 'note' ? (state.modal.noteId || null) : null;
    state.lightbox = { images: imgs, index: idx, returnNote };
    renderLightbox();
  }
  function renderLightbox() {
    const layer = $('#modalLayer');
    const lb = state.lightbox;
    if (!layer || !lb) return;
    const img = lb.images[lb.index];
    const prevFocus = state.modal && state.modal.lastFocus ? state.modal.lastFocus : document.activeElement;
    state.modal = { kind: 'lightbox', lastFocus: prevFocus };
    layer.innerHTML = '<div class="lightbox-scrim" data-action="modal-backdrop"><div class="lightbox-card" role="dialog" aria-modal="true" aria-label="查看图片">' +
      '<button type="button" class="icon-btn lightbox-close" data-action="close-modal" aria-label="关闭">' + I('x') + '</button>' +
      '<img src="' + esc(img.dataUrl) + '" alt="' + esc(img.name || '题目图片') + '">' +
      '<div class="lightbox-foot"><span>' + esc(img.name || '题目图片') + '</span><span>' + (lb.index + 1) + ' / ' + lb.images.length + '</span></div>' +
      (lb.images.length > 1 ? '<div class="lightbox-thumbs">' + lb.images.map((im, i) => '<button type="button" class="' + (i === lb.index ? 'active' : '') + '" data-action="lightbox-thumb" data-index="' + i + '"><img src="' + esc(im.dataUrl) + '" alt=""></button>').join('') + '</div>' : '') +
      '</div></div>';
    document.body.classList.add('modal-open');
  }

  /* ---------------- 设置 ---------------- */
  function setSettingsResult(kind, msg) {
    const el = $('#settingsResult');
    if (!el) return;
    el.hidden = false;
    el.className = 'settings-result ' + kind;
    el.innerHTML = (kind === 'ok' ? I('check') : kind === 'bad' ? I('alert') : '<span class="mini-spinner"></span>') + '<span>' + esc(msg) + '</span>';
  }
  function setSettingsBusy(form, busy, label) {
    const btn = $('#saveSettingsBtn');
    if (btn) {
      btn.disabled = Boolean(busy);
      if (busy) btn.innerHTML = '<span class="btn-spinner"></span>' + esc(label || '处理中…');
      else btn.innerHTML = I('check') + '保存并测试连接';
    }
    if (form) form.dataset.busy = busy ? '1' : '0';
  }
  function openSettingsModal() {
    const st = modelStatus();
    const cfg = st.cfg || { baseUrl: 'https://api.beichenapi.com/v1', model: 'gpt-6.3-astra', hasKey: false, keySource: 'none', keyHint: '', proxyUrl: '' };
    const clientMode = isClientMode();
    const themeBtn = (val, label) => '<button type="button" class="' + (D.settings.theme === val ? 'active' : '') + '" data-action="set-theme" data-theme="' + val + '">' + label + '</button>';
    const readBtn = (val, label) => '<button type="button" class="' + (D.settings.reading === val ? 'active' : '') + '" data-action="set-reading" data-reading="' + val + '">' + label + '</button>';
    const cfgSummary = cfg.hasKey
      ? esc(cfg.baseUrl) + ' · 密钥尾号 ' + esc(cfg.keyHint || '••••') + ' · ' + esc(sourceLabel(cfg.keySource))
      : esc(cfg.baseUrl) + ' · 尚未配置密钥';
    const locked = cfg.editable === false || cfg.keySource === 'cloud' || Boolean(state.backend && state.backend.capabilities && state.backend.capabilities.cloud);
    const mainSetHtml = locked
      ? '<section class="settings-section main-set"><div class="set-head"><div><h3>模型连接</h3><p>云端常开版 · 电脑关机也能用</p></div><span class="status-pill ' + st.dot + '" id="connStatusPill"><i></i>' + esc(st.pill) + '</span></div>' +
        '<div class="conn-summary"><span class="conn-orb">' + I('spark') + '</span><div><b id="setModelName">' + esc(st.name) + '</b><small id="setConnSummary">' + cfgSummary + '</small></div></div>' +
        '<p class="hint" id="settingsKeyHint">' + esc(keySourceSentence(cfg.keySource)) + '。手机和电脑都不需要保存 API Key，电脑关机后仍可使用；更换模型或 Key 需要重新部署云端版本。</p>' +
        '<div class="form-actions"><button type="button" class="btn soft" data-action="test-cloud" id="testCloudBtn">' + I('spark') + '测试云端连接</button></div>' +
        '<div id="settingsResult" class="settings-result" role="status" hidden></div></section>'
      : '<section class="settings-section main-set"><div class="set-head"><div><h3>模型连接</h3><p>' + (clientMode ? '纯前端模式 · Key 只存当前设备浏览器' : '北辰中转站 · OpenAI 兼容接口 · 支持文字和图片') + '</p></div><span class="status-pill ' + st.dot + '" id="connStatusPill"><i></i>' + esc(st.pill) + '</span></div>' +
        '<form id="settingsForm" novalidate autocomplete="off">' +
        '<div class="conn-summary"><span class="conn-orb">' + I('spark') + '</span><div><b id="setModelName">' + esc(st.name) + '</b><small id="setConnSummary">' + cfgSummary + '</small></div></div>' +
        '<label class="form-field"><span>接口地址 <small>Base URL</small></span><input id="setBaseUrl" name="baseUrl" type="url" spellcheck="false" autocomplete="off" value="' + esc(cfg.baseUrl) + '" placeholder="https://api.beichenapi.com/v1"></label>' +
        '<label class="form-field"><span>模型 ID</span><input id="setModel" name="model" type="text" spellcheck="false" autocomplete="off" value="' + esc(cfg.model) + '" placeholder="gpt-6.3-astra"></label>' +
        (clientMode ? '<label class="form-field"><span>CORS 代理地址 <small>可选；北辰直连会被浏览器拦截</small></span><input id="setProxyUrl" name="proxyUrl" type="text" spellcheck="false" autocomplete="off" value="' + esc(cfg.proxyUrl || '') + '" placeholder="https://你的代理.workers.dev"></label>' : '') +
        '<label class="form-field"><span>API Key <small>' + (cfg.hasKey ? '已配置 · 尾号 ' + esc(cfg.keyHint || '••••') : '未配置') + '</small></span><div class="key-wrap"><input id="setApiKey" name="apiKey" type="password" spellcheck="false" autocomplete="new-password" placeholder="' + (cfg.hasKey ? '已保存密钥，留空表示不修改' : '粘贴北辰 API Key（sk- 开头）') + '"><button type="button" class="key-eye" id="keyEyeBtn" data-action="toggle-key" aria-label="显示或隐藏密钥">' + I('eye') + '</button></div></label>' +
        '<p class="hint" id="settingsKeyHint">' + esc(keySourceSentence(cfg.keySource)) + (clientMode ? '。Key 只保存在这台设备的浏览器里，只会发给你填写的接口或代理；不会进入聊天记录或备份。' : '。密钥只保存在本机服务端，不会写进浏览器存储或聊天记录。') + '</p>' +
        (clientMode ? '<p class="hint">北辰接口不开放浏览器跨域（CORS）：直连若报错，请把随项目的 <code>worker/cors-proxy.js</code> 部署成代理，并把地址填到上面的「CORS 代理地址」。回答不设 max_tokens / 上下文条数上限。</p>' : '') +
        '<div class="form-actions"><button type="submit" class="btn primary" id="saveSettingsBtn">' + I('check') + '保存并测试连接</button>' + ((clientMode ? cfg.hasKey : cfg.keySource === 'config') ? '<button type="button" class="btn ghost" data-action="clear-key" id="clearKeyBtn">' + (clientMode ? '清除浏览器密钥' : '清除本地覆盖') + '</button>' : '') + '</div>' +
        '</form><div id="settingsResult" class="settings-result" role="status" hidden></div></section>';
    const body = '<div class="settings-grid">' + mainSetHtml +
      '<div class="settings-side">' +
      '<section class="settings-section"><div class="set-head"><div><h3>外观与阅读</h3><p>长时间看公式，也要舒服</p></div></div>' +
      '<div class="pref-row"><span>主题</span><div class="seg-control">' + themeBtn('auto', '跟随系统') + themeBtn('light', '浅色') + themeBtn('dark', '深色') + '</div></div>' +
      '<div class="pref-row"><span>正文大小</span><div class="seg-control">' + readBtn('normal', '标准') + readBtn('comfortable', '舒适') + readBtn('large', '大') + '</div></div></section>' +
      '<section class="settings-section"><div class="set-head"><div><h3>数据与备份</h3><p>' + D.conversations.filter((c) => c.messages.length).length + ' 段对话 · ' + D.notes.length + ' 道收藏 · 保存在此浏览器</p></div></div>' +
      '<div class="data-actions"><button type="button" class="btn soft" data-action="export-data">' + I('download') + '导出备份</button><button type="button" class="btn soft" data-action="import-data">' + I('upload') + '导入备份</button></div>' +
      '<div class="data-danger"><button type="button" class="text-btn" data-action="clear-conversations">清空所有对话</button><span>·</span><button type="button" class="text-btn danger" data-action="clear-all-data">重置全部数据</button></div></section>' +
      '<section class="settings-about"><img src="./icons/favicon.svg" alt=""><div><b>知微 · 数学学习助手</b><span>v' + APP_VERSION + ' · GPT-6.3 Astra · 图片识题 &amp; LaTeX' + (locked ? ' · 云端常开' : (clientMode ? ' · 纯前端' : '')) + '</span></div></section>' +
      '</div></div>';
    openModal({ title: '设置', kicker: 'SETTINGS', body, className: 'modal-wide settings-modal', kind: 'settings' });
    const form = $('#settingsForm');
    if (form) form.addEventListener('submit', (e) => { e.preventDefault(); saveAndTestSettings(form); });
  }
  async function saveAndTestSettings(form) {
    if (form.dataset.busy === '1') return;
    const fd = new FormData(form);
    setSettingsBusy(form, true, '正在保存…');
    setSettingsResult('info', '正在保存连接设置…');
    const btn = $('#saveSettingsBtn');
    try {
      let data;
      if (isClientMode()) {
        const ai = clientAi();
        const cur = ai.loadConfig();
        const key = String(fd.get('apiKey') || '').trim();
        const next = ai.saveConfig({
          baseUrl: fd.get('baseUrl'), model: fd.get('model'), proxyUrl: fd.get('proxyUrl'), apiKey: key || cur.apiKey,
        });
        if (state.backend) state.backend.config = ai.publicConfig(next);
        state.upstreamStatus = null;
        const keyInput = $('#setApiKey');
        if (keyInput) { keyInput.value = ''; keyInput.type = 'password'; keyInput.placeholder = next.apiKey ? '已保存密钥，留空表示不修改' : '粘贴北辰 API Key（sk- 开头）'; }
        const hint = $('#settingsKeyHint');
        if (hint) hint.textContent = keySourceSentence('browser') + '。Key 只保存在这台设备的浏览器里，只会发给你填写的接口或代理；不会进入聊天记录或备份。';
        const nameEl = $('#setModelName');
        if (nameEl) nameEl.textContent = prettyModel(next.model);
        const summaryEl = $('#setConnSummary');
        if (summaryEl) summaryEl.textContent = next.baseUrl + ' · ' + (next.apiKey ? '密钥尾号 ' + next.apiKey.slice(-4) + ' · 本机浏览器' : '尚未配置密钥');
        if (btn) btn.innerHTML = '<span class="btn-spinner"></span>正在测试连接…';
        setSettingsResult('info', '设置已保存，正在测试连接…');
        data = await ai.testConnection(next);
      } else {
        const patch = {
          baseUrl: String(fd.get('baseUrl') || '').trim(),
          model: String(fd.get('model') || '').trim(),
        };
        const key = String(fd.get('apiKey') || '').trim();
        if (key) patch.apiKey = key;
        let res = await fetch(apiUrl('settings'), { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) });
        let j = await res.json().catch(() => ({}));
        if (!res.ok) { const err = new Error((j.error && j.error.message) || ('保存失败（HTTP ' + res.status + '）')); err.code = j.error && j.error.code; throw err; }
        if (!state.backend) state.backend = { ok: true, app: 'zhiwei' };
        state.backend.config = j.config;
        state.upstreamStatus = null;
        const keyInput = $('#setApiKey');
        if (keyInput) { keyInput.value = ''; keyInput.type = 'password'; keyInput.placeholder = j.config.hasKey ? '已保存密钥，留空表示不修改' : '粘贴北辰 API Key（sk- 开头）'; }
        const hint = $('#settingsKeyHint');
        if (hint) hint.textContent = keySourceSentence(j.config.keySource) + '。密钥只保存在本机服务端，不会写进浏览器存储或聊天记录。';
        const nameEl = $('#setModelName');
        if (nameEl) nameEl.textContent = prettyModel(j.config.model);
        const summaryEl = $('#setConnSummary');
        if (summaryEl) summaryEl.textContent = j.config.baseUrl + ' · ' + (j.config.hasKey ? '密钥尾号 ' + j.config.keyHint + ' · ' + sourceLabel(j.config.keySource) : '尚未配置密钥');
        if (btn) btn.innerHTML = '<span class="btn-spinner"></span>正在测试连接…';
        setSettingsResult('info', '设置已保存，正在测试连接…');
        res = await fetch(apiUrl('test'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        data = await res.json().catch(() => ({}));
        if (!res.ok || !data.ok) { const err = new Error((data.error && data.error.message) || ('连接测试失败（HTTP ' + res.status + '）')); err.code = data.error && data.error.code; throw err; }
      }
      state.upstreamStatus = { ok: true, at: Date.now() };
      const pill = $('#connStatusPill');
      if (pill) { pill.className = 'status-pill ok'; pill.innerHTML = '<i></i>已连接'; }
      updateModelUI(); renderSidebar();
      setSettingsResult('ok', '连接成功 · ' + prettyModel(data.model || state.backend.config.model) + ' 已就绪（' + (formatLatency(data.latencyMs) || '已响应') + '）。');
      if (btn) { btn.disabled = false; btn.innerHTML = I('check') + '已保存并连接'; }
      form.dataset.busy = '0';
      showToast('连接成功，可以开始提问了');
    } catch (err) {
      state.upstreamStatus = { ok: false, message: err.message || '连接失败', code: err.code || 'error', at: Date.now() };
      const pill = $('#connStatusPill');
      if (pill) { pill.className = 'status-pill err'; pill.innerHTML = '<i></i>连接异常'; }
      updateModelUI(); renderSidebar();
      setSettingsResult('bad', err.message || '操作失败，请检查设置后重试。');
      if (btn) { btn.disabled = false; btn.innerHTML = I('check') + '保存并测试连接'; }
      form.dataset.busy = '0';
    }
  }
  async function clearLocalKey() {
    const btn = $('#clearKeyBtn');
    if (btn) btn.disabled = true;
    if (isClientMode()) {
      try {
        const ai = clientAi();
        const cur = ai.loadConfig();
        const next = ai.saveConfig({ ...cur, apiKey: '' });
        if (state.backend) state.backend.config = ai.publicConfig(next);
        state.upstreamStatus = null;
        updateModelUI(); renderSidebar();
        showToast('已清除浏览器里的 API Key');
        openSettingsModal();
      } catch (err) {
        setSettingsResult('bad', err.message || '清除失败');
        if (btn) btn.disabled = false;
      }
      return;
    }
    setSettingsResult('info', '正在清除本地保存的密钥…');
    try {
      const res = await fetch(apiUrl('settings'), { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clearKey: true }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) throw new Error((data.error && data.error.message) || '清除失败');
      if (state.backend) state.backend.config = data.config;
      state.upstreamStatus = null;
      updateModelUI(); renderSidebar();
      showToast(data.config.hasKey ? '已清除本地覆盖，改用 ' + sourceLabel(data.config.keySource) : '已清除本地密钥');
      openSettingsModal();
    } catch (err) {
      setSettingsResult('bad', err.message || '清除失败');
      if (btn) btn.disabled = false;
    }
  }

  async function testCloudConnection(btn) {
    if (btn) btn.disabled = true;
    setSettingsResult('info', '正在测试云端连接…');
    try {
      const res = await fetch(apiUrl('test'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) { const err = new Error((data.error && data.error.message) || ('连接测试失败（HTTP ' + res.status + '）')); err.code = data.error && data.error.code; throw err; }
      state.upstreamStatus = { ok: true, at: Date.now() };
      updateModelUI(); renderSidebar();
      const pill = $('#connStatusPill');
      if (pill) { pill.className = 'status-pill ok'; pill.innerHTML = '<i></i>已连接'; }
      setSettingsResult('ok', '云端连接成功 · ' + prettyModel(data.model || (state.backend && state.backend.config && state.backend.config.model) || 'gpt-6.3-astra') + ' 已就绪（' + (formatLatency(data.latencyMs) || '已响应') + '）。');
    } catch (err) {
      state.upstreamStatus = { ok: false, message: err.message || '云端连接失败', code: err.code || 'error', at: Date.now() };
      updateModelUI(); renderSidebar();
      const pill = $('#connStatusPill');
      if (pill) { pill.className = 'status-pill err'; pill.innerHTML = '<i></i>连接异常'; }
      setSettingsResult('bad', err.message || '云端连接失败，请稍后再试。');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  /* ---------------- 导入导出 / 清空 ---------------- */
  function downloadFile(filename, content, mime) {
    try {
      const blob = new Blob([content], { type: mime || 'application/octet-stream' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      return true;
    } catch (e) {
      showToast('导出失败，请检查浏览器下载权限。', 'error');
      return false;
    }
  }
  function exportConversationMarkdown() {
    const conv = getActiveConv();
    if (!conv || !conv.messages.length) { showToast('当前没有可导出的对话。'); return; }
    const safeTitle = conv.title.replace(/[\\/:*?"<>|]/g, '_').slice(0, 40) || '对话';
    const lines = ['# ' + conv.title, '', '> 知微 · ' + modeLabel(conv.mode) + '模式 · 导出时间 ' + formatFullDate(Date.now()), '', '---', ''];
    for (const m of conv.messages) {
      if (m.role === 'user') {
        lines.push('## 我', '');
        if (m.images && m.images.length) lines.push('> 附图 ' + m.images.length + ' 张（保存在知微应用内）', '');
        if (m.content) lines.push(m.content, '');
      } else if (m.content) {
        lines.push('## 知微', '');
        if (m.error) lines.push('> 备注：' + m.error, '');
        lines.push(m.content, '');
      }
    }
    lines.push('---', '', '*由知微 · 数学学习助手导出*');
    if (downloadFile('知微-' + safeTitle + '-' + dayKey(Date.now()) + '.md', lines.join('\n'), 'text/markdown;charset=utf-8')) showToast('已导出当前对话');
  }
  function exportAllData() {
    const payload = JSON.stringify(D, null, 2);
    const stamp = dayKey(Date.now()).replace(/-/g, '') + '-' + pad2(new Date().getHours()) + pad2(new Date().getMinutes());
    if (downloadFile('zhiwei-backup-' + stamp + '.json', payload, 'application/json;charset=utf-8')) {
      const bytes = new Blob([payload]).size;
      showToast(bytes > 256 * 1024 * 1024 ? '备份已导出，但超过 256MB 的备份可能无法在浏览器中一次导入' : '完整备份已导出');
    }
  }
  function importAllDataFromText(text) {
    let parsed;
    try { parsed = JSON.parse(text); } catch (e) { showToast('备份文件不是有效的 JSON。', 'error'); return; }
    if (!parsed || typeof parsed !== 'object' || (!Array.isArray(parsed.conversations) && !Array.isArray(parsed.notes))) {
      showToast('这个文件不像是知微的备份。', 'error'); return;
    }
    const imported = Store.normalizeState(parsed);
    confirmDialog({
      title: '恢复这份备份？', kicker: 'IMPORT BACKUP',
      message: '导入后会覆盖当前浏览器里的对话、错题本和偏好设置。建议先导出当前数据留底。',
      confirmLabel: '覆盖并恢复',
      onConfirm: async () => {
        cancelAllJobs();
        const previous = D;
        D = imported;
        const saved = await persistNow();
        if (!saved) {
          D = previous;
          ensureActiveConversation();
          renderAll();
          showToast('恢复保存失败，原对话、收藏和设置均保持不变。', 'error');
          return;
        }
        closeModal();
        state.page = 'chat'; state.historyQuery = ''; state.notesQuery = ''; state.notesFilter = 'all';
        const hi = $('#historySearch'); if (hi) hi.value = '';
        drafts.clear();
        ensureActiveConversation();
        applyTheme(D.settings.theme, { persist: false });
        applyReading(D.settings.reading);
        renderAll();
        showToast('备份已恢复');
      },
    });
  }
  async function clearAllConversations() {
    cancelAllJobs();
    const previousRaw = JSON.stringify(D);
    D.conversations = [];
    D.activeId = null;
    state.page = 'chat';
    state.symbolsOpen = false;
    drafts.clear();
    ensureActiveConversation();
    const saved = await persistNow();
    if (!saved) {
      D = JSON.parse(previousRaw);
      ensureActiveConversation();
      renderAll();
      showToast('清空保存失败，原对话仍在。', 'error');
      return;
    }
    renderAll();
    showToast('对话已清空，错题本保留');
  }
  async function resetAllData() {
    cancelAllJobs();
    const previous = D;
    D = Store.makeDefaultState();
    state.page = 'chat'; state.historyQuery = ''; state.notesFilter = 'all'; state.notesQuery = ''; state.symbolsOpen = false;
    const hi = $('#historySearch'); if (hi) hi.value = '';
    drafts.clear();
    ensureActiveConversation();
    const saved = await persistNow();
    if (!saved) {
      D = previous;
      ensureActiveConversation();
      renderAll();
      showToast('重置保存失败，原数据保持不变。', 'error');
      return;
    }
    applyTheme(D.settings.theme, { persist: false });
    applyReading(D.settings.reading);
    renderAll();
    showToast('已重置全部本地数据');
  }

  /* ---------------- 动作分发 ---------------- */
  function onDocumentClick(e) {
    const codeBtn = e.target.closest('[data-copy-code]');
    if (codeBtn) {
      const block = codeBtn.closest('.code-block');
      const code = block ? $('pre code', block) : null;
      if (code) {
        copyText(code.textContent || '').then((ok) => {
          if (!ok) { showToast('复制失败，请手动选择代码。', 'error'); return; }
          const label = $('span', codeBtn);
          if (label) label.textContent = '已复制';
          codeBtn.classList.add('copied');
          setTimeout(() => { if (label) label.textContent = '复制'; codeBtn.classList.remove('copied'); }, 1600);
        });
      }
      return;
    }
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    if (action === 'modal-backdrop') {
      if (e.target === btn) closeModal();
      return;
    }
    if (btn.disabled) return;

    switch (action) {
      case 'open-sidebar': openSidebar(); break;
      case 'close-sidebar': closeSidebar(); break;
      case 'new-chat': startNewChat((getActiveConv() && getActiveConv().mode) || D.settings.mode || 'solve'); break;
      case 'mode':
      case 'switch-mode':
      case 'set-mode': requestMode(btn.dataset.mode); break;
      case 'page': openPage(btn.dataset.page); break;
      case 'open-settings': closeSidebar(); openSettingsModal(); break;
      case 'close-modal': closeModal(); break;
      case 'confirm-yes': {
        const cb = state.modal && state.modal.onConfirm;
        if (typeof cb === 'function') cb();
        break;
      }
      case 'toggle-theme': {
        const dark = document.documentElement.dataset.theme === 'dark';
        applyTheme(dark ? 'light' : 'dark');
        break;
      }
      case 'export-conversation': exportConversationMarkdown(); break;
      case 'set-theme': applyTheme(btn.dataset.theme); updateThemeButtons(); break;
      case 'set-reading': D.settings.reading = btn.dataset.reading; applyReading(D.settings.reading); persistSoon(); break;
      case 'open-conv': switchConversation(btn.dataset.id); break;
      case 'toggle-pin': {
        const c = getConv(btn.dataset.id);
        if (c) { c.pinned = !c.pinned; persistSoon(); renderHistory(); showToast(c.pinned ? '已置顶' : '已取消置顶'); }
        break;
      }
      case 'delete-conv': {
        const c = getConv(btn.dataset.id);
        if (!c) break;
        confirmDialog({
          title: '删除这段对话？', kicker: 'DELETE CHAT',
          message: '「' + c.title + '」将从本机删除，无法恢复。已经收进错题本的题目不会被删除。',
          confirmLabel: '删除对话', danger: true,
          onConfirm: async () => {
            const running = jobByConv.get(c.id) || (activeStream && activeStream.convId === c.id ? activeStream : null);
            if (running) { cancelJobStream(running); if (activeStream === running) activeStream = null; }
            D.conversations = D.conversations.filter((x) => x.id !== c.id);
            try { if (window.ZWMemory) window.ZWMemory.removeConversationMemory(D, c.id); } catch (e) { /* memory optional */ }
            if (D.activeId === c.id) {
              const next = D.conversations.filter((x) => x.messages.length > 0).sort((a, b) => b.updatedAt - a.updatedAt)[0];
              D.activeId = next ? next.id : null;
              if (next) D.settings.mode = next.mode;
              ensureActiveConversation();
            }
            pruneOtherEmpties(D.activeId);
            closeModal();
            persistSoon();
            renderAll();
            showToast('对话已删除');
          },
        });
        break;
      }
      case 'use-starter': {
        const conv = getActiveConv(); if (!conv) break;
        const draft = getDraft(conv.id);
        draft.text = btn.dataset.text || '';
        const ta = $('#composer');
        if (ta) { ta.value = draft.text; autosize(ta); ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); refreshSendButton(); }
        break;
      }
      case 'send': submitMessage(); break;
      case 'stop': stopStream(); break;
      case 'attach-image': {
        const input = $('#fileInput');
        if (input) input.click();
        break;
      }
      case 'toggle-symbols': {
        state.symbolsOpen = !state.symbolsOpen;
        const p = $('#symbolPalette'); const b = $('#symbolToggle');
        if (p) p.hidden = !state.symbolsOpen;
        if (b) b.setAttribute('aria-expanded', state.symbolsOpen ? 'true' : 'false');
        break;
      }
      case 'insert-symbol': insertAtCursor(btn.dataset.insert || ''); break;
      case 'remove-draft-image': removeDraftImage(btn.dataset.imgId); break;
      case 'preview-draft-image': {
        const draft = getActiveDraft();
        const idx = draft.images.findIndex((i) => i.id === btn.dataset.imgId);
        if (idx >= 0) openLightbox(draft.images.filter((i) => !i.loading), Math.max(0, draft.images.filter((i) => !i.loading).findIndex((i) => i.id === btn.dataset.imgId)));
        break;
      }
      case 'preview-msg-image': {
        const conv = getActiveConv(); const msg = conv && conv.messages.find((m) => m.id === btn.dataset.msgId);
        if (msg && msg.images) openLightbox(msg.images, Number(btn.dataset.index) || 0);
        break;
      }
      case 'preview-note-image': {
        const note = D.notes.find((n) => n.id === btn.dataset.noteId);
        if (note && note.images) openLightbox(note.images, Number(btn.dataset.index) || 0);
        break;
      }
      case 'review-image': {
        const note = D.notes.find((n) => n.id === btn.dataset.noteId);
        if (note && note.images) openLightbox(note.images, Number(btn.dataset.index) || 0);
        break;
      }
      case 'lightbox-thumb': {
        if (state.lightbox) { state.lightbox.index = Number(btn.dataset.index) || 0; renderLightbox(); }
        break;
      }
      case 'copy-msg': {
        const conv = getActiveConv(); const msg = conv && conv.messages.find((m) => m.id === btn.dataset.msgId);
        if (msg) copyText(msg.content || '').then((ok) => showToast(ok ? '已复制回答（Markdown / LaTeX 原文）' : '复制失败，请手动选择文字。', ok ? '' : 'error'));
        break;
      }
      case 'regenerate': regenerate(btn.dataset.msgId); break;
      case 'continue-new': continueInNewConversation(btn.dataset.convId); break;
      case 'load-earlier': {
        const conv = getActiveConv();
        if (conv && conv.id === btn.dataset.convId) {
          const sc = $('#chatScroll');
          state.preserveScroll = sc ? { height: sc.scrollHeight, top: sc.scrollTop } : null;
          state.threadLimits.set(conv.id, (state.threadLimits.get(conv.id) || 8) + 8);
          renderChatPage();
        }
        break;
      }
      case 'followup': {
        const ft = btn.dataset.text || '';
        if (ft === '请给完整解答' && D.settings.progressiveHints) { D.settings.progressiveHints = false; persistSoon(); renderChatPage(); }
        submitMessage(ft, { override: true });
        break;
      }
      case 'save-note': {
        const conv = getActiveConv();
        if (conv) toggleNoteForMessage(conv.id, btn.dataset.msgId, btn);
        break;
      }
      case 'go-solve': requestMode('solve'); break;
      case 'open-context-info': openContextInfo(); break;
      case 'toggle-learning-memory': {
        if (!window.ZWMemory) break;
        D.settings.memoryEnabled = !D.settings.memoryEnabled;
        if (D.settings.memoryEnabled) { window.ZWMemory.syncLearningEvents(D); window.ZWMemory.recomputeDerived(D); }
        persistNow().then((ok) => { renderAll(); showToast(ok ? (D.settings.memoryEnabled ? '跨对话学习记忆已开启：下一轮起会把相关学习背景带入所有对话。' : '已暂停跨对话记忆：下一轮不再发送学习背景。') : '保存失败，请重试。', ok ? '' : 'error'); });
        break;
      }
      case 'save-learning-memory': {
        if (!window.ZWMemory) break;
        window.ZWMemory.recordExplicitProfile(D, { goal: ($('#learningGoal') || {}).value || '', examDate: ($('#learningDate') || {}).value || '', preference: ($('#learningPreference') || {}).value || '' });
        persistNow().then((ok) => { renderAll(); showToast(ok ? (D.settings.memoryEnabled ? '学习档案已保存，下一次提问生效。' : '学习档案已保存；开启「启用跨对话记忆」后才会发送。') : '保存失败，请重试。', ok ? '' : 'error'); });
        break;
      }
      case 'rebuild-learning-memory': {
        if (!window.ZWMemory) break;
        const added = window.ZWMemory.syncLearningEvents(D); window.ZWMemory.recomputeDerived(D);
        persistSoon(); renderAll();
        showToast('已重新分析本地复习记录：新增 ' + added + ' 条学习事件。');
        break;
      }
      case 'analyze-history-memory': {
        if (!window.ZWMemory) break;
        if (!D.settings.memoryEnabled) { showToast('请先启用跨对话记忆，再分析历史对话。', 'info'); break; }
        const res = window.ZWMemory.analyzeConversationHistory(D, { force: false });
        window.ZWMemory.syncLearningEvents(D); window.ZWMemory.recomputeDerived(D); persistSoon(); renderAll();
        showToast('历史对话本地分析完成：扫描 ' + res.scanned + ' 个、跳过未变化 ' + res.skipped + ' 个、更新学习经历 ' + res.episodes + ' 段、新增候选 ' + res.candidates + ' 条（需你确认）。');
        break;
      }
      case 'memory-candidate': {
        if (!window.ZWMemory) break;
        const ok = window.ZWMemory.resolveCandidateEvent(D, btn.dataset.id, btn.dataset.decision || 'confirm');
        if (ok) { persistSoon(); renderAll(); showToast(btn.dataset.decision === 'confirm' ? '已确认，这条记忆现在生效。' : '已忽略并屏蔽，之后重新分析不会复活。'); }
        break;
      }
      case 'revalidate-concept': startRevalidation(btn.dataset.id || ''); break;
      case 'open-concept-detail': openConceptDetail(btn.dataset.id || ''); break;
      case 'set-study-minutes': {
        const m = Number(btn.dataset.minutes); if ([10, 20, 30].includes(m)) { D.settings.studyMinutes = m; persistSoon(); renderLearningPage(); }
        break;
      }
      case 'plan-item-action': {
        if (!window.ZWMemory) break; const status = ['accepted', 'completed', 'skipped'].includes(btn.dataset.status) ? btn.dataset.status : '';
        if (status && btn.dataset.id) { D.memory.planStatus = D.memory.planStatus || {}; D.memory.planStatus[btn.dataset.id] = status; persistSoon(); renderLearningPage(); showToast(status === 'completed' ? '已记录完成（仅计划状态，不伪造掌握证据）。' : (status === 'skipped' ? '今天已跳过这个建议。' : '已接受建议，按自己的节奏开始即可。')); }
        break;
      }
      case 'plan-start': {
        const type = btn.dataset.type || ''; const targets = String(btn.dataset.target || '').split('+').filter(Boolean); const id = btn.dataset.id || '';
        if (id) { D.memory.planStatus = D.memory.planStatus || {}; D.memory.planStatus[id] = 'accepted'; persistSoon(); }
        if (type === 'review' && targets[0]) { if (!startReviewSession([targets[0]])) { showToast('这道错题可能在错题本中不存在或已标记掌握。', 'info'); renderLearningPage(); } }
        else if (type === 'continue' && targets[0]) { const c = (D.conversations || []).find((x) => x.id === targets[0]); if (c) switchConversation(c.id); else showToast('最近对话不存在。', 'info'); }
        else if (targets[0]) { startRevalidation(targets[0]); }
        break;
      }
      case 'ai-analyze-conversation': analyzeConversationWithAI(btn.dataset.convId || ''); break;
      case 'open-source-conv': { const c = (D.conversations || []).find((x) => x.id === btn.dataset.convId); if (c) switchConversation(c.id); break; }
      case 'clear-learning-memory': {
        if (!window.ZWMemory) break;
        confirmDialog({ title: '清空学习记忆？', message: '会删除学习目标、偏好、学习事件和知识点状态，并关闭跨对话记忆。对话、错题和复习记录保持不变。', confirmLabel: '清空并关闭', danger: true, onConfirm: () => { window.ZWMemory.clearMemory(D); persistSoon(); renderAll(); showToast('已清空学习记忆并暂停发送；对话、错题和复习记录不变。'); } });
        break;
      }
      case 'toggle-progressive-hints': {
        D.settings.progressiveHints = !D.settings.progressiveHints;
        persistSoon();
        renderChatPage();
        showToast(D.settings.progressiveHints ? '渐进提示已开启：知微先只给下一步方向，不直接给完整解答。' : '渐进提示已关闭：下一轮恢复完整讲解。');
        break;
      }
      case 'regen-summary': regenerateSummaryForActive(); break;
      case 'toggle-context-compress': {
        D.settings.contextCompress = D.settings.contextCompress === false;
        persistSoon();
        closeModal();
        renderChatPage();
        showToast(D.settings.contextCompress ? '已启用上下文压缩（只影响发给模型的上下文，本地历史不变）' : '已暂停上下文压缩：下次发送将使用完整历史');
        break;
      }
      case 'start-review': startReviewSession(); break;
      case 'enroll-notes-review': enrollAllNotesForReview(); break;
      case 'review-note-now': reviewNoteNow(btn.dataset.id); break;
      case 'add-review': {
        if (btn.dataset.id) { addToReview(btn.dataset.id); showToast('已加入闭卷复习：到期时隐藏答案，先自己做一遍。'); }
        break;
      }
      case 'review-exit': state.reviewSession = null; renderAll(); break;
      case 'review-hint': if (state.reviewSession) { state.reviewSession.hintUsed = true; renderReviewPage(); } break;
      case 'review-reveal': if (state.reviewSession) { state.reviewSession.showAnswer = true; renderReviewPage(); } break;
      case 'review-rate': rateReview(btn.dataset.result); break;
      case 'review-error-tag': chooseReviewErrorTag(btn.dataset.tag || ''); break;
      case 'set-note-filter': state.notesFilter = btn.dataset.filter || 'all'; updateNotesSummary(); renderNotesList(); break;
      case 'reset-note-filter': state.notesFilter = 'all'; state.notesQuery = ''; { const si = $('#notesSearch'); if (si) si.value = ''; } updateNotesSummary(); renderNotesList(); break;
      case 'open-note': openNoteModal(btn.dataset.id); break;
      case 'toggle-mastered': toggleMastered(btn.dataset.id); break;
      case 'toggle-note-mastered-modal': {
        const id = btn.dataset.id;
        toggleMastered(id);
        if (D.notes.some((n) => n.id === id)) openNoteModal(id); else closeModal();
        break;
      }
      case 'delete-note': {
        const n = D.notes.find((x) => x.id === btn.dataset.id);
        if (!n) break;
        confirmDialog({ title: '删除这道收藏？', message: '删除后无法恢复，但原对话不会受影响。', confirmLabel: '删除收藏', danger: true, onConfirm: () => { closeModal(); deleteNoteConfirmed(n.id); } });
        break;
      }
      case 'delete-note-modal': {
        const id = btn.dataset.id;
        const n = D.notes.find((x) => x.id === id);
        if (!n) break;
        confirmDialog({ title: '删除这道收藏？', message: '删除后无法恢复，但原对话不会受影响。', confirmLabel: '删除收藏', danger: true, onConfirm: () => { closeModal(); deleteNoteConfirmed(id); } });
        break;
      }
      case 'practice-note': practiceFromNote(btn.dataset.id); break;
      case 'toggle-key': {
        const input = $('#setApiKey');
        if (input) {
          const show = input.type === 'password';
          input.type = show ? 'text' : 'password';
          btn.innerHTML = I(show ? 'eye' : 'eye');
          btn.setAttribute('aria-label', show ? '隐藏密钥' : '显示密钥');
          btn.classList.toggle('on', show);
        }
        break;
      }
      case 'clear-key': clearLocalKey(); break;
      case 'test-cloud': testCloudConnection(btn); break;
      case 'export-data': exportAllData(); break;
      case 'import-data': { const inp = $('#importInput'); if (inp) inp.click(); break; }
      case 'clear-conversations':
        confirmDialog({ title: '清空所有对话？', message: '所有对话记录会从本机删除，错题本会保留。此操作无法撤销。', confirmLabel: '清空对话', danger: true, onConfirm: () => { closeModal(); clearAllConversations(); } });
        break;
      case 'clear-all-data':
        confirmDialog({ title: '重置全部本地数据？', message: '所有对话、错题本和偏好设置都会清空，且无法恢复。如果还想保留，请先取消并导出备份。', confirmLabel: '全部重置', danger: true, onConfirm: () => { closeModal(); resetAllData(); } });
        break;
      default: break;
    }
  }

  /* ---------------- 事件监听 ---------------- */
  function bindEvents() {
    document.addEventListener('click', onDocumentClick);

    const composerInput = (e) => {
      if (e.target && e.target.id === 'composer') {
        const conv = getActiveConv(); if (!conv) return;
        const draft = getDraft(conv.id);
        draft.text = e.target.value;
        autosize(e.target);
        refreshSendButton();
        return;
      }
      if (e.target && e.target.id === 'historySearch') { state.historyQuery = e.target.value; renderHistory(); return; }
      if (e.target && e.target.id === 'notesSearch') { state.notesQuery = e.target.value; renderNotesList(); return; }
    };
    document.addEventListener('input', composerInput);

    document.addEventListener('keydown', (e) => {
      if (state.modal) {
        if (e.key === 'Escape') { e.preventDefault(); closeModal(); return; }
        if (e.key === 'Tab') {
          const layer = $('#modalLayer');
          const focusables = layer ? $$('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])', layer).filter((el) => el.offsetParent !== null || el === document.activeElement) : [];
          if (!focusables.length) { e.preventDefault(); return; }
          const first = focusables[0], last = focusables[focusables.length - 1];
          if (e.shiftKey && (document.activeElement === first || !layer.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
          else if (!e.shiftKey && (document.activeElement === last || !layer.contains(document.activeElement))) { e.preventDefault(); first.focus(); }
        }
        return;
      }
      const targetEl = e.target && e.target.nodeType === 1 ? e.target : null;
      if (targetEl && targetEl.matches('[role="button"][data-action]') && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
        targetEl.click();
        return;
      }
      const shortcutMod = e.ctrlKey || e.metaKey;
      if (shortcutMod && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        startNewChat((getActiveConv() && getActiveConv().mode) || D.settings.mode || 'solve');
        return;
      }
      if (shortcutMod && e.key === '/') {
        e.preventDefault();
        if (state.page !== 'chat') requestMode(D.settings.mode || 'solve');
        const ta = $('#composer'); if (ta) ta.focus();
        return;
      }
      if (e.target && e.target.id === 'composer') {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
          e.preventDefault();
          if (!activeStream) submitMessage();
        }
        if (e.key === 'Escape') { e.preventDefault(); if (activeStream) stopStream(); }
        return;
      }
      if (e.key === 'Escape') { if (document.body.classList.contains('sidebar-open')) { e.preventDefault(); closeSidebar(); } return; }
    });

    const fileInput = $('#fileInput');
    if (fileInput) fileInput.addEventListener('change', () => { addImageFiles(fileInput.files); fileInput.value = ''; });
    const importInput = $('#importInput');
    if (importInput) importInput.addEventListener('change', async () => {
      const file = importInput.files && importInput.files[0];
      importInput.value = '';
      if (!file) return;
      if (file.size > 256 * 1024 * 1024) { showToast('备份文件超过 256MB，无法导入。', 'error'); return; }
      try { const text = await file.text(); importAllDataFromText(text); }
      catch (e) { showToast('读取备份文件失败。', 'error'); }
    });

    let dragDepth = 0;
    const hasFiles = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
    const hideDrop = () => { dragDepth = 0; const ov = $('#dropOverlay'); if (ov) { ov.classList.remove('on'); ov.setAttribute('aria-hidden', 'true'); } };
    window.addEventListener('dragenter', (e) => {
      if (!hasFiles(e) || state.page !== 'chat' || state.modal) return;
      e.preventDefault(); dragDepth++; const ov = $('#dropOverlay'); if (ov) { ov.classList.add('on'); ov.setAttribute('aria-hidden', 'false'); }
    });
    window.addEventListener('dragover', (e) => {
      if (!hasFiles(e) || state.page !== 'chat' || state.modal) return;
      e.preventDefault(); e.dataTransfer.dropEffect = 'copy';
    });
    window.addEventListener('dragleave', (e) => {
      if (!hasFiles(e)) return;
      if (dragDepth > 0) dragDepth--;
      if (dragDepth <= 0) hideDrop();
    });
    window.addEventListener('drop', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault(); hideDrop();
      if (state.page !== 'chat' || state.modal) return;
      const files = Array.from(e.dataTransfer.files || []).filter((f) => f.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp|heic|heif)$/i.test(f.name || ''));
      if (!files.length) { showToast('请拖入 PNG、JPG、WebP 或 GIF 图片。'); return; }
      addImageFiles(files);
    });
    window.addEventListener('paste', (e) => {
      if (state.page !== 'chat' || state.modal) return;
      const target = e.target;
      if (target && target.id === 'setApiKey') return;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') && target.id !== 'composer' && target.id !== 'historySearch' && target.id !== 'notesSearch') return;
      const items = e.clipboardData && e.clipboardData.items ? Array.from(e.clipboardData.items) : [];
      const files = items.filter((it) => it.kind === 'file' && it.type.startsWith('image/')).map((it) => it.getAsFile()).filter(Boolean);
      if (files.length) {
        e.preventDefault();
        addImageFiles(files);
      }
    });
    const wakeBackgroundJobs = () => {
      // 回到页面/重新联网：立刻拉一次后台任务快照，并尝试接续尚未恢复的任务
      for (const s of runningJobs.values()) { try { if (s.jobPollNow) s.jobPollNow(); } catch (e) { /* ignore */ } }
      if (state.backend) resumePendingJobs().catch(() => {});
    };
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { persistNow(); return; }
      wakeBackgroundJobs();
    });
    window.addEventListener('online', wakeBackgroundJobs);
    window.addEventListener('pageshow', wakeBackgroundJobs);
    window.addEventListener('error', (e) => clientDiag('window-error', { message: (e && e.message) || '', stack: (e && e.error && e.error.stack) || '' }));
    window.addEventListener('unhandledrejection', (e) => clientDiag('unhandled-rejection', { message: (e && e.reason && e.reason.message) || String((e && e.reason) || ''), stack: (e && e.reason && e.reason.stack) || '' }));
    window.addEventListener('pagehide', () => { if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; Store.saveNow(D).catch(() => {}); } });
  }

  /* ---------------- 启动 ---------------- */
  async function init() {
    const hideBoot = () => {
      const boot = $('#boot');
      if (!boot || boot.classList.contains('done')) return;
      boot.classList.add('done');
      setTimeout(() => { try { boot.remove(); } catch (e) { /* ignore */ } }, 240);
    };
    let uiReady = false;
    let recovered = 0;
    let restoredPending = false;
    try {
      try {
        const savedTheme = localStorage.getItem('zhiwei.theme');
        if (savedTheme) document.documentElement.dataset.theme = resolvedTheme(savedTheme);
      } catch (e) { /* ignore */ }
      try { D = await Store.load(); }
      catch (e) { D = Store.makeDefaultState(); showToast('读取本地数据失败，本次会以空白状态启动。', 'error'); }
      restoredPending = restorePendingJobRefs(D);
      try { if (window.ZWMemory && window.ZWMemory.syncLearningEvents(D)) persistSoon(200); } catch (e) { /* memory optional */ }
      // 修复旧版卡住后留下的空回答占位：页面被关闭/连接中断后，不该永远停在「加载中」
      for (const c of (D.conversations || [])) {
        for (const m of (c.messages || [])) {
          if (m && m.role === 'assistant' && !m.jobId && !m.error && !m.stopped && !m.content && !m.reasoning) {
            m.error = '上次回答没有完成（连接中断或页面被关闭），请点击「重试」再发一次。';
            m.errorCode = 'interrupted';
            recovered++;
          }
        }
        const msgs = c.messages || [];
        const lastMsg = msgs[msgs.length - 1];
        if (lastMsg && lastMsg.role === 'user') {
          msgs.push({
            id: uid('msg'), role: 'assistant', content: '', createdAt: lastMsg.createdAt + 1,
            model: 'gpt-6.3-astra', error: '上次回答没有完成（连接中断或页面被关闭），请点击「重试」再发一次。', errorCode: 'interrupted',
          });
          recovered++;
        }
      }
      applyTheme(D.settings.theme, { persist: false });
      applyReading(D.settings.reading);
      $$('[data-icon]').forEach((el) => { el.innerHTML = I(el.dataset.icon); });
      const qp = new URLSearchParams(location.search);
      const bootMode = qp.get('mode');
      const bootPage = qp.get('page');
      if (bootPage === 'notes') state.page = 'notes';
      if (bootMode === 'solve' || bootMode === 'chat') {
        D.conversations = D.conversations.filter((c) => c.messages.length > 0);
        D.activeId = null;
        D.settings.mode = bootMode;
        state.page = 'chat';
      }
      if (qp.has('mode') || qp.has('page')) {
        try { history.replaceState(null, '', location.pathname); } catch (e) { /* ignore */ }
      }
      pruneOtherEmpties(null);
      ensureActiveConversation();
      bindEvents();
      renderAll();
      updateThemeButtons();
      uiReady = true;
      refreshBackend().then(() => { renderSidebar(); resumePendingJobs().catch(() => {}); });
    } catch (e) {
      try { showToast('启动时遇到一点问题，已跳过部分恢复。', 'error'); } catch (e2) { /* ignore */ }
      if (!uiReady) {
        try {
          if (!D) D = Store.makeDefaultState();
          ensureActiveConversation();
          bindEvents();
          renderAll();
          uiReady = true;
        } catch (e3) { /* last resort: at least reveal the page */ }
      }
    } finally {
      hideBoot();
    }
    // 恢复结果的写盘放到界面显示之后的后台空闲时段，绝不阻塞进入界面
    if (recovered > 0 || restoredPending) {
      const persistRecovery = () => { try { Store.saveNow(D).catch(() => {}); } catch (e) { /* ignore */ } };
      if (typeof requestIdleCallback === 'function') requestIdleCallback(persistRecovery, { timeout: 2500 });
      else setTimeout(persistRecovery, 500);
    }
    if ('serviceWorker' in navigator) {
      const registerSW = () => {
        navigator.serviceWorker.register('./sw.js?v=20261222o', { updateViaCache: 'none' })
          .then((reg) => { try { reg.update(); } catch (e) { /* ignore */ } })
          .catch(() => { /* offline shell optional */ });
      };
      if (document.readyState === 'complete') registerSW();
      else window.addEventListener('load', registerSW, { once: true });
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
