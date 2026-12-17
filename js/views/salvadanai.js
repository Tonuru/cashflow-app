// Salvadanai (telefono 1.35.0), come sul PC: stile «A · Barra divisa a colori» scelto da Michele il 16/12/2026.
// In alto «Sul conto» (il saldo dei conti: Michele dal file Investimenti, Tania dai saldi che scrive), la barra
// divisa per salvadanaio e «Liberi da spendere»; sotto una scheda per salvadanaio con «＋ Metti». I calcoli sono in
// model.js (salvadanaiRiepilogo), uguali a cashflow/core/salvadanai.py.
import * as D from "../data.js";
import * as M from "../model.js";
import { h, C, fill } from "../ui.js";
import { obiettiviStati, versaSheet, modoText } from "./funzioni.js";

const COL_ME = "#4C8DFF";
const anno = () => Number(M.todayIso().slice(0, 4));

/** Conti, totale e riepilogo dei salvadanai (come pages/salvadanai.dati del PC). */
export function dati() {
  let conti, errore = "";
  if (D.isMichele()) {
    const iv = D.copia()?.investimenti || null;
    conti = M.salvadanaiContiMichele(iv);
    if (!conti.length) errore = iv?.errore || "Nel file Investimenti non trovo il foglio «Conti Correnti» con i saldi.";
  } else {
    conti = M.salvadanaiContiTania(D.lista("personal", "conti"), D.lista("personal", "saldi"));
    if (!conti.some((c) => c.saldo != null)) errore = "Scrivi i saldi dei tuoi conti in Patrimonio → «Aggiorna i saldi».";
  }
  const ids = M.salvadanaiScelti(D.personalInfo());
  const tot = M.salvadanaiTotale(conti, ids);
  const info = D.comuneInfo();
  const me = info ? D.meInComune() : D.profile().utente;
  const altra = info ? [info.persona_a, info.persona_b].find((p) => p && p !== me) || "" : "";
  const rie = M.salvadanaiRiepilogo(tot, obiettiviStati("personal"), obiettiviStati("comune"), me, M.quotaMia(info, me), anno(),
    M.salvadanaiFondo(conti, ids));
  const usati = M.salvadanaiUsati(conti, ids);
  return { conti, usati, rie, me, altra, errore };
}

/** Quanto è entrato nei salvadanai quest'anno (la mia parte), o null se spenti o vuoti. */
export function annoNei(y) {
  if (y !== anno()) return null;
  try {
    const r = dati().rie;
    return r.voci.length ? r.anno_messi : null;
  } catch { return null; }
}

/** La riga sotto «Ti rimane» della Panoramica. */
export function rigaPanoramica(y, rimane) {
  const nei = annoNei(y);
  if (nei == null) return null;
  return h("div.sv-pan", {},
    `🐷 ${M.fmtEur(nei)} nei salvadanai · ${M.fmtEur(rimane - nei)} messi via senza`);
}

/** Per la riga in «Dettagli». */
export function summary() {
  const d = dati();
  if (!d.rie.voci.length) return { sub: "nessun salvadanaio", text: "" };
  return { sub: d.rie.voci.slice(0, 2).map((v) => v.nome).join(" · "),
    text: d.rie.liberi != null ? `liberi ${M.fmtEur(d.rie.liberi).replace(/,\d\d €$/, " €")}` : "" };
}

function scheda(v, d, rerender) {
  const { o, st } = v;
  const tot = v.dentro, target = v.obiettivo;
  const w = (x) => `${target > 0 ? Math.max(0, x) / Math.max(target, tot) * 100 : (tot > 0 ? Math.max(0, x) / tot * 100 : 0)}%`;
  const bar = h("div.sv-bar", {}, v.comune
    ? [h("i", { style: { width: w(v.mia), background: COL_ME } }), h("i", { style: { width: w(v.altra), background: M.SALVADANAIO_COMUNE } })]
    : h("i", { style: { width: w(tot), background: v.colore } }));
  const bits = [modoText(o)];
  if (target && !st.raggiunto) {
    bits.push(`mancano ${M.fmtEur(st.manca)}`);
    if (st.al_mese != null && o.entro) bits.push(`entro ${M.fmtDate(o.entro)}: ${M.fmtEur(st.al_mese)} al mese`);
  }
  return h("div.card.sv-card", { "data-keep": "", "data-sv": v.id, style: { "--c": v.colore } },
    h("div.sv-h", {}, h("b.sv-n", {}, `🐷 ${v.nome}`),
      h("span.sv-tag" + (v.comune ? ".com" : ""), {}, v.comune ? "👫 comune" : "solo mio"),
      h("button.btn.small-btn.primary", { type: "button", onclick: () => versaSheet(v.comune ? "comune" : "personal", o, rerender) }, "＋ Metti")),
    h("div.sv-v", {}, h("b", {}, M.fmtEur(tot)), target ? h("span.muted", {}, ` di ${M.fmtEur(target)} · ${v.pct.toFixed(0)}%`) : null),
    bar,
    v.comune ? h("div.small.muted.sv-parti", {},
      h("span", {}, h("i", { style: { background: COL_ME } }), `${d.me} ${M.fmtEur(v.mia)}`),
      h("span", {}, h("i", { style: { background: M.SALVADANAIO_COMUNE } }), `${d.altra || "Altra persona"} ${M.fmtEur(v.altra)}`)) : null,
    h("div.small.muted", {}, bits.join(" · ")),
    h("div.small", { style: { color: st.in_tempo ? C.green : st.in_tempo === false ? C.amber : C.muted || "#888" } },
      M.previsioneText(st).replace("Obiettivo raggiunto", "Cifra raggiunta")));
}

export function render(root, rerender) {
  const d = dati();
  const r = d.rie;
  const pezzi = M.salvadanaiBarra(r);
  const tot = pezzi.reduce((a, p) => a + p[1], 0);
  const spenti = !D.feature("obiettivi_attivi") && !(D.comuneInfo() && D.feature("obiettivi_attivi", true));
  const hero = h("div.mhero.sv-hero", { "data-keep": "" },
    h("div.mh-t", {}, "SUL CONTO"),
    h("div.mh-v.sv-tot", {}, r.totale != null ? M.fmtEur(r.totale) : "—"),
    h("div.sv-sub", {}, r.totale != null ? `${d.usati.map((c) => c.nome).join(", ")} · ${D.isMichele() ? "dal file Investimenti" : "dai saldi che hai scritto"}`
      : d.errore),
    r.totale != null && r.fondo ? h("div.sv-sub", {}, `Liquidità ${M.fmtEur(r.liquidita)} · Fondo di emergenza ${M.fmtEur(r.fondo)} (non conta nei liberi)`) : null,
    h("div.sv-stack", {}, pezzi.map(([, v, col]) => h("i", { style: { width: `${tot > 0 ? v / tot * 100 : 0}%`, background: col } }))),
    h("div.row.between.sv-lib", {}, h("span", {}, "Liberi da spendere"),
      h("b", { style: { color: r.liberi != null && r.liberi < 0 ? "#FFC2CC" : "#9CFFD0" } }, r.liberi != null ? M.fmtEur(r.liberi) : "—")),
    r.voci.length ? h("div.sv-sub", {}, `${M.fmtEur(r.messi)} nei salvadanai · nel ${r.anno} ne sono entrati ${M.fmtEur(r.anno_messi)}`) : null,
    r.dal_fondo > 0 ? h("div.sv-sub.sv-avviso", {}, `⚠ ${M.fmtEur(r.dal_fondo)} dei salvadanai sono nel fondo di emergenza`) : null);
  const vuoto = spenti
    ? h("div.card.center", { "data-keep": "" }, h("p.muted", {}, "I salvadanai sono spenti. Si accendono dal PC: Impostazioni → Funzioni → Salvadanai."))
    : !r.voci.length ? h("div.card.center", { "data-keep": "" }, h("p.muted", {},
      "Nessun salvadanaio. Si creano dal PC, nella pagina «Salvadanai»: i soldi restano sul conto, qui vedi quanti sono già destinati."))
      : null;
  fill(root, hero, ...r.voci.map((v) => scheda(v, d, rerender)), vuoto,
    r.voci.length ? h("div.muted.small", { "data-keep": "" }, "Non sono spese: i soldi restano sul conto. Quando li usi, «＋ Metti» → «Li ho usati».") : null);
}
