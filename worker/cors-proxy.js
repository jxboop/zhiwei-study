/**
 * 知微 · CORS 转发代理（与「序时」同款思路；Cloudflare Worker 可直接粘贴部署）
 *
 * 它只做三件事：
 *   1) 白名单校验目标域名，避免变成开放代理；
 *   2) 透传 Authorization / Content-Type / body 到上游（支持 SSE 流式）；
 *   3) 补 CORS 响应头，让静态 PWA 能在浏览器里直接调用北辰等接口。
 *
 * API Key 不保存在这里，由用户在知微「设置」里填写并只存本机浏览器。
 * 用法：部署后得到 https://<name>.<subdomain>.workers.dev
 *       填进知微「设置 → CORS 代理地址」即可（自动拼 ?url=<目标地址>）。
 * 可选：设置 ROUTE_SECRET 后，代理地址填 https://<name>.<subdomain>.workers.dev/<ROUTE_SECRET>
 */

const ROUTE_SECRET = ''; // 留空 = 不校验路径；填字符串后要求 URL 路径等于它

const ALLOW_HOSTS = [
  'api.beichenapi.com',
  'beichenapi.com',
  'www.beichenapi.com',
  'api.deepseek.com',
  'api.openai.com',
  'api.siliconflow.cn',
  'openrouter.ai',
  'open.bigmodel.cn',
  'dashscope.aliyuncs.com',
  'dashscope-intl.aliyuncs.com',
  'api.moonshot.cn',
  'api.anthropic.com',
  'generativelanguage.googleapis.com',
  'api.groq.com',
];

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, Accept, X-Requested-With',
  'Access-Control-Expose-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
};

function json(status, payload) {
  return new Response(JSON.stringify(payload), { status, headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
}

export default {
  async fetch(request) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: { ...CORS, 'Access-Control-Max-Age': '86400' } });
    }
    const here = new URL(request.url);
    if (ROUTE_SECRET) {
      const path = here.pathname.replace(/^\/+|\/+$/g, '');
      if (path !== ROUTE_SECRET) return json(404, { error: { message: 'not found' } });
    }
    const target = here.searchParams.get('url');
    if (!target) return json(400, { error: { code: 'bad_request', message: '缺少 ?url= 参数' } });
    let upstreamUrl;
    try { upstreamUrl = new URL(target); } catch { return json(400, { error: { code: 'bad_request', message: '目标地址无效' } }); }
    if (!/^https?:$/.test(upstreamUrl.protocol) || !ALLOW_HOSTS.includes(upstreamUrl.hostname.toLowerCase())) {
      return json(403, { error: { code: 'forbidden', message: '目标域名不在白名单：' + upstreamUrl.hostname } });
    }
    if (request.method !== 'GET' && request.method !== 'POST' && request.method !== 'HEAD') {
      return json(405, { error: { code: 'method_not_allowed', message: '只支持 GET / POST' } });
    }

    const headers = new Headers();
    const auth = request.headers.get('authorization');
    if (auth) headers.set('Authorization', auth);
    const ct = request.headers.get('content-type');
    if (ct) headers.set('Content-Type', ct);
    headers.set('Accept', request.headers.get('accept') || 'text/event-stream, application/json');
    // 不透传 Cookie / Origin / Referer，代理保持无状态

    let body;
    if (request.method === 'POST') body = await request.arrayBuffer();

    let upstream;
    try {
      upstream = await fetch(upstreamUrl.toString(), { method: request.method, headers, body, redirect: 'follow' });
    } catch (err) {
      return json(502, { error: { code: 'network', message: '代理连不上上游接口，请稍后再试。' } });
    }

    const out = new Headers(CORS);
    const upCT = upstream.headers.get('content-type');
    if (upCT) out.set('Content-Type', upCT);
    out.set('Cache-Control', 'no-store');
    out.set('X-Accel-Buffering', 'no');
    return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: out });
  },
};
