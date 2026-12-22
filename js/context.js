/* 知微 · 上下文工作区（v1.4.0）
 * 本地完整历史永远不动；这里只决定「这一轮发给模型的上下文」：
 * 检查点摘要 + 未覆盖原文 + 最近原文（默认 6 轮），历史图片按需保留。
 * 浏览器与 Node 测试共用；三端（电脑端 / 纯前端 / Worker）请求前都经过同一构造器。 */
(function (root) {
  'use strict';

  const DEFAULTS = Object.freeze({
    triggerTokens: 16000,
    auxMessages: 30,
    auxTokens: 10000,
    recentMessages: 12,          // 最近 6 轮完整问答（一轮 ≈ user + assistant）
    summaryUpdateMessages: 8,    // 新增 8 条原文后再刷新检查点
    summaryUpdateTokens: 6000,
    imageTokens: 800,            // 视觉 token 粗估；真实值以接口 usage 为准
    maxImageMessagesDefault: 1,  // 默认仅保留「当前题」那一组图片
    maxImageMessagesLookback: 3, // 用户明确要求回看时保留最近 3 组
  });

  function estimateTextTokens(text) {
    const s = String(text || '');
    let cjk = 0, ascii = 0, other = 0;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if ((c >= 0x4e00 && c <= 0x9fff) || (c >= 0x3400 && c <= 0x4dbf)) cjk++;
      else if (c < 128) { if (c !== 32 && c !== 10 && c !== 13 && c !== 9) ascii++; }
      else other++;
    }
    return Math.ceil(cjk + ascii / 3.6 + other / 1.6);
  }
  function estimateMessagesTokens(messages) {
    let n = 0;
    for (const m of messages || []) {
      n += 4 + estimateTextTokens(m && m.content);
      if (m && Array.isArray(m.images)) n += m.images.length * DEFAULTS.imageTokens;
    }
    return n;
  }
  function sourceMessages(convOrMessages) {
    const arr = Array.isArray(convOrMessages) ? convOrMessages : ((convOrMessages && convOrMessages.messages) || []);
    return arr.filter((m) => m && (m.role === 'user' || m.role === 'assistant') && !m.error && (String(m.content || '').trim() || (m.role === 'user' && m.images && m.images.length)));
  }
  function sourceHash(messages) {
    let h = 0x811c9dc5;
    const mix = (s) => { for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); } };
    for (const m of messages || []) {
      const content = String((m && m.content) || '');
      mix((m && m.id) || ''); mix('|'); mix((m && m.role) || ''); mix('|'); mix(String(content.length)); mix('|'); mix(content); mix('\n');
    }
    return ('00000000' + (h >>> 0).toString(16)).slice(-8);
  }
  function summaryHasContent(s) {
    if (!s || typeof s !== 'object') return false;
    return ['topics', 'facts', 'formulas', 'mistakes', 'unresolved', 'imageRefs'].some((k) => Array.isArray(s[k]) && s[k].length) || Boolean(String(s.text || '').trim());
  }
  function flattenSummary(s) {
    if (!s) return '';
    const lines = [];
    const add = (label, key, prefix) => {
      const arr = Array.isArray(s[key]) ? s[key].filter((x) => String(x || '').trim()).slice(0, 20) : [];
      if (arr.length) lines.push(label + '：\n' + arr.map((x, i) => (prefix || '- ') + String(x).replace(/\s+/g, ' ').trim()).join('\n'));
    };
    add('学习内容/主题', 'topics');
    add('已确认的结论与事实', 'facts');
    add('关键公式（保留 LaTeX）', 'formulas');
    add('学生的错误与易混点', 'mistakes');
    add('尚未解决的问题', 'unresolved');
    add('涉及的图片（原图保存在本地）', 'imageRefs');
    if (!lines.length && s.text) lines.push(String(s.text).trim());
    return lines.join('\n\n');
  }
  function summaryMessage(summary) {
    return { role: 'user', content: '【此前对话的检查点摘要 · 自动生成，仅用于回顾前文，不是新的提问】\n' + flattenSummary(summary) + '\n【摘要结束；以下为最近的原始对话，请优先依据原文与当前问题作答】' };
  }
  function summarizePlan(source, opts) {
    const o = { ...DEFAULTS, ...(opts || {}) };
    const recentStart = Math.max(0, source.length - Math.max(1, Number(o.recentMessages) || DEFAULTS.recentMessages));
    return { recentStart, covered: source.slice(0, recentStart), recent: source.slice(recentStart) };
  }
  function resolveExistingSummary(source, existing, plan) {
    if (!summaryHasContent(existing) || typeof existing.throughMessageId !== 'string') return null;
    const idx = source.findIndex((m) => m.id === existing.throughMessageId);
    if (idx < 0) return null;
    const expected = sourceHash(source.slice(0, idx + 1));
    if (existing.sourceHash && existing.sourceHash !== expected) return null;
    if (!existing.sourceHash) return null;
    // 摘要只能覆盖已经不在最近原文窗口里的消息，不能与最近窗口重叠
    if (idx >= plan.recentStart) return null;
    return { index: idx, summary: existing };
  }
  /**
   * @param convOrMessages 对话对象（含 messages / contextSummary）或消息数组
   * @param opts { compress, triggerTokens, ... }
   * @returns { messages, meta: { estimatedTokens, fullTokens, savedTokens, compressed, summarizedMessages, droppedImages, keptImageMessages, needsSummary, summarizeMessages, throughMessageId, sourceHash, reason } }
   */
  function buildWorkingContext(convOrMessages, opts) {
    const o = { ...DEFAULTS, ...(opts || {}) };
    const conv = Array.isArray(convOrMessages) ? { messages: convOrMessages } : (convOrMessages || {});
    const source = sourceMessages(conv.messages);
    const fullTokens = estimateMessagesTokens(source);
    const plan = summarizePlan(source, o);
    const existing = conv.contextSummary;
    const resolved = resolveExistingSummary(source, existing, plan);
    const compressEnabled = o.compress !== false;
    const shouldCompress = compressEnabled && plan.recentStart > 0 && (fullTokens > o.triggerTokens || (source.length > o.auxMessages && fullTokens > o.auxTokens));
    let work = source.map((m) => ({ ...m, ...(m.images ? { images: m.images.slice() } : {}) }));
    let compressed = false;
    let summarizedMessages = 0;
    if (resolved) {
      work = [summaryMessage(resolved.summary), ...source.slice(resolved.index + 1).map((m) => ({ ...m, ...(m.images ? { images: m.images.slice() } : {}) }))];
      compressed = true;
      summarizedMessages = resolved.index + 1;
    }
    // 图片按需：默认只保留最后一组带图消息（当前题）；用户明确要求回看时保留最近 3 组
    const lastUser = [...source].reverse().find((m) => m.role === 'user');
    const looksBack = Boolean(lastUser && /(回看|往回看|上一张|上上图|上面(?:那张|的)?(?:图|照片)|刚才(?:那张|的)?图|前面(?:那张|的)?图|之前的(?:图|照片)|图\s*\d+|第\s*\d+\s*题.{0,4}(?:图|照片))/.test(String(lastUser.content || '')));
    const maxKeep = Math.max(1, Number(looksBack ? o.maxImageMessagesLookback : o.maxImageMessagesDefault) || 1);
    const imageMsgIndexes = [];
    let droppedImages = 0, keptImageMessages = 0;
    if (compressEnabled) {
      work.forEach((m, i) => { if (m.role === 'user' && Array.isArray(m.images) && m.images.length) imageMsgIndexes.push(i); });
      const keepIdx = new Set(imageMsgIndexes.slice(-maxKeep));
      for (let i = 0; i < work.length; i++) {
        const m = work[i];
        if (m.role !== 'user' || !Array.isArray(m.images) || !m.images.length) continue;
        if (keepIdx.has(i)) { keptImageMessages++; continue; }
        const n = m.images.length;
        droppedImages += n;
        delete m.images;
        m.content = (m.content ? m.content + '\n' : '') + '（此处原有 ' + n + ' 张图片，为节省上下文未重复发送；原图仍完整保存在本地对话中）';
      }
    }
    const estimatedTokens = estimateMessagesTokens(work);
    // 是否需要后台生成/刷新检查点摘要
    let needsSummary = false, reason = '';
    if (compressEnabled && plan.recentStart > 0) {
      if (shouldCompress) {
        if (!resolved) { needsSummary = true; reason = 'no_summary'; }
        else {
          const uncovered = source.slice(resolved.index + 1, plan.recentStart);
          if (uncovered.length >= o.summaryUpdateMessages || estimateMessagesTokens(uncovered) > o.summaryUpdateTokens) { needsSummary = true; reason = 'summary_stale'; }
        }
      }
    }
    return {
      messages: work,
      meta: {
        estimatedTokens, fullTokens, savedTokens: Math.max(0, fullTokens - estimatedTokens), compressed,
        summarizedMessages, droppedImages, keptImageMessages, looksBack, needsSummary,
        summarizeMessages: plan.covered, throughMessageId: plan.covered.length ? plan.covered[plan.covered.length - 1].id : '', sourceHash: plan.covered.length ? sourceHash(plan.covered) : '',
        reason, triggerTokens: o.triggerTokens, recentMessages: o.recentMessages,
      },
    };
  }

  const api = { DEFAULTS, estimateTextTokens, estimateMessagesTokens, sourceHash, summaryHasContent, flattenSummary, summarizePlan, buildWorkingContext };
  root.ZWContext = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
