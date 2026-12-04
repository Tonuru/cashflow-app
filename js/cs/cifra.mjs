// Cifratura della sincronizzazione nuova (telefono, WebCrypto). Formato in sync/FORMATO.md.
// Deve fare esattamente le stesse cose di sync/python/cashflow_sync/cifra.py: il test incrociato lo controlla.
// Funziona nel browser e in Node (globalThis.crypto).

import { PAROLE } from "./parole.mjs";

export { PAROLE };
export const SPAZI = ["michele", "tania", "comune"];
export const PERSONE = { michele: ["michele", "comune"], tania: ["tania", "comune"] };
export const BLOCCO = 512;
export const INIZIO_CATENA = "0".repeat(64);

const subtle = globalThis.crypto.subtle;
const enc = new TextEncoder();
const dec = new TextDecoder();
const ECDSA = { name: "ECDSA", namedCurve: "P-256" };
const ECDH = { name: "ECDH", namedCurve: "P-256" };
const FIRMA_ALG = { name: "ECDSA", hash: "SHA-256" };

export class ErroreSync extends Error {}

// ---- codifiche ----------------------------------------------------------------------------------------------

export function b64(u8) {
  let s = "";
  for (const x of u8) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function deb64(s) {
  const t = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(t, (c) => c.charCodeAt(0));
}

export const hex = (u8) => Array.from(u8, (x) => x.toString(16).padStart(2, "0")).join("");

export function unisciByte(...pezzi) {
  const out = new Uint8Array(pezzi.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of pezzi) { out.set(p, i); i += p.length; }
  return out;
}

export function campi(...parti) {
  const pezzi = [];
  for (let p of parti) {
    if (typeof p === "number") p = String(p);
    if (typeof p === "string") p = enc.encode(p);
    const n = new Uint8Array(4);
    new DataView(n.buffer).setUint32(0, p.length);
    pezzi.push(n, p);
  }
  return unisciByte(...pezzi);
}

export const sha256 = async (u8) => new Uint8Array(await subtle.digest("SHA-256", u8));
export const casuali = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n));
export const idCasuale = () => hex(casuali(16));

export function allunga(dati) {
  const n = 4 + dati.length;
  const pieno = new Uint8Array(n + ((BLOCCO - (n % BLOCCO)) % BLOCCO));
  new DataView(pieno.buffer).setUint32(0, dati.length);
  pieno.set(dati, 4);
  return pieno;
}

export function accorcia(pieno) {
  if (pieno.length % BLOCCO || pieno.length < 4) throw new ErroreSync("lunghezza non valida");
  const n = new DataView(pieno.buffer, pieno.byteOffset).getUint32(0);
  if (n > pieno.length - 4 || pieno.subarray(4 + n).some((x) => x)) throw new ErroreSync("riempimento non valido");
  return pieno.slice(4, 4 + n);
}

const grezza = async (pub) => new Uint8Array(await subtle.exportKey("raw", pub));

export async function verificaGrezza(pubRaw, dati, sig) {
  if (sig.length !== 64) return false;
  try {
    const k = await subtle.importKey("raw", pubRaw, ECDSA, false, ["verify"]);
    return await subtle.verify(FIRMA_ALG, k, sig, dati);
  } catch {
    return false;
  }
}

export const idDispositivo = async (firmaPub) => hex(await sha256(firmaPub)).slice(0, 16);

// ---- dispositivi e chiavi --------------------------------------------------------------------------------------

export class Dispositivo {
  // firma e scambio sono CryptoKey private (non esportabili), con le pubbliche grezze accanto.
  // tipo: «normale», oppure «recupero» per quello che nasce dalle 24 parole
  constructor(firma, firmaPub, scambio, scambioPub, persona, dev, tipo = "normale") {
    Object.assign(this, { firma, firmaPub, scambio, scambioPub, persona, dev, tipo });
  }

  static async nuovo(persona) {
    const f = await subtle.generateKey(ECDSA, false, ["sign", "verify"]);
    const s = await subtle.generateKey(ECDH, false, ["deriveBits"]);
    const fp = await grezza(f.publicKey);
    return new Dispositivo(f.privateKey, fp, s.privateKey, await grezza(s.publicKey), persona, await idDispositivo(fp));
  }

  pubblico() {
    return { dev: this.dev, persona: this.persona, tipo: this.tipo, firma: b64(this.firmaPub), scambio: b64(this.scambioPub) };
  }

  async firmaDati(dati) {
    return b64(new Uint8Array(await subtle.sign(FIRMA_ALG, this.firma, dati)));
  }

  firmaAccesso(sfida) {
    return this.firmaDati(campi("cashflow-accesso-v1", sfida, this.dev));
  }

  firmaAbbinamento(nuovo) {
    return this.firmaDati(campi("cashflow-abbina-v1", this.dev, nuovo.dev, nuovo.persona, nuovo.firma, nuovo.scambio, nuovo.tipo));
  }

  // «Togli dispositivo» (perso o rotto): lo firma un altro dispositivo della stessa persona.
  firmaTogli(dev) {
    return this.firmaDati(campi("cashflow-togli-v1", this.dev, dev));
  }
}

export class ChiaveSpazio {
  constructor(spazio, kv, chiave, etichette) {
    Object.assign(this, { spazio, kv, chiave, etichette });
  }

  static nuova(spazio, kv = 1, etichette = null) {
    if (!SPAZI.includes(spazio)) throw new Error(spazio);
    return new ChiaveSpazio(spazio, kv, casuali(32), etichette || casuali(32));
  }

  ruota() {
    return new ChiaveSpazio(this.spazio, this.kv + 1, casuali(32), this.etichette);
  }

  async etichetta(voce) {
    const k = await subtle.importKey("raw", this.etichette, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    return hex(new Uint8Array(await subtle.sign("HMAC", k, enc.encode(voce)))).slice(0, 32);
  }
}

const aes = (raw, usi) => subtle.importKey("raw", raw, "AES-GCM", false, usi);

// ---- pacchetti ---------------------------------------------------------------------------------------------------

export const daFirmare = (p) =>
  campi("cashflow-pacchetto-v1", p.id, p.spazio, p.kv, p.dev, p.voce, p.base, p.prev, p.iv, p.ct);
const aad = (spazio, kv, id, dev) => campi("cashflow-dati-v1", spazio, kv, id, dev);

export const impronta = async (p) => hex(await sha256(unisciByte(daFirmare(p), deb64(p.sig))));

export async function sigilla(disp, chiave, op, { voce, base, prev, id = null }) {
  id = id || idCasuale();
  const iv = casuali(12);
  const dati = allunga(enc.encode(JSON.stringify(op)));
  const ct = new Uint8Array(await subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: aad(chiave.spazio, chiave.kv, id, disp.dev) },
    await aes(chiave.chiave, ["encrypt"]), dati));
  const p = { v: 1, id, spazio: chiave.spazio, kv: chiave.kv, dev: disp.dev, voce: await chiave.etichetta(voce),
    base: Number(base), prev, iv: b64(iv), ct: b64(ct) };
  p.sig = await disp.firmaDati(daFirmare(p));
  return p;
}

export async function verificaFirma(p, firmaPub) {
  return (await idDispositivo(firmaPub)) === p.dev && verificaGrezza(firmaPub, daFirmare(p), deb64(p.sig));
}

// chiavi: Map con chiave `${spazio}/${kv}` → ChiaveSpazio
// con personaDa controlla anche che l'autore sia di una persona che vede quello spazio
export async function apri(p, firmaPub, chiavi, personaDa = null) {
  if (p.v !== 1) throw new ErroreSync("versione del pacchetto sconosciuta");
  if (personaDa !== null && !(PERSONE[personaDa] || []).includes(p.spazio)) throw new ErroreSync("autore senza accesso a questo spazio");
  if (!(await verificaFirma(p, firmaPub))) throw new ErroreSync("firma falsa");
  const k = chiavi.get(`${p.spazio}/${p.kv}`);
  if (!k) throw new ErroreSync(`manca la chiave ${p.spazio} n. ${p.kv}`);
  let pieno;
  try {
    pieno = new Uint8Array(await subtle.decrypt(
      { name: "AES-GCM", iv: deb64(p.iv), additionalData: aad(p.spazio, p.kv, p.id, p.dev) },
      await aes(k.chiave, ["decrypt"]), deb64(p.ct)));
  } catch {
    throw new ErroreSync("dati alterati");
  }
  return JSON.parse(dec.decode(accorcia(pieno)));
}

export class Catena {
  constructor() { this.ultima = new Map(); }
  prev(spazio, dev) { return this.ultima.get(`${spazio}/${dev}`) || INIZIO_CATENA; }
  async aggiungi(p) {
    if (p.prev !== this.prev(p.spazio, p.dev)) throw new ErroreSync(`catena spezzata per ${p.dev} in ${p.spazio}`);
    const h = await impronta(p);
    this.ultima.set(`${p.spazio}/${p.dev}`, h);
    return h;
  }
}

// ---- buste -------------------------------------------------------------------------------------------------------

async function hkdf(segreto, sale, info, bit = 256) {
  const k = await subtle.importKey("raw", segreto, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: sale, info }, k, bit));
}

async function ecdh(priv, pubRaw) {
  const pub = await subtle.importKey("raw", pubRaw, ECDH, false, []);
  return new Uint8Array(await subtle.deriveBits({ name: "ECDH", public: pub }, priv, 256));
}

const bustaFirmata = (b) => campi("cashflow-busta-firma-v1", b.spazio, b.kv, b.dest, b.da, b.eph, b.iv, b.ct);
const infoBusta = (spazio, kv, dest, da) => campi("cashflow-busta-v1", spazio, kv, dest, da);

export async function busta(da, dest, chiave) {
  const eph = await subtle.generateKey(ECDH, false, ["deriveBits"]);
  const ephRaw = await grezza(eph.publicKey);
  const info = infoBusta(chiave.spazio, chiave.kv, dest.dev, da.dev);
  const k = await hkdf(await ecdh(eph.privateKey, deb64(dest.scambio)), ephRaw, info);
  const iv = casuali(12);
  const dentro = enc.encode(JSON.stringify({ chiave: b64(chiave.chiave), etichette: b64(chiave.etichette) }));
  const ct = new Uint8Array(await subtle.encrypt({ name: "AES-GCM", iv, additionalData: info },
    await aes(k, ["encrypt"]), dentro));
  const b = { v: 1, spazio: chiave.spazio, kv: chiave.kv, dest: dest.dev, da: da.dev, eph: b64(ephRaw),
    iv: b64(iv), ct: b64(ct) };
  b.sig = await da.firmaDati(bustaFirmata(b));
  return b;
}

export async function apriBusta(b, mio, firmaDa, personaDa) {
  if (b.dest !== mio.dev) throw new ErroreSync("busta per un altro dispositivo");
  if (!(PERSONE[personaDa] || []).includes(b.spazio) || !(PERSONE[mio.persona] || []).includes(b.spazio))
    throw new ErroreSync("mittente della busta senza accesso a questo spazio");
  if ((await idDispositivo(firmaDa)) !== b.da || !(await verificaGrezza(firmaDa, bustaFirmata(b), deb64(b.sig))))
    throw new ErroreSync("firma della busta falsa");
  const info = infoBusta(b.spazio, b.kv, b.dest, b.da);
  const ephRaw = deb64(b.eph);
  const k = await hkdf(await ecdh(mio.scambio, ephRaw), ephRaw, info);
  let d;
  try {
    d = JSON.parse(dec.decode(await subtle.decrypt({ name: "AES-GCM", iv: deb64(b.iv), additionalData: info },
      await aes(k, ["decrypt"]), deb64(b.ct))));
  } catch {
    throw new ErroreSync("busta alterata");
  }
  return new ChiaveSpazio(b.spazio, Number(b.kv), deb64(d.chiave), deb64(d.etichette));
}

// ---- codice di recupero ------------------------------------------------------------------------------------------

export async function codiceNuovo() {
  const e = casuali(22);
  const c = (await sha256(e)).slice(0, 2);
  return [...e, ...c].map((x) => PAROLE[x]).join(" ");
}

export async function entropiaDaCodice(codice) {
  const prefissi = new Map(PAROLE.map((p, i) => [p.slice(0, 4), i]));
  const parole = codice.toLowerCase().split(/\s+/).filter(Boolean);
  if (parole.length !== 24) throw new ErroreSync("servono 24 parole");
  const b = new Uint8Array(24);
  parole.forEach((p, i) => {
    const x = prefissi.get(p.slice(0, 4));
    if (x === undefined) throw new ErroreSync(`parola sconosciuta: ${p.slice(0, 4)}`);
    b[i] = x;
  });
  const c = await sha256(b.slice(0, 22));
  if (c[0] !== b[22] || c[1] !== b[23]) throw new ErroreSync("codice sbagliato (controllo non tornato)");
  return b.slice(0, 22);
}

// Aritmetica di P-256 solo per ricavare la chiave pubblica dalle 24 parole (WebCrypto non lo sa fare).
const P = 0xffffffff00000001000000000000000000000000ffffffffffffffffffffffffn;
const N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const G = [0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296n,
  0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5n];
const mod = (a, m = P) => ((a % m) + m) % m;
function inv(a) {
  let [r, e, b] = [1n, P - 2n, mod(a)];
  while (e) { if (e & 1n) r = (r * b) % P; b = (b * b) % P; e >>= 1n; }
  return r;
}
function somma(A, B) {
  if (!A) return B;
  if (!B) return A;
  let l;
  if (A[0] === B[0]) {
    if (mod(A[1] + B[1]) === 0n) return null;
    l = mod((3n * A[0] * A[0] - 3n) * inv(2n * A[1]));
  } else {
    l = mod((B[1] - A[1]) * inv(B[0] - A[0]));
  }
  const x = mod(l * l - A[0] - B[0]);
  return [x, mod(l * (A[0] - x) - A[1])];
}
function perG(d) {
  let [R, Q] = [null, G];
  while (d) { if (d & 1n) R = somma(R, Q); Q = somma(Q, Q); d >>= 1n; }
  return R;
}
const daBig = (x) => Uint8Array.from(x.toString(16).padStart(64, "0").match(/../g), (h) => parseInt(h, 16));

async function privataDa(entropia, uso, alg, usi) {
  const x = BigInt("0x" + hex(await hkdf(entropia, enc.encode("cashflow-recupero-v1"), enc.encode(uso), 320)));
  const d = (x % (N - 1n)) + 1n;
  const [X, Y] = perG(d);
  const pub = unisciByte(Uint8Array.of(4), daBig(X), daBig(Y));
  const jwk = { kty: "EC", crv: "P-256", d: b64(daBig(d)), x: b64(daBig(X)), y: b64(daBig(Y)), ext: false };
  return [await subtle.importKey("jwk", jwk, alg, false, usi), pub];
}

export async function dispositivoRecupero(codice, persona) {
  const e = await entropiaDaCodice(codice);
  const [f, fp] = await privataDa(e, "firma", ECDSA, ["sign"]);
  const [s, sp] = await privataDa(e, "scambio", ECDH, ["deriveBits"]);
  return new Dispositivo(f, fp, s, sp, persona, await idDispositivo(fp), "recupero");
}
