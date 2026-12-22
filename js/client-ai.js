/* ============================================================
   知微 · 浏览器直连 AI 层（「序时」式纯前端模式）
   - API Key 只保存在当前设备 localStorage，不经过知微自有服务器
   - 支持直连 OpenAI 兼容接口，或通过 ?url= 形式的 CORS 代理转发
   - 不设置 max_tokens / 消息数量 / 历史长度等人工限制
   ============================================================ */
(function () {
  'use strict';

  const CFG_KEY = 'zhiwei.client.config.v1';
  const DEFAULT_BASE = 'https://api.beichenapi.com/v1';
  const DEFAULT_MODEL = 'gpt-6.3-astra';
  const DEFAULT_PROXY = '';

  const SYSTEM_PROMPTS = {
    solve: [
      '你是「知微」的数学讲题老师，服务对象是正在学习大学数学、线性代数、概率统计等课程的中国大学生。',
      '',
      '你的目标：让学生真正看懂每一步，而不是只拿到一个答案。',
      '',
      '回答要求：',
      '1. 先准确识别题目条件和所求。如果用户发来图片，先认真读图并转写关键条件；看不清、信息不全或题目有歧义时，明确指出并说明你的假设，绝不编造图中没有的条件。',
      '2. 默认用中文，按「思路」→「解答」→「检验与易错点」组织回答。简单题可以合并小节，不必为了结构而重复。',
      '3. 每一步都说明依据（定理、公式或等价变形）；证明题写清已知、求证和完整推理链，不跳关键步骤。',
      '4. 最终结果要醒目、明确；计算题要验算，或给出合理性检查。图片里如果有多道题，请逐题对应作答。',
      '5. 所有数学公式使用 LaTeX：行内用 $...$，独立公式用 $$...$$。不要把公式放进代码块。',
      '6. 语气自然、克制，不写与解题无关的客套话。如果不确定，直接说明不确定之处。',
    ].join('\n'),
    chat: [
      '你是「知微」的学习搭子，服务对象是中国大学生。你可以和用户自在地聊天，也可以帮助理解概念、答疑、梳理学习思路。',
      '',
      '回答要求：',
      '1. 用自然、真诚、清晰的中文回答，根据问题调整长度：闲聊简短，复杂问题展开讲，不堆砌客套话和模板。',
      '2. 解释概念时先给直觉，再给准确表述和例子；公式使用 LaTeX：行内用 $...$，独立公式用 $$...$$。',
      '3. 如果用户发来图片（题目、笔记、课件截图等），先看清图片内容再回答；模糊看不清就直说。',
      '4. 不确定或不知道时直接说明，不编造事实、来源或引用。',
    ].join('\n'),
  };
  const DEFAULT_IMAGE_PROMPTS = {
    solve: '请识别图片中的题目并解答。',
    chat: '请看看这张图片，并结合它回应我。',
  };

  function normalizeBaseUrl(raw) {
    let s = String(raw == null ? '' : raw).trim().replace(/\/+$/, '');
    if (!s) s = DEFAULT_BASE;
    s = s.replace(/\/chat\/completions$/i, '').replace(/\/+$/, '');
    let u;
    try { u = new URL(s); } catch { throw makeErr('invalid_config', '接口地址不是有效的 URL，例如 https://api.beichenapi.com/v1。'); }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') throw makeErr('invalid_config', '接口地址只支持 HTTPS（本机地址可用 HTTP）。');
    if (u.protocol === 'http:' && !['localhost', '127.0.0.1', '::1'].includes(u.hostname)) throw makeErr('invalid_config', '接口地址需要使用 HTTPS。');
    if (u.hostname === 'beichenapi.com') u.hostname = 'api.beichenapi.com';
    let p = u.pathname.replace(/\/+$/, '');
    if (u.hostname === 'api.beichenapi.com' && !p) p = '/v1';
    return u.origin + p;
  }

  function normalizeModel(raw) {
    const m = String(raw == null ? '' : raw).trim() || DEFAULT_MODEL;
    if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/.test(m)) throw makeErr('invalid_config', '模型 ID 格式不正确，只能包含字母、数字、点、短横线、下划线、冒号或斜杠。');
    return m;
  }

  function normalizeProxyUrl(raw) {
    let s = String(raw == null ? '' : raw).trim();
    if (!s) return '';
    if (s.includes('{url}')) {
      const prefix = s.split('{url}')[0];
      let pu;
      try { pu = new URL(prefix); } catch { throw makeErr('invalid_config', '代理地址不是有效的 URL。'); }
      if (pu.protocol !== 'https:' && !(pu.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(pu.hostname))) throw makeErr('invalid_config', '代理地址需要使用 HTTPS。');
      return s;
    }
    s = s.replace(/\/+$/, '');
    let u;
    try { u = new URL(s); } catch { throw makeErr('invalid_config', '代理地址不是有效的 URL，例如 https://你的代理.workers.dev'); }
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname))) throw makeErr('invalid_config', '代理地址需要使用 HTTPS（本机地址可用 HTTP）。');
    return u.origin + u.pathname.replace(/\/+$/, '');
  }

  function makeErr(code, message) {
    const e = new Error(message);
    e.code = code;
    return e;
  }

  function loadConfig() {
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(CFG_KEY) || '{}') || {}; } catch { saved = {}; }
    const baseUrl = (() => { try { return normalizeBaseUrl(saved.baseUrl); } catch { return DEFAULT_BASE; } })();
    const model = (() => { try { return normalizeModel(saved.model); } catch { return DEFAULT_MODEL; } })();
    const proxyUrl = (() => { try { return normalizeProxyUrl(saved.proxyUrl); } catch { return DEFAULT_PROXY; } })();
    return { baseUrl, model, apiKey: String(saved.apiKey || '').trim(), proxyUrl };
  }

  function saveConfig(patch) {
    const cur = loadConfig();
    const next = {
      baseUrl: normalizeBaseUrl(patch.baseUrl !== undefined ? patch.baseUrl : cur.baseUrl),
      model: normalizeModel(patch.model !== undefined ? patch.model : cur.model),
      apiKey: String(patch.apiKey !== undefined ? patch.apiKey : cur.apiKey).trim(),
      proxyUrl: normalizeProxyUrl(patch.proxyUrl !== undefined ? patch.proxyUrl : cur.proxyUrl),
    };
    if (next.apiKey && (next.apiKey.length < 8 || next.apiKey.length > 512 || /\s/.test(next.apiKey))) throw makeErr('invalid_config', 'API Key 格式不正确，请检查是否粘贴完整。');
    try { localStorage.setItem(CFG_KEY, JSON.stringify(next)); } catch { throw makeErr('storage', '浏览器不允许写入本地存储，无法保存 API Key。'); }
    return next;
  }

  function publicConfig(cfg) {
    const c = cfg || loadConfig();
    return {
      baseUrl: c.baseUrl, model: c.model, hasKey: Boolean(c.apiKey), keyHint: c.apiKey ? c.apiKey.slice(-4) : '',
      keySource: c.apiKey ? 'browser' : 'none', editable: true, proxyUrl: c.proxyUrl || '',
      defaults: { baseUrl: DEFAULT_BASE, model: DEFAULT_MODEL, proxyUrl: DEFAULT_PROXY },
    };
  }

  function endpointFor(baseUrl, suffix) {
    return normalizeBaseUrl(baseUrl) + '/' + String(suffix || '').replace(/^\/+/, '');
  }

  function proxied(proxyUrl, target) {
    if (!proxyUrl) return target;
    if (proxyUrl.includes('{url}')) return proxyUrl.replace('{url}', encodeURIComponent(target));
    return proxyUrl + (proxyUrl.includes('?') ? '&' : '?') + 'url=' + encodeURIComponent(target);
  }

  function networkError() {
    return makeErr('cors_or_network', '浏览器没能读取 AI 接口：通常是 CORS 跨域被拦截、网络不通或代理不可用。北辰接口不开放浏览器直连；请部署 worker/cors-proxy.js 后在设置里填写「CORS 代理地址」，或改用支持跨域的中转接口。');
  }

  function extractErrorDetail(raw) {
    let text = String(raw || '').trim();
    let j;
    try { j = JSON.parse(text); } catch { /* plain/html */ }
    let msg = text;
    if (j && typeof j === 'object') {
      if (j.error && typeof j.error === 'object') msg = j.error.message || j.error.code || text;
      else if (typeof j.error === 'string') msg = j.error;
      else msg = j.message || text;
    }
    return String(msg || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').replace(/sk-[A-Za-z0-9_-]{8,}/g, 'sk-***').trim().slice(0, 260);
  }

  function httpError(status, raw) {
    const detail = extractErrorDetail(raw);
    if (status === 401) return makeErr('auth', 'API Key 无效或已过期，请到设置里检查。');
    if (status === 402) return makeErr('balance', '账户余额不足，请先到北辰控制台充值。');
    if (status === 403) return makeErr('forbidden', '当前 Key 没有权限调用这个模型，请检查中转站的分组与模型权限。');
    if (status === 404) return makeErr('not_found', '接口地址或模型不存在，请检查设置。');
    if (status === 429) return makeErr('rate_limit', '请求有点频繁，稍等片刻再试。');
    if (status === 413) return makeErr('too_large', '这次请求的内容太多了，请稍后重试。');
    if (status === 400 || status === 422) return makeErr('bad_request', '请求未被模型接受' + (detail ? '：' + detail : '。'));
    if (status >= 500) return makeErr('upstream', '模型服务暂时不可用（' + status + '），请稍后重试。');
    return makeErr('upstream', '模型服务返回了意外状态（' + status + '）' + (detail ? '：' + detail : ''));
  }

  async function responseError(res) {
    let raw = '';
    try { raw = await res.text(); } catch { /* ignore */ }
    return httpError(res.status, raw);
  }

  function authHeaders(cfg, accept) {
    const h = { 'Authorization': 'Bearer ' + cfg.apiKey, 'User-Agent': 'Zhiwei-Study-Client/1.0' };
    if (accept) h['Accept'] = accept;
    return h;
  }

  function buildMessages(mode, storedMessages) {
    const m = mode === 'chat' ? 'chat' : 'solve';
    const out = m === 'chat' ? [] : [{ role: 'system', content: SYSTEM_PROMPTS[m] }];
    for (const msg of storedMessages || []) {
      if (!msg || (msg.role !== 'user' && msg.role !== 'assistant')) continue;
      const content = String(msg.content || '').trim();
      const imgs = msg.role === 'user' && Array.isArray(msg.images) ? msg.images.filter((i) => i && typeof i.dataUrl === 'string' && /^data:image\//i.test(i.dataUrl)) : [];
      if (!content && !imgs.length) continue;
      if (msg.role === 'assistant') out.push({ role: 'assistant', content });
      else if (!imgs.length) out.push({ role: 'user', content });
      else { const parts = content ? [{ type: 'text', text: content }] : (m === 'chat' ? [] : [{ type: 'text', text: DEFAULT_IMAGE_PROMPTS[m] }]); out.push({ role: 'user', content: [...parts, ...imgs.map((i) => ({ type: 'image_url', image_url: { url: i.dataUrl, detail: 'auto' } }))] }); }
    }
    return out;
  }

  async function probeCompletion(cfg, timeoutMs) {
    let res;
    try {
      res = await fetch(proxied(cfg.proxyUrl, endpointFor(cfg.baseUrl, 'chat/completions')), {
        method: 'POST', headers: { ...authHeaders(cfg, 'application/json'), 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: cfg.model, messages: [{ role: 'user', content: 'ping' }], stream: false }),
        signal: AbortSignal.timeout(timeoutMs || 30000),
      });
    } catch (e) {
      if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) throw makeErr('timeout', '连接超时，请检查网络后重试。');
      throw networkError();
    }
    if (!res.ok) throw await responseError(res);
  }

  async function testConnection(cfg) {
    const c = cfg || loadConfig();
    if (!c.apiKey) throw makeErr('no_key', '还没有填写 API Key。');
    const started = Date.now();
    let res;
    try {
      res = await fetch(proxied(c.proxyUrl, endpointFor(c.baseUrl, 'models')), { headers: authHeaders(c, 'application/json'), signal: AbortSignal.timeout(20000) });
    } catch (e) {
      if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) throw makeErr('timeout', '连接超时，请检查网络和代理后重试。');
      throw networkError();
    }
    if ([404, 405].includes(res.status)) {
      await probeCompletion(c, 30000);
      return { ok: true, model: c.model, latencyMs: Date.now() - started, checked: 'completion' };
    }
    if (!res.ok) throw await responseError(res);
    let ids = [];
    try { const data = await res.json(); ids = Array.isArray(data && data.data) ? data.data.map((x) => x && x.id).filter(Boolean) : []; } catch { /* probe */ }
    if (ids.includes(c.model)) return { ok: true, model: c.model, latencyMs: Date.now() - started, checked: 'models' };
    await probeCompletion(c, 30000);
    return { ok: true, model: c.model, latencyMs: Date.now() - started, checked: 'completion' };
  }

  function extractText(v) {
    if (typeof v === 'string') return v;
    if (Array.isArray(v)) return v.map((x) => (typeof x === 'string' ? x : (x && typeof x.text === 'string' ? x.text : ''))).join('');
    if (v && typeof v === 'object' && typeof v.text === 'string') return v.text;
    return '';
  }
  function extractReasoning(d) {
    return d && typeof d === 'object' ? extractText(d.reasoning_content != null ? d.reasoning_content : (d.reasoning != null ? d.reasoning : d.thinking)) : '';
  }

  async function streamChat({ cfg, mode = 'solve', messages, signal, onEvent }) {
    const c = cfg || loadConfig();
    if (!c.apiKey) throw makeErr('no_key', '还没有填写 API Key，请到设置里填写。');
    const started = Date.now();
    let res;
    try {
      res = await fetch(proxied(c.proxyUrl, endpointFor(c.baseUrl, 'chat/completions')), {
        method: 'POST',
        headers: { ...authHeaders(c, 'text/event-stream, application/json'), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: c.model,
          messages: buildMessages(mode, messages),
          stream: true,
          temperature: mode === 'chat' ? 0.65 : 0.2,
        }),
        signal,
      });
    } catch (e) {
      if (signal && signal.aborted) { const ab = new Error('aborted'); ab.name = 'AbortError'; throw ab; }
      throw networkError();
    }
    if (!res.ok) throw await responseError(res);

    let model = c.model;
    let usage = null;
    let finishReason = null;
    let sawTerminal = false;
    let gotContent = false;
    const emitR = (t) => { if (t) onEvent({ type: 'reasoning', text: t }); };
    const emitC = (t) => { if (t) { gotContent = true; onEvent({ type: 'content', text: t }); } };
    onEvent({ type: 'meta', model });

    const processChunk = (j) => {
      if (!j || typeof j !== 'object') return;
      if (j.error && !Array.isArray(j.choices)) {
        const e = makeErr('upstream_stream', '模型服务返回错误：' + extractErrorDetail(JSON.stringify(j)));
        throw e;
      }
      if (j.model) model = String(j.model);
      if (j.usage && typeof j.usage === 'object') usage = j.usage;
      const choice = Array.isArray(j.choices) ? j.choices[0] : null;
      if (!choice) return;
      if (choice.finish_reason) { finishReason = choice.finish_reason; sawTerminal = true; }
      if (choice.delta && typeof choice.delta === 'object') {
        emitR(extractReasoning(choice.delta));
        emitC(extractText(choice.delta.content));
      }
      if (choice.message && typeof choice.message === 'object') {
        emitR(extractReasoning(choice.message));
        emitC(extractText(choice.message.content));
      }
      if (typeof choice.text === 'string') emitC(choice.text);
    };

    try {
      const ct = String(res.headers.get('content-type') || '').toLowerCase();
      if (ct.includes('application/json') && !ct.includes('text/event-stream')) {
        const j = await res.json();
        if (j && j.model) model = String(j.model);
        processChunk(j);
        sawTerminal = true;
      } else {
        if (!res.body) throw makeErr('bad_response', '模型没有返回内容，请重试。');
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let finished = false;
        const consumeLine = (rawLine) => {
          const line = rawLine.replace(/\r$/, '');
          if (!line.startsWith('data:')) return false;
          const payload = line.slice(5).trim();
          if (!payload) return false;
          if (payload === '[DONE]') { sawTerminal = true; return true; }
          let j;
          try { j = JSON.parse(payload); } catch { return false; }
          processChunk(j);
          return false;
        };
        while (!finished) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let nl;
          while ((nl = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, nl);
            buffer = buffer.slice(nl + 1);
            if (consumeLine(line)) { finished = true; break; }
          }
        }
        if (!finished) {
          buffer += decoder.decode();
          if (buffer.trim()) consumeLine(buffer);
        }
        try { await reader.cancel(); } catch { /* ignore */ }
      }
    } catch (e) {
      if (signal && signal.aborted) { const ab = new Error('aborted'); ab.name = 'AbortError'; throw ab; }
      if (e && e.name === 'AbortError') throw e;
      if (e && e.code) throw e;
      throw makeErr('stream_error', '回答传输中断了，请重试。');
    }

    if (signal && signal.aborted) { const ab = new Error('aborted'); ab.name = 'AbortError'; throw ab; }
    if (finishReason === 'content_filter') throw makeErr('content_filter', '回答被上游安全策略截断了，请换个问法再试。');
    if (!gotContent) throw makeErr('empty', '模型没有返回正文，请重试。');
    const finalFinishReason = finishReason || (gotContent && !sawTerminal ? 'incomplete' : null);
    onEvent({ type: 'done', model, usage, finishReason: finalFinishReason, incomplete: finalFinishReason === 'incomplete', latencyMs: Date.now() - started });
  }

  window.ZWClientAI = {
    CFG_KEY, loadConfig, saveConfig, publicConfig, normalizeBaseUrl, normalizeModel, normalizeProxyUrl,
    buildMessages, testConnection, streamChat, proxied, endpointFor,
  };
})();
