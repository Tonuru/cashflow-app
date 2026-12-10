// Sincronizzazione nuova «in prova» sul telefono (fase 4). Spenta di base. Accesa, ogni voce che va nella Coda del
// foglio Google va ANCHE al server nuovo, cifrata e firmata (sync/js). Il foglio Google resta il dato vero: quello che
// arriva dal server finisce solo nel registro locale.
//
// Chiavi (come sul PC, con Face ID al posto di Windows):
// - le chiavi del telefono (firma e scambio) esistono in chiaro solo in memoria, come CryptoKey NON esportabili;
// - sul telefono stanno chiuse due volte: dentro con una chiave casuale K, fuori con una chiave AES non esportabile
//   salvata in IndexedDB («scrigno», legata a questo telefono: copiata altrove non si apre);
// - K è salvata solo chiusa: con Face ID (passkey con estensione PRF: l'iPhone dà un segreto solo dopo Face ID) e con
//   il PIN di 4 cifre (PBKDF2, metodo volutamente lento). Il PIN non si salva mai.
// - PIN: dopo 5 errori si aspetta (30 s, poi il doppio), dopo 10 il PIN non vale più: si sblocca con Face ID o con le
//   24 parole (e si sceglie un PIN nuovo). Blocco automatico dopo 15 minuti senza usare l'app.
import * as C from "./cs/cifra.mjs";
import * as A from "./cs/abbina.mjs";
import { ErroreServer, Registro, Server } from "./cs/cliente.mjs";

export const SERVER = "https://cashflow-sync.cashflow-sync-server.workers.dev";
export const ITERAZIONI = 600_000;
export const ERRORI_PRIMA_ATTESA = 5;
export const ERRORI_MASSIMI = 10;
export const ATTESA_BASE = 30;
export const SCELTE_BLOCCO = [5, 15, 30, 60];
const subtle = globalThis.crypto.subtle;
const enc = new TextEncoder();
const dec = new TextDecoder();
const ECDSA = { name: "ECDSA", namedCurve: "P-256" };
const ECDH = { name: "ECDH", namedCurve: "P-256" };

export class ErrorePin extends Error {}
export class PinSbagliato extends ErrorePin {
  constructor(restano, attesa) {
    super(attesa ? `PIN sbagliato. Aspetta ${durata(attesa)} prima di riprovare (restano ${restano} tentativi).`
      : `PIN sbagliato. Restano ${restano} tentativi.`);
    Object.assign(this, { restano, attesa });
  }
}
export class Attendi extends ErrorePin {
  constructor(secondi) { super(`Troppi PIN sbagliati: riprova tra ${durata(secondi)}.`); this.secondi = secondi; }
}
export class PinScaduto extends ErrorePin {
  constructor() { super("Dopo 10 PIN sbagliati il PIN non vale più: sblocca con Face ID o con le 24 parole."); }
}
export class SenzaPrf extends Error {
  constructor() { super("Su questo telefono Face ID non può aprire le chiavi (serve iOS 18 o più recente): si usa il PIN."); }
}
const durata = (s) => (s >= 90 ? `${Math.ceil(s / 60)} minuti` : `${Math.ceil(s)} secondi`);
export const pinValido = (pin) => /^\d{4}$/.test(String(pin || ""));

// ---------------------------------------------------------------- impostazioni (non segrete)
const K_IMP = "cf.prova";
function leggiImp() { try { return JSON.parse(localStorage.getItem(K_IMP) || "null") || {}; } catch { return {}; } }
export const impostazioni = () => ({ on: false, bloccoMin: 15, server: SERVER, ...leggiImp() });
export function imposta(patch) {
  try { localStorage.setItem(K_IMP, JSON.stringify({ ...leggiImp(), ...patch })); } catch { /* */ }
  avvisa();
}

const ascolti = new Set();
export const quandoCambia = (f) => ascolti.add(f);
const avvisa = () => ascolti.forEach((f) => { try { f(); } catch { /* */ } });

// ---------------------------------------------------------------- IndexedDB
const DB = "cashflow-prova";
let _db = null;
function db() {
  if (_db) return _db;
  _db = new Promise((ok, ko) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore("kv");
    r.onsuccess = () => ok(r.result);
    r.onerror = () => ko(r.error);
  });
  return _db;
}
async function tx(modo, f) {
  const d = await db();
  return new Promise((ok, ko) => {
    const t = d.transaction("kv", modo);
    const r = f(t.objectStore("kv"));
    t.oncomplete = () => ok(r && r.result);
    t.onerror = () => ko(t.error);
    t.onabort = () => ko(t.error);
  });
}
const idbLeggi = (k) => tx("readonly", (s) => s.get(k));
const idbScrivi = (k, v) => tx("readwrite", (s) => s.put(v, k));
const idbSvuota = () => tx("readwrite", (s) => s.clear());

// ---------------------------------------------------------------- chiusure
const aesDa = (raw, usi = ["encrypt", "decrypt"]) => subtle.importKey("raw", raw, "AES-GCM", false, usi);
async function chiudiCon(chiave, dati, aad) {
  const iv = C.casuali(12);
  const ct = new Uint8Array(await subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(aad) }, chiave, dati));
  return { iv: C.b64(iv), ct: C.b64(ct) };
}
async function apriCon(chiave, x, aad) {
  return new Uint8Array(await subtle.decrypt({ name: "AES-GCM", iv: C.deb64(x.iv), additionalData: enc.encode(aad) },
    chiave, C.deb64(x.ct)));
}
async function scrigno(crea = false) {
  let k = await idbLeggi("scrigno");
  if (!k && crea) {
    k = await subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    await idbScrivi("scrigno", k);
  }
  if (!k) throw new Error("telefono non collegato");
  return k;
}
// fuori: lo scrigno del telefono
async function salvaFuori(nome, obj) {
  await idbScrivi(nome, await chiudiCon(await scrigno(), enc.encode(JSON.stringify(obj)), "cashflow-scrigno-v1/" + nome));
}
async function leggiFuori(nome) {
  const x = await idbLeggi(nome);
  return x ? JSON.parse(dec.decode(await apriCon(await scrigno(), x, "cashflow-scrigno-v1/" + nome))) : null;
}
// dentro: K (solo da sbloccato), poi fuori
async function salvaDentro(nome, obj) {
  if (!mem.kIn) throw new ErrorePin("bloccata");
  await salvaFuori(nome, await chiudiCon(mem.kIn, enc.encode(JSON.stringify(obj)), "cashflow-dentro-v1/" + nome));
}
async function leggiDentro(nome, kIn = mem.kIn) {
  const x = await leggiFuori(nome);
  return x ? JSON.parse(dec.decode(await apriCon(kIn, x, "cashflow-dentro-v1/" + nome))) : null;
}

async function daPin(pin, sale, iter) {
  const base = await subtle.importKey("raw", enc.encode("cashflow-pin-v1:" + pin), "PBKDF2", false, ["deriveKey"]);
  return subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: sale, iterations: iter }, base,
    { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
async function daSegreto(segreto, info) {
  const k = await subtle.importKey("raw", segreto, "HKDF", false, ["deriveKey"]);
  return subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(32), info: enc.encode(info) }, k,
    { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
async function chiudiPin(k, pin, iter = ITERAZIONI) {
  const sale = C.casuali(16);
  return { sale: C.b64(sale), iter, ...(await chiudiCon(await daPin(pin, sale, iter), k, "cashflow-k-pin-v1")) };
}
async function chiudiParole(k, parole) {
  const e = await C.entropiaDaCodice(parole);
  return chiudiCon(await daSegreto(e, "cashflow-k-parole-v1"), k, "cashflow-k-parole-v1");
}

// ---------------------------------------------------------------- Face ID (passkey con PRF)
const rpId = () => location.hostname;
export async function faceIdPossibile() {
  try {
    return !!(window.PublicKeyCredential && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable());
  } catch { return false; }
}
async function prfDa(id, sale) {
  const r = await navigator.credentials.get({ publicKey: {
    challenge: C.casuali(32), rpId: rpId(), userVerification: "required", timeout: 60000,
    allowCredentials: [{ type: "public-key", id: C.deb64(id), transports: ["internal"] }],
    extensions: { prf: { eval: { first: C.deb64(sale) } } },
  } });
  const x = r && r.getClientExtensionResults().prf;
  if (!x || !x.results || !x.results.first) throw new SenzaPrf();
  return new Uint8Array(x.results.first);
}
async function nuovaPasskey(nome) {
  const sale = C.casuali(32);
  const cred = await navigator.credentials.create({ publicKey: {
    challenge: C.casuali(32),
    rp: { name: "Cashflow", id: rpId() },
    user: { id: C.casuali(16), name: `Cashflow sincronizzazione (${nome})`, displayName: `Cashflow ${nome}` },
    pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
    authenticatorSelection: { authenticatorAttachment: "platform", userVerification: "required", residentKey: "required" },
    extensions: { prf: { eval: { first: sale } } },
    timeout: 60000,
  } });
  if (!cred) throw new Error("Face ID non attivato.");
  const x = cred.getClientExtensionResults().prf;
  if (!x || x.enabled === false) throw new SenzaPrf();
  const id = C.b64(new Uint8Array(cred.rawId));
  // alcuni telefoni danno il segreto già alla creazione, altri (iPhone) solo al primo uso
  const segreto = x.results && x.results.first ? new Uint8Array(x.results.first) : await prfDa(id, C.b64(sale));
  return { id, sale: C.b64(sale), segreto };
}
async function chiudiFaceId(k, nome) {
  const p = await nuovaPasskey(nome);
  return { id: p.id, sale: p.sale, ...(await chiudiCon(await daSegreto(p.segreto, "cashflow-k-faceid-v1"), k, "cashflow-k-faceid-v1")) };
}

// ---------------------------------------------------------------- stato in memoria
const mem = { kIn: null, kRaw: null, disp: null, reg: null, entrato: false, errore: "", ultimoInvio: null, lavoro: null, ws: null };
let ultimoUso = Date.now();
export const usato = () => { ultimoUso = Date.now(); };

export async function collegato() {
  try { return !!(await idbLeggi("chiavi")) && !!(await idbLeggi("sblocco")) && !mem.attesa; } catch { return false; }
}
export const sbloccato = () => !!mem.reg;

async function leggiSblocco() { return (await leggiFuori("sblocco")) || null; }
const salvaSblocco = (s) => salvaFuori("sblocco", s);
function attesaDi(s, ora = Date.now()) {
  if (s.tentativi < ERRORI_PRIMA_ATTESA) return 0;
  const sec = ATTESA_BASE * 2 ** (s.tentativi - ERRORI_PRIMA_ATTESA);
  return Math.max(0, (s.dal + sec * 1000 - ora) / 1000);
}

export async function stato() {
  const imp = impostazioni();
  const out = { acceso: imp.on, collegato: false, bloccato: true, faceId: false, pinValido: true, tentativi: 0,
    attesa: 0, inCoda: 0, ultimoInvio: mem.ultimoInvio, voci: 0, errore: mem.errore, dev: "", persona: "",
    bloccoMin: imp.bloccoMin, tempoReale: !!(mem.ws && mem.ws.readyState === 1) };
  if (!(await collegato())) return out;
  try {
    const s = await leggiSblocco();
    const pub = await leggiFuori("pub");
    const coda = (await leggiFuori("coda")) || [];
    Object.assign(out, { collegato: true, bloccato: !mem.reg, faceId: !!s.faceid, pinValido: s.pinValido !== false,
      tentativi: s.tentativi, attesa: attesaDi(s), dev: pub.dev, persona: pub.persona,
      inCoda: coda.length + (mem.reg ? mem.reg.coda.length : 0), voci: mem.reg ? Object.keys(mem.reg.stato).length : 0 });
  } catch (e) { out.errore = e.message; }
  return out;
}

// ---------------------------------------------------------------- dispositivo e registro
async function nuoveChiavi(persona) {
  const f = await subtle.generateKey(ECDSA, true, ["sign", "verify"]);
  const s = await subtle.generateKey(ECDH, true, ["deriveBits"]);
  const priv = { firma: C.b64(new Uint8Array(await subtle.exportKey("pkcs8", f.privateKey))),
    scambio: C.b64(new Uint8Array(await subtle.exportKey("pkcs8", s.privateKey))) };
  const fp = new Uint8Array(await subtle.exportKey("raw", f.publicKey));
  const sp = new Uint8Array(await subtle.exportKey("raw", s.publicKey));
  const pub = { dev: await C.idDispositivo(fp), persona, tipo: "normale", firma: C.b64(fp), scambio: C.b64(sp) };
  return { priv, pub };
}
async function dispositivoDa(priv, pub) {
  // in memoria solo CryptoKey non esportabili
  const f = await subtle.importKey("pkcs8", C.deb64(priv.firma), ECDSA, false, ["sign"]);
  const s = await subtle.importKey("pkcs8", C.deb64(priv.scambio), ECDH, false, ["deriveBits"]);
  return new C.Dispositivo(f, C.deb64(pub.firma), s, C.deb64(pub.scambio), pub.persona, pub.dev);
}
const server = () => new Server({ base: impostazioni().server, apriWs: (u) => new WebSocket(u) });

function esporta(r) {
  return {
    chiavi: [...r.chiavi.values()].map((k) => [k.spazio, k.kv, C.b64(k.chiave), C.b64(k.etichette)]),
    mie: [...r.mie.entries()], ultimo: r.ultimo, stato: r.stato, ricevute: [...r.ricevute.ultima.entries()],
    visti: [...r.visti].slice(-5000), coda: r.coda.map(({ spazio, op, base }) => ({ spazio, op, base })),
    conflitti: r.conflitti.slice(-50), avvisi: r.avvisi.slice(-50),
  };
}
function importa(r, x) {
  if (!x) return r;
  for (const [s, kv, k, e] of x.chiavi || []) r.chiavi.set(`${s}/${kv}`, new C.ChiaveSpazio(s, kv, C.deb64(k), C.deb64(e)));
  r.mie = new Map(x.mie || []);
  r.ultimo = x.ultimo || {};
  r.stato = x.stato || {};
  r.ricevute.ultima = new Map(x.ricevute || []);
  r.visti = new Set(x.visti || []);
  r.coda = x.coda || [];
  r.conflitti = x.conflitti || [];
  r.avvisi = x.avvisi || [];
  return r;
}
const salvaRegistro = () => salvaDentro("registro", esporta(mem.reg));
/** Copia e voci dell'app (data.js, telefono solo server): solo cifrate, solo da sbloccato. */
export async function salvaApp(x) { await salvaDentro("app", x); }
export async function leggiApp() {
  if (!mem.kIn) throw new ErrorePin("bloccata");
  return await leggiDentro("app");
}

async function apriTutto(kRaw) {
  const kIn = await aesDa(kRaw);
  const priv = await leggiDentro("chiavi", kIn);
  const pub = await leggiFuori("pub");
  mem.kIn = kIn;
  mem.kRaw = kRaw;
  mem.disp = await dispositivoDa(priv, pub);
  mem.reg = importa(new Registro(mem.disp, server()), await leggiDentro("registro"));
  mem.entrato = false;
  usato();
  // le voci messe in coda da bloccato
  const coda = (await leggiFuori("coda")) || [];
  for (const x of coda) mem.reg.coda.push({ ...x, base: (mem.reg.voce(x.spazio, x.op.voce) || {}).seq || 0 });
  await salvaRegistro();
  if (coda.length) await salvaFuori("coda", []);
  avvisa();
  if (impostazioni().on) giro().then(ascolta);
}

export function blocca() {
  smetti();                       // da bloccato niente tempo reale: nessun dato arriva in memoria
  if (!mem.reg) return;
  Object.assign(mem, { kIn: null, kRaw: null, disp: null, reg: null, entrato: false });
  avvisa();
}

// ---------------------------------------------------------------- sbloccare
export async function sbloccaPin(pin, ora = Date.now()) {
  if (!pinValido(pin)) throw new ErrorePin("Il PIN è di 4 cifre.");
  const s = await leggiSblocco();
  if (s.pinValido === false || !s.pin) throw new PinScaduto();
  const a = attesaDi(s, ora);
  if (a > 0) throw new Attendi(a);
  s.tentativi += 1;      // prima di provare: chiudere l'app non azzera il conto
  s.dal = ora;
  await salvaSblocco(s);
  let k;
  try {
    k = await apriCon(await daPin(pin, C.deb64(s.pin.sale), s.pin.iter), s.pin, "cashflow-k-pin-v1");
  } catch {
    if (s.tentativi >= ERRORI_MASSIMI) {
      s.pinValido = false;
      s.pin = null;
      await salvaSblocco(s);
      avvisa();
      throw new PinScaduto();
    }
    avvisa();
    throw new PinSbagliato(ERRORI_MASSIMI - s.tentativi, attesaDi(s, ora));
  }
  s.tentativi = 0;
  await salvaSblocco(s);
  await apriTutto(k);
}

export async function sbloccaFaceId() {
  const s = await leggiSblocco();
  if (!s.faceid) throw new SenzaPrf();
  const segreto = await prfDa(s.faceid.id, s.faceid.sale);
  let k;
  try {
    k = await apriCon(await daSegreto(segreto, "cashflow-k-faceid-v1"), s.faceid, "cashflow-k-faceid-v1");
  } catch { throw new Error("Face ID non ha aperto le chiavi: usa il PIN."); }
  await apriTutto(k);
}

/** Con le 24 parole (dopo 10 PIN sbagliati): riapre e si sceglie un PIN nuovo. */
export async function sbloccaConParole(parole, pinNuovo) {
  if (!pinValido(pinNuovo)) throw new ErrorePin("Il PIN nuovo è di 4 cifre.");
  const s = await leggiSblocco();
  if (!s.parole) throw new ErrorePin("Su questo telefono le 24 parole non sono state aggiunte: ricollegalo dal PC.");
  let k;
  try {
    const e = await C.entropiaDaCodice(parole);
    k = await apriCon(await daSegreto(e, "cashflow-k-parole-v1"), s.parole, "cashflow-k-parole-v1");
  } catch { throw new ErrorePin("Le 24 parole non sono giuste."); }
  Object.assign(s, { pin: await chiudiPin(k, pinNuovo), pinValido: true, tentativi: 0 });
  await salvaSblocco(s);
  await apriTutto(k);
}

/** Da sbloccato: PIN nuovo (anche dopo 10 errori, se si è entrati con Face ID). */
export async function nuovoPin(pin) {
  if (!mem.kRaw) throw new ErrorePin("Prima sblocca.");
  if (!pinValido(pin)) throw new ErrorePin("Il PIN è di 4 cifre.");
  const s = await leggiSblocco();
  Object.assign(s, { pin: await chiudiPin(mem.kRaw, pin), pinValido: true, tentativi: 0 });
  await salvaSblocco(s);
  avvisa();
}

/** Cambia il PIN scrivendo quello attuale. */
export async function cambiaPin(vecchio, nuovo) {
  if (!pinValido(nuovo)) throw new ErrorePin("Il PIN nuovo è di 4 cifre.");
  await sbloccaPin(vecchio);
  await nuovoPin(nuovo);
}

export async function attivaFaceId(nome) {
  if (!mem.kRaw) throw new ErrorePin("Prima sblocca.");
  const s = await leggiSblocco();
  s.faceid = await chiudiFaceId(mem.kRaw, nome);
  await salvaSblocco(s);
  avvisa();
}
export async function togliFaceId() {
  const s = await leggiSblocco();
  s.faceid = null;
  await salvaSblocco(s);
  avvisa();
}

/** Le 24 parole su questo telefono: servono dopo 10 PIN sbagliati (se non c'è Face ID). */
export async function aggiungiParole(parole) {
  if (!mem.kRaw) throw new ErrorePin("Prima sblocca.");
  let rec;
  try { rec = await C.dispositivoRecupero(parole, mem.disp.persona); } catch { throw new ErrorePin("Le 24 parole non sono giuste."); }
  // devono essere proprio quelle della persona: il loro «recupero» è tra i dispositivi abbinati
  await mem.reg.server.entra(mem.disp).catch(() => {});
  await mem.reg.caricaDispositivi();
  if (!mem.reg.firme.has(rec.dev)) throw new ErrorePin("Non sono le 24 parole stampate quando hai collegato il PC.");
  mem.entrato = true;
  const s = await leggiSblocco();
  s.parole = await chiudiParole(mem.kRaw, parole);
  await salvaSblocco(s);
  avvisa();
}

// ---------------------------------------------------------------- collegare il telefono (abbinamento dal PC)
export const normalizzaCodice = (testo) => A.normalizza(testo);
/** Prepara le chiavi del telefono e si propone al PC. Ritorna le 4 parole da confrontare con il PC. */
export async function proponi({ codice, persona, pin, faceId = false, nome = "iPhone" }) {
  const c = A.normalizza(codice);
  if (!pinValido(pin)) throw new ErrorePin("Il PIN è di 4 cifre.");
  if (!C.PERSONE[persona]) throw new Error("persona sconosciuta");
  await idbSvuota();
  blocca();
  await scrigno(true);
  // Di chi è il telefono lo sa il PC che ha aperto il codice: si prova con la persona del profilo e, se il server
  // risponde che il codice è dell'altra, si rifà con quella (un telefono appena installato non ha ancora il profilo:
  // era il caso del telefono di Tania, 10/12/2026). Face ID e PIN si impostano solo dopo, una volta sola.
  const st = await A.stanza(c);
  let priv, pub, ok = false;
  for (const chi of [persona, ...Object.keys(C.PERSONE).filter((x) => x !== persona)]) {
    ({ priv, pub } = await nuoveChiavi(chi));
    try {
      await server().chiama("POST", "abbina/proponi", { stanza: st, dispositivo: pub, sigillo: await A.sigillo(c, st, pub) });
      ok = true;
      break;
    } catch (e) {
      const msg = e instanceof ErroreServer ? (e.dati && e.dati.errore) || e.message : null;
      if (msg && /altra persona/.test(msg)) continue;
      await idbSvuota();
      throw msg ? new Error(msg) : e;
    }
  }
  if (!ok) { await idbSvuota(); throw new Error("Il codice non è di nessuna delle due persone: sul PC chiedine uno nuovo."); }
  const k = C.casuali(32);
  const kIn = await aesDa(k);
  const s = { v: 1, pin: await chiudiPin(k, pin), faceid: null, parole: null, pinValido: true, tentativi: 0, dal: 0 };
  let avviso = "";
  if (faceId) {
    try { s.faceid = await chiudiFaceId(k, nome); } catch (e) {
      if (e instanceof SenzaPrf) avviso = e.message;
      else if (e.name === "NotAllowedError") avviso = "Face ID annullato: per ora si usa il PIN (lo attivi dopo nelle Impostazioni).";
      else throw e;
    }
  }
  await salvaFuori("pub", pub);
  mem.kIn = kIn;
  await salvaDentro("chiavi", priv);
  mem.kIn = null;
  await salvaSblocco(s);
  await salvaFuori("coda", []);
  mem.attesa = { k, pub };
  return { parole: await A.parole(c, pub), avviso };
}

/** Aspetta che il PC confermi (fino a `secondi`), poi prende le chiavi degli spazi. */
export async function attendiConferma({ secondi = 600, ogni = 2000, fermo = () => false } = {}) {
  const { k, pub } = mem.attesa || {};
  if (!k) throw new Error("niente da aspettare");
  const fine = Date.now() + secondi * 1000;
  const sv = server();
  const priv = await leggiDentro("chiavi", await aesDa(k));
  const disp = await dispositivoDa(priv, pub);
  for (;;) {
    if (fermo()) throw new Error("annullato");
    try {
      await sv.entra(disp);
      const r = new Registro(disp, sv);
      await r.caricaDispositivi();
      await r.caricaChiavi();
      if (C.PERSONE[pub.persona].every((x) => r.chiaveAttuale(x))) break;
    } catch (e) {
      if (!(e instanceof ErroreServer) || ![401, 403].includes(e.stato)) throw e;
    }
    if (Date.now() > fine) throw new Error("Il PC non ha confermato in tempo: riprova con un codice nuovo.");
    await new Promise((r) => setTimeout(r, ogni));
  }
  mem.attesa = null;
  mem.kIn = null;
  await apriTutto(k);
  imposta({ on: true });
  await giro();
}

/** Toglie tutto quello che la sincronizzazione nuova ha su questo telefono (le voci del foglio Google restano). */
export async function scollega() {
  blocca();
  mem.attesa = null;
  await idbSvuota();
  avvisa();
}

// ---------------------------------------------------------------- voci: dal telefono al server
const DATA = /^\d{4}-\d{2}-\d{2}$/;
function codifica(v) {
  if (typeof v === "string" && DATA.test(v)) return { $d: v };
  if (Array.isArray(v)) return v.map(codifica);
  if (v && typeof v === "object") {
    return Object.fromEntries(Object.entries(v).filter(([k]) => !k.startsWith("_") && k !== "sent").map(([k, x]) => [k, codifica(x)]));
  }
  return v;
}

const pulita = (op) => Object.fromEntries(Object.entries(op).filter(([k]) => !k.startsWith("_") && k !== "sent"));

/** Un'operazione della Coda del foglio → operazioni della sincronizzazione (stesse voci del PC). Dentro c'è anche
 *  l'operazione com'è (`orig`, cifrata come il resto): il PC la scrive negli Excel con le regole della coda. */
export function converti(op, persona, autore = "telefono", quando = new Date()) {
  const spazio = op.kind === "comune" ? "comune" : persona;
  const q = new Date(quando.getTime() - quando.getTimezoneOffset() * 60000).toISOString().slice(0, 19);
  const base = { autore, quando: q, orig: pulita(op) };
  if (op.op === "add") return [{ spazio, op: { voce: `mov:${op.year}:${op.row.id}`, tipo: "crea", ...base, campi: codifica(op.row) } }];
  if (op.op === "edit") return [{ spazio, op: { voce: `mov:${op.year}:${op.id}`, tipo: "modifica", ...base, campi: codifica(op.changes) } }];
  if (op.op === "delete") return [{ spazio, op: { voce: `mov:${op.year}:${op.id}`, tipo: "elimina", ...base } }];
  const chiave = op.id || (op.row && op.row.id) || op.lista || op.key || "";
  return [{ spazio, op: { voce: `altro:${op.year}:${op.op}:${chiave}`, tipo: "modifica", ...base, campi: { op: codifica(op) } } }];
}

/** Chiamata da data.js per ogni voce messa nella Coda del foglio. */
export async function accoda(op, autore) {
  if (!impostazioni().on || !(await collegato())) return;
  const pub = await leggiFuori("pub");
  const nuove = converti(op, pub.persona, autore);
  if (mem.reg) {
    for (const x of nuove) mem.reg.coda.push({ ...x, base: (mem.reg.voce(x.spazio, x.op.voce) || {}).seq || 0 });
    await salvaRegistro();
    if (mem.lavoro) mem.ancora = true;      // il giro in corso potrebbe averla persa: ne parte un altro subito dopo
    giro();
  } else {
    // da bloccato: aspettano nello scrigno del telefono e partono dopo lo sblocco
    const coda = (await leggiFuori("coda")) || [];
    await salvaFuori("coda", coda.concat(nuove));
  }
  avvisa();
}

/** Manda la coda e prende le novità (nel registro locale). Uno alla volta. */
// «Il PC di Tania è stato ripristinato dal PC di Michele il …» (richiesta di Michele del 10/12/2026): una volta sola,
// solo per i PC della stessa persona e per i ripristini fatti dopo l'abbinamento di questo telefono.
const due = (n) => String(n).padStart(2, "0");
const nome = (x) => String(x || "").charAt(0).toUpperCase() + String(x || "").slice(1);
export function testoRipristino(d) {
  const q = new Date(d.ripristino.quando);
  return `Il PC di ${nome(d.persona)} è stato ripristinato dal PC di ${nome(d.ripristino.da_persona)} il `
    + `${due(q.getDate())}/${due(q.getMonth() + 1)} alle ${due(q.getHours())}:${due(q.getMinutes())}.`;
}
async function avvisiRipristino(r) {
  const lista = (await r.server.chiama("GET", "dispositivi")).dispositivi || [];
  const io = lista.find((d) => d.dev === r.disp.dev);
  const dal = (io && io.aggiunto) || 0;
  const visti = new Set((await leggiFuori("ripristini")) || []);
  const nuovi = lista.filter((d) => d.ripristino && C.PERSONE[d.ripristino.da_persona] && d.persona === r.disp.persona && d.dev !== r.disp.dev
    && !visti.has(d.dev) && (d.ripristino.quando || 0) >= dal);
  if (!nuovi.length) return;
  for (const d of nuovi) {
    visti.add(d.dev);
    document.dispatchEvent(new CustomEvent("cf-avviso", { detail: testoRipristino(d) + " Se non lo sapevi, chiedilo all'altra persona." }));
  }
  await salvaFuori("ripristini", [...visti]);
}

export function giro() {
  if (mem.lavoro) return mem.lavoro;
  mem.lavoro = (async () => {
    try {
      const r = mem.reg;
      if (!r || !impostazioni().on) return;
      if (!mem.entrato) { await r.entra(); mem.entrato = true; }
      const prima = r.coda.length;
      try {
        await r.invia();
      } catch (e) {
        if (e instanceof ErroreServer && e.stato === 401) { await r.entra(); await r.invia(); } else throw e;
      }
      if (prima && !r.coda.length) mem.ultimoInvio = new Date();
      await r.aggiorna();
      if (mem.reg === r) await salvaRegistro();
      await avvisiRipristino(r).catch(() => {});
      mem.errore = "";
    } catch (e) {
      mem.errore = navigator.onLine === false ? "Nessuna connessione: le voci restano in coda." : (e.message || String(e));
      mem.entrato = false;
    } finally {
      mem.lavoro = null;
      if (mem.ancora) { mem.ancora = false; if (!mem.errore) setTimeout(giro, 0); }
      avvisa();
    }
  })();
  return mem.lavoro;
}

// ---------------------------------------------------------------- tempo reale (richiesta di Michele del 10/12/2026)
// Con l'app aperta e sbloccata il telefono resta in ascolto del server su un WebSocket (biglietto monouso, mai il token
// nell'indirizzo). I messaggi dicono solo «c'è qualcosa di nuovo»: i dati veri li prende il giro, firmati e cifrati
// come sempre. Se la linea cade si riprova con un'attesa che cresce (1, 2, 4… fino a 60 s). Da bloccato o con l'app in
// sottofondo niente ascolto. Un «ping» ogni 30 s (il server risponde «pong» senza svegliarsi): se per 75 s non si
// sente niente la linea si considera caduta.
export const PING_MS = 30000;
export const SILENZIO_MS = 75000;
const ws = { tentativi: 0, prossimo: null, ping: null, sentito: 0, fermo: true };
const puoAscoltare = () => !!mem.reg && impostazioni().on && document.visibilityState !== "hidden";
function interessa(m, mio) {
  if (!m || typeof m !== "object") return false;
  if (m.tipo === "nuovi") {
    const pp = Array.isArray(m.pacchetti) ? m.pacchetti : [];
    return !pp.length || pp.some((p) => p && p.dev !== mio);
  }
  return ["chiave", "dispositivo", "tolto", "ripristino"].includes(m.tipo);
}
/** Qualcuno ha scritto: la pagina dei dati (data.js) fa il suo giro e ridisegna; se nessuno la gestisce, un giro. */
function novita() {
  const ev = new CustomEvent("cf-novita", { cancelable: true });
  if (document.dispatchEvent(ev)) giro();
}
export async function ascolta() {
  ws.fermo = false;
  if (mem.ws || ws.prossimo || !puoAscoltare()) return;
  const r = mem.reg;
  let w;
  try {
    if (!mem.entrato) { await r.entra(); mem.entrato = true; }
    w = await r.server.ws();
  } catch {
    riprova();
    return;
  }
  if (mem.reg !== r || ws.fermo || !puoAscoltare()) { try { w.close(); } catch { /* */ } return; }
  mem.ws = w;
  const mio = r.disp.dev;
  w.onopen = () => {
    ws.tentativi = 0;
    ws.sentito = Date.now();
    clearInterval(ws.ping);
    ws.ping = setInterval(() => {
      if (Date.now() - ws.sentito >= SILENZIO_MS) { try { w.close(); } catch { /* */ } return; }
      try { w.send("ping"); } catch { /* */ }
    }, PING_MS);
    avvisa();
    novita();                     // quello che è arrivato mentre non ascoltava
  };
  w.onmessage = (e) => {
    ws.sentito = Date.now();
    if (e.data === "pong") return;
    let m;
    try { m = JSON.parse(e.data); } catch { return; }
    if (interessa(m, mio)) novita();
  };
  w.onclose = () => {
    clearInterval(ws.ping);
    if (mem.ws === w) mem.ws = null;
    avvisa();
    riprova();
  };
}
function riprova() {
  if (ws.fermo || ws.prossimo || !puoAscoltare()) return;
  const attesa = Math.min(60000, 1000 * 2 ** ws.tentativi) * (0.6 + 0.4 * Math.random());
  ws.tentativi = Math.min(ws.tentativi + 1, 10);
  ws.prossimo = setTimeout(() => { ws.prossimo = null; ascolta(); }, attesa);
}
export function smetti() {
  ws.fermo = true;
  clearTimeout(ws.prossimo);
  ws.prossimo = null;
  clearInterval(ws.ping);
  const w = mem.ws;
  mem.ws = null;
  if (w) { try { w.close(); } catch { /* */ } }
}
/** Solo per le prove: la linea cade come quando sparisce il Wi-Fi. */
export function provaCaduta() { if (mem.ws) mem.ws.close(); }
export const inAscolto = () => !!(mem.ws && mem.ws.readyState === 1);

/** Le voci del registro locale (per le prove e per il riassunto nelle Impostazioni). */
export const voci = () => (mem.reg ? mem.reg.stato : {});

// ---------------------------------------------------------------- dati: dal server al telefono
// Il PC manda la «copia» (quella che metteva nel foglio Google) come voci `copia:<nome>`, a pezzi: `copia:<nome>`
// dice quanti pezzi e l'impronta, `copia:<nome>#<i>` porta il testo. I movimenti sono le voci `mov:<anno>:<id>`.
const decodifica = (v) => {
  if (Array.isArray(v)) return v.map(decodifica);
  if (v && typeof v === "object") {
    if ("$d" in v) return v.$d;
    if ("$dt" in v) return String(v.$dt).slice(0, 19);
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, decodifica(x)]));
  }
  return v;
};
/** Una parte della copia: undefined se non c'è, null se è arrivata a metà. */
function parte(st, spazio, nome) {
  const t = st[`${spazio}/copia:${nome}`];
  if (!t || t.eliminata) return undefined;
  const { h, n } = t.campi;
  const pezzi = [];
  for (let i = 0; i < n; i++) {
    const x = st[`${spazio}/copia:${nome}#${i}`];
    if (!x || x.campi.h !== h) return null;
    pezzi.push(Uint8Array.from(atob(x.campi.t), (c) => c.charCodeAt(0)));
  }
  const tutto = new Uint8Array(pezzi.reduce((a, x) => a + x.length, 0));
  let k = 0;
  for (const x of pezzi) { tutto.set(x, k); k += x.length; }
  return JSON.parse(dec.decode(tutto));
}
export function copiaDalRegistro(persona, st = voci()) {
  const info = parte(st, persona, "info");
  if (!info) return null;
  const copia = { ...info, personal: {}, comune: {} };
  for (const [kind, sp] of [["personal", persona], ["comune", "comune"]]) {
    const pre = `${sp}/copia:anno:`;
    for (const k of Object.keys(st)) {
      if (!k.startsWith(pre) || k.includes("#")) continue;
      const y = k.slice(pre.length);
      const p = parte(st, sp, `anno:${y}`);
      if (p === null) return null;
      if (p) copia[kind][y] = { ...p, movimenti: [] };
    }
  }
  const inv = parte(st, persona, "investimenti");
  if (inv === null) return null;
  if (inv) copia.investimenti = inv;
  for (const [k, v] of Object.entries(st)) {
    const i = k.indexOf("/");
    const sp = k.slice(0, i), voce = k.slice(i + 1);
    if (!voce.startsWith("mov:") || v.eliminata) continue;
    const kind = sp === "comune" ? "comune" : sp === persona ? "personal" : null;
    const y = voce.split(":")[1];
    if (!kind || !copia[kind][y]) continue;
    copia[kind][y].movimenti.push(decodifica(v.campi));
  }
  for (const kind of ["personal", "comune"]) {
    for (const y of Object.keys(copia[kind])) {
      copia[kind][y].movimenti.sort((a, b) => String(a.data).localeCompare(String(b.data)) || String(a.id).localeCompare(String(b.id)));
    }
  }
  return { copia, fatte: parte(st, persona, "fatte") || {} };
}

/** Per data.js (telefono solo server): un giro con il server e la copia ricostruita dal registro locale. */
export async function datiDalServer() {
  if (!(await collegato())) {
    return { errore: "Questo telefono non è collegato al PC: Impostazioni → «Inquadra il QR dal PC»." };
  }
  if (!impostazioni().on) imposta({ on: true });
  if (!mem.reg) return { errore: "Sblocca con Face ID o PIN per ricevere le novità dal PC.", bloccato: true };
  await giro();
  const pub = await leggiFuori("pub");
  const r = (mem.reg && copiaDalRegistro(pub.persona)) || {};
  return { ...r, errore: mem.errore, offline: navigator.onLine === false, inCoda: mem.reg ? mem.reg.coda.length : null };
}

// ---------------------------------------------------------------- blocco automatico
let fili = false;
export function collegaBloccoAutomatico() {
  if (fili) return;
  fili = true;
  // novità e voci rimaste in coda: ogni minuto con l'app aperta, e quando torna la rete
  setInterval(() => { if (document.visibilityState === "visible" && mem.reg) giro(); }, 60000);
  window.addEventListener("online", () => { if (mem.reg) { giro(); ascolta(); } });
  for (const ev of ["pointerdown", "keydown", "touchstart", "scroll"]) window.addEventListener(ev, usato, { passive: true, capture: true });
  let nascosta = 0;
  const controlla = () => {
    if (mem.reg && Date.now() - ultimoUso >= impostazioni().bloccoMin * 60000) blocca();
  };
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") { nascosta = Date.now(); smetti(); return; }
    if (nascosta && mem.reg && Date.now() - nascosta >= impostazioni().bloccoMin * 60000) blocca();
    else { usato(); if (mem.reg) ascolta(); }      // tornata in primo piano: giro subito (all'apertura) e ascolto
  });
  setInterval(controlla, 30000);
}
/** Solo per le prove: fa finta che l'ultimo uso sia stato `minuti` fa e controlla. */
export function provaBlocco(minuti) {
  ultimoUso = Date.now() - minuti * 60000;
  if (mem.reg && Date.now() - ultimoUso >= impostazioni().bloccoMin * 60000) blocca();
}
