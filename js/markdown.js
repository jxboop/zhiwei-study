/* 知微 · Markdown + LaTeX 渲染管线
   顺序：保护代码/公式 → marked → DOMPurify → 回填 KaTeX 与安全代码块
   模型文本永远不直接进入 innerHTML。 */
(function () {
  'use strict';

  const TOKEN_GLOBAL = /ZWXTOKEN(\d{4})ZWXEND/g;
  const TOKEN_IN_P_RE = /<p>\s*(ZWXTOKEN(\d{4})ZWXEND)\s*<\/p>/g;

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function codeBlockHtml(token) {
    const I = window.I || (() => '');
    const lang = String(token.lang || '').replace(/[^\w#+.-]/g, '').slice(0, 18) || 'code';
    return '<div class="code-block"><div class="code-head"><span class="code-lang">' + escapeHtml(lang) +
      '</span><button type="button" class="code-copy" data-copy-code aria-label="复制代码">' + I('copy') +
      '<span>复制</span></button></div><pre><code>' + escapeHtml(token.code) + '</code></pre></div>';
  }

  function renderKatex(tex, display) {
    try {
      if (!window.katex || typeof window.katex.renderToString !== 'function') throw new Error('no katex');
      return window.katex.renderToString(tex, {
        displayMode: display,
        throwOnError: false,
        strict: 'ignore',
        trust: false,
        output: 'htmlAndMathml',
      });
    } catch (e) {
      return '<code class="math-fallback">' + escapeHtml((display ? '$$' : '$') + tex + (display ? '$$' : '$')) + '</code>';
    }
  }

  function renderMarkdown(source) {
    let text = String(source == null ? '' : source).replace(/\r\n?/g, '\n');
    if (!text.trim()) return '';
    if (!window.marked || typeof window.marked.parse !== 'function') return '<p>' + escapeHtml(text) + '</p>';

    const tokens = [];
    const hold = (token) => {
      const idx = tokens.length;
      tokens.push(token);
      if (idx > 9999) throw new Error('too many tokens');
      return 'ZWXTOKEN' + String(idx).padStart(4, '0') + 'ZWXEND';
    };

    /* 1) 围栏代码块 */
    const lines = text.split('\n');
    const keptLines = [];
    let i = 0;
    while (i < lines.length) {
      const m = lines[i].match(/^ {0,3}(`{3,}|~{3,})([^\n]*)$/);
      if (m) {
        const marker = m[1][0];
        const len = m[1].length;
        const lang = String(m[2] || '').trim().split(/\s+/)[0] || '';
        let close = -1;
        for (let j = i + 1; j < lines.length; j++) {
          const cm = lines[j].match(/^ {0,3}(`{3,}|~{3,})\s*$/);
          if (cm && cm[1][0] === marker && cm[1].length >= len) { close = j; break; }
        }
        const codeLines = lines.slice(i + 1, close >= 0 ? close : lines.length);
        keptLines.push('', hold({ type: 'codeblock', lang, code: codeLines.join('\n') }), '');
        i = close >= 0 ? close + 1 : lines.length;
      } else {
        keptLines.push(lines[i]);
        i++;
      }
    }
    text = keptLines.join('\n');

    /* 2) 行内代码（不跨行） */
    text = text.replace(/(`+)([^\n]+?)\1/g, (m, ticks, code) => {
      let c = code;
      if (/^ .* $/.test(c)) c = c.slice(1, -1);
      return hold({ type: 'codeinline', code: c });
    });

    /* 3) 数学公式：$$…$$、\[…\]、\(…\)、$…$ */
    let out = '';
    let p = 0;
    const n = text.length;
    while (p < n) {
      const ch = text[p];

      if (ch === '\\' && text[p + 1] === '$') { out += '\\$'; p += 2; continue; }

      if (ch === '\\' && (text[p + 1] === '(' || text[p + 1] === '[')) {
        const display = text[p + 1] === '[';
        const close = display ? ']' : ')';
        let j = p + 2;
        let end = -1;
        while (j < n - 1) {
          if (text[j] === '\\' && text[j + 1] === close) { end = j; break; }
          j++;
        }
        if (end > p + 2) {
          const tex = text.slice(p + 2, end);
          out += hold({ type: 'math', html: renderKatex(tex, display) });
          p = end + 2;
          continue;
        }
      }

      if (ch === '$') {
        if (text[p + 1] === '$') {
          let j = p + 2;
          let end = -1;
          while (j < n - 1) {
            if (text[j] === '\\') { j += 2; continue; }
            if (text[j] === '$' && text[j + 1] === '$') { end = j; break; }
            j++;
          }
          if (end > p + 2 && text.slice(p + 2, end).trim()) {
            out += hold({ type: 'math', html: renderKatex(text.slice(p + 2, end).trim(), true) });
            p = end + 2;
            continue;
          }
          out += '$$';
          p += 2;
          continue;
        }
        const next = text[p + 1];
        if (next && !/\s/.test(next)) {
          let j = p + 1;
          let end = -1;
          while (j < n) {
            if (text[j] === '\\') { j += 2; continue; }
            if (text[j] === '\n' && text[j + 1] === '\n') break;
            if (text[j] === '$') {
              const prev = text[j - 1];
              const after = text[j + 1];
              if (prev && !/\s/.test(prev) && !(after && /[0-9]/.test(after))) { end = j; break; }
            }
            j++;
          }
          if (end > p + 1) {
            const tex = text.slice(p + 1, end);
            if (tex.trim()) {
              out += hold({ type: 'math', html: renderKatex(tex, false) });
              p = end + 1;
              continue;
            }
          }
        }
        out += '$';
        p++;
        continue;
      }

      out += ch;
      p++;
    }
    text = out;

    /* 4) Markdown → 净化 → 回填 */
    let html;
    try {
      html = window.marked.parse(text, { gfm: true, breaks: true, async: false });
    } catch (e) {
      return '<p>' + escapeHtml(source) + '</p>';
    }
    html = window.DOMPurify.sanitize(html, {
      USE_PROFILES: { html: true },
      FORBID_TAGS: ['style', 'script', 'iframe', 'object', 'embed', 'form', 'input', 'textarea', 'select', 'option', 'link', 'meta', 'base'],
      FORBID_ATTR: ['onerror', 'onclick', 'onload', 'onmouseover', 'onfocus', 'autofocus', 'tabindex'],
    });

    // 独立代码块 token 外层若被包成 <p>，去掉这个 <p>，避免块级元素嵌在段落里。
    html = html.replace(TOKEN_IN_P_RE, (whole, tok, idxStr) => {
      const t = tokens[Number(idxStr)];
      return t && t.type === 'codeblock' ? codeBlockHtml(t) : whole;
    });

    html = html.replace(TOKEN_GLOBAL, (whole, idxStr) => {
      const t = tokens[Number(idxStr)];
      if (!t) return whole;
      if (t.type === 'math') return t.html;
      if (t.type === 'codeinline') return '<code class="inline-code">' + escapeHtml(t.code) + '</code>';
      if (t.type === 'codeblock') return codeBlockHtml(t);
      return whole;
    });

    return html;
  }

  function enhance(root) {
    if (!root) return;
    root.querySelectorAll('a[href]').forEach((a) => {
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener noreferrer');
    });
  }

  function renderInto(el, source) {
    if (!el) return;
    el.innerHTML = renderMarkdown(source);
    enhance(el);
  }

  function plainText(md) {
    return String(md || '')
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/\$\$[\s\S]*?\$\$/g, ' ')
      .replace(/\\\[[\s\S]*?\\\]/g, ' ')
      .replace(/\\\([\s\S]*?\\\)/g, ' ')
      .replace(/\$[^$\n]+\$/g, ' ')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/[#>*_`~]/g, ' ')
      .replace(/\\[a-zA-Z]+/g, ' ')
      .replace(/[{}^_]/g, ' ')
      .replace(/\s+/g, ' ')
      .replace(/\s+([，。；：、！？,.!?])/g, '$1')
      .trim();
  }

  window.ZWMarkdown = { renderMarkdown, renderInto, enhance, escapeHtml, plainText };
})();
