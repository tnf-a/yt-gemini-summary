// ==UserScript==
// @name         YouTube → Gemini: Zusammenfassen & einordnen
// @namespace    https://github.com/tnf-a/yt-gemini-summary
// @version      2.0.0
// @description  Button an jedem YouTube-Video: Link an Gemini schicken, kurz einordnen und zusammenfassen lassen.
// @match        https://www.youtube.com/*
// @match        https://gemini.google.com/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_deleteValue
// @grant        GM_listValues
// @grant        GM_openInTab
// @run-at       document-start
// @noframes
// ==/UserScript==

(function () {
  'use strict';

  // ───────────────────────────── Prompt (hier anpassen) ─────────────────────────────

  const PROMPT = `Werte dieses YouTube-Video (Link unten) für mich aus, damit ich es mir nicht ansehen muss. Deine gesamte Antwort soll höchstens etwa 3 Minuten Lesezeit haben (rund 600 Wörter). Halte dich an diese Reihenfolge:

1. **Auf einen Blick** – ein einziger Absatz: Worum geht es, und was ist das Fazit des Videos? Passt der Titel zum Inhalt oder ist er Clickbait – und wie lautet die ehrliche Antwort auf das, was der Titel anreißt? Welche Schlüsse kann man aus dem Video ziehen?

2. **Einordnung** – Wer spricht bzw. wer steht hinter dem Kanal (Hintergrund, Fachkompetenz)? Welche Eigeninteressen gibt es (Sponsoring, eigene Produkte, Affiliate-Links, politische Richtung)? Kritische Beurteilung: Welche Aussagen sind belegt, welche nur behauptet, was ist einseitig dargestellt oder fehlt?

3. **Ausführliche Zusammenfassung** – gegliedert nach den Themenabschnitten des Videos mit Zwischenüberschriften. Argumente, Zahlen und Beispiele konkret wiedergeben, nicht nur „es wird erklärt, dass …“.

Falls du auf das Video nicht zugreifen kannst, sag das ausdrücklich, statt Inhalte zu erraten. Antworte auf Deutsch.`;

  const GEMINI_URL = 'https://gemini.google.com/app';
  const JOB_PREFIX = 'ytgs_job_';
  const JOB_MAX_AGE_MS = 10 * 60 * 1000;

  // ───────────────────────────── Reine Hilfsfunktionen ─────────────────────────────

  function buildPrompt({ videoId, title }) {
    const head = [];
    if (title) head.push(`Titel: ${title}`);
    head.push(`Link: https://www.youtube.com/watch?v=${videoId}`);
    return `${PROMPT}\n\n${head.join('\n')}`;
  }

  function videoIdFromHref(href, base = 'https://www.youtube.com') {
    try {
      const u = new URL(href, base);
      if (u.pathname !== '/watch') return null;
      return u.searchParams.get('v');
    } catch (_) { return null; }
  }

  function clean(s) {
    return (s || '').replace(/\u200b/g, '').replace(/\s+/g, ' ').trim();
  }

  if (typeof window === 'undefined') {
    module.exports = { buildPrompt, videoIdFromHref, clean };
    return;
  }

  // ───────────────────────────── Allgemein (Browser) ─────────────────────────────

  const sleep = ms => new Promise(r => setTimeout(r, ms));

  function onReady(fn) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn, { once: true });
    else fn();
  }

  async function waitFor(fn, timeoutMs = 15000, stepMs = 250) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      const v = fn();
      if (v) return v;
      await sleep(stepMs);
    }
    return null;
  }

  function el(tag, props = {}, children = []) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'class') e.className = v;
      else if (k === 'text') e.textContent = v;
      else e.setAttribute(k, v);
    }
    for (const c of children) e.append(c);
    return e;
  }

  if (location.hostname === 'gemini.google.com') geminiMain();
  else youtubeMain();

  // ───────────────────────────── YouTube ─────────────────────────────

  function youtubeMain() {
    function cleanupOldJobs() {
      for (const k of GM_listValues()) {
        if (!k.startsWith(JOB_PREFIX)) continue;
        const j = GM_getValue(k);
        if (!j || Date.now() - j.created > JOB_MAX_AGE_MS) GM_deleteValue(k);
      }
    }

    function sendToGemini(videoId, title, ui) {
      try {
        cleanupOldJobs();
        const key = JOB_PREFIX + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
        GM_setValue(key, { created: Date.now(), prompt: buildPrompt({ videoId, title }) });
        GM_openInTab(`${GEMINI_URL}#ytgs=${key}`, { active: false, insert: true, setParent: true });
        ui.set('done');
        toast(`Gemini-Tab geöffnet: „${title || videoId}“`);
      } catch (e) {
        console.error('[yt-gemini]', e);
        ui.set('error');
        toast(`Fehler: ${e?.message || e}`);
      }
    }

    // ---------- Titel aus der Seite ----------

    function currentVideoId() {
      return location.pathname === '/watch' ? new URLSearchParams(location.search).get('v') : null;
    }

    function currentTitle() {
      const h1 = document.querySelector('ytd-watch-metadata h1, #title h1');
      return clean(h1?.textContent) || clean(document.title.replace(/^\(\d+\)\s*/, '').replace(/\s*-\s*YouTube$/, ''));
    }

    const ITEM_SEL = [
      'yt-lockup-view-model', 'ytd-rich-item-renderer', 'ytd-rich-grid-media', 'ytd-compact-video-renderer',
      'ytd-video-renderer', 'ytd-grid-video-renderer', 'ytd-playlist-video-renderer',
      'ytd-playlist-panel-video-renderer', 'ytd-reel-item-renderer',
    ].join(',');

    function thumbnailTitle(a) {
      const item = a.closest(ITEM_SEL);
      if (item) {
        const t = item.querySelector('#video-title, h3 [title], h3, [class*="lockup-metadata"] [class*="title"]');
        const s = clean(t?.getAttribute('title') || t?.textContent);
        if (s) return s;
      }
      return clean(a.getAttribute('title') || a.getAttribute('aria-label'));
    }

    // ---------- Oberfläche ----------

    const CSS = `
      .ytgs-btn { all: unset; box-sizing: border-box; cursor: pointer; display: inline-flex;
        align-items: center; justify-content: center; gap: 6px;
        font: 500 14px/1 Roboto, Arial, sans-serif; color: #fff !important;
        background: linear-gradient(135deg, #4285f4, #9b72cb 60%, #d96570) !important; }
      .ytgs-btn:hover { filter: brightness(1.15); }
      .ytgs-btn .ytgs-icon { font-size: 16px; line-height: 1; }
      .ytgs-watch { height: 36px; padding: 0 16px; margin-left: 8px; border-radius: 18px; flex: none;
        box-shadow: 0 1px 3px rgba(0,0,0,.3); }
      .ytgs-hover { position: fixed; z-index: 2147483000; width: 34px; height: 34px; border-radius: 50%;
        box-shadow: 0 1px 4px rgba(0,0,0,.5); transition: transform .1s; }
      .ytgs-hover:hover { transform: scale(1.12); }
      .ytgs-hover[hidden] { display: none; }
      .ytgs-toast { position: fixed; left: 24px; bottom: 24px; z-index: 2147483001; max-width: 480px;
        padding: 12px 16px; border-radius: 8px; background: #323232; color: #fff;
        font: 14px/1.4 Roboto, Arial, sans-serif; box-shadow: 0 2px 8px rgba(0,0,0,.4);
        opacity: 0; transition: opacity .2s; pointer-events: none; }
      .ytgs-toast.show { opacity: 1; }
    `;

    const ICONS = { idle: '✦', done: '✓', error: '✕' };

    function makeButton(className, label) {
      const icon = el('span', { class: 'ytgs-icon', text: ICONS.idle });
      const btn = el('button', { class: `ytgs-btn ${className}`, type: 'button', 'data-state': 'idle',
        title: 'Mit Gemini zusammenfassen & einordnen' }, label ? [icon, label] : [icon]);
      let resetTimer;
      btn.ui = {
        set(state) {
          clearTimeout(resetTimer);
          btn.dataset.state = state;
          icon.textContent = ICONS[state];
          if (state !== 'idle') resetTimer = setTimeout(() => btn.ui.set('idle'), 2500);
        },
      };
      // YouTube soll den Klick nicht als Link-Klick sehen
      for (const ev of ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'touchstart', 'dblclick']) {
        btn.addEventListener(ev, e => e.stopPropagation(), true);
      }
      return btn;
    }

    let toastEl, toastTimer;
    function toast(msg) {
      if (!toastEl) { toastEl = el('div', { class: 'ytgs-toast' }); document.body.append(toastEl); }
      toastEl.textContent = msg;
      toastEl.classList.add('show');
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => toastEl.classList.remove('show'), 3500);
    }

    // Button auf der Videoseite
    let watchBtn;
    function ensureWatchButton() {
      if (!currentVideoId()) return;
      const bar =
        document.querySelector('ytd-watch-metadata #top-level-buttons-computed') ||
        document.querySelector('ytd-watch-metadata #actions-inner #menu') ||
        document.querySelector('ytd-watch-metadata #actions');
      if (!bar) return;
      if (!watchBtn) {
        watchBtn = makeButton('ytgs-watch', 'Gemini');
        watchBtn.addEventListener('click', e => {
          e.preventDefault(); e.stopPropagation();
          const id = currentVideoId();
          if (id) sendToGemini(id, currentTitle(), watchBtn.ui);
        });
      }
      if (watchBtn.parentElement !== bar) bar.append(watchBtn);
    }

    // Schwebendes Symbol über Vorschaubildern
    let hoverBtn, hoverAnchor, hoverId;
    function setupHover() {
      hoverBtn = makeButton('ytgs-hover');
      hoverBtn.hidden = true;
      hoverBtn.addEventListener('click', e => {
        e.preventDefault(); e.stopPropagation();
        if (hoverId) sendToGemini(hoverId, hoverAnchor ? thumbnailTitle(hoverAnchor) : '', hoverBtn.ui);
      }, true);
      document.body.append(hoverBtn);

      document.addEventListener('mouseover', e => {
        if (e.target === hoverBtn || hoverBtn.contains(e.target)) return;
        const a = thumbnailAnchor(e.target);
        if (a) showHover(a);
      }, true);
      document.addEventListener('mousemove', e => {
        if (!hoverBtn.hidden && !pointInside(e.clientX, e.clientY)) hideHover();
      }, { passive: true, capture: true });
      window.addEventListener('scroll', () => { if (!hoverBtn.hidden) position(); }, { passive: true, capture: true });
    }

    function thumbnailAnchor(target) {
      const a = target.closest?.('a[href*="/watch?v="]');
      if (!a) return null;
      // nur echte Vorschaubilder, keine Titel-Links
      if (!a.querySelector('img, yt-image, yt-thumbnail-view-model, ytd-thumbnail') &&
          !a.closest('ytd-thumbnail, yt-thumbnail-view-model')) return null;
      if (a.closest('#movie_player, .ytp-ce-element, .ytp-videowall-still')) return null;
      const r = a.getBoundingClientRect();
      if (r.width < 80 || r.height < 45) return null;
      return a;
    }

    function showHover(a) {
      const id = videoIdFromHref(a.getAttribute('href'), location.origin);
      if (!id) return;
      hoverAnchor = a;
      hoverId = id;
      position();
      hoverBtn.hidden = false;
    }

    function position() {
      if (!hoverAnchor?.isConnected) return hideHover();
      const r = hoverAnchor.getBoundingClientRect();
      hoverBtn.style.left = `${r.left + 6}px`;
      hoverBtn.style.top = `${r.top + 6}px`;
    }

    function pointInside(x, y) {
      if (!hoverAnchor?.isConnected) return false;
      const r = hoverAnchor.getBoundingClientRect();
      return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
    }

    function hideHover() {
      hoverBtn.hidden = true;
      hoverAnchor = null;
    }

    onReady(() => {
      document.head.append(el('style', { text: CSS }));
      setupHover();
      ensureWatchButton();
      document.addEventListener('yt-navigate-finish', () => { ensureWatchButton(); hideHover(); });
      setInterval(ensureWatchButton, 1500);
    });
  }

  // ───────────────────────────── Gemini ─────────────────────────────

  function geminiMain() {
    const m = location.hash.match(/ytgs=([\w-]+)/);
    if (!m) return;
    const key = m[1];
    if (!key.startsWith(JOB_PREFIX)) return;
    const job = GM_getValue(key);
    GM_deleteValue(key);
    try { history.replaceState(history.state, '', location.pathname + location.search); } catch (_) { /* egal */ }
    if (!job?.prompt) return;

    onReady(() => run(job.prompt).catch(e => console.error('[yt-gemini]', e)));

    const EDITOR_SEL = [
      'rich-textarea .ql-editor[contenteditable="true"]',
      '.ql-editor[contenteditable="true"]',
      'div[contenteditable="true"][role="textbox"]',
    ];
    const SEND_SEL = [
      'button.send-button',
      'button[data-test-id="send-button"]',
      'button[aria-label*="Senden"]',
      'button[aria-label*="Send message"]',
      'button[aria-label*="Send"]',
    ];

    const findEditor = () => EDITOR_SEL.map(s => document.querySelector(s)).find(Boolean);
    const findSend = () => SEND_SEL.map(s => document.querySelector(s)).find(Boolean);
    const isEnabled = b => b && !b.disabled && b.getAttribute('aria-disabled') !== 'true';
    const editorText = ed => (ed?.innerText || '').trim();

    async function run(prompt) {
      const editor = await waitFor(findEditor, 30000);
      if (!editor) throw new Error('Gemini-Eingabefeld nicht gefunden');
      await sleep(500);
      insert(editor, prompt);
      await sleep(300);
      if (editorText(editor).length < prompt.length * 0.5) {
        insertFallback(editor, prompt);
        await sleep(300);
      }
      const send = await waitFor(() => { const b = findSend(); return isEnabled(b) ? b : null; }, 20000);
      if (!send) throw new Error('Senden-Knopf nicht gefunden – Text ist eingefügt, bitte selbst absenden');
      send.click();
      // Absicherung: falls der Klick nicht ankam, per Enter senden
      await sleep(2500);
      const ed = findEditor();
      if (ed && editorText(ed).slice(0, 50) === prompt.trim().slice(0, 50)) {
        ed.focus();
        ed.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
      }
    }

    function insert(editor, text) {
      editor.focus();
      const sel = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(editor);
      sel.removeAllRanges();
      sel.addRange(range);
      try { document.execCommand('insertText', false, text); } catch (e) { console.debug('[yt-gemini]', e); }
    }

    function insertFallback(editor, text) {
      editor.replaceChildren(...text.split('\n').map(line => {
        const p = document.createElement('p');
        if (line) p.textContent = line; else p.append(document.createElement('br'));
        return p;
      }));
      editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
    }
  }
})();
