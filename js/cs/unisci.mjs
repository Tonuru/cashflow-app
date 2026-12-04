// Regole per le modifiche fatte nello stesso momento: uguali a sync/python/cashflow_sync/unisci.py.

export function applica(stato, op, seq) {
  const v = stato[op.voce] || (stato[op.voce] = { campi: {}, eliminata: false, seq: 0 });
  if (op.tipo === "elimina") {
    v.eliminata = true;
  } else {
    if (op.tipo === "crea" || op.tipo === "ripristina") v.eliminata = false;
    Object.assign(v.campi, op.campi || {});
  }
  v.seq = seq;
}

const uguali = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export function risolvi(mia, altre) {
  let eliminata = false;
  const cambiati = {};
  for (const o of altre) {
    if (o.tipo === "elimina") eliminata = true;
    else {
      if (o.tipo === "ripristina") eliminata = false;
      Object.assign(cambiati, o.campi || {});
    }
  }
  if (mia.tipo === "elimina") {
    if (eliminata) return { esito: "gia_fatto" };
    if (Object.keys(cambiati).length) return { esito: "conflitto", tipo: "modificata", loro: cambiati };
    return { esito: "unito", op: mia };
  }
  if (eliminata) return { esito: "conflitto", tipo: "eliminata", mia };
  const miei = mia.campi || {};
  const scontri = {};
  const resto = {};
  for (const [c, x] of Object.entries(miei)) {
    if (c in cambiati && !uguali(cambiati[c], x)) scontri[c] = { mia: x, loro: cambiati[c] };
    else if (!(c in cambiati)) resto[c] = x;
  }
  if (Object.keys(scontri).length) return { esito: "conflitto", tipo: "stesso_campo", campi: scontri };
  if (!Object.keys(resto).length) return { esito: "gia_fatto" };
  return { esito: "unito", op: { ...mia, campi: resto } };
}
