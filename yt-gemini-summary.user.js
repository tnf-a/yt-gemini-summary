// ==UserScript==
// @name         YouTube → Gemini: Zusammenfassen & einordnen
// @namespace    https://github.com/tnf-a/yt-gemini-summary
// @version      1.0.0
// @description  Button an jedem YouTube-Video: Transkript holen, an Gemini schicken, ausführlich zusammenfassen und kritisch einordnen lassen.
// @match        https://www.youtube.com/*
// @match        https://gemini.google.com/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_deleteValue
// @grant        GM_listValues
// @grant        GM_openInTab
// @grant        unsafeWindow
// @run-at       document-start
// @noframes
// ==/UserScript==

(function () {
  'use strict';

  // ───────────────────────────── Prompt (hier anpassen) ─────────────────────────────

  const PROMPT = `Fasse dieses YouTube-Video so ausführlich zusammen, dass ich es mir nicht mehr ansehen muss. Gliedere die Zusammenfassung nach den Themenabschnitten des Videos mit Zwischenüberschriften und gib Argumente, Zahlen, Beispiele und Schlussfolgerungen konkret wieder – nicht nur „es wird erklärt, dass …“. Länge: etwa 5 Minuten Lesezeit, bei kurzen Videos entsprechend weniger.

Danach eine knappe kritische Einordnung: Welche Aussagen sind belegt, welche nur behauptet? Wer spricht, mit welchem Interesse (Sponsoring, Produkt, politische Richtung)? Was fehlt oder ist einseitig dargestellt? Abschließend: Wie vertrauenswürdig ist der Inhalt insgesamt?

Antworte auf Deutsch.`;

  const NO_TRANSCRIPT_NOTE =
    'Hinweis: Für dieses Video konnte kein Transkript geladen werden. Bitte werte das Video über den Link aus.';

  const GEMINI_URL = 'https://gemini.google.com/app';
  const JOB_PREFIX = 'ytgs_job_';
  const JOB_MAX_AGE_MS = 10 * 60 * 1000;

  // ───────────────────────────── Reine Hilfsfunktionen ─────────────────────────────
  // (ohne DOM, werden auch von test/run-tests.js geprüft)

  /** Schneidet das JSON-Objekt aus, das nach `marker` im HTML beginnt. */
  function extractJsonAfter(html, marker) {
    let from = 0;
    while (true) {
      const idx = html.indexOf(marker, from);
      if (idx < 0) return null;
      const start = html.indexOf('{', idx + marker.length);
      if (start < 0) return null;
      const end = findObjectEnd(html, start);
      if (end > 0) {
        try {
          return JSON.parse(html.slice(start, end + 1));
        } catch (_) { /* nächsten Treffer probieren */ }
      }
      from = idx + marker.length;
    }
  }

  function findObjectEnd(s, start) {
    let depth = 0, inStr = false, esc = false;
    for (let i = start; i < s.length; i++) {
      const c = s[i];
      if (inStr) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === '"') inStr = false;
        continue;
      }
      if (c === '"') inStr = true;
      else if (c === '{') depth++;
      else if (c === '}') { depth--; if (depth === 0) return i; }
    }
    return -1;
  }

  /** Alle Werte zu `key` irgendwo im Objektbaum, in Dokumentreihenfolge. */
  function findAll(obj, key, out = []) {
    if (!obj || typeof obj !== 'object') return out;
    if (Array.isArray(obj)) { for (const v of obj) findAll(v, key, out); return out; }
    for (const k of Object.keys(obj)) {
      if (k === key) out.push(obj[k]);
      findAll(obj[k], key, out);
    }
    return out;
  }

  /** Text aus den verschiedenen YouTube-Textformaten. */
  function textOf(t) {
    if (t == null) return '';
    if (typeof t === 'string') return t;
    if (typeof t.simpleText === 'string') return t.simpleText;
    if (Array.isArray(t.runs)) return t.runs.map(r => r.text || '').join('');
    if (typeof t.content === 'string') return t.content;
    return '';
  }

  function clean(s) {
    return s.replace(/\u200b/g, '').replace(/\s+/g, ' ').trim();
  }

  /**
   * Liest Segmente und Kapitelüberschriften aus einer get_transcript-Antwort.
   * Ergebnis: Fließtext, Kapitel als eigene Zeilen „[Kapitel: …]“.
   */
  function parseTranscriptResponse(resp) {
    const parts = [];
    (function walk(o) {
      if (!o || typeof o !== 'object') return;
      if (Array.isArray(o)) { o.forEach(walk); return; }
      for (const k of Object.keys(o)) {
        const v = o[k];
        if (k === 'transcriptSegmentRenderer') {
          const t = clean(textOf(v.snippet));
          if (t) parts.push({ type: 'seg', text: t });
        } else if (k === 'transcriptSectionHeaderRenderer') {
          const t = clean(
            textOf(v.snippet) ||
            textOf(v.sectionHeader?.sectionHeaderViewModel?.headline) ||
            textOf(v.title)
          );
          if (t) parts.push({ type: 'chapter', text: t });
        } else {
          walk(v);
        }
      }
    })(resp);
    return joinParts(parts);
  }

  function joinParts(parts) {
    let out = '';
    let line = [];
    const flush = () => { if (line.length) { out += line.join(' ') + '\n'; line = []; } };
    for (const p of parts) {
      if (p.type === 'chapter') { flush(); out += `\n[Kapitel: ${p.text}]\n`; }
      else line.push(p.text);
    }
    flush();
    return out.trim();
  }

  /** timedtext im json3-Format → Fließtext. */
  function parseJson3(data) {
    const words = [];
    for (const ev of data?.events || []) {
      for (const seg of ev.segs || []) if (seg.utf8) words.push(seg.utf8);
    }
    return clean(words.join(' '));
  }

  function trackName(t) {
    return clean(textOf(t?.name));
  }

  /**
   * Welche Untertitelspur? Manuell in Originalsprache > automatisch erzeugt
   * (das ist die gesprochene Sprache) > Standardspur > erste.
   */
  function chooseTrack(playerResponse) {
    const r = playerResponse?.captions?.playerCaptionsTracklistRenderer;
    const tracks = r?.captionTracks || [];
    if (!tracks.length) return null;
    const asr = tracks.find(t => t.kind === 'asr');
    if (asr) {
      const base = asr.languageCode.split('-')[0];
      const manual = tracks.find(t => t.kind !== 'asr' && t.languageCode.split('-')[0] === base);
      return manual || asr;
    }
    const audio = r.audioTracks?.[r.defaultAudioTrackIndex ?? 0];
    const def = audio && tracks[audio.defaultCaptionTrackIndex];
    return def || tracks[0];
  }

  function formatDuration(sec) {
    sec = Number(sec) || 0;
    if (!sec) return '';
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    const pad = n => String(n).padStart(2, '0');
    return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
  }

  function buildPrompt({ videoId, title, channel, lengthSeconds, transcript, lang }) {
    const head = [
      `Titel: ${title || '(unbekannt)'}`,
      `Kanal: ${channel || '(unbekannt)'}`,
      `Link: https://www.youtube.com/watch?v=${videoId}`,
    ];
    const dur = formatDuration(lengthSeconds);
    if (dur) head.push(`Länge: ${dur}`);
    const body = transcript
      ? `Transkript${lang ? ` (${lang})` : ''}:\n${transcript}`
      : NO_TRANSCRIPT_NOTE;
    return `${PROMPT}\n\n${head.join('\n')}\n\n${body}`;
  }

  if (typeof window === 'undefined') {
    module.exports = {
      extractJsonAfter, findAll, textOf, parseTranscriptResponse, parseJson3,
      chooseTrack, formatDuration, buildPrompt, trackName,
    };
    return;
  }

  // ───────────────────────────── Allgemein (Browser) ─────────────────────────────

  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const log = (...a) => console.debug('[yt-gemini]', ...a);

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
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v);
    }
    for (const c of children) e.append(c);
    return e;
  }

  if (location.hostname === 'gemini.google.com') geminiMain();
  else youtubeMain();

  // ───────────────────────────── YouTube ─────────────────────────────

  function youtubeMain() {
    const page = unsafeWindow;

    // ---------- Daten holen ----------

    function ytcfgGet(key) {
      try { return page.ytcfg?.get?.(key) ?? page.ytcfg?.data_?.[key]; } catch (_) { return undefined; }
    }

    async function fetchWatchPage(videoId) {
      const res = await fetch(`/watch?v=${encodeURIComponent(videoId)}&bpctr=9999999999&has_verified=1`, {
        credentials: 'include',
      });
      if (!res.ok) throw new Error(`Videoseite HTTP ${res.status}`);
      const html = await res.text();
      const player =
        extractJsonAfter(html, 'var ytInitialPlayerResponse = ') ||
        extractJsonAfter(html, 'ytInitialPlayerResponse = ');
      const data =
        extractJsonAfter(html, 'var ytInitialData = ') ||
        extractJsonAfter(html, 'ytInitialData = ');
      let cfg = null;
      if (!ytcfgGet('INNERTUBE_CONTEXT')) {
        let from = 0;
        while (!cfg) {
          const i = html.indexOf('ytcfg.set({', from);
          if (i < 0) break;
          const obj = extractJsonAfter(html.slice(i), 'ytcfg.set(');
          if (obj?.INNERTUBE_CONTEXT) cfg = obj;
          from = i + 10;
        }
      }
      return { player, data, cfg };
    }

    async function sapisidHash() {
      const m = document.cookie.match(/(?:^|;\s*)(?:__Secure-3PAPISID|SAPISID)=([^;]+)/);
      if (!m || !crypto?.subtle) return null;
      const ts = Math.floor(Date.now() / 1000);
      const buf = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(`${ts} ${m[1]} ${location.origin}`));
      const hex = [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
      return `SAPISIDHASH ${ts}_${hex}`;
    }

    async function innertube(endpoint, body, cfg) {
      const context = ytcfgGet('INNERTUBE_CONTEXT') || cfg?.INNERTUBE_CONTEXT;
      const key = ytcfgGet('INNERTUBE_API_KEY') || cfg?.INNERTUBE_API_KEY;
      const version = ytcfgGet('INNERTUBE_CLIENT_VERSION') || cfg?.INNERTUBE_CLIENT_VERSION || context?.client?.clientVersion;
      if (!context) throw new Error('kein INNERTUBE_CONTEXT');
      const headers = {
        'Content-Type': 'application/json',
        'X-Youtube-Client-Name': '1',
        'X-Youtube-Client-Version': version || '',
        'X-Origin': location.origin,
      };
      const auth = await sapisidHash();
      const url = `/youtubei/v1/${endpoint}?prettyPrint=false${key ? `&key=${key}` : ''}`;
      const payload = JSON.stringify({ context, ...body });
      const attempts = auth
        ? [{ ...headers, Authorization: auth, 'X-Goog-AuthUser': String(ytcfgGet('SESSION_INDEX') ?? 0) }, headers]
        : [headers];
      let lastErr;
      for (const h of attempts) {
        try {
          const res = await fetch(url, { method: 'POST', credentials: 'include', headers: h, body: payload });
          if (res.ok) return await res.json();
          lastErr = new Error(`${endpoint} HTTP ${res.status}`);
        } catch (e) { lastErr = e; }
      }
      throw lastErr;
    }

    /** Weg 1: interne Transkript-Schnittstelle (wie das Transkript-Panel). */
    async function transcriptViaInnertube(data, player, cfg) {
      const panels = findAll(data, 'engagementPanelSectionListRenderer')
        .filter(p => /transcript/i.test(p?.targetId || p?.panelIdentifier || ''));
      const endpoint = findAll(panels, 'getTranscriptEndpoint')[0] || findAll(data, 'getTranscriptEndpoint')[0];
      if (!endpoint?.params) throw new Error('kein Transkript-Panel');

      let resp = await innertube('get_transcript', { params: endpoint.params }, cfg);

      // Sprache: bevorzugte Spur aus dem Sprachmenü wählen, falls nicht schon aktiv
      const wanted = trackName(chooseTrack(player));
      const items = findAll(resp, 'transcriptFooterRenderer')
        .flatMap(f => f?.languageMenu?.sortFilterSubMenuRenderer?.subMenuItems || []);
      let lang = clean(textOf(items.find(i => i.selected)?.title) || '');
      const match = wanted && items.find(i => clean(textOf(i.title)) === wanted);
      if (match && !match.selected) {
        const params = match.continuation?.reloadContinuationData?.continuation;
        if (params) {
          try {
            const r2 = await innertube('get_transcript', { params }, cfg);
            if (parseTranscriptResponse(r2)) { resp = r2; lang = wanted; }
          } catch (e) { log('Sprachwechsel fehlgeschlagen', e); }
        }
      }
      const text = parseTranscriptResponse(resp);
      if (!text) throw new Error('Transkript leer');
      return { text, lang };
    }

    /** Weg 2: klassische Untertitel-Datei (braucht inzwischen oft ein PO-Token). */
    async function transcriptViaTimedtext(player) {
      const track = chooseTrack(player);
      if (!track?.baseUrl) throw new Error('keine Untertitelspur');
      const res = await fetch(track.baseUrl + '&fmt=json3', { credentials: 'include' });
      const body = await res.text();
      if (!res.ok || !body) throw new Error(`timedtext ${res.status}, leer`);
      const text = parseJson3(JSON.parse(body));
      if (!text) throw new Error('timedtext leer');
      return { text, lang: trackName(track) };
    }

    /** Weg 3 (nur aktuelles Video): Transkript-Panel öffnen und auslesen. */
    async function transcriptViaPanel(videoId) {
      if (currentVideoId() !== videoId) throw new Error('nicht das aktuelle Video');
      const panelSel = 'ytd-engagement-panel-section-list-renderer[target-id*="transcript"]';
      const segSel = 'ytd-transcript-segment-renderer';
      const wasOpen = document.querySelector(`${panelSel}[visibility="ENGAGEMENT_PANEL_VISIBILITY_EXPANDED"]`);
      if (!document.querySelector(`${panelSel} ${segSel}`)) {
        const btn =
          document.querySelector('ytd-video-description-transcript-section-renderer button') ||
          [...document.querySelectorAll('ytd-watch-metadata button, #description button')]
            .find(b => /transkript|transcript/i.test(b.getAttribute('aria-label') || b.textContent || ''));
        if (!btn) throw new Error('kein Transkript-Knopf');
        btn.click();
      }
      const ok = await waitFor(() => document.querySelector(`${panelSel} ${segSel}`), 10000);
      if (!ok) throw new Error('Panel lädt nicht');
      await sleep(500);
      const panel = document.querySelector(panelSel);
      const parts = [];
      for (const n of panel.querySelectorAll(`${segSel}, ytd-transcript-section-header-renderer`)) {
        if (n.tagName.toLowerCase() === segSel) {
          const t = clean(n.querySelector('.segment-text, yt-formatted-string')?.textContent || '');
          if (t) parts.push({ type: 'seg', text: t });
        } else {
          const t = clean(n.textContent || '');
          if (t) parts.push({ type: 'chapter', text: t });
        }
      }
      if (!wasOpen) panel.querySelector('#visibility-button button, button[aria-label]')?.click();
      const text = joinParts(parts);
      if (!text) throw new Error('Panel leer');
      return { text, lang: '' };
    }

    async function collectVideo(videoId) {
      const { player, data, cfg } = await fetchWatchPage(videoId);
      const vd = player?.videoDetails || {};
      const info = {
        videoId,
        title: vd.title,
        channel: vd.author,
        lengthSeconds: vd.lengthSeconds,
        transcript: '',
        lang: '',
      };
      const ways = [
        ['innertube', () => transcriptViaInnertube(data, player, cfg)],
        ['timedtext', () => transcriptViaTimedtext(player)],
        ['panel', () => transcriptViaPanel(videoId)],
      ];
      for (const [name, fn] of ways) {
        try {
          const r = await fn();
          info.transcript = r.text;
          info.lang = r.lang;
          log(`Transkript über ${name}: ${r.text.length} Zeichen`);
          break;
        } catch (e) {
          log(`Transkript über ${name} fehlgeschlagen:`, e?.message || e);
        }
      }
      return info;
    }

    // ---------- An Gemini übergeben ----------

    function cleanupOldJobs() {
      for (const k of GM_listValues()) {
        if (!k.startsWith(JOB_PREFIX)) continue;
        const j = GM_getValue(k);
        if (!j || Date.now() - j.created > JOB_MAX_AGE_MS) GM_deleteValue(k);
      }
    }

    const busy = new Set();

    async function sendToGemini(videoId, ui) {
      if (busy.has(videoId)) return;
      busy.add(videoId);
      ui.set('loading');
      try {
        const info = await collectVideo(videoId);
        cleanupOldJobs();
        const key = JOB_PREFIX + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
        GM_setValue(key, { created: Date.now(), prompt: buildPrompt(info) });
        GM_openInTab(`${GEMINI_URL}#ytgs=${key}`, { active: false, insert: true, setParent: true });
        if (info.transcript) {
          const words = info.transcript.split(/\s+/).length.toLocaleString('de-DE');
          ui.set('done');
          toast(`Gemini-Tab geöffnet: „${info.title || videoId}“ (Transkript, ${words} Wörter)`);
        } else {
          ui.set('warn');
          toast(`Gemini-Tab geöffnet: „${info.title || videoId}“ – ohne Transkript, nur mit Link`);
        }
      } catch (e) {
        console.error('[yt-gemini]', e);
        ui.set('error');
        toast(`Fehler: ${e?.message || e}`);
      } finally {
        busy.delete(videoId);
      }
    }

    // ---------- Oberfläche ----------

    const CSS = `
      .ytgs-btn { all: unset; box-sizing: border-box; cursor: pointer; display: inline-flex;
        align-items: center; justify-content: center; gap: 6px; font: 500 14px/1 Roboto, Arial, sans-serif; }
      .ytgs-btn .ytgs-icon { font-size: 16px; line-height: 1; }
      .ytgs-btn[data-state="loading"] .ytgs-icon { animation: ytgs-spin 1s linear infinite; }
      @keyframes ytgs-spin { to { transform: rotate(360deg); } }
      .ytgs-watch { height: 36px; padding: 0 16px; margin-left: 8px; border-radius: 18px;
        background: var(--yt-spec-badge-chip-background, rgba(0,0,0,.05));
        color: var(--yt-spec-text-primary, #0f0f0f); flex: none; }
      .ytgs-watch:hover { background: var(--yt-spec-button-chip-background-hover, rgba(0,0,0,.1)); }
      .ytgs-hover { position: fixed; z-index: 2147483000; width: 34px; height: 34px; border-radius: 50%;
        background: rgba(15,15,15,.85); color: #fff; box-shadow: 0 1px 4px rgba(0,0,0,.4);
        transition: transform .1s; }
      .ytgs-hover:hover { transform: scale(1.12); background: #1a73e8; }
      .ytgs-hover[hidden] { display: none; }
      .ytgs-toast { position: fixed; left: 24px; bottom: 24px; z-index: 2147483001; max-width: 480px;
        padding: 12px 16px; border-radius: 8px; background: #323232; color: #fff;
        font: 14px/1.4 Roboto, Arial, sans-serif; box-shadow: 0 2px 8px rgba(0,0,0,.4);
        opacity: 0; transition: opacity .2s; pointer-events: none; }
      .ytgs-toast.show { opacity: 1; }
    `;

    const ICONS = { idle: '✦', loading: '◌', done: '✓', warn: '⚠', error: '✕' };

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
          if (state !== 'loading' && state !== 'idle') resetTimer = setTimeout(() => btn.ui.set('idle'), 3000);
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
      toastTimer = setTimeout(() => toastEl.classList.remove('show'), 4000);
    }

    function videoIdFromHref(href) {
      try {
        const u = new URL(href, location.origin);
        if (u.pathname !== '/watch') return null;
        return u.searchParams.get('v');
      } catch (_) { return null; }
    }

    function currentVideoId() {
      return location.pathname === '/watch' ? new URLSearchParams(location.search).get('v') : null;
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
          if (id) sendToGemini(id, watchBtn.ui);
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
        if (hoverId) sendToGemini(hoverId, hoverBtn.ui);
      }, true);
      document.body.append(hoverBtn);

      document.addEventListener('mouseover', e => {
        if (e.target === hoverBtn || hoverBtn.contains(e.target)) return;
        const a = thumbnailAnchor(e.target);
        if (a) showHover(a);
      }, true);
      document.addEventListener('mousemove', e => {
        if (hoverBtn.hidden || hoverBtn.dataset.state === 'loading') return;
        if (!pointInside(e.clientX, e.clientY)) hideHover();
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
      const id = videoIdFromHref(a.getAttribute('href'));
      if (!id) return;
      if (hoverBtn.dataset.state === 'loading' && hoverId !== id) return;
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
      if (editorText(editor).length < Math.min(prompt.length, 2000) * 0.5) {
        insertFallback(editor, prompt);
        await sleep(300);
      }
      const send = await waitFor(() => { const b = findSend(); return isEnabled(b) ? b : null; }, 20000);
      if (!send) throw new Error('Senden-Knopf nicht gefunden – Text ist eingefügt, bitte selbst absenden');
      send.click();
      // Absicherung: falls der Klick nicht ankam, per Enter senden
      await sleep(2500);
      const ed = findEditor();
      if (ed && editorText(ed).length > 0 && editorText(ed).slice(0, 50) === prompt.trim().slice(0, 50)) {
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
      try { document.execCommand('insertText', false, text); } catch (e) { log('execCommand', e); }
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
