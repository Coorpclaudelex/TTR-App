// ===== Browser- und App-Version (läuft direkt auf mytischtennis.de) =====
// - Android-App: wird nach jedem Seitenaufruf automatisch eingefügt (window.__TTR_APP__ = true)
// - Lesezeichen: wird per Antippen gestartet
(async () => {
  const APP = !!window.__TTR_APP__;
  const ID = "ttr-app-overlay";
  if (window.__TTR_RUNNING__ && APP) return;          // pro Seitenaufruf nur einmal
  window.__TTR_RUNNING__ = true;
  const existing = document.getElementById(ID);
  if (existing && !APP) { existing.remove(); return; } // Lesezeichen: zweites Antippen schließt
  if (!/mytischtennis\.de$/.test(location.hostname)) {
    alert("Bitte zuerst mytischtennis.de öffnen und einloggen, dann das Lesezeichen „TTR“ antippen.");
    return;
  }
  const LS = {
    get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { } },
  };
  const FONT = "-apple-system,'SF Pro Display','Inter',system-ui,Roboto,sans-serif";
  const RED = "#e5141f";

  // ---------- gemeinsames Styling für die App-Hülle ----------
  if (!document.getElementById("ttr-shell-css")) {
    const st = document.createElement("style");
    st.id = "ttr-shell-css";
    st.textContent = `
      #${ID}{position:fixed;inset:0;z-index:2147483646;background:#060607;color:#f5f5f7;font:16px/1.4 ${FONT};
        background-image:radial-gradient(900px 420px at 110% -8%,rgba(229,20,31,.25),transparent 60%)}
      #${ID} .ttr-top{position:absolute;left:0;right:0;top:0;height:calc(env(safe-area-inset-top) + 56px);padding:calc(env(safe-area-inset-top) + 10px) 14px 0;
        display:flex;align-items:center;gap:8px;z-index:3;background:rgba(6,6,7,.85);backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px);border-bottom:1px solid rgba(255,255,255,.06)}
      #${ID} .ttr-brand{flex:1;font-weight:900;letter-spacing:3px;font-size:13px}#${ID} .ttr-brand span{color:${RED};margin:0 3px}
      #${ID} .ttr-btn{height:36px;min-width:36px;padding:0 12px;border-radius:18px;border:1px solid rgba(255,255,255,.1);background:rgba(255,255,255,.06);color:#fff;font:600 13px ${FONT}}
      #${ID} .ttr-btn.red{background:linear-gradient(135deg,#ff2a36,#a3000a);border:0}
      #${ID} .ttr-center{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:32px;gap:14px}
      #${ID} .ttr-logo{width:96px;height:96px;margin-bottom:6px;filter:drop-shadow(0 12px 30px rgba(229,20,31,.45))}
      #${ID} .ttr-logo .ball{animation:ttrbounce 1.4s ease-in-out infinite;transform-origin:center}
      @keyframes ttrbounce{0%,100%{transform:translate(0,0)}50%{transform:translate(0,-8px)}}
      #${ID} h1{margin:0;font-size:28px;font-weight:800;letter-spacing:-.6px}
      #${ID} .ttr-sub{color:#8e8e96;font-size:14px;max-width:320px}
      #${ID} .ttr-progress{width:240px;height:6px;border-radius:4px;background:rgba(255,255,255,.08);overflow:hidden;margin-top:10px}
      #${ID} .ttr-progress i{display:block;height:100%;width:4%;border-radius:4px;background:linear-gradient(90deg,#8b0009,${RED},#ff5560);transition:width .4s ease}
      #${ID} .ttr-step{font-size:13px;color:#c9c9cf;min-height:20px}
      #${ID} .ttr-feats{display:flex;flex-direction:column;gap:10px;margin:8px 0 6px;text-align:left}
      #${ID} .ttr-feat{display:flex;gap:12px;align-items:center;font-size:14px;color:#d8d8de}
      #${ID} .ttr-feat b{display:grid;place-items:center;min-width:30px;height:30px;border-radius:10px;background:rgba(229,20,31,.16);color:#ff7a84;font-size:15px}
      #${ID} .ttr-cta{margin-top:12px;width:100%;max-width:320px;height:54px;border:0;border-radius:16px;color:#fff;font:800 16px ${FONT};
        background:linear-gradient(135deg,#ff2a36,#a3000a);box-shadow:0 14px 34px rgba(229,20,31,.4)}
      #${ID} .ttr-fine{font-size:11px;color:#6f6f77;max-width:300px}
      #${ID} iframe{position:absolute;left:0;right:0;bottom:0;top:calc(env(safe-area-inset-top) + 56px);width:100%;height:calc(100% - env(safe-area-inset-top) - 56px);border:0;background:#060607}
      #ttr-fab{position:fixed;right:16px;bottom:calc(env(safe-area-inset-bottom) + 18px);z-index:2147483645;height:52px;padding:0 20px;border:0;border-radius:26px;
        color:#fff;font:900 14px ${FONT};letter-spacing:2px;background:linear-gradient(135deg,#ff2a36,#a3000a);box-shadow:0 12px 30px rgba(229,20,31,.45)}
      #ttr-login-banner{position:fixed;left:10px;right:10px;top:calc(env(safe-area-inset-top) + 10px);z-index:2147483645;padding:12px 14px;border-radius:16px;
        background:rgba(10,10,12,.94);color:#f5f5f7;font:14px/1.35 ${FONT};border:1px solid rgba(229,20,31,.55);box-shadow:0 12px 30px rgba(0,0,0,.45)}
      #ttr-login-banner b{color:#ff5560}`;
    document.head.appendChild(st);
  }
  const LOGO = `<svg class="ttr-logo" viewBox="0 0 120 120"><defs><linearGradient id="ttrg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ff3540"/><stop offset="1" stop-color="#8b0009"/></linearGradient></defs>
    <circle cx="52" cy="54" r="34" fill="url(#ttrg)"/><rect x="66" y="78" width="14" height="34" rx="6" transform="rotate(-40 73 95)" fill="#1a1a1d" stroke="#3a3a40"/>
    <circle class="ball" cx="96" cy="26" r="11" fill="#fff"/></svg>`;

  // ---------- Login-Status ----------
  let user = null;
  try { const up = window.__remixContext.state.loaderData.root.userProfile; user = up && (up.user || up); } catch (e) { }
  const path = location.pathname;
  const onAuthPage = /^\/(login|logout|forgot-password|auth\.|verify|community\/stammdaten)/.test(path) || /\/(login|registrier)/.test(path);

  // ---------- Hülle ----------
  function shell() {
    let box = document.getElementById(ID);
    if (box) return box;
    box = document.createElement("div");
    box.id = ID;
    box.innerHTML = `<div class="ttr-top"><div class="ttr-brand">TTR<span>·</span>APP</div></div><div class="ttr-center"></div>`;
    document.body.appendChild(box);
    const fab = document.getElementById("ttr-fab");
    if (fab) fab.remove();
    return box;
  }
  const center = () => shell().querySelector(".ttr-center");
  function topButtons(list) {
    const top = shell().querySelector(".ttr-top");
    top.querySelectorAll(".ttr-btn").forEach(b => b.remove());
    for (const [label, fn, cls] of list) {
      const b = document.createElement("button");
      b.className = "ttr-btn " + (cls || "");
      b.textContent = label;
      b.onclick = fn;
      top.appendChild(b);
    }
  }
  function hide() {
    const box = document.getElementById(ID);
    if (box) box.remove();
    try { sessionStorage.setItem("ttr-hidden", "1"); } catch (e) { }
    if (APP && !document.getElementById("ttr-fab")) {
      const fab = document.createElement("button");
      fab.id = "ttr-fab";
      fab.textContent = "TTR";
      fab.onclick = () => { try { sessionStorage.removeItem("ttr-hidden"); } catch (e) { } fab.remove(); start(); };
      document.body.appendChild(fab);
    }
  }
  function logout() {
    if (!confirm("Von myTischtennis abmelden? Deine gespeicherten Daten auf diesem Gerät werden gelöscht.")) return;
    try { Object.keys(localStorage).filter(k => k.startsWith("ttr-")).forEach(k => localStorage.removeItem(k)); } catch (e) { }
    if (window.TTRNative && TTRNative.logout) TTRNative.logout();
    else location.href = "/logout";
  }

  // ---------- Nicht eingeloggt: Anmeldefenster ----------
  if (!user) {
    if (!APP) {
      shell(); topButtons([["✕", () => document.getElementById(ID).remove()]]);
      center().innerHTML = `${LOGO}<h1>Nicht eingeloggt</h1><div class="ttr-sub">Bitte zuerst bei myTischtennis einloggen und dann das Lesezeichen nochmal antippen.</div>`;
      return;
    }
    if (onAuthPage) {
      // Auf der echten myTischtennis-Anmeldeseite: nur ein Hinweis, Anmeldung macht der Nutzer selbst
      if (/\/login/.test(path) && !document.getElementById("ttr-login-banner")) {
        const bn = document.createElement("div");
        bn.id = "ttr-login-banner";
        bn.innerHTML = "<b>TTR·APP</b> – Melde dich mit deinem myTischtennis-Konto an. Dein Passwort bleibt bei myTischtennis, die App sieht es nie.";
        document.body.appendChild(bn);
        setTimeout(() => bn.remove(), 9000);
        // Nach erfolgreicher Anmeldung wechselt die Seite ohne neues Laden – dann einmal frisch laden
        const startPath = location.pathname;
        setInterval(() => { if (location.pathname !== startPath && !/login/.test(location.pathname)) location.href = "/click-tt"; }, 800);
      }
      return;
    }
    shell(); topButtons([]);
    center().innerHTML = `${LOGO}<h1>Deine TTR-Zentrale</h1>
      <div class="ttr-sub">Gegner, Siegchancen, Prognosen und Spielberichte für deine Mannschaft – direkt aus deinen myTischtennis-Daten.</div>
      <div class="ttr-feats">
        <div class="ttr-feat"><b>⚡</b>Siegchance &amp; TTR-Plus/Minus für jeden Gegner</div>
        <div class="ttr-feat"><b>👥</b>Team-Prognose, Vor- und Rückberichte</div>
        <div class="ttr-feat"><b>🏆</b>Liga, Pokal und Tabellen-Prognose</div>
      </div>
      <button class="ttr-cta" id="ttr-connect">Mit myTischtennis verbinden</button>
      <div class="ttr-fine">Du meldest dich auf der echten myTischtennis-Seite an. Dein Passwort bleibt dort. Inoffizielle App, nicht verbunden mit der myTischtennis GmbH.</div>`;
    document.getElementById("ttr-connect").onclick = () => { location.href = "/login"; };
    return;
  }
  const banner = document.getElementById("ttr-login-banner");
  if (banner) banner.remove();

  // ---------- Eingeloggt: Daten pro Nutzer getrennt speichern ----------
  const uid = String(user.external_id || user.clicktt_id || "x");
  const K_DATA = "ttr-app-daten-" + uid, K_NOTES = "ttr-notizen-" + uid, K_GOAL = "ttr-ziel-" + uid;
  user = null;

  let curTab = "spieltag";
  if (!window.__TTR_MSG__) {
    window.__TTR_MSG__ = true;
    window.addEventListener("message", e => {
      if (e.data && e.data.ttrReload) { show(true, true); return; }
      if (e.data && e.data.ttrGoal) { LS.set(K_GOAL, { goal: e.data.ttrGoal }); curTab = "ziel"; show(false); return; }
      const d = e.data && e.data.ttrSave;
      if (!d) return;
      const notes = LS.get(K_NOTES) || {};
      if (!d.text && !(d.tags && d.tags.length)) delete notes[d.id];
      else notes[d.id] = { name: d.name, text: d.text, tags: d.tags, updated: new Date().toISOString() };
      LS.set(K_NOTES, notes);
    });
  }

  function loading() {
    const c = center();
    c.style.display = "flex";
    c.innerHTML = `${LOGO}<h1>Einen Moment …</h1><div class="ttr-step" id="ttr-step">Starte …</div>
      <div class="ttr-progress"><i id="ttr-bar"></i></div><div class="ttr-fine">Das erste Laden dauert etwas länger. Danach geht es deutlich schneller.</div>`;
  }
  window.addEventListener("ttr-progress", e => {
    const s = document.getElementById("ttr-step"), b = document.getElementById("ttr-bar");
    if (s && e.detail) s.textContent = e.detail.msg;
    if (b && e.detail && e.detail.pct != null) b.style.width = Math.max(4, e.detail.pct) + "%";
  });

  async function show(force, quiet) {
    shell();
    topButtons(APP
      ? [["↻", () => show(true, !!shell().querySelector("iframe"))], ["myTT", hide], ["Abmelden", logout]]
      : [["↻ Neu laden", () => show(true)], ["✕", () => document.getElementById(ID).remove()]]);
    let D = LS.get(K_DATA);
    const fresh = D && (Date.now() - new Date(D.updated).getTime()) / 36e5 < CACHE_STUNDEN;
    // Gespeicherte Daten sofort zeigen, im Hintergrund aktualisieren
    if (D && !force && !fresh) { render(D); return show(true, true); }
    if (force || !fresh) {
      const box0 = shell(), fr0 = box0.querySelector("iframe");
      if (quiet && fr0) {
        try { const t = fr0.contentDocument.querySelector(".tab.on"); if (t) curTab = t.dataset.tab; } catch (e) { }
        pill("Aktualisiere …");
      } else loading();
      try {
        const cfg = { ...CFG, history: D && D.history ? D.history : null, prevTtr: (D && D.ttr) || {}, prevTtrAt: (D && D.ttrAt) || {}, mates: (D && D.mates) || {}, chronik: (D && D.chronik) || null };
        const res = await Promise.race([scrape(cfg), new Promise((_, rej) => setTimeout(() => rej(new Error("Zeitüberschreitung – bitte später nochmal versuchen.")), 170000))]);
        if (D && D.ttr) for (const id in D.ttr) if (!res.ttr[id]) { res.ttr[id] = D.ttr[id]; if (D.ttrAt && D.ttrAt[id]) res.ttrAt[id] = D.ttrAt[id]; }
        D = res;
        LS.set(K_DATA, D);
      } catch (e) {
        if (!D) {
          center().innerHTML = `${LOGO}<h1>Das hat nicht geklappt</h1><div class="ttr-sub">${e.message === "LOGIN" ? "Bitte neu einloggen." : e.message}</div><button class="ttr-cta" id="ttr-retry">Nochmal versuchen</button>`;
          document.getElementById("ttr-retry").onclick = () => show(true);
          return;
        }
        if (quiet) { pill("Nicht aktualisiert", 2500); return; }
        alert("Fehler beim Laden: " + e.message + "\nIch zeige die zuletzt gespeicherten Daten.");
      }
      if (quiet) pill("✓ Aktualisiert", 1600);
    }
    render(D);
  }
  function pill(text, hideAfter) {
    let p = document.getElementById("ttr-pill");
    if (!p) {
      p = document.createElement("div"); p.id = "ttr-pill";
      p.style.cssText = "position:fixed;z-index:2147483647;left:50%;bottom:calc(env(safe-area-inset-bottom) + 88px);transform:translateX(-50%);background:rgba(14,14,16,.9);color:#fff;font:600 13px -apple-system,system-ui,Roboto,sans-serif;padding:9px 16px;border-radius:999px;border:1px solid rgba(255,255,255,.1);box-shadow:0 8px 24px rgba(0,0,0,.5);transition:opacity .3s";
      document.body.appendChild(p);
    }
    p.textContent = text; p.style.opacity = "1";
    clearTimeout(p._t);
    if (hideAfter) p._t = setTimeout(() => { p.style.opacity = "0"; }, hideAfter);
  }
  window.addEventListener("ttr-progress", e => {
    const p = document.getElementById("ttr-pill");
    if (p && p.style.opacity === "1" && e.detail && /Aktualisiere|Lade|…/.test(p.textContent) && !/✓/.test(p.textContent)) p.textContent = e.detail.msg;
  });
  function render(D) {
    const box = shell();
    const old = box.querySelector("iframe");
    if (old) old.remove();
    const f = document.createElement("iframe");
    f.srcdoc = buildHtml(D, LS.get(K_NOTES) || {}, { goal: (LS.get(K_GOAL) || {}).goal || null, tab: curTab });
    curTab = "spieltag";
    center().style.display = "none";
    box.appendChild(f);
  }
  function start() { show(false); }

  let hidden = false;
  try { hidden = sessionStorage.getItem("ttr-hidden") === "1"; } catch (e) { }
  if (APP && hidden) hide(); else start();
})();
