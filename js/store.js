/* 知微 · 本地数据层：IndexedDB 优先，localStorage 兜底 */
(function () {
  'use strict';

  const DB_NAME = 'zhiwei-study';
  const DB_VERSION = 1;
  const STORE_NAME = 'kv';
  const STATE_KEY = 'state';
  const LS_KEY = 'zhiwei.state.v1';

  const DEFAULT_SETTINGS = Object.freeze({ mode: 'solve', theme: 'auto', reading: 'normal', contextCompress: true, progressiveHints: false, studyMinutes: 20 });

  function makeDefaultState() {
    const s = {
      version: 2,
      conversations: [],
      activeId: null,
      notes: [],
      reviews: [],
      reviewLogs: [],
      settings: { ...DEFAULT_SETTINGS },
      meta: { createdAt: Date.now() },
    };
    if (window.ZWMemory) { s.learner = window.ZWMemory.makeDefaultLearner(); s.memory = window.ZWMemory.makeDefaultMemory(); Object.assign(s.settings, window.ZWMemory.normalizeSettings({})); }
    return s;
  }

  function uid(prefix) {
    try {
      if (window.crypto && window.crypto.randomUUID) return (prefix || 'id') + '_' + window.crypto.randomUUID();
    } catch (e) { /* fall through */ }
    return (prefix || 'id') + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
  }

  function toTime(v, fallback) {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : fallback;
  }

  function normalizeImage(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const dataUrl = typeof raw.dataUrl === 'string' ? raw.dataUrl : '';
    if (!/^data:image\/(?:png|jpeg|jpg|webp|gif);base64,/i.test(dataUrl) || dataUrl.length > 4000000) return null;
    const out = {
      id: String(raw.id || uid('img')),
      name: String(raw.name || '题目图片').slice(0, 80),
      dataUrl,
      width: Number(raw.width) || 0,
      height: Number(raw.height) || 0,
    };
    if (typeof raw.ctxDataUrl === 'string' && /^data:image\/(?:png|jpeg|jpg|webp);base64,/i.test(raw.ctxDataUrl) && raw.ctxDataUrl.length <= 1200000) out.ctxDataUrl = raw.ctxDataUrl;
    return out;
  }

  function normalizeMessage(raw, fallbackTime) {
    if (!raw || typeof raw !== 'object') return null;
    if (raw.role !== 'user' && raw.role !== 'assistant') return null;
    const msg = {
      id: String(raw.id || uid('msg')),
      role: raw.role,
      content: typeof raw.content === 'string' ? raw.content : '',
      createdAt: toTime(raw.createdAt, fallbackTime),
    };
    if (raw.role === 'user' && Array.isArray(raw.images)) {
      const images = raw.images.map(normalizeImage).filter(Boolean).slice(0, 4);
      if (images.length) msg.images = images;
    }
    if (raw.role === 'assistant') {
      if (typeof raw.reasoning === 'string' && raw.reasoning) msg.reasoning = raw.reasoning;
      if (typeof raw.model === 'string' && raw.model) msg.model = raw.model;
      if (typeof raw.error === 'string' && raw.error) msg.error = raw.error;
      if (raw.errorCode) msg.errorCode = String(raw.errorCode);
      if (typeof raw.jobId === 'string' && raw.jobId) msg.jobId = raw.jobId.slice(0, 120);
      if (Number.isFinite(Number(raw.latencyMs)) && Number(raw.latencyMs) > 0) msg.latencyMs = Number(raw.latencyMs);
      if (raw.usage && typeof raw.usage === 'object') {
        msg.usage = {
          prompt_tokens: Number(raw.usage.prompt_tokens) || 0,
          completion_tokens: Number(raw.usage.completion_tokens) || 0,
          total_tokens: Number(raw.usage.total_tokens) || 0,
        };
      }
      if (raw.finishReason) msg.finishReason = String(raw.finishReason);
      if (raw.stopped) msg.stopped = true;
      if (Array.isArray(raw.artifacts)) {
        const arts = raw.artifacts.filter((a) => a && typeof a === 'object' && (a.type === 'plot_function' || a.type === 'plot_vectors')).slice(0, 20).map((a) => {
          if (a.type === 'plot_function') {
            const pts = Array.isArray(a.points) ? a.points.slice(0, 400).map((p) => (Array.isArray(p) && Number.isFinite(Number(p[0])) && Number.isFinite(Number(p[1])) ? [Number(p[0]), Number(p[1])] : null)) : [];
            return { id: String(a.id || '').slice(0, 80), type: 'plot_function', title: String(a.title || '').slice(0, 120), expression: String(a.expression || '').slice(0, 200), xMin: Number(a.xMin), xMax: Number(a.xMax), yMin: Number(a.yMin), yMax: Number(a.yMax), points: pts };
          }
          const vectors = Array.isArray(a.vectors) ? a.vectors.slice(0, 8).filter((v) => v && Number.isFinite(Number(v.x)) && Number.isFinite(Number(v.y))).map((v) => ({ x: Number(v.x), y: Number(v.y), label: String(v.label || '').slice(0, 24) })) : [];
          return { id: String(a.id || '').slice(0, 80), type: 'plot_vectors', title: String(a.title || '').slice(0, 120), vectors, showSpan: Boolean(a.showSpan) };
        });
        if (arts.length) msg.artifacts = arts;
      }
    }
    // 保留没有内容的 assistant 占位（旧版卡住/流式中途关闭会留下它），由界面恢复流程转成可重试错误
    if (!msg.content.trim() && !(msg.images && msg.images.length) && !msg.error && msg.role !== 'assistant') return null;
    return msg;
  }

  function normalizeConversation(raw, now) {
    if (!raw || typeof raw !== 'object') return null;
    const created = toTime(raw.createdAt, now);
    const messages = Array.isArray(raw.messages)
      ? raw.messages.map((m, i) => normalizeMessage(m, created + i)).filter(Boolean)
      : [];
    const out = {
      id: String(raw.id || uid('conv')),
      title: String(raw.title || '新对话').trim().slice(0, 80) || '新对话',
      mode: raw.mode === 'chat' ? 'chat' : 'solve',
      pinned: Boolean(raw.pinned),
      createdAt: created,
      updatedAt: toTime(raw.updatedAt, messages.length ? messages[messages.length - 1].createdAt : created),
      messages,
    };
    if (raw.contextSummary && typeof raw.contextSummary === 'object' && !Array.isArray(raw.contextSummary)) {
      const cs = raw.contextSummary;
      const summary = { version: 1, throughMessageId: String(cs.throughMessageId || ''), sourceHash: String(cs.sourceHash || ''), updatedAt: toTime(cs.updatedAt, now), model: String(cs.model || '').slice(0, 80) };
      for (const k of ['topics', 'facts', 'formulas', 'mistakes', 'unresolved', 'imageRefs']) {
        summary[k] = Array.isArray(cs[k]) ? cs[k].filter((x) => typeof x === 'string' && x.trim()).slice(0, 30).map((x) => x.slice(0, 300)) : [];
      }
      if (summary.throughMessageId && summary.sourceHash) out.contextSummary = summary;
    }
    return out;
  }

  function normalizeNote(raw, now) {
    if (!raw || typeof raw !== 'object') return null;
    const question = String(raw.question || '').trim();
    const answer = String(raw.answer || '').trim();
    if (!question && !answer) return null;
    const images = Array.isArray(raw.images) ? raw.images.map(normalizeImage).filter(Boolean).slice(0, 4) : [];
    return {
      id: String(raw.id || uid('note')),
      title: String(raw.title || '未命名题目').trim().slice(0, 80) || '未命名题目',
      question,
      answer,
      images,
      mode: raw.mode === 'chat' ? 'chat' : 'solve',
      createdAt: toTime(raw.createdAt, now),
      mastered: Boolean(raw.mastered),
      sourceConvId: raw.sourceConvId ? String(raw.sourceConvId) : '',
      sourceMsgId: raw.sourceMsgId ? String(raw.sourceMsgId) : '',
    };
  }

  function normalizeState(raw) {
    const base = makeDefaultState();
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
    const now = Date.now();
    const settingsRaw = raw.settings && typeof raw.settings === 'object' ? raw.settings : {};
    base.settings = {
      mode: settingsRaw.mode === 'chat' ? 'chat' : 'solve',
      theme: ['auto', 'light', 'dark'].includes(settingsRaw.theme) ? settingsRaw.theme : 'auto',
      reading: ['normal', 'comfortable', 'large'].includes(settingsRaw.reading) ? settingsRaw.reading : 'normal',
      contextCompress: settingsRaw.contextCompress !== false,
      progressiveHints: Boolean(settingsRaw.progressiveHints),
      studyMinutes: [10, 20, 30].includes(Number(settingsRaw.studyMinutes)) ? Number(settingsRaw.studyMinutes) : 20,
      ...(window.ZWMemory ? window.ZWMemory.normalizeSettings(settingsRaw) : {}),
    };
    if (window.ZWMemory) { base.learner = window.ZWMemory.normalizeLearner(raw.learner); base.memory = window.ZWMemory.normalizeMemory(raw.memory); }
    if (Array.isArray(raw.conversations)) {
      const seen = new Set();
      for (const c of raw.conversations) {
        const nc = normalizeConversation(c, now);
        if (nc && !seen.has(nc.id)) { seen.add(nc.id); base.conversations.push(nc); }
      }
    }
    if (Array.isArray(raw.notes)) {
      const seen = new Set();
      for (const n of raw.notes) {
        const nn = normalizeNote(n, now);
        if (nn && !seen.has(nn.id)) { seen.add(nn.id); base.notes.push(nn); }
      }
    }
    if (Array.isArray(raw.reviews)) {
      const seen = new Set();
      for (const r of raw.reviews) {
        if (!r || typeof r !== 'object') continue;
        const questionId = String(r.questionId || '');
        if (!questionId || seen.has(questionId) || !base.notes.some((n) => n.id === questionId)) continue;
        seen.add(questionId);
        base.reviews.push({
          id: String(r.id || uid('rev')),
          questionId,
          stage: Math.max(0, Math.min(6, Math.floor(Number(r.stage) || 0))),
          dueAt: toTime(r.dueAt, now),
          lastReviewedAt: toTime(r.lastReviewedAt, 0) || 0,
          lapses: Math.max(0, Math.floor(Number(r.lapses) || 0)),
          createdAt: toTime(r.createdAt, now),
        });
      }
    }
    if (Array.isArray(raw.reviewLogs)) {
      for (const l of raw.reviewLogs) {
        if (!l || typeof l !== 'object') continue;
        const questionId = String(l.questionId || '');
        if (!questionId || !base.notes.some((n) => n.id === questionId)) continue;
        const result = ['again', 'hard', 'good'].includes(l.result) ? l.result : 'again';
        base.reviewLogs.push({
          id: String(l.id || uid('rlog')),
          questionId,
          at: toTime(l.at, now),
          result,
          hintUsed: Boolean(l.hintUsed),
          durationMs: Math.max(0, Math.floor(Number(l.durationMs) || 0)),
          ...(typeof l.errorTag === 'string' && l.errorTag.trim() ? { errorTag: l.errorTag.trim().slice(0, 24) } : {}),
        });
      }
      base.reviewLogs = base.reviewLogs.slice(-5000);
    }
    base.activeId = base.conversations.some((c) => c.id === raw.activeId) ? raw.activeId : null;
    if (raw.meta && typeof raw.meta === 'object') {
      base.meta.createdAt = toTime(raw.meta.createdAt, now);
      base.meta.revision = Number.isFinite(Number(raw.meta.revision)) ? Math.max(0, Number(raw.meta.revision)) : 0;
      base.meta.updatedAt = toTime(raw.meta.updatedAt, base.meta.createdAt);
    }
    return base;
  }

  function openDb() {
    return new Promise((resolve, reject) => {
      if (!('indexedDB' in window)) { reject(new Error('IndexedDB unavailable')); return; }
      let req;
      try { req = window.indexedDB.open(DB_NAME, DB_VERSION); } catch (e) { reject(e); return; }
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
      req.onblocked = () => reject(new Error('IndexedDB blocked'));
    });
  }

  function idbGet() {
    return openDb().then((db) => new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(STATE_KEY);
      req.onsuccess = () => { resolve(req.result || null); db.close(); };
      req.onerror = () => { reject(req.error); db.close(); };
    }));
  }

  function idbSet(value) {
    return openDb().then((db) => new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(value, STATE_KEY);
      tx.oncomplete = () => { resolve(true); db.close(); };
      tx.onerror = () => { reject(tx.error || new Error('IndexedDB write failed')); db.close(); };
      tx.onabort = () => { reject(tx.error || new Error('IndexedDB write aborted')); db.close(); };
    }));
  }

  async function load() {
    let idbRaw = null;
    let idbFailed = false;
    try { idbRaw = await idbGet(); } catch (e) { idbFailed = true; }
    let localRaw = null;
    try { localRaw = JSON.parse(localStorage.getItem(LS_KEY) || 'null'); } catch (e) { localRaw = null; }
    const rev = (x) => Number(x && x.meta && x.meta.revision) || 0;
    let chosen = idbRaw;
    // IndexedDB 写入曾失败、localStorage 兜底更新过时，不能再用旧的 IndexedDB 状态覆盖较新数据
    if (localRaw && (!idbRaw || rev(localRaw) > rev(idbRaw))) {
      chosen = localRaw;
      if (!idbFailed) { try { await idbSet(localRaw); } catch (e) { /* 下次再同步 */ } }
    }
    return normalizeState(chosen);
  }

  async function saveNow(state) {
    const plain = JSON.parse(JSON.stringify(state));
    const previous = plain.meta && typeof plain.meta === 'object' ? plain.meta : {};
    const now = Date.now();
    plain.meta = { ...previous, createdAt: toTime(previous.createdAt, now), updatedAt: now, revision: (Number(previous.revision) || 0) + 1 };
    try {
      await idbSet(plain);
      if (state.meta && typeof state.meta === 'object') state.meta = plain.meta;
      return 'indexeddb';
    } catch (e) {
      try {
        localStorage.setItem(LS_KEY, JSON.stringify(plain));
        if (state.meta && typeof state.meta === 'object') state.meta = plain.meta;
        return 'localstorage';
      } catch (e2) {
        throw new Error('本地存储空间不足，请导出备份后清理旧对话或图片。');
      }
    }
  }

  window.ZWStore = {
    load,
    saveNow,
    normalizeState,
    makeDefaultState,
    uid,
    DEFAULT_SETTINGS,
  };
})();
