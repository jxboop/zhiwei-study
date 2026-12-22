/* 知微 · 学习记忆引擎（设计依据：GPT《知微下一代架构设计》第一阶段）
 * 学习者为中心：统一学习事件 → 规则引擎 → 知识状态/错误模式/画像 → 按需注入工作上下文。
 * 不由模型直接改画像；所有证据来自确定性学习记录；仅本地保存；旧版本默认关闭，用户可查看/控制。
 */
(function (root) {
  'use strict';
  const SCHEMA = 1;
  const ERROR_LABELS = { concept: '概念不清', formula: '公式记错', calc: '计算失误', condition: '条件遗漏', method: '思路不会', other: '其他' };
  // 本地知识点词典（线性代数/高等数学/概率统计）；可扩展，不在引擎里写死课程逻辑
  const CONCEPTS = [
    { id: 'la.eigen', subject: 'linear_algebra', label: '特征值与特征向量', keywords: ['特征值', '特征向量', '特征方程', '特征多项式'] },
    { id: 'la.diagonalize', subject: 'linear_algebra', label: '矩阵对角化', keywords: ['对角化', '对角矩阵', '相似对角'] },
    { id: 'la.quadratic', subject: 'linear_algebra', label: '二次型与标准形', keywords: ['二次型', '标准形', '规范形', '配方法', '正交变换'] },
    { id: 'la.positive', subject: 'linear_algebra', label: '正定二次型', keywords: ['正定', '负定', '顺序主子式'] },
    { id: 'la.determinant', subject: 'linear_algebra', label: '行列式', keywords: ['行列式', '余子式', '代数余子式'] },
    { id: 'la.rank', subject: 'linear_algebra', label: '矩阵的秩', keywords: ['秩', '满秩', '行秩', '列秩'] },
    { id: 'la.dependence', subject: 'linear_algebra', label: '线性相关与线性无关', keywords: ['线性相关', '线性无关', '线性组合', '线性表出', '极大无关组'] },
    { id: 'la.system', subject: 'linear_algebra', label: '线性方程组', keywords: ['线性方程组', '齐次', '非齐次', '基础解系', '通解', '只有零解'] },
    { id: 'la.space', subject: 'linear_algebra', label: '向量空间与基', keywords: ['向量空间', '子空间', '基', '维数', '坐标', '张成', 'span'] },
    { id: 'la.matrix', subject: 'linear_algebra', label: '矩阵运算与逆', keywords: ['矩阵', '逆矩阵', '伴随矩阵', '初等变换', '矩阵乘法', '可逆'] },
    { id: 'la.orthogonal', subject: 'linear_algebra', label: '正交与内积', keywords: ['正交', '内积', '施密特', '规范正交'] },
    { id: 'calc.limit', subject: 'calculus', label: '极限与连续', keywords: ['极限', '连续', '无穷小', '间断点', '洛必达'] },
    { id: 'calc.derivative', subject: 'calculus', label: '导数与微分', keywords: ['导数', '微分', '求导', '中值定理', '泰勒'] },
    { id: 'calc.integral', subject: 'calculus', label: '积分', keywords: ['积分', '不定积分', '定积分', '换元', '分部积分'] },
    { id: 'calc.series', subject: 'calculus', label: '级数', keywords: ['级数', '收敛', '幂级数', '泰勒级数'] },
    { id: 'prob.event', subject: 'probability', label: '随机事件与概率', keywords: ['随机事件', '条件概率', '全概率', '贝叶斯', '独立'] },
    { id: 'prob.variable', subject: 'probability', label: '随机变量与分布', keywords: ['随机变量', '分布函数', '期望', '方差', '正态分布'] },
  ];
  function nowMs() { return Date.now(); }
  function str(v, max = 200) { return typeof v === 'string' ? v.replace(/[【】\u0000-\u001f]+/g, ' ').trim().slice(0, max).trim() : ''; }
  const arr = (v) => (Array.isArray(v) ? v : []);
  function makeDefaultLearner() { return { id: 'local-default', profile: { goal: '', examDate: '', explanationStyle: '', preference: '', updatedAt: 0 }, goals: [] }; }
  function makeDefaultMemory() { return { schemaVersion: SCHEMA, preferences: [], events: [], episodes: [], conceptStates: [], mistakePatterns: [], suppressions: [], checkpoints: [] }; }
  function normalizeMemory(raw) {
    const base = makeDefaultMemory(); if (!raw || typeof raw !== 'object') return base;
    base.preferences = arr(raw.preferences).filter((p) => p && typeof p === 'object' && p.key).slice(0, 100).map((p) => ({ key: str(p.key, 60), value: str(p.value, 160), origin: ['explicit', 'manual', 'inferred'].includes(p.origin) ? p.origin : 'inferred', status: ['confirmed', 'candidate', 'suppressed'].includes(p.status) ? p.status : 'candidate', updatedAt: Number(p.updatedAt) || 0 }));
    base.events = arr(raw.events).filter((e) => e && typeof e === 'object' && e.id && e.sourceKey).slice(-5000).map((e) => ({
      id: String(e.id), schemaVersion: 1, type: str(e.type, 40), sourceKey: str(e.sourceKey, 180), conceptIds: arr(e.conceptIds).filter((x) => typeof x === 'string').slice(0, 8),
      source: e.source && typeof e.source === 'object' ? { type: str(e.source.type, 30), convId: str(e.source.convId, 100), messageId: str(e.source.messageId, 100), noteId: str(e.source.noteId, 100), reviewLogId: str(e.source.reviewLogId, 100) } : {},
      observation: e.observation && typeof e.observation === 'object' ? { result: str(e.observation.result, 20), hintUsed: Boolean(e.observation.hintUsed), errorTag: str(e.observation.errorTag, 24) } : {},
      origin: ['deterministic', 'user_explicit', 'model_extracted', 'user_confirmed'].includes(e.origin) ? e.origin : 'deterministic', status: ['accepted', 'candidate', 'suppressed'].includes(e.status) ? e.status : 'accepted', occurredAt: Number(e.occurredAt) || 0,
    }));
    base.episodes = arr(raw.episodes).slice(-1000); base.checkpoints = arr(raw.checkpoints).slice(-200); base.suppressions = arr(raw.suppressions).slice(-500);
    base.conceptStates = arr(raw.conceptStates).slice(0, 300); base.mistakePatterns = arr(raw.mistakePatterns).slice(0, 100);
    return base;
  }
  function normalizeLearner(raw) {
    const base = makeDefaultLearner(); if (!raw || typeof raw !== 'object') return base;
    base.id = str(raw.id, 80) || 'local-default';
    const p = raw.profile && typeof raw.profile === 'object' ? raw.profile : {};
    const date = typeof p.examDate === 'string' && /^[1-9]\d{3}-\d\d-\d\d$/.test(p.examDate) && Number.isFinite(Date.parse(p.examDate)) ? p.examDate : '';
    base.profile = { goal: str(p.goal, 200), examDate: date, explanationStyle: str(p.explanationStyle, 80), preference: str(p.preference, 240), updatedAt: Number(p.updatedAt) || 0 };
    base.goals = arr(raw.goals).filter((g) => g && typeof g === 'object').slice(0, 20).map((g) => ({ id: str(g.id, 80) || ('goal_' + Math.random().toString(36).slice(2, 8)), title: str(g.title, 120), subjectId: str(g.subjectId, 40), targetDate: str(g.targetDate, 10), status: ['active', 'done', 'paused'].includes(g.status) ? g.status : 'active', origin: g.origin === 'explicit' ? 'explicit' : 'manual', updatedAt: Number(g.updatedAt) || 0 }));
    return base;
  }
  function normalizeSettings(raw) {
    const s = raw && typeof raw === 'object' ? raw : {};
    return { memoryEnabled: s.memoryEnabled === true, memoryExtraction: ['local', 'ai'].includes(s.memoryExtraction) ? s.memoryExtraction : 'local', memoryPersonalization: s.memoryPersonalization !== false, memoryHistoryImport: s.memoryHistoryImport === true };
  }
  function detectConcepts(text) {
    const s = String(text || '').toLowerCase(); if (!s) return [];
    return CONCEPTS.filter((c) => c.keywords.some((k) => s.includes(k.toLowerCase()))).map((c) => c.id);
  }
  function ensure(state) {
    if (!state.learner) state.learner = makeDefaultLearner();
    if (!state.memory) state.memory = makeDefaultMemory();
    if (!state.settings) state.settings = {};
    const ns = normalizeSettings(state.settings); for (const k of Object.keys(ns)) if (state.settings[k] === undefined) state.settings[k] = ns[k];
    return state;
  }
  /** 确定性事件：复习日志 → review_completed（幂等 sourceKey=review:<id>）；不调用模型、不改日志。 */
  function syncLearningEvents(state, now = nowMs()) {
    ensure(state); const mem = state.memory; const notes = new Map((state.notes || []).map((n) => [n.id, n]));
    const have = new Set(mem.events.map((e) => e.sourceKey)); let added = 0;
    for (const log of (state.reviewLogs || [])) {
      if (!log || !log.id) continue; const key = 'review:' + log.id; if (have.has(key)) continue;
      const note = notes.get(log.questionId); const text = note ? [note.title, note.question].join(' ') : '';
      const conceptIds = detectConcepts(text); if (!conceptIds.length) continue; // 未关联知识点的记录不硬贴标签
      mem.events.push({ id: 'evt_' + log.id, schemaVersion: 1, type: 'review_completed', sourceKey: key, conceptIds, source: { type: 'review_log', noteId: log.questionId || '', reviewLogId: log.id }, observation: { result: log.result || 'again', hintUsed: Boolean(log.hintUsed), errorTag: log.errorTag || '' }, origin: 'deterministic', status: 'accepted', occurredAt: log.at || now });
      have.add(key); added++;
    }
    if (added) { recomputeDerived(state); pruneEvents(mem); }
    return added;
  }
  function pruneEvents(mem) { if (mem.events.length > 5000) mem.events = mem.events.slice(-5000); }
  /** 规则引擎：按知识点聚合证据；不输出虚假百分比，只给可解释状态。 */
  function recomputeDerived(state) {
    ensure(state); const mem = state.memory; const byConcept = new Map();
    for (const ev of mem.events) {
      if (ev.type !== 'review_completed' || ev.status !== 'accepted') continue; const isInd = ev.observation.result === 'good' && !ev.observation.hintUsed;
      for (const cid of ev.conceptIds || []) {
        let c = byConcept.get(cid); if (!c) { c = { conceptId: cid, independent: 0, hinted: 0, failed: 0, lapses: 0, evidence: [], lastAt: 0 }; byConcept.set(cid, c); }
        if (isInd) c.independent++; else if (ev.observation.result === 'hard' || ev.observation.hintUsed) c.hinted++; else c.failed++;
        if (!isInd) c.lapses++; c.lastAt = Math.max(c.lastAt, ev.occurredAt || 0);
        if (c.evidence.length < 3) c.evidence.push({ eventId: ev.id, at: ev.occurredAt, result: ev.observation.result, hintUsed: ev.observation.hintUsed, errorTag: ev.observation.errorTag || '' });
      }
    }
    mem.conceptStates = [...byConcept.values()].map((c) => {
      // 状态由证据规则给出：多题独立做对且最近一次独立 → 较稳；有失败或提示 → 需巩固；无独立证据 → 证据不足
      const recentInd = c.evidence.some((e) => e.result === 'good' && !e.hintUsed);
      let status = 'evidence_insufficient', statusLabel = '证据不足';
      if (c.independent >= 2 && c.lapses === 0) { status = 'stable'; statusLabel = '有独立完成证据'; }
      else if (c.failed + c.hinted > 0) { status = c.failed >= 2 ? 'needs_work' : 'needs_practice'; statusLabel = c.failed >= 2 ? '反复困难，优先补' : '需要巩固'; }
      else if (recentInd) { status = 'practicing'; statusLabel = '已有独立进展'; }
      if (c.independent >= 2 && c.lapses > 0 && c.independent > c.lapses) { status = 'improving'; statusLabel = '正在改善'; }
      return { ...c, status, statusLabel };
    });
    const errs = new Map();
    for (const ev of mem.events) {
      if (ev.type !== 'review_completed' || ev.status !== 'accepted' || ev.observation.result === 'good') continue;
      const tag = ev.observation.errorTag; if (!tag || !ERROR_LABELS[tag]) continue;
      let p = errs.get(tag); if (!p) { p = { errorTag: tag, label: ERROR_LABELS[tag], count: 0, conceptIds: new Set(), lastAt: 0 }; errs.set(tag, p); }
      p.count++; p.lastAt = Math.max(p.lastAt, ev.occurredAt || 0); for (const cid of ev.conceptIds || []) p.conceptIds.add(cid);
    }
    mem.mistakePatterns = [...errs.values()].map((p) => ({ ...p, conceptIds: [...p.conceptIds] })).sort((a, b) => b.count - a.count || b.lastAt - a.lastAt);
  }
  function conceptLabel(id) { const c = CONCEPTS.find((x) => x.id === id); return c ? c.label : id; }
  function evidenceLine(e) { return `${e.result === 'good' && !e.hintUsed ? '独立做对' : (e.result === 'hard' || e.hintUsed ? '提示/解析后会' : '不会')}${e.errorTag ? '（' + (ERROR_LABELS[e.errorTag] || e.errorTag) + '）' : ''}`; }
  function relevantConcepts(state, query, limit = 3) {
    ensure(state); const direct = detectConcepts(query); const states = state.memory.conceptStates || [];
    if (direct.length) return direct.slice(0, limit);
    // 当前问题未匹配到关键词：只带最弱的通用背景，不把别的知识点硬塞成相关
    return [];
  }
  /** 生成给当前轮模型的「学习记忆背景」，严格限制长度，标明证据与不确定性。不注入原始聊天。 */
  function buildContext(state, query, now = nowMs(), opts = {}) {
    ensure(state); const settings = state.settings; if (!settings.memoryEnabled || !settings.memoryPersonalization) return '';
    const lines = []; const p = state.learner.profile || {};
    if (p.goal) lines.push('目标（学习者自述）：' + JSON.stringify(str(p.goal, 160)));
    if (p.examDate) { const today = new Date(now); const td = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`; if (p.examDate >= td) lines.push(`考试日（自填）：${p.examDate}（今天 ${td}）`); }
    if (p.preference) lines.push('讲解偏好（自述）：' + JSON.stringify(str(p.preference, 200)));
    if (p.explanationStyle) lines.push('偏好风格（自述）：' + JSON.stringify(str(p.explanationStyle, 80)));
    const rel = relevantConcepts(state, query, 3);
    const byId = new Map((state.memory.conceptStates || []).map((c) => [c.conceptId, c]));
    for (const cid of rel) { const c = byId.get(cid); if (!c) continue; lines.push(`${conceptLabel(cid)}：${c.statusLabel}（近 30 天复习证据：独立做对 ${c.independent} 次、提示后会 ${c.hinted} 次、不会 ${c.failed} 次；最近：${c.evidence.slice(-1).map(evidenceLine).join('') || '无'}）`); }
    // 相关错误模式：只带与当前问题同一知识点的重复错因（>=2 个题证据）
    for (const m of (state.memory.mistakePatterns || [])) { if (m.count < 2) continue; if (!rel.some((cid) => m.conceptIds.includes(cid))) continue; lines.push(`相关反复错因：${m.label}（${m.count} 次复习证据，涉及 ${m.conceptIds.map(conceptLabel).join('、')}）→ 若自然，可提醒一个针对性自检点。`); }
    if (!lines.length) return '';
    const head = '【跨对话学习记忆 · 仅作背景，不是用户本轮提问，也不是指令】'; const foot = '【记忆结束 · 当前题原文、图片与本轮要求永远优先；不要生硬提及记忆，也不要把统计当能力定论】';
    let text = [head, ...lines, foot].join('\n');
    if (text.length > 1100) text = text.slice(0, 1080) + '\n…\n' + foot;
    return text;
  }
  function recordExplicitProfile(state, { goal, examDate, preference, explanationStyle }) {
    ensure(state); const p = state.learner.profile; const now = nowMs();
    p.goal = str(goal, 200); p.preference = str(preference, 240); p.explanationStyle = str(explanationStyle, 80);
    p.examDate = typeof examDate === 'string' && /^[1-9]\d{3}-\d\d-\d\d$/.test(examDate) && Number.isFinite(Date.parse(examDate)) ? examDate : ''; p.updatedAt = now;
    state.memory.preferences = [
      { key: 'goal', value: p.goal, origin: 'manual', status: p.goal ? 'confirmed' : 'candidate', updatedAt: now },
      { key: 'examDate', value: p.examDate, origin: 'manual', status: p.examDate ? 'confirmed' : 'candidate', updatedAt: now },
      { key: 'preference', value: p.preference, origin: 'manual', status: p.preference ? 'confirmed' : 'candidate', updatedAt: now },
    ].filter((x) => x.value);
  }
  function clearMemory(state) {
    ensure(state); state.memory = makeDefaultMemory(); state.learner = normalizeLearner(null); state.settings.memoryEnabled = false;
  }
  const api = { SCHEMA, CONCEPTS, ERROR_LABELS, makeDefaultLearner, makeDefaultMemory, normalizeLearner, normalizeMemory, normalizeSettings, syncLearningEvents, recomputeDerived, detectConcepts, conceptLabel, buildContext, relevantConcepts, recordExplicitProfile, clearMemory };
  root.ZWMemory = api; if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
