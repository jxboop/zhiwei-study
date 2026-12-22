/* 知微 · 线性图标集（24×24，currentColor） */
(function () {
  'use strict';
  const P = {
    menu: '<path d="M4 7h16M4 12h16M4 17h10"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    pen: '<path d="M4 20l1.2-4.2L16.1 5a2.2 2.2 0 0 1 3.1 0l.8.8a2.2 2.2 0 0 1 0 3.1L9.1 19.8 4 20z"/><path d="M14.5 6.5l3 3"/>',
    chat: '<path d="M20 11.5a8 8 0 0 1-11.8 7.1L4 20l1.4-4A8 8 0 1 1 20 11.5z"/><path d="M8.5 10.5h7M8.5 13.5h4.5"/>',
    book: '<path d="M4.5 5.5A2.5 2.5 0 0 1 7 3h12.5v16H7a2.5 2.5 0 0 0-2.5 2.5z"/><path d="M4.5 5.5v16M8.5 7.5h7"/>',
    search: '<circle cx="11" cy="11" r="6.4"/><path d="M15.8 15.8L20 20"/>',
    pin: '<path d="M9 4h6l-1 5 3 3v2H7v-2l3-3-1-5z"/><path d="M12 14v6"/>',
    trash: '<path d="M4.5 7h15M9.5 7V4.8h5V7M6.5 7l.8 12.2A1.6 1.6 0 0 0 8.9 20.7h6.2a1.6 1.6 0 0 0 1.6-1.5L17.5 7"/><path d="M10 11v6M14 11v6"/>',
    sliders: '<path d="M4 7h7M16 7h4M4 17h3M12 17h8"/><circle cx="13.5" cy="7" r="2.2"/><circle cx="9.5" cy="17" r="2.2"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.8v2.1M12 19.1v2.1M2.8 12h2.1M19.1 12h2.1M5.5 5.5l1.5 1.5M17 17l1.5 1.5M18.5 5.5L17 7M7 17l-1.5 1.5"/>',
    moon: '<path d="M20.2 14.6A8.3 8.3 0 0 1 9.4 3.8a8.4 8.4 0 1 0 10.8 10.8z"/>',
    arrowUp: '<path d="M12 19V5M6.2 10.8L12 5l5.8 5.8"/>',
    arrowRight: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    stop: '<rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" stroke="none"/>',
    image: '<rect x="3" y="4.5" width="18" height="15" rx="3.5"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="M4 17l5-4.5 3.2 3 3-2.5 4.8 4"/>',
    x: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
    copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="2.5"/><path d="M15.5 8.5V6.7a2.2 2.2 0 0 0-2.2-2.2H6.7a2.2 2.2 0 0 0-2.2 2.2v6.6a2.2 2.2 0 0 0 2.2 2.2h1.8"/>',
    check: '<path d="M20 6.5L9.3 17.2 4 11.9"/>',
    bookmark: '<path d="M6.5 4h11v16l-5.5-3.5L6.5 20z"/>',
    refresh: '<path d="M20 7.5V3.8m0 0h-3.7M20 7.5a7.6 7.6 0 0 0-13.2-1.2M4 16.5v3.7m0 0h3.7M4 16.5a7.6 7.6 0 0 0 13.2 1.2"/>',
    download: '<path d="M12 4v11M7.2 10.8L12 15.6l4.8-4.8M4.5 20h15"/>',
    upload: '<path d="M12 16V5M7.2 9.2L12 4.4l4.8 4.8M4.5 20h15"/>',
    spark: '<path d="M12 3.2l1.9 5.4 5.4 1.9-5.4 1.9-1.9 5.4-1.9-5.4-5.4-1.9 5.4-1.9z"/><path d="M18.7 15.5l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7z"/>',
    bulb: '<path d="M9.2 18.2h5.6M10.2 21h3.6M8.6 15.2a6 6 0 1 1 6.8 0c-.6.6-.8 1.2-.8 2H9.4c0-.8-.2-1.4-.8-2z"/>',
    calculator: '<rect x="5" y="3" width="14" height="18" rx="3"/><path d="M8.5 7.5h7M8.5 12h.01M12 12h.01M15.5 12h.01M8.5 16h.01M12 16h.01M15.5 16h.01"/>',
    clock: '<circle cx="12" cy="12" r="8.4"/><path d="M12 7.6V12l3.1 2"/>',
    chevronDown: '<path d="M6 9.5l6 6 6-6"/>',
    alert: '<path d="M12 3.8L21.2 19.5H2.8z"/><path d="M12 9v4.5M12 16.5h.01"/>',
    info: '<circle cx="12" cy="12" r="8.6"/><path d="M12 11v5M12 7.8h.01"/>',
    eye: '<path d="M2.8 12s3.4-6 9.2-6 9.2 6 9.2 6-3.4 6-9.2 6-9.2-6-9.2-6z"/><circle cx="12" cy="12" r="2.6"/>',
    pencil: '<path d="M4 20l1.2-4.2L16.1 5a2.2 2.2 0 0 1 3.1 0l.8.8a2.2 2.2 0 0 1 0 3.1L9.1 19.8 4 20z"/>',
    expand: '<path d="M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5"/>',
    send: '<path d="M20.5 3.5L3.2 10.2l6.3 2.9 2.9 6.3z"/><path d="M9.5 13.1l11-9.6"/>',
    file: '<path d="M7 3.5h7l4 4v13H7z"/><path d="M14 3.5v4h4M10 12h5M10 15.5h5"/>',
    archive: '<rect x="3.5" y="4" width="17" height="5" rx="1.8"/><path d="M5.5 9v9a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2V9M10 13h4"/>',
    history: '<path d="M4.2 12a7.8 7.8 0 1 0 2.4-5.6L4.2 8.6"/><path d="M4.2 4.5v4.1h4.1M12 8v4.4l2.9 1.7"/>',
    lock: '<rect x="5" y="10" width="14" height="10.5" rx="2.8"/><path d="M8.2 10V7.6a3.8 3.8 0 0 1 7.6 0V10M12 14.3v2.4"/>',
    quote: '<path d="M9.4 7.2C6.4 8.5 4.8 10.7 4.8 14v3h5.4v-5.6H7.4c.1-1.1.8-1.9 2.5-2.6zM19.2 7.2c-3 1.3-4.6 3.5-4.6 6.8v3h5.4v-5.6h-2.8c.1-1.1.8-1.9 2.5-2.6z" fill="currentColor" stroke="none" opacity=".72"/>',
    left: '<path d="M14.5 5.5L8 12l6.5 6.5"/>',
    right: '<path d="M9.5 5.5L16 12l-6.5 6.5"/>',
  };
  window.I = function icon(name, cls) {
    const body = P[name] || P.spark;
    return '<svg class="ic' + (cls ? ' ' + cls : '') + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + body + '</svg>';
  };
  window.I.has = (name) => Object.prototype.hasOwnProperty.call(P, name);
})();
