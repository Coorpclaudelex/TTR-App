// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: red; icon-glyph: table-tennis;
// =============================================================
//  TTR-App – für jeden Spieler mit myTischtennis-Account
//  Läuft in der iPhone-App "Scriptable".
//  - holt Spielplan, Gegner-Aufstellungen und TTR-Werte von myTischtennis
//  - zeigt pro Gegner Siegchance, Punkte bei Sieg / Niederlage
//  - zeigt deine Saisonstatistik
//  - funktioniert auch als Widget auf dem Startbildschirm
//  Gespeichert wird nur: Namen, Ergebnisse, TTR-Werte (keine Profildaten).
// =============================================================

// ---------- Einstellungen ----------
const CFG = {
  base: "https://www.mytischtennis.de",
  // Ersatzwerte – normalerweise liest die App Verband, Liga und Mannschaft
  // bei jedem Laden selbst aus deinem myTischtennis-Profil.
  org: "BaTTV",
  groupId: "",        // leer = aus dem Profil lesen
  teamId: "",         // leer = aus dem Profil lesen
  delay: 150,          // Pause zwischen Abrufen (ms), schont den Server
  ttrCacheStunden: 72, // TTR-Werte von Spielern, die nicht demnächst dran sind, so lange wiederverwenden
  historySeasons: 6,   // wie viele frühere Saisons für den Direktvergleich geladen werden
  budget: 100000,      // Zeitbudget fürs Laden (ms) – danach wird mit dem Vorhandenen weitergemacht
};
// Welche gegnerischen Positionen angezeigt werden. null = automatisch
// (bei Position 1: Gegner 1–3). Beispiel für fest: [1, 2, 3]
const GEGNER_POSITIONEN = null;
const K = 16;          // TTR-Änderungskonstante (16 = Standard für Erwachsene mit vielen Spielen)
const CACHE_STUNDEN = 6;

// ---------- Speicher ----------
let fm;
try { fm = FileManager.iCloud(); fm.documentsDirectory(); } catch (e) { fm = FileManager.local(); }
const CACHE = fm.joinPath(fm.documentsDirectory(), "ttr-app-daten.json");
const NOTES_FILE = fm.joinPath(fm.documentsDirectory(), "ttr-notizen.json");
async function readNotes() {
  try {
    if (!fm.fileExists(NOTES_FILE)) return {};
    if (fm.isFileStoredIniCloud && fm.isFileStoredIniCloud(NOTES_FILE) && !fm.isFileDownloaded(NOTES_FILE)) await fm.downloadFileFromiCloud(NOTES_FILE);
    return JSON.parse(fm.readString(NOTES_FILE));
  } catch (e) { return {}; }
}
function readCache() {
  try {
    if (!fm.fileExists(CACHE)) return null;
    if (fm.isFileStoredIniCloud && fm.isFileStoredIniCloud(CACHE) && !fm.isFileDownloaded(CACHE)) return null;
    return JSON.parse(fm.readString(CACHE));
  } catch (e) { return null; }
}

// ---------- TTR-Mathematik ----------
const chance = (me, opp) => 1 / (1 + Math.pow(10, (opp - me) / 150));
const plusSieg = (me, opp) => Math.round((1 - chance(me, opp)) * K);
const minusNiederlage = (me, opp) => Math.round(-chance(me, opp) * K);

// ---------- Datenabruf (läuft im eingeloggten myTischtennis-Fenster) ----------
async function scrape(cfg) {
  const t0 = Date.now();
  const over = f => Date.now() - t0 > (cfg.budget || 100000) * f;
  async function pool(items, n, fn) {
    const q = items.slice();
    await Promise.all(Array.from({ length: n }, async () => { while (q.length) await fn(q.shift()); }));
  }
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const log = [];
  let requests = 0;
  async function getHtml(path) {
    requests++;
    const r = await fetch(path, { credentials: "include" });
    await sleep(cfg.delay);
    if (!r.ok) throw new Error("HTTP " + r.status + " bei " + path);
    return r.text();
  }
  function loaderData(html) {
    const key = "window.__remixContext = ";
    const s = html.indexOf(key);
    if (s < 0) throw new Error("Keine Seitendaten gefunden");
    const e = html.indexOf("</script>", s);
    let t = html.slice(s + key.length, e).trim();
    if (t.endsWith(";")) t = t.slice(0, -1);
    return JSON.parse(t).state.loaderData;
  }
  const route = (ld, part) => { const k = Object.keys(ld).find(k => k.includes(part)); return k ? ld[k] : null; };
  const norm = s => (s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/[^a-zß]+/g, " ").trim().split(/\s+/).filter(Boolean).sort().join(" ");
  function portraitLinks(html) {
    const doc = new DOMParser().parseFromString(html, "text/html");
    const m = {};
    doc.querySelectorAll('a[href*="spielerportrait"]').forEach(a => {
      const n = norm(a.textContent);
      if (n && !m[n]) m[n] = a.getAttribute("href");
    });
    return m;
  }
  // Spielerportrait laden; bei Code 449 ("Please try again") bis zu 3x neu versuchen
  async function portrait(path) {
    let d = null;
    for (let i = 0; i < 3; i++) {
      d = route(loaderData(await getHtml(path)), "spielerportrait");
      if (d && d.data) return d;
      const code = d && d.playerPortraitError && Number(d.playerPortraitError.code);
      if (code !== 449) return d;
      await sleep(800 + i * 700);
    }
    return d;
  }
  const slug = n => encodeURIComponent(n.replace(/\//g, "--").replace(/ /g, "_"));
  // Fortschritt an die Anzeige melden (Browser/App: Ladebildschirm; Scriptable: ohne Wirkung)
  const progress = (msg, pct) => {
    try { window.__ttrProg = { msg, pct }; } catch (e) { }
    try { if (typeof window !== "undefined" && window.dispatchEvent) window.dispatchEvent(new CustomEvent("ttr-progress", { detail: { msg, pct } })); } catch (e) { }
  };
  const walkMeetings = ld => {
    const found = [];
    const walk = o => {
      if (Array.isArray(o)) o.forEach(walk);
      else if (o && typeof o === "object") {
        if (o.team_home_id && (o.team_away_id || o.team_guest_id) && o.date) found.push(o);
        else for (const k in o) if (k !== "root") walk(o[k]);
      }
    };
    for (const k in ld) if (k !== "root") walk(ld[k]);
    const seen = new Set();
    return found.filter(m => { const k = m.meeting_id || (m.date + m.team_home_id); if (seen.has(k)) return false; seen.add(k); return true; });
  };
  const mapMeeting = (m, comp) => ({
    comp, id: String(m.meeting_id || ""), date: m.date,
    home: m.team_home || m.team_home_name || "", away: m.team_away || m.team_guest || m.team_away_name || "",
    homeId: String(m.team_home_id), awayId: String(m.team_away_id || m.team_guest_id),
    won: m.matches_won, lost: m.matches_lost, done: m.is_meeting_complete === true || m.state === "done",
    hall: m.location ? `${m.location.label}, ${m.location.city}` : "", round: m.round_name || m.round || "",
  });

  progress("Verbinde mit deinem myTischtennis-Profil …", 3);
  // 0) Aktuelle Mannschaft, Liga und Saison aus deinem Profil lesen
  //    (dadurch passt sich die App bei neuer Saison oder Ligawechsel selbst an)
  let user = null;
  try {
    const up = loaderData(await getHtml("/click-tt")).root.userProfile;
    user = up && (up.user || up);
  } catch (e) { log.push("Profil: " + e.message); }
  if (!user) throw new Error("LOGIN");
  if (!user.clicktt_team_1_id && !cfg.teamId) throw new Error("In deinem myTischtennis-Profil ist keine Mannschaft hinterlegt.");
  const now = new Date();
  const y = now.getMonth() >= 6 ? now.getFullYear() % 100 : now.getFullYear() % 100 - 1;
  const pad = n => String(n).padStart(2, "0");
  let season = `${pad(y)}/${pad(y + 1)}`;
  const groupId = String(user.clicktt_group_1_id || cfg.groupId);
  const fav = (user.favourite_leagues || []).find(l => String(l.group_id) === groupId);
  if (fav && fav.season) season = fav.season;
  const org = (user.organization && user.organization.short) || (fav && fav.organization_short) || cfg.org;
  cfg.teamId = String(user.clicktt_team_1_id || cfg.teamId);
  cfg.group = `/click-tt/${org}/${season.replace("/", "--")}/ligen/-/gruppe/${groupId}`;
  const myName = `${user.firstname} ${user.lastname}`;
  const clubName = (user.club && user.club.name) || "";
  const extraTeams = [2, 3, 4].map(n => ({ team: user["clicktt_team_" + n + "_id"], group: user["clicktt_group_" + n + "_id"] }))
    .filter(x => x.team && x.group && String(x.team) !== cfg.teamId);
  user = null; // keine weiteren Profildaten behalten

  // 1) Spielplan + Tabelle
  progress("Lade Spielplan und Tabelle …", 8);
  const planHtml = await getHtml(`${cfg.group}/mannschaft/${cfg.teamId}/Team/spielplan/gesamt`);
  const plan = route(loaderData(planHtml), "spielplan.$filter").data;
  const leagueName = (plan.head_infos && plan.head_infos.league_name) || "";
  const meetings = [];
  for (const day of (plan.meetings_excerpt && plan.meetings_excerpt.meetings) || [])
    for (const d in day) for (const m of day[d]) meetings.push({
      id: m.meeting_id, date: m.date, home: m.team_home, away: m.team_away,
      homeId: m.team_home_id, awayId: m.team_away_id,
      won: m.matches_won, lost: m.matches_lost,
      done: m.is_meeting_complete === true || m.state === "done",
      hall: m.location ? `${m.location.label}, ${m.location.city}` : "",
    });
  const table = (plan.table || []).map(t => ({ rank: t.table_rank, name: t.team_name, id: t.team_id,
    pts: `${t.points_won}:${t.points_lost}`, games: `${t.matches_won}:${t.matches_lost}`,
    pw: +t.points_won, pl: +t.points_lost, mw: +t.matches_won, ml: +t.matches_lost }));

  progress("Lade den Spielplan der ganzen Liga …", 12);
  // 1b) Spielplan der ganzen Liga (für die Tabellen-Prognose)
  let league = [];
  try {
    const ld = loaderData(await getHtml(`${cfg.group}/spielplan/gesamt`));
    const found = [];
    const walk = o => {
      if (Array.isArray(o)) o.forEach(walk);
      else if (o && typeof o === "object") {
        if (o.team_home_id && o.team_away_id && o.date) found.push(o);
        else for (const k in o) if (k !== "root") walk(o[k]);
      }
    };
    for (const k in ld) if (k !== "root") walk(ld[k]);
    const seenM = new Set();
    league = found.filter(m => { const k = m.meeting_id || (m.date + m.team_home_id); if (seenM.has(k)) return false; seenM.add(k); return true; })
      .map(m => ({ homeId: String(m.team_home_id), awayId: String(m.team_away_id), date: m.date,
        done: m.is_meeting_complete === true || m.state === "done",
        hs: m.matches_won != null ? +m.matches_won : null, as: m.matches_lost != null ? +m.matches_lost : null }));
  } catch (e) { log.push("Liga-Spielplan: " + e.message); }

  // 1c) Spielbericht des letzten Spieltags (für den Spieltagsrückblick)
  let lastReport = null;
  const lastDone = meetings.filter(m => m.done).sort((a, b) => b.date.localeCompare(a.date))[0];
  if (lastDone) {
    try {
      const r = route(loaderData(await getHtml(`${cfg.group}/spielbericht/${lastDone.id}/-`)), "spielbericht");
      const mr = r && r.meetingReport;
      const pl = x => x ? { id: x.person_id, name: `${x.firstname} ${x.lastname}` } : null;
      if (mr && mr.match) lastReport = {
        id: lastDone.id, date: mr.start_date || lastDone.date, home: mr.team_home, away: mr.team_guest,
        homeId: String(mr.team_home_id), awayId: String(mr.team_guest_id),
        mh: mr.matches_home, mg: mr.matches_guest,
        games: mr.match.map(g => {
          const sets = [];
          for (let i = 1; i <= 5; i++) if (g["set" + i + "_home"] || g["set" + i + "_guest"]) sets.push(`${g["set" + i + "_home"]}:${g["set" + i + "_guest"]}`);
          return { type: g.game_type, name: g.match_name, sh: g.sets_home, sg: g.sets_guest, sets,
            home: [pl(g.mm_player11), pl(g.mm_player12)].filter(Boolean), guest: [pl(g.mm_player21), pl(g.mm_player22)].filter(Boolean) };
        }),
      };
    } catch (e) { log.push("Spielbericht: " + e.message); }
  }

  progress("Lade dein Spielerportrait …", 18);
  // 2) Eigenes Portrait (Link aus der eigenen Mannschaftsseite)
  let myPortrait = null;
  try {
    const ownHtml = await getHtml(`${cfg.group}/mannschaft/${cfg.teamId}/Team/spielerbilanzen/gesamt`);
    myPortrait = portraitLinks(ownHtml)[norm(myName)] || null;
  } catch (e) { log.push("Eigene Mannschaftsseite: " + e.message); }
  if (!myPortrait) throw new Error(`${myName} wurde in der Mannschaftsaufstellung nicht gefunden.`);
  const extract = (data, seasonLabel) => {
    const out = [];
    for (const tr of (data && data.team_results) || []) {
      for (const key of ["match_statistics_firstround", "match_statistics_secondround"])
        for (const x of tr[key] || []) out.push({
          season: tr.season || seasonLabel, league: tr.group_name || "", groupId: String(tr.group_id || ""),
          date: x.match_date, pos: x.match_name, oppId: x.opponent_id,
          opp: `${x.opponent_firstname} ${x.opponent_lastname}`, oppTeam: x.opponent_team, oppTeamId: x.opponent_team_id,
          sets: x.total_set_result, setDetails: (x.set_results || []).filter(s => s !== "0:0"),
        });
    }
    return out;
  };
  const meRoute = await portrait(myPortrait);
  if (!meRoute || !meRoute.data) throw new Error("Dein Spielerportrait konnte nicht geladen werden (" + myPortrait + ").");
  const me = meRoute.data.player_infos;
  const myMatches = extract(meRoute.data, season);
  let myPos = 1;
  for (const tr of meRoute.data.team_results || [])
    if (tr.match_statistics_total && tr.match_statistics_total.player_rank) myPos = tr.match_statistics_total.player_rank;

  progress("Lade frühere Saisons für die Direktvergleiche …", 22);
  // 2b) Frühere Saisons für die Direktvergleiche (einmal geladen, danach gespeichert)
  const history = (cfg.history && cfg.history.param === "path") ? cfg.history : { done: [], matches: [], param: null };
  const allSeasons = (((meRoute.filters || meRoute.data.filters || {}).seasons) || []).map(x => x.season);
  const curShort = season;
  const isCurrent = s => s === curShort || s === "P " + curShort;
  const wanted = allSeasons.filter(s => !isCurrent(s)).slice(0, 2 * cfg.historySeasons);
  // myTischtennis wechselt die Saison über den Pfad: /click-tt/<Verband>/<Saison>/spieler/<ID>/spielerportrait/single
  const pid = (myPortrait.match(/spieler\/([^/]+)\/spielerportrait/) || [])[1];
  const seasonUrl = s => s.replace(/^P /, "P_").replace("/", "--");
  const normS = s => String(s || "").replace("--", "/").replace(/^P_/, "P ");
  async function loadSeason(s) {
    if (!pid) { log.push("Keine Spieler-ID für ältere Saisons"); return null; }
    try {
      const d = await portrait(`/click-tt/${org}/${seasonUrl(s)}/spieler/${pid}/spielerportrait/single`);
      if (!d || !d.data) { log.push(`Saison ${s}: keine Daten${d && d.playerPortraitError ? " (Code " + d.playerPortraitError.code + ")" : ""}`); return null; }
      const tr = d.data.team_results || [];
      if (normS(d.season) !== s && !tr.some(t => normS(t.season) === s)) { log.push(`Saison ${s}: Seite lieferte ${d.season}`); return null; }
      history.param = "path";
      return extract(d.data, s);
    } catch (e) { log.push(`Saison ${s}: ${e.message}`); return null; }
  }
  let histOk = true, histCut = false;
  await pool(wanted.filter(s => !history.done.includes(s)), 3, async s => {
    if (over(0.3)) { histCut = true; return; }
    const res = await loadSeason(s);
    if (res === null) { histOk = false; return; }
    history.matches.push(...res);
    history.done.push(s);
  });
  if (histCut) log.push("Ältere Saisons werden beim nächsten Laden ergänzt");
  history.complete = wanted.every(x => history.done.includes(x));
  if (!histOk) log.push(history.done.length ? "Einzelne ältere Saisons konnten nicht geladen werden" : "Ältere Saisons konnten nicht geladen werden – Direktvergleich nur mit dieser Saison");
  // aktuelle Pokal-Saison immer frisch
  let pokal = [];
  if (allSeasons.includes("P " + curShort)) pokal = (await loadSeason("P " + curShort)) || [];

  // 2d) Vereinschronik: unsere Mannschaften früherer Saisons (Aufstellung, Bilanzen, Endplatz).
  //     Wird einmal geladen und dann gespeichert.
  progress("Lade die Vereinschronik …", 26);
  const chronik = (cfg.chronik && cfg.chronik.v === 1) ? cfg.chronik : { v: 1, seasons: {}, tried: {} };
  chronik.tried = chronik.tried || {};
  const clubKey0 = norm(clubName);
  // leere Saisons (z. B. abgebrochen) höchstens einmal pro Woche neu versuchen
  for (const s of wanted.filter(x => !/^P /.test(x) && !chronik.seasons[x] && !(chronik.tried[x] > Date.now() - 7 * 864e5))) {
    if (over(0.4) || !pid) break;
    try {
      const d = await portrait(`/click-tt/${org}/${seasonUrl(s)}/spieler/${pid}/spielerportrait/single`);
      if (!d || !d.data) continue;
      const entries = [];
      for (const tr of (d.data.team_results || []).filter(t => !t.season || normS(t.season) === s)) {
        const ms = [...(tr.match_statistics_firstround || []), ...(tr.match_statistics_secondround || [])];
        const mid = (ms.find(x => x.meeting_id) || {}).meeting_id;
        if (!mid || !tr.group_id) continue;
        const grp = `/click-tt/${org}/${seasonUrl(s)}/ligen/-/gruppe/${tr.group_id}`;
        const rep = route(loaderData(await getHtml(`${grp}/spielbericht/${mid}/-`)), "spielbericht");
        const mr = rep && rep.meetingReport;
        if (!mr) continue;
        const homeOurs = norm(mr.team_home).startsWith(clubKey0);
        const tid = String(homeOurs ? mr.team_home_id : mr.team_guest_id), tname = homeOurs ? mr.team_home : mr.team_guest;
        const e = { league: tr.group_name || "", team: tname, rank: null, pts: "", games: "", teams: 0, players: [], doubles: [] };
        try {
          const pl = route(loaderData(await getHtml(`${grp}/mannschaft/${tid}/Team/spielplan/gesamt`)), "spielplan.$filter");
          const tab = (pl && pl.data && pl.data.table) || [];
          const row = tab.find(t => String(t.team_id) === tid);
          e.teams = tab.length;
          if (row) { e.rank = row.table_rank; e.pts = `${row.points_won}:${row.points_lost}`; e.games = `${row.matches_won}:${row.matches_lost}`; }
        } catch (x) { }
        try {
          const bd = route(loaderData(await getHtml(`${grp}/mannschaft/${tid}/Team/spielerbilanzen/gesamt`)), "spielerbilanzen").data;
          const sheet = bd.balancesheet && bd.balancesheet[0];
          const names = {};
          e.players = ((sheet && sheet.single_player_statistics) || []).map(p => {
            names[p.player_id] = `${p.player_firstname} ${p.player_lastname}`;
            return { id: p.player_id, name: names[p.player_id], pos: +p.player_rank, teamNr: +p.team_number, won: +p.points_won, lost: +p.points_lost, einsaetze: +p.meeting_count };
          });
          e.doubles = ((sheet && sheet.double_player_statistics) || []).map(x => ({
            a: names[x.id_player_1] || `${x.player1_firstname || ""} ${x.player1_lastname || ""}`.trim(),
            b: names[x.id_player_2] || `${x.player2_firstname || ""} ${x.player2_lastname || ""}`.trim(),
            n: +x.meeting_count, w: +x.points_won, l: +x.points_lost }));
        } catch (x) { }
        entries.push(e);
      }
      if (entries.length) chronik.seasons[s] = entries; else chronik.tried[s] = Date.now();
    } catch (e) { log.push(`Chronik ${s}: ${e.message}`); }
  }

  // 2c) Alle weiteren Wettbewerbe: Pokal (Mein Verein / eigene Pokalspiele) und weitere Mannschaften
  progress("Suche Pokal und weitere Wettbewerbe …", 30);
  const comps = [];
  const cupGroups = [];
  try {
    const ms = route(loaderData(await getHtml("/myspieltag")), "myspieltag");
    const clubSec = ((ms && ms.sections) || []).find(x => x.id === "club");
    const groups = (clubSec && clubSec.groups) || [];
    const mine = groups.find(g => g.id === "club-" + cfg.teamId);
    const cat = mine && mine.category;
    for (const g of groups) if (g.competition && (!cat || g.category === cat)) {
      const href = (g.links || []).map(l => l.href).find(h => /gruppe\/\d+/.test(h || ""));
      if (href) cupGroups.push({ name: g.competition, teamId: String(g.id).replace("club-", ""), href, groupId: (href.match(/gruppe\/(\d+)/) || [])[1] });
    }
  } catch (e) { log.push("Pokal (mySpieltag): " + e.message); }
  for (const gid of [...new Set(pokal.map(x => x.groupId).filter(Boolean))]) if (!cupGroups.some(g => g.groupId === gid)) {
    const cupLeague = (pokal.find(x => x.groupId === gid) || {}).league || "Pokal";
    cupGroups.push({ name: cupLeague, teamId: null, groupId: gid,
      href: `/click-tt/${org}/${seasonUrl("P " + curShort)}/pokalspiele/-/gruppe/${gid}/spielplan/gesamt` });
  }
  const clubKey = norm(clubName);
  for (const g of cupGroups) {
    try {
      const href = g.href.replace(/\/(tabelle|spielplan)\/[^/]+$/, "") + "/spielplan/gesamt";
      const ms = walkMeetings(loaderData(await getHtml(href)));
      const ours = ms.filter(m => g.teamId ? (String(m.team_home_id) === g.teamId || String(m.team_away_id || m.team_guest_id) === g.teamId)
        : [m.team_home, m.team_away || m.team_guest].some(n => norm(n).startsWith(clubKey)));
      comps.push({ kind: "Pokal", name: g.name, groupId: g.groupId, teamId: g.teamId, meetings: ours.map(m => mapMeeting(m, "Pokal")) });
    } catch (e) { log.push(`${g.name}: ${e.message}`); }
  }
  for (const x of extraTeams) {
    try {
      const ld = loaderData(await getHtml(`/click-tt/${org}/${season.replace("/", "--")}/ligen/-/gruppe/${x.group}/mannschaft/${x.team}/Team/spielplan/gesamt`));
      const sp = route(ld, "spielplan.$filter");
      const name = (sp && sp.data && sp.data.head_infos && sp.data.head_infos.league_name) || "Weitere Mannschaft";
      comps.push({ kind: "Liga", name, groupId: String(x.group), teamId: String(x.team),
        meetings: walkMeetings(ld).filter(m => String(m.team_home_id) === String(x.team) || String(m.team_away_id || m.team_guest_id) === String(x.team)).map(m => mapMeeting(m, "Liga")) });
    } catch (e) { log.push("Weitere Mannschaft: " + e.message); }
  }
  progress("Lade Aufstellungen aller Mannschaften …", 40);

  // 3) Mannschaften, die wir brauchen: kommende Gegner + bisherige Gegner
  const teamsNeeded = {};
  for (const m of meetings) if (!m.done) {
    const opp = m.homeId === cfg.teamId ? [m.awayId, m.away] : [m.homeId, m.home];
    teamsNeeded[opp[0]] = opp[1];
  }
  for (const x of myMatches) teamsNeeded[x.oppTeamId] = x.oppTeam;
  for (const t of table) teamsNeeded[t.id] = t.name; // alle Teams (für die Prognose)

  const teams = {};
  const players = {};
  // Spielerbilanzen einer Mannschaft lesen (Liga oder Pokal)
  function parseBilanz(html, id, name, extra) {
    const d = route(loaderData(html), "spielerbilanzen").data;
    const sheet = d.balancesheet && d.balancesheet[0];
    const list = ((sheet && sheet.single_player_statistics) || []).map(p => ({
      id: p.player_id, name: `${p.player_firstname} ${p.player_lastname}`, pos: +p.player_rank,
      teamNr: +p.team_number, won: +p.points_won, lost: +p.points_lost, einsaetze: +p.meeting_count,
    }));
    if (!list.length) return false;
    const counts = {};
    list.forEach(p => counts[p.teamNr] = (counts[p.teamNr] || 0) + 1);
    const stamm = +Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0];
    const links = portraitLinks(html);
    list.forEach(p => { p.stamm = p.teamNr === stamm; p.href = links[norm(p.name)] || null; if (!players[p.id]) players[p.id] = p; });
    const doubles = ((sheet && sheet.double_player_statistics) || []).map(x => ({
      a: x.id_player_1, b: x.id_player_2, n: +x.meeting_count, w: +x.points_won, l: +x.points_lost }));
    teams[id] = { name, players: list.map(p => p.id), doubles, ...(extra || {}) };
    return true;
  }
  await pool(Object.entries(teamsNeeded), 4, async ([id, name]) => {
    try {
      const html = await getHtml(`${cfg.group}/mannschaft/${id}/${slug(name)}/spielerbilanzen/gesamt`);
      if (!parseBilanz(html, id, name)) teams[id] = { name, players: [], doubles: [] };
    } catch (e) { log.push(`Team ${name}: ${e.message}`); }
  });
  // 3b) Pokalgegner: wer hat für sie im Pokal gespielt? (Bilanz aus der Pokalgruppe)
  const cupOpp = [];
  for (const c of comps.filter(c => c.kind === "Pokal")) {
    const g = cupGroups.find(x => x.groupId === c.groupId);
    if (!g) continue;
    const base = g.href.replace(/\/(tabelle|spielplan)\/[^/]+$/, "");
    for (const m of c.meetings.filter(m => !m.done).sort((a, b) => a.date.localeCompare(b.date)).slice(0, 2)) {
      const ourHome = c.teamId ? m.homeId === c.teamId : norm(m.home).startsWith(clubKey);
      const oid = ourHome ? m.awayId : m.homeId, oname = ourHome ? m.away : m.home;
      if (!oid || teams[oid]) continue;
      let ok = false;
      for (const u of [`${base}/mannschaft/${oid}/${slug(oname)}/spielerbilanzen/gesamt`, `${base.replace("/pokalspiele/", "/ligen/")}/mannschaft/${oid}/${slug(oname)}/spielerbilanzen/gesamt`]) {
        try { if (parseBilanz(await getHtml(u), oid, oname, { cup: true })) { ok = true; cupOpp.push(oid); break; } } catch (e) { }
      }
      if (!ok) log.push(`Pokalgegner ${oname}: Aufstellung nicht gefunden`);
    }
  }
  // 4) TTR-Werte holen – nur für kommende Gegner und deine bisherigen Gegner,
  //    jeweils 4 Abrufe gleichzeitig
  // Reihenfolge = Wichtigkeit: nächste Gegner, bisherige Gegner, dann Top 4 aller Teams (Prognose)
  const need = new Set();
  for (const m of meetings.filter(m => !m.done).sort((a, b) => a.date.localeCompare(b.date))) {
    const oppId = m.homeId === cfg.teamId ? m.awayId : m.homeId;
    ((teams[oppId] && teams[oppId].players) || []).forEach(id => need.add(id));
  }
  for (const oid of cupOpp) teams[oid].players.forEach(id => need.add(id)); // Pokalgegner
  ((teams[cfg.teamId] && teams[cfg.teamId].players) || []).forEach(id => need.add(id)); // eigenes Team
  if (lastReport) for (const g of lastReport.games) for (const p of [...g.home, ...g.guest]) if (players[p.id]) need.add(p.id);
  myMatches.forEach(x => need.add(x.oppId));
  for (const t of Object.values(teams))
    t.players.map(id => players[id]).filter(p => p.stamm).sort((a, b) => a.pos - b.pos).slice(0, 4).forEach(p => need.add(p.id));
  // Immer frisch: Gegner der nächsten 2 Spieltage + eigenes Team. Alle anderen: Wert vom letzten Laden
  // wiederverwenden, wenn er jünger als cfg.ttrCacheStunden ist (spart viele Abrufe).
  const fresh = new Set([...((teams[cfg.teamId] && teams[cfg.teamId].players) || []), ...cupOpp.flatMap(oid => teams[oid].players)]);
  for (const m of meetings.filter(m => !m.done).sort((a, b) => a.date.localeCompare(b.date)).slice(0, 2)) {
    const oppId = m.homeId === cfg.teamId ? m.awayId : m.homeId;
    ((teams[oppId] && teams[oppId].players) || []).forEach(id => fresh.add(id));
  }
  const prevTtr = cfg.prevTtr || {}, prevAt = cfg.prevTtrAt || {};
  const ttr = {}, ttrAt = {};
  let reused = 0;
  const queue = [...need].map(id => players[id]).filter(Boolean).filter(p => {
    const age = prevAt[p.id] ? (Date.now() - new Date(prevAt[p.id]).getTime()) / 36e5 : Infinity;
    if (!fresh.has(p.id) && prevTtr[p.id] && age < (cfg.ttrCacheStunden || 72)) {
      ttr[p.id] = prevTtr[p.id]; ttrAt[p.id] = prevAt[p.id]; reused++; return false;
    }
    return true;
  });
  let ttrCut = false, ttrDone = 0;
  const ttrTotal = queue.length;
  progress(`Lade TTR-Werte (0/${ttrTotal}) …`, 50);
  async function worker() {
    while (queue.length) {
      if (over(0.9)) { ttrCut = true; break; }
      const p = queue.shift();
      ttrDone++;
      progress(`Lade TTR-Werte (${ttrDone}/${ttrTotal}) …`, 50 + Math.round(35 * ttrDone / Math.max(1, ttrTotal)));
      if (!p.href) { log.push(`Kein Portrait-Link: ${p.name}`); continue; }
      try {
        const d = await portrait(p.href);
        if (d && d.data && d.data.player_infos) { ttr[p.id] = { ttr: d.data.player_infos.ttr, qttr: d.data.player_infos.qttr }; ttrAt[p.id] = new Date().toISOString(); }
      } catch (e) { log.push(`TTR ${p.name}: ${e.message}`); }
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()]);
  if (ttrCut) log.push("Zeitlimit: nicht alle TTR-Werte geladen – beim nächsten Laden nochmal versuchen");
  progress("Lade die Spielhistorie deiner Mitspieler …", 88);
  // 5) Spielhistorie der Mitspieler vom letzten Spieltag (für Fakten im Spielbericht).
  //    Ältere Saisons werden einmal geladen und dann gespeichert.
  const mates = {};
  const prevMates = cfg.mates || {};
  if (lastReport) {
    const ourSide = lastReport.homeId === cfg.teamId ? "home" : "guest";
    // alle gemeldeten Spieler, auch ohne Einsatz in dieser Saison
    const regulars = ((teams[cfg.teamId] && teams[cfg.teamId].players) || []).filter(id => players[id]);
    const ids = [...new Set([...lastReport.games.flatMap(g => g[ourSide].map(p => p.id)), ...regulars])]
      .filter(id => players[id] && players[id].href && players[id].name !== myName);
    await pool(ids, 3, async id => {
      if (over(0.92)) { if (prevMates[id]) mates[id] = prevMates[id]; return; }
      try {
        const href = players[id].href, have = prevMates[id] || {};
        const pidX = (href.match(/spieler\/([^/]+)\/spielerportrait/) || [])[1];
        const d0 = await portrait(href);
        if (!d0 || !d0.data) { if (prevMates[id]) mates[id] = prevMates[id]; return; }
        const out = { matches: extract(d0.data, season), done: (have.done || []).slice(), hist: (have.hist || []).slice() };
        if (d0.data.player_infos) { ttr[id] = { ttr: d0.data.player_infos.ttr, qttr: d0.data.player_infos.qttr }; ttrAt[id] = new Date().toISOString(); }
        const seasons = ((d0.filters || {}).seasons || []).map(x => x.season).filter(x => !isCurrent(x)).slice(0, 2 * cfg.historySeasons);
        for (const ss of seasons) {
          if (out.done.includes(ss) || over(0.92)) continue;
          try {
            const d = await portrait(`/click-tt/${org}/${seasonUrl(ss)}/spieler/${pidX}/spielerportrait/single`);
            const tr = (d && d.data && d.data.team_results) || [];
            if (d && d.data && (normS(d.season) === ss || tr.some(t => normS(t.season) === ss))) { out.hist.push(...extract(d.data, ss)); out.done.push(ss); }
          } catch (e) { }
        }
        out.complete = seasons.every(x => out.done.includes(x));
        mates[id] = out;
      } catch (e) { if (prevMates[id]) mates[id] = prevMates[id]; }
    });
  }
  // gespeicherte Historien anderer Mitspieler behalten
  for (const id in prevMates) if (!mates[id]) mates[id] = prevMates[id];

  progress("Fertig – baue deine Auswertung …", 100);
  log.push(`Geladen in ${Math.round((Date.now() - t0) / 1000)} s · ${requests} Abrufe · ${reused} TTR-Werte wiederverwendet`);
  const ownLinks = {};
  ((teams[cfg.teamId] && teams[cfg.teamId].players) || []).forEach(id => { if (players[id] && players[id].href) ownLinks[id] = players[id].href; });
  for (const p of Object.values(players)) delete p.href;

  return {
    updated: new Date().toISOString(),
    me: { name: `${me.firstname} ${me.lastname}`, ttr: me.ttr, qttr: me.qttr, pos: myPos },
    teamId: cfg.teamId, clubName, leagueName, season, org, ownLinks,
    ttrAt, mates, chronik, comps, meetings, league, table, myMatches, pokal, lastReport, history, teams, players, ttr, log,
  };
}

// ---------- Daten eines Mitspielers (für "Für Mitspieler teilen") ----------
async function scrapePlayer(cfg, href) {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function getHtml(path) {
    const r = await fetch(path, { credentials: "include" });
    await sleep(cfg.delay);
    if (!r.ok) throw new Error("HTTP " + r.status + " bei " + path);
    return r.text();
  }
  function loaderData(html) {
    const key = "window.__remixContext = ";
    const s = html.indexOf(key);
    if (s < 0) throw new Error("Keine Seitendaten gefunden");
    let t = html.slice(s + key.length, html.indexOf("</script>", s)).trim();
    if (t.endsWith(";")) t = t.slice(0, -1);
    return JSON.parse(t).state.loaderData;
  }
  const route = (ld, part) => { const k = Object.keys(ld).find(k => k.includes(part)); return k ? ld[k] : null; };
  async function portrait(path) {
    let d = null;
    for (let i = 0; i < 4; i++) {
      d = route(loaderData(await getHtml(path)), "spielerportrait");
      if (d && d.data) return d;
      if (!(d && d.playerPortraitError && Number(d.playerPortraitError.code) === 449)) return d;
      await sleep(1200 + i * 800);
    }
    return d;
  }
  const extract = (data, seasonLabel) => {
    const out = [];
    for (const tr of (data && data.team_results) || [])
      for (const key of ["match_statistics_firstround", "match_statistics_secondround"])
        for (const x of tr[key] || []) out.push({
          season: tr.season || seasonLabel, league: tr.group_name || "", groupId: String(tr.group_id || ""),
          date: x.match_date, pos: x.match_name, oppId: x.opponent_id,
          opp: `${x.opponent_firstname} ${x.opponent_lastname}`, oppTeam: x.opponent_team, oppTeamId: x.opponent_team_id,
          sets: x.total_set_result, setDetails: (x.set_results || []).filter(s => s !== "0:0"),
        });
    return out;
  };
  const me = await portrait(href);
  if (!me || !me.data) throw new Error("Portrait des Mitspielers konnte nicht geladen werden.");
  const info = me.data.player_infos;
  let pos = 1;
  for (const tr of me.data.team_results || [])
    if (tr.match_statistics_total && tr.match_statistics_total.player_rank) pos = tr.match_statistics_total.player_rank;
  const pid = (href.match(/spieler\/([^/]+)\/spielerportrait/) || [])[1];
  const seasonUrl = s => s.replace(/^P /, "P_").replace("/", "--");
  const normS = s => String(s || "").replace("--", "/").replace(/^P_/, "P ");
  const all = ((me.filters || {}).seasons || []).map(x => x.season);
  const isCur = s => s === cfg.season || s === "P " + cfg.season;
  const history = { done: [], matches: [], param: "path" };
  let pokal = [];
  for (const s of all.filter(s => !isCur(s)).slice(0, 2 * cfg.historySeasons).concat(all.includes("P " + cfg.season) ? ["P " + cfg.season] : [])) {
    try {
      const d = await portrait(`/click-tt/${cfg.org}/${seasonUrl(s)}/spieler/${pid}/spielerportrait/single`);
      if (!d || !d.data) continue;
      const tr = d.data.team_results || [];
      if (normS(d.season) !== s && !tr.some(t => normS(t.season) === s)) continue;
      if (isCur(s)) pokal = extract(d.data, s);
      else { history.matches.push(...extract(d.data, s)); history.done.push(s); }
    } catch (e) { }
  }
  return { me: { name: `${info.firstname} ${info.lastname}`, ttr: info.ttr, qttr: info.qttr, pos },
    myMatches: extract(me.data, cfg.season), history, pokal };
}

// ---------- Login prüfen / einloggen ----------
async function loggedIn(wv) {
  await wv.loadURL(CFG.base + "/click-tt");
  return await wv.evaluateJavaScript(
    "(()=>{try{return !!window.__remixContext.state.loaderData.root.userProfile}catch(e){return false}})()");
}
async function ensureLogin(wv) {
  if (await loggedIn(wv)) return true;
  const a = new Alert();
  a.title = "Login nötig";
  a.message = "Logg dich bei myTischtennis ein und tippe danach oben links auf „Fertig“. Der Login bleibt danach gespeichert.";
  a.addAction("Einloggen");
  a.addCancelAction("Abbrechen");
  if (await a.present() === -1) return false;
  await wv.loadURL(CFG.base + "/login");
  await wv.present(true);
  return await loggedIn(wv);
}

async function loadData(wv, quiet) {
  wv = wv || new WebView();
  if (quiet) { if (!(await loggedIn(wv))) throw new Error("LOGIN"); }
  else if (!(await ensureLogin(wv))) throw new Error("Nicht eingeloggt.");
  const prev = readCache();
  const cfg = { ...CFG, history: prev && prev.history ? prev.history : null,
    prevTtr: (prev && prev.ttr) || {}, prevTtrAt: (prev && prev.ttrAt) || {}, mates: (prev && prev.mates) || {}, chronik: (prev && prev.chronik) || null };
  const js = `Promise.race([
      (${scrape.toString()})(${JSON.stringify(cfg)}),
      new Promise((_, rej) => setTimeout(() => rej(new Error("Zeitüberschreitung – myTischtennis antwortet nicht. Bitte später nochmal versuchen.")), 170000))
    ])
    .then(r => completion(JSON.stringify(r)))
    .catch(e => completion(JSON.stringify({ error: e.message })));
    0;`; // letzte Zeile: einfacher Wert statt Promise, sonst meldet iOS "Nicht unterstützter Typ"
  const res = JSON.parse(await wv.evaluateJavaScript(js, true));
  if (res.error) throw new Error(res.error === "LOGIN" ? "Login abgelaufen – bitte App neu starten." : res.error);
  // fehlende TTR-Werte (z. B. wegen Zeitlimit) aus dem letzten Laden übernehmen
  if (prev && prev.ttr) for (const id in prev.ttr) if (!res.ttr[id]) { res.ttr[id] = prev.ttr[id]; if (prev.ttrAt && prev.ttrAt[id]) res.ttrAt[id] = prev.ttrAt[id]; }
  fm.writeString(CACHE, JSON.stringify(res));
  return res;
}

// ---------- Hilfsfunktionen Darstellung ----------
const esc = s => String(s == null ? "" : s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const fmtDate = iso => new Date(iso).toLocaleDateString("de-DE", { weekday: "short", day: "2-digit", month: "2-digit", timeZone: "Europe/Berlin" });
const fmtDateY = iso => new Date(iso).toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "2-digit", timeZone: "Europe/Berlin" });
const fmtTime = iso => new Date(iso).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Berlin" });
const pct = x => Math.round(x * 100) + " %";
const sign = n => (n > 0 ? "+" : n < 0 ? "−" : "±") + Math.abs(n);
const won = sets => { const [a, b] = sets.split(":").map(Number); return a > b; };
const norm0 = s => (s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const initials = n => n.split(" ").map(w => w[0]).slice(0, 2).join("").toUpperCase();

function likelyPositions(myPos) {
  if (GEGNER_POSITIONEN) return GEGNER_POSITIONEN;
  // Braunschweiger System: 1+2 spielen gegen 1+2, 3+4 gegen 3+4.
  // Fällt beim Gegner jemand aus, rückt der Nächste nach (3 bzw. 5).
  return myPos <= 2 ? [1, 2, 3] : [3, 4, 5];
}

function allMatches(D) {
  const seen = new Set(), out = [];
  for (const x of [...((D.history && D.history.matches) || []), ...(D.myMatches || []), ...(D.pokal || [])]) {
    const k = x.date + x.oppId + x.pos;
    if (!seen.has(k)) { seen.add(k); out.push(x); }
  }
  return out;
}

function h2h(D, id) {
  const list = allMatches(D).filter(x => x.oppId === id).sort((a, b) => b.date.localeCompare(a.date));
  const w = list.filter(x => won(x.sets)).length;
  return { list, w, l: list.length - w };
}

function upcomingInfo(D) {
  const me = D.me.ttr;
  const myPos = myLineupPos(D);
  const positions = likelyPositions(myPos);
  return D.meetings.filter(m => !m.done).sort((a, b) => a.date.localeCompare(b.date)).map(m => {
    const home = m.homeId === D.teamId;
    const oppId = home ? m.awayId : m.homeId;
    const team = D.teams[oppId] || { name: home ? m.away : m.home, players: [] };
    const rank = (D.table.find(t => t.id === oppId) || {}).rank;
    const enrich = p => {
      const t = D.ttr[p.id];
      return { ...p, ttr: t ? t.ttr : null, qttr: t ? t.qttr : null,
        chance: t ? chance(me, t.ttr) : null, plus: t ? plusSieg(me, t.ttr) : null, minus: t ? minusNiederlage(me, t.ttr) : null,
        h2h: h2h(D, p.id) };
    };
    // wahrscheinliche Aufstellung des Gegners aus seinen bisherigen Einsätzen
    const L = lineup(D, oppId, true).filter(p => D.players[p.id]);
    const likely = L.filter(p => positions.includes(p.lpos)).map(p => enrich({ ...p, pos: p.lpos, reserve: p.lpos === positions[2] && !GEGNER_POSITIONEN }));
    const others = team.players.map(id => D.players[id]).filter(p => p && !likely.some(l => l.id === p.id))
      .map(enrich).sort((a, b) => (b.einsaetze - a.einsaetze) || (a.pos - b.pos));
    // Braunschweiger System: Nr. 1+2 spielen gegen die gegnerischen Nr. 1+2, Nr. 3+4 gegen 3+4
    const block = myPos <= 2 ? [1, 2] : [3, 4];
    let pair = likely.filter(p => block.includes(p.pos) && p.ttr != null);
    if (pair.length < 2) pair = likely.filter(p => p.ttr != null).slice(0, 2);
    let szen = null;
    if (pair.length === 2) {
      const e = pair[0].chance + pair[1].chance;
      szen = [2, 1, 0].map(w => ({ w, d: Math.round((w - e) * K) }));
      szen.erwartet = e;
      szen.pair = pair;
    }
    return { m, home, team, rank, likely, others, szen };
  });
}

function seasonStats(D) {
  const me = D.me.ttr;
  const dayKey = iso => new Date(iso).toLocaleDateString("de-DE", { timeZone: "Europe/Berlin" });
  // Liga- und Pokalspiele dieser Saison (beide zählen für den TTR)
  const base = [...D.myMatches, ...(D.pokal || []).map(x => ({ ...x, cup: true }))].map(x => {
    const t = D.ttr[x.oppId];
    return { ...x, oppTtr: t ? t.ttr : null, win: won(x.sets), day: dayKey(x.date) };
  });
  // Spieltage von neu nach alt: dein TTR vor jedem Spieltag wird rückwärts aus dem heutigen Wert geschätzt
  const days = [...new Set(base.map(r => r.day))]
    .sort((x, y) => base.find(r => r.day === y).date.localeCompare(base.find(r => r.day === x).date));
  let after = me;
  const groups = days.map(day => {
    const ms = base.filter(r => r.day === day).sort((x, y) => x.pos.localeCompare(y.pos));
    let est = after, sum = 0;
    for (let i = 0; i < 2; i++) { // zweimal rechnen, damit der Schätzwert "vorher" stabil wird
      sum = ms.reduce((s, r) => s + (r.oppTtr == null ? 0 : ((r.win ? 1 : 0) - chance(est, r.oppTtr)) * K), 0);
      est = after - Math.round(sum);
    }
    ms.forEach(r => {
      r.myBefore = est;
      r.chance = r.oppTtr == null ? null : chance(est, r.oppTtr);
      r.delta = r.chance == null ? null : ((r.win ? 1 : 0) - r.chance) * K;
    });
    const g = { day, date: ms[0].date, team: ms[0].oppTeam, rows: ms, total: Math.round(sum), before: est, after,
      complete: ms.every(r => r.delta != null) };
    after = est;
    return g;
  });
  const rows = groups.flatMap(g => g.rows);
  const W = rows.filter(r => r.win).length;
  const withT = rows.filter(r => r.chance != null);
  const erw = withT.reduce((s, r) => s + r.chance, 0);
  const wT = withT.filter(r => r.win).length;
  const bil = list => `${list.filter(r => r.win).length}:${list.filter(r => !r.win).length}`;
  let sw = 0, sl = 0;
  rows.forEach(r => { const [a, b] = r.sets.split(":").map(Number); sw += a; sl += b; });
  return { rows, groups, W, L: rows.length - W, erw,
    seasonDelta: groups.reduce((s, g) => s + g.total, 0),
    stronger: bil(rows.filter(r => r.oppTtr != null && r.oppTtr > me)),
    weaker: bil(rows.filter(r => r.oppTtr != null && r.oppTtr <= me)),
    sets: `${sw}:${sl}`, five: bil(rows.filter(r => r.setDetails.length === 5)),
    diffPunkte: Math.round((wT - erw) * K) };
}

// ---------- Tabellen-Prognose (Simulation der Restsaison) ----------
function forecast(D, sims = 3000) {
  const rem = (D.league || []).filter(m => !m.done);
  if (!D.table.length || !(D.league || []).length) return null;
  // Plausibilität: Enthält der Spielplan nur unsere eigenen Spiele, ist er unvollständig
  if (rem.length && D.table.length > 3 && rem.every(m => m.homeId === D.teamId || m.awayId === D.teamId)) return null;
  const ids = D.table.map(t => t.id);
  // Aufstellung: die 4 besten Stammspieler mit TTR, fehlende Werte = Teamschnitt
  const lineupV = {};
  for (const id of ids) lineupV[id] = lineup(D, id).map(p => p.v);
  // Braunschweiger System: 2 Doppel + 8 Einzel
  const SINGLES = [[0, 0], [1, 1], [2, 2], [3, 3], [0, 1], [1, 0], [2, 3], [3, 2]];
  const games = rem.filter(m => lineupV[m.homeId] && lineupV[m.awayId]);
  const gauss = () => Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());
  const n = ids.length;
  const rankCount = {}, ptsSum = {};
  ids.forEach(id => { rankCount[id] = new Array(n).fill(0); ptsSum[id] = 0; });
  for (let s = 0; s < sims; s++) {
    const st = {}, form = {};
    D.table.forEach(t => { st[t.id] = { p: t.pw - t.pl, pw: t.pw, d: t.mw - t.ml }; form[t.id] = gauss() * 60; });
    // Ausfälle: jeder Stammspieler fehlt mit 15 % und wird durch einen schwächeren Ersatz ersetzt
    const lineupFor = id => {
      const L = lineupV[id], avg = L.reduce((a, b) => a + b, 0) / 4;
      return L.map(v => Math.random() < 0.15 ? avg - 80 + gauss() * 60 : v).sort((a, b) => b - a);
    };
    for (const m of games) {
      // Unsicherheit: Saisonform (±60) und Tagesform pro Spiel (±80)
      const oh = form[m.homeId] + gauss() * 80, oa = form[m.awayId] + gauss() * 80;
      const H = lineupFor(m.homeId).map(v => v + oh), A = lineupFor(m.awayId).map(v => v + oa);
      let w = 0;
      for (const [h, a] of SINGLES) if (Math.random() < chance(H[h], A[a])) w++;
      if (Math.random() < chance((H[0] + H[1]) / 2, (A[0] + A[1]) / 2)) w++;
      if (Math.random() < chance((H[2] + H[3]) / 2, (A[2] + A[3]) / 2)) w++;
      const l = 10 - w, SH = st[m.homeId], SA = st[m.awayId];
      SH.d += w - l; SA.d += l - w;
      if (w > 5) { SH.pw += 2; SH.p += 2; SA.p -= 2; }
      else if (w < 5) { SA.pw += 2; SA.p += 2; SH.p -= 2; }
      else { SH.pw += 1; SA.pw += 1; }
    }
    const order = ids.slice().sort((x, y) => (st[y].p - st[x].p) || (st[y].d - st[x].d) || (Math.random() - 0.5));
    order.forEach((id, r) => { rankCount[id][r]++; ptsSum[id] += st[id].pw; });
  }
  const rows = D.table.map(t => {
    const rc = rankCount[t.id];
    const exp = rc.reduce((a, c, r) => a + c * (r + 1), 0) / sims;
    return { id: t.id, name: t.name, exp, first: rc[0] / sims, top2: (rc[0] + rc[1]) / sims,
      last: rc[n - 1] / sims, last2: (rc[n - 1] + rc[n - 2]) / sims, pts: ptsSum[t.id] / sims, dist: rc.map(c => c / sims) };
  }).sort((a, b) => a.exp - b.exp);
  return { rows, remaining: games.length, sims };
}

// ---------- Team-Ansicht (Braunschweiger System) ----------
const BS_SINGLES = [[0, 0], [1, 1], [2, 2], [3, 3], [0, 1], [1, 0], [2, 3], [3, 2]];
// Wahrscheinliche Aufstellung aus den tatsächlichen Einsätzen dieser Saison:
// die 4 Spieler mit den meisten Einsätzen, sortiert in Meldereihenfolge
function lineup(D, teamId, withReserve) {
  const t = D.teams[teamId];
  const all = t ? t.players.map(i => D.players[i]).filter(Boolean) : [];
  const ttrOf = p => (p.name === D.me.name ? D.me.ttr : (D.ttr[p.id] && D.ttr[p.id].ttr)) || null;
  const played = all.filter(p => p.einsaetze > 0).sort((x, y) => (y.einsaetze - x.einsaetze) || (y.stamm - x.stamm) || (x.pos - y.pos));
  let chosen = played.slice(0, 4);
  for (const p of all.filter(p => p.stamm).sort((x, y) => x.pos - y.pos)) if (chosen.length < 4 && !chosen.includes(p)) chosen.push(p);
  chosen.sort((x, y) => (y.stamm - x.stamm) || (x.teamNr - y.teamNr) || (x.pos - y.pos));
  const vals = chosen.map(ttrOf), known = vals.filter(Boolean);
  const avg = known.length ? known.reduce((a, b) => a + b, 0) / known.length : 1100;
  const out = chosen.map((p, i) => ({ ...p, lpos: i + 1, ttr: vals[i], v: vals[i] || avg }));
  while (out.length < 4) out.push({ id: "x" + out.length, name: "Ersatz", lpos: out.length + 1, pos: out.length + 1, ttr: null, v: avg - 80, einsaetze: 0 });
  if (withReserve) {
    // Nr. 5 = wer als Nächstes nachrücken würde (meiste Einsätze, sonst nächster Stammspieler)
    const rest = all.filter(p => !chosen.includes(p)).sort((x, y) => (y.einsaetze - x.einsaetze) || (y.stamm - x.stamm) || (x.pos - y.pos));
    if (rest[0]) out.push({ ...rest[0], lpos: 5, ttr: ttrOf(rest[0]), v: ttrOf(rest[0]) || avg - 80, reserve: true });
  }
  return out;
}
// Doppel aus den bisher gespielten Paarungen (häufigste zuerst)
function doublePairs(D, teamId, L) {
  const t = D.teams[teamId], ids = L.map(p => p.id);
  const pairs = [];
  for (const d of ((t && t.doubles) || []).slice().sort((x, y) => y.n - x.n)) {
    if (!ids.includes(d.a) || !ids.includes(d.b) || d.a === d.b) continue;
    if (pairs.some(p => p.ids.includes(d.a) || p.ids.includes(d.b))) continue;
    pairs.push({ ids: [d.a, d.b], n: d.n, w: d.w, l: d.l });
    if (pairs.length === 2) break;
  }
  const rest = ids.filter(id => !pairs.some(p => p.ids.includes(id)));
  while (pairs.length < 2 && rest.length >= 2) pairs.push({ ids: rest.splice(0, 2), n: 0 });
  const get = id => L.find(p => p.id === id);
  const res = pairs.map(p => ({ ...p, players: p.ids.map(get), v: (get(p.ids[0]).v + get(p.ids[1]).v) / 2 }));
  return res.sort((x, y) => y.v - x.v); // stärkeres Doppel = D1
}
function myLineupPos(D) {
  const me = lineup(D, D.teamId).find(p => p.name === D.me.name);
  return me ? me.lpos : D.me.pos;
}
function teamInfo(D) {
  return D.meetings.filter(m => !m.done).sort((a, b) => a.date.localeCompare(b.date)).slice(0, 2).map(m => teamInfoFor(D, m));
}
function teamInfoFor(D, m) {
  {
    const home = m.homeId === D.teamId;
    const oppId = home ? m.awayId : m.homeId;
    const own = lineup(D, D.teamId), opp = lineup(D, oppId);
    const H = home ? own : opp, A = home ? opp : own;
    // Wahrscheinlichkeit, dass WIR das jeweilige Spiel gewinnen
    const ourP = (h, a) => home ? chance(h, a) : 1 - chance(h, a);
    const singles = BS_SINGLES.map(([h, a]) => ({ h, a, p: ourP(H[h].v, A[a].v) }));
    const dOwn = doublePairs(D, D.teamId, own), dOpp = doublePairs(D, oppId, opp);
    const doubles = [0, 1].map(i => ({ name: "D" + (i + 1), ours: dOwn[i].players, theirs: dOpp[i].players, n: dOwn[i].n, rec: dOwn[i].n ? `${dOwn[i].w}:${dOwn[i].l}` : "",
      p: chance(dOwn[i].v, dOpp[i].v) }));
    // Verteilung der Siege (0–10) exakt berechnen
    let dist = [1];
    for (const q of [...singles.map(g => g.p), ...doubles.map(d => d.p)]) {
      const nd = new Array(dist.length + 1).fill(0);
      dist.forEach((v, k) => { nd[k] += v * (1 - q); nd[k + 1] += v * q; });
      dist = nd;
    }
    const pWin = dist.slice(6).reduce((a, b) => a + b, 0), pDraw = dist[5], pLoss = dist.slice(0, 5).reduce((a, b) => a + b, 0);
    const exp = dist.reduce((a, v, k) => a + v * k, 0);
    const players = own.map((p, i) => ({
      ...p, games: singles.filter(g => (home ? g.h : g.a) === i).map(g => ({ opp: home ? A[g.a] : H[g.h], p: g.p })),
    }));
    return { m, home, oppName: home ? m.away : m.home, players, doubles, singles, H, A, pWin, pDraw, pLoss, exp, dist };
  }
}

// Ausgewogene Berichte: höchstens 1 Fakt pro Spieler, über den Absender selbst nur einer
// (und erst nach den Mitspielern, wenn es eng wird).
function balanceFacts(facts, names, selfName, max) {
  const count = {};
  const firstName = n => n.split(" ")[0];
  const who = f => names.filter(n => new RegExp(`\\b(${n}|${firstName(n)})\\b`).test(f));
  const general = [], personal = [];
  // Doppel-Infos sind Mannschaftssache und zählen nicht als persönlicher Fakt
  facts.forEach((f, i) => (who(f).length && !/^(Im Doppel|Nach den Doppeln|Beide Doppel)/.test(f) ? personal : general).push({ f, i, w: who(f) }));
  const kept = [];
  // erst Mitspieler, dann der Absender
  for (const x of personal.slice().sort((a, b) => (a.w.includes(selfName) - b.w.includes(selfName)) || (a.i - b.i))) {
    if (x.w.some(n => (count[n] || 0) >= 1)) continue;
    x.w.forEach(n => count[n] = (count[n] || 0) + 1);
    kept.push(x);
  }
  return [...general, ...kept].sort((a, b) => a.i - b.i).map(x => x.f).slice(0, max);
}

// ---------- Vorbericht für den nächsten Spieltag ----------
function preview(D) {
  const t = teamInfo(D)[0];
  if (!t) return null;
  const m = t.m, home = t.home;
  const oppId = home ? m.awayId : m.homeId;
  const ourRow = D.table.find(x => x.id === D.teamId) || {}, oppRow = D.table.find(x => x.id === oppId) || {};
  const ourName = home ? m.home : m.away, oppName = t.oppName;
  const first = n => n.split(" ")[0];
  const short = n => { const w = n.split(" "); return w.length > 1 ? w[0][0] + ". " + w.slice(1).join(" ") : n; };
  const pct = x => Math.round(x * 100) + "\u00a0%";
  const facts = [];
  facts.push(`${fmtDate(m.date)} um ${fmtTime(m.date)} Uhr geht es ${home ? "zu Hause gegen" : "auswärts zu"} ${oppName}${oppRow.rank ? ` (Platz ${oppRow.rank}, ${oppRow.pts} Punkte)` : ""}.${ourRow.rank ? ` Wir stehen aktuell auf Platz ${ourRow.rank} (${ourRow.pts}).` : ""}`);
  // Hinspiel
  const prevMeet = D.meetings.filter(x => x.done && (x.homeId === oppId || x.awayId === oppId)).sort((a, b) => b.date.localeCompare(a.date))[0];
  if (prevMeet && prevMeet.won != null) {
    const weHome = prevMeet.homeId === D.teamId;
    const us = weHome ? +prevMeet.won : +prevMeet.lost, them = weHome ? +prevMeet.lost : +prevMeet.won;
    facts.push(`Im Hinspiel hieß es ${us}:${them} – ${us > them ? "das wollen wir wiederholen" : us < them ? "da ist noch eine Rechnung offen" : "diesmal soll ein Sieger her"}.`);
  }
  // Form des Gegners (letzte 3 Spiele)
  const oppGames = (D.league || []).filter(x => x.done && x.hs != null && (x.homeId === oppId || x.awayId === oppId)).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 3);
  if (oppGames.length >= 2) {
    let pw = 0, pl = 0;
    oppGames.forEach(x => { const o = x.homeId === oppId ? x.hs : x.as, w = x.homeId === oppId ? x.as : x.hs; if (o > w) pw += 2; else if (o < w) pl += 2; else { pw++; pl++; } });
    facts.push(`${oppName} holte aus den letzten ${oppGames.length} Spielen ${pw}:${pl} Punkte${pw > pl ? " – die sind gut drauf" : pw < pl ? " – die Form spricht für uns" : ""}.`);
  }
  // Prognose
  const fav = t.pWin > t.pLoss + 0.1 ? "Wir gehen als Favorit ins Spiel" : t.pLoss > t.pWin + 0.1 ? `${oppName} ist auf dem Papier Favorit` : "Auf dem Papier ein offenes Duell";
  facts.push(`${fav}: Sieg ${pct(t.pWin)}, Remis ${pct(t.pDraw)}, Niederlage ${pct(t.pLoss)} – erwartet wird ein ${t.exp.toFixed(1).replace(".", ",")}:${(10 - t.exp).toFixed(1).replace(".", ",")}.`);
  // Gefährlichster Gegner
  const L = lineup(D, oppId).filter(p => D.players[p.id] && p.ttr);
  const danger = L.slice().sort((a, b) => b.ttr - a.ttr)[0];
  if (danger) facts.push(`Achtung vor ${danger.name}: TTR ${danger.ttr}, Saisonbilanz ${danger.won}:${danger.lost}.`);
  const hot = D.teams[oppId] ? D.teams[oppId].players.map(id => D.players[id]).filter(p => p && p.won + p.lost >= 4 && p.lost <= 1 && (!danger || p.id !== danger.id))[0] : null;
  if (hot) facts.push(`Auch ${hot.name} ist mit ${hot.won}:${hot.lost} kaum zu stoppen.`);
  // Engstes Duell und beste Chance
  const duels = t.players.flatMap(p => p.games.map(g => ({ me: p, opp: g.opp, p: g.p }))).filter(d => d.me.name !== "Ersatz" && d.opp.name !== "Ersatz");
  const close = duels.slice().sort((a, b) => Math.abs(a.p - 0.5) - Math.abs(b.p - 0.5))[0];
  if (close) facts.push(`Das engste Duell auf dem Papier: ${close.me.name} gegen ${close.opp.name} (${pct(close.p)}).`);
  const best = duels.slice().sort((a, b) => b.p - a.p).find(d => !close || d.me.name !== close.me.name);
  if (best && best !== close && best.p >= 0.65) facts.push(`Die besten Karten hat ${first(best.me.name)} gegen ${short(best.opp.name)} (${pct(best.p)}).`);
  // ----- Rückblick auf frühere Duelle & Saisons (nur vollständig geladene Historien) -----
  const histOf = p => p.name === D.me.name ? (D.history && D.history.complete ? allMatches(D) : null)
    : (D.mates && D.mates[p.id] && D.mates[p.id].complete) ? [...(D.mates[p.id].hist || []), ...(D.mates[p.id].matches || [])] : null;
  const fmtY = iso => new Date(iso).toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "2-digit", timeZone: "Europe/Berlin" });
  const lead = (list, pred) => { let n = 0; for (const x of list) { if (pred(x)) n++; else break; } return n; };
  const duelFacts = [];
  for (const d of duels) {
    const src = histOf(d.me);
    if (!src || !d.opp.id) continue;
    const vs = src.filter(x => x.oppId === d.opp.id).sort((a, b) => b.date.localeCompare(a.date));
    if (!vs.length) continue;
    const w = vs.filter(x => won(x.sets)).length, last = vs[0], lastWon = won(last.sets);
    const days = (Date.now() - new Date(last.date).getTime()) / 864e5;
    const lastSet = last.setDetails[last.setDetails.length - 1];
    const lw = lead(vs, x => won(x.sets)), ll = lead(vs, x => !won(x.sets));
    let txt = null, prio = 0;
    if (vs.length >= 2 && w === vs.length) { txt = `${first(d.me.name)} hat alle ${vs.length} bisherigen Duelle gegen ${short(d.opp.name)} gewonnen – Lieblingsgegner!`; prio = 5; }
    else if (vs.length >= 2 && w === 0) { txt = `${first(d.me.name)} wartet gegen ${short(d.opp.name)} noch auf den ersten Sieg (0:${vs.length}) – vielleicht ja diesmal.`; prio = 5; }
    else if (lw >= 3) { txt = `${first(d.me.name)} hat die letzten ${lw} Duelle gegen ${short(d.opp.name)} gewonnen (gesamt ${w}:${vs.length - w}).`; prio = 4; }
    else if (ll >= 3) { txt = `${first(d.me.name)} hat die letzten ${ll} Duelle gegen ${short(d.opp.name)} verloren – Zeit, die Serie zu brechen.`; prio = 4; }
    else if (last.setDetails.length === 5) { txt = `Das letzte Duell ${first(d.me.name)} gegen ${short(d.opp.name)} (${fmtY(last.date)}) war ein Krimi: ${lastWon ? "gewonnen" : "verloren"} mit ${last.sets}, ${lastSet} im Entscheidungssatz.`; prio = 3; }
    else if (days > 365) { txt = `Wiedersehen nach ${days > 700 ? Math.round(days / 365) + " Jahren" : "über einem Jahr"}: ${first(d.me.name)} und ${short(d.opp.name)} trafen zuletzt am ${fmtY(last.date)} aufeinander (${lastWon ? "Sieg" : "Niederlage"} ${last.sets}).`; prio = 2; }
    else { txt = `${first(d.me.name)} gegen ${short(d.opp.name)}: bisher ${w}:${vs.length - w}, zuletzt ${lastWon ? "gewonnen" : "verloren"} (${last.sets}, ${fmtY(last.date)}).`; prio = 1; }
    duelFacts.push({ txt, prio });
  }
  duelFacts.sort((a, b) => b.prio - a.prio).slice(0, 3).forEach(f => facts.push(f.txt));
  // Vereinsebene: alle bisherigen Einzel unserer heutigen Spieler gegen Spieler dieses Vereins
  const clubBase = n => (n || "").replace(/\s+(?:[IVX]+|\d+)$/, "").trim();
  const club = clubBase(oppName);
  const ourHist = t.players.filter(p => p.name !== "Ersatz").map(p => ({ p, src: histOf(p) })).filter(x => x.src);
  const vsClub = ourHist.flatMap(({ p, src }) => src.filter(x => clubBase(x.oppTeam) === club).map(x => ({ ...x, me: p })));
  if (vsClub.length >= 4) {
    const w = vsClub.filter(x => won(x.sets)).length;
    const who = ourHist.length === 1 ? `kommt ${first(ourHist[0].p.name)}` : ourHist.length === 4 ? "kommen unsere vier" : `kommen ${ourHist.length} unserer Spieler`;
    facts.push(`Gegen Spieler von ${club} ${who} in den letzten ${CFG.historySeasons} Saisons auf ${w}:${vsClub.length - w} Einzel${w > vsClub.length - w ? " – ein gutes Pflaster" : w < vsClub.length - w ? " – kein Lieblingsgegner" : ""}.`);
    // Letztes Aufeinandertreffen in einer früheren Saison (gleicher Tag = gleiche Begegnung)
    const older = vsClub.filter(x => x.season && x.season !== D.season && !/^P /.test(x.season)).sort((a, b) => b.date.localeCompare(a.date));
    if (older.length) {
      const day = older[0].date.slice(0, 10);
      const same = older.filter(x => x.date.slice(0, 10) === day);
      const sw = same.filter(x => won(x.sets)).length;
      facts.push(`Letztes Aufeinandertreffen aus einer früheren Saison: ${fmtY(older[0].date)} (${older[0].season}) gegen ${older[0].oppTeam} – die heutigen Spieler holten damals ${sw}:${same.length - sw} Einzel.`);
    }
  }
  // Doppel
  const d1 = t.doubles[0];
  if (d1 && d1.n) facts.push(`Im Doppel 1 treffen ${d1.ours.map(p => first(p.name)).join("/")} (${d1.n}× zusammen, ${d1.rec}) auf ${d1.theirs.map(p => short(p.name)).join("/")}.`);
  const quips = t.pWin > 0.6 ? ["Favoritenrolle angenommen – jetzt nur nicht über die eigenen Füße stolpern.", "Auf dem Papier klar. Gespielt wird aber an der Platte."]
    : t.pLoss > 0.6 ? ["Außenseiter? Umso schöner, wenn's klappt.", "Nichts zu verlieren, alles zu gewinnen – Schläger einpacken!"]
    : ["Fifty-fifty – am Ende entscheiden die Nerven und die Kantenbälle.", "Offener geht's kaum. Wer den Aufschlag besser trifft, gewinnt."];
  const quip = quips[Number(String(m.id || "0").slice(-3)) % quips.length];

  const T = [];
  T.push(`🏓 *Vorbericht ${fmtDate(m.date)} ${fmtTime(m.date)}*`);
  T.push(`${ourName} ${home ? "vs." : "@"} ${oppName}`);
  if (m.hall) T.push(`📍 ${m.hall}`);
  T.push("");
  const ourNames = t.players.filter(p => p.name !== "Ersatz").map(p => p.name);
  const fair = balanceFacts(facts, ourNames, D.me.name, 10);
  T.push("📰 " + fair.join(" "));
  T.push("");
  T.push(`😄 _${quip}_`);
  T.push("");
  T.push(`📊 *Prognose:* Sieg ${pct(t.pWin)} · Remis ${pct(t.pDraw)} · Niederlage ${pct(t.pLoss)}`);
  T.push("");
  T.push("*Einzel (Chancen)*");
  t.players.filter(p => p.name !== "Ersatz").forEach(p => T.push(`${p.lpos}. ${p.name}: ${p.games.map(g => `${short(g.opp.name)} ${pct(g.p)}`).join(" · ")}`));
  T.push("");
  T.push("*Doppel*");
  t.doubles.forEach(d => T.push(`${d.name}: ${d.ours.map(p => first(p.name)).join(" / ")} vs ${d.theirs.map(p => short(p.name)).join(" / ")} – ${pct(d.p)}`));
  T.push("");
  T.push("Auf geht's, TSV! 💪".replace("TSV", (D.clubName || "").split(" ")[0] || "Team"));
  return { t, facts: fair, quip, text: T.join("\n") };
}

// ---------- Spieltagsrückblick ----------
function recap(D) {
  const r = D.lastReport;
  if (!r) return null;
  const home = r.homeId === D.teamId;
  const oppTeamId = home ? r.awayId : r.homeId;
  const ourScore = home ? r.mh : r.mg, theirScore = home ? r.mg : r.mh;
  const ttrOf = p => p.name === D.me.name ? D.me.ttr : (D.ttr[p.id] && D.ttr[p.id].ttr) || null;
  const first = n => n.split(" ")[0];
  const per = {};
  const doubles = [], singles = [];
  for (const g of r.games) {
    const ours = home ? g.home : g.guest, theirs = home ? g.guest : g.home;
    const win = home ? g.sh > g.sg : g.sg > g.sh;
    const res = home ? `${g.sh}:${g.sg}` : `${g.sg}:${g.sh}`;
    const sets = g.sets.map(x => { const [a, b] = x.split(":").map(Number); return home ? [a, b] : [b, a]; });
    if (g.type === "double") {
      doubles.push({ ours, theirs, win, res, sets });
      ours.forEach(p => { const e = per[p.id] || (per[p.id] = { id: p.id, name: p.name, w: 0, l: 0, dw: 0, sum: 0, known: true, games: [], setsLost: 0 }); if (win) e.dw++; });
      continue;
    }
    const me = ours[0], op = theirs[0];
    if (!me || !op) continue;
    const e = per[me.id] || (per[me.id] = { id: me.id, name: me.name, w: 0, l: 0, dw: 0, sum: 0, known: true, games: [], setsLost: 0 });
    const a = ttrOf(me), b = ttrOf(op);
    const c = a && b ? chance(a, b) : null;
    if (c != null) e.sum += ((win ? 1 : 0) - c) * K; else e.known = false;
    win ? e.w++ : e.l++;
    e.setsLost += sets.filter(([x, y]) => y > x).length;
    e.games.push({ opp: op.name, win, res });
    singles.push({ me, op, win, res, sets, c, oppTtr: b });
  }
  const rows = Object.values(per).filter(e => e.games.length).map(e => ({ ...e, delta: Math.round(e.sum) }));
  const teamDelta = rows.reduce((s, e) => s + e.delta, 0);
  const myRank = (D.table.find(t => t.id === D.teamId) || {});
  const oppRank = (D.table.find(t => t.id === oppTeamId) || {});
  const next = D.meetings.filter(m => !m.done).sort((a, b) => a.date.localeCompare(b.date))[0];
  const oppName = home ? r.away : r.home;
  const ourName = home ? r.home : r.away;
  const verdict = ourScore > theirScore ? "Sieg 🎉" : ourScore < theirScore ? "Niederlage" : "Unentschieden";

  // ----- Man of the Match: Einzelsiege, Doppelsiege, TTR-Gewinn, wenig abgegebene Sätze -----
  const score = e => e.w * 3 + e.dw * 1.5 + (e.known ? e.sum / 4 : 0) - e.setsLost * 0.1;
  const motm = rows.length ? rows.slice().sort((x, y) => score(y) - score(x))[0] : null;
  const motmWhy = motm ? [
    `${motm.w}:${motm.l} im Einzel`,
    motm.dw ? "Doppel gewonnen" : "",
    motm.known && motm.delta > 0 ? `≈ ${sign(motm.delta)} TTR` : "",
  ].filter(Boolean).join(", ") : "";

  // ----- Fakten für den Bericht -----
  const facts = [];
  const diff = ourScore - theirScore;
  const opPlayer = id => D.players[id];
  if (diff >= 4) facts.push(`Deutlicher ${ourScore}:${theirScore}-Erfolg ${home ? "vor heimischem Publikum gegen" : "auswärts bei"} ${oppName}${oppRank.rank ? ` (Platz ${oppRank.rank})` : ""}.`);
  else if (diff > 0) facts.push(`Knapper, aber verdienter ${ourScore}:${theirScore}-Sieg ${home ? "gegen" : "bei"} ${oppName}.`);
  else if (diff === 0) facts.push(`Punkteteilung ${home ? "gegen" : "bei"} ${oppName} – am Ende stand ein ${ourScore}:${theirScore}.`);
  else if (oppRank.rank === 1) facts.push(`Gegen Tabellenführer ${oppName} war beim ${ourScore}:${theirScore} wenig zu holen.`);
  else if (diff >= -2) facts.push(`Knappe ${ourScore}:${theirScore}-Niederlage ${home ? "gegen" : "bei"} ${oppName} – da war mehr drin.`);
  else facts.push(`${ourScore}:${theirScore}-Niederlage ${home ? "gegen" : "bei"} ${oppName}.`);
  if (doubles.length === 2) {
    const dw = doubles.filter(d => d.win).length;
    facts.push(dw === 2 ? "Beide Doppel gingen an uns – perfekter Start." : dw === 1 ? "Nach den Doppeln stand es 1:1." : "Nach den Doppeln lagen wir 0:2 hinten.");
  }
  // Geschichten aus der Vergangenheit: erstes Mal gewonnen, Serien beendet, Revanche, Fünfsatz-Fluch gebrochen
  const dayOf = iso => new Date(iso).toLocaleDateString("sv-SE", { timeZone: "Europe/Berlin" });
  const today = dayOf(r.date);
  const matchesOf = p => {
    // Nur mit vollständig geladener Historie – sonst könnte ein alter Sieg fehlen und ein Fakt falsch sein
    const src = p.name === D.me.name ? (D.history && D.history.complete ? allMatches(D) : null)
      : (D.mates && D.mates[p.id] && D.mates[p.id].complete) ? [...(D.mates[p.id].hist || []), ...(D.mates[p.id].matches || [])] : null;
    if (!src) return null;
    const seen = new Set();
    return src.filter(x => { const k = x.date + x.oppId + x.pos; if (seen.has(k)) return false; seen.add(k); return dayOf(x.date) < today; })
      .sort((a, b) => b.date.localeCompare(a.date));
  };
  const lead = (list, pred) => { let n = 0; for (const x of list) { if (pred(x)) n++; else break; } return n; };
  const storyMatches = new Set();
  for (const x of singles.filter(x => x.win)) {
    const M = matchesOf(x.me);
    if (!M) continue;
    const vs = M.filter(m => m.oppId === x.op.id);
    const lostVs = lead(vs, m => !won(m.sets));
    if (vs.length >= 2 && lostVs === vs.length) { facts.push(`Endlich! ${x.me.name} gewinnt zum ersten Mal gegen ${x.op.name} – nach ${vs.length} Niederlagen in allen Duellen der letzten ${CFG.historySeasons} Saisons.`); storyMatches.add(x); }
    else if (lostVs >= 3) { facts.push(`${x.me.name} beendet eine Serie von ${lostVs} Niederlagen in Folge gegen ${x.op.name}.`); storyMatches.add(x); }
    else if (lostVs >= 1) { facts.push(`Revanche geglückt: ${x.me.name} schlägt ${x.op.name} – das letzte Duell ging noch verloren.`); storyMatches.add(x); }
    if (x.sets.length === 5) {
      const fiveLost = lead(M.filter(m => m.setDetails.length === 5), m => !won(m.sets));
      if (fiveLost >= 2) { facts.push(`Und der Fluch ist gebrochen: ${x.me.name} gewinnt endlich wieder einen Entscheidungssatz – nach ${fiveLost} verlorenen Fünf-Satz-Spielen in Folge.`); storyMatches.add(x); }
    }
    const drought = lead(M, m => !won(m.sets));
    if (drought >= 4) facts.push(`Durststrecke beendet: Für ${x.me.name} war es der erste Einzelsieg nach ${drought} Niederlagen am Stück.`);
  }
  // Überraschung des Abends
  const upset = singles.filter(x => x.win && x.c != null && x.c < 0.45 && !storyMatches.has(x)).sort((a, b) => a.c - b.c)[0];
  if (upset) facts.push(`Die Überraschung des Abends: ${upset.me.name} schlug ${upset.op.name} (TTR ${upset.oppTtr}) mit ${upset.res} – die Siegchance lag vorher nur bei ${Math.round(upset.c * 100)} %.`);
  // Erste / seltene Niederlage eines Gegners
  for (const x of singles.filter(x => x.win)) {
    const p = opPlayer(x.op.id);
    if (p && p.lost === 1 && p.won >= 2) facts.push(`Für ${x.op.name} war es die erste Einzelniederlage der Saison (jetzt ${p.won}:${p.lost}).`);
    else if (p && p.lost === 2 && p.won >= 5) facts.push(`${x.op.name} musste erst die zweite Einzelniederlage der Saison hinnehmen (jetzt ${p.won}:${p.lost}).`);
  }
  // Erster Einzelsieg eigener Spieler / ungeschlagen
  for (const e of rows) {
    const p = opPlayer(e.id);
    if (e.w > 0 && p && p.won === e.w && p.won <= 2 && (p.einsaetze || 0) > 1) facts.push(`${e.name} holte den ersten Einzelsieg der Saison.`);
    if (e.w >= 2 && e.l === 0) facts.push(`${e.name} blieb im Einzel ungeschlagen.`);
  }
  // Fünfsatz-Krimis & engste Sätze
  const five = [...singles, ...doubles].filter(x => x.sets.length === 5);
  if (five.length >= 2) facts.push(`${five.length} Spiele gingen über die volle Distanz von fünf Sätzen.`);
  else if (five.length === 1) { const f = five[0]; facts.push(`Krimi im Entscheidungssatz: ${f.win ? "gewonnen" : "verloren"} mit ${f.res} ${f.op ? `(${first(f.me.name)} gegen ${f.op.name})` : "im Doppel"}.`); }
  const longest = [...singles, ...doubles].flatMap(x => x.sets.map(([a, b]) => ({ a, b, x }))).filter(s => Math.max(s.a, s.b) > 11).sort((p, q) => Math.max(q.a, q.b) - Math.max(p.a, p.b))[0];
  if (longest && Math.max(longest.a, longest.b) >= 13) facts.push(`Längster Satz des Abends: ${longest.a}:${longest.b}${longest.x.op ? ` (${first(longest.x.me.name)} gegen ${longest.x.op.name})` : ""}.`);
  let sw = 0, sl = 0;
  [...singles, ...doubles].forEach(x => x.sets.forEach(([a, b]) => a > b ? sw++ : sl++));
  const tail = myRank.rank ? `Sätze insgesamt ${sw}:${sl} – in der Tabelle steht ${ourName} damit auf Platz ${myRank.rank} (${myRank.pts}).` : "";
  // Ein Satz mit Augenzwinkern zum Schluss
  const quips = diff > 3 ? ["Die Bälle flogen, die Punkte auch – so darf es weitergehen!", "Schläger gut geölt, Gegner gut bedient.", "Der Rücken ist nass, die Punkte sind im Sack."]
    : diff > 0 ? ["Zittern gehört dazu – solange am Ende die Punkte stimmen.", "Knapp ist auch gewonnen, sagt man im Tischtennis gern.", "Nervenstärke: check. Punkte: check."]
    : diff === 0 ? ["Ein Punkt ist ein Punkt – und das Getränk danach haben sich alle verdient.", "Unentschieden: die gerechteste Art, sich gegenseitig zu ärgern."]
    : diff >= -2 ? ["Das Netz war heute leider nicht auf unserer Seite.", "So knapp, dass selbst die Kantenbälle diskutiert wurden.", "Mehr Pech als Schläger – nächste Woche drehen wir den Spieß um."]
    : ["Abhaken, Schläger putzen, nächste Woche wieder angreifen.", "Kopf hoch – auch der beste Topspin braucht mal einen Anlauf.", "Lehrgeld bezahlt, Quittung aufbewahren, Rückspiel kommt."];
  const quip = quips[Number(String(r.id).slice(-3)) % quips.length];
  const story = [...balanceFacts(facts, rows.map(e => e.name), D.me.name, 6), tail].filter(Boolean);

  const L = [];
  L.push(`🏓 *Spieltagsrückblick ${fmtDate(r.date)}*`);
  L.push(`${ourName} – ${oppName}: *${ourScore}:${theirScore}* (${verdict})`);
  L.push("");
  L.push("📰 " + story.join(" "));
  L.push("");
  L.push(`😄 _${quip}_`);
  if (motm && (motm.w > 0 || motm.dw > 0)) { L.push(""); L.push(`⭐ *Man of the Match: ${motm.name}* – ${motmWhy}`); }
  L.push("");
  if (doubles.length) L.push("*Doppel*"), doubles.forEach(d => L.push(`${d.win ? "✅" : "❌"} ${d.ours.map(p => first(p.name)).join(" / ")} ${d.res}`)), L.push("");
  L.push("*Einzel*");
  rows.forEach(e => L.push(`${e.w > e.l ? "🟢" : e.w < e.l ? "🔴" : "🟡"} ${e.name}: ${e.w}:${e.l}${e.known ? ` (TTR ≈ ${sign(e.delta)})` : ""}`));
  L.push("");
  L.push(`📊 TTR fürs Team gesamt: ≈ ${sign(teamDelta)}`);
  if (next) L.push(`⏭️ Nächster Spieltag: ${fmtDate(next.date)} ${fmtTime(next.date)} ${next.homeId === D.teamId ? "gegen" : "bei"} ${next.homeId === D.teamId ? next.away : next.home}`);
  return { r, home, ourScore, theirScore, oppName, verdict, rows, doubles, teamDelta, facts: story, quip, motm, motmWhy, text: L.join("\n") };
}

// ---------- TTR-Ziel & Q-TTR-Stichtag ----------
function nextQttrDate(now = new Date()) {
  // Q-TTR-Stichtage: 11.02., 11.05., 11.08., 11.12.
  const y = now.getFullYear();
  const cands = [[y, 1], [y, 4], [y, 7], [y, 11], [y + 1, 1]].map(([yy, mm]) => new Date(yy, mm, 11));
  return cands.find(d => d > now);
}
function goalInfo(D, goal) {
  const st = seasonStats(D);
  const start = D.me.ttr - st.seasonDelta;
  const q = nextQttrDate();
  const days = Math.ceil((q - new Date()) / 864e5);
  const info = { start, qDate: q, qDays: days, diffQ: D.me.ttr - D.me.qttr };
  if (!goal) return info;
  const remaining = goal - D.me.ttr;
  const progress = goal === start ? 1 : Math.max(0, Math.min(1, (D.me.ttr - start) / (goal - start)));
  // Siege gegen die nächsten wahrscheinlichen Gegner (in Spielreihenfolge)
  const path = [];
  let acc = 0;
  for (const u of upcomingInfo(D)) for (const p of (u.szen ? u.szen.pair : u.likely.slice(0, 2))) {
    if (p.plus == null || acc >= remaining) continue;
    acc += (1 - p.chance) * K;
    path.push({ name: p.name, date: u.m.date, plus: (1 - p.chance) * K, acc });
  }
  return { ...info, goal, remaining, progress, evenWins: Math.max(0, Math.ceil(remaining / (K / 2))), path, reached: remaining <= 0, pathReaches: acc >= remaining };
}

// ---------- Alle Wettbewerbe (Liga, Pokal, weitere Mannschaften) ----------
function agenda(D) {
  const league = D.meetings.filter(m => !m.done).map(m => ({ ...m, comp: "Liga", compName: D.leagueName }));
  const others = (D.comps || []).flatMap(c => c.meetings.filter(m => !m.done).map(m => ({ ...m, comp: c.kind, compName: c.name, teamId: c.teamId })));
  return [...league, ...others].sort((a, b) => a.date.localeCompare(b.date));
}

// ---------- Spiel-Seiten (Detailansicht je Begegnung) ----------
const mdKey = (kind, m) => (kind === "Liga" ? "L" : "C") + String(m.id).replace(/[^\w]/g, "");
function matchPages(D, up, st) {
  const pages = [];
  const short = n => { const w = String(n).split(" "); return w.length > 1 ? w[0][0] + ". " + w.slice(1).join(" ") : n; };
  const pc0 = x => Math.round(x * 100) + " %";
  const dayKey = iso => new Date(iso).toLocaleDateString("de-DE", { timeZone: "Europe/Berlin" });
  const longDate = iso => new Date(iso).toLocaleDateString("de-DE", { weekday: "long", day: "numeric", month: "long", timeZone: "Europe/Berlin" });
  const cls = p => p >= 0.6 ? "pos" : p <= 0.4 ? "neg" : "warn";
  const head = (m, chip, ourHome, oppName, sub) => {
    // won/lost = Heim : Gast
    const score = m.done && m.won != null && m.won !== "" ? `${m.won}:${m.lost}` : "";
    const [h, g] = score ? score.split(":").map(Number) : [0, 0];
    const a = ourHome ? h : g, b = ourHome ? g : h;
    return `<div class="md-hero">
      <div class="md-chips">${chip}<span class="md-when" data-date="${esc(m.date)}"></span></div>
      <div class="md-vs"><div class="md-team ${ourHome ? "us" : ""}"><span>${esc(m.home)}</span></div>
        <div class="md-score ${score ? (a > b ? "pos" : a < b ? "neg" : "warn") : "time"}">${score ? esc(score) : esc(fmtTime(m.date))}</div>
        <div class="md-team ${ourHome ? "" : "us"}"><span>${esc(m.away)}</span></div></div>
      <div class="md-meta">${esc(longDate(m.date))} · ${esc(fmtTime(m.date))} Uhr${sub ? " · " + esc(sub) : ""}</div>
      ${m.hall && !/null/.test(m.hall) ? `<a class="md-hall" target="_top" href="https://maps.apple.com/?q=${encodeURIComponent(m.hall)}">📍 ${esc(m.hall)}</a>` : ""}
    </div>`;
  };
  const myGamesOn = (date, cup) => {
    const g = st.groups.find(x => x.day === dayKey(date));
    if (!g) return "";
    const rows = g.rows.filter(r => !!r.cup === !!cup);
    if (!rows.length) return "";
    const sum = rows.reduce((s, r) => s + (r.delta || 0), 0);
    return `<h2>Deine Einzel</h2><section class="card">
      ${rows.map(r => `<div class="row"><span class="res ${r.win ? "w" : "l"}">${r.win ? "S" : "N"}</span>
        <div class="row-main"><b>${esc(r.opp)}</b><span class="muted">${r.oppTtr ?? "–"}${r.chance == null ? "" : " · Chance " + pc0(r.chance)}</span><span class="sets">${esc(r.setDetails.join("  "))}</span></div>
        <div class="row-side"><b>${esc(r.sets)}</b>${r.delta == null ? "" : `<span class="dchip ${r.delta >= 0 ? "pos" : "neg"}">${r.delta >= 0 ? "+" : "−"}${Math.abs(r.delta).toFixed(1).replace(".", ",")}</span>`}</div></div>`).join("")}
      <div class="md-sum">TTR an diesem Tag <b class="${sum >= 0 ? "pos" : "neg"}">≈ ${sign(Math.round(sum))}</b></div></section>`;
  };

  // ----- Liga -----
  for (const m of D.meetings) {
    const key = mdKey("Liga", m);
    const ourHome = m.homeId === D.teamId;
    const oppId = ourHome ? m.awayId : m.homeId;
    const row = D.table.find(t => t.id === oppId);
    const chip = `<span class="chip-league">Liga</span>`;
    let body = head(m, chip, ourHome, ourHome ? m.away : m.home, row ? `Gegner Platz ${row.rank} · ${row.pts}` : "");
    const u = up.find(x => x.m.id === m.id);
    if (!m.done && u) {
      let ti = null;
      try { ti = teamInfoFor(D, m); } catch (e) { }
      if (ti) {
        // Spiel durchspielen: 2 Doppel + 8 Einzel, jedes antippbar
        const meIdx = ti.players.findIndex(p => p.name === D.me.name);
        const games = [
          ...ti.doubles.map(d => ({ l: d.name, o: d.ours.map(p => p.name.split(" ")[0]).join(" / "), t: d.theirs.map(p => short(p.name)).join(" / "), p: d.p })),
          ...ti.singles.map(g => {
            const ours = ourHome ? g.h : g.a, theirs = ourHome ? ti.A[g.a] : ti.H[g.h];
            const op = ourHome ? ti.A[g.a] : ti.H[g.h];
            return { l: `${(ourHome ? g.h : g.a) + 1}–${(ourHome ? g.a : g.h) + 1}`, o: short(ti.players[ours].name), t: short(theirs.name) + (theirs.ttr ? " · " + theirs.ttr : ""), p: g.p,
              me: ours === meIdx && op.ttr ? 1 : 0 };
          })];
        body += `<h2>Spiel durchspielen</h2><section class="card sim" data-sim='${esc(JSON.stringify({ g: games.map(x => ({ p: +x.p.toFixed(4), me: x.me || 0 })) }))}'>
          <div class="sim-top"><div class="sim-score"><b class="sim-us">0</b><i>:</i><b class="sim-them">0</b></div>
            <div class="sim-odds"><span>Siegchance</span><b class="sim-win">${pc0(ti.pWin)}</b><small class="sim-wdl">Remis ${pc0(ti.pDraw)} · Niederlage ${pc0(ti.pLoss)}</small></div></div>
          <div class="wdl sim-bar"><i class="w" style="width:${ti.pWin * 100}%"></i><i class="d" style="width:${ti.pDraw * 100}%"></i><i class="l" style="width:${ti.pLoss * 100}%"></i></div>
          <div class="sim-hint">Tippe auf ein Spiel: <b class="pos">Sieg</b> → <b class="neg">Niederlage</b> → offen</div>
          ${games.map((x, i) => `<button class="sg ${x.me ? "mine" : ""}" data-i="${i}"><span class="sg-l">${esc(x.l)}</span>
            <span class="sg-n"><b>${esc(x.o)}</b><small>vs ${esc(x.t)}</small></span><span class="sg-p ${cls(x.p)}">${pc0(x.p)}</span><span class="sg-r"></span></button>`).join("")}
          <div class="sim-foot"><span class="sim-ttr"></span><button class="sim-reset">Zurücksetzen</button></div>
        </section>`;
      }
      if (u.szen) body += `<h2>Dein Spieltag</h2><section class="card"><div class="szen" style="margin:0">
        <div class="szen-title">Gegen ${u.szen.pair.map(p => esc(short(p.name))).join(" & ")}</div>
        <div class="szen-row">${u.szen.map(s => `<div class="pill ${s.d >= 0 ? "pos" : "neg"}"><span>${s.w} Sieg${s.w === 1 ? "" : "e"}</span><b>${sign(s.d)}</b></div>`).join("")}</div>
        <div class="muted">Erwartet: ${u.szen.erwartet.toFixed(1).replace(".", ",")} von 2 Siegen</div></div></section>`;
      body += `<h2>Deine wahrscheinlichen Gegner</h2><div class="opps">${u.likely.length ? u.likely.map(p => opponentCard(p, m.id)).join("") : `<section class="card"><p class="muted">Aufstellung noch nicht bekannt.</p></section>`}</div>`;
      if (u.others.length) body += `<h2>Weitere Spieler</h2><section class="card">${u.others.map(p => `<div class="mini-wrap"><div class="mini"><span class="mini-pos">${p.stamm ? p.pos : "E"}</span><span class="mini-name">${esc(p.name)}<small class="muted"> · ${p.einsaetze}× gespielt</small></span>
          <b>${p.ttr ?? "–"}</b><span class="${p.chance == null ? "" : cls(p.chance)}">${p.chance == null ? "–" : pc0(p.chance)}</span>
          <span class="muted">${p.h2h.list.length ? `${p.h2h.w}:${p.h2h.l}` : ""}</span></div>${liveBtns(p, m.id, true)}${noteBox(p)}</div>`).join("")}</section>`;
    } else if (m.done) {
      body += myGamesOn(m.date, false);
      if (D.lastReport && String(D.lastReport.id) === String(m.id)) body += `<div class="md-recap"></div>`;
      if (!myGamesOn(m.date, false)) body += `<section class="card"><p class="muted">Du hast an diesem Spieltag nicht gespielt.</p></section>`;
    }
    pages.push({ key, title: (ourHome ? "vs. " : "@ ") + (ourHome ? m.away : m.home), html: body });
  }
  // ----- Pokal & weitere -----
  for (const c of D.comps || []) for (const m of c.meetings) {
    const key = mdKey(c.kind, m);
    const ourHome = c.teamId ? m.homeId === c.teamId : norm0(m.home).startsWith(norm0(D.clubName));
    const chip = `<span class="chip-${c.kind === "Pokal" ? "cup" : "league"}">${esc(c.kind === "Pokal" ? "Pokal" : c.name)}</span>`;
    let body = head(m, chip, ourHome, ourHome ? m.away : m.home, m.round || c.name);
    if (m.done) body += myGamesOn(m.date, c.kind === "Pokal") || `<section class="card"><p class="muted">Keine Einzel von dir gespeichert.</p></section>`;
    // Bisherige Duelle gegen Spieler dieses Vereins (du + Mitspieler, alle gespeicherten Saisons)
    const oppName = ourHome ? m.away : m.home;
    const club = norm0(oppName).replace(/\s+(i|ii|iii|iv|v|vi|vii|viii|ix|x|\d+)$/, "");
    const mine = [...(D.history && D.history.matches || []), ...D.myMatches, ...(D.pokal || [])].map(x => ({ ...x, who: D.me.name }));
    const mates = Object.entries(D.mates || {}).flatMap(([id, v]) => ((v && v.matches) || []).map(x => ({ ...x, who: (D.players[id] && D.players[id].name) || "" })));
    const seen = new Set();
    const duels = [...mine, ...mates].filter(x => x.oppTeam && norm0(x.oppTeam).startsWith(club) && club.length > 3)
      .filter(x => { const k = x.who + x.date + x.oppId; if (seen.has(k)) return false; seen.add(k); return true; })
      .sort((a, b) => b.date.localeCompare(a.date));
    let duelHtml = "";
    if (duels.length) {
      const byOpp = {};
      duels.forEach(x => { (byOpp[x.opp] = byOpp[x.opp] || []).push(x); });
      const w = duels.filter(x => won(x.sets)).length;
      duelHtml = `<h2>Bisher gegen ${esc(oppName.replace(/\s+[IVX]+$/, ""))}</h2><section class="card">
        <div class="md-sum" style="text-align:left;margin:0 0 6px">Euer Verein bisher: <b class="${w >= duels.length - w ? "pos" : "neg"}">${w}:${duels.length - w}</b> in ${duels.length} Einzeln</div>
        ${Object.entries(byOpp).map(([opp, list]) => { const t = list[0].oppId && D.ttr[list[0].oppId]; const ww = list.filter(x => won(x.sets)).length;
          return `<div class="duel"><div class="duel-h"><b>${esc(opp)}</b>${t ? `<span>${t.ttr} TTR</span>` : ""}<em class="${ww >= list.length - ww ? "pos" : "neg"}">${ww}:${list.length - ww}</em></div>
          ${list.slice(0, 4).map(x => `<div class="h2h-row"><span class="res ${won(x.sets) ? "w" : "l"}">${won(x.sets) ? "S" : "N"}</span><span class="h2h-date">${esc(fmtDateY(x.date))}</span><span class="duel-who">${esc(short(x.who))}</span><b>${esc(x.sets)}</b></div>`).join("")}</div>`; }).join("")}
        <p class="muted small">Aus deinen und den gespeicherten Spielen deiner Mitspieler (bis zu 6 Saisons).</p></section>`;
    }
    const oid = ourHome ? m.awayId : m.homeId;
    const ot = !m.done && D.teams[oid];
    if (ot && ot.players.length) {
      const meT = D.me.ttr;
      const ps = ot.players.map(id => D.players[id]).filter(Boolean).map(p => {
        const tt = D.ttr[p.id];
        return { ...p, ttr: tt ? tt.ttr : null, chance: tt ? chance(meT, tt.ttr) : null, plus: tt ? plusSieg(meT, tt.ttr) : null, minus: tt ? minusNiederlage(meT, tt.ttr) : null, h2h: h2h(D, p.id) };
      }).sort((a, b) => (b.einsaetze - a.einsaetze) || ((b.ttr || 0) - (a.ttr || 0)));
      const top = ps.slice(0, 3), rest = ps.slice(3);
      const known = top.filter(p => p.ttr);
      const avg = known.length ? Math.round(known.reduce((x, p) => x + p.ttr, 0) / known.length) : null;
      body += `<h2>Ihre Pokalspieler</h2>${avg ? `<section class="card"><div class="tiles" style="margin:0"><div><b>${avg}</b><span>Ø TTR Top 3</span></div><div><b>${meT}</b><span>Dein TTR</span></div><div><b class="${meT >= avg ? "pos" : "neg"}">${sign(meT - avg)}</b><span>Unterschied</span></div></div></section>` : ""}
        <div class="opps">${top.map((p, i) => opponentCard({ ...p, pos: i + 1 }, m.id)).join("")}</div>
        ${rest.length ? `<h2>Weitere Pokalspieler</h2><section class="card">${rest.map(p => `<div class="mini-wrap"><div class="mini"><span class="mini-pos">${p.einsaetze}×</span><span class="mini-name">${esc(p.name)}</span>
          <b>${p.ttr ?? "–"}</b><span class="${p.chance == null ? "" : cls(p.chance)}">${p.chance == null ? "–" : pc0(p.chance)}</span>
          <span class="muted">${p.h2h.list.length ? `${p.h2h.w}:${p.h2h.l}` : ""}</span></div>${liveBtns(p, m.id, true)}${noteBox(p)}</div>`).join("")}</section>` : ""}
        <p class="muted small" style="margin:6px 6px 0">Spieler, die in dieser Pokalrunde schon für ${esc(oppName)} gespielt haben, sortiert nach Einsätzen. Wer morgen wirklich an der Platte steht, kann abweichen.</p>`;
    } else if (!m.done) body += `<section class="card"><p class="muted">Die Pokal-Aufstellung von ${esc(oppName)} ist noch nicht bekannt – tippe auf ↻, dann versucht die App, sie zu laden. Die Spiele zählen genauso für deinen TTR.</p></section>`;
    body += duelHtml;
    pages.push({ key, title: (ourHome ? "vs. " : "@ ") + (ourHome ? m.away : m.home), html: body });
  }
  return pages;
}

// ---------- HTML-Ansicht ----------
function ring(c) {
  if (c == null) return `<div class="ring na"><span>–</span></div>`;
  const col = c >= 0.6 ? "var(--good)" : c <= 0.4 ? "var(--bad)" : "var(--warn)";
  return `<div class="ring" style="--p:${Math.round(c * 100)};--c:${col}"><span>${Math.round(c * 100)}<small>%</small></span></div>`;
}

const TAGS = ["Linkshänder", "Abwehr", "Kurze Noppen", "Lange Noppen", "Anti", "Blocker", "Topspin", "Schupfer",
  "Starker Aufschlag", "Schwache RH", "Schwache VH", "Nervenstark", "Wackelt hinten raus", "Schnell", "Viel Unterschnitt"];

const liveBtns = (p, mid, small) => p.chance == null ? "" :
  `<div class="live ${small ? "small" : ""}" data-key="${esc(mid + "|" + p.id)}" data-c="${p.chance}">
    <button data-r="1">Sieg</button><button data-r="0">Niederlage</button></div>`;
let SHARE_MODE = false;
const noteBox = p => SHARE_MODE ? "" : `<div class="note" data-id="${esc(p.id)}" data-name="${esc(p.name)}"></div>`;

function opponentCard(p, mid) {
  const h = p.h2h;
  const hist = h.list.length
    ? `<div class="h2h"><div class="h2h-head"><span>Direktvergleich</span><b class="${h.w > h.l ? "pos" : h.w < h.l ? "neg" : ""}">${h.w}:${h.l}</b></div>
        ${h.list.slice(0, 5).map(x => `<div class="h2h-row">
          <span class="res ${won(x.sets) ? "w" : "l"}">${won(x.sets) ? "S" : "N"}</span>
          <span class="h2h-date">${esc(fmtDateY(x.date))}${/^P /.test(x.season) ? " · Pokal" : ""}</span>
          <b>${esc(x.sets)}</b><span class="sets">${esc(x.setDetails.join("  "))}</span></div>`).join("")}
        ${h.list.length > 5 ? `<div class="muted">+ ${h.list.length - 5} weitere</div>` : ""}</div>`
    : `<div class="h2h empty">Noch kein Duell gegeneinander</div>`;
  return `<div class="opp ${p.reserve ? "reserve" : ""}">
    <div class="opp-top">
      <div class="avatar"><span>${esc(initials(p.name))}</span><i>${p.pos}</i></div>
      <div class="opp-name"><b>${esc(p.name)}</b><span>${p.reserve ? "nur bei Ausfall · " : ""}Bilanz ${p.won}:${p.lost} · ${p.einsaetze} Einsätze</span></div>
      <div class="opp-ttr"><b>${p.ttr ?? "–"}</b><span>TTR</span></div>
    </div>
    <div class="opp-mid">
      ${ring(p.chance)}
      <div class="chips">
        <div class="chip pos"><span>Sieg</span><b>${p.plus == null ? "–" : sign(p.plus)}</b></div>
        <div class="chip neg"><span>Niederlage</span><b>${p.minus == null ? "–" : sign(p.minus)}</b></div>
      </div>
    </div>
    ${liveBtns(p, mid)}
    ${noteBox(p)}
    ${hist}
  </div>`;
}

function buildHtml(D, notes, opts = {}) {
  SHARE_MODE = !!opts.share;
  const up = upcomingInfo(D), st = seasonStats(D), fc = forecast(D);
  const stand = new Date(D.updated).toLocaleString("de-DE", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Berlin" });
  const cls = c => c == null ? "" : c >= 0.6 ? "pos" : c <= 0.4 ? "neg" : "warn";

  const mdA = key => opts.share ? "" : ` data-md="${key}"`;
  const pages = opts.share ? [] : matchPages(D, up, st);
  const short1 = n => { const w = String(n).split(" "); return w.length > 1 ? w[0][0] + ". " + w.slice(1).join(" ") : n; };
  const compactNext = up.length ? up.map(({ m, home, team, rank, likely, szen }, i) => {
    let ti = null;
    if (i < 3) try { ti = teamInfoFor(D, m); } catch (e) { }
    return `<section class="card match tap ${i === 0 ? "first" : ""}"${mdA(mdKey("Liga", m))}>
      <div class="match-head">
        <div class="when"><span>${esc(new Date(m.date).toLocaleDateString("de-DE", { weekday: "short", timeZone: "Europe/Berlin" }))}</span><b>${esc(new Date(m.date).toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", timeZone: "Europe/Berlin" }))}</b><span>${esc(fmtTime(m.date))}</span></div>
        <div class="who"><span class="tag">${home ? "HEIM" : "AUSWÄRTS"}${rank ? ` · Platz ${rank}` : ""}</span><h3>${esc(team.name)}</h3><div class="muted cd" data-date="${esc(m.date)}"></div></div>
        <span class="chev">›</span>
      </div>
      ${ti ? `<div class="wdl"><i class="w" style="width:${ti.pWin * 100}%"></i><i class="d" style="width:${ti.pDraw * 100}%"></i><i class="l" style="width:${ti.pLoss * 100}%"></i></div>
      <div class="wdl-legend"><span class="pos">Sieg ${Math.round(ti.pWin * 100)} %</span><span class="warn">Remis ${Math.round(ti.pDraw * 100)} %</span><span class="neg">Niederlage ${Math.round(ti.pLoss * 100)} %</span></div>` : ""}
      ${likely.filter(p => !p.reserve).length ? `<div class="faces">${likely.filter(p => !p.reserve).map(p => `<div class="face"><div class="face-ring" style="--p:${p.chance == null ? 0 : Math.round(p.chance * 100)};--c:${p.chance == null ? "var(--muted)" : p.chance >= 0.6 ? "var(--good)" : p.chance <= 0.4 ? "var(--bad)" : "var(--warn)"}"><span>${esc(initials(p.name))}</span></div>
        <div><b>${esc(short1(p.name))}</b><small>${p.ttr ?? "–"} · ${p.chance == null ? "–" : Math.round(p.chance * 100) + " %"}${p.h2h.list.length ? ` · ${p.h2h.w}:${p.h2h.l}` : ""}</small></div></div>`).join("")}</div>` : ""}
      ${szen ? `<div class="szen-row mini-szen">${szen.map(s => `<div class="pill ${s.d >= 0 ? "pos" : "neg"}"><span>${s.w} Sieg${s.w === 1 ? "" : "e"}</span><b>${sign(s.d)}</b></div>`).join("")}</div>` : ""}
      <div class="more">Gegner, Chancen & Spiel durchspielen <span>›</span></div>
    </section>`;
  }).join("") : `<section class="card"><p>Keine offenen Spiele im Spielplan.</p></section>`;
  const nextHtml = up.length ? up.map(({ m, home, team, rank, likely, others, szen }, i) => `
    <section class="card match ${i === 0 ? "first" : ""}">
      <div class="match-head">
        <div class="when"><span>${esc(new Date(m.date).toLocaleDateString("de-DE", { weekday: "short", timeZone: "Europe/Berlin" }))}</span><b>${esc(new Date(m.date).toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", timeZone: "Europe/Berlin" }))}</b><span>${esc(fmtTime(m.date))}</span></div>
        <div class="who"><span class="tag">${home ? "HEIM" : "AUSWÄRTS"}${rank ? ` · Platz ${rank}` : ""}</span>
          <h3>${esc(team.name)}</h3><div class="muted">${esc(m.hall)}</div></div>
      </div>
      ${szen ? `<div class="szen">
        <div class="szen-title">Dein Spieltag gegen ${szen.pair.map(p => esc(p.name.split(" ")[0][0] + ". " + p.name.split(" ").slice(1).join(" "))).join(" & ")}</div>
        <div class="szen-row">${szen.map(s => `<div class="pill ${s.d >= 0 ? "pos" : "neg"}"><span>${s.w} Sieg${s.w === 1 ? "" : "e"}</span><b>${sign(s.d)}</b></div>`).join("")}</div>
        <div class="muted">Erwartet: ${szen.erwartet.toFixed(1).replace(".", ",")} von 2 Siegen</div></div>` : ""}
      <div class="opps">${likely.length ? likely.map(p => opponentCard(p, m.id)).join("") : `<p class="muted">Aufstellung noch nicht bekannt.</p>`}</div>
      ${others.length ? `<details><summary>Weitere Spieler (${others.length})</summary>
        ${others.map(p => `<div class="mini-wrap"><div class="mini"><span class="mini-pos">${p.stamm ? p.pos : "E"}</span><span class="mini-name">${esc(p.name)}<small class="muted"> · ${p.einsaetze}× gespielt</small></span>
          <b>${p.ttr ?? "–"}</b><span class="${cls(p.chance)}">${p.chance == null ? "–" : pct(p.chance)}</span>
          <span class="muted">${p.h2h.list.length ? `${p.h2h.w}:${p.h2h.l}` : ""}</span></div>
          ${liveBtns(p, m.id, true)}${noteBox(p)}</div>`).join("")}
      </details>` : ""}
    </section>`).join("") : `<section class="card"><p>Keine offenen Spiele im Spielplan.</p></section>`;

  const seasonHtml = `
    <section class="card">
      <div class="tiles">
        <div><b>${st.W}:${st.L}</b><span>Einzel</span></div>
        <div><b>${st.sets}</b><span>Sätze</span></div>
        <div><b class="${st.diffPunkte >= 0 ? "pos" : "neg"}">${sign(st.diffPunkte)}</b><span>vs. Erwartung*</span></div>
        <div><b>${st.stronger}</b><span>vs. Stärkere</span></div>
        <div><b>${st.weaker}</b><span>vs. Schwächere</span></div>
        <div><b>${st.five}</b><span>5-Satz-Spiele</span></div>
      </div>
      ${(() => {
        const gs = st.groups.slice().reverse();
        if (gs.length < 2) return "";
        const vals = [gs[0].before, ...gs.map(g => g.after)];
        const labs = ["Saisonstart", ...gs.map(g => fmtDate(g.date) + " · " + g.team)];
        const lo = Math.min(...vals) - 6, hi = Math.max(...vals) + 6, W = 320, H = 120, P = 10;
        const X = i => P + i * (W - 2 * P) / (vals.length - 1), Y = v => H - P - (v - lo) / (hi - lo) * (H - 2 * P);
        const line = vals.map((v, i) => `${i ? "L" : "M"}${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join("");
        return `<div class="chart" data-v='${esc(JSON.stringify(vals))}' data-l='${esc(JSON.stringify(labs))}'>
          <div class="chart-tip"><b>${vals[vals.length - 1]}</b><span>Heute</span></div>
          <svg viewBox="0 0 ${W} ${H}"><defs><linearGradient id="cg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#e5141f" stop-opacity=".45"/><stop offset="1" stop-color="#e5141f" stop-opacity="0"/></linearGradient></defs>
            <path d="${line}L${X(vals.length - 1).toFixed(1)},${H}L${X(0).toFixed(1)},${H}Z" fill="url(#cg)"/>
            <path class="chart-line" pathLength="1" d="${line}" fill="none" stroke="#ff5560" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>
            ${vals.map((v, i) => `<circle cx="${X(i).toFixed(1)}" cy="${Y(v).toFixed(1)}" r="${i === vals.length - 1 ? 4.5 : 3}" class="${i === vals.length - 1 ? "now" : ""}"/>`).join("")}
          </svg><div class="chart-hint">Tippe oder wische über die Kurve</div></div>`;
      })()}
      <div class="season-delta">TTR diese Saison: <b class="${st.seasonDelta >= 0 ? "pos" : "neg"}">${sign(st.seasonDelta)}</b></div>
      ${st.groups.map(g => { const lm = D.meetings.find(m => m.done && new Date(m.date).toLocaleDateString("de-DE", { timeZone: "Europe/Berlin" }) === g.day);
        const cm = !lm && (D.comps || []).map(c => [c, c.meetings.find(m => new Date(m.date).toLocaleDateString("de-DE", { timeZone: "Europe/Berlin" }) === g.day)]).find(x => x[1]);
        const k = lm ? mdKey("Liga", lm) : cm ? mdKey(cm[0].kind, cm[1]) : "";
        return `<div class="day">
        <div class="day-head ${k && !opts.share ? "tap" : ""}"${k ? mdA(k) : ""}><div><b>${esc(fmtDate(g.date))}</b><span>${esc(g.team)}</span></div>
          <div class="day-ttr"><span>${g.before} → ${g.after}</span><b class="${g.total >= 0 ? "pos" : "neg"}">${g.complete ? "" : "≈ "}${sign(g.total)}</b></div></div>
        ${g.rows.map(r => `<div class="row">
          <span class="res ${r.win ? "w" : "l"}">${r.win ? "S" : "N"}</span>
          <div class="row-main"><b>${esc(r.opp)}${r.cup ? ` <span class="chip-cup">Pokal</span>` : ""}</b><span class="muted">${r.oppTtr ?? "–"}${r.chance == null ? "" : " · Chance " + pct(r.chance)}</span>
            <span class="sets">${esc(r.setDetails.join("  "))}</span></div>
          <div class="row-side"><b>${esc(r.sets)}</b>${r.delta == null ? `<span class="muted">–</span>` : `<span class="dchip ${r.delta >= 0 ? "pos" : "neg"}">${r.delta >= 0 ? "+" : "−"}${Math.abs(r.delta).toFixed(1).replace(".", ",")}</span>`}</div>
        </div>`).join("")}
      </div>`; }).join("")}
      <p class="muted small">* Geschätzt mit den heutigen TTR-Werten der Gegner – die offiziellen Werte können um ein paar Punkte abweichen. Die Punkte pro Spiel sind ungerundet; offiziell wird die Summe pro Spieltag gerundet (rechts oben bei jedem Spieltag).</p>
    </section>`;

  const pc = x => x === 0 ? "0 %" : x < 0.01 ? "<1 %" : x > 0.99 ? ">99 %" : Math.round(x * 100) + " %";
  const fcHtml = !fc ? `<section class="card"><p class="muted">Für die Prognose fehlt der Liga-Spielplan.</p></section>` : (() => {
    const mine = fc.rows.find(r => r.id === D.teamId);
    const maxD = mine ? Math.max(...mine.dist) : 1;
    return `<section class="card">
      ${mine ? `<div class="fc-me">
        <div class="fc-big"><b>${mine.exp.toFixed(1).replace(".", ",")}</b><span>Ø Endplatz</span></div>
        <div class="fc-big"><b>${Math.round(mine.pts)}</b><span>Ø Pluspunkte</span></div>
        <div class="fc-big"><b class="pos">${pc(mine.top2)}</b><span>Top 2</span></div>
        <div class="fc-big"><b class="neg">${pc(mine.last2)}</b><span>Letzte 2</span></div>
      </div>
      <div class="bars">${mine.dist.map((d, r) => `<div class="bar"><i style="height:${Math.max(3, Math.round(d / maxD * 100))}%"></i><span>${r + 1}</span><em>${d >= 0.01 ? Math.round(d * 100) : ""}</em></div>`).join("")}</div>
      <div class="muted center">Wahrscheinlichkeit für jeden Endplatz deiner Mannschaft</div>` : ""}
      <div class="fc-head"><span></span><span>Team</span><span>Ø Platz</span><span>Platz 1</span><span>Letzter</span></div>
      ${fc.rows.map((r, i) => `<div class="fc-row ${r.id === D.teamId ? "me" : ""}"><span class="trank">${i + 1}</span><span class="tname">${esc(r.name)}</span>
        <b>${r.exp.toFixed(1).replace(".", ",")}</b><span class="pos">${pc(r.first)}</span><span class="neg">${pc(r.last)}</span></div>`).join("")}
      <p class="muted small">${fc.sims.toLocaleString("de-DE")} simulierte Saisonverläufe, ${fc.remaining} offene Begegnungen, gerechnet mit den Top-4-TTR-Werten jeder Mannschaft plus Zufall für Form, Tagesform und Ausfälle. Eine Prognose, keine Gewissheit – „0 %“ heißt: in keinem einzigen Durchlauf passiert. Welche Plätze Auf- oder Abstieg bedeuten, regelt deine Liga.</p>
    </section>`;
  })();

  // ----- Team -----
  const pc0 = x => Math.round(x * 100) + "\u202f%";
  const short = n => { const w = n.split(" "); return w.length > 1 ? w[0][0] + ". " + w.slice(1).join(" ") : n; };
  const teamHtml = (() => {
    const tis = teamInfo(D);
    if (!tis.length) return `<section class="card"><p class="muted">Keine offenen Spiele.</p></section>`;
    return tis.map((t, i) => `<section class="card ${i === 0 ? "match first" : ""}">
      <div class="match-head">
        <div class="when"><span>${esc(new Date(t.m.date).toLocaleDateString("de-DE", { weekday: "short", timeZone: "Europe/Berlin" }))}</span><b>${esc(new Date(t.m.date).toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", timeZone: "Europe/Berlin" }))}</b><span>${esc(fmtTime(t.m.date))}</span></div>
        <div class="who"><span class="tag">${t.home ? "HEIM" : "AUSWÄRTS"}</span><h3>${esc(t.oppName)}</h3>
          <div class="muted">Erwartet ≈ ${t.exp.toFixed(1).replace(".", ",")} : ${(10 - t.exp).toFixed(1).replace(".", ",")}</div></div>
      </div>
      <div class="wdl"><i class="w" style="width:${t.pWin * 100}%"></i><i class="d" style="width:${t.pDraw * 100}%"></i><i class="l" style="width:${t.pLoss * 100}%"></i></div>
      <div class="wdl-legend"><span class="pos">Sieg ${pc0(t.pWin)}</span><span class="warn">Remis ${pc0(t.pDraw)}</span><span class="neg">Niederlage ${pc0(t.pLoss)}</span></div>
      ${t.players.map(p => `<div class="tp ${p.name === D.me.name ? "me" : ""}">
        <div class="tp-head"><span class="tp-pos">${p.lpos}</span><b>${esc(p.name)}<small class="muted"> · ${p.einsaetze || 0}×</small></b><span class="tp-ttr">${p.ttr ?? "–"}</span></div>
        <div class="tp-games">${p.games.map(g => `<div class="tg ${g.p >= 0.6 ? "pos" : g.p <= 0.4 ? "neg" : "warn"}"><span>vs ${esc(short(g.opp.name))}<small>${g.opp.ttr ?? ""}</small></span><b>${pc0(g.p)}</b></div>`).join("")}</div>
      </div>`).join("")}
      ${t.doubles.map(d => `<div class="tdbl"><span class="tp-pos">${d.name}</span><span>${d.ours.map(p => esc(p.name.split(" ")[0])).join(" / ")}${d.n ? `<small class="muted"> (${d.n}× zusammen, ${d.rec})</small>` : ""} vs ${d.theirs.map(p => esc(short(p.name))).join(" / ")}</span>
        <b class="${d.p >= 0.6 ? "pos" : d.p <= 0.4 ? "neg" : "warn"}">${pc0(d.p)}</b></div>`).join("")}
      <p class="muted small">Aufstellung aus den Einsätzen dieser Saison (die 4 Spieler mit den meisten Spielen, in Meldereihenfolge). Doppel = die bisher häufigsten Paarungen; Chance aus dem Schnitt der beiden Spieler.</p>
    </section>`).join("");
  })();

  // ----- Vorbericht -----
  const pv = preview(D);
  const previewHtml = !pv ? `<section class="card"><p class="muted">Kein offenes Spiel im Spielplan.</p></section>` : `
    <section class="card">
      <div class="rc-story">${pv.facts.map(f => esc(f)).join(" ")}<p class="quip">😄 ${esc(pv.quip)}</p></div>
      <a class="wa" target="_top" href="whatsapp://send?text=${encodeURIComponent(pv.text)}">📲 Vorbericht in die Gruppe schicken</a>
    </section>`;

  // ----- Rückblick -----
  const rc = recap(D);
  const recapHtml = !rc ? `<section class="card"><p class="muted">Noch kein Spielbericht verfügbar – „Neu laden“ holt ihn.</p></section>` : `
    <section class="card">
      <div class="rc-head"><div><span class="tag">${esc(fmtDate(rc.r.date))} · ${rc.home ? "HEIM" : "AUSWÄRTS"}</span><h3>${esc(rc.oppName)}</h3></div>
        <div class="rc-score ${rc.ourScore > rc.theirScore ? "pos" : rc.ourScore < rc.theirScore ? "neg" : "warn"}">${rc.ourScore}:${rc.theirScore}</div></div>
      ${rc.doubles.map(d => `<div class="rc-row"><span class="res ${d.win ? "w" : "l"}">${d.win ? "S" : "N"}</span><span class="rc-name">${d.ours.map(p => esc(p.name.split(" ")[0])).join(" / ")}</span><b>${d.res}</b><span></span></div>`).join("")}
      ${rc.rows.map(e => `<div class="rc-row"><span class="res ${e.w > e.l ? "w" : e.w < e.l ? "l" : ""}">${e.w}:${e.l}</span><span class="rc-name">${esc(e.name)}<small>${e.games.map(g => `${g.win ? "✓" : "✗"} ${esc(short(g.opp))} ${g.res}`).join(" · ")}</small></span>
        <b class="${e.delta >= 0 ? "pos" : "neg"}">${e.known ? "≈ " + sign(e.delta) : "–"}</b></div>`).join("")}
      <div class="rc-story">${rc.facts.map(f => esc(f)).join(" ")}<p class="quip">😄 ${esc(rc.quip)}</p></div>
      ${rc.motm && (rc.motm.w > 0 || rc.motm.dw > 0) ? `<div class="motm"><span>⭐ Man of the Match</span><b>${esc(rc.motm.name)}</b><small>${esc(rc.motmWhy)}</small></div>` : ""}
      <div class="rc-total">TTR fürs Team gesamt: <b class="${rc.teamDelta >= 0 ? "pos" : "neg"}">≈ ${sign(rc.teamDelta)}</b></div>
      <a class="wa" target="_top" href="whatsapp://send?text=${encodeURIComponent(rc.text)}">📲 In die Mannschafts-Gruppe schicken</a>
    </section>`;

  // ----- Ziel -----
  const gi = goalInfo(D, opts.goal);
  const fmtD = d => d.toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric" });
  const goalHtml = opts.share ? "" : `
    <h2>Mein TTR-Ziel</h2>
    <section class="card">
      ${gi.goal ? `<div class="goal-top"><div><span>jetzt</span><b>${D.me.ttr}</b></div><div class="goal-arrow">→</div><div><span>Ziel</span><b>${gi.goal}</b></div></div>
      <div class="gbar"><i style="width:${Math.round(gi.progress * 100)}%"></i></div>
      <div class="gbar-legend"><span>Saisonstart ≈ ${gi.start}</span><span>${Math.round(gi.progress * 100)} %</span></div>
      ${gi.reached ? `<p class="goal-msg pos">🎉 Ziel erreicht! Zeit für ein neues.</p>` : `
      <div class="tiles goal-tiles"><div><b>${gi.remaining}</b><span>Punkte fehlen</span></div><div><b>≈ ${gi.evenWins}</b><span>Siege vs. Gleichstarke</span></div><div><b>+${(K / 2).toFixed(0)}</b><span>pro Sieg (50 %)</span></div></div>
      ${gi.path.length ? `<div class="gpath-title">Mit Siegen gegen deine nächsten Gegner:</div>
        ${gi.path.map(x => `<div class="gpath"><span>${esc(fmtDate(x.date))}</span><span class="gp-name">${esc(x.name)}</span><b class="pos">+${x.plus.toFixed(1).replace(".", ",")}</b><span class="muted">${Math.round(D.me.ttr + x.acc)}</span></div>`).join("")}
        <p class="muted small">${gi.pathReaches ? "Gewinnst du diese Einzel alle, hast du dein Ziel erreicht." : "Selbst wenn du diese alle gewinnst, fehlt noch etwas – das Ziel ist eher was für die Rückrunde."}</p>` : ""}`}` :
      `<p class="muted">Setz dir ein Ziel – die App zeigt dir, wie weit du bist und was du dafür brauchst.</p>`}
      <div class="goal-form"><input id="goal-in" type="number" inputmode="numeric" placeholder="z. B. ${Math.ceil((D.me.ttr + 50) / 50) * 50}" value="${gi.goal || ""}"><button id="goal-save">${gi.goal ? "Ändern" : "Ziel setzen"}</button></div>
    </section>
    <h2>Q-TTR-Stichtag</h2>
    <section class="card">
      <div class="goal-top"><div><span>nächster Stichtag</span><b>${fmtD(gi.qDate)}</b></div><div><span>noch</span><b>${gi.qDays} Tage</b></div></div>
      <p class="q-msg">Dein TTR liegt aktuell <b class="${gi.diffQ >= 0 ? "pos" : "neg"}">${sign(gi.diffQ)}</b> ${gi.diffQ >= 0 ? "über" : "unter"} deinem Q-TTR (${D.me.qttr}). ${gi.diffQ >= 0 ? "Bleibt das bis zum Stichtag so, steigt dein Q-TTR." : "Bis zum Stichtag kannst du das noch aufholen."}</p>
      <p class="muted small">Der Q-TTR ist der eingefrorene Wert zu den Stichtagen 11.02., 11.05., 11.08. und 11.12. Er zählt z. B. für Mannschaftsmeldungen.</p>
    </section>`;

  // ----- Alle Wettbewerbe -----
  const ag = agenda(D);
  const agendaHtml = !ag.length ? "" : `<section class="card agenda">
    ${ag.slice(0, 6).map(m => {
      const ourHome = m.comp === "Liga" ? m.homeId === D.teamId : (m.teamId ? m.homeId === m.teamId : norm0(m.home).startsWith(norm0(D.clubName)));
      return `<div class="ag-row tap"${mdA(mdKey(m.comp === "Liga" ? "Liga" : m.comp, m))}><div class="ag-date"><b>${esc(new Date(m.date).toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", timeZone: "Europe/Berlin" }))}</b><span>${esc(new Date(m.date).toLocaleDateString("de-DE", { weekday: "short", timeZone: "Europe/Berlin" }))} ${esc(fmtTime(m.date))}</span></div>
        <div class="ag-main"><span class="chip-${m.comp === "Pokal" ? "cup" : "league"}">${esc(m.comp === "Pokal" ? "Pokal" : m.comp === "Liga" && m.compName === D.leagueName ? "Liga" : m.compName)}</span><b>${ourHome ? "vs. " : "@ "}${esc(ourHome ? m.away : m.home)}</b>${m.round ? `<small>${esc(m.round)}</small>` : ""}</div><span class="chev">›</span></div>`;
    }).join("")}
  </section>`;
  const compsHtml = !(D.comps || []).length ? "" : (D.comps || []).map(c => `<section class="card">
    <div class="comp-head"><span class="chip-${c.kind === "Pokal" ? "cup" : "league"}">${esc(c.kind)}</span><b>${esc(c.name)}</b></div>
    ${c.meetings.length ? c.meetings.slice().sort((a, b) => a.date.localeCompare(b.date)).map(m => `<div class="comp-row tap ${m.done ? "" : "open"}"${mdA(mdKey(c.kind, m))}>
      <span class="comp-date">${esc(fmtDateY(m.date))}</span><span class="comp-teams">${esc(m.home)} – ${esc(m.away)}${m.round ? `<small>${esc(m.round)}</small>` : ""}</span>
      <b>${m.done && m.won != null ? `${m.won}:${m.lost}` : esc(fmtTime(m.date))}</b></div>`).join("") : `<p class="muted">Noch keine Spiele angesetzt.</p>`}
  </section>`).join("");

  // ----- Vereinschronik -----
  const curNames = new Set(((D.teams[D.teamId] && D.teams[D.teamId].players) || []).map(id => (D.players[id] || {}).name));
  const chronikHtml = !(D.chronik && Object.keys(D.chronik.seasons || {}).length) ? "" : Object.keys(D.chronik.seasons).sort().reverse().map((sz, i) => {
    const es = D.chronik.seasons[sz] || [];
    if (!es.length) return "";
    return `<details class="chron" ${i === 0 ? "open" : ""}><summary><b>Saison ${esc(sz)}</b><span>${es.map(e => e.rank ? `Platz ${e.rank}${e.teams ? "/" + e.teams : ""}` : "").filter(Boolean).join(" · ")}</span></summary>
      ${es.map(e => `<div class="chron-team"><div class="chron-head"><span>${esc(e.league)}</span><b>${esc(e.team)}</b>${e.pts ? `<small>${esc(e.pts)} Punkte · ${esc(e.games)} Spiele</small>` : ""}</div>
        ${e.players.filter(p => p.einsaetze > 0).sort((a, b) => (a.teamNr - b.teamNr) || (a.pos - b.pos)).map(p => `<div class="mini"><span class="mini-pos">${p.pos}</span><span class="mini-name">${esc(p.name)}${curNames.has(p.name) ? "" : ` <span class="chip-ex">ehemalig</span>`}</span>
          <span class="muted">${p.einsaetze}×</span><b class="${p.won >= p.lost ? "pos" : "neg"}">${p.won}:${p.lost}</b></div>`).join("")}
        ${e.doubles.length ? `<div class="muted small" style="margin-top:6px">Doppel: ${e.doubles.slice().sort((a, b) => b.n - a.n).slice(0, 3).map(x => `${esc(x.a.split(" ")[0])}/${esc(x.b.split(" ")[0])} ${x.w}:${x.l}`).join(" · ")}</div>` : ""}</div>`).join("")}
    </details>`;
  }).join("");

  const tableHtml = `<section class="card">
    ${D.table.map(t => `<div class="trow ${t.id === D.teamId ? "me" : ""}"><span class="trank">${t.rank}</span><span class="tname">${esc(t.name)}</span><span class="muted">${t.games}</span><b>${t.pts}</b></div>`).join("")}
  </section>`;

  return `<!DOCTYPE html><html><head><meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
  <style>
    :root{--bg:#0a0f1c;--card:rgba(255,255,255,.055);--card2:rgba(255,255,255,.08);--ink:#f1f4fb;--muted:#8b97b0;
      --acc:#38bdf8;--acc2:#7dd3fc;--good:#34d399;--bad:#fb7185;--warn:#fbbf24;--line:rgba(255,255,255,.08)}
    *{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
    body{margin:0;font:15px/1.35 -apple-system,system-ui;color:var(--ink);background:var(--bg);
      background-image:radial-gradient(1200px 500px at 100% -10%,rgba(56,189,248,.22),transparent 60%),radial-gradient(900px 500px at -20% 10%,rgba(37,99,235,.2),transparent 60%);
      padding:calc(env(safe-area-inset-top) + 14px) 14px 48px}
    .hero{position:relative;overflow:hidden;border-radius:26px;padding:20px;margin-bottom:18px;
      background:linear-gradient(135deg,#7dd3fc 0%,#38bdf8 30%,#0284c7 65%,#1e3a8a 100%);box-shadow:0 18px 40px rgba(56,189,248,.25)}
    .hero:after{content:"";position:absolute;right:-40px;top:-40px;width:160px;height:160px;border-radius:50%;background:radial-gradient(circle at 35% 35%,#fff,#e0f2fe 45%,#bae6fd 75%);opacity:.25}
    .hero .club{font-size:13px;opacity:.9}.hero h1{margin:2px 0 14px;font-size:26px;letter-spacing:-.4px}
    .hero .nums{display:flex;gap:10px}.hero .nums div{flex:1;background:rgba(255,255,255,.16);backdrop-filter:blur(8px);border-radius:16px;padding:10px 12px}
    .hero .nums b{display:block;font-size:26px;letter-spacing:-.5px}.hero .nums span{font-size:11px;text-transform:uppercase;letter-spacing:.6px;opacity:.85}
    .hero .stand{font-size:11px;opacity:.8;margin-top:12px}
    h2{font-size:13px;text-transform:uppercase;letter-spacing:1.2px;color:var(--muted);margin:26px 6px 10px}
    .card{background:var(--card);border:1px solid var(--line);border-radius:22px;padding:14px;margin-bottom:14px}
    .match.first{border-color:rgba(56,189,248,.5);box-shadow:0 0 0 1px rgba(56,189,248,.15),0 12px 30px rgba(0,0,0,.35)}
    .match-head{display:flex;gap:12px;align-items:center}
    .when{min-width:62px;text-align:center;background:linear-gradient(160deg,var(--acc),#1d4ed8);border-radius:16px;padding:8px 6px}
    .when b{display:block;font-size:17px}.when span{display:block;font-size:11px;opacity:.9}
    .who h3{margin:2px 0;font-size:19px;letter-spacing:-.3px}.tag{font-size:10px;font-weight:700;letter-spacing:1px;color:var(--acc2)}
    .muted{color:var(--muted);font-size:12px}.small{font-size:11px}
    .pos{color:var(--good)}.neg{color:var(--bad)}.warn{color:var(--warn)}
    .szen{margin-top:14px;background:var(--card2);border-radius:16px;padding:12px}
    .szen-title{font-size:13px;font-weight:600;margin-bottom:10px}
    .szen-row{display:flex;gap:8px;margin-bottom:6px}
    .pill{flex:1;text-align:center;border-radius:12px;padding:8px 4px;background:rgba(0,0,0,.25)}
    .pill span{display:block;font-size:11px;color:var(--muted)}.pill b{font-size:22px}
    .opps{display:flex;flex-direction:column;gap:10px;margin-top:12px}
    .opp{background:var(--card2);border-radius:18px;padding:12px}.opp.reserve{opacity:.75;border:1px dashed var(--line)}
    .opp-top{display:flex;align-items:center;gap:10px}
    .avatar{position:relative;width:44px;height:44px;border-radius:50%;display:grid;place-items:center;font-weight:700;
      background:linear-gradient(145deg,#334155,#1e293b);border:1px solid var(--line)}
    .avatar i{position:absolute;right:-4px;bottom:-4px;font-style:normal;font-size:11px;font-weight:800;background:var(--acc);color:#04263a;border-radius:9px;padding:1px 6px}
    .opp-name{flex:1;min-width:0}.opp-name b{display:block;font-size:16px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.opp-name span{font-size:12px;color:var(--muted)}
    .opp-ttr{text-align:right}.opp-ttr b{display:block;font-size:24px;letter-spacing:-.5px}.opp-ttr span{font-size:10px;color:var(--muted);letter-spacing:1px}
    .opp-mid{display:flex;align-items:center;gap:12px;margin-top:12px}
    .ring{--p:0;--c:var(--good);width:64px;height:64px;border-radius:50%;flex:none;display:grid;place-items:center;
      background:conic-gradient(var(--c) calc(var(--p)*1%),rgba(255,255,255,.08) 0)}
    .ring span{width:50px;height:50px;border-radius:50%;background:#141b2d;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:17px}
    .ring small{font-size:10px;font-weight:600}.ring.na{background:rgba(255,255,255,.08)}
    .chips{flex:1;display:flex;gap:8px}.chip{flex:1;border-radius:14px;padding:8px 10px;background:rgba(0,0,0,.25)}
    .chip span{display:block;font-size:11px;color:var(--muted)}.chip b{font-size:20px}
    .h2h{margin-top:12px;border-top:1px solid var(--line);padding-top:10px}
    .h2h.empty{font-size:12px;color:var(--muted)}
    .h2h-head{display:flex;justify-content:space-between;font-size:12px;color:var(--muted);margin-bottom:6px}.h2h-head b{font-size:15px;color:var(--ink)}
    .h2h-row{display:flex;align-items:center;gap:8px;font-size:13px;padding:3px 0}
    .h2h-date{color:var(--muted);font-size:12px;min-width:92px}
    .sets{color:var(--muted);font-size:11px;font-variant-numeric:tabular-nums}
    .res{width:22px;height:22px;border-radius:7px;display:grid;place-items:center;font-size:11px;font-weight:800;flex:none}
    .res.w{background:rgba(52,211,153,.18);color:var(--good)}.res.l{background:rgba(251,113,133,.18);color:var(--bad)}
    details{margin-top:12px;background:var(--card2);border-radius:14px;padding:10px 12px}
    summary{font-size:13px;font-weight:600;color:var(--acc2);list-style:none}summary::-webkit-details-marker{display:none}
    summary:before{content:"▸ ";}details[open] summary:before{content:"▾ ";}
    .mini{display:flex;gap:10px;align-items:center;padding:7px 0;border-top:1px solid var(--line);font-size:13px}.mini:first-of-type{border-top:0}
    .mini-pos{width:20px;color:var(--muted)}.mini-name{flex:1}
    .tiles{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:8px}
    .tiles div{background:var(--card2);border-radius:14px;padding:10px 6px;text-align:center}.tiles b{display:block;font-size:19px}.tiles span{font-size:11px;color:var(--muted)}
    .row{display:flex;gap:10px;align-items:center;padding:10px 0;border-top:1px solid var(--line)}
    .row-main{flex:1;min-width:0;display:flex;flex-direction:column}.row-side{text-align:right;display:flex;flex-direction:column;font-size:12px}.row-side b{font-size:15px}
    .trow{display:flex;gap:10px;align-items:center;padding:9px 6px;border-radius:12px;font-size:14px}
    .trow.me{background:linear-gradient(90deg,rgba(56,189,248,.28),rgba(56,189,248,.05))}
    .trank{width:22px;font-weight:800;color:var(--acc2)}.tname{flex:1}
    .foot{color:var(--muted);font-size:11px;margin:18px 6px}
    .live{display:flex;gap:8px;margin-top:10px}.live button{flex:1;border:1px solid var(--line);background:rgba(0,0,0,.25);color:var(--muted);border-radius:12px;padding:9px;font:600 14px -apple-system}
    .live button[data-r="1"].on{background:rgba(52,211,153,.22);color:var(--good);border-color:var(--good)}
    .live button[data-r="0"].on{background:rgba(251,113,133,.22);color:var(--bad);border-color:var(--bad)}
    .live.small{margin:0 0 6px}.live.small button{padding:6px;font-size:12px}
    .note-add,.note-edit{background:none;border:0;color:var(--acc2);font:600 13px -apple-system;padding:8px 0 0}
    .note-box{margin-top:10px;background:rgba(125,211,252,.08);border:1px solid rgba(125,211,252,.28);border-radius:14px;padding:10px}
    .note-box p{margin:6px 0 0;font-size:14px}.ntag{display:inline-block;font-size:11px;font-weight:600;background:rgba(125,211,252,.18);color:var(--acc2);border-radius:20px;padding:3px 9px;margin:0 5px 5px 0}
    .mini-wrap{border-top:1px solid var(--line);padding-bottom:6px}.mini-wrap .mini{border-top:0}.mini-wrap .note-add,.mini-wrap .note-edit{padding-top:0}
    #livebar{position:fixed;left:12px;right:12px;bottom:calc(env(safe-area-inset-bottom) + 12px);display:flex;align-items:center;gap:12px;padding:12px 14px;border-radius:20px;
      background:rgba(20,27,45,.92);backdrop-filter:blur(14px);border:1px solid rgba(56,189,248,.55);box-shadow:0 10px 30px rgba(0,0,0,.5);transform:translateY(150%);transition:transform .25s}
    #livebar.on{transform:none}#livebar span{display:block;font-size:11px;color:var(--muted);text-transform:uppercase;letter-spacing:.8px}
    #liveval{font-size:26px}#livediff{flex:1}#livediff b{font-size:22px}
    #livebar button{border:0;background:var(--card2);color:var(--ink);border-radius:12px;padding:8px 10px;font:600 12px -apple-system}
    #sheet{position:fixed;inset:0;background:rgba(0,0,0,.55);display:flex;align-items:flex-end;opacity:0;pointer-events:none;transition:opacity .2s;z-index:10}
    #sheet.on{opacity:1;pointer-events:auto}
    .sheet-in{width:100%;background:#141b2d;border-radius:24px 24px 0 0;padding:16px 16px calc(env(safe-area-inset-bottom) + 16px);border-top:1px solid var(--line)}
    .sheet-head{display:flex;justify-content:space-between;align-items:center;margin-bottom:12px}.sheet-head b{font-size:18px}
    .sheet-head button{border:0;background:var(--card2);color:var(--ink);border-radius:50%;width:32px;height:32px}
    .tagbtn{border:1px solid var(--line);background:var(--card2);color:var(--ink);border-radius:20px;padding:7px 11px;margin:0 6px 7px 0;font:500 13px -apple-system}
    .tagbtn.on{background:var(--acc);border-color:var(--acc);color:#04263a}
    textarea{width:100%;min-height:110px;margin-top:6px;border-radius:14px;border:1px solid var(--line);background:rgba(0,0,0,.3);color:var(--ink);font:15px -apple-system;padding:10px}
    .sheet-actions{display:flex;gap:10px;margin-top:12px}.sheet-actions button{flex:1;border:0;border-radius:14px;padding:13px;font:700 15px -apple-system}
    #sheet-del{background:var(--card2);color:var(--bad)}#sheet-save{background:linear-gradient(135deg,var(--acc),#1d4ed8);color:#fff}
    #toast{position:fixed;top:calc(env(safe-area-inset-top) + 12px);left:50%;transform:translate(-50%,-80px);background:#22c55e;color:#fff;font-weight:700;padding:9px 16px;border-radius:20px;transition:transform .25s;z-index:20}
    #toast.on{transform:translate(-50%,0)}
    .fc-me{display:grid;grid-template-columns:repeat(4,1fr);gap:8px}.fc-big{background:var(--card2);border-radius:14px;padding:10px 4px;text-align:center}
    .fc-big b{display:block;font-size:18px}.fc-big span{font-size:10px;color:var(--muted)}
    .bars{display:flex;align-items:flex-end;gap:5px;height:110px;margin:16px 2px 6px}
    .bar{flex:1;height:100%;display:flex;flex-direction:column;justify-content:flex-end;align-items:center;position:relative}
    .bar i{width:100%;border-radius:6px 6px 2px 2px;background:linear-gradient(180deg,var(--acc2),#1d4ed8)}
    .bar span{font-size:11px;color:var(--muted);margin-top:4px}.bar em{position:absolute;top:-2px;font-style:normal;font-size:10px;color:var(--ink)}
    .center{text-align:center}
    .fc-head,.fc-row{display:grid;grid-template-columns:22px 1fr 48px 52px 52px;gap:6px;align-items:center;font-size:13px;padding:8px 6px}
    .fc-head{margin-top:14px;font-size:10px;color:var(--muted);text-transform:uppercase;letter-spacing:.6px}
    .fc-row{border-radius:12px}.fc-row.me{background:linear-gradient(90deg,rgba(56,189,248,.28),rgba(56,189,248,.05))}
    .fc-row .tname{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    body{padding-bottom:110px}
    .day{margin-top:12px;background:var(--card2);border-radius:16px;padding:4px 12px}
    .day-head{display:flex;justify-content:space-between;align-items:center;padding:8px 0}
    .day-head b{display:block;font-size:14px}.day-head span{font-size:12px;color:var(--muted)}
    .day-ttr{text-align:right}.day-ttr b{display:block;font-size:20px}
    .day .row{border-top:1px solid var(--line)}
    .dchip{display:inline-block;margin-top:3px;font-weight:800;font-size:13px;border-radius:8px;padding:2px 7px;background:rgba(255,255,255,.06)}
    .season-delta{margin:4px 2px 0;font-size:13px;color:var(--muted)}.season-delta b{font-size:16px}
    .tab{display:none}.tab.on{display:block}
    .notabs .tab{display:block}.notabs #tabbar{display:none}
    .notabs #livebar{bottom:calc(env(safe-area-inset-bottom) + 12px)}.notabs #sharebar{bottom:calc(env(safe-area-inset-bottom) + 12px)}
    .notabs #sharebar ~ #livebar{bottom:calc(env(safe-area-inset-bottom) + 84px)}.notabs{padding-bottom:120px}
    #tabbar{position:fixed;left:0;right:0;bottom:0;z-index:8;display:flex;justify-content:space-around;padding:8px 6px calc(env(safe-area-inset-bottom) + 8px);
      background:rgba(10,16,30,.88);backdrop-filter:blur(18px);border-top:1px solid var(--line)}
    #tabbar button{flex:1;border:0;background:none;color:var(--muted);font:600 11px -apple-system,system-ui,Roboto,sans-serif;display:flex;flex-direction:column;align-items:center;gap:2px;padding:4px 0;border-radius:12px}
    #tabbar button i{font-style:normal;font-size:20px;filter:grayscale(1);opacity:.7}
    #tabbar button.on{color:var(--acc2);background:rgba(56,189,248,.12)}#tabbar button.on i{filter:none;opacity:1}
    #livebar{bottom:calc(env(safe-area-inset-bottom) + 76px);opacity:0;pointer-events:none;transition:opacity .2s,transform .25s}
    #livebar.on{opacity:1;pointer-events:auto}
    #sharebar{bottom:calc(env(safe-area-inset-bottom) + 76px)}
    #sharebar ~ #livebar{bottom:calc(env(safe-area-inset-bottom) + 148px)}
    body{padding-bottom:190px}
    .wdl{display:flex;height:12px;border-radius:8px;overflow:hidden;margin:14px 0 6px;background:var(--card2)}
    .wdl i{display:block;height:100%}.wdl .w{background:var(--good)}.wdl .d{background:var(--warn)}.wdl .l{background:var(--bad)}
    .wdl-legend{display:flex;justify-content:space-between;font-size:12px;font-weight:700;margin-bottom:6px}
    .tp{background:var(--card2);border-radius:14px;padding:10px 12px;margin-top:8px}.tp.me{outline:1px solid var(--acc)}
    .tp-head{display:flex;align-items:center;gap:8px}.tp-head b{flex:1}
    .tp-pos{display:inline-grid;place-items:center;min-width:24px;height:22px;border-radius:7px;background:var(--acc);color:#04263a;font-size:11px;font-weight:800;padding:0 5px}
    .tp-ttr{font-weight:800;font-size:16px}
    .tp-games{display:flex;gap:6px;margin-top:8px}.tg{flex:1;background:rgba(0,0,0,.25);border-radius:10px;padding:6px 8px;display:flex;justify-content:space-between;align-items:center;gap:6px}
    .tg span{font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;display:flex;flex-direction:column;min-width:0}.tg span small{font-size:10px;opacity:.8}.tg b{font-size:15px;white-space:nowrap}
    .tdbl{display:flex;align-items:center;gap:8px;font-size:13px;margin-top:8px;padding:8px 12px;background:var(--card2);border-radius:12px}.tdbl span:nth-child(2){flex:1}
    .rc-head{display:flex;justify-content:space-between;align-items:center;margin-bottom:8px}.rc-head h3{margin:2px 0;font-size:18px}
    .rc-score{font-size:36px;font-weight:900;letter-spacing:-1px}
    .rc-row{display:flex;align-items:center;gap:10px;padding:9px 0;border-top:1px solid var(--line)}
    .rc-row .res{width:auto;min-width:30px;padding:0 6px}.rc-name{flex:1;display:flex;flex-direction:column}.rc-name small{color:var(--muted);font-size:11px;margin-top:2px}
    .quip{margin:10px 0 0;font-style:italic;color:var(--acc2)}
    .rc-story{font-size:14px;line-height:1.5;margin:12px 0;padding:12px;border-radius:14px;background:var(--card2)}
    .motm{display:flex;flex-direction:column;align-items:center;text-align:center;margin:10px 0;padding:14px;border-radius:16px;
      background:linear-gradient(135deg,rgba(250,204,21,.18),rgba(56,189,248,.14));border:1px solid rgba(250,204,21,.45)}
    .motm span{font-size:11px;font-weight:800;letter-spacing:1px;text-transform:uppercase;color:#facc15}.motm b{font-size:20px;margin:2px 0}.motm small{color:var(--muted)}
    .rc-total{margin:10px 0 4px;font-size:14px;color:var(--muted)}.rc-total b{font-size:18px}
    .wa{display:block;text-align:center;margin-top:12px;padding:14px;border-radius:16px;background:linear-gradient(135deg,#25d366,#128c7e);color:#fff;font-weight:800;text-decoration:none}
    .goal-top{display:flex;align-items:center;justify-content:space-around;text-align:center}.goal-top span{display:block;font-size:11px;color:var(--muted);text-transform:uppercase;letter-spacing:.6px}
    .goal-top b{font-size:30px;letter-spacing:-.5px}.goal-arrow{font-size:24px;color:var(--acc)}
    .gbar{height:14px;border-radius:9px;background:var(--card2);overflow:hidden;margin:14px 0 6px}.gbar i{display:block;height:100%;border-radius:9px;background:linear-gradient(90deg,var(--acc2),var(--acc),#2563eb)}
    .gbar-legend{display:flex;justify-content:space-between;font-size:12px;color:var(--muted)}
    .goal-tiles{margin-top:12px}.goal-msg{font-weight:700;text-align:center}
    .gpath-title{font-size:13px;font-weight:600;margin:12px 0 4px}
    .gpath{display:flex;gap:10px;align-items:center;font-size:13px;padding:6px 0;border-top:1px solid var(--line)}.gp-name{flex:1}
    .goal-form{display:flex;gap:8px;margin-top:14px}.goal-form input{flex:1;min-width:0;border-radius:12px;border:1px solid var(--line);background:rgba(0,0,0,.3);color:var(--ink);font:600 17px -apple-system,system-ui,Roboto,sans-serif;padding:10px 12px}
    .goal-form button{border:0;border-radius:12px;padding:0 16px;font:700 15px -apple-system,system-ui,Roboto,sans-serif;color:#04263a;background:linear-gradient(135deg,var(--acc2),var(--acc))}
    .q-msg{font-size:14px;margin:12px 0 6px}
    #sharebar{position:fixed;left:12px;right:12px;bottom:calc(env(safe-area-inset-bottom) + 12px);z-index:5}
    #sharebar ~ #livebar{bottom:calc(env(safe-area-inset-bottom) + 84px)}
    #sharebar button{width:100%;border:0;border-radius:18px;padding:16px;font:700 17px -apple-system,system-ui,Roboto,sans-serif;color:#fff;background:linear-gradient(135deg,#25d366,#128c7e);box-shadow:0 10px 30px rgba(0,0,0,.45)}

    /* ===================== Rot-Schwarz-Thema ===================== */
    @property --p{syntax:'<number>';inherits:false;initial-value:0}
    :root{--bg:#060607;--card:#111113;--card2:rgba(255,255,255,.045);--ink:#f5f5f7;--muted:#8e8e96;--acc:#e5141f;--acc2:#ff5560;
      --good:#32d583;--bad:#ff7a85;--warn:#ffcf33;--gold:#f5c542;--line:rgba(255,255,255,.07)}
    body{font-family:-apple-system,"SF Pro Display","Inter",system-ui,Roboto,sans-serif;font-feature-settings:"tnum" 1;background:var(--bg);
      background-image:radial-gradient(900px 420px at 110% -8%,rgba(229,20,31,.22),transparent 60%),radial-gradient(700px 500px at -30% 30%,rgba(229,20,31,.07),transparent 60%)}
    .hero{background:linear-gradient(160deg,#17171a 0%,#0c0c0e 100%);border:1px solid rgba(255,255,255,.07);box-shadow:0 24px 60px rgba(0,0,0,.55),inset 0 1px 0 rgba(255,255,255,.06);border-radius:28px;padding:22px 20px 18px}
    .hero:after{display:none}
    .hero-slab{position:absolute;right:-38%;top:-60%;width:78%;height:220%;transform:rotate(22deg);background:linear-gradient(180deg,#ff2a36 0%,#c4000c 55%,#5c0006 100%);box-shadow:-20px 0 60px rgba(229,20,31,.35)}
    .hero-ball{position:absolute;right:26px;top:20px;width:38px;height:38px;border-radius:50%;background:radial-gradient(circle at 35% 30%,#fff 0%,#f3f3f3 45%,#cfcfcf 100%);box-shadow:0 8px 20px rgba(0,0,0,.45);animation:bounce 2.8s ease-in-out infinite}
    @keyframes bounce{0%,100%{transform:translateY(0)}50%{transform:translateY(-7px)}}
    .hero > *:not(.hero-slab):not(.hero-ball){position:relative}
    .brand{font-size:11px;font-weight:900;letter-spacing:3px;color:var(--acc2);margin-bottom:10px}.brand span{color:#fff;margin:0 4px}
    .hero .club{font-size:12px;color:var(--muted);opacity:1;letter-spacing:.2px}
    .hero h1{font-size:30px;font-weight:800;letter-spacing:-.8px;margin:2px 0 16px;max-width:75%}
    .hero .nums div{background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.07);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);border-radius:16px}
    .hero .nums .big{background:linear-gradient(160deg,rgba(229,20,31,.28),rgba(229,20,31,.08));border-color:rgba(255,85,96,.35)}
    .hero .nums b{font-size:28px;font-weight:800;letter-spacing:-1px}
    .hero .nums span{color:var(--muted);opacity:1;font-weight:700;font-size:10px;letter-spacing:1.4px}
    .hero .stand{color:var(--muted);opacity:1}
    h2{font-size:11px;letter-spacing:2px;font-weight:800;color:#c9c9cf;display:flex;align-items:center;gap:10px}
    h2:before{content:"";width:18px;height:3px;border-radius:2px;background:var(--acc)}
    .card{background:linear-gradient(180deg,#141417 0%,#0f0f11 100%);border:1px solid var(--line);box-shadow:0 14px 34px rgba(0,0,0,.4),inset 0 1px 0 rgba(255,255,255,.04);border-radius:22px}
    .match.first{border-color:rgba(229,20,31,.55);box-shadow:0 0 0 1px rgba(229,20,31,.18),0 18px 40px rgba(229,20,31,.12)}
    .when{background:linear-gradient(160deg,#ff2a36,#a3000a);box-shadow:0 8px 20px rgba(229,20,31,.3)}
    .tag{color:var(--acc2)}
    .ring span{background:#111113}
    .ring{animation:ringfill 1.1s cubic-bezier(.2,.8,.2,1) both}
    @keyframes ringfill{from{--p:0}}
    .tab.on .card{animation:rise .5s cubic-bezier(.2,.8,.2,1) both}
    .tab.on .card:nth-of-type(2){animation-delay:.06s}.tab.on .card:nth-of-type(3){animation-delay:.12s}.tab.on .card:nth-of-type(4){animation-delay:.18s}
    @keyframes rise{from{opacity:0;transform:translateY(14px)}to{opacity:1;transform:none}}
    html.settled .tab.on .card{animation:none!important;opacity:1!important;transform:none!important}
    #tabbar{background:rgba(6,6,7,.86);backdrop-filter:blur(22px) saturate(1.4);-webkit-backdrop-filter:blur(22px) saturate(1.4);border-top:1px solid rgba(255,255,255,.06)}
    #tabbar button i{filter:none;opacity:1;font-size:0;display:block;height:24px}
    #tabbar button i svg{width:24px;height:24px;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}
    #tabbar button{color:#6f6f77;transition:color .2s}
    #tabbar button.on{color:#fff;background:none;position:relative}
    #tabbar button.on i svg{stroke:var(--acc2);filter:drop-shadow(0 0 8px rgba(229,20,31,.6))}
    #tabbar button.on:after{content:"";position:absolute;top:-8px;left:30%;right:30%;height:3px;border-radius:0 0 3px 3px;background:var(--acc)}
    .tp.me{outline:1px solid var(--acc);box-shadow:0 0 0 4px rgba(229,20,31,.08)}
    .tp-pos{background:var(--acc);color:#fff}
    .avatar{background:linear-gradient(145deg,#26262b,#151518)}.avatar i{background:var(--acc);color:#fff}
    .trow.me,.fc-row.me{background:linear-gradient(90deg,rgba(229,20,31,.3),rgba(229,20,31,.04))}
    .trank{color:var(--acc2)}
    .gbar i{background:linear-gradient(90deg,#7a0008,var(--acc),#ff5560)}
    .bar i{background:linear-gradient(180deg,#ff5560,#8b0009)}
    .goal-arrow{color:var(--acc)}
    .goal-form button,#sheet-save{background:linear-gradient(135deg,#ff2a36,#a3000a);color:#fff}
    .tagbtn.on{background:var(--acc);border-color:var(--acc);color:#fff}
    .note-box{background:rgba(255,255,255,.035);border:1px solid rgba(255,85,96,.28)}
    .ntag{background:rgba(229,20,31,.16);color:#ffb3b8}
    .note-add,.note-edit,summary{color:var(--acc2)}
    #livebar{border-color:rgba(229,20,31,.6);background:rgba(14,14,16,.94)}
    .sheet-in{background:#121214}
    .quip{color:#ffb3b8}
    .motm{background:linear-gradient(135deg,rgba(245,197,66,.16),rgba(229,20,31,.12));border-color:rgba(245,197,66,.45)}
    .motm span{color:var(--gold)}
    .rc-story{background:rgba(255,255,255,.035);border-left:3px solid var(--acc)}
    .chip-cup,.chip-league{display:inline-block;font-size:9px;font-weight:900;letter-spacing:1px;text-transform:uppercase;border-radius:6px;padding:2px 6px;margin-right:6px;vertical-align:2px}
    .chip-league{background:rgba(229,20,31,.18);color:#ff8a92}.chip-cup{background:rgba(245,197,66,.16);color:var(--gold)}
    .agenda{padding:6px 14px}.ag-row{display:flex;gap:14px;align-items:center;padding:11px 0;border-top:1px solid var(--line)}.ag-row:first-child{border-top:0}
    .ag-date{min-width:56px}.ag-date b{display:block;font-size:17px;font-weight:800}.ag-date span{font-size:11px;color:var(--muted)}
    .ag-main{flex:1;min-width:0}.ag-main b{display:block;font-size:15px;margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.ag-main small{color:var(--muted);font-size:11px}
    .comp-head{display:flex;align-items:center;gap:6px;margin-bottom:8px}.comp-head b{font-size:15px}
    .comp-row{display:flex;gap:10px;align-items:center;padding:9px 0;border-top:1px solid var(--line);font-size:13px}
    .comp-row.open b{color:var(--acc2)}.comp-date{color:var(--muted);min-width:64px}.comp-teams{flex:1;display:flex;flex-direction:column}.comp-teams small{color:var(--muted);font-size:11px}
    /* ===================== Premium: Spiel-Seiten & Interaktion ===================== */
    .tap{cursor:pointer;transition:transform .15s ease,background .2s}
    .tap:active{transform:scale(.985)}
    .chev{color:#5d5d64;font-size:26px;font-weight:300;margin-left:auto;padding-left:6px;line-height:1}
    .ag-row .chev{font-size:22px}
    .day-head.tap .day-ttr:after{content:"›";color:#5d5d64;font-size:20px;margin-left:8px}
    .day-head.tap{display:flex}.day-head.tap .day-ttr{display:flex;align-items:center;gap:0}.day-head.tap .day-ttr>*{margin-left:8px}
    .match.tap .more{margin-top:12px;padding-top:12px;border-top:1px solid var(--line);font-size:13px;font-weight:700;color:var(--acc2);display:flex;justify-content:space-between}
    .cd{font-weight:700;color:#c9c9cf!important;margin-top:2px}
    .faces{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:12px}
    .face{display:flex;align-items:center;gap:9px;background:var(--card2);border:1px solid var(--line);border-radius:16px;padding:8px 10px;min-width:0}
    .face div:last-child{min-width:0}.face b{display:block;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.face small{font-size:11px;color:var(--muted);white-space:nowrap}
    .face-ring{--p:0;--c:var(--good);width:38px;height:38px;border-radius:50%;flex:none;display:grid;place-items:center;background:conic-gradient(var(--c) calc(var(--p)*1%),rgba(255,255,255,.08) 0);animation:ringfill 1.1s cubic-bezier(.2,.8,.2,1) both}
    .face-ring span{width:30px;height:30px;border-radius:50%;background:#111113;display:grid;place-items:center;font-size:11px;font-weight:800}
    .mini-szen{margin:12px 0 0}.mini-szen .pill{padding:6px 4px}.mini-szen .pill b{font-size:17px}
    #md{position:fixed;inset:0;z-index:30;background:var(--bg);overflow-y:auto;-webkit-overflow-scrolling:touch;transform:translateX(104%);transition:transform .38s cubic-bezier(.2,.85,.25,1);
      background-image:radial-gradient(800px 380px at 110% -10%,rgba(229,20,31,.2),transparent 60%);box-shadow:-20px 0 60px rgba(0,0,0,.6);padding:0 14px 200px;visibility:hidden;pointer-events:none}
    #md.on{transform:none;visibility:visible;pointer-events:auto}
    body.md-open{overflow:hidden}
    .md-bar{position:sticky;top:0;z-index:2;display:flex;align-items:center;gap:10px;margin:0 -14px 6px;padding:calc(env(safe-area-inset-top) + 10px) 14px 10px;background:rgba(6,6,7,.82);backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px);border-bottom:1px solid var(--line)}
    .md-bar b{flex:1;font-size:16px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-align:center}.md-bar span{width:38px}
    #md-back{width:38px;height:38px;border-radius:50%;border:1px solid var(--line);background:rgba(255,255,255,.06);display:grid;place-items:center;padding:0}
    #md-back svg{width:20px;height:20px;fill:none;stroke:#fff;stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round}
    .md-hero{position:relative;overflow:hidden;margin-top:8px;border-radius:26px;padding:18px 16px 16px;background:linear-gradient(160deg,#17171a,#0c0c0e);border:1px solid rgba(255,255,255,.07);box-shadow:0 24px 60px rgba(0,0,0,.55)}
    .md-hero:before{content:"";position:absolute;inset:auto -30% -70% -30%;height:120%;background:radial-gradient(closest-side,rgba(229,20,31,.35),transparent);pointer-events:none}
    .md-hero>*{position:relative}
    .md-chips{display:flex;align-items:center;justify-content:space-between}.md-when{font-size:12px;font-weight:800;color:#fff;background:rgba(229,20,31,.22);border:1px solid rgba(255,85,96,.35);border-radius:20px;padding:4px 10px}
    .md-vs{display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr);align-items:center;gap:10px;margin:18px 0 12px}
    .md-team{font-size:14px;font-weight:700;color:#bdbdc3;text-align:center;line-height:1.25;overflow-wrap:anywhere;hyphens:auto}.md-team.us{color:#fff}
    .md-team.us span{background:linear-gradient(180deg,transparent 62%,rgba(229,20,31,.45) 62%)}
    .md-score{font-size:34px;font-weight:900;letter-spacing:-1px;padding:6px 12px;border-radius:16px;background:rgba(255,255,255,.05);border:1px solid var(--line);min-width:84px;text-align:center}.md-score.time{font-size:22px;letter-spacing:0;padding:10px 12px}
    .md-meta{font-size:12px;color:var(--muted);text-align:center}
    .md-hall{display:block;text-align:center;margin-top:10px;font-size:13px;font-weight:600;color:#fff;text-decoration:none;background:rgba(255,255,255,.05);border-radius:12px;padding:9px}
    .md-sum{margin-top:10px;font-size:13px;color:var(--muted);text-align:right}.md-sum b{font-size:17px}
    .sim{padding:16px}
    .sim-top{display:flex;align-items:center;justify-content:space-between}
    .sim-score{display:flex;align-items:baseline;gap:6px}.sim-score b{font-size:44px;font-weight:900;letter-spacing:-2px;transition:color .2s}.sim-score i{font-size:30px;color:var(--muted);font-style:normal}
    .sim-us{color:var(--good)}.sim-them{color:var(--bad)}
    .sim-odds{text-align:right}.sim-odds span{display:block;font-size:10px;letter-spacing:1.4px;font-weight:800;color:var(--muted);text-transform:uppercase}.sim-odds b{font-size:28px;font-weight:900;display:block}
    .sim-odds small{font-size:11px;color:var(--muted)}
    .sim-bar i{transition:width .45s cubic-bezier(.2,.8,.2,1)}
    .sim-hint{font-size:12px;color:var(--muted);margin:4px 0 8px}
    .sg{display:flex;align-items:center;gap:10px;width:100%;text-align:left;border:1px solid var(--line);background:var(--card2);color:var(--ink);border-radius:14px;padding:9px 10px;margin-top:6px;font:inherit;transition:background .2s,border-color .2s,transform .12s}
    .sg:active{transform:scale(.98)}
    .sg.mine{border-color:rgba(255,85,96,.45)}
    .sg-l{min-width:34px;height:26px;border-radius:8px;display:grid;place-items:center;font-size:11px;font-weight:800;background:rgba(255,255,255,.07)}
    .sg-n{flex:1;min-width:0;display:flex;flex-direction:column}.sg-n b{font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.sg-n small{font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .sg-p{font-weight:800;font-size:14px}.sg-r{font-size:11px;font-weight:800;min-width:0}
    .sg.w{background:rgba(50,213,131,.14);border-color:rgba(50,213,131,.6)}.sg.w .sg-r{color:var(--good)}.sg.w .sg-l{background:var(--good);color:#04130b}
    .sg.l{background:rgba(255,122,133,.12);border-color:rgba(255,122,133,.55)}.sg.l .sg-r{color:var(--bad)}.sg.l .sg-l{background:var(--bad);color:#2a0004}
    .sg.w .sg-p,.sg.l .sg-p{display:none}
    .sim-foot{display:flex;align-items:center;justify-content:space-between;margin-top:12px;gap:10px}.sim-ttr{font-size:13px;color:#c9c9cf}.sim-ttr b{font-size:16px}
    .sim-reset{border:0;background:rgba(255,255,255,.07);color:#fff;border-radius:12px;padding:8px 12px;font:600 12px -apple-system,system-ui,Roboto,sans-serif}
    .sim.done .sim-score b{animation:pop .5s}
    @keyframes pop{40%{transform:scale(1.18)}}
    .chart{position:relative;margin:4px 0 14px;padding:12px 12px 6px;border-radius:18px;background:var(--card2);border:1px solid var(--line)}
    .chart svg{display:block;width:100%;height:auto;overflow:visible;touch-action:none}
    .chart circle{fill:#111113;stroke:#ff5560;stroke-width:2}.chart circle.now{fill:#ff5560}.chart circle.sel{fill:#fff;stroke:#fff;r:5}
    .chart-line{stroke-dasharray:1;stroke-dashoffset:1;animation:draw 1.4s .2s cubic-bezier(.4,0,.2,1) forwards}
    @keyframes draw{to{stroke-dashoffset:0}}
    .chart-tip{display:flex;align-items:baseline;gap:8px;margin-bottom:6px}.chart-tip b{font-size:22px;font-weight:900}.chart-tip span{font-size:12px;color:var(--muted)}.chart-tip em{font-style:normal;font-weight:800}
    .chart-hint{font-size:10px;color:#5d5d64;text-align:center;margin-top:4px}
    .tab.on.from-l{animation:slidel .32s cubic-bezier(.2,.8,.2,1)}.tab.on.from-r{animation:slider .32s cubic-bezier(.2,.8,.2,1)}
    @keyframes slidel{from{opacity:.3;transform:translateX(40px)}}@keyframes slider{from{opacity:.3;transform:translateX(-40px)}}
    #ptr{position:fixed;left:50%;top:calc(env(safe-area-inset-top) + 4px);z-index:25;width:34px;height:34px;margin-top:-50px;border-radius:50%;background:#141417;border:1px solid var(--line);display:grid;place-items:center;opacity:0;transform:translate(-50%,0);box-shadow:0 8px 24px rgba(0,0,0,.5)}
    #ptr.vis{opacity:1}#ptr i{width:16px;height:16px;border-radius:50%;border:2.5px solid #5d5d64;border-top-color:var(--acc2)}
    #ptr.ready i{border-color:var(--acc2);border-top-color:#fff}
    #ptr.spin{opacity:1;transform:translate(-50%,64px)!important;transition:transform .2s}#ptr.spin i{animation:tspin2 .8s linear infinite}
    @keyframes tspin2{to{transform:rotate(360deg)}}
    #livebar{z-index:40}
    .chron{margin:0 0 8px;background:var(--card2)}.chron summary{display:flex;justify-content:space-between;align-items:center;color:#fff}.chron summary span{font-size:12px;color:var(--muted);font-weight:600}
    .chron-team{margin-top:10px}.chron-head{display:flex;flex-direction:column;margin-bottom:4px}.chron-head span{font-size:11px;color:var(--acc2);font-weight:800;letter-spacing:.6px;text-transform:uppercase}.chron-head small{font-size:12px;color:var(--muted)}
    .chip-ex{font-size:9px;font-weight:800;letter-spacing:.8px;text-transform:uppercase;border-radius:6px;padding:2px 5px;background:rgba(255,255,255,.08);color:#bdbdc3;vertical-align:1px}
    .duel{padding:8px 0;border-top:1px solid var(--line)}.duel-h{display:flex;align-items:center;gap:8px;margin-bottom:4px}.duel-h b{flex:1}.duel-h span{font-size:12px;color:var(--muted)}.duel-h em{font-style:normal;font-weight:800}.duel-who{flex:1;font-size:12px;color:#c9c9cf}
    .md-hero{margin-bottom:6px}.card>.row:first-child{border-top:0}
    body.md-open #tbar{opacity:0;pointer-events:none}
  </style></head><body class="${opts.share ? "notabs" : ""}">
  ${opts.share ? "" : `<div id="ttr-dbg" style="position:fixed;top:calc(env(safe-area-inset-top) + 60px);left:12px;right:12px;z-index:999999;color:#39ff7a;background:#000;font:600 14px ui-monospace,monospace;padding:8px;border:1px solid #39ff7a;border-radius:8px">Diagnose v35: HTML geladen, Skript läuft noch …</div>`}
  <div class="hero">
    <div class="hero-slab"></div><div class="hero-ball"></div>
    <div class="brand">TTR<span>·</span>APP</div>
    <div class="club">${esc(D.clubName)} · Position ${myLineupPos(D)}${opts.share ? ` · geteilt von ${esc(opts.sharedBy)}` : ""}</div>
    <h1>${esc(D.me.name)}</h1>
    <div class="nums"><div class="big"><b data-count="${D.me.ttr}">${D.me.ttr}</b><span>TTR</span></div><div><b data-count="${D.me.qttr}">${D.me.qttr}</b><span>Q-TTR</span></div><div><b>${st.W}:${st.L}</b><span>Bilanz</span></div></div>
    <div class="stand">${esc(D.leagueName)} · Saison ${esc(D.season)} · Stand ${esc(stand)}</div>
  </div>
  <div class="tab ${(opts.tab || "spieltag") === "spieltag" ? "on" : ""}" data-tab="spieltag">${agendaHtml ? `<h2>Alle Wettbewerbe</h2>${agendaHtml}` : ""}<h2>Nächste Ligaspiele</h2>${opts.share ? nextHtml : compactNext}</div>
  <div class="tab" data-tab="team"><h2>Vorbericht nächster Spieltag</h2>${previewHtml}<h2>Team am nächsten Spieltag</h2>${teamHtml}<h2>Rückblick letzter Spieltag</h2>${recapHtml}${chronikHtml ? `<h2>Vereinschronik</h2><section class="card">${chronikHtml}<p class="muted small">Unsere Mannschaften früherer Saisons laut myTischtennis – „ehemalig“ = heute nicht mehr gemeldet.</p></section>` : ""}</div>
  <div class="tab" data-tab="saison"><h2>Meine Saison</h2>${seasonHtml}</div>
  ${opts.share ? "" : `<div class="tab" data-tab="ziel">${goalHtml}</div>`}
  <div class="tab" data-tab="liga"><h2>Tabelle</h2>${tableHtml}<h2>Prognose Saisonende</h2>${fcHtml}${compsHtml ? `<h2>Pokal & weitere Wettbewerbe</h2>${compsHtml}` : ""}
    ${D.log && D.log.length ? `<p class="foot">Hinweise: ${esc(D.log.join(" · "))}</p>` : ""}
    <p class="foot">Version 35 · Chance = 1 / (1 + 10^((TTR Gegner − TTR ich) / 150)) · Änderung = (Ergebnis − Chance) × ${K}, gerundet pro Spieltag.</p></div>
  <nav id="tabbar">
    <button data-go="spieltag"><i><svg viewBox="0 0 24 24"><circle cx="9.5" cy="9.5" r="6.5"/><path d="M14.2 14.2l5.3 5.3"/><circle cx="19" cy="5" r="1.6"/></svg></i>Spieltag</button><button data-go="team"><i><svg viewBox="0 0 24 24"><circle cx="9" cy="8" r="3.2"/><path d="M3 19c.6-3.3 3-5 6-5s5.4 1.7 6 5"/><circle cx="17" cy="9" r="2.6"/><path d="M16 14.2c2.6.1 4.4 1.6 5 4.3"/></svg></i>Team</button><button data-go="saison"><i><svg viewBox="0 0 24 24"><path d="M4 19h16"/><path d="M5 15l4-4 3 3 6-7"/><path d="M15 7h3v3"/></svg></i>Saison</button>
    ${opts.share ? "" : `<button data-go="ziel"><i><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r="1.2"/></svg></i>Ziel</button>`}<button data-go="liga"><i><svg viewBox="0 0 24 24"><path d="M8 4h8v5a4 4 0 0 1-8 0z"/><path d="M8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4"/><path d="M12 13v4M8.5 20h7"/></svg></i>Liga</button>
  </nav>
  ${opts.shareButton ? `<div id="sharebar"><button id="sharebtn">📤 An ${esc(opts.sharedTo)} schicken – Fenster schließen</button></div>` : ""}
  <div id="livebar"><div><span>Live-TTR</span><b id="liveval"></b></div><div id="livediff"></div><button id="livereset">Zurücksetzen</button></div>
  <div id="sheet"><div class="sheet-in">
    <div class="sheet-head"><b id="sheet-name"></b><button id="sheet-close">✕</button></div>
    <div id="sheet-tags"></div>
    <textarea id="sheet-text" placeholder="z. B. kurzer Aufschlag in die VH, lange Noppen auf der RH, wird im 5. Satz nervös …"></textarea>
    <div class="sheet-actions"><button id="sheet-del">Löschen</button><button id="sheet-save">Speichern</button></div>
  </div></div>
  <div id="toast"></div>
  <script>window.onerror=function(m,u,l){try{var d=document.getElementById("ttr-err")||document.body.appendChild(Object.assign(document.createElement("div"),{id:"ttr-err"}));d.style.cssText="position:fixed;left:10px;right:10px;top:calc(env(safe-area-inset-top) + 10px);z-index:99999;background:#e5141f;color:#fff;font:600 13px -apple-system,system-ui;padding:10px 12px;border-radius:12px";d.textContent="Fehler in der Ansicht: "+m+" (Zeile "+l+") – bitte Screenshot an Claude";}catch(e){}};</script>
  ${opts.share ? "" : `<div id="md"><div class="md-bar"><button id="md-back"><svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg></button><b id="md-title"></b><span></span></div><div id="md-body"></div></div>
  <div id="ptr"><i></i></div>
  ${pages.map(p => `<template data-k="${p.key}" data-t="${esc(p.title)}">${p.html.replace('<div class="md-recap"></div>', recapHtml)}</template>`).join("")}`}
  <script>
  const K = ${K}, ME = ${D.me.ttr};
  const NOTES = ${JSON.stringify(notes || {}).replace(/</g, "\\u003c")};
  const TAGS = ${JSON.stringify(TAGS)};
  const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
  const escH = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  function toast(t) { const el = $("#toast"); el.textContent = t; el.classList.add("on"); setTimeout(() => el.classList.remove("on"), 1600); }

  // ----- Notizen -----
  function renderNotes() {
    $$(".note").forEach(el => {
      const n = NOTES[el.dataset.id];
      el.innerHTML = n && (n.text || (n.tags && n.tags.length))
        ? \`<div class="note-box">\${(n.tags || []).map(t => \`<span class="ntag">\${escH(t)}</span>\`).join("")}\${n.text ? \`<p>\${escH(n.text).replace(/\\n/g, "<br>")}</p>\` : ""}<button class="note-edit">✏️ Bearbeiten</button></div>\`
        : \`<button class="note-add">📝 Notiz hinzufügen</button>\`;
    });
  }
  let cur = null;
  function openSheet(id, name) {
    cur = { id, name };
    const n = NOTES[id] || { text: "", tags: [] };
    $("#sheet-name").textContent = name;
    $("#sheet-text").value = n.text || "";
    $("#sheet-tags").innerHTML = TAGS.map(t => \`<button class="tagbtn \${(n.tags || []).includes(t) ? "on" : ""}">\${escH(t)}</button>\`).join("");
    $("#sheet").classList.add("on");
  }
  function closeSheet() { $("#sheet").classList.remove("on"); cur = null; }
  function save(del) {
    if (!cur) return;
    const tags = del ? [] : $$("#sheet-tags .tagbtn.on").map(b => b.textContent);
    const text = del ? "" : $("#sheet-text").value.trim();
    if (!text && !tags.length) delete NOTES[cur.id]; else NOTES[cur.id] = { name: cur.name, text, tags };
    const payload = { id: cur.id, name: cur.name, text, tags };
    if (window.parent !== window) parent.postMessage({ ttrSave: payload }, "*");
    else location.href = "ttrapp://save?d=" + encodeURIComponent(JSON.stringify(payload));
    renderNotes(); closeSheet(); toast(del ? "Notiz gelöscht" : "Notiz gespeichert ✓");
  }
  document.addEventListener("click", e => {
    const t = e.target;
    if (t.matches(".note-add, .note-edit")) { const n = t.closest(".note"); openSheet(n.dataset.id, n.dataset.name); }
    else if (t.matches(".tagbtn")) t.classList.toggle("on");
    else if (t.id === "sheet-save") save(false);
    else if (t.id === "sheet-del") save(true);
    else if (t.id === "sheet-close" || t.id === "sheet") closeSheet();
    else if (t.matches(".live button")) {
      const box = t.closest(".live"), on = t.classList.contains("on");
      box.querySelectorAll("button").forEach(b => b.classList.remove("on"));
      if (!on) t.classList.add("on");
      updateLive();
    } else if (t.id === "livereset") { $$(".live button.on").forEach(b => b.classList.remove("on")); updateLive(); }
  });

  // ----- Live-TTR -----
  function updateLive() {
    const sel = $$(".live button.on");
    const bar = $("#livebar");
    if (!sel.length) { bar.classList.remove("on"); return; }
    let sum = 0, w = 0;
    sel.forEach(b => { const r = +b.dataset.r; sum += r - parseFloat(b.closest(".live").dataset.c); w += r; });
    const d = Math.round(sum * K);
    $("#liveval").textContent = (ME + d) + "";
    $("#livediff").innerHTML = \`<b class="\${d >= 0 ? "pos" : "neg"}">\${d > 0 ? "+" : d < 0 ? "−" : "±"}\${Math.abs(d)}</b><span>\${w}:\${sel.length - w} Einzel</span>\`;
    bar.classList.add("on");
  }
  renderNotes();
  // ----- Zahlen hochzählen -----
  document.querySelectorAll("[data-count]").forEach(function (el) {
    const end = parseInt(el.getAttribute("data-count"), 10);
    if (!(end > 0)) return;
    const t0 = performance.now(), dur = 900, start = Math.max(0, end - 400);
    (function step(t) {
      const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3);
      el.textContent = Math.round(start + (end - start) * e);
      if (k < 1) requestAnimationFrame(step);
    })(t0);
  });
  // ----- Tabs -----
  function go(tab, dir) {
    if (document.body.classList.contains("notabs")) return;
    $$(".tab").forEach(t => { t.classList.toggle("on", t.dataset.tab === tab); t.classList.remove("from-l", "from-r"); if (dir && t.dataset.tab === tab) t.classList.add("from-" + dir); });
    $$("#tabbar button").forEach(b => b.classList.toggle("on", b.dataset.go === tab));
    window.scrollTo(0, 0);
    if (dir) { try { navigator.vibrate && navigator.vibrate(6); } catch (e) { } }
  }
  $$("#tabbar button").forEach(b => b.onclick = () => { const cur = ORDER0.indexOf(($(".tab.on") || { dataset: {} }).dataset.tab), nx = ORDER0.indexOf(b.dataset.go); go(b.dataset.go, nx > cur ? "l" : nx < cur ? "r" : ""); });
  const ORDER0 = $$("#tabbar button").map(b => b.dataset.go);
  go(${JSON.stringify(opts.tab || "spieltag")});
  // ----- Ziel -----
  const gs = document.getElementById("goal-save");
  if (gs) gs.onclick = () => {
    const v = parseInt($("#goal-in").value, 10);
    if (!(v > 0)) { toast("Bitte eine Zahl eingeben"); return; }
    if (window.parent !== window) parent.postMessage({ ttrGoal: v }, "*");
    else location.href = "ttrapp://goal?v=" + v;
  };
  // ===================== Premium: Spiel-Seiten, Simulator, Gesten =====================
  const buzz = () => { try { navigator.vibrate && navigator.vibrate(8); } catch (e) { } };
  function rel(iso) {
    const d = new Date(iso), n = new Date();
    const k = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - new Date(n.getFullYear(), n.getMonth(), n.getDate())) / 864e5);
    return k === 0 ? "Heute" : k === 1 ? "Morgen" : k === -1 ? "Gestern" : k > 1 ? "in " + k + " Tagen" : "vor " + (-k) + " Tagen";
  }
  const fillRel = root => root.querySelectorAll("[data-date]").forEach(el => { el.textContent = rel(el.dataset.date); });
  fillRel(document);
  const IOS = /iPhone|iPad|iPod/.test(navigator.userAgent);
  const MD = document.getElementById("md");
  function openMd(k) {
    if (!MD) return;
    const tpl = document.querySelector('template[data-k="' + k + '"]');
    if (!tpl) return;
    let pg = document.querySelector('#md-body > [data-k="' + k + '"]');
    if (!pg) {
      pg = document.createElement("div"); pg.dataset.k = k; pg.innerHTML = tpl.innerHTML;
      $("#md-body").appendChild(pg);
      fillRel(pg); renderNotes();
      pg.querySelectorAll(".sim").forEach(initSim);
      pg.querySelectorAll(".md-hall").forEach(a => { const q = a.href.split("?q=")[1]; a.href = (IOS ? "https://maps.apple.com/?q=" : "https://maps.google.com/?q=") + q; });
    }
    $$("#md-body > div").forEach(d => { d.hidden = d !== pg; });
    $("#md-title").textContent = tpl.dataset.t;
    MD.scrollTop = 0; MD.classList.add("on"); document.body.classList.add("md-open"); buzz();
  }
  function closeMd() { if (MD) { MD.classList.remove("on"); document.body.classList.remove("md-open"); } }
  // ----- Spiel durchspielen -----
  const pctS = x => x > 0.995 && x < 1 ? ">99 %" : x < 0.005 && x > 0 ? "<1 %" : Math.round(x * 100) + " %";
  function initSim(el) { el._d = JSON.parse(el.dataset.sim); el._s = el._d.g.map(() => null); updSim(el); }
  function updSim(el) {
    const g = el._d.g, s = el._s;
    let us = 0, th = 0, dist = [1], d = 0, mine = 0;
    g.forEach((x, i) => {
      const b = el.querySelector('.sg[data-i="' + i + '"]');
      b.classList.toggle("w", s[i] === 1); b.classList.toggle("l", s[i] === 0);
      b.querySelector(".sg-r").textContent = s[i] === 1 ? "Sieg" : s[i] === 0 ? "Niederlage" : "";
      if (s[i] === 1) us++; else if (s[i] === 0) th++;
      else { const nd = new Array(dist.length + 1).fill(0); dist.forEach((v, k) => { nd[k] += v * (1 - x.p); nd[k + 1] += v * x.p; }); dist = nd; }
      if (x.me && s[i] !== null) { d += (s[i] - x.p) * K; mine++; }
    });
    let pw = 0, pd = 0, pl = 0;
    dist.forEach((v, k) => { const t = us + k; if (t >= 6) pw += v; else if (t === 5) pd += v; else pl += v; });
    el.querySelector(".sim-us").textContent = us; el.querySelector(".sim-them").textContent = th;
    const over = us >= 6 || th >= 6 || us + th === 10;
    el.classList.toggle("done", over);
    el.querySelector(".sim-odds span").textContent = over ? "Endstand" : us + th ? "Siegchance jetzt" : "Siegchance";
    el.querySelector(".sim-win").textContent = over ? (us > th ? "Sieg 🎉" : us < th ? "Niederlage" : "Remis") : pctS(pw);
    el.querySelector(".sim-win").className = "sim-win " + (over ? (us > th ? "pos" : us < th ? "neg" : "warn") : pw >= 0.6 ? "pos" : pw <= 0.4 ? "neg" : "warn");
    el.querySelector(".sim-wdl").textContent = over ? "" : "Remis " + pctS(pd) + " · Niederlage " + pctS(pl);
    const bar = el.querySelectorAll(".sim-bar i");
    bar[0].style.width = pw * 100 + "%"; bar[1].style.width = pd * 100 + "%"; bar[2].style.width = pl * 100 + "%";
    const r = Math.round(d);
    el.querySelector(".sim-ttr").innerHTML = mine ? "Dein TTR: <b>" + (ME + r) + "</b> <b class='" + (r >= 0 ? "pos" : "neg") + "'>(" + (r > 0 ? "+" : r < 0 ? "−" : "±") + Math.abs(r) + ")</b>" : "Deine Einzel sind rot umrandet";
  }
  // ----- TTR-Kurve -----
  $$(".chart").forEach(ch => {
    const v = JSON.parse(ch.dataset.v), l = JSON.parse(ch.dataset.l), svg = ch.querySelector("svg"), tip = ch.querySelector(".chart-tip"), cs = [...svg.querySelectorAll("circle")];
    let last = -1;
    const pick = x => {
      const r = svg.getBoundingClientRect();
      const i = Math.max(0, Math.min(v.length - 1, Math.round((x - r.left) / r.width * (v.length - 1))));
      if (i === last) return; last = i; buzz();
      cs.forEach((c, j) => c.classList.toggle("sel", j === i));
      const dd = i ? v[i] - v[i - 1] : 0;
      tip.innerHTML = "<b>" + v[i] + "</b><span>" + escH(l[i]) + (i ? " · <em class='" + (dd >= 0 ? "pos" : "neg") + "'>" + (dd > 0 ? "+" : dd < 0 ? "−" : "±") + Math.abs(dd) + "</em>" : "") + "</span>";
    };
    svg.addEventListener("click", e => pick(e.clientX));
    svg.addEventListener("touchstart", e => pick(e.touches[0].clientX), { passive: true });
    svg.addEventListener("touchmove", e => { pick(e.touches[0].clientX); e.preventDefault(); }, { passive: false });
  });
  document.addEventListener("click", e => {
    const t = e.target;
    if (t.closest("#md-back")) { closeMd(); return; }
    const sg = t.closest(".sg");
    if (sg) { const el = sg.closest(".sim"), i = +sg.dataset.i, v = el._s[i]; el._s[i] = v === null ? 1 : v === 1 ? 0 : null; buzz(); updSim(el); return; }
    if (t.closest(".sim-reset")) { const el = t.closest(".sim"); el._s = el._s.map(() => null); updSim(el); return; }
    if (t.closest("button, a, .live, .note, textarea, input, summary, #sheet")) return;
    const m = t.closest("[data-md]");
    if (m) openMd(m.dataset.md);
  });
  // ----- Gesten: Wischen zwischen Tabs, zurück, Ziehen zum Aktualisieren -----
  const ORDER = $$("#tabbar button").map(b => b.dataset.go);
  let tx = 0, ty = 0, tt = 0, pulling = false;
  const ptr = document.getElementById("ptr");
  function reloadAll() {
    if (window.parent !== window) parent.postMessage({ ttrReload: 1 }, "*"); else location.href = "ttrapp://reload";
    setTimeout(() => { if (ptr) { ptr.classList.remove("vis", "ready", "spin"); ptr.style.transform = ""; } }, 1800);
  }
  document.addEventListener("touchstart", e => {
    const p = e.touches[0]; tx = p.clientX; ty = p.clientY; tt = Date.now();
    pulling = !!ptr && !document.body.classList.contains("md-open") && window.scrollY <= 0 && !e.target.closest(".chart, #sheet");
  }, { passive: true });
  document.addEventListener("touchmove", e => {
    if (!pulling) return;
    const dy = e.touches[0].clientY - ty, dx = Math.abs(e.touches[0].clientX - tx);
    if (dy > 10 && dy > dx) {
      ptr.classList.add("vis"); ptr.classList.toggle("ready", dy > 110);
      ptr.style.transform = "translate(-50%," + Math.min(dy * 0.55, 72) + "px) rotate(" + dy * 2 + "deg)";
    }
  }, { passive: true });
  document.addEventListener("touchend", e => {
    const p = e.changedTouches[0], dx = p.clientX - tx, dy = p.clientY - ty, fast = Date.now() - tt < 700;
    if (pulling && dy > 110 && Math.abs(dx) < 60) { ptr.classList.add("spin"); buzz(); reloadAll(); }
    else if (ptr && !ptr.classList.contains("spin")) { ptr.classList.remove("vis", "ready"); ptr.style.transform = ""; }
    pulling = false;
    if (Math.abs(dx) > 70 && Math.abs(dy) < 50 && fast && !e.target.closest(".chart, .sim, #sheet, .live")) {
      if (document.body.classList.contains("md-open")) { if (dx > 0) closeMd(); return; }
      if (document.body.classList.contains("notabs")) return;
      const cur = ORDER.indexOf(($(".tab.on") || { dataset: {} }).dataset.tab), nx = cur + (dx < 0 ? 1 : -1);
      if (cur >= 0 && nx >= 0 && nx < ORDER.length) go(ORDER[nx], dx < 0 ? "l" : "r");
    }
  }, { passive: true });
  const sb = document.getElementById("sharebtn");
  if (sb) sb.onclick = async () => {
    if (window.parent === window && !navigator.userAgent.includes("Chrome")) { location.href = "ttrapp://share"; sb.textContent = "Jetzt oben auf „Close“ tippen ↑"; return; }
    const clone = document.documentElement.cloneNode(true);
    const bar = clone.querySelector("#sharebar"); if (bar) bar.remove();
    clone.querySelectorAll(".live button.on").forEach(b => b.classList.remove("on"));
    const file = new File(["<!DOCTYPE html>" + clone.outerHTML], ${JSON.stringify(opts.fileName || "TTR.html")}, { type: "text/html" });
    try {
      if (!(navigator.canShare && navigator.canShare({ files: [file] }))) throw new Error("x");
      await navigator.share({ files: [file], title: "TTR-Auswertung" });
    } catch (e) {
      if (e && e.name === "AbortError") return;
      alert("Teilen direkt aus der App klappt hier nicht. Die Datei liegt in: Dateien › iCloud Drive › Scriptable › TTR-Teilen – dort lange drücken › Teilen › WhatsApp.");
    }
  };
  (function(){ var d = document.getElementById("ttr-dbg"); if (d) d.remove(); })();
  setTimeout(function(){ document.documentElement.classList.add("settled"); }, 1200);
  </script>
  </body></html>`;
}

// ---------- Widget ----------
function buildWidget(D) {
  const w = new ListWidget();
  const g = new LinearGradient();
  g.colors = [new Color("#c4000c"), new Color("#3a0004"), new Color("#0b0b0c")];
  g.locations = [0, 0.55, 1];
  g.startPoint = new Point(0, 0); g.endPoint = new Point(1, 1);
  w.backgroundGradient = g;
  w.setPadding(12, 14, 12, 14);
  const white = Color.white();
  const t = w.addText(`TTR ${D ? D.me.ttr : "–"}`);
  t.font = Font.boldSystemFont(20); t.textColor = white;
  if (!D) { const x = w.addText("App einmal öffnen"); x.textColor = white; x.font = Font.systemFont(12); return w; }
  const up = upcomingInfo(D)[0];
  w.addSpacer(4);
  if (!up) { const x = w.addText("Keine offenen Spiele"); x.textColor = white; return w; }
  const h = w.addText(`${fmtDate(up.m.date)} ${fmtTime(up.m.date)}`);
  h.font = Font.mediumSystemFont(12); h.textColor = new Color("#ffffff", 0.85);
  const n = w.addText(`${up.home ? "vs." : "@"} ${up.team.name}`);
  n.font = Font.boldSystemFont(13); n.textColor = white; n.lineLimit = 2;
  w.addSpacer(6);
  for (const p of up.likely) {
    if (p.ttr == null) continue;
    const l = w.addText(`${p.pos}. ${p.name.split(" ").pop()} ${p.ttr} · ${pct(p.chance)} · ${sign(p.plus)}/${sign(p.minus)}${p.h2h.list.length ? ` · ${p.h2h.w}:${p.h2h.l}` : ""}`);
    l.font = Font.systemFont(11); l.textColor = white; l.lineLimit = 1;
  }
  if (up.szen) {
    w.addSpacer(4);
    const s = w.addText(up.szen.map(x => `${x.w}S ${sign(x.d)}`).join("  "));
    s.font = Font.boldSystemFont(12); s.textColor = new Color("#ffb3b8");
  }
  return w;
}

// ---------- Für Mitspieler teilen ----------
function shareText(D, from) {
  const L = [];
  const first = D.me.name.split(" ")[0];
  L.push(`🏓 *TTR-Check für ${first}*`);
  L.push(`Dein TTR: *${D.me.ttr}* (Q-TTR ${D.me.qttr}) · Position ${D.me.pos}`);
  for (const u of upcomingInfo(D).slice(0, 2)) {
    L.push("");
    L.push(`📅 *${fmtDate(u.m.date)} ${fmtTime(u.m.date)}* · ${u.home ? "Heim gegen" : "Auswärts bei"} ${u.team.name}`);
    for (const p of u.likely) {
      const h = p.h2h.list.length ? ` · bisher ${p.h2h.w}:${p.h2h.l}` : "";
      L.push(p.ttr == null ? `${p.pos}. ${p.name} – TTR unbekannt${h}`
        : `${p.pos}. ${p.name} (${p.ttr}) – ${pct(p.chance)} · Sieg ${sign(p.plus)} / Ndl. ${sign(p.minus)}${h}`);
    }
    if (u.szen) L.push(`➡️ 2 Siege ${sign(u.szen[0].d)} · 1 Sieg ${sign(u.szen[1].d)} · 0 Siege ${sign(u.szen[2].d)}`);
  }
  L.push("");
  L.push(`Viel Erfolg! 💪 – ${from.split(" ")[0]}`);
  return L.join("\n");
}

async function shareFlow(D) {
  const own = ((D.teams[D.teamId] && D.teams[D.teamId].players) || []).map(id => D.players[id])
    .filter(p => p && D.ownLinks && D.ownLinks[p.id] && p.name !== D.me.name)
    .sort((a, b) => (b.stamm - a.stamm) || (a.pos - b.pos));
  if (!own.length) {
    const a = new Alert(); a.title = "Keine Mitspieler gefunden";
    a.message = "Bitte einmal „Neu laden“, danach geht das Teilen."; a.addAction("OK"); await a.present(); return;
  }
  const pick = new Alert();
  pick.title = "Für wen?";
  pick.message = "Die Auswertung wird aus Sicht dieses Mitspielers erstellt.";
  own.forEach(p => pick.addAction(`${p.name}${p.stamm ? " (Pos. " + p.pos + ")" : " (Ersatz)"}`));
  pick.addCancelAction("Abbrechen");
  const i = await pick.present();
  if (i < 0) return;
  const mate = own[i];

  const wv = new WebView();
  if (!(await ensureLogin(wv))) return;
  const cfg = { ...CFG, org: D.org, season: D.season };
  const js = `Promise.race([
      (${scrapePlayer.toString()})(${JSON.stringify(cfg)}, ${JSON.stringify(D.ownLinks[mate.id])}),
      new Promise((_, rej) => setTimeout(() => rej(new Error("Zeitüberschreitung")), 90000))
    ]).then(r => completion(JSON.stringify(r))).catch(e => completion(JSON.stringify({ error: e.message })));
    0;`;
  const res = JSON.parse(await wv.evaluateJavaScript(js, true));
  if (res.error) {
    const a = new Alert(); a.title = "Fehler"; a.message = res.error; a.addAction("OK"); await a.present(); return;
  }
  const D2 = { ...D, me: res.me, myMatches: res.myMatches, history: res.history, pokal: res.pokal, log: [] };
  const first = mate.name.split(" ")[0];

  const how = new Alert();
  how.title = `Für ${first}`;
  how.message = "Wie willst du es schicken?";
  how.addAction("WhatsApp-Nachricht");
  how.addAction("Komplette Auswertung als Datei");
  how.addCancelAction("Abbrechen");
  const mode = await how.present();
  if (mode < 0) return;

  if (mode === 0) {
    // Handynummer einmalig merken, damit WhatsApp direkt im richtigen Chat aufgeht
    const KONTAKTE = fm.joinPath(fm.documentsDirectory(), "ttr-kontakte.json");
    let kontakte = {};
    try { if (fm.fileExists(KONTAKTE)) kontakte = JSON.parse(fm.readString(KONTAKTE)); } catch (e) { }
    let nr = kontakte[mate.id] || "";
    if (!nr) {
      const q = new Alert();
      q.title = `Handynummer von ${first}`;
      q.message = "Einmalig eingeben – dann öffnet sich WhatsApp künftig direkt im Chat mit ihm. Leer lassen = Kontakt in WhatsApp selbst auswählen.";
      q.addTextField("z. B. 0171 1234567", "");
      q.addAction("Weiter");
      q.addCancelAction("Abbrechen");
      if (await q.present() < 0) return;
      nr = q.textFieldValue(0).replace(/[^0-9+]/g, "");
      if (nr) { kontakte[mate.id] = nr; fm.writeString(KONTAKTE, JSON.stringify(kontakte)); }
    }
    const intl = nr.replace(/^\+/, "").replace(/^00/, "").replace(/^0/, "49");
    const text = shareText(D2, D.me.name);
    const url = intl ? `https://wa.me/${intl}?text=${encodeURIComponent(text)}` : `whatsapp://send?text=${encodeURIComponent(text)}`;
    Safari.open(url);
    return;
  }

  const fileName = `TTR-${mate.name.replace(/[^A-Za-zÄÖÜäöüß]+/g, "-")}.html`;
  const shareHtml = buildHtml(D2, {}, { share: true, sharedBy: D.me.name, fileName });
  // Datei in iCloud Drive › Scriptable › TTR-Teilen speichern (von dort aus per WhatsApp teilen)
  const dir = fm.joinPath(fm.documentsDirectory(), "TTR-Teilen");
  if (!fm.fileExists(dir)) fm.createDirectory(dir);
  const path = fm.joinPath(dir, fileName);
  fm.writeString(path, shareHtml);
  let wanted = false;
  const view = new WebView();
  view.shouldAllowRequest = req => {
    const url = req.url || "";
    if (url.startsWith("whatsapp://") || url.startsWith("https://wa.me")) { Safari.open(url); return false; }
    if (!url.startsWith("ttrapp://")) return true;
    if (url.startsWith("ttrapp://share")) wanted = true;
    return false;
  };
  await view.loadHTML(buildHtml(D2, {}, { share: true, sharedBy: D.me.name, fileName, shareButton: true, sharedTo: first }));
  await view.present(true);
  const a = new Alert();
  a.title = `Datei für ${first} ist fertig`;
  a.message = `„${fileName}“ liegt in:\nDateien › iCloud Drive › Scriptable › TTR-Teilen\n\nDort lange auf die Datei drücken › Teilen › WhatsApp.`;
  a.addAction("Ordner öffnen");
  a.addCancelAction("OK");
  if (await a.present() === 0) Safari.open("shareddocuments://" + encodeURI(path));
}

// ---------- Statusleiste & Ladebildschirm (iPhone) ----------
const BAR_CSS = `<style>
#tbar{position:fixed;z-index:99;left:50%;transform:translateX(-50%);bottom:calc(env(safe-area-inset-bottom) + 84px);display:flex;align-items:center;gap:6px;padding:5px 6px 5px 12px;border-radius:999px;background:rgba(14,14,16,.78);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);border:1px solid rgba(255,255,255,.08);box-shadow:0 6px 24px rgba(0,0,0,.45);font:600 12px -apple-system,system-ui,sans-serif;color:#cfcfd4;max-width:92vw}
#tstat{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:56vw}
#tbar.busy #tstat{color:#fff}#tbar.ok #tstat{color:#7ee2a0}#tbar.err #tstat{color:#ff8a8f}
#tbar button{border:0;border-radius:999px;background:rgba(255,255,255,.08);color:#fff;font:600 12px -apple-system,system-ui,sans-serif;padding:6px 10px}
#tbar.busy #trel{animation:tspin 1s linear infinite}
@keyframes tspin{to{transform:rotate(360deg)}}
#tprog{position:absolute;left:14px;right:14px;bottom:2px;height:2px;border-radius:2px;background:linear-gradient(90deg,#e5141f,#ff5560);transform-origin:left;transform:scaleX(0);transition:transform .4s;opacity:0}
#tbar.busy #tprog{opacity:1}
.loading #tbar{display:none}
</style>`;
const BAR_HTML = `<div id="tbar"><span id="tstat"></span><button id="trel" onclick="location.href='ttrapp://reload'">↻</button><button onclick="location.href='ttrapp://share'">Teilen</button><i id="tprog"></i></div>
<script>function ttrStatus(t,p,c){var b=document.getElementById('tbar');if(!b)return;document.getElementById('tstat').textContent=t||'';b.className=c||'';var g=document.getElementById('tprog');if(g)g.style.transform='scaleX('+((p||0)/100)+')';var l=document.getElementById('lstep');if(l){l.textContent=t||'';document.getElementById('lbar').style.width=Math.max(3,p||0)+'%';}}</script>`;
function withBar(html) {
  return html.replace("</head>", BAR_CSS + "</head>").replace("</body>", BAR_HTML + "</body>");
}
function loadingHtml() {
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">${BAR_CSS}<style>
html,body{margin:0;height:100%;background:#060607;color:#fff;font-family:-apple-system,system-ui,sans-serif}
.w{min-height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:24px;box-sizing:border-box;background:radial-gradient(circle at 50% 38%,rgba(229,20,31,.22),transparent 55%)}
.p{position:relative;width:110px;height:110px;margin-bottom:26px}
.p b{position:absolute;left:14px;top:14px;width:62px;height:62px;border-radius:50%;background:linear-gradient(135deg,#ff3a44,#b0000b);box-shadow:0 0 50px rgba(229,20,31,.55)}
.p i{position:absolute;left:62px;top:66px;width:12px;height:36px;border-radius:6px;background:#26262a;transform:rotate(-40deg)}
.p u{position:absolute;right:6px;top:0;width:18px;height:18px;border-radius:50%;background:#fff;animation:bo 1.1s ease-in-out infinite}
@keyframes bo{50%{transform:translateY(22px)}}
h1{font-size:30px;margin:0 0 10px;letter-spacing:-.02em}#lstep{color:#bdbdc3;font-size:15px;min-height:20px}
.t{width:240px;height:5px;border-radius:5px;background:#1d1d20;margin:22px auto 14px;overflow:hidden}#lbar{height:100%;width:3%;background:linear-gradient(90deg,#e5141f,#ff5560);transition:width .5s}
small{color:#77777d;font-size:13px;max-width:290px}
</style></head><body class="loading"><div class="w"><div class="p"><b></b><i></i><u></u></div><h1>Einen Moment …</h1><div id="lstep"></div><div class="t"><div id="lbar"></div></div><small>Das erste Laden dauert etwas länger. Danach öffnet die App sofort.</small></div>${BAR_HTML}</body></html>`;
}

function welcomeHtml() {
  return loadingHtml().replace(/<div class="w">[\s\S]*?<\/small><\/div>/, `<div class="w">
    <div class="p"><b></b><i></i><u></u></div>
    <div style="font-size:11px;font-weight:900;letter-spacing:3px;color:#ff5560;margin-bottom:12px">TTR<span style="color:#fff;margin:0 5px">·</span>APP</div>
    <h1 style="font-size:32px">Deine TTR-Zentrale</h1>
    <div style="color:#a5a5ab;font-size:15px;line-height:1.45;max-width:320px">Gegner, Siegchancen, Prognosen und Spielberichte für deine Mannschaft – direkt aus deinen myTischtennis-Daten.</div>
    <div style="text-align:left;margin:22px 0 4px;display:grid;gap:12px;font-size:15px">
      <div>⚡&nbsp; Siegchance & TTR-Plus/Minus für jeden Gegner</div><div>🎯&nbsp; Spiele durchspielen & Live-TTR</div><div>🏆&nbsp; Liga, Pokal und Tabellen-Prognose</div></div>
    <a href="ttrapp://login" style="display:block;width:100%;max-width:340px;margin:24px 0 14px;padding:17px;border-radius:18px;background:linear-gradient(135deg,#ff2a36,#a3000a);color:#fff;font-weight:800;font-size:17px;text-decoration:none;box-shadow:0 14px 34px rgba(229,20,31,.4)">Mit myTischtennis verbinden</a>
    <small>Du meldest dich auf der echten myTischtennis-Seite an. Dein Passwort bleibt dort. Inoffizielle App, nicht verbunden mit der myTischtennis GmbH.</small></div>`);
}

// ---------- Diagnose-Protokoll ----------
const DBG_FILE = fm.joinPath(fm.documentsDirectory(), "ttr-debug-log.txt");
function dbg(msg) {
  try {
    const old = fm.fileExists(DBG_FILE) ? fm.readString(DBG_FILE) : "";
    fm.writeString(DBG_FILE, (old.length > 20000 ? old.slice(-15000) : old) + new Date().toISOString() + " " + msg + "\n");
  } catch (e) { }
  console.log(msg);
}

// ---------- Automatische Updates ----------
// Holt höchstens alle 6 Stunden die neueste Version von GitHub und ersetzt
// dieses Skript. Klappt das nicht (kein Netz o. ä.), läuft einfach die aktuelle Version.
const APP_BUILD = 35;
const UPDATE_URL = "https://github.com/Coorpclaudelex/TTR-App/releases/latest/download/TTR-App-iPhone.js";
async function selfUpdate() {
  try {
    const last = Keychain.contains("ttr-update-check") ? Number(Keychain.get("ttr-update-check")) : 0;
    if (Date.now() - last < 6 * 3600 * 1000) return false;
    Keychain.set("ttr-update-check", String(Date.now()));
    const r = new Request(UPDATE_URL);
    r.timeoutInterval = 6;
    const code = await r.loadString();
    if (!r.response || r.response.statusCode !== 200) return false;
    if (code.length < 50000 || code.indexOf("TTR-App – für jeden Spieler") < 0) return false;
    // nur echte Neuerungen übernehmen, nie eine ältere Version
    const remoteBuild = +((code.match(/const APP_BUILD = (\d+);/) || [])[1] || 0);
    if (remoteBuild <= APP_BUILD) return false;
    const fm = module.filename.indexOf("Mobile Documents") >= 0 ? FileManager.iCloud() : FileManager.local();
    fm.writeString(module.filename, code);
    return true;
  } catch (e) { console.log("Update-Prüfung übersprungen: " + e); return false; }
}

// ---------- Start ----------
const UPDATED = !config.runsInWidget && await selfUpdate();
if (UPDATED) {
  // Neue Version ist gespeichert → direkt neu starten
  Safari.open("scriptable:///run/" + encodeURIComponent(Script.name()));
  Script.complete();
} else if (config.runsInWidget) {
  Script.setWidget(buildWidget(readCache()));
  Script.complete();
} else {
  // Gespeicherte Daten sofort zeigen, im Hintergrund aktualisieren.
  try { if (fm.fileExists(CACHE) && fm.isFileStoredIniCloud(CACHE) && !fm.isFileDownloaded(CACHE)) await fm.downloadFileFromiCloud(CACHE); } catch (e) { }
  let D = readCache();
  const notes = await readNotes();
  const GOAL_FILE = fm.joinPath(fm.documentsDirectory(), "ttr-ziel.json");
  let goal = null;
  try { if (fm.fileExists(GOAL_FILE)) goal = JSON.parse(fm.readString(GOAL_FILE)).goal || null; } catch (e) { }
  const view = new WebView();
  let loading = false, closed = false;
  const stand = d => d ? "Stand " + new Date(d.updated).toLocaleString("de-DE", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "";
  const status = async (text, pct, cls) => {
    try { await view.evaluateJavaScript(`window.ttrStatus && ttrStatus(${JSON.stringify(text)}, ${pct == null ? "null" : pct}, ${JSON.stringify(cls || "")})`); } catch (e) { }
  };
  const render = async tab => {
    let html;
    try { html = D ? withBar(buildHtml(D, notes, { goal, tab })) : loadingHtml(); }
    catch (e) {
      // Statt schwarzem Bildschirm: Fehler sichtbar machen
      html = loadingHtml().replace(/<div class="w">[\s\S]*?<\/small><\/div>/, `<div class="w"><h1>Ups – Anzeige-Fehler</h1><div id="lstep" style="color:#ff8a8f">${String(e && e.message || e).replace(/</g, "&lt;")}</div><small>Bitte Screenshot an Claude schicken. Tippe ↻, um neu zu laden.</small><a href="ttrapp://reload" style="margin-top:18px;color:#fff;font-weight:800">↻ Neu laden</a></div>`);
      dbg("buildHtml-Fehler: " + (e && e.stack || e));
    }
    dbg("render " + tab + " · HTML " + html.length + " Zeichen · Daten " + (D ? D.updated : "keine"));
    try { fm.writeString(fm.joinPath(fm.documentsDirectory(), "ttr-debug.html"), html); } catch (e) { }
    await view.loadHTML(html);
    dbg("loadHTML fertig");
    await status(D ? stand(D) : "Verbinde mit myTischtennis …", D ? null : 3);
  };
  const currentTab = async () => {
    try { return await view.evaluateJavaScript("(document.querySelector('.tab.on')||{dataset:{}}).dataset.tab||'spieltag'"); } catch (e) { return "spieltag"; }
  };
  const refresh = async () => {
    if (loading) return;
    loading = true;
    const wv = new WebView();
    await status("Aktualisiere …", 3, "busy");
    // Fortschritt aus dem Lade-Fenster abfragen
    (async () => {
      while (loading && !closed) {
        await new Promise(r => Timer.schedule(800, false, r));
        if (!loading) break;
        try {
          const p = JSON.parse(await wv.evaluateJavaScript("JSON.stringify(window.__ttrProg||null)") || "null");
          if (p && loading) await status(p.msg, p.pct, "busy");
        } catch (e) { }
      }
    })();
    try {
      const neu = await loadData(wv, true);
      loading = false;
      const tab = D ? await currentTab() : "spieltag";
      D = neu;
      if (!closed) { await render(tab); await status("✓ Aktualisiert · " + stand(D), null, "ok"); if (typeof kick === "function") Timer.schedule(700, false, kick); }
    } catch (e) {
      loading = false;
      dbg("Laden fehlgeschlagen: " + e.message);
      if (closed) return;
      if (e.message === "LOGIN") {
        if (!D) { await view.loadHTML(welcomeHtml()); return; }
        const a = new Alert();
        a.title = "Login abgelaufen";
        a.message = "myTischtennis hat dich abgemeldet. Melde dich kurz neu an, dann lädt die App die neuesten Daten.";
        a.addAction("Jetzt einloggen");
        a.addCancelAction("Später");
        if (await a.present() === 0) startLogin(); else await status("Nicht aktualisiert – Login nötig", null, "err");
        return;
      }
      if (!D) {
        const a = new Alert();
        a.title = "Fehler beim Laden";
        a.message = e.message;
        a.addAction("OK");
        await a.present();
      }
      await status(D ? "Nicht aktualisiert – " + e.message.slice(0, 60) : "Fehler: " + e.message.slice(0, 80), null, "err");
    }
  };
  // Login direkt in diesem Fenster auf der echten myTischtennis-Seite
  let loginWatch = false;
  const startLogin = async () => {
    if (loginWatch) return;
    loginWatch = true;
    await view.loadURL(CFG.base + "/login");
    const banner = `(()=>{if(document.getElementById('ttr-lb'))return 0;const d=document.createElement('div');d.id='ttr-lb';d.textContent='TTR·APP – nach dem Login geht es automatisch weiter';d.style.cssText='position:fixed;left:0;right:0;top:0;z-index:2147483647;padding:calc(env(safe-area-inset-top) + 8px) 14px 9px;background:#e5141f;color:#fff;font:700 13px -apple-system,system-ui;text-align:center';document.body.appendChild(d);return 0})()`;
    while (!closed) {
      await new Promise(r => Timer.schedule(1500, false, r));
      let path = "/login";
      try { path = await view.evaluateJavaScript("location.pathname"); await view.evaluateJavaScript(banner); } catch (e) { }
      if (/^\/(login|auth|registr|passwort)/i.test(path || "")) continue;
      let ok = false;
      try { ok = await loggedIn(new WebView()); } catch (e) { }
      if (ok) { loginWatch = false; await render("spieltag"); refresh(); return; }
    }
    loginWatch = false;
  };
  view.shouldAllowRequest = req => {
    const url = req.url || "";
    if (url.startsWith("whatsapp://") || url.startsWith("https://wa.me") || url.startsWith("https://maps.")) { Safari.open(url); return false; }
    if (!url.startsWith("ttrapp://")) return true;
    try {
      if (url.startsWith("ttrapp://login")) { startLogin(); return false; }
      if (url.startsWith("ttrapp://reload")) { refresh(); return false; }
      if (url.startsWith("ttrapp://share")) { if (D) shareFlow(D); return false; }
      if (url.startsWith("ttrapp://goal")) {
        // TTR-Ziel speichern und Ansicht neu aufbauen
        goal = parseInt(url.split("v=")[1], 10) || null;
        fm.writeString(GOAL_FILE, JSON.stringify({ goal }));
        render("ziel");
        return false;
      }
      // Notizen aus der Ansicht empfangen und in iCloud speichern
      const raw = url.split("d=")[1] || "";
      let d;
      try { d = JSON.parse(decodeURIComponent(raw)); } catch (e) { d = JSON.parse(raw); }
      if (!d.text && !(d.tags && d.tags.length)) delete notes[d.id];
      else notes[d.id] = { name: d.name, text: d.text, tags: d.tags, updated: new Date().toISOString() };
      fm.writeString(NOTES_FILE, JSON.stringify(notes));
    } catch (e) { console.log("Nicht gespeichert: " + e); }
    return false;
  };
  dbg("Start v35 · Cache " + (D ? "ja" : "nein"));
  // Erst das Fenster zeigen, dann den Inhalt laden: ein WebView, das unsichtbar geladen wurde,
  // malt auf manchen iPhones nach dem Einblenden nichts (schwarzer Bildschirm).
  const shown = view.present(true);
  dbg("present");
  await new Promise(r => Timer.schedule(150, false, r));
  await render("spieltag");
  // Sicherheitsnetz: Neu zeichnen erzwingen und Inhalte sichtbar schalten
  const kick = async () => {
    try {
      const ok = await view.evaluateJavaScript(`(function(){var b=document.body;if(!b)return "kein body";b.style.display="none";void b.offsetHeight;b.style.display="";document.documentElement.classList.add("settled");return "ok "+document.querySelectorAll(".card").length;})()`);
      dbg("kick " + ok);
    } catch (e) { dbg("kick Fehler " + e); }
  };
  Timer.schedule(700, false, kick);
  Timer.schedule(2000, false, kick);
  const alt = !D || (Date.now() - new Date(D.updated).getTime()) / 36e5 > CACHE_STUNDEN;
  if (alt) refresh();
  await shown;
  closed = true;
  Script.complete();
}
