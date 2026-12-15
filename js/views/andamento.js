// Andamento del patrimonio (stile «C · Grafico e punti affiancati» del PC; sul telefono uno sotto l'altro):
// grafico a linea con 6 mesi · 1 anno · Tutto e l'elenco degli aggiornamenti. Per Michele i punti vengono dal foglio
// «Patrimonio» (li scrive il PC quando il file Investimenti cambia); per Tania dai saldi che scrive lei
// («Aggiorna i saldi», anche da qui). Regole in model.js (andamentoPunti, saldiPunti…), come core/andamento.py.
import * as D from "../data.js";
import * as M from "../model.js";
import { h, C, fill, sheet, svg, toast } from "../ui.js";

export const view = { periodo: "1a" };
try { view.periodo = sessionStorage.getItem("cf.periodo") || "1a"; } catch { /* */ }
const MB = ["gen", "feb", "mar", "apr", "mag", "giu", "lug", "ago", "set", "ott", "nov", "dic"];
const dayNum = (iso) => Date.parse(iso + "T00:00:00Z") / 864e5;

function nice(v) {
  if (v <= 0) return 1;
  const e = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 2.5, 5, 10].map((m) => m * e).find((x) => v <= x) || 10 * e;
}

/** Linea del totale nel tempo (SVG), con l'area sotto e un pallino per punto. */
export function lineChart(pts, color = C.accent, { width = 340, height = 170 } = {}) {
  const el = h("div.and-chart");
  if (!pts.length) { el.append(h("div.empty", {}, "Ancora nessun punto.")); return el; }
  const L = 34, R = width - 8, T = 8, B = height - 20;
  const vals = pts.map((p) => p.totale);
  let lo = Math.min(...vals), hi = Math.max(...vals);
  const step = nice(Math.max(hi - lo, Math.abs(hi) * 0.02, 1) / 3);
  lo = Math.floor(lo / step) * step;
  hi = Math.max(Math.ceil(hi / step) * step, lo + step);
  const d0 = dayNum(pts[0].giorno), d1 = Math.max(dayNum(pts[pts.length - 1].giorno), d0 + 1);
  const X = (iso) => L + ((dayNum(iso) - d0) / (d1 - d0)) * (R - L);
  const Y = (v) => B - ((v - lo) / (hi - lo)) * (B - T);
  const kids = [];
  for (let v = lo; v <= hi + step / 2; v += step) {
    kids.push(svg("line", { x1: L, x2: R, y1: Y(v), y2: Y(v), stroke: "#2A323E" }));
    kids.push(svg("text", { x: L - 4, y: Y(v) + 4, fill: "#7F8B99", "font-size": 10, "text-anchor": "end" },
      document.createTextNode(Math.abs(hi) >= 10000 ? `${Math.round(v / 1000)}k` : String(Math.round(v)))));
  }
  // mesi sotto: al massimo 5 etichette
  const months = [];
  let [y, m] = pts[0].giorno.split("-").map(Number);
  for (;;) {
    const iso = `${y}-${String(m).padStart(2, "0")}-01`;
    if (iso > pts[pts.length - 1].giorno) break;
    if (iso >= pts[0].giorno) months.push(iso);
    m += 1; if (m > 12) { m = 1; y += 1; }
  }
  const every = Math.max(1, Math.ceil(months.length / 5));
  months.forEach((iso, i) => {
    if (i % every) return;
    kids.push(svg("text", { x: X(iso), y: height - 5, fill: "#7F8B99", "font-size": 10, "text-anchor": "middle" },
      document.createTextNode(`${MB[Number(iso.slice(5, 7)) - 1]} ${iso.slice(2, 4)}`)));
  });
  const xy = pts.map((p) => [X(p.giorno), Y(p.totale)]);
  const line = xy.map(([a, b], i) => `${i ? "L" : "M"}${a.toFixed(1)},${b.toFixed(1)}`).join(" ");
  const gid = "g" + color.replace("#", "");
  kids.push(svg("defs", {}, svg("linearGradient", { id: gid, x1: 0, x2: 0, y1: 0, y2: 1 },
    svg("stop", { offset: 0, "stop-color": color, "stop-opacity": 0.35 }), svg("stop", { offset: 1, "stop-color": color, "stop-opacity": 0 }))));
  if (xy.length > 1) {
    kids.push(svg("path", { d: `${line} L${xy[xy.length - 1][0]},${B} L${xy[0][0]},${B} Z`, fill: `url(#${gid})` }));
    kids.push(svg("path", { d: line, fill: "none", stroke: color, "stroke-width": 2.2 }));
  }
  if (xy.length <= 90) for (const [a, b] of xy) kids.push(svg("circle", { cx: a, cy: b, r: 2.4, fill: color }));
  const [la, lb] = xy[xy.length - 1];
  kids.push(svg("circle", { cx: la, cy: lb, r: 4.5, fill: "#fff", stroke: color, "stroke-width": 2.5 }));
  el.append(svg("svg", { viewBox: `0 0 ${width} ${height}`, width: "100%", class: "and-svg" }, ...kids));
  return el;
}

/** Riquadro «Andamento»: periodo da scegliere e grafico. */
export function andamentoCard(pts, rerender, { color = C.accent, note = "" } = {}) {
  const per = M.PERIODI.some(([k]) => k === view.periodo) ? view.periodo : "1a";
  return h("div.card", { "data-keep": "", id: "and-card" },
    h("div.card-title", {}, "📈 Andamento"),
    h("div.seg.small", {}, M.PERIODI.map(([k, nome]) => h("button" + (k === per ? ".on" : ""), { "data-per": k,
      onclick: () => { view.periodo = k; try { sessionStorage.setItem("cf.periodo", k); } catch { /* */ } rerender(); } }, nome))),
    lineChart(M.nelPeriodo(pts, per), color),
    note ? h("div.legend", {}, note) : null);
}

/** Riquadro «Aggiornamenti»: i punti dal più nuovo con la differenza dal punto prima (i primi 8, gli altri a richiesta). */
export function aggiornamentiCard(pts, { sub } = {}) {
  const rows = pts.slice().reverse();
  const card = h("div.card", { "data-keep": "", id: "and-agg" }, h("div.card-title", {}, "Aggiornamenti"));
  const list = h("div.and-list");
  const draw = (n) => fill(list, rows.slice(0, n).map((x) => h("div.and-row", {},
    h("div", {}, h("div", {}, M.fmtDate(x.giorno)), sub ? h("div.small.muted", {}, sub(x)) : null),
    h("b", {}, M.fmtEur(x.totale)),
    h("span", { style: { color: x.variazione == null ? C.muted : x.variazione >= 0 ? C.green : C.red } },
      x.variazione == null ? "—" : M.fmtEur(x.variazione, true)))),
  rows.length > n ? h("button.btn.wide", { onclick: () => draw(rows.length) }, `Mostra tutti (${rows.length})`) : null);
  draw(8);
  card.append(rows.length ? list : h("div.empty", {}, "Ancora nessun punto."));
  return card;
}

/** Michele: andamento dai punti del foglio «Patrimonio» (con o senza gli Extra, come il pulsante della pagina). */
export function micheleCards(conExtra, rerender) {
  if (!D.isMichele() || !D.feature("patrimonio_attivo")) return [];
  const pts = M.andamentoPunti(D.lista("personal", "patrimonio"), conExtra);
  if (!pts.length) return [];
  return [andamentoCard(pts, rerender, { note: `Un punto ogni volta che il totale cambia (${pts.length} finora)`
    + (conExtra ? " · con gli Extra" : " · senza gli Extra") }), aggiornamentiCard(pts)];
}

// ---------------------------------------------------------------- Tania: pagina Patrimonio
export function summaryTania() {
  const pts = M.saldiPunti(D.lista("personal", "saldi"));
  const last = pts[pts.length - 1];
  return last ? { text: M.fmtEur(last.totale).replace(/,\d\d €$/, " €"), sub: `aggiornato il ${M.fmtDate(last.giorno)}` }
    : { text: "", sub: "i tuoi conti, scritti da te" };
}

export function renderTania(root, rerender) {
  const saldi = D.lista("personal", "saldi");
  const conti = M.contiAttivi(D.lista("personal", "conti"));
  const ultimi = M.ultimiSaldi(saldi);
  const pts = M.saldiPunti(saldi);
  const last = pts[pts.length - 1];
  const hero = h("div.mhero", { "data-keep": "" },
    h("div.mh-t", {}, "I MIEI SOLDI OGGI"),
    h("div.mh-v", {}, last ? M.fmtEur(last.totale) : "—"),
    h("div.small", {}, last ? `aggiornato il ${M.fmtDate(last.giorno)} · ${Object.keys(last.conti).length} conti`
      + (last.variazione != null ? ` · ${M.fmtEur(last.variazione, true)} dal punto prima` : "")
      : "Tocca «Aggiorna i saldi» e scrivi i tuoi conti (es. Fineco, Trade Republic)."),
    h("button.btn.primary.wide", { id: "agg-saldi", onclick: () => aggiornaSaldi(rerender) }, "✎ Aggiorna i saldi"));
  let tot = 0;
  const contiCard = h("div.card", { "data-keep": "", id: "and-conti" }, h("div.card-title", {}, "I miei conti"),
    conti.length ? [...conti.map((c) => { const v = ultimi[c.id]; tot += v || 0;
      return h("div.row.between.and-conto", {}, h("span", {}, c.nome), h("b", {}, v != null ? M.fmtEur(v) : "—")); }),
    h("div.row.between.and-conto.tot", {}, h("b", {}, "Totale"), h("b", {}, M.fmtEur(tot)))]
      : h("div.empty", {}, "Nessun conto: aggiungili da «Aggiorna i saldi»."));
  fill(root, hero, contiCard,
    andamentoCard(pts, rerender, { color: C.green, note: `Un punto ogni volta che aggiorni i saldi (${pts.length} finora)` }),
    aggiornamentiCard(pts, { sub: (x) => Object.entries(x.conti).map(([k, v]) => `${k} ${M.fmtEur(v)}`).join(" · ") }));
}

/** «Aggiorna i saldi»: una riga per conto con la cifra di prima già scritta, «＋ Aggiungi conto», «Togli». */
export function aggiornaSaldi(rerender) {
  const s = sheet("Aggiorna i saldi");
  const oggi = M.todayIso();
  const ultimi = M.ultimiSaldi(D.lista("personal", "saldi"));
  const righe = [];
  const list = h("div.and-form");
  const totEl = h("b");
  const err = h("div.warn");
  err.style.display = "none";
  const amount = (v) => h("input.and-v", { type: "text", inputmode: "decimal", placeholder: "0,00", autocomplete: "off",
    value: v == null ? "" : M.fmtEur(v).replace(" €", "").replace(/\./g, ""), oninput: totale });
  function totale() {
    const t = righe.filter((r) => !r.tolto).reduce((a, r) => a + (M.parseAmount(r.campo.value) || 0), 0);
    totEl.textContent = M.fmtEur(t);
  }
  function riga(c, nuovo) {
    const r = { id: c.id, nome: c.nome, nuovo, tolto: false, campo: amount(nuovo ? null : ultimi[c.id]),
      nomeIn: nuovo ? h("input.and-n", { type: "text", placeholder: "Nome del conto (es. Fineco)", autocomplete: "off" }) : null };
    const togli = h("button.btn.and-x", { type: "button", onclick: () => {
      r.tolto = !r.tolto; el.classList.toggle("tolto", r.tolto); togli.textContent = r.tolto ? "Rimetti" : "Togli"; totale();
    } }, "Togli");
    const el = h("div.and-frow", {}, r.nomeIn || h("div", {}, h("b", {}, c.nome),
      h("div.small.muted", {}, ultimi[c.id] != null ? `l'ultima volta ${M.fmtEur(ultimi[c.id])}` : "")), r.campo, togli);
    righe.push(r);
    list.append(el);
    return r;
  }
  for (const c of M.contiAttivi(D.lista("personal", "conti"))) riga(c, false);
  if (!righe.length) riga({ id: M.newId(), nome: "" }, true);
  const salva = () => {
    const valori = {}, nuovi = [], tolti = [];
    for (const r of righe) {
      if (r.tolto) { if (!r.nuovo) tolti.push(r.id); continue; }
      const nome = (r.nomeIn ? r.nomeIn.value : r.nome).trim();
      const v = M.parseAmount(r.campo.value);
      if (r.nuovo && !nome && v == null) continue;
      const msg = !nome ? "Scrivi il nome di ogni conto nuovo." : v == null ? `Scrivi il saldo di «${nome}» (anche 0).` : "";
      if (msg) { err.textContent = msg; err.style.display = ""; return; }
      if (r.nuovo) nuovi.push({ id: r.id, nome });
      valori[r.id] = v;
    }
    if (!Object.keys(valori).length) { err.textContent = "Scrivi almeno un saldo."; err.style.display = ""; return; }
    for (const c of nuovi) D.addItem("personal", "conti", { nome: c.nome, attivo: true, id: c.id });
    for (const id of tolti) {
      const c = D.lista("personal", "conti").find((x) => x.id === id);
      if (c) D.addItem("personal", "conti", { nome: c.nome, attivo: false, id });
    }
    const conti = D.lista("personal", "conti");
    for (const r of M.righeSaldi(conti, valori, oggi)) D.addItem("personal", "saldi", r);
    s.close();
    toast("Saldi salvati: arrivano negli Excel dal PC");
    rerender();
  };
  fill(s.body, h("p.muted.small", {}, `Scrivi quanto c'è oggi (${M.fmtDate(oggi)}) su ogni conto: si salva un punto dell'andamento con la somma.`),
    list, h("button.btn.wide", { type: "button", onclick: () => riga({ id: M.newId(), nome: "" }, true).nomeIn.focus() }, "＋ Aggiungi conto"),
    h("div.row.between.and-ftot", {}, h("b", {}, "Totale"), totEl), err,
    h("button.btn.primary.wide", { id: "salva-saldi", onclick: salva }, "Salva"));
  totale();
}
