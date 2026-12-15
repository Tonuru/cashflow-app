// Stato dell'app: collegamento al Foglio Google, copia dei dati del PC, voci in attesa.
//
// Come funziona: il programma sul PC mette nel foglio una «copia» di tutti i dati; il telefono la legge.
// Le voci nuove/modificate/eliminate dal telefono vanno nella «coda» del foglio; il PC le scrive negli
// Excel su OneDrive. Se nel frattempo qualcuno aveva già cambiato la stessa voce, il PC NON sovrascrive
// e la segnala come conflitto: il telefono lo mostra in alto.
import * as M from "./model.js";

const K_SETTINGS = "cf.settings";
const K_CACHE = "cf.copy";
const K_QUEUE = "cf.queue";
const K_SEEN = "cf.seenErrors";
const K_FOTO = "cf.photos";
const FOTO_CHUNK = 45000;              // caratteri per pezzo (una cella del foglio Google)

function load(k, d) {
  if (chiusi(k)) return d;
  try { return JSON.parse(localStorage.getItem(k) || "null") ?? d; } catch { return d; }
}
function save(k, v) {
  if (chiusi(k)) { salvaDentro(); return; }
  try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* spazio pieno */ }
}
// Telefono solo server: la copia e le voci non stanno mai in chiaro nel telefono. Restano cifrate dentro lo scrigno
// (prova.js) e si leggono solo dopo Face ID o PIN; prima nella pagina non c'è nessun dato (richiesta del 09/12/2026).
const chiusi = (k) => (k === K_CACHE || k === K_QUEUE) && serverMode();
let aperti = false;
let catena = Promise.resolve();
function salvaDentro() {
  if (!aperti) return;
  const x = JSON.parse(JSON.stringify({ cache, queue }));
  // una dopo l'altra, così la più nuova resta l'ultima scritta
  catena = catena.then(() => import("./prova.js")).then((P) => P.salvaApp(x))
    .catch(() => { /* bloccato nel frattempo: resta l'ultima salvata */ });
}

export const settings = Object.assign({ url: "", token: "", device: "", other: null }, load(K_SETTINGS, {}));
export function saveSettings(patch = {}) { Object.assign(settings, patch); save(K_SETTINGS, settings); }
/** Telefono collegato al PC solo con il server nuovo (QR di «Collega un telefono»): niente foglio Google. */
export function serverMode() { return settings.fonte === "server"; }
export const isLinked = () => serverMode() || !!(settings.url && settings.token);

const VUOTA = () => ({ copia: null, coda: [], errori: [], letto: null, altroCoda: [], blocchi: null, altroKinds: {} });
let cache = load(K_CACHE, VUOTA());
let queue = load(K_QUEUE, []);           // operazioni del telefono non ancora confermate dal foglio
let seen = new Set(load(K_SEEN, []));     // conflitti già letti
let photos = load(K_FOTO, []);           // foto degli scontrini ancora da mandare: {id, tipo, percorso, dati, inviate}
const listeners = new Set();
export const onChange = (fn) => listeners.add(fn);
const emit = (what = "data") => listeners.forEach((fn) => fn(what));
export const status = { syncing: false, error: "", offline: false, otherError: "", synced: 0 };
export const otherLinked = () => !!(settings.other && settings.other.url && settings.other.token);

export const copia = () => cache.copia;
export const profile = () => ({ utente: cache.copia?.utente || "", profilo: cache.copia?.profilo || "michele",
  altra_persona: cache.copia?.altra_persona || "" });
export const isMichele = () => profile().profilo !== "tania";
export const copyDate = () => cache.copia?.generata || null;

// ---------------------------------------------------------------- codice di collegamento (dal PC)
export function decodeCode(code) {
  // tollera spazi e a-capo aggiunti copiando il codice da mail o messaggi
  code = String(code || "").replace(/\s+/g, "");
  const i = code.indexOf("CF1.");
  if (i > 0) code = code.slice(i);
  if (!code.startsWith("CF1.")) throw new Error("Il codice deve iniziare con CF1. — copialo da Impostazioni sul PC.");
  let b = code.slice(4).replace(/-/g, "+").replace(/_/g, "/");
  b += "=".repeat((4 - (b.length % 4)) % 4);
  const j = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(b), (c) => c.charCodeAt(0))));
  if (!j.u || !j.t) throw new Error("Codice incompleto.");
  return { url: j.u, token: j.t };
}

// ---------------------------------------------------------------- dialogo con il foglio
export async function call(payload, link = settings) {
  let r;
  try {
    // text/plain: richiesta "semplice", senza controlli preliminari del browser (come vuole Apps Script)
    r = await fetch(link.url, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ ...payload, token: link.token }), redirect: "follow" });
  } catch {
    // il telefono è online ma il foglio non risponde a questa app: quasi sempre è la distribuzione dello script
    const online = navigator.onLine !== false;
    const e = new Error(online
      ? "Il foglio Google non risponde a questa app. Di solito è l'impostazione dello script: «Chi può accedere» "
        + "deve essere «Chiunque» (non «Chiunque con un account Google»). Tocca «Prova l'indirizzo» per controllare."
      : "Nessuna connessione: le voci restano sul telefono e partono appena torna la rete.");
    e.offline = !online;
    e.unreachable = online;
    throw e;
  }
  const j = await r.json().catch(() => null);
  if (!j) throw new Error("Il foglio Google non ha risposto bene. Riprova tra poco.");
  if (!j.ok) throw new Error(j.errore || "Errore dal foglio Google.");
  return j;
}

let syncAgain = false;
// tempo reale (prova.js): qualcuno ha scritto da un altro PC o telefono → giro subito e pagina ridisegnata
if (typeof document !== "undefined") {
  document.addEventListener("cf-novita", (e) => {
    if (!serverMode() || !aperti) return;
    e.preventDefault();
    sync();
  });
}
export async function sync() {
  if (serverMode()) return syncServer();
  if (!isLinked()) return;
  // voci aggiunte mentre una sincronizzazione è in corso: si mandano subito dopo, senza aspettare la prossima
  if (status.syncing) { syncAgain = true; return; }
  syncAgain = false;
  status.syncing = true;
  status.error = "";
  emit("status");
  const before = JSON.stringify([cache.copia?.generata, cache.coda, cache.errori, queue.length, cache.altroCoda,
    cache.blocchi?.locks]);
  try {
    const unsent = queue.filter((op) => !op.sent);
    if (unsent.length) {
      const r = await call({ azione: "invia", ops: unsent.map(strip), dispositivo: settings.device });
      const ok = new Set(r.ricevute || []);
      for (const op of queue) if (ok.has(op.qid)) op.sent = Date.now();
      save(K_QUEUE, queue);
    }
    try { await sendPhotos(); status.photoError = ""; } catch (e) { status.photoError = e.message; }
    const st = await call({ azione: "stato" });
    // spese comuni mandate dal telefono dell'altra persona e non ancora negli Excel: si vedono subito qui
    let altroCoda = cache.altroCoda || [];
    let altroKinds = cache.altroKinds || {};
    status.otherError = "";
    if (otherLinked()) {
      try {
        const o = await call({ azione: "coda" }, settings.other);
        altroCoda = (o.coda || []).filter((op) => op.kind === "comune").map((op) => ({ ...op, _altro: true }));
        altroKinds = {};
        for (const op of o.coda || []) altroKinds[op.kind] = (altroKinds[op.kind] || 0) + 1;
      } catch (e) { status.otherError = e.message; }
    } else { altroCoda = []; altroKinds = {}; }
    // semafori: stanno nel foglio «centrale» (quello con l'indirizzo più piccolo, come sui PC)
    let blocchi = cache.blocchi || null;
    try {
      const central = otherLinked() && settings.other.url < settings.url ? settings.other : settings;
      const r = await call({ azione: "riepilogo" }, central);
      blocchi = r.blocchi ? { at: Date.now(), locks: r.blocchi, central: central === settings ? "mio" : "altro" } : null;
    } catch { /* i semafori restano quelli dell'ultima volta */ }
    cache = { copia: st.copia || cache.copia, coda: st.coda || [], errori: st.errori || [], letto: M.nowIso(), altroCoda,
      blocchi, altroKinds, versione: Number(st.versione || 0) };
    // inviate e non più in coda = il PC le ha già scritte (o rifiutate): non servono più qui
    const inQueue = new Set(cache.coda.map((o) => o.qid));
    queue = queue.filter((op) => !op.sent || inQueue.has(op.qid));
    save(K_QUEUE, queue);
    save(K_CACHE, cache);
    status.offline = false;
    status.synced += 1;
  } catch (e) {
    status.error = e.message;
    status.offline = !!e.offline;
  } finally {
    status.syncing = false;
    const after = JSON.stringify([cache.copia?.generata, cache.coda, cache.errori, queue.length, cache.altroCoda,
      cache.blocchi?.locks]);
    emit(after !== before ? "data" : "status");
    if (syncAgain && queue.some((op) => !op.sent)) setTimeout(sync, 0);
  }
}
const strip = (op) => { const o = { ...op }; delete o.sent; return o; };

// ---------------------------------------------------------------- solo server (telefono di Michele)
// La copia dei dati la manda il PC al server, cifrata; il telefono la ricostruisce dal suo registro locale
// (cifrato nel telefono) e funziona anche senza rete con l'ultima copia. Le voci partono cifrate verso il server
// (prova.js) e restano «non ancora negli Excel» finché il PC non dice di averle scritte (o rifiutate).
async function syncServer() {
  if (status.syncing) { syncAgain = true; return; }
  syncAgain = false;
  status.syncing = true;
  status.error = "";
  emit("status");
  const before = JSON.stringify([cache.copia?.generata, cache.errori, queue.length]);
  try {
    const P = await import("./prova.js");
    const r = await P.datiDalServer();
    if (r.copia || r.fatte) applicaServer(r);
    if (r.inCoda === 0) {
      let cambiato = false;
      for (const op of queue) if (!op.sent) { op.sent = Date.now(); cambiato = true; }
      if (cambiato) save(K_QUEUE, queue);
    }
    if (r.errore) {
      status.error = r.errore;
      status.offline = !!r.offline;
    } else {
      status.offline = false;
      status.synced += 1;
    }
  } catch (e) {
    status.error = e.message || String(e);
    status.offline = navigator.onLine === false;
  } finally {
    status.syncing = false;
    const after = JSON.stringify([cache.copia?.generata, cache.errori, queue.length]);
    emit(after !== before ? "data" : "status");
    if (syncAgain) setTimeout(sync, 0);
  }
}

/** Telefono solo server, appena sbloccato: legge la copia e le voci cifrate (la prima volta le sposta lì da quelle in
 *  chiaro della versione precedente, poi le cancella). */
export async function apriDati() {
  if (!serverMode()) return;
  const P = await import("./prova.js");
  let x = await P.leggiApp();
  if (!x) {
    const vecchio = (k, d) => { try { return JSON.parse(localStorage.getItem(k) || "null") ?? d; } catch { return d; } };
    x = { cache: vecchio(K_CACHE, VUOTA()), queue: vecchio(K_QUEUE, []) };
    await P.salvaApp(x);
  }
  for (const k of [K_CACHE, K_QUEUE]) localStorage.removeItem(k);
  cache = { ...VUOTA(), ...(x.cache || {}) };
  queue = x.queue || [];
  aperti = true;
  emit("data");
}
/** Telefono solo server, appena bloccato: niente dati in memoria. */
export function chiudiDati() {
  if (!serverMode()) return;
  aperti = false;
  cache = VUOTA();
  queue = [];
}
export const datiAperti = () => !serverMode() || aperti;

/** Dopo il collegamento dal PC: da qui solo il server. Le voci mai arrivate al foglio ripartono dal server (`manda`);
 *  quelle già nel foglio le scrive il PC da lì, e la copia del server le porterà indietro. */
export async function passaAlServer(manda) {
  const restano = queue.filter((op) => !op.sent);
  for (const op of restano) await manda({ ...op });
  queue = restano;
  saveSettings({ fonte: "server" });
  cache = { ...cache, coda: [], altroCoda: [], altroKinds: {}, blocchi: null, versione: 0 };
  const P = await import("./prova.js");
  await P.salvaApp({ cache, queue });
  for (const k of [K_CACHE, K_QUEUE]) localStorage.removeItem(k);
  aperti = true;
  emit("data");
}

/** Copia ricostruita dal registro e voci che il PC ha già scritto negli Excel (o rifiutato). */
function applicaServer({ copia, fatte }) {
  const f = fatte || {};
  const errori = (cache.errori || []).slice();
  const visti = new Set(errori.map((e) => e.qid));
  for (const op of queue) {
    if (!(op.qid in f) || !f[op.qid] || visti.has(op.qid)) continue;
    errori.push({ qid: op.qid, quando: M.nowIso(), dispositivo: settings.device, messaggio: f[op.qid], op: strip(op) });
  }
  queue = queue.filter((op) => !(op.qid in f));
  save(K_QUEUE, queue);
  cache = { ...cache, copia: copia || cache.copia, coda: [], errori: errori.slice(-30), letto: M.nowIso(), altroCoda: [],
    altroKinds: {}, blocchi: null, versione: 0 };
  save(K_CACHE, cache);
}

// ---------------------------------------------------------------- foto degli scontrini (script 4)
export const scriptVersion = () => Number(cache.versione || 0);
export const photosOk = () => !serverMode() && (!cache.versione || scriptVersion() >= 4);
export const photosMsg = () => (serverMode()
  ? "Le foto degli scontrini con il server nuovo non ci sono ancora: per ora mettile dal PC."
  : "Per le foto serve lo script nuovo nel foglio Google: aggiornalo dal PC (Impostazioni → Avanzate → Vecchio collegamento con il Foglio Google).");
export const photoPendingFor = (percorso) => photos.find((p) => p.percorso === percorso) || null;

/** Mette in coda la foto (base64 JPEG) da mandare al foglio: il PC la salva in OneDrive/…/Scontrini. */
export function queuePhoto(tipo, percorso, dati) {
  const id = "f" + M.newId() + M.newId();
  photos.push({ id, tipo, percorso, dati, inviate: [] });
  try { localStorage.setItem(K_FOTO, JSON.stringify(photos)); } catch {
    photos.pop();
    throw new Error("Spazio del telefono per le foto pieno: aspetta che partano quelle in attesa (serve la rete).");
  }
  emit("data");
  sync();
  return id;
}

async function sendPhotos() {
  if (!photos.length || (cache.versione && scriptVersion() < 4)) return;
  for (const f of [...photos]) {
    const di = Math.max(1, Math.ceil(f.dati.length / FOTO_CHUNK));
    for (let i = 0; i < di; i++) {
      if (f.inviate.includes(i)) continue;
      await call({ azione: "foto_metti", id: f.id, parte: i, di, tipo: f.tipo, percorso: f.percorso,
        dati: f.dati.slice(i * FOTO_CHUNK, (i + 1) * FOTO_CHUNK) });
      f.inviate.push(i);
      save(K_FOTO, photos);
    }
    photos = photos.filter((x) => x.id !== f.id);
    save(K_FOTO, photos);
  }
}

/** Tag già usati (miei e del conto comune). */
export function tags() {
  return M.tagSuggestions(allMovsEveryYear(), years("comune").flatMap((y) => comuneMovs(y)));
}

// ---------------------------------------------------------------- conflitti e voci rifiutate
export function newErrors() { return (cache.errori || []).filter((e) => !seen.has(e.qid)); }
export function markErrorsSeen() {
  for (const e of cache.errori || []) seen.add(e.qid);
  save(K_SEEN, [...seen].slice(-200));
  emit("status");
}

// ---------------------------------------------------------------- dati (copia del PC + voci in attesa)
const yearsOf = (kind) => Object.keys(cache.copia?.[kind] || {}).map(Number).sort();
export const years = (kind) => {
  const ys = new Set(yearsOf(kind));
  for (const op of pendingOps()) if (op.kind === kind) ys.add(Number(op.year));
  return [...ys].sort();
};
const fileData = (kind, y) => cache.copia?.[kind]?.[String(y)] || null;
export const personalData = (y) => fileData("personal", y);
export const comuneData = (y) => fileData("comune", y);

/** Operazioni non ancora scritte dal PC: quelle in coda sul foglio (anche da altri telefoni) + le mie. */
export function pendingOps() {
  const byId = new Map();
  for (const op of cache.altroCoda || []) byId.set(op.qid, op);
  for (const op of cache.coda || []) byId.set(op.qid, op);
  for (const op of queue) byId.set(op.qid, op);
  return [...byId.values()].sort((a, b) => (a.t || 0) - (b.t || 0));
}
export const unsentCount = () => queue.filter((op) => !op.sent).length;

function withPending(kind, y, movs) {
  let out = movs.slice();
  for (const op of pendingOps()) {
    if (op.kind !== kind) continue;
    if (op.op === "add") {
      if (Number(op.row.data.slice(0, 4)) === y && !out.some((m) => m.id === op.row.id)) out.push({ ...op.row, _pending: true });
    } else if (op.op === "edit") {
      const i = out.findIndex((m) => m.id === op.id);
      if (i >= 0) {
        const m = { ...out[i], ...op.changes, _pending: true };
        if (m.data && Number(m.data.slice(0, 4)) !== y) out.splice(i, 1); else out[i] = m;
      } else if (op.changes.data && Number(op.changes.data.slice(0, 4)) === y && op.full) {
        out.push({ ...op.full, ...op.changes, _pending: true });
      }
    } else if (op.op === "delete") out = out.filter((m) => m.id !== op.id);
  }
  return out;
}
export const personalMovs = (y) => withPending("personal", y, personalData(y)?.movimenti || []);
export const comuneMovs = (y) => withPending("comune", y, comuneData(y)?.movimenti || []);

export function comuneInfo() {
  const ys = yearsOf("comune");
  return ys.length ? comuneData(ys[ys.length - 1]).info : null;
}
export const myKey = () => M.myQuotaKey(comuneInfo(), profile().utente);
export function meInComune() {
  const i = comuneInfo(), k = myKey(), u = profile().utente;
  return !i ? u : k === "quota_a" ? i.persona_a : k === "quota_b" ? i.persona_b : u;
}
let _comRowsKey = "", _comRows = [];
/** Le spese comuni che entrano nelle mie spese (tutti gli anni insieme: un debito può essere ripagato l'anno dopo). */
function comuneRowsAll() {
  const info = comuneInfo();
  if (!info || !myKey()) return [];
  const all = years("comune").flatMap((y) => comuneMovs(y));
  const key = JSON.stringify([cache.copia?.generata, pendingOps().length, all.length, profile().utente,
    personalInfo().comune_mappa || ""]);
  if (key !== _comRowsKey) {
    _comRowsKey = key;
    const cats = categorie(new Date().getFullYear()).filter((c) => (c.tipo || M.T.USCITA) === M.T.USCITA).map((c) => c.categoria);
    _comRows = M.mapComuneRows(M.comunePersonalRows(all, meInComune(), info.persona_a, info.persona_b), cats,
      M.comuneMappa(personalInfo()));
  }
  return _comRows;
}
export function allMovs(y) {
  return personalMovs(y).concat(comuneRowsAll().filter((m) => Number(m.data.slice(0, 4)) === y));
}
export function allMovsEveryYear() {
  const ys = new Set([...years("personal"), ...years("comune")]);
  return [...ys].flatMap((y) => allMovs(y));
}
/** Indici di tasse e contributi dell'anno (Tania); se l'anno non li ha, quelli dell'anno più vicino prima. */
export function indici(y) {
  const ys = yearsOf("personal");
  const order = [y, ...ys.filter((x) => x < y).reverse(), ...ys.filter((x) => x > y)];
  for (const x of order) {
    const ind = fileData("personal", x)?.info?.indici;
    if (ind && Object.keys(ind).length) return { ...M.INDICI_DEFAULT, ...ind, sedute_mese: settingOf("sedute_mese") };
  }
  return { ...M.INDICI_DEFAULT, sedute_mese: settingOf("sedute_mese") };
}
/** Tania ha tolto per sempre l'Educativa (Impostazioni sul PC). */
export const eduRemoved = () => !!cache.copia?.educativa_tolta;
/** Tutti i movimenti (tutti gli anni): servono al mese di gennaio, che usa il netto di dicembre. */
export function taniaMonth(y, m) {
  // anche l'anno prima: gennaio usa il netto di dicembre, e una seduta di dicembre può essere pagata a gennaio
  return M.taniaMonth(allMovs(y - 1).concat(allMovs(y)), y, m, indici);
}
const latest = (kind, y) => fileData(kind, y) || fileData(kind, yearsOf(kind).slice(-1)[0]);
// ---------------------------------------------------------------- spese fisse, scadenze, budget
const latestYear = (kind) => { const ys = yearsOf(kind); return ys.length ? ys[ys.length - 1] : new Date().getFullYear(); };
/** Spese fisse (vuote se le spese fisse sono spente in Impostazioni → Funzioni sul PC). */
export const fisse = (kind) => (feature("fisse_attive") ? latest(kind, new Date().getFullYear())?.fisse || [] : []);
export const personalInfo = () => latest("personal", new Date().getFullYear())?.info || {};
/** Scadenze, con le «fatto» mandate dal telefono e non ancora scritte dal PC già applicate. */
export function scadenze() {
  if (!feature("scadenze_attive")) return [];   // spente in Impostazioni → Funzioni sul PC
  const list = (latest("personal", new Date().getFullYear())?.scadenze || []).map((x) => ({ ...x }));
  for (const op of pendingOps()) {
    if (op.op !== "scad_done") continue;
    const x = list.find((s) => s.id === op.id);
    if (!x || x.data !== op.from) continue;
    const n = M.RIPETI_MESI[x.ripeti] ?? 12;
    if (!n) x.attiva = false; else x.data = M.addMonthsIso(x.data, n);
    x._pending = true;
  }
  return list;
}
export function doneScadenza(x) {
  enqueue({ op: "scad_done", kind: "personal", year: latestYear("personal"), id: x.id, from: x.data });
}
export function payerDefault() {
  const info = comuneInfo();
  if (!info) return "";
  const pref = info.pagato_da_predefinito || "";
  if (pref === info.persona_a || pref === info.persona_b) return pref;
  const me = meInComune();
  return me === info.persona_a || me === info.persona_b ? me : info.persona_a;
}
export function budget() {
  const i = personalInfo();
  return i.budget_attivo ? Number(i.budget_mese) || null : null;
}
export function monthSpese(y, m) {
  return isMichele() ? M.monthTotals(allMovs(y), y, m).uscite : taniaMonth(y, m).spese;
}
/** Categorie del file, con quelle nuove (o le specifiche nuove) mandate dal telefono e non ancora scritte dal PC. */
function withPendingCats(kind, rows) {
  const out = rows.map((c) => ({ ...c, sottocategorie: [...(c.sottocategorie || [])] }));
  for (const op of pendingOps()) {
    if (op.op !== "cat_add" || op.kind !== kind) continue;
    const r = op.row || {};
    const tipo = r.tipo || M.T.USCITA;
    const name = String(r.categoria || "").trim().toLowerCase();
    let c = out.find((x) => (kind === "comune" || (x.tipo || M.T.USCITA) === tipo) && x.categoria.toLowerCase() === name);
    if (!c) {
      c = kind === "comune" ? { categoria: r.categoria, budget: null, colore: r.colore || null, sottocategorie: [], _pending: true }
        : { tipo, categoria: r.categoria, budget: null, colore: r.colore || null, sottocategorie: [], _pending: true };
      out.push(c);
    }
    for (const s of r.sottocategorie || []) if (!c.sottocategorie.some((x) => x.toLowerCase() === s.toLowerCase())) c.sottocategorie.push(s);
  }
  return out;
}
export const categorie = (y) => withPendingCats("personal", latest("personal", y)?.categorie || []);
/** Specifica scritta a mano in una voce: se la categoria c'è e la specifica non è nel suo elenco, la aggiunge. */
export function rememberSub(kind, year, tipo, cat, sub) {
  sub = String(sub || "").trim();
  if (!cat || !sub) return;
  const cats = kind === "comune" ? comuneCategorie(year) : categorie(year).filter((c) => (c.tipo || M.T.USCITA) === tipo);
  const c = cats.find((x) => x.categoria === cat);
  if (!c || (c.sottocategorie || []).some((x) => x.toLowerCase() === sub.toLowerCase())) return;
  addCategory(kind, year, { tipo, categoria: cat, sottocategorie: [sub] });
}
/** Nuova categoria (o nuove specifiche di una categoria che c'è già): la scrive il PC alla prossima sincronizzazione. */
export function addCategory(kind, year, row) {
  const r = { categoria: String(row.categoria || "").trim(), sottocategorie: (row.sottocategorie || []).map((s) => String(s).trim()).filter(Boolean) };
  if (!r.categoria) return;
  if (kind !== "comune") r.tipo = row.tipo || M.T.USCITA;
  enqueue({ op: "cat_add", kind, year, row: r });
}

// ---------------------------------------------------------------- funzioni accese sul PC (Impostazioni)
export const settingOf = (key, comune = false) => M.setting(comune ? comuneInfo() || {} : personalInfo(), key);
export const feature = (key, comune = false) => !!settingOf(key, comune);
// elenchi con la data: stanno nel file del loro anno (si prendono tutti); gli altri dal file più recente
const DATATE = { personal: ["versamenti", "patrimonio", "tasse_versate", "saldi"], comune: ["versamenti"] };
/** Un elenco (obiettivi, versamenti, patrimonio, tasse…), con le voci mandate dal telefono già dentro. */
export function lista(kind, key) {
  let rows = DATATE[kind].includes(key) ? yearsOf(kind).flatMap((y) => fileData(kind, y)?.[key] || [])
    : (latest(kind, new Date().getFullYear())?.[key] || []);
  rows = rows.map((r) => ({ ...r }));
  for (const op of pendingOps()) {
    if (op.kind !== kind || op.lista !== key) continue;
    if (op.op === "lst_set") {
      const i = rows.findIndex((r) => r.id === op.row.id);
      const r = { ...op.row, _pending: true };
      if (i >= 0) rows[i] = r; else rows.push(r);
    } else if (op.op === "lst_del") rows = rows.filter((r) => r.id !== op.id);
  }
  return rows;
}
export function addItem(kind, key, row) {
  const full = { ...row, id: row.id || M.newId() };
  enqueue({ op: "lst_set", kind, lista: key, year: full.data ? Number(full.data.slice(0, 4)) : latestYear(kind), row: full });
  return full;
}
/** Sedute pagate (anche più di una dello stesso paziente): la data del pagamento va nella colonna «Incassata il». */
export async function paySedute(rows, when) {
  for (const r of rows) await editMov("personal", Number(r.data.slice(0, 4)), r.id, { incasso: when });
}
/** Semafori dei file: fogli miei, fogli dell'altra persona, conto comune. */
export function semafori() {
  const p = profile();
  const me = p.utente || "io", other = p.altra_persona || "l'altra persona";
  const b = cache.blocchi;
  const now = Date.now();
  const lock = (keys) => {
    if (!b) return null;
    for (const k of keys) { const x = b.locks?.[k]; if (x && Number(x.scade) > now) return { ...x, risorsa: k }; }
    return null;
  };
  const ops = pendingOps();
  return {
    letto: b ? b.at : null,
    righe: [
      { key: "mio", nome: `Fogli di ${me}`, lock: lock([`personale:${me}`, `foglio:${me}`, "*"]),
        coda: ops.filter((o) => o.kind === "personal" && !o._altro).length },
      { key: "altro", nome: `Fogli di ${other}`, lock: lock([`personale:${other}`, `foglio:${other}`, "*"]),
        coda: otherLinked() ? (cache.altroKinds?.personal || 0) : null },
      { key: "comune", nome: "Foglio comune", lock: lock(["comune", "*"]), coda: ops.filter((o) => o.kind === "comune").length },
    ],
  };
}
export const metodi = (y) => latest("personal", y)?.metodi || M.DEFAULT_METODI;
export const comuneCategorie = (y) => withPendingCats("comune", latest("comune", y)?.categorie || []);

// ---------------------------------------------------------------- scrittura (va in coda, poi al PC)
function qid() { return "q" + M.newId() + M.newId(); }
/** Chi vuole sapere di ogni voce messa in coda (la sincronizzazione nuova in prova). */
export const whenQueued = new Set();
function enqueue(op) {
  op.qid = qid();
  op.t = Date.now();
  queue.push(op);
  save(K_QUEUE, queue);
  for (const f of whenQueued) { try { f({ ...op }); } catch { /* la coda del foglio non si ferma mai */ } }
  emit("data");
  sync();
}
function findMov(kind, year, id) {
  return (kind === "personal" ? personalMovs(year) : comuneMovs(year)).find((m) => m.id === id);
}
const clean = (row) => Object.fromEntries(Object.entries(row).filter(([k]) => !k.startsWith("_")));

export async function addMov(kind, row) {
  const full = { ...row, id: M.newId(), inserito: M.nowIso(), modificato: "" };
  if (kind === "personal") full.origine = full.origine || "iPhone";
  else full.inserito_da = full.inserito_da || meInComune();
  enqueue({ op: "add", kind, year: Number(full.data.slice(0, 4)), row: full });
  return full;
}

/** Modifica: manda anche i valori che avevo visto, così il PC capisce se qualcuno li ha cambiati nel frattempo. */
export async function editMov(kind, year, id, changes) {
  const cur = findMov(kind, year, id);
  if (!cur) throw new Error("Voce non trovata.");
  const before = Object.fromEntries(Object.keys(changes).map((k) => [k, cur[k] ?? ""]));
  enqueue({ op: "edit", kind, year, id, changes: { ...changes, modificato: M.nowIso() }, before, full: clean(cur) });
}

// ---------------------------------------------------------------- Tania: nomi dei pazienti nascosti
// A ogni apertura dell'app i nomi sono nascosti («Paziente 1», «Paziente 2»… in ordine di prima seduta, come sul PC).
let pazShown = false;
let pazCache = null;
export const showPaz = () => pazShown;
export function setShowPaz(v) { pazShown = !!v; emit("data"); }
export function pazName(name) {
  name = name || "";
  if (pazShown || !name) return name;
  const all = allMovsEveryYear().filter(M.isProfIncome);
  if (!pazCache || pazCache.n !== all.length) {
    const first = new Map();
    for (const m of all) {
      const k = String(m.sottocategoria || "").trim().toLowerCase();
      if (!k) continue;
      const d = `${m.data || ""}|${m.inserito || ""}|${k}`;
      if (!first.has(k) || d < first.get(k)) first.set(k, d);
    }
    const codes = new Map([...first.entries()].sort((a, b) => (a[1] < b[1] ? -1 : 1)).map(([k], i) => [k, i + 1]));
    pazCache = { n: all.length, codes };
  }
  const n = pazCache.codes.get(name.trim().toLowerCase());
  return n ? `Paziente ${n}` : "Paziente";
}

export async function deleteMov(kind, year, id) {
  const cur = findMov(kind, year, id);
  const before = cur ? Object.fromEntries(["data", "tipo", "importo", "categoria", "descrizione", "pagato_da",
    "quota_a", "quota_b"].filter((k) => k in cur).map((k) => [k, cur[k] ?? ""])) : {};
  enqueue({ op: "delete", kind, year, id, before });
}

/** Avviso se la voce che sto per toccare ha già modifiche in attesa (anche dall'altro telefono). */
export function pendingFor(id) {
  return pendingOps().filter((op) => op.id === id || op.row?.id === id);
}

/** Voci (anche dell'altro telefono) che nessun PC ha ancora scritto negli Excel. */
export const notWrittenCount = () => pendingOps().length;
export const otherPendingCount = () => (cache.altroCoda || []).length;

/** Collega il foglio dell'altra persona (il suo codice CF1.): per vedere subito le sue spese comuni. */
export async function linkOther(code) {
  const link = decodeCode(code);
  if (link.url === settings.url) throw new Error("Questo è il codice del TUO foglio: serve quello dell'altra persona.");
  await call({ azione: "coda" }, link);
  saveSettings({ other: link });
  await sync();
}
export function unlinkOther() { saveSettings({ other: null }); cache.altroCoda = []; save(K_CACHE, cache); emit("data"); }

export function resetAll() {
  for (const k of [K_SETTINGS, K_CACHE, K_QUEUE, K_SEEN, K_FOTO]) localStorage.removeItem(k);
}
