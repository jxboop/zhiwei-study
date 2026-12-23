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
  // GPT 任务块 3.1：明确的教学依赖关系；本轮只检索直接前置知识，不递归扩展
  const PREREQUISITES = {
    'la.eigen': ['la.determinant', 'la.system'], 'la.diagonalize': ['la.eigen'], 'la.quadratic': ['la.eigen', 'la.orthogonal'],
    'la.positive': ['la.quadratic'], 'la.determinant': ['la.matrix'], 'la.rank': ['la.matrix'], 'la.dependence': ['la.rank'],
    'la.system': ['la.dependence', 'la.rank'], 'la.space': ['la.dependence'], 'la.orthogonal': ['la.space'], 'la.matrix': [],
    'calc.limit': [], 'calc.derivative': ['calc.limit'], 'calc.integral': ['calc.derivative'], 'calc.series': ['calc.limit', 'calc.derivative'],
    'prob.event': [], 'prob.variable': ['prob.event'],
  };
  for (const c of CONCEPTS) c.prerequisites = [...(PREREQUISITES[c.id] || [])];
  function validateConceptGraph() {
    const ids = new Set(CONCEPTS.map((c) => c.id)); const errors = [];
    for (const c of CONCEPTS) for (const p of c.prerequisites || []) { if (!ids.has(p)) errors.push(c.id + ' -> missing ' + p); if (p === c.id) errors.push(c.id + ' self reference'); }
    const visiting = new Set(), done = new Set();
    const dfs = (id) => { if (visiting.has(id)) { errors.push('cycle at ' + id); return; } if (done.has(id)) return; visiting.add(id); const c = CONCEPTS.find((x) => x.id === id); for (const p of c ? c.prerequisites : []) dfs(p); visiting.delete(id); done.add(id); };
    for (const c of CONCEPTS) dfs(c.id);
    return errors;
  }
  function nowMs() { return Date.now(); }
  function str(v, max = 200) { return typeof v === 'string' ? v.replace(/[【】\u0000-\u001f]+/g, ' ').trim().slice(0, max).trim() : ''; }
  const arr = (v) => (Array.isArray(v) ? v : []);
  function makeDefaultLearner() { return { id: 'local-default', profile: { goal: '', examDate: '', explanationStyle: '', preference: '', updatedAt: 0 }, goals: [] }; }
  function makeDefaultMemory() { return { schemaVersion: SCHEMA, preferences: [], events: [], episodes: [], conceptStates: [], mistakePatterns: [], suppressions: [], checkpoints: [], planStatus: {} }; }
  function normalizeMemory(raw) {
    const base = makeDefaultMemory(); if (!raw || typeof raw !== 'object') return base;
    base.preferences = arr(raw.preferences).filter((p) => p && typeof p === 'object' && p.key).slice(0, 100).map((p) => ({ key: str(p.key, 60), value: str(p.value, 160), origin: ['explicit', 'manual', 'inferred'].includes(p.origin) ? p.origin : 'inferred', status: ['confirmed', 'candidate', 'suppressed'].includes(p.status) ? p.status : 'candidate', updatedAt: Number(p.updatedAt) || 0 }));
    base.events = arr(raw.events).filter((e) => e && typeof e === 'object' && e.id && e.sourceKey).slice(-5000).map((e) => ({
      id: String(e.id), schemaVersion: 1, type: str(e.type, 40), sourceKey: str(e.sourceKey, 180), conceptIds: arr(e.conceptIds).filter((x) => typeof x === 'string').slice(0, 8),
      source: e.source && typeof e.source === 'object' ? { type: str(e.source.type, 30), convId: str(e.source.convId, 100), messageId: str(e.source.messageId, 100), noteId: str(e.source.noteId, 100), reviewLogId: str(e.source.reviewLogId, 100) } : {},
      observation: e.observation && typeof e.observation === 'object' ? { result: str(e.observation.result, 20), hintUsed: Boolean(e.observation.hintUsed), errorTag: str(e.observation.errorTag, 24), ...(e.observation.note ? { note: str(e.observation.note, 160) } : {}) } : {},
      origin: ['deterministic', 'user_explicit', 'model_extracted', 'user_confirmed'].includes(e.origin) ? e.origin : 'deterministic', status: ['accepted', 'candidate', 'suppressed'].includes(e.status) ? e.status : 'accepted', occurredAt: Number(e.occurredAt) || 0,
      provenance: e.provenance === 'ai' ? 'ai' : 'rule', ...(Number.isFinite(Number(e.confidence)) ? { confidence: Math.max(0, Math.min(1, Number(e.confidence))) } : {}), ...(e.evidence ? { evidence: str(e.evidence, 100), preferenceKey: str(e.preferenceKey, 40), value: str(e.value, 240) } : {}),
    }));
    base.episodes = arr(raw.episodes).slice(-1000); base.checkpoints = arr(raw.checkpoints).slice(-200); base.suppressions = arr(raw.suppressions).slice(-500);
    base.conceptStates = arr(raw.conceptStates).slice(0, 300); base.mistakePatterns = arr(raw.mistakePatterns).slice(0, 100);
    base.planStatus = raw.planStatus && typeof raw.planStatus === 'object' && !Array.isArray(raw.planStatus) ? Object.fromEntries(Object.entries(raw.planStatus).slice(-300).filter(([k, v]) => typeof v === 'string' && ['proposed', 'accepted', 'completed', 'skipped'].includes(v)).map(([k, v]) => [String(k).slice(0, 120), v])) : {};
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
    return { memoryEnabled: s.memoryEnabled === true, memoryExtraction: ['local', 'ai'].includes(s.memoryExtraction) ? s.memoryExtraction : 'local', memoryPersonalization: s.memoryPersonalization !== false, memoryHistoryImport: s.memoryHistoryImport === true, memoryAiConsent: s.memoryAiConsent === true };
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
    const ordered = mem.events.slice().sort((a, b) => (Number(a.occurredAt) || 0) - (Number(b.occurredAt) || 0));
    for (const ev of ordered) {
      if (ev.status !== 'accepted' || !['review_completed', 'difficulty_reported', 'mistake_observed', 'understanding_reported'].includes(ev.type)) continue;
      const isReview = ev.type === 'review_completed'; const isInd = isReview && ev.observation.result === 'good' && !ev.observation.hintUsed;
      for (const cid of ev.conceptIds || []) {
        let c = byConcept.get(cid); if (!c) { c = { conceptId: cid, independent: 0, hinted: 0, failed: 0, reported: 0, lapses: 0, evidence: [], lastAt: 0, lastVerifiedAt: 0, verificationStreak: 0, lastResultAt: 0, independentDays: [] }; byConcept.set(cid, c); }
        if (isReview) {
          if (isInd) c.independent++; else if (ev.observation.result === 'hard' || ev.observation.hintUsed) c.hinted++; else c.failed++;
          if (isInd) { c.lastVerifiedAt = Math.max(c.lastVerifiedAt, Number(ev.occurredAt) || 0); c.verificationStreak += 1; const dk = localDayKey(ev.occurredAt); if (dk && !c.independentDays.includes(dk) && c.independentDays.length < 60) c.independentDays.push(dk); }
          else c.verificationStreak = 0;
          c.lastResultAt = Math.max(Number(c.lastResultAt) || 0, Number(ev.occurredAt) || 0);
          if (!isInd) c.lapses++; c.lastAt = Math.max(c.lastAt, ev.occurredAt || 0);
          if (c.evidence.length < 3) c.evidence.push({ eventId: ev.id, at: ev.occurredAt, result: ev.observation.result, hintUsed: ev.observation.hintUsed, errorTag: ev.observation.errorTag || '' });
        } else {
          c.reported++; c.lastAt = Math.max(c.lastAt, ev.occurredAt || 0);
          if (c.evidence.length < 3) c.evidence.push({ eventId: ev.id, at: ev.occurredAt, result: 'reported', hintUsed: false, errorTag: '', note: ev.observation.note || '主动表达的学习困难' });
        }
      }
    }
    mem.conceptStates = [...byConcept.values()].map((c) => {
      // 状态由证据规则给出：多题独立做对且最近一次独立 → 较稳；有失败或提示 → 需巩固；无独立证据 → 证据不足
      const recentInd = c.evidence.some((e) => e.result === 'good' && !e.hintUsed);
      let status = 'evidence_insufficient', statusLabel = '证据不足';
      if (c.independent >= 2 && c.lapses === 0) { status = 'stable'; statusLabel = '有独立完成证据'; }
      else if (c.failed + c.hinted > 0) { status = c.failed >= 2 ? 'needs_work' : 'needs_practice'; statusLabel = c.failed >= 2 ? '反复困难，优先补' : '需要巩固'; }
      else if (recentInd) { status = 'practicing'; statusLabel = '已有独立进展'; }
      if (c.reported > 0 && c.independent === 0) { status = 'needs_practice'; statusLabel = '主动表达过困难，需补'; }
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
  /** 第二阶段（GPT 设计）：本地确定性分析所有历史对话 → 学习经历 + 候选事件（不调用模型，不上传原文）。 */
  function analyzeConversationHistory(state, opts = {}) {
    ensure(state); const mem = state.memory; if (!state.settings.memoryEnabled && !opts.force) return { scanned: 0, skipped: 0, episodes: 0, candidates: 0, reason: 'disabled' };
    const now = opts.now || nowMs(); const convs = [...(state.conversations || [])].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    const cps = new Map((mem.checkpoints || []).map((c) => [c.convId, c])); const suppressed = new Set((mem.suppressions || []).map((s) => s.sourceKey).filter(Boolean));
    let scanned = 0, skipped = 0, episodes = 0, candidates = 0;
    for (const conv of convs) {
      if (!conv || !conv.id) continue; const msgs = (conv.messages || []).filter((m) => m && (m.role === 'user' || m.role === 'assistant') && !m.error && String(m.content || '').trim());
      if (!msgs.length) continue; scanned++;
      const hash = sourceDigest(msgs); const prev = cps.get(conv.id);
      if (!opts.force && prev && prev.sourceHash === hash) { skipped++; continue; }
      const allText = conv.title + ' ' + msgs.map((m) => m.content).join(' '); const topics = detectConcepts(allText);
      const epId = 'episode:' + conv.id; const last = msgs[msgs.length - 1]; const lastUser = [...msgs].reverse().find((m) => m.role === 'user');
      const ep = { id: epId, type: 'learning_episode', subjectId: topics[0] ? CONCEPTS.find((c) => c.id === topics[0]).subject : '', conceptIds: topics.slice(0, 6), summary: ('《' + (conv.title || '未命名对话') + '》共 ' + msgs.length + ' 条消息' + (topics.length ? '，涉及：' + topics.map(conceptLabel).join('、') : '') + (lastUser ? '；最近提问：' + str(lastUser.content, 120) : '')).slice(0, 260), outcome: 'explored', source: { convId: conv.id, messageIds: [msgs[0].id, last.id].filter(Boolean) }, createdAt: prev ? (mem.episodes.find((e) => e.id === epId)?.createdAt || now) : now, updatedAt: now, sourceHash: hash, origin: 'deterministic' };
      const idx = mem.episodes.findIndex((e) => e.id === epId); if (idx >= 0) mem.episodes[idx] = ep; else mem.episodes.push(ep); if (mem.episodes.length > 1000) mem.episodes = mem.episodes.slice(-1000); episodes++;
      // 候选：只从用户明确自述提取弱证据，等待用户确认；不把 AI 回答当证据
      for (const m of msgs) {
        if (m.role !== 'user') continue; const text = String(m.content || ''); if (text.length > 600) continue;
        const difficulty = /(我不会|我不懂|我没听懂|没听课|我不理解|我总是|老是|容易错|记不住|搞混|分不清|不太会|卡在)/.test(text);
        const goal = /(我要考|期末考试|目标|想学会|我希望|计划在|考研)/.test(text);
        if (!difficulty && !goal) continue; const cids = detectConcepts(text); if (!cids.length) continue;
        const type = difficulty ? 'difficulty_reported' : 'goal_declared'; const sourceKey = 'history:' + conv.id + ':' + m.id + ':' + type;
        if (suppressed.has(sourceKey) || mem.events.some((e) => e.sourceKey === sourceKey)) continue;
        mem.events.push({ id: 'evt_cand_' + conv.id + '_' + m.id, schemaVersion: 1, type, sourceKey, conceptIds: cids.slice(0, 4), source: { type: 'history_message', convId: conv.id, messageId: m.id }, observation: { result: 'candidate', hintUsed: false, errorTag: '', note: str(text, 140) }, origin: 'deterministic', status: 'candidate', occurredAt: m.createdAt || now }); candidates++;
      }
      const cp = { convId: conv.id, sourceHash: hash, updatedAt: now, messageCount: msgs.length }; if (prev) Object.assign(prev, cp); else mem.checkpoints.push(cp);
    }
    if (mem.checkpoints.length > 400) mem.checkpoints = mem.checkpoints.slice(-400);
    return { scanned, skipped, episodes, candidates };
  }
  function sourceDigest(msgs) { let h = 0x811c9dc5; const mix = (s) => { for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); } }; for (const m of msgs) { mix(m.id || ''); mix(String((m.content || '').length)); mix(m.content || ''); } return ('00000000' + (h >>> 0).toString(16)).slice(-8); }
  function ingestAiCandidates(state, convId, candidates) {
    ensure(state); if (!state.settings.memoryEnabled) return { added: 0, reason: 'disabled' };
    const conv = (state.conversations || []).find((c) => c.id === convId); if (!conv || !Array.isArray(candidates)) return { added: 0, reason: 'no_conversation' };
    const byId = new Map((conv.messages || []).filter((m) => m && m.role === 'user' && typeof m.content === 'string').map((m) => [m.id, m.content]));
    const suppressions = new Set((state.memory.suppressions || []).map((s) => s.sourceKey)); let added = 0, dupes = 0, suppressed = 0;
    const prefValues = { explanation_style: ['intuition_then_formal', 'formal_then_intuition', 'visual_first'], example_first: ['true', 'false'], step_by_step: ['detailed', 'concise'], practice_pace: ['slow', 'normal', 'fast'] };
    for (const c of candidates) {
      if (!c || !['difficulty', 'goal', 'preference'].includes(c.type)) continue; if (!(Number(c.confidence) >= 0.75)) continue;
      const value = str(c.value, 240), evidence = str(c.evidence, 100); if (!value || !evidence) continue;
      const ids = Array.isArray(c.sourceMessageIds) ? c.sourceMessageIds.filter((id) => byId.has(id)) : []; if (!ids.length || !ids.some((id) => byId.get(id).includes(evidence))) continue;
      const knowledgeId = str(c.knowledgeId, 60); if (knowledgeId && !CONCEPTS.some((x) => x.id === knowledgeId)) continue; if (c.type === 'difficulty' && !knowledgeId) continue;
      let preferenceKey = ''; if (c.type === 'preference') { preferenceKey = str(c.preferenceKey, 40); if (!prefValues[preferenceKey] || !prefValues[preferenceKey].includes(value)) continue; }
      const type = c.type === 'difficulty' ? 'difficulty_reported' : (c.type === 'goal' ? 'goal_declared' : 'preference_stated');
      const norm = value.toLowerCase().replace(/\s+/g, ' '); const dedupe = [type, knowledgeId || preferenceKey, norm].join('|'); const sourceKey = 'ai:' + dedupe;
      if (suppressions.has(sourceKey)) { suppressed++; continue; } if (state.memory.events.some((e) => e.sourceKey === sourceKey)) { dupes++; continue; }
      state.memory.events.push({ id: 'evt_ai_' + sourceDigest([{ id: dedupe, content: dedupe }]), schemaVersion: 1, type, sourceKey, conceptIds: knowledgeId ? [knowledgeId] : [], source: { type: 'ai_extract', convId, messageId: ids[0], messageIds: ids }, observation: { result: 'candidate', hintUsed: false, errorTag: '', note: value, confidence: Number(c.confidence), evidence }, origin: 'model_extracted', status: 'candidate', provenance: 'ai', confidence: Number(c.confidence), evidence, preferenceKey, value, occurredAt: nowMs() });
      added++;
    }
    return { added, dupes, suppressed };
  }
  function resolveCandidateEvent(state, eventId, decision) {
    ensure(state); const ev = state.memory.events.find((e) => e.id === eventId && e.status === 'candidate'); if (!ev) return false;
    if (decision === 'confirm') {
      ev.status = 'accepted'; ev.origin = 'user_confirmed'; const value = str(ev.value || ev.observation.note, 240);
      if (ev.type === 'preference_stated' && ev.preferenceKey && ev.preferenceKey !== 'goal' && ev.preferenceKey !== 'examDate' && ev.preferenceKey !== 'preference') {
        const now = nowMs(); const old = (state.memory.preferences || []).filter((p) => p.key !== ev.preferenceKey); old.push({ key: ev.preferenceKey, value, origin: 'user_confirmed', status: 'confirmed', updatedAt: now }); state.memory.preferences = old;
        if (ev.preferenceKey === 'explanation_style') state.learner.profile.explanationStyle = value;
      } else if (ev.type === 'goal_declared' && value) {
        const goal = (state.learner.goals || []).find((g) => g.title === value); if (!goal) state.learner.goals.push({ id: 'goal_' + nowMs().toString(36), title: value, subjectId: ev.conceptIds && ev.conceptIds[0] ? (CONCEPTS.find((c) => c.id === ev.conceptIds[0]) || {}).subject || '' : '', targetDate: '', status: 'active', origin: 'user_confirmed', updatedAt: nowMs() });
      }
      ev.observation = { ...ev.observation, result: 'reported' }; recomputeDerived(state); return true;
    }
    if (decision === 'reject' || decision === 'delete') {
      state.memory.suppressions.push({ sourceKey: ev.sourceKey, type: ev.type, at: nowMs() }); if (state.memory.suppressions.length > 500) state.memory.suppressions = state.memory.suppressions.slice(-500);
      state.memory.events = state.memory.events.filter((e) => e.id !== eventId); recomputeDerived(state); return true;
    }
    return false;
  }
  function removeConversationMemory(state, convId) {
    ensure(state); const mem = state.memory; const before = mem.events.length;
    mem.events = mem.events.filter((e) => !(e.source && e.source.convId === convId && e.source.type === 'history_message')); mem.episodes = mem.episodes.filter((e) => !(e.source && e.source.convId === convId)); mem.checkpoints = mem.checkpoints.filter((c) => c.convId !== convId); recomputeDerived(state); return before - mem.events.length;
  }
  function conceptLabel(id) { const c = CONCEPTS.find((x) => x.id === id); return c ? c.label : id; }
  function evidenceLine(e) { return `${e.result === 'good' && !e.hintUsed ? '独立做对' : (e.result === 'hard' || e.hintUsed ? '提示/解析后会' : '不会')}${e.errorTag ? '（' + (ERROR_LABELS[e.errorTag] || e.errorTag) + '）' : ''}`; }
  function relevantConcepts(state, query, limit = 3) {
    ensure(state); const direct = detectConcepts(query); const states = state.memory.conceptStates || [];
    if (direct.length) return direct.slice(0, limit);
    // 当前问题未匹配到关键词：只带最弱的通用背景，不把别的知识点硬塞成相关
    return [];
  }
  /** GPT 任务块 3.1：实时派生掌握时效。不写回原始证据、不因时间流逝直接判定遗忘。 */
  function evaluateConceptState(c, now = nowMs()) {
    if (!c || !c.conceptId) return { effectiveState: 'unknown', effectiveLabel: '验证时间未知（不推测遗忘）', stage: 'unknown', stageLabel: '未知', reviewDue: false, reviewReason: '', intervalDays: 0 };
    const last = Number(c.lastVerifiedAt) || 0; const streak = Number(c.verificationStreak) || 0;
    const failedRecent = (c.failed + c.hinted) > 0 && streak === 0;
    // 五阶段知识状态机（GPT 3.0 架构 M2）：未知→接触→练习→独立→稳定；稳定需至少两次跨日独立正确
    const days = Array.isArray(c.independentDays) ? c.independentDays : [];
    let stage = 'unknown', stageLabel = '未知';
    if ((c.independent || 0) >= 2 && days.length >= 2) { stage = 'stable'; stageLabel = '稳定'; }
    else if ((c.independent || 0) >= 1 || streak >= 1) { stage = 'independent'; stageLabel = '独立'; }
    else if ((c.failed || 0) + (c.hinted || 0) > 0) { stage = 'practicing'; stageLabel = '练习'; }
    else if ((c.reported || 0) > 0 || (c.evidence && c.evidence.length) || (c.lapses || 0) > 0) { stage = 'learning'; stageLabel = '接触'; }
    if (!last) {
      if (c.reported > 0 && c.independent === 0) return { effectiveState: 'needs_practice', effectiveLabel: c.statusLabel || '需要巩固', stage, stageLabel, reviewDue: false, reviewReason: '', intervalDays: 0 };
      return { effectiveState: (c.failed + c.hinted) > 0 ? (c.status || 'needs_practice') : 'unknown', effectiveLabel: (c.failed + c.hinted) > 0 ? (c.statusLabel || '需要巩固') : '验证时间未知（不推测遗忘）', stage, stageLabel, reviewDue: false, reviewReason: c.failed + c.hinted > 0 ? '有未独立通过的复习证据' : '', intervalDays: 0 };
    }
    const intervalDays = streak >= 3 ? 30 : 14; const dueAt = last + intervalDays * 86400000; const reviewDue = now >= dueAt;
    if (reviewDue) return { effectiveState: 'needs_review', effectiveLabel: '待重新验证', stage, stageLabel, reviewDue: true, reviewReason: `上次独立答对 ` + Math.floor((now - last) / 86400000) + ` 天前，已超过 ${intervalDays} 天验证周期`, intervalDays, dueAt };
    if (failedRecent) return { effectiveState: c.failed >= 2 ? 'needs_work' : 'needs_practice', effectiveLabel: c.failed >= 2 ? '反复困难，优先补' : '需要巩固', stage, stageLabel, reviewDue: false, reviewReason: '最近一次复习未独立通过', intervalDays, dueAt };
    return { effectiveState: 'stable', effectiveLabel: streak >= 3 ? '稳定掌握（连续 3 次独立验证）' : '近期独立验证通过', stage, stageLabel, reviewDue: false, reviewReason: '', intervalDays, dueAt };
  }
  function localDayKey(at) { const d = new Date(Number(at) || 0); if (!Number.isFinite(d.getTime())) return ''; return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  /** GPT 任务块 3.1 检索打分：仅当前命中概念及其直接前置知识，最多3个，同分按 conceptId 排序。 */
  function rankConcepts(state, query, now = nowMs()) {
    ensure(state); const direct = detectConcepts(query); if (!direct.length) return [];
    const byId = new Map((state.memory.conceptStates || []).map((c) => [c.conceptId, c]));
    const errs = state.memory.mistakePatterns || []; const candidates = new Map();
    const add = (cid, base, isDirect) => {
      if (!candidates.has(cid)) candidates.set(cid, { conceptId: cid, score: 0, isDirect: false, reasons: [] });
      const c = candidates.get(cid); c.score += base; if (isDirect) c.isDirect = true;
    };
    for (const cid of direct) {
      add(cid, 50, true);
      const def = CONCEPTS.find((c) => c.id === cid);
      for (const p of (def && def.prerequisites) || []) add(p, 30, false);
    }
    for (const cand of candidates.values()) {
      const c = byId.get(cand.conceptId) || { conceptId: cand.conceptId, independent: 0, hinted: 0, failed: 0, reported: 0, lastAt: 0 };
      const ev = evaluateConceptState(c, now); const hasError = errs.some((m) => m.conceptIds && m.conceptIds.includes(cand.conceptId) && m.count > 0);
      if (hasError) { cand.score += 25; cand.reasons.push('存在明确错因'); }
      if (ev.reviewDue) { cand.score += 15; cand.reasons.push('需要重新验证'); }
      cand.state = c; cand.evaluation = ev; cand.prerequisites = (CONCEPTS.find((x) => x.id === cand.conceptId) || {}).prerequisites || [];
    }
    return [...candidates.values()].sort((a, b) => b.score - a.score || a.conceptId.localeCompare(b.conceptId)).slice(0, 3);
  }
  function isPrereqWeak(c) { return Boolean(c && c.state && (c.state.failed + c.state.hinted + c.state.reported) > 0 && (c.state.verificationStreak || 0) === 0); }
  /** GPT 3.0 架构 6.3：统一 TeachingPolicy 服务，结构化输出可解释教学决策（T1~T4）。 */
  function decideTeachingPolicy(state, query, now = nowMs(), rankedInput) {
    ensure(state); const ranked = rankedInput || rankConcepts(state, query, now); const explicitAnswer = /(直接(?:告诉|给|说|回答)|只要答案|别(?:讲|解释)了|不要提示|直接出结果)/.test(String(query || ''));
    const targetConceptIds = ranked.map((r) => r.conceptId); const weakPre = ranked.find((r) => !r.isDirect && isPrereqWeak(r));
    let level = 'T2', hintPolicy = '分步讲解，配合关键提问，先建立理解再尝试。', verificationMode = '用一道短题检查理解，不直接宣称掌握。', reason = '当前知识点已有学习线索，采用引导理解。', reasonCodes = ['guided_understanding'];
    if (!ranked.length) { level = 'T2'; hintPolicy = '按当前问题正常回答；没有匹配到本地知识点时不强行套用记忆。'; verificationMode = 'none'; reason = ''; reasonCodes = ['no_concept_match']; }
    else if (weakPre) { level = 'T1'; hintPolicy = '先直觉、定义、最小例子补前置，再进入当前题，不一次灌完整推导。'; verificationMode = '先完成前置小检查，再回到原题。'; reason = '前置知识薄弱：先补「' + conceptLabel(weakPre.conceptId) + '」的必要基础，再进入当前题。'; reasonCodes = ['prerequisite_gap', 'foundation_first']; }
    else { const withError = ranked.find((r) => (state.memory.mistakePatterns || []).some((m) => m.count > 0 && m.conceptIds && m.conceptIds.includes(r.conceptId)));
      if (withError) { level = 'T2'; hintPolicy = '针对已知错因分步纠错，给关键提问，不泛泛复习。'; verificationMode = '针对错因做一次短验证。'; reason = '存在明确错因：针对「' + conceptLabel(withError.conceptId) + '」的相关错因做一次纠错提醒，不泛泛复习。'; reasonCodes = ['known_mistake', 'targeted_correction']; }
      else { const due = ranked.find((r) => r.evaluation.reviewDue); const stable = ranked.some((r) => r.evaluation.stage === 'stable' && (r.state.verificationStreak || 0) >= 1); const independent = ranked.some((r) => (r.state.independent || 0) >= 1 || (r.state.verificationStreak || 0) >= 1);
        if (stable || due) { level = 'T4'; hintPolicy = stable ? '减少重复解释，直接进阶；用变式/反例验证迁移。' : '先少量提示，让学生独立完成一道简短验证题，再决定讲解深度。'; verificationMode = '陌生变式或延迟独立验证，不直接判定遗忘。'; reason = due ? '掌握已过期：先用一道简短问题验证「' + conceptLabel(due.conceptId) + '」，再决定讲解深度，不直接判定遗忘。' : '稳定掌握：减少重复解释，直接进阶到当前题的关键步骤。'; reasonCodes = [stable ? 'stable_mastery' : 'verification_due', 'transfer']; }
        else if (independent) { level = 'T3'; hintPolicy = '少提示，先让学生独立尝试，再给反馈；不要一上来给完整解答。'; verificationMode = '独立作答后再核对。'; reason = '已有独立学习证据：先独立训练，再给反馈。'; reasonCodes = ['independent_evidence', 'independent_practice']; }
        else { level = 'T2'; hintPolicy = '分步引导、关键提问，提供最少必要提示。'; verificationMode = '辅助完成后安排一次独立验证。'; reason = '已接触但缺少独立证据：采用引导理解并安排独立验证。'; reasonCodes = ['no_independent_evidence', 'guided_understanding']; } } }
    if (explicitAnswer && ranked.length) { hintPolicy = '用户明确要求直接回答：直接说明结论，不强制测验；长期背景只作参考。'; verificationMode = 'none'; reason = '用户明确要求直接回答：直接说明结论，不强制测验；长期背景只作参考。'; reasonCodes = ['explicit_answer_override']; }
    return { level, targetConceptIds, prerequisiteGaps: weakPre ? [weakPre.conceptId] : [], hintPolicy, verificationMode, reasonCodes, reason, explicitAnswer };
  }

  /** 生成给当前轮模型的「学习记忆背景」，严格限制长度，标明证据与不确定性。不注入原始聊天。 */
  function buildContext(state, query, now = nowMs(), opts = {}) {
    ensure(state); const settings = state.settings; if (!settings.memoryEnabled || !settings.memoryPersonalization) return '';
    const lines = []; const p = state.learner.profile || {};
    if (p.goal) lines.push('目标（学习者自述）：' + JSON.stringify(str(p.goal, 160)));
    if (p.examDate) { const today = new Date(now); const td = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`; if (p.examDate >= td) lines.push(`考试日（自填）：${p.examDate}（今天 ${td}）`); }
    if (p.preference) lines.push('讲解偏好（自述）：' + JSON.stringify(str(p.preference, 200)));
    if (p.explanationStyle) lines.push('偏好风格（自述）：' + JSON.stringify(str(p.explanationStyle, 80)));
    for (const key of ['explanation_style', 'example_first', 'step_by_step', 'practice_pace']) {
      const pref = (state.memory.preferences || []).find((x) => x.key === key && x.status === 'confirmed' && (x.origin === 'user_confirmed' || x.origin === 'explicit' || x.origin === 'manual'));
      if (pref) lines.push('已确认偏好（' + key + '）：' + JSON.stringify(str(pref.value, 120)));
    }
    const ranked = rankConcepts(state, query, now); const rel = ranked.map((r) => r.conceptId); const detail = [];
    for (const r of ranked) {
      const c = r.state, ev = r.evaluation; const label = c.independent > 0 || c.failed + c.hinted > 0 ? ev.effectiveLabel : (c.statusLabel || ev.effectiveLabel);
      const verified = c.lastVerifiedAt ? new Date(c.lastVerifiedAt).toISOString().slice(0, 10) : '未知（不推测遗忘）';
      detail.push(`${conceptLabel(r.conceptId)}：${label}（近30天复习证据：独立做对 ${c.independent} 次、提示后会 ${c.hinted} 次、不会 ${c.failed} 次${c.reported ? '、主动表达困难 ' + c.reported + ' 次' : ''}；上次独立验证：${verified}${ev.reviewDue ? '；' + ev.reviewReason : ''}）`);
    }
    // 统一 TeachingPolicy 服务（GPT 3.0 架构 6.3）
    const decision = decideTeachingPolicy(state, query, now, ranked); const policy = decision.reason;
    if (ranked.length) detail.push('教学策略：' + policy);
    // 相关错误模式：只带与当前命中知识点关联的重复错因
    for (const m of (state.memory.mistakePatterns || [])) { if (m.count < 2) continue; if (!rel.some((cid) => m.conceptIds.includes(cid))) continue; detail.push(`相关反复错因：${m.label}（${m.count} 次复习证据，涉及 ${m.conceptIds.map(conceptLabel).join('、')}）→ 若自然，可提醒一个针对性自检点。`); }
    // 相关历史学习经历（低置信、只列本地确定性生成的主题摘要，不附带聊天原文）
    if (rel.length) { const eps = (state.memory.episodes || []).filter((e) => Array.isArray(e.conceptIds) && e.conceptIds.some((c) => rel.includes(c))).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, 2); for (const e of eps) detail.push('相关学习经历（来自历史对话，低置信，不代表已掌握）：' + str(e.summary, 120)); }
    if (detail.length) { let block = detail.join('\n'); if (block.length > 500) block = block.slice(0, 488) + '…'; lines.push(block); }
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
    const keep = (state.memory.preferences || []).filter((x) => !['goal', 'examDate', 'preference'].includes(x.key));
    state.memory.preferences = [...keep,
      { key: 'goal', value: p.goal, origin: 'manual', status: p.goal ? 'confirmed' : 'candidate', updatedAt: now },
      { key: 'examDate', value: p.examDate, origin: 'manual', status: p.examDate ? 'confirmed' : 'candidate', updatedAt: now },
      { key: 'preference', value: p.preference, origin: 'manual', status: p.preference ? 'confirmed' : 'candidate', updatedAt: now },
    ].filter((x) => x.value);
  }
  /** GPT 3.0 架构 8.1：本地规则 LearningPlanner，生成有限、可解释的今日建议（AI 非必要）。 */
  function generateLearningPlan(state, opts = {}) {
    ensure(state); const now = opts.now || nowMs(); const budget = Math.max(5, Math.min(180, Number(opts.minutes || state.settings.studyMinutes || 20)));
    const date = localDayKey(now); const statusMap = state.memory.planStatus || {}; const candidates = [];
    const add = (o) => { const id = 'plan:' + date + ':' + o.type + ':' + o.targetIds.join('+'); if (statusMap[id] === 'skipped' || statusMap[id] === 'completed') return; candidates.push({ ...o, id, status: statusMap[id] || 'proposed' }); };
    const notes = state.notes || [];
    // 1) 到期复习（含已逾期），按逾期程度提权
    for (const r of (state.reviews || [])) { if (!r || r.dueAt > now) continue; const n = notes.find((x) => x.id === r.questionId && !x.mastered); if (!n) continue; const cids = detectConcepts((n.title || '') + ' ' + (n.question || '')); const overdueDays = Math.max(0, Math.floor((now - r.dueAt) / 86400000)); add({ type: 'review', targetIds: [n.id], title: '闭卷复习：' + (n.title || '错题'), estimatedMinutes: 5, priority: 100 + Math.min(30, overdueDays * 3) + (r.lapses ? 5 : 0), reasonCodes: ['due_review', 'goal_related'], reason: overdueDays > 0 ? '已逾期 ' + overdueDays + ' 天的到期复习' : '今日到期的闭卷复习', conceptIds: cids }); }
    // 2) 近期重复错因（>=2 次）→ 针对性纠错
    for (const m of (state.memory.mistakePatterns || [])) { if (!m || m.count < 2) continue; const cids = (m.conceptIds || []).filter((id) => CONCEPTS.some((c) => c.id === id)); if (!cids.length) continue; add({ type: 'repair', targetIds: cids, title: '针对纠错：' + m.label, estimatedMinutes: 6, priority: 85 + Math.min(20, m.count * 2), reasonCodes: ['repeated_mistake'], reason: '近 30 天重复出现「' + m.label + '」' + m.count + ' 次（' + cids.map(conceptLabel).join('、') + '）', conceptIds: cids }); }
    const byId = new Map((state.memory.conceptStates || []).map((c) => [c.conceptId, c]));
    // 3) 前置知识缺口：仅当相关知识点已有薄弱/失败/待验证证据时提示补前置
    const weakTargets = (state.memory.conceptStates || []).filter((c) => { const e = evaluateConceptState(c, now); return e.reviewDue || (c.failed + c.hinted > 0 && c.verificationStreak === 0); });
    for (const c of weakTargets) { const def = CONCEPTS.find((x) => x.id === c.conceptId); if (!def) continue; for (const pid of def.prerequisites || []) { const pc = byId.get(pid); const pe = evaluateConceptState(pc || { conceptId: pid }, now); if (pc && (pc.failed + pc.hinted + pc.reported > 0) && (pc.verificationStreak || 0) === 0) add({ type: 'repair', targetIds: [pid], title: '补前置：' + conceptLabel(pid), estimatedMinutes: 6, priority: 80 + Math.min(10, pc.failed + pc.hinted), reasonCodes: ['prerequisite_gap'], reason: '前置知识「' + conceptLabel(pid) + '」薄弱，阻碍「' + conceptLabel(c.conceptId) + '」的掌握', conceptIds: [pid] }); } }
    // 4) 需要独立验证的知识点
    for (const c of (state.memory.conceptStates || [])) { const ev = evaluateConceptState(c, now); if (!ev.reviewDue) continue; add({ type: 'verify', targetIds: [c.conceptId], title: '独立验证：' + conceptLabel(c.conceptId), estimatedMinutes: 5, priority: 70 + Math.min(15, Math.floor((now - c.lastVerifiedAt) / 86400000 / 7)), reasonCodes: ['verification_due'], reason: ev.reviewReason + '；先独立完成，不直接判定遗忘', conceptIds: [c.conceptId] }); }
    // 5) 继续最近的学习活动（最近 7 天有更新且有内容的对话）
    const recentConv = [...(state.conversations || [])].filter((c) => c && c.updatedAt && now - c.updatedAt < 7 * 86400000 && (c.messages || []).length > 0).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0];
    if (recentConv) add({ type: 'continue', targetIds: [recentConv.id], title: '继续：' + (recentConv.title || '最近对话'), estimatedMinutes: 5, priority: 40, reasonCodes: ['recent_activity'], reason: '继续最近的学习活动（' + recentConv.title + '）', conceptIds: detectConcepts(recentConv.title || '') });
    // 去重：同类型+同目标只留最高优先级；排序稳定；贪心适配可用时长；最多 5 项
    const best = new Map(); for (const it of candidates) { const key = it.type + '|' + it.targetIds.join('+'); const old = best.get(key); if (!old || it.priority > old.priority) best.set(key, it); }
    const sorted = [...best.values()].sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id)); const items = []; let used = 0;
    for (const it of sorted) { if (items.length >= 5) break; if (used + it.estimatedMinutes > budget && items.length > 0) continue; items.push(it); used += it.estimatedMinutes; if (used >= budget) break; }
    return { id: 'plan:' + date + ':' + budget, date, minutes: budget, estimatedMinutes: used, items, generatedAt: now, source: 'local_rules' };
  }
  function conceptDetail(state, conceptId, now = nowMs()) {
    ensure(state); const c = (state.memory.conceptStates || []).find((x) => x.conceptId === conceptId) || { conceptId, independent: 0, hinted: 0, failed: 0, reported: 0, lapses: 0, evidence: [], lastVerifiedAt: 0, verificationStreak: 0 };
    const def = CONCEPTS.find((x) => x.id === conceptId) || { id: conceptId, label: conceptId, subject: '', prerequisites: [], keywords: [] };
    const relatedNotes = (state.notes || []).filter((n) => detectConcepts((n.title || '') + ' ' + (n.question || '')).includes(conceptId));
    const relatedMistakes = (state.memory.mistakePatterns || []).filter((m) => (m.conceptIds || []).includes(conceptId));
    const relatedEpisodes = (state.memory.episodes || []).filter((e) => (e.conceptIds || []).includes(conceptId)).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, 5);
    return { conceptId, label: def.label, subject: def.subject, prerequisites: def.prerequisites || [], state: c, evaluation: evaluateConceptState(c, now), relatedNotes, relatedMistakes, relatedEpisodes };
  }
  /** GPT 3.0 架构 M3.8 学习指标引擎：每个指标都带统计窗口、分子分母和定义，不把模型主观评价当依据。 */
  function learningMetrics(state, opts = {}) {
    ensure(state); const now = opts.now || nowMs(); const days = Math.max(1, Math.min(90, Number(opts.days) || 7)); const start = now - days * 86400000;
    const logs = (state.reviewLogs || []).filter((l) => l && Number(l.at) >= start && Number(l.at) <= now);
    const independentOf = (l) => l.result === 'good' && !l.hintUsed;
    const attempts = logs.length, independent = logs.filter(independentOf).length, hinted = logs.filter((l) => l.hintUsed).length;
    // 每题每自然日首答（去重同日重做），与「今日首答独立做对率」同口径
    const firstMap = new Map();
    for (const l of logs) { if (!l.questionId) continue; const k = l.questionId + '|' + localDayKey(l.at); const old = firstMap.get(k); if (!old || l.at < old.at) firstMap.set(k, l); }
    const firstLogs = [...firstMap.values()], firstIndependent = firstLogs.filter(independentOf).length;
    const stageCounts = { unknown: 0, learning: 0, practicing: 0, independent: 0, stable: 0 }; let dueVerifications = 0;
    for (const c of (state.memory.conceptStates || [])) { const ev = evaluateConceptState(c, now); if (stageCounts[ev.stage] !== undefined) stageCounts[ev.stage]++; if (ev.reviewDue) dueVerifications++; }
    const activeNotes = (state.notes || []).filter((n) => !n.mastered);
    const dueReviewCount = (state.reviews || []).filter((r) => r && r.dueAt <= now && activeNotes.some((n) => n.id === r.questionId)).length;
    const rate = (num, den) => den > 0 ? Math.round((num / den) * 100) + '%' : '—';
    return {
      windowDays: days, windowStart: start, windowEnd: now, sources: ['reviewLogs', 'reviews', 'notes', 'memory.conceptStates'], generatedAt: now,
      attempts, independent, hinted, firstAttempts: firstLogs.length, firstIndependent, dueReviews: dueReviewCount, dueVerifications, stageCounts,
      rates: { firstIndependent: rate(firstIndependent, firstLogs.length), independentRate: rate(independent, attempts), hintDependency: rate(hinted, attempts) },
      definitions: {
        firstIndependent: '统计窗口内、每道题每个本地自然日只取最早一条复习记录的独立做对率；同日重做不覆盖首答，提示/看解析不算独立',
        independentRate: '窗口内全部独立做对复习次数 / 全部复习次数（包含重复练习，仅作练习表现参考）',
        hintDependency: '窗口内使用提示的复习次数 / 全部复习次数',
        dueReviews: '当前已到期且对应未掌握错题的复习卡数量（实时快照，不是窗口历史）',
        dueVerifications: '当前达到 14/30 天验证周期的知识点数量（实时派生）',
      },
    };
  }
  /** 完成复习后，把当天对应计划项标 completed（只改计划状态，不伪造证据）。 */
  function completeMatchingPlanItems(state, type, targetIds, now = nowMs()) {
    ensure(state); const date = localDayKey(now); const id = 'plan:' + date + ':' + type + ':' + (targetIds || []).join('+'); const ps = state.memory.planStatus || (state.memory.planStatus = {});
    if (!(id in ps) || ps[id] === 'proposed' || ps[id] === 'accepted') { ps[id] = 'completed'; return true; } return false;
  }
  function clearMemory(state) {
    ensure(state); state.memory = makeDefaultMemory(); state.learner = normalizeLearner(null); state.settings.memoryEnabled = false;
  }
  const api = { SCHEMA, CONCEPTS, PREREQUISITES, ERROR_LABELS, validateConceptGraph, evaluateConceptState, rankConcepts, isPrereqWeak, generateLearningPlan, conceptDetail, learningMetrics, completeMatchingPlanItems, decideTeachingPolicy, makeDefaultLearner, makeDefaultMemory, normalizeLearner, normalizeMemory, normalizeSettings, syncLearningEvents, analyzeConversationHistory, ingestAiCandidates, resolveCandidateEvent, removeConversationMemory, recomputeDerived, detectConcepts, conceptLabel, buildContext, relevantConcepts, recordExplicitProfile, clearMemory };
  root.ZWMemory = api; if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
