// Abbinamento di un telefono dal PC: codice breve (anche nel QR), «stanza» sul server, 4 parole di controllo.
// Uguale a sync/python/cashflow_sync/abbina.py (le prove incrociate controllano che diano gli stessi risultati).
//
// 1. Il PC sceglie un codice di 12 caratteri e apre sul server la stanza = impronta del codice (il server non vede
//    il codice). 2. Il telefono legge il codice (QR o a mano) e lascia nella stanza i suoi dati pubblici, con un
//    sigillo (HMAC) fatto con il codice: il server non li può cambiare senza che il PC se ne accorga. 3. PC e telefono
//    mostrano 4 parole calcolate dal codice e dalle chiavi pubbliche del telefono: se sono uguali, il PC abbina.

import { PAROLE } from "./parole.mjs";
import { campi, casuali, hex, sha256 } from "./cifra.mjs";

export const LETTERE = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 32 segni, senza 0/O e 1/I
export const LUNGHEZZA = 12; // 60 bit
export const PREFISSO_QR = "CFS1:";
const subtle = globalThis.crypto.subtle;

export function codiceNuovo() {
  return Array.from(casuali(LUNGHEZZA), (b) => LETTERE[b & 31]).join("");
}

/** Il codice come lo scrive una persona («abcd-efgh-jklm») o come arriva dal QR («CFS1:ABCDEFGHJKLM»). */
export function normalizza(testo) {
  let t = String(testo || "").trim().toUpperCase();
  if (t.startsWith(PREFISSO_QR)) t = t.slice(PREFISSO_QR.length);
  t = t.replace(/[\s-]/g, "");
  if (t.length !== LUNGHEZZA || [...t].some((c) => !LETTERE.includes(c)))
    throw new Error(`Il codice è di ${LUNGHEZZA} lettere e numeri, come sul PC.`);
  return t;
}

export const leggibile = (codice) => codice.match(/.{4}/g).join("-");

export const stanza = async (codice) => hex(await sha256(campi("cashflow-stanza-v1", codice))).slice(0, 32);

const datiProposta = (st, d) => campi("cashflow-proposta-v1", st, d.dev, d.persona, d.firma, d.scambio, d.tipo);

export async function sigillo(codice, st, d) {
  const k = await subtle.importKey("raw", await sha256(campi("cashflow-abbina-chiave-v1", codice)),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(new Uint8Array(await subtle.sign("HMAC", k, datiProposta(st, d))));
}

export async function parole(codice, d) {
  const x = await sha256(campi("cashflow-parole-v1", codice, d.dev, d.firma, d.scambio));
  return Array.from(x.slice(0, 4), (b) => PAROLE[b]);
}
