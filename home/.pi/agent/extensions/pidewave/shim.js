/* oxlint-disable anti-slop/no-runtime-typeof -- page script: it probes host objects in an untyped browser realm */
// Pidewave page script. Pi injects it over CDP into every frame of every tab on
// its Phoenix origin (Page.addScriptToEvaluateOnNewDocument) and listens on the
// `__pidewave` binding (Runtime.addBinding). The page never picks the Pi: CDP
// tells Pi which tab called. Clipboard writes still happen, so pasting works.
(() => {
  if (window.__pidewaveShim) return;
  window.__pidewaveShim = true;

  // Each link adds its id to __pidewaveLinks in every document and removes it before it detaches (on the top window
  // too); with none left nothing is forwarded or swallowed. Unset counts as linked: the binding decides who hears it.
  const none = (w) => Boolean(w.__pidewaveLinks) && w.__pidewaveLinks.size === 0;

  const off = () => {
    try {
      return none(window) || none(window.top);
    } catch {
      return none(window);
    }
  };

  const send = (message) => {
    const binding = window.__pidewave;

    if (typeof binding !== 'function') return;

    try {
      binding(JSON.stringify(message));
    } catch {}
  };

  // Toolbar prompts carry <user_prompt>. On the Connect page every copy button
  // copies agent instructions (sentences) through writeText, except "Copy MCP
  // server URL" (no spaces); a selection copied by hand there is not a prompt.
  const connect = location.pathname === '/tidewave/connect';

  const relevant = (text, button) =>
    typeof text === 'string' && (text.includes('<user_prompt>') || (connect && button && /\s/.test(text.trim())));

  let last = '';
  let lastAt = 0;

  const forward = (text, button) => {
    if (off() || !relevant(text, button)) return;
    const now = Date.now();

    // writeText and the execCommand fallback's copy event can both see one copy.
    if (text === last && now - lastAt < 2000) return;
    last = text;
    lastAt = now;
    send({ kind: 'prompt', text, href: location.href });
  };

  const clipboard = navigator.clipboard;

  if (clipboard && typeof clipboard.writeText === 'function') {
    const original = clipboard.writeText.bind(clipboard);

    clipboard.writeText = (text) => {
      forward(text, true);

      return original(text);
    };
  }

  // Bubble phase on window, so a page handler that calls setData has run first.
  window.addEventListener('copy', (event) => {
    const data = event.clipboardData ? event.clipboardData.getData('text/plain') : '';
    const field = document.activeElement;

    const selected =
      field && typeof field.value === 'string' && typeof field.selectionStart === 'number'
        ? field.value.slice(field.selectionStart, field.selectionEnd)
        : String(document.getSelection() || '');

    forward(data || selected, false);
  });

  let activeAt = 0;

  const active = () => {
    const now = Date.now();

    if (now - activeAt < 1000) return;
    activeAt = now;
    send({ kind: 'active' });
  };

  window.addEventListener('focus', active, true);
  window.addEventListener('pointerdown', active, true);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') active();
  });

  // Cmd+Ctrl+Shift+C: Tidewave Inspect in this tab (Helium keeps Cmd+Shift+C for Copy URL).
  // Ctrl+Shift+P: bring the Pi's terminal forward.
  window.addEventListener(
    'keydown',
    (event) => {
      const chord = (meta, ctrl, code) =>
        event.metaKey === meta && event.ctrlKey === ctrl && event.shiftKey && !event.altKey && event.code === code;

      const kind = chord(true, true, 'KeyC') ? 'inspect' : chord(false, true, 'KeyP') ? 'focus-pi' : undefined;

      if (!kind || off()) return;
      event.preventDefault();
      event.stopPropagation();
      send({ kind });
    },
    true,
  );

  if (window !== window.top) return;

  // The Tidewave toolbar: a fixed bar near the bottom of #tidewave-toolbar's shadow root, in this page or, on the
  // Connect page, in its same-origin app frame. Its box in this window's coordinates, or undefined.
  const toolbar = () => {
    const frames = [{ doc: document, x: 0, y: 0 }];

    for (const frame of document.querySelectorAll('iframe')) {
      try {
        const box = frame.getBoundingClientRect();

        if (frame.contentDocument) frames.push({ doc: frame.contentDocument, x: box.left, y: box.top });
      } catch {}
    }

    for (const { doc, x, y } of frames) {
      const root = doc.getElementById('tidewave-toolbar')?.shadowRoot;
      const view = doc.defaultView;

      if (!root || !view) continue;
      let best;

      for (const el of root.querySelectorAll('*')) {
        if (view.getComputedStyle(el).position !== 'fixed') continue;
        const box = el.getBoundingClientRect();

        if (box.width && box.height && (!best || box.bottom > best.bottom)) best = box;
      }

      if (best) return { left: best.left + x, right: best.right + x, bottom: best.bottom + y };
    }
  };

  window.__pidewaveToast = (text, ok) => {
    const note = document.createElement('div');
    note.textContent = text;
    note.setAttribute('role', ok ? 'status' : 'alert');
    const bar = toolbar();

    // Beside the toolbar, bottom-aligned with it, so it shows where the prompt was copied; newer toasts stack above.
    const base = bar ? Math.max(0, Math.round(window.innerHeight - bar.bottom)) : 16;

    const above = [...document.querySelectorAll('[data-pidewave-toast]')].reduce(
      (sum, other) => sum + other.getBoundingClientRect().height + 8,
      0,
    );

    note.setAttribute('data-pidewave-toast', '');
    const place = [`left:${bar ? Math.round(bar.right + 8) : 16}px`, `bottom:${Math.round(base + above)}px`];

    note.style.cssText = [
      'position:fixed',
      ...place,
      'max-width:min(480px, calc(100vw - 32px))',
      'z-index:2147483647',
      'padding:8px 12px',
      'border-radius:8px',
      'font:13px/1.3 system-ui,sans-serif',
      'color:#fff',
      `background:${ok ? '#1d6f8f' : '#a33'}`,
      'box-shadow:0 2px 8px rgba(0,0,0,.3)',
    ].join(';');
    document.documentElement.append(note);
    // A failure stays long enough to read.
    setTimeout(() => note.remove(), ok ? 2500 : 8000);
  };
})();
