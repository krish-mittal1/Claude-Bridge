import * as vscode from "vscode";
import { AgentController, UiMessage } from "./agent/controller";
import { initClaudeProfile } from "./agent/claude";

let panel: vscode.WebviewPanel | undefined;
let controller: AgentController | undefined;

function getWebviewHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';" />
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
      content: "Send a message to get started. Use /model, /status, /reset, or /stop.";
      color: var(--fg-dim);
      font-style: italic;
      font-size: 12px;
      text-align: center;
      margin-top: 40px;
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
    }
    .md pre {
      position: relative;
      background: var(--code-bg);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      margin: 10px 0;
      overflow: hidden;
    }
    .md pre .lang-label {
      position: absolute;
      top: 6px;
      left: 10px;
      font-size: 10px;
      font-family: var(--font-mono);
      color: var(--fg-dim);
      text-transform: uppercase;
      letter-spacing: 0.05em;
      pointer-events: none;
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
    }
    .md pre:hover .copy-btn { opacity: 1; }
    .md pre .copy-btn:hover { background: var(--accent); color: var(--btn-fg); }
    .md pre code {
      display: block;
      padding: 28px 12px 12px;
      overflow-x: auto;
      background: none;
      border: none;
      border-radius: 0;
      color: var(--fg);
      font-size: 0.87em;
      line-height: 1.5;
      white-space: pre;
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
    }
    #typing.visible { display: flex; }
    .dot {
      width: 6px; height: 6px;
      background: var(--fg-dim);
      border-radius: 50%;
      animation: bounce 1.2s ease-in-out infinite;
    }
    .dot:nth-child(2) { animation-delay: 0.2s; }
    .dot:nth-child(3) { animation-delay: 0.4s; }
    @keyframes bounce {
      0%, 80%, 100% { transform: translateY(0); opacity: 0.4; }
      40% { transform: translateY(-4px); opacity: 1; }
    }

    /* ── Input area ──────────────────────────────────────────────── */
    #input-area {
      border-top: 1px solid var(--border);
      background: var(--surface);
      padding: 10px 12px;
      flex-shrink: 0;
    }
    #input-row {
      display: flex;
      gap: 8px;
      align-items: flex-end;
    }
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
      opacity: 0;
      pointer-events: none;
      transition: opacity 0.15s, background 0.15s;
    }
    #stop-btn.active {
      opacity: 1;
      pointer-events: auto;
    }
    #stop-btn:hover { background: var(--stop-bg); color: #1e1e2e; }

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
      <span class="title">Claude Bridge</span>
      <span class="model-badge" id="model-badge">llama3.2</span>
    </div>

    <div id="messages"></div>

    <div id="typing">
      <div class="dot"></div>
      <div class="dot"></div>
      <div class="dot"></div>
      <span>Agent working…</span>
    </div>

    <div id="input-area">
      <div id="input-row">
        <textarea id="input" rows="1" placeholder="Message… (Shift+Enter for newline)"></textarea>
        <div class="btn-group">
          <button id="send-btn">Send</button>
          <button id="stop-btn" title="Stop the current agent loop">Stop</button>
        </div>
      </div>
      <div id="hint">⌘/Ctrl+Enter to send &nbsp;·&nbsp; /model &lt;name&gt; &nbsp;·&nbsp; /status &nbsp;·&nbsp; /reset &nbsp;·&nbsp; /stop</div>
    </div>
  </div>

  <script>
    const vscode = acquireVsCodeApi();
    const messagesEl = document.getElementById('messages');
    const inputEl    = document.getElementById('input');
    const sendBtn    = document.getElementById('send-btn');
    const stopBtn    = document.getElementById('stop-btn');
    const typingEl   = document.getElementById('typing');
    const modelBadge = document.getElementById('model-badge');

    let busy = false;

    // ── Minimal Markdown renderer ──────────────────────────────────────
    function esc(s) {
      return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
    }

    function renderMarkdown(raw) {
      // Protect code blocks first
      const codeBlocks = [];
      let s = raw.replace(/\`\`\`(\\w*)?\\n?([\\s\\S]*?)\`\`\`/g, (_, lang, code) => {
        const idx = codeBlocks.length;
        codeBlocks.push({ lang: (lang || '').trim(), code: code.replace(/\\n$/, '') });
        return '\\x00CODE' + idx + '\\x00';
      });

      // Escape HTML (outside code blocks)
      s = s.replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));

      // Headings
      s = s.replace(/^### (.+)$/gm, '<h3>$1</h3>');
      s = s.replace(/^## (.+)$/gm,  '<h2>$1</h2>');
      s = s.replace(/^# (.+)$/gm,   '<h1>$1</h1>');

      // Horizontal rule
      s = s.replace(/^---+$/gm, '<hr>');

      // Blockquote
      s = s.replace(/^&gt; (.+)$/gm, '<blockquote>$1</blockquote>');

      // Bold / italic
      s = s.replace(/\\*\\*([^*]+)\\*\\*/g, '<strong>$1</strong>');
      s = s.replace(/\\*([^*]+)\\*/g, '<em>$1</em>');
      s = s.replace(/__([^_]+)__/g,   '<strong>$1</strong>');
      s = s.replace(/_([^_]+)_/g,     '<em>$1</em>');

      // Inline code
      s = s.replace(/\`([^\`]+)\`/g, '<code>$1</code>');

      // Links
      s = s.replace(/\\[([^\\]]+)\\]\\(([^)]+)\\)/g, '<a href="$2" target="_blank">$1</a>');

      // Unordered lists
      s = s.replace(/(?:^[\\-\\*] .+$\\n?)+/gm, match => {
        const items = match.trim().split('\\n').map(l => '<li>' + l.replace(/^[\\-\\*] /, '') + '</li>').join('');
        return '<ul>' + items + '</ul>';
      });

      // Ordered lists
      s = s.replace(/(?:^\\d+\\. .+$\\n?)+/gm, match => {
        const items = match.trim().split('\\n').map(l => '<li>' + l.replace(/^\\d+\\. /, '') + '</li>').join('');
        return '<ol>' + items + '</ol>';
      });

      // Paragraphs — double newlines become paragraph breaks
      s = s.replace(/\\n{2,}/g, '</p><p>');
      s = '<p>' + s + '</p>';

      // Single newlines inside paragraphs → <br>
      s = s.replace(/([^>])\\n([^<])/g, '$1<br>$2');

      // Restore code blocks
      s = s.replace(/\\x00CODE(\\d+)\\x00/g, (_, idx) => {
        const { lang, code } = codeBlocks[Number(idx)];
        return (
          '<pre>' +
          '<span class="lang-label">' + esc(lang) + '</span>' +
          '<button class="copy-btn" onclick="copyCode(this)">Copy</button>' +
          '<code>' + esc(code) + '</code>' +
          '</pre>'
        );
      });

      return s;
    }

    function copyCode(btn) {
      const code = btn.nextElementSibling.textContent || '';
      navigator.clipboard.writeText(code).then(() => {
        const orig = btn.textContent;
        btn.textContent = 'Copied!';
        setTimeout(() => { btn.textContent = orig; }, 1500);
      }).catch(() => {
        btn.textContent = 'Error';
      });
    }

    // ── Append message ─────────────────────────────────────────────────
    function appendMsg(type, text) {
      const wrapper = document.createElement('div');
      wrapper.className = 'msg ' + type;

      const bubble = document.createElement('div');
      bubble.className = 'bubble';

      if (type === 'assistant') {
        bubble.className += ' md';
        bubble.innerHTML = renderMarkdown(text);
      } else {
        bubble.textContent = (type === 'user' ? text : text);
      }

      wrapper.appendChild(bubble);
      messagesEl.appendChild(wrapper);
      messagesEl.scrollTop = messagesEl.scrollHeight;
      return wrapper;
    }

    // ── Busy state ─────────────────────────────────────────────────────
    function setBusy(val) {
      busy = val;
      sendBtn.disabled = val;
      typingEl.classList.toggle('visible', val);
      stopBtn.classList.toggle('active', val);
    }

    // ── Send ───────────────────────────────────────────────────────────
    function send() {
      const text = inputEl.value.trim();
      if (!text || busy) return;
      appendMsg('user', text);
      setBusy(true);

      // Update model badge if /model command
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
      if (m.type === 'assistant') {
        appendMsg('assistant', m.text);
        setBusy(false);
      } else if (m.type === 'status') {
        appendMsg('status', m.text);
        if (m.text === 'Stopped by user.') setBusy(false);
      } else if (m.type === 'done') {
        setBusy(false);
      }
    });
  </script>
</body>
</html>`;
}

export function activate(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    vscode.commands.registerCommand("claudeBridge.openChat", () => {
      if (panel) {
        panel.reveal();
        return;
      }
      panel = vscode.window.createWebviewPanel(
        "claudeBridgeChat",
        "Claude Bridge",
        vscode.ViewColumn.Beside,
        { enableScripts: true, retainContextWhenHidden: true }
      );
      panel.webview.html = getWebviewHtml();

      const postUi = (msg: UiMessage) => {
        if (msg.type === "assistant") {
          panel?.webview.postMessage({ type: "assistant", text: msg.text });
          // Signal done so the UI can re-enable the send button
          panel?.webview.postMessage({ type: "done" });
        } else {
          panel?.webview.postMessage({ type: "status", text: msg.text });
        }
      };

      controller = new AgentController(postUi);

      panel.webview.onDidReceiveMessage(async (msg) => {
        if (!controller) return;
        if (msg?.type === "userMessage") {
          try {
            await controller.handleUserMessage(String(msg.text || ""));
          } catch (e) {
            panel?.webview.postMessage({ type: "assistant", text: `Error: ${e}` });
            panel?.webview.postMessage({ type: "done" });
          }
        } else if (msg?.type === "stopAgent") {
          controller.stop();
        }
      });

      panel.onDidDispose(() => {
        panel = undefined;
        controller = undefined;
      });
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("claudeBridge.addClaudeAccount", async () => {
      const id = await vscode.window.showInputBox({
        prompt: "Profile id (e.g. work, personal)",
        value: "personal",
      });
      if (!id?.trim()) return;
      await initClaudeProfile(id.trim());
      const cfg = vscode.workspace.getConfiguration("claudeBridge");
      const profiles = cfg.get<string[]>("claudeProfiles", ["default"]);
      if (!profiles.includes(id.trim())) {
        await cfg.update(
          "claudeProfiles",
          [...profiles, id.trim()],
          vscode.ConfigurationTarget.Global
        );
      }
      vscode.window.showInformationMessage(
        `Profile ${id} initialized. Log in in the Playwright browser window.`
      );
    })
  );
}

export function deactivate(): void {}
