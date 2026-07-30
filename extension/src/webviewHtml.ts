export function getWebviewHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:;" />
  <title>Claude Bridge</title>
  <style>
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }

    :root {
      --bg: var(--vscode-editor-background, #1e1e2e);
      --surface: var(--vscode-sideBar-background, #181825);
      --border: var(--vscode-panel-border, #313244);
      --fg: var(--vscode-editor-foreground, #cdd6f4);
      --fg-dim: var(--vscode-descriptionForeground, #6c7086);
      --accent: var(--vscode-textLink-foreground, #89b4fa);
      --accent-hover: var(--vscode-textLink-activeForeground, #b4befe);
      --user-bg: var(--vscode-textBlockQuote-background, #1e1e2e);
      --user-border: var(--vscode-textLink-foreground, #89b4fa);
      --code-bg: var(--vscode-textCodeBlock-background, #11111b);
      --btn-bg: var(--vscode-button-background, #89b4fa);
      --btn-fg: var(--vscode-button-foreground, #1e1e2e);
      --btn-hover: var(--vscode-button-hoverBackground, #b4befe);
      --stop-bg: var(--vscode-statusBarItem-errorBackground, #f38ba8);
      --radius: 8px;
      --font-mono: var(--vscode-editor-font-family, 'Cascadia Code', 'Fira Code', monospace);
    }

    html, body {
      height: 100%;
      font-family: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif);
      font-size: var(--vscode-font-size, 13px);
      background: var(--bg);
      color: var(--fg);
    }

    /* ── Layout ──────────────────────────────────────────────────── */
    #root {
      display: flex;
      flex-direction: column;
      height: 100vh;
      overflow: hidden;
    }

    #header {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 10px 14px;
      background: var(--surface);
      border-bottom: 1px solid var(--border);
      flex-shrink: 0;
    }
    #header .logo {
      width: 18px; height: 18px;
      background: var(--accent);
      border-radius: 50%;
      flex-shrink: 0;
    }
    #header .title {
      font-weight: 600;
      font-size: 13px;
      color: var(--fg);
      flex: 1;
    }
    #header .model-badge {
      font-size: 10px;
      color: var(--fg-dim);
      background: var(--border);
      padding: 2px 6px;
      border-radius: 4px;
      font-family: var(--font-mono);
    }
    #profile-select {
      font-size: 10px;
      max-width: 110px;
      background: var(--bg);
      color: var(--fg);
      border: 1px solid var(--border);
      border-radius: 4px;
      padding: 2px 4px;
    }
    .health-pill {
      font-size: 9px;
      padding: 2px 6px;
      border-radius: 10px;
      border: 1px solid var(--border);
      white-space: nowrap;
    }
    .health-pill.ok { color: #a6e3a1; border-color: #a6e3a1; }
    .health-pill.bad { color: #f38ba8; border-color: #f38ba8; }
    #refresh-health {
      font-size: 10px;
      padding: 2px 6px;
      background: transparent;
      color: var(--fg-dim);
      border: 1px solid var(--border);
    }
    #export-md, #term-btn, #undo-btn, #restart-proxy-btn {
      font-size: 10px;
      padding: 2px 6px;
      background: transparent;
      color: var(--fg-dim);
      border: 1px solid var(--border);
      cursor: pointer;
    }
    #undo-btn { color: var(--accent); border-color: var(--accent); }
    #restart-proxy-btn { color: #f9e2af; border-color: #f9e2af; }
    #ctx-gauge {
      width: 48px;
      height: 6px;
      border-radius: 3px;
      background: var(--border);
      overflow: hidden;
      flex-shrink: 0;
    }
    #ctx-gauge > span {
      display: block;
      height: 100%;
      width: 0%;
      background: #a6e3a1;
      transition: width 0.2s, background 0.2s;
    }
    #ctx-gauge.warn > span { background: #f9e2af; }
    #ctx-gauge.hot > span { background: #f38ba8; }
    .retry-btn {
      margin-top: 6px;
      font-size: 11px;
      padding: 3px 8px;
      background: transparent;
      color: var(--accent);
      border: 1px solid var(--accent);
      border-radius: 4px;
      cursor: pointer;
    }
    #quick-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
      margin-bottom: 6px;
    }
    #quick-actions button {
      font-size: 10px;
      padding: 3px 8px;
      border-radius: 999px;
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--fg-dim);
      cursor: pointer;
    }
    #quick-actions button:hover { border-color: var(--accent); color: var(--accent); }
    .patch-card {
      margin: 8px 12px;
      padding: 10px;
      border: 1px solid var(--border);
      border-radius: var(--radius);
      background: var(--surface);
    }
    .patch-card pre.diff {
      font-family: var(--font-mono);
      font-size: 11px;
      max-height: 220px;
      overflow: auto;
      white-space: pre-wrap;
      margin: 6px 0 10px;
      background: var(--code-bg);
      padding: 8px;
      border-radius: 4px;
    }
    .patch-card .diff .add { color: #a6e3a1; }
    .patch-card .diff .del { color: #f38ba8; }
    .patch-card .actions { display: flex; gap: 8px; }
    .patch-card .actions button {
      padding: 4px 10px;
      border-radius: 4px;
      border: none;
      cursor: pointer;
    }
    .patch-card .actions .apply { background: var(--btn-bg); color: var(--btn-fg); }
    .patch-card .actions .cancel { background: transparent; color: var(--fg-dim); border: 1px solid var(--border); }

    #messages {
      flex: 1;
      overflow-y: auto;
      padding: 12px 14px;
      display: flex;
      flex-direction: column;
      gap: 10px;
      scroll-behavior: smooth;
    }
    #messages:empty::after {
      content: "Ask anything about your code. Ollama decides the steps; Claude handles the hard parts.";
      color: var(--fg-dim);
      font-style: italic;
      font-size: 12px;
      text-align: center;
      margin-top: 40px;
      padding: 0 20px;
      line-height: 1.6;
      display: block;
    }

    /* ── Message bubbles ─────────────────────────────────────────── */
    .msg {
      max-width: 100%;
      animation: fadeIn 0.15s ease-out;
    }
    @keyframes fadeIn {
      from { opacity: 0; transform: translateY(4px); }
      to   { opacity: 1; transform: translateY(0); }
    }

    .msg.user {
      align-self: flex-end;
      max-width: 85%;
    }
    .msg.user .bubble {
      background: var(--user-bg);
      border: 1px solid var(--user-border);
      border-radius: var(--radius) var(--radius) 2px var(--radius);
      padding: 8px 12px;
      color: var(--accent);
      white-space: pre-wrap;
      word-break: break-word;
      font-size: 13px;
    }

    .msg.assistant .bubble {
      background: transparent;
      border-radius: var(--radius);
      padding: 4px 0;
      line-height: 1.6;
      word-break: break-word;
    }

    .msg.status {
      align-self: center;
    }
    .msg.status .bubble {
      font-size: 11px;
      color: var(--fg-dim);
      font-style: italic;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 3px 10px;
    }

    /* ── Markdown rendering ──────────────────────────────────────── */
    .md h1, .md h2, .md h3 {
      margin: 12px 0 6px;
      font-weight: 600;
      color: var(--fg);
      line-height: 1.3;
    }
    .md h1 { font-size: 1.25em; }
    .md h2 { font-size: 1.1em; }
    .md h3 { font-size: 1em; }
    .md p  { margin: 6px 0; line-height: 1.6; }
    .md ul, .md ol { margin: 6px 0 6px 18px; }
    .md li { margin: 3px 0; line-height: 1.5; }
    .md strong { font-weight: 700; color: var(--fg); }
    .md em { font-style: italic; }
    .md a  { color: var(--accent); text-decoration: none; }
    .md a:hover { text-decoration: underline; }
    .md hr { border: none; border-top: 1px solid var(--border); margin: 12px 0; }
    .md blockquote {
      border-left: 3px solid var(--accent);
      margin: 8px 0;
      padding: 4px 12px;
      color: var(--fg-dim);
      background: var(--code-bg);
      border-radius: 0 4px 4px 0;
    }
    .md code {
      font-family: var(--font-mono);
      font-size: 0.88em;
      background: var(--code-bg);
      border: 1px solid var(--border);
      border-radius: 3px;
      padding: 1px 5px;
      color: #f9e2af;
      word-break: break-word;
    }
    .md pre {
      position: relative;
      background: var(--code-bg);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      margin: 10px 0;
      overflow: hidden;
      max-width: 100%;
    }
    .md pre .lang-label {
      display: block;
      padding: 4px 10px;
      font-size: 10px;
      font-family: var(--font-mono);
      color: var(--fg-dim);
      text-transform: uppercase;
      letter-spacing: 0.05em;
      border-bottom: 1px solid var(--border);
      background: rgba(127,127,127,0.08);
    }
    .md pre .copy-btn {
      position: absolute;
      top: 4px;
      right: 8px;
      font-size: 10px;
      padding: 2px 8px;
      background: var(--border);
      color: var(--fg);
      border: none;
      border-radius: 4px;
      cursor: pointer;
      opacity: 0;
      transition: opacity 0.15s;
      z-index: 1;
    }
    .md pre:hover .copy-btn { opacity: 1; }
    .md pre .copy-btn:hover { background: var(--accent); color: var(--btn-fg); }
    .md pre .apply-btn {
      position: absolute;
      top: 4px;
      right: 60px;
      font-size: 10px;
      padding: 2px 8px;
      background: var(--border);
      color: var(--fg);
      border: none;
      border-radius: 4px;
      cursor: pointer;
      opacity: 0;
      transition: opacity 0.15s;
      z-index: 1;
    }
    .md pre:hover .apply-btn { opacity: 1; }
    .md pre .apply-btn:hover { background: #a6e3a1; color: #1e1e2e; }
    #autoscroll-btn {
      font-size: 10px;
      padding: 2px 6px;
      background: transparent;
      color: var(--fg-dim);
      border: 1px solid var(--border);
      cursor: pointer;
    }
    .md pre code {
      display: block;
      padding: 10px 12px 12px;
      overflow-x: auto;
      background: none;
      border: none;
      border-radius: 0;
      color: var(--fg);
      font-size: 0.8em;
      line-height: 1.45;
      white-space: pre-wrap;
      word-break: break-word;
      tab-size: 2;
    }

    /* ── Typing indicator ────────────────────────────────────────── */
    #typing {
      display: none;
      align-items: center;
      gap: 6px;
      padding: 6px 14px;
      color: var(--fg-dim);
      font-size: 11px;
      font-style: italic;
      flex-shrink: 0;
      transition: color 0.2s;
    }
    #typing.visible { display: flex; }
    #typing.streaming { color: var(--accent); }
    .dot {
      width: 5px; height: 5px;
      background: currentColor;
      border-radius: 50%;
      animation: bounce 1.2s ease-in-out infinite;
    }
    .dot:nth-child(2) { animation-delay: 0.2s; }
    .dot:nth-child(3) { animation-delay: 0.4s; }
    @keyframes bounce {
      0%, 80%, 100% { transform: translateY(0); opacity: 0.4; }
      40% { transform: translateY(-4px); opacity: 1; }
    }

    /* ── Streaming cursor ────────────────────────────────────────── */
    @keyframes blink {
      0%, 100% { opacity: 1; }
      50% { opacity: 0; }
    }
    .cursor-blink {
      display: inline-block;
      width: 2px;
      height: 1em;
      background: var(--accent);
      margin-left: 2px;
      vertical-align: text-bottom;
      animation: blink 0.9s step-end infinite;
    }

    /* ── Input area ──────────────────────────────────────────────── */
    /* ── Attachment preview strip ────────────────────────────────── */
    #attach-preview {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-bottom: 6px;
    }
    .attach-chip {
      display: flex;
      align-items: center;
      gap: 4px;
      padding: 3px 8px;
      background: var(--surface);
      border: 1px solid var(--accent);
      border-radius: 12px;
      font-size: 11px;
      color: var(--accent);
      max-width: 180px;
    }
    .attach-chip img {
      width: 20px;
      height: 20px;
      object-fit: cover;
      border-radius: 2px;
      flex-shrink: 0;
    }
    .attach-chip .chip-name {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .attach-chip .chip-remove {
      cursor: pointer;
      color: var(--fg-dim);
      font-size: 13px;
      line-height: 1;
      flex-shrink: 0;
      border: none;
      background: none;
      padding: 0;
      font-weight: 400;
    }
    .attach-chip .chip-remove:hover { color: var(--stop-bg); }

    #input-area {
      border-top: 1px solid var(--border);
      background: var(--surface);
      padding: 10px 12px;
      flex-shrink: 0;
    }
    #input-area.drag-over {
      border-top-color: var(--accent);
      background: color-mix(in srgb, var(--surface) 85%, var(--accent));
    }
    #input-row {
      display: flex;
      gap: 8px;
      align-items: flex-end;
    }

    #attach-btn {
      background: transparent;
      color: var(--fg-dim);
      border: 1px solid var(--border);
      padding: 6px 8px;
      font-size: 14px;
      line-height: 1;
    }
    #attach-btn:hover { color: var(--accent); border-color: var(--accent); }
    #input {
      flex: 1;
      resize: none;
      min-height: 38px;
      max-height: 140px;
      padding: 8px 10px;
      background: var(--bg);
      color: var(--fg);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      font-family: inherit;
      font-size: 13px;
      line-height: 1.4;
      outline: none;
      overflow-y: auto;
      transition: border-color 0.15s;
    }
    #input:focus { border-color: var(--accent); }
    #input::placeholder { color: var(--fg-dim); }

    .btn-group {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    button {
      padding: 6px 12px;
      border: none;
      border-radius: var(--radius);
      cursor: pointer;
      font-size: 12px;
      font-weight: 600;
      transition: background 0.15s, transform 0.08s;
      white-space: nowrap;
    }
    button:active { transform: scale(0.97); }

    #send-btn {
      background: var(--btn-bg);
      color: var(--btn-fg);
    }
    #send-btn:hover { background: var(--btn-hover); }
    #send-btn:disabled {
      background: var(--border);
      color: var(--fg-dim);
      cursor: not-allowed;
      transform: none;
    }

    #stop-btn {
      background: transparent;
      color: var(--stop-bg);
      border: 1px solid var(--stop-bg);
      opacity: 0.45;
      transition: opacity 0.15s, background 0.15s;
    }
    #stop-btn.active {
      opacity: 1;
    }
    #stop-btn:hover { background: var(--stop-bg); color: #1e1e2e; opacity: 1; }

    #hint {
      font-size: 10px;
      color: var(--fg-dim);
      margin-top: 5px;
    }
  </style>
</head>
<body>
  <div id="root">
    <div id="header">
      <div class="logo"></div>
      <span class="title" id="ext-title">Claude Bridge</span>
      <span class="model-badge" id="model-badge">qwen2.5-coder:3b</span>
      <span class="health-pill" id="ext-version" title="Extension version" style="opacity:0.85">?</span>
      <select id="profile-select" title="Claude account profile"></select>
      <span class="health-pill bad" id="health-proxy" title="Claude proxy">proxy</span>
      <span class="health-pill bad" id="health-ollama" title="Ollama">ollama</span>
      <span class="health-pill bad" id="health-selectors" title="Claude.ai selectors" style="display:none">sel</span>
      <div id="ctx-gauge" title="Ollama context budget"><span id="ctx-fill"></span></div>
      <button id="export-md" type="button" title="Copy chat as markdown">MD</button>
      <button id="term-btn" type="button" title="Capture terminal output">Term</button>
      <button id="undo-btn" type="button" title="Undo last applied patch" style="display:none">↩ undo</button>
      <button id="restart-proxy-btn" type="button" title="Restart proxy server" style="display:none">⟳ proxy</button>
      <button id="autoscroll-btn" type="button" title="Auto-scroll: ON">⤓</button>
      <button id="refresh-health" type="button">↻</button>
    </div>

    <div id="messages"></div>

    <div id="typing">
      <div class="dot"></div>
      <div class="dot"></div>
      <div class="dot"></div>
      <span id="typing-label">Agent thinking…</span>
    </div>

    <div id="input-area">
      <div id="quick-actions"></div>
      <div id="attach-preview"></div>
      <div id="input-row">
        <button id="attach-btn" type="button" title="Attach file or image (or drag &amp; drop)">📎</button>
        <input type="file" id="file-input" multiple style="display:none" />
        <textarea id="input" rows="1" placeholder="Message… (Shift+Enter for newline, drag &amp; drop files here)"></textarea>
        <div class="btn-group">
          <button id="send-btn">Send</button>
          <button id="stop-btn" title="Stop the current agent loop">Stop</button>
        </div>
      </div>
      <div id="hint">Enter send · 📎 attach · /help · /model · /profile · /status · /reset · /export · /commit · /fix-errors · /stop</div>
    </div>
  </div>

  <script>
    const vscode = acquireVsCodeApi();
    const messagesEl    = document.getElementById('messages');
    const inputEl       = document.getElementById('input');
    const sendBtn       = document.getElementById('send-btn');
    const stopBtn       = document.getElementById('stop-btn');
    const typingEl      = document.getElementById('typing');
    const typingLabel   = document.getElementById('typing-label');
    const modelBadge    = document.getElementById('model-badge');
    const extVersionEl  = document.getElementById('ext-version');
    const profileSelect = document.getElementById('profile-select');
    const healthProxy   = document.getElementById('health-proxy');
    const healthOllama  = document.getElementById('health-ollama');
    const quickActionsEl = document.getElementById('quick-actions');
    const ctxGauge = document.getElementById('ctx-gauge');
    const ctxFill = document.getElementById('ctx-fill');
    const undoBtn = document.getElementById('undo-btn');
    const restartProxyBtn = document.getElementById('restart-proxy-btn');
    const autoscrollBtn = document.getElementById('autoscroll-btn');

    let busy = false;
    let autoScroll = true;
    let streamEl = null;
    let streamText = '';
    let streamCursor = null;
    let lastUserText = '';
    const transcript = [];

    function setContextUsage(used, budget) {
      const pct = Math.min(100, Math.round((used / Math.max(budget, 1)) * 100));
      ctxFill.style.width = pct + '%';
      ctxGauge.classList.remove('warn', 'hot');
      if (pct >= 85) ctxGauge.classList.add('hot');
      else if (pct >= 60) ctxGauge.classList.add('warn');
      ctxGauge.title = 'Ollama context: ' + used + ' / ' + budget + ' chars (' + pct + '%)';
    }

    function fillQuickActions(actions) {
      quickActionsEl.innerHTML = '';
      (actions || []).forEach(label => {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = label;
        b.addEventListener('click', () => {
          inputEl.value = label;
          inputEl.focus();
          inputEl.dispatchEvent(new Event('input'));
        });
        quickActionsEl.appendChild(b);
      });
    }

    const healthSelectors = document.getElementById('health-selectors');

    function setHealth(health) {
      if (!health) return;
      const p = health.proxy || {};
      const o = health.ollama || {};
      const s = health.selectors || {};
      healthProxy.textContent = p.ready ? 'proxy ✓' : (p.ok ? 'proxy…' : 'proxy ✗');
      healthProxy.className = 'health-pill ' + (p.ready ? 'ok' : 'bad');
      healthOllama.textContent = o.ok ? 'ollama ✓' : 'ollama ✗';
      healthOllama.className = 'health-pill ' + (o.ok ? 'ok' : 'bad');
      healthProxy.title = p.detail || '';
      healthOllama.title = o.detail || '';
      // Show selector pill only when the proxy is ready (so it's meaningful)
      if (p.ready) {
        healthSelectors.style.display = '';
        healthSelectors.textContent = s.ok ? 'sel ✓' : 'sel ✗';
        healthSelectors.className = 'health-pill ' + (s.ok ? 'ok' : 'bad');
        healthSelectors.title = s.ok
          ? 'Claude.ai selectors OK'
          : 'Selector broken: ' + (s.detail || 'unknown') + ' — run scripts/update_selectors.py';
      } else {
        healthSelectors.style.display = 'none';
      }
      // Show restart button when proxy is not reachable
      restartProxyBtn.style.display = p.ok ? 'none' : '';
    }

    // ── File / image attachment ────────────────────────────────────────
    const attachBtn     = document.getElementById('attach-btn');
    const fileInput     = document.getElementById('file-input');
    const attachPreview = document.getElementById('attach-preview');
    const inputArea     = document.getElementById('input-area');

    // Pending attachments: { name, content (text to inject into message) }
    const pendingAttachments = [];
    const MAX_IMAGE_BYTES = 512 * 1024;   // 512 KB — base64 balloons context fast
    const MAX_TEXT_BYTES  = 200 * 1024;   // 200 KB

    function showAttachError(msg) {
      const chip = document.createElement('div');
      chip.className = 'attach-chip';
      chip.style.borderColor = 'var(--stop-bg)';
      chip.innerHTML =
        '<span class="chip-name">' + esc(msg) + '</span>' +
        '<button class="chip-remove" type="button" title="Dismiss">×</button>';
      chip.querySelector('.chip-remove').addEventListener('click', () => chip.remove());
      attachPreview.appendChild(chip);
      setTimeout(() => chip.remove(), 6000);
    }

    function addAttachment(file) {
      const isImage = file.type.startsWith('image/');
      if (isImage && file.size > MAX_IMAGE_BYTES) {
        showAttachError(file.name + ' is too large (max 512 KB for images)');
        return;
      }
      if (!isImage && file.size > MAX_TEXT_BYTES) {
        showAttachError(file.name + ' is too large (max 200 KB for text files)');
        return;
      }

      const reader = new FileReader();

      reader.onload = (ev) => {
        const result = ev.target.result;
        let content = '';
        let previewHtml = '';

        if (isImage) {
          // Data URI — show a thumbnail, include the base64 in the message
          content = '\\n\\n[Attached image: ' + file.name + ']\\n' +
                    '![' + file.name + '](' + result + ')';
          previewHtml = '<img src="' + result + '" alt="' + esc(file.name) + '">';
        } else {
          // Text / code file — include content as a fenced code block
          const ext = file.name.split('.').pop() || '';
          content = '\\n\\n[Attached file: ' + file.name + ']\\n' +
                    '\`\`\`' + ext + '\\n' + result + '\\n\`\`\`';
          previewHtml = '';
        }

        const attachment = { name: file.name, content };
        pendingAttachments.push(attachment);

        const chip = document.createElement('div');
        chip.className = 'attach-chip';
        chip.innerHTML = (previewHtml ? previewHtml : '') +
          '<span class="chip-name">' + esc(file.name) + '</span>' +
          '<button class="chip-remove" type="button" title="Remove">×</button>';
        chip.querySelector('.chip-remove').addEventListener('click', () => {
          const idx = pendingAttachments.indexOf(attachment);
          if (idx !== -1) pendingAttachments.splice(idx, 1);
          chip.remove();
        });
        attachPreview.appendChild(chip);
      };

      if (isImage) {
        reader.readAsDataURL(file);
      } else {
        reader.readAsText(file);
      }
    }

    attachBtn.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', (e) => {
      Array.from(e.target.files || []).forEach(addAttachment);
      fileInput.value = '';
    });

    // Drag and drop onto the input area
    inputArea.addEventListener('dragover', (e) => {
      e.preventDefault();
      inputArea.classList.add('drag-over');
    });
    inputArea.addEventListener('dragleave', () => {
      inputArea.classList.remove('drag-over');
    });
    inputArea.addEventListener('drop', (e) => {
      e.preventDefault();
      inputArea.classList.remove('drag-over');
      Array.from(e.dataTransfer.files || []).forEach(addAttachment);
    });

    function fillProfiles(profiles, active) {
      profileSelect.innerHTML = '';
      (profiles || ['default']).forEach(id => {
        const opt = document.createElement('option');
        opt.value = id;
        opt.textContent = id;
        if (id === active) opt.selected = true;
        profileSelect.appendChild(opt);
      });
    }

    profileSelect.addEventListener('change', () => {
      vscode.postMessage({ type: 'switchProfile', profileId: profileSelect.value });
    });
    document.getElementById('refresh-health').addEventListener('click', () => {
      vscode.postMessage({ type: 'refreshHealth' });
    });
    undoBtn.addEventListener('click', () => {
      vscode.postMessage({ type: 'undoPatch' });
      undoBtn.style.display = 'none';
    });
    restartProxyBtn.addEventListener('click', () => {
      vscode.postMessage({ type: 'restartProxy' });
    });
    messagesEl.addEventListener('scroll', () => {
      const atBottom = messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 60;
      if (!atBottom && autoScroll) {
        autoScroll = false;
        autoscrollBtn.textContent = '⤒';
        autoscrollBtn.title = 'Auto-scroll paused — click to resume';
        autoscrollBtn.style.color = 'var(--accent)';
        autoscrollBtn.style.borderColor = 'var(--accent)';
      } else if (atBottom && !autoScroll) {
        autoScroll = true;
        autoscrollBtn.textContent = '⤓';
        autoscrollBtn.title = 'Auto-scroll: ON';
        autoscrollBtn.style.color = '';
        autoscrollBtn.style.borderColor = '';
      }
    });
    autoscrollBtn.addEventListener('click', () => {
      autoScroll = true;
      messagesEl.scrollTop = messagesEl.scrollHeight;
      autoscrollBtn.textContent = '⤓';
      autoscrollBtn.title = 'Auto-scroll: ON';
      autoscrollBtn.style.color = '';
      autoscrollBtn.style.borderColor = '';
    });
    document.getElementById('export-md').addEventListener('click', () => {
      const md = transcript.map(t => {
        if (t.role === 'user') return '### You\\n\\n' + t.text;
        if (t.role === 'status') return '_' + t.text + '_';
        return '### Assistant\\n\\n' + t.text;
      }).join('\\n\\n');
      navigator.clipboard.writeText(md || '(empty chat)').then(() => {
        const btn = document.getElementById('export-md');
        const orig = btn.textContent;
        btn.textContent = 'OK';
        setTimeout(() => { btn.textContent = orig; }, 1200);
      });
    });
    document.getElementById('term-btn').addEventListener('click', () => {
      vscode.postMessage({ type: 'captureTerminal' });
    });

    // ── Minimal Markdown renderer ──────────────────────────────────────
    function esc(s) {
      return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
    }

    function renderMarkdown(raw) {
      const fences = [];
      const stashFence = (lang, code) => {
        const idx = fences.length;
        fences.push({ lang: (lang || '').trim(), code: String(code || '').replace(/\\n$/, '') });
        return '\\x00FENCE' + idx + '\\x00';
      };

      let s = String(raw || '').replace(/\\r\\n/g, '\\n');

      // 1) Complete fenced code blocks
      s = s.replace(/\`\`\`([\\w+-]*)\\n?([\\s\\S]*?)\`\`\`/g, (_, lang, code) => stashFence(lang, code));
      // 2) Unclosed fence at end (streaming) — keep as code so underscores don't italicize
      s = s.replace(/\`\`\`([\\w+-]*)\\n?([\\s\\S]*)$/g, (_, lang, code) => stashFence(lang, code));

      // 3) Inline code before emphasis
      const inlines = [];
      s = s.replace(/\`([^\\x60\\n]+)\`/g, (_, code) => {
        const idx = inlines.length;
        inlines.push(code);
        return '\\x00INL' + idx + '\\x00';
      });

      // 4) Escape HTML (outside code)
      s = esc(s);

      // Headings / hr / quotes
      s = s.replace(/^### (.+)$/gm, '<h3>$1</h3>');
      s = s.replace(/^## (.+)$/gm,  '<h2>$1</h2>');
      s = s.replace(/^# (.+)$/gm,   '<h1>$1</h1>');
      s = s.replace(/^---+$/gm, '<hr>');
      s = s.replace(/^&gt; (.+)$/gm, '<blockquote>$1</blockquote>');

      // Bold / italic — asterisks only (underscore italics break Python names like user_id)
      s = s.replace(/\\*\\*([^*]+)\\*\\*/g, '<strong>$1</strong>');
      s = s.replace(/(^|[^*])\\*([^*\\n]+)\\*(?!\\*)/g, '$1<em>$2</em>');

      // Links
      s = s.replace(/\\[([^\\]]+)\\]\\(([^)]+)\\)/g, '<a href="$2" target="_blank">$1</a>');

      // Lists
      s = s.replace(/(?:^[\\-\\*] .+\\n?)+/gm, match => {
        const items = match.trim().split('\\n').map(l => '<li>' + l.replace(/^[\\-\\*] /, '') + '</li>').join('');
        return '<ul>' + items + '</ul>';
      });
      s = s.replace(/(?:^\\d+\\. .+\\n?)+/gm, match => {
        const items = match.trim().split('\\n').map(l => '<li>' + l.replace(/^\\d+\\. /, '') + '</li>').join('');
        return '<ol>' + items + '</ol>';
      });

      // Paragraphs
      s = s.replace(/\\n{2,}/g, '</p><p>');
      s = '<p>' + s + '</p>';
      s = s.replace(/([^>])\\n([^<])/g, '$1<br>$2');

      // Restore inline code
      s = s.replace(/\\x00INL(\\d+)\\x00/g, (_, idx) => '<code>' + esc(inlines[Number(idx)]) + '</code>');

      // Restore fences
      s = s.replace(/\\x00FENCE(\\d+)\\x00/g, (_, idx) => {
        const { lang, code } = fences[Number(idx)];
        const label = lang || 'code';
        return (
          '</p><pre>' +
          '<span class="lang-label">' + esc(label) + '</span>' +
          '<button class="apply-btn" onclick="applyCode(this)">Apply</button>' +
          '<button class="copy-btn" onclick="copyCode(this)">Copy</button>' +
          '<code>' + esc(code) + '</code>' +
          '</pre><p>'
        );
      });

      // Clean empty paragraphs left around fences
      s = s.replace(/<p>\\s*<\\/p>/g, '');
      return s;
    }

    function copyCode(btn) {
      const code = btn.parentElement.querySelector('code');
      const text = code ? code.textContent || '' : '';
      navigator.clipboard.writeText(text).then(() => {
        const orig = btn.textContent;
        btn.textContent = 'Copied!';
        setTimeout(() => { btn.textContent = orig; }, 1500);
      }).catch(() => {
        btn.textContent = 'Error';
      });
    }

    function applyCode(btn) {
      const code = btn.parentElement.querySelector('code').textContent || '';
      vscode.postMessage({ type: 'applyCodeBlock', code });
      const orig = btn.textContent;
      btn.textContent = 'Applying…';
      setTimeout(() => { btn.textContent = orig; }, 1500);
    }

    // ── Append message ─────────────────────────────────────────────────
    function appendMsg(type, text) {
      // Status: replace the previous pill if it's still at the bottom
      if (type === 'status') {
        const last = messagesEl.lastElementChild;
        if (last && last.classList.contains('status')) {
          last.querySelector('.bubble').textContent = text;
          transcript[transcript.length - 1] = { role: 'status', text };
          return last;
        }
      }

      const wrapper = document.createElement('div');
      wrapper.className = 'msg ' + type;

      const bubble = document.createElement('div');
      bubble.className = 'bubble';

      if (type === 'assistant') {
        bubble.className += ' md';
        bubble.innerHTML = renderMarkdown(text);
        if (/^Error:/i.test(String(text || '').trim())) {
          const retry = document.createElement('button');
          retry.type = 'button';
          retry.className = 'retry-btn';
          retry.textContent = '↩ Retry';
          retry.addEventListener('click', () => {
            if (busy) return;
            vscode.postMessage({ type: 'retryLast' });
          });
          bubble.appendChild(retry);
        }
      } else {
        bubble.textContent = text;
      }

      wrapper.appendChild(bubble);
      messagesEl.appendChild(wrapper);
      if (autoScroll) messagesEl.scrollTop = messagesEl.scrollHeight;
      transcript.push({
        role: type === 'user' ? 'user' : type === 'status' ? 'status' : 'assistant',
        text: String(text || ''),
      });
      return wrapper;
    }

    function showPatchPreview(notes, diffs) {
      const card = document.createElement('div');
      card.className = 'patch-card';
      let html = '<strong>Proposed patch</strong>' + (notes ? '<div>' + esc(notes) + '</div>' : '');
      (diffs || []).forEach(d => {
        html += '<div style="margin-top:6px;font-size:11px;color:var(--fg-dim)">' + esc(d.path) + '</div>';
        const colored = esc(d.diff || '').split('\\n').map(line => {
          if (line.startsWith('+') && !line.startsWith('+++')) return '<span class="add">' + line + '</span>';
          if (line.startsWith('-') && !line.startsWith('---')) return '<span class="del">' + line + '</span>';
          return line;
        }).join('\\n');
        html += '<pre class="diff">' + colored + '</pre>';
      });
      html += '<div class="actions"><button class="apply" type="button">Apply</button><button class="cancel" type="button">Cancel</button></div>';
      card.innerHTML = html;
      card.querySelector('.apply').addEventListener('click', () => {
        vscode.postMessage({ type: 'patchDecision', choice: 'Apply' });
        card.remove();
      });
      card.querySelector('.cancel').addEventListener('click', () => {
        vscode.postMessage({ type: 'patchDecision', choice: 'Cancel' });
        card.remove();
      });
      messagesEl.appendChild(card);
      if (autoScroll) messagesEl.scrollTop = messagesEl.scrollHeight;
    }

    // ── Busy state ─────────────────────────────────────────────────────
    function setBusy(val) {
      busy = val;
      sendBtn.disabled = val;
      profileSelect.disabled = val;
      typingEl.classList.toggle('visible', val);
      stopBtn.classList.toggle('active', val);
      if (!val) {
        typingEl.classList.remove('streaming');
        typingLabel.textContent = 'Agent thinking…';
      }
    }

    // ── Send ───────────────────────────────────────────────────────────
    function send() {
      const typed = inputEl.value.trim();
      if ((!typed && pendingAttachments.length === 0) || busy) return;

      // /export: collect transcript and ask extension to save it as a file
      if (typed === '/export') {
        inputEl.value = '';
        inputEl.style.height = 'auto';
        const md = transcript.map(t => {
          if (t.role === 'user') return '### You\\n\\n' + t.text;
          if (t.role === 'status') return '_' + t.text + '_';
          return '### Assistant\\n\\n' + t.text;
        }).join('\\n\\n');
        vscode.postMessage({ type: 'exportChat', content: md });
        return;
      }

      // Merge typed text + attachment content blocks
      let text = typed;
      if (pendingAttachments.length > 0) {
        text += pendingAttachments.map(a => a.content).join('');
        pendingAttachments.length = 0;
        attachPreview.innerHTML = '';
      }
      text = text.trim();
      if (!text) return;

      lastUserText = text;
      // Show only the typed portion in the bubble (attachments shown as chips above)
      appendMsg('user', typed || '[file attachment]');
      typingLabel.textContent = 'Agent thinking…';
      typingEl.classList.remove('streaming');
      setBusy(true);

      if (text.startsWith('/model ')) {
        const m = text.slice(7).trim();
        if (m) modelBadge.textContent = m;
      }

      vscode.postMessage({ type: 'userMessage', text });
      inputEl.value = '';
      inputEl.style.height = 'auto';
    }

    sendBtn.addEventListener('click', send);

    stopBtn.addEventListener('click', () => {
      vscode.postMessage({ type: 'stopAgent' });
    });

    inputEl.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        send();
      }
    });

    // Auto-resize textarea
    inputEl.addEventListener('input', () => {
      inputEl.style.height = 'auto';
      inputEl.style.height = Math.min(inputEl.scrollHeight, 140) + 'px';
    });

    // ── Receive messages from extension ───────────────────────────────
    window.addEventListener('message', e => {
      const m = e.data;
      if (m.type === 'init') {
        if (m.model) modelBadge.textContent = m.model;
        if (m.version && extVersionEl) extVersionEl.textContent = 'v' + m.version;
        fillProfiles(m.profiles, m.activeProfile);
        setHealth(m.health);
        fillQuickActions(m.quickActions);
        if (m.contextUsage) setContextUsage(m.contextUsage.used, m.contextUsage.budget);
        messagesEl.innerHTML = '';
        transcript.length = 0;
        (m.history || []).forEach(h => appendMsg(h.role === 'user' ? 'user' : h.role === 'status' ? 'status' : 'assistant', h.text));
        return;
      }
      if (m.type === 'contextUsage') {
        setContextUsage(m.used, m.budget);
        return;
      }
      if (m.type === 'fillInput') {
        inputEl.value = m.text || '';
        inputEl.focus();
        inputEl.dispatchEvent(new Event('input'));
        return;
      }
      if (m.type === 'patchPreview') {
        showPatchPreview(m.notes, m.diffs);
        return;
      }
      if (m.type === 'health') {
        setHealth(m.health);
        return;
      }
      if (m.type === 'activeProfile' && m.profileId) {
        profileSelect.value = m.profileId;
        return;
      }
      if (m.type === 'clear') {
        messagesEl.innerHTML = '';
        transcript.length = 0;
        undoBtn.style.display = 'none';
        return;
      }
      if (m.type === 'patchUndoAvailable') {
        undoBtn.style.display = '';
        return;
      }
      if (m.type === 'userEcho') {
        appendMsg('user', m.text || '');
        typingLabel.textContent = 'Agent thinking…';
        typingEl.classList.remove('streaming');
        setBusy(true);
        return;
      }
      if (m.type === 'streamEnd') {
        // Keep streamEl so a following assistant message can finalise that bubble in place.
        // Clearing it caused a second bubble / stuck Agent thinking indicator.
        if (streamCursor) { streamCursor.remove(); streamCursor = null; }
        typingEl.classList.remove('streaming');
        if (busy) typingLabel.textContent = 'Finishing…';
        return;
      }
      if (m.type === 'streamChunk') {
        if (!streamEl) {
          streamEl = appendMsg('assistant', '');
          streamText = '';
          typingEl.classList.add('streaming');
          typingLabel.textContent = 'Claude streaming…';
        }
        streamText += m.delta || '';
        const bubble = streamEl.querySelector('.bubble');
        bubble.innerHTML = renderMarkdown(streamText);
        // Keep blinking cursor at the very end of streamed content
        streamCursor = document.createElement('span');
        streamCursor.className = 'cursor-blink';
        bubble.appendChild(streamCursor);
        if (autoScroll) messagesEl.scrollTop = messagesEl.scrollHeight;
        return;
      }
      if (m.type === 'assistant') {
        if (streamCursor) { streamCursor.remove(); streamCursor = null; }
        if (streamEl) {
          streamEl.querySelector('.bubble').innerHTML = renderMarkdown(m.text);
          streamEl = null;
          streamText = '';
        } else {
          appendMsg('assistant', m.text);
        }
        setBusy(false);
      } else if (m.type === 'status') {
        appendMsg('status', m.text);
        if (m.text === 'Stopped by user.') {
          setBusy(false);
        } else if (busy) {
          // Mirror current step in the typing indicator so users see progress
          const label = m.text.length > 50 ? m.text.slice(0, 47) + '\\u2026' : m.text;
          typingLabel.textContent = label;
        }
      } else if (m.type === 'done') {
        if (streamCursor) { streamCursor.remove(); streamCursor = null; }
        streamEl = null;
        setBusy(false);
      }
    });

    vscode.postMessage({ type: 'ready' });
  </script>
</body>
</html>`;
}

