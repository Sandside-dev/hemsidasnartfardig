/*!
 * Chattfönstret som bäddas in på kundens webbplats.
 *
 * Läggs in med en enda rad, där "kund" är kundens id:
 *   <script src="https://ADRESSEN-TILL-CHATTSERVERN/widget.js?kund=KUNDENS-ID" defer></script>
 *
 * Fönstret ritas i en egen avskild del av sidan (Shadow DOM), så att webbplatsens
 * utseende och chattens utseende inte påverkar varandra. Inga cookies används.
 * Samtalet sparas bara i webbläsarfliken och försvinner när fliken stängs.
 */
(() => {
  "use strict";
  if (window.__chattWidgetLoaded) return;
  window.__chattWidgetLoaded = true;

  const script = document.currentScript || document.querySelector('script[src*="/widget.js"]');
  let api = "";
  let customer = "";
  try {
    const src = new URL(script.src, location.href);
    api = script.dataset.api || src.origin;
    customer = (script.dataset.kund || src.searchParams.get("kund") || "").toLowerCase();
  } catch {
    return;
  }
  if (!/^[a-z0-9][a-z0-9-]{1,30}$/.test(customer)) {
    console.warn("Chatten: kundens id saknas. Lägg till ?kund=... i adressen till widget.js.");
    return;
  }
  api = api.replace(/\/+$/, "") + "/api/k/" + customer;

  const STORAGE_KEY = "chatt-samtal-v1-" + customer;
  const REQUEST_TIMEOUT_MS = 60000;

  /** @type {{role: "user"|"assistant", content: string, api: boolean}[]} */
  let messages = [];
  let isOpen = false;
  let busy = false;
  let settings = null;

  function load() {
    try {
      const saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY) || "null");
      if (saved && Array.isArray(saved.messages)) {
        messages = saved.messages.filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string");
        isOpen = Boolean(saved.open);
      }
    } catch {
      /* Utan lagring fungerar chatten ändå, men samtalet följer inte med mellan sidor. */
    }
  }

  function save() {
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ messages, open: isOpen }));
    } catch {
      /* se ovan */
    }
  }

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs || {})) {
      if (value === false || value == null) continue;
      if (key === "class") node.className = value;
      else if (key === "text") node.textContent = value;
      else node.setAttribute(key, value === true ? "" : value);
    }
    for (const child of children || []) node.append(child);
    return node;
  }

  const ICONS = {
    chat: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8.5 8.5 0 0 1-12.3 7.6L3 21l1.5-5.2A8.5 8.5 0 1 1 21 12Z"/></svg>',
    close: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>',
    send: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>',
    reset: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/></svg>',
  };

  function icon(name) {
    const span = document.createElement("span");
    span.className = "icon";
    span.innerHTML = ICONS[name];
    return span;
  }

  /** Kortare visningstext för en länk: "sandside.se/kontakt". */
  function linkLabel(url) {
    try {
      const u = new URL(url);
      const label = (u.host.replace(/^www\./, "") + u.pathname).replace(/\/+$/, "");
      return label.length > 36 ? label.slice(0, 35) + "…" : label;
    } catch {
      return url;
    }
  }

  /** Gör text med länkar, e-postadresser, telefonnummer och **fetstil** till säkra element. */
  function inline(text) {
    const fragment = document.createDocumentFragment();
    const pattern = /(https?:\/\/[^\s<>"']+)|([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})|((?:\+46|0)\d{1,3}[ -]?\d{2,3}(?:[ -]?\d{2,3}){1,3})|\*\*([^*\n]+)\*\*/g;
    let last = 0;
    let m;
    while ((m = pattern.exec(text)) !== null) {
      if (m.index > last) fragment.append(text.slice(last, m.index));
      if (m[1]) {
        // Skiljetecken direkt efter en adress hör till meningen, inte till adressen.
        const trailing = (/[.,;:!?)\]]+$/.exec(m[1]) || [""])[0];
        const url = m[1].slice(0, m[1].length - trailing.length);
        fragment.append(el("a", { href: url, target: "_blank", rel: "noopener noreferrer", text: linkLabel(url) }));
        if (trailing) fragment.append(trailing);
      } else if (m[2]) {
        fragment.append(el("a", { href: "mailto:" + m[2], text: m[2] }));
      } else if (m[3]) {
        fragment.append(el("a", { href: "tel:" + m[3].replace(/[^\d+]/g, ""), text: m[3] }));
      } else {
        fragment.append(el("strong", { text: m[4] }));
      }
      last = pattern.lastIndex;
    }
    if (last < text.length) fragment.append(text.slice(last));
    return fragment;
  }

  /** Stycken och punktlistor. All text sätts som text, aldrig som HTML. */
  function renderText(text) {
    const fragment = document.createDocumentFragment();
    let list = null;
    let paragraph = null;
    for (const raw of text.split("\n")) {
      const line = raw.trim();
      const bullet = /^(?:[-•*]|\d+[.)])\s+(.*)$/.exec(line);
      if (bullet) {
        paragraph = null;
        if (!list) fragment.append((list = el("ul")));
        list.append(el("li", {}, [inline(bullet[1])]));
      } else if (!line) {
        list = null;
        paragraph = null;
      } else {
        list = null;
        if (paragraph) paragraph.append(el("br"), inline(line));
        else fragment.append((paragraph = el("p", {}, [inline(line)])));
      }
    }
    return fragment;
  }

  const CSS = `
    :host { all: initial; font-family: inherit; }
    * { box-sizing: border-box; }
    .root {
      --primary: #242C3F; --primary-text: #fff; --accent: #35972C; --accent-text: #fff;
      --text: #1f2430; --muted: #5d6472; --surface: #fff; --bubble: #f1f3f6; --border: #dfe3ea;
      font-family: inherit; font-size: 16px; line-height: 1.45; color: var(--text);
      position: fixed; right: 20px; bottom: 20px; z-index: 99990;
    }
    button { font: inherit; color: inherit; cursor: pointer; border: 0; background: none; padding: 0; }
    button:focus-visible, a:focus-visible, textarea:focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; }
    .icon { display: inline-flex; }

    .launcher {
      display: inline-flex; align-items: center; gap: 10px; min-height: 52px; padding: 0 20px 0 16px;
      background: var(--accent); color: var(--accent-text); border-radius: 999px; font-weight: 700;
      box-shadow: 0 6px 20px rgba(20, 28, 45, .28); transition: transform .15s ease;
    }
    .launcher:hover { transform: translateY(-2px); }

    .panel {
      position: absolute; right: 0; bottom: 0; width: 384px; max-width: calc(100vw - 24px);
      height: min(620px, calc(100vh - 40px)); height: min(620px, calc(100dvh - 40px));
      display: flex; flex-direction: column; background: var(--surface); border-radius: 16px; overflow: hidden;
      box-shadow: 0 16px 48px rgba(20, 28, 45, .32); border: 1px solid var(--border);
    }
    [hidden] { display: none !important; }

    .header { display: flex; align-items: center; gap: 8px; padding: 14px 12px 14px 18px; background: var(--primary); color: var(--primary-text); }
    .title { flex: 1; min-width: 0; }
    .title strong { display: block; font-size: 16px; line-height: 1.25; }
    .title span { display: block; font-size: 13px; opacity: .85; }
    .header button { width: 40px; height: 40px; border-radius: 10px; display: inline-flex; align-items: center; justify-content: center; }
    .header button:hover { background: rgba(255, 255, 255, .14); }
    .header button:focus-visible { outline-color: #fff; }

    .log { flex: 1; overflow-y: auto; padding: 16px; display: flex; flex-direction: column; gap: 10px; overscroll-behavior: contain; }
    .msg { max-width: 88%; padding: 10px 14px; border-radius: 16px; overflow-wrap: anywhere; }
    .msg p { margin: 0; }
    .msg p + p, .msg p + ul, .msg ul + p { margin-top: 8px; }
    .msg ul { margin: 0; padding-left: 20px; }
    .msg li + li { margin-top: 4px; }
    .msg a { color: inherit; text-decoration: underline; text-underline-offset: 2px; font-weight: 600; }
    .assistant { align-self: flex-start; background: var(--bubble); border-bottom-left-radius: 4px; }
    .user { align-self: flex-end; background: var(--primary); color: var(--primary-text); border-bottom-right-radius: 4px; white-space: pre-wrap; }
    .error { align-self: flex-start; background: #fdecea; color: #8a1c13; border-bottom-left-radius: 4px; }

    .typing { display: inline-flex; gap: 5px; padding: 14px; }
    .typing i { width: 7px; height: 7px; border-radius: 50%; background: var(--muted); animation: blink 1.2s infinite ease-in-out; }
    .typing i:nth-child(2) { animation-delay: .15s; }
    .typing i:nth-child(3) { animation-delay: .3s; }
    @keyframes blink { 0%, 80%, 100% { opacity: .25; } 40% { opacity: 1; } }

    .suggestions { display: flex; flex-wrap: wrap; gap: 8px; padding: 0 16px 12px; }
    .suggestions button { padding: 8px 14px; border: 1px solid var(--border); border-radius: 999px; font-size: 14px; background: var(--surface); text-align: left; }
    .suggestions button:hover { border-color: var(--accent); }

    form { display: flex; align-items: flex-end; gap: 8px; padding: 12px; border-top: 1px solid var(--border); }
    textarea {
      flex: 1; resize: none; min-height: 44px; max-height: 120px; padding: 10px 12px; font: inherit; font-size: 16px; line-height: 1.4;
      color: var(--text); background: var(--surface); border: 1px solid var(--border); border-radius: 12px;
    }
    textarea::placeholder { color: var(--muted); }
    .send { width: 44px; height: 44px; flex: none; border-radius: 12px; background: var(--accent); color: var(--accent-text); display: inline-flex; align-items: center; justify-content: center; }
    .send:disabled { opacity: .45; cursor: default; }

    .note { margin: 0; padding: 0 14px 12px; font-size: 12px; line-height: 1.4; color: var(--muted); }
    .note a { color: inherit; }
    .sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }

    @media (max-width: 520px) {
      .root { right: 12px; bottom: 12px; }
      .panel { position: fixed; inset: 0; width: 100%; max-width: none; height: 100%; border-radius: 0; border: 0; }
      .header { padding-top: max(14px, env(safe-area-inset-top)); }
      form { padding-bottom: max(12px, env(safe-area-inset-bottom)); }
    }
    @media (prefers-reduced-motion: reduce) {
      .launcher { transition: none; }
      .typing i { animation: none; opacity: .6; }
    }
  `;

  function build() {
    const host = el("div", { id: "chatt-widget" });
    const shadow = host.attachShadow({ mode: "open" });
    const root = el("div", { class: "root" });
    const c = settings.colors || {};
    if (c.primary) root.style.setProperty("--primary", c.primary);
    if (c.primaryText) root.style.setProperty("--primary-text", c.primaryText);
    if (c.accent) root.style.setProperty("--accent", c.accent);
    if (c.accentText) root.style.setProperty("--accent-text", c.accentText);

    const launcher = el("button", { class: "launcher", type: "button", "aria-haspopup": "dialog", "aria-expanded": "false" }, [
      icon("chat"),
      el("span", { text: "Fråga oss" }),
    ]);

    const resetButton = el("button", { type: "button", "aria-label": "Börja om samtalet", title: "Börja om" }, [icon("reset")]);
    const closeButton = el("button", { type: "button", "aria-label": "Stäng chatten", title: "Stäng" }, [icon("close")]);
    const header = el("div", { class: "header" }, [
      el("div", { class: "title" }, [el("strong", { text: settings.name }), el("span", { text: "AI-assistent" })]),
      resetButton,
      closeButton,
    ]);

    const log = el("div", { class: "log", role: "log", "aria-live": "polite", "aria-label": "Samtal" });
    const suggestions = el("div", { class: "suggestions" });
    const textarea = el("textarea", {
      rows: "1",
      placeholder: "Skriv din fråga …",
      "aria-label": "Skriv din fråga",
      maxlength: String(settings.maxMessageChars || 600),
      enterkeyhint: "send",
    });
    const send = el("button", { class: "send", type: "submit", "aria-label": "Skicka" }, [icon("send")]);
    const form = el("form", {}, [textarea, send]);
    const note = el("p", { class: "note" }, [
      settings.disclaimer + " ",
      el("a", { href: settings.privacyUrl, target: "_blank", rel: "noopener noreferrer", text: "Integritetspolicy" }),
    ]);
    const panel = el("div", { class: "panel", role: "dialog", "aria-label": "Chatt med " + settings.name + "s AI-assistent", hidden: true }, [
      header,
      log,
      suggestions,
      form,
      note,
    ]);

    root.append(launcher, panel);
    shadow.append(el("style", { text: CSS }), root);
    document.body.append(host);

    function bubble(role, content) {
      const node = el("div", { class: "msg " + role });
      if (role === "user") node.textContent = content;
      else node.append(renderText(content));
      log.append(node);
      return node;
    }

    function scrollToEnd() {
      log.scrollTop = log.scrollHeight;
    }

    function render() {
      log.replaceChildren();
      bubble("assistant", settings.greeting);
      for (const m of messages) bubble(m.role, m.content);
      suggestions.replaceChildren();
      if (!messages.length) {
        for (const text of settings.suggestions || []) {
          const button = el("button", { type: "button", text });
          button.addEventListener("click", () => submit(text));
          suggestions.append(button);
        }
      }
      suggestions.hidden = messages.length > 0;
      scrollToEnd();
    }

    function setOpen(open, focus) {
      isOpen = open;
      panel.hidden = !open;
      launcher.hidden = open;
      launcher.setAttribute("aria-expanded", String(open));
      save();
      if (open) {
        scrollToEnd();
        if (focus) textarea.focus();
      } else if (focus) {
        launcher.focus();
      }
    }

    function autosize() {
      textarea.style.height = "auto";
      textarea.style.height = Math.min(textarea.scrollHeight + 2, 120) + "px";
    }

    function setBusy(value) {
      busy = value;
      send.disabled = value;
      for (const button of suggestions.querySelectorAll("button")) button.disabled = value;
    }

    /** Det som skickas till servern: bara riktiga frågor och svar, inom gränsen för samtalets längd. */
    function historyForApi(question) {
      const history = messages.filter((m) => m.api).map((m) => ({ role: m.role, content: m.content }));
      history.push({ role: "user", content: question });
      const max = settings.maxHistory || 16;
      while (history.length > max) history.splice(0, 2);
      return history;
    }

    async function submit(text) {
      const question = (text || "").trim();
      if (!question || busy) return;
      setBusy(true);
      suggestions.hidden = true;
      textarea.value = "";
      autosize();
      bubble("user", question);
      const typing = el("div", { class: "msg assistant typing" }, [el("i"), el("i"), el("i"), el("span", { class: "sr", text: "Assistenten skriver" })]);
      log.append(typing);
      scrollToEnd();

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
      try {
        const response = await fetch(api + "/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ messages: historyForApi(question) }),
          signal: controller.signal,
        });
        const data = await response.json().catch(() => null);
        typing.remove();
        if (data && typeof data.reply === "string") {
          // Standardsvar (till exempel när något stoppats) visas men skickas inte med i nästa fråga.
          const real = response.ok && data.kind === "answer";
          messages.push({ role: "user", content: question, api: real }, { role: "assistant", content: data.reply, api: real });
          save();
          bubble("assistant", data.reply);
        } else {
          throw new Error((data && data.error) || "Inget svar");
        }
      } catch (error) {
        typing.remove();
        const known = error && typeof error.message === "string" && /för långt|för lång/i.test(error.message);
        const node = el("div", { class: "msg error", role: "alert" });
        node.textContent = known ? error.message : "Det gick inte att skicka din fråga. Kontrollera uppkopplingen och försök igen.";
        log.append(node);
        // Lägg tillbaka frågan så att den går att skicka igen.
        log.querySelectorAll(".msg.user").forEach((n, i, all) => i === all.length - 1 && n.remove());
        textarea.value = question;
        autosize();
      } finally {
        clearTimeout(timer);
        setBusy(false);
        scrollToEnd();
        if (isOpen) textarea.focus();
      }
    }

    launcher.addEventListener("click", () => setOpen(true, true));
    closeButton.addEventListener("click", () => setOpen(false, true));
    resetButton.addEventListener("click", () => {
      if (busy) return;
      messages = [];
      save();
      render();
      textarea.focus();
    });
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      submit(textarea.value);
    });
    textarea.addEventListener("input", autosize);
    textarea.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        submit(textarea.value);
      }
    });
    panel.addEventListener("keydown", (event) => {
      if (event.key === "Escape") setOpen(false, true);
    });

    render();
    setOpen(isOpen, false);
  }

  async function start() {
    try {
      const response = await fetch(api + "/status");
      if (!response.ok) return;
      settings = await response.json();
    } catch {
      return; // Går servern inte att nå visas ingen chatt alls.
    }
    if (!settings || !settings.on) return;
    load();
    build();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start, { once: true });
  else start();
})();
