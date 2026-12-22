# 知微 · 数学学习助手（序时式纯前端版）

在线使用：**https://jxboop.github.io/zhiwei-study/**

这是知微的「序时」式纯前端版本：整个应用是一组静态 PWA 文件（HTML / CSS / JS / KaTeX 字体），没有知微自己的后端，也不依赖电脑开机。模型调用直接从浏览器发往你填写的 OpenAI 兼容接口。

## 快速使用

1. 手机或电脑浏览器打开 <https://jxboop.github.io/zhiwei-study/>（可「添加到主屏幕」当作 App 使用）。
2. 点左下角模型卡片或右上角设置 → **模型连接**：
   - **接口地址**：`https://api.beichenapi.com/v1`
   - **模型 ID**：`gpt-6.3-astra`
   - **API Key**：粘贴你的北辰 Key（只保存在当前设备的浏览器 localStorage，不进入本仓库、不进入聊天记录、不进入导出备份）。
   - **CORS 代理地址**：见下一节。
3. 保存并测试连接后，即可讲题、畅聊、图片识题。

## 为什么需要 CORS 代理（以及怎么来）

北辰接口不返回 `Access-Control-Allow-Origin`，浏览器从静态页面直接请求会在预检（OPTIONS）阶段被拦截——这是浏览器的跨域安全策略，不是知微的服务器。解决办法与「序时」相同：加一个只转发、不保存 Key 的 CORS 代理。

本仓库附带 `worker/cors-proxy.js`（与主项目相同）：

1. 打开 Cloudflare Dashboard → Workers & Pages → Create Worker，把 `worker/cors-proxy.js` 全文粘贴进去并 Deploy（或使用任何支持转发 POST/SSE 的边缘函数）。
2. 得到一个代理地址，例如 `https://你的代理.workers.dev`。如果网络无法访问 `workers.dev`，可给 Worker 绑定自定义域名，或把同样逻辑放到 Cloudflare Pages Functions / 其它你的可访问域名下。
3. 回到知微「设置 → CORS 代理地址」填入该地址即可。知微会自动请求 `<代理>?url=<编码后的目标接口>`，代理只透传你的 Authorization 与请求体并补上 CORS 头。

代理白名单已包含 `api.beichenapi.com`、`api.deepseek.com`、`api.openai.com` 等；如果使用其它中转站，在 `worker/cors-proxy.js` 的 `ALLOW_HOSTS` 中加上对应域名后重新部署。

## 特性与边界

- **无人工 token 上限**：请求不发送 `max_tokens`，不截断消息条数、单条字数或历史图片；只有 32MB 的 HTTP 请求体传输上限。模型自身的上下文/输出上限仍以其服务端为准。
- **Key 只在本机浏览器**：通过 `localStorage`（`zhiwei.client.config.v1`）保存；不要把它写进公开代码或分享备份。
- **数据独立**：对话、错题本、Key 都按浏览器域名隔离保存。本静态站（`jxboop.github.io`）与电脑上的知微/Tailscale 入口（`127.0.0.1`、`*.ts.net`）不是同一份浏览器存储；原入口的数据不会被改动，新入口从空白开始，可在设置里用「导出/导入备份」迁移对话与收藏（备份不包含 API Key）。
- **PWA 离线外壳**：Service Worker 缓存 39 项（含 20 个 KaTeX 字体）；断网能打开界面，但提问仍需联网。Manifest/SW 使用相对路径，支持 `/zhiwei-study/` 子路径。
- **法律/许可**：KaTeX（MIT）、marked（MIT）、DOMPurify（Apache-2.0/MPL-2.0）随仓库附带许可文件。
