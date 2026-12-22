# 第三方组件与许可

「知微」的应用代码为本项目原创；下列开源组件被原样打包进 `public/vendor/`（或仅用于开发测试），其版权与许可归原作者所有。许可证全文见 `licenses/` 目录及各组件的 npm 包。

| 组件 | 版本 | 用途 | 许可 | 存放位置 |
|---|---|---|---|---|
| [KaTeX](https://katex.org/) | 0.19.1 | 本地渲染 LaTeX 数学公式（含 20 个 woff2 字体） | MIT | `public/vendor/katex/`、`licenses/katex.LICENSE` |
| [marked](https://marked.js.org/) | 18.4.2 | Markdown 解析 | MIT | `public/vendor/marked.umd.js`、`licenses/marked.LICENSE` |
| [DOMPurify](https://github.com/cure53/DOMPurify) | 3.3.2 | 模型输出 HTML 净化（防 XSS） | MPL-2.0 OR Apache-2.0 | `public/vendor/purify.min.js`、`licenses/dompurify.LICENSE` |
| [sharp](https://sharp.pixelplumbing.com/) | 0.35.x | 仅在开发时生成应用图标 | Apache-2.0 | 不随应用分发（devDependency） |
| [Playwright Core](https://playwright.dev/) | 1.66.x | 仅在开发时驱动本机 Edge 做端到端测试 | Apache-2.0 | 不随应用分发（devDependency） |

Node.js 内置模块（`node:http`、`node:https` 等）随 Node.js 运行时提供，本项目不另行分发。

## 图标与界面

- 应用图标、品牌标记「知微」、背景纹理与全部界面 CSS/JS 由本项目生成，未使用第三方图库素材。
- 视觉气质与 PWA 组织方式参考了作者自己的开源项目 [jxboop/xushi-planner（序时）](https://github.com/jxboop/xushi-planner)；「知微」为独立实现，并非其 fork。
- 测试用题图 `tests/fixtures/equation.png` 由本项目用程序生成，仅用于离线验收。
