// «Cerca»: le voci di tutti gli anni, mie e del conto comune, come «Cerca in tutti gli anni» del PC.
// Si scrive una parola (descrizione, categoria, note, etichetta, metodo, chi ha pagato o l'importo «12,50»),
// si sceglie dove e cosa; i risultati sono divisi per mese, con i totali in alto. Tocco = apre la voce.
import * as D from "../data.js";
import * as M from "../model.js";
import { h, C, fill } from "../ui.js";
import { comuneSheet } from "../forms.js";
import * as Mese from "./mese.js";

export const MAX = 300;                       // voci mostrate al massimo (i totali contano tutte)
export const view = { testo: "", dove: "tutto", tipo: "tutte", anno: "" };

/** Tutte le voci: mie (ogni anno) e del conto comune (ogni anno, per intero). */
export function tutteLeVoci() {
  const mie = D.years("personal").flatMap((y) => D.personalMovs(y)).map((m) => ({ m, dove: "mie" }));
  const com = D.comuneInfo() ? D.years("comune").flatMap((y) => D.comuneMovs(y)).map((m) => ({ m, dove: "comune" })) : [];
  return mie.concat(com);
}

function riga({ m, dove }, onTap) {
  const comune = dove === "comune";
  const v = Number(m.importo || 0);
  const entrata = !comune && M.TIPI_ENTRATA.includes(m.tipo);
  const rimb = comune && m.tipo === M.T.RIMBORSO;
  const spec = M.isProfIncome(m) ? D.pazName(m.sottocategoria) : m.sottocategoria;
  const cat = [m.categoria, spec].filter(Boolean).join(" · ");
  const sub = [M.fmtDate(m.data), cat || m.tipo, comune ? (rimb ? `rimborso di ${m.pagato_da || "?"}` : `comune · pagato da ${m.pagato_da || "?"}`)
    : m.metodo].filter(Boolean).join(" · ");
  const color = comune ? C.violet : entrata ? C.green : C.red;
  return h("button.item" + (comune ? ".comune" : "") + (m._pending ? ".pending" : ""), { type: "button", onclick: () => onTap({ m, dove }) },
    h("div.item-main", {}, h("div.item-title", {}, (m.descrizione || cat || m.tipo || "—") + (m.allegato ? " 📎" : "")
      + (m.etichetta ? ` · 🏷 ${m.etichetta}` : "")),
    h("div.item-sub", {}, sub)),
    h("div.item-amt", { style: { color } }, (comune ? "" : entrata ? "+" : "−") + M.fmtEur(Math.abs(v))));
}

/** Riempie root con la ricerca. onOpen(): chiamata prima di aprire una voce (es. chiudere il pannello). */
export function cercaIn(root, rerender, { onOpen, autofocus = false } = {}) {
  const all = tutteLeVoci();
  const anni = [...new Set(all.map((r) => String(r.m.data || "").slice(0, 4)).filter(Boolean))].sort().reverse();
  const out = h("div.cerca-out");
  const apri = ({ m, dove }) => {
    onOpen?.();
    if (dove === "comune") comuneSheet(m, { onDone: rerender });
    else Mese.openMov(m, rerender);
  };
  const disegna = () => {
    const rows = M.cercaVoci(all, view, (m) => (M.isProfIncome(m) ? D.pazName(m.sottocategoria) : m.sottocategoria));
    const t = M.cercaTotali(rows);
    const parti = [`${t.n} voc${t.n === 1 ? "e" : "i"}`];
    if (t.spese) parti.push(`spese ${M.fmtEur(t.spese)}`);
    if (t.entrate) parti.push(`entrate ${M.fmtEur(t.entrate)}`);
    const gruppi = [];
    let cur = null;
    for (const r of rows.slice(0, MAX)) {
      const ym = String(r.m.data || "").slice(0, 7);
      if (!cur || cur.ym !== ym) { cur = { ym, rows: [] }; gruppi.push(cur); }
      cur.rows.push(r);
    }
    const mese = (ym) => (ym.length === 7 ? `${M.MESI[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}` : "Senza data");
    fill(out,
      h("div.cerca-tot", {}, h("b", {}, parti.join(" · ")),
        rows.length > MAX ? h("div.muted.small", {}, `ne vedi le ultime ${MAX}: scrivi qualcosa in più per restringere`) : null),
      rows.length ? gruppi.map((g) => h("div.cerca-g", {}, h("div.cerca-gt", {}, mese(g.ym)),
        h("div.list", {}, g.rows.map((r) => riga(r, apri)))))
        : h("div.empty", {}, view.testo ? "Nessuna voce trovata." : "Nessuna voce."));
  };
  const input = h("input.cerca-in", { type: "search", placeholder: "Cerca: descrizione, categoria, importo…",
    value: view.testo, enterkeyhint: "search", autocapitalize: "off", autocomplete: "off", "data-nocap": "",
    oninput: (e) => { view.testo = e.target.value; disegna(); } });
  const seg = (key, items) => {
    const el = h("div.seg.small.cerca-seg");
    const draw = () => fill(el, items.map(([k, label]) => h("button" + (view[key] === k ? ".on" : ""), { type: "button", "data-k": k,
      onclick: () => { view[key] = k; draw(); disegna(); } }, label)));
    draw();
    return el;
  };
  const anno = h("select.cerca-anno", { onchange: (e) => { view.anno = e.target.value; disegna(); } },
    h("option", { value: "" }, "Tutti gli anni"), anni.map((y) => h("option", { value: y, selected: view.anno === y }, y)));
  const filtri = h("div.cerca-f", {},
    D.comuneInfo() ? seg("dove", [["tutto", "Tutto"], ["mie", "Mie"], ["comuni", "Comuni"]]) : null,
    seg("tipo", [["tutte", "Tutte"], ["spese", "Spese"], ["entrate", "Entrate"]]), anno);
  fill(root, h("div.cerca", {}, input, filtri, out));
  disegna();
  if (autofocus) setTimeout(() => input.focus(), 50);
  return input;
}
