/* 知微 · 本地数据层：IndexedDB 优先，localStorage 兜底 */
(function () {
  'use strict';

  const DB_NAME = 'zhiwei-study';
  const DB_VERSION = 1;
  const STORE_NAME = 'kv';
  const STATE_KEY = 'state';
  const LS_KEY = 'zhiwei.state.v1';

  const DEFAULT_SETTINGS = Object.freeze({ mode: 'solve', theme: 'auto', reading: 'normal' });

  function makeDefaultState() {
    return {
      version: 1,
      conversations: [],
      activeId: null,
      notes: [],
      settings: { ...DEFAULT_SETTINGS },
      meta: { createdAt: Date.now() },
    };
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
    }
    // 保留没有内容的 assistant 占位（旧版卡住/流式中途关闭会留下它），由界面恢复流程转成可重试错误
    if (!msg.content.trim() && !(msg.images && msg.images.length) && !msg.error && msg.role !== 'assistant') return null;
    return msg;
  }

  function normalizeConversation(raw, now) {
    if (!raw || typeof raw !== 'object') return null;
    const created = toTime(raw.createdAt, now);
    const messages = Array.isArray(raw.messages)
      ? raw.messages.map((m, i) => normalizeMessage(m, created + i)).filter(Boolean).slice(0, 500)
      : [];
    return {
      id: String(raw.id || uid('conv')),
      title: String(raw.title || '新对话').trim().slice(0, 80) || '新对话',
      mode: raw.mode === 'chat' ? 'chat' : 'solve',
      pinned: Boolean(raw.pinned),
      createdAt: created,
      updatedAt: toTime(raw.updatedAt, messages.length ? messages[messages.length - 1].createdAt : created),
      messages,
    };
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
    };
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
    base.activeId = base.conversations.some((c) => c.id === raw.activeId) ? raw.activeId : null;
    if (raw.meta && typeof raw.meta === 'object') base.meta.createdAt = toTime(raw.meta.createdAt, now);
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
    let raw = null;
    try {
      raw = await idbGet();
    } catch (e) {
      try { raw = JSON.parse(localStorage.getItem(LS_KEY) || 'null'); } catch (e2) { raw = null; }
    }
    if (!raw) {
      try { raw = JSON.parse(localStorage.getItem(LS_KEY) || 'null'); } catch (e) { raw = null; }
    }
    return normalizeState(raw);
  }

  async function saveNow(state) {
    const plain = JSON.parse(JSON.stringify(state));
    try {
      await idbSet(plain);
      return 'indexeddb';
    } catch (e) {
      try {
        localStorage.setItem(LS_KEY, JSON.stringify(plain));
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
