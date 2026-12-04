// Client della sincronizzazione nuova: parla con il server (sync/server) e tiene il registro locale.
// Per ora lo usano solo i test con dati finti; dalla fase 4-5 lo useranno il telefono (e, in Python, il PC).

import * as C from "./cifra.mjs";
import { applica, risolvi } from "./unisci.mjs";

export class ErroreServer extends Error {
  constructor(stato, dati) {
    super(`${stato}: ${dati && dati.errore}`);
    this.stato = stato;
    this.dati = dati;
  }
}

// Collegamento al server. `fetch` e `apriWs` si possono cambiare (nei test: Miniflare).
export class Server {
  constructor({ base, fetch = globalThis.fetch.bind(globalThis), apriWs = null }) {
    Object.assign(this, { base: base.replace(/\/$/, ""), f: fetch, apriWs, token: null });
  }

  async chiama(metodo, via, corpo = undefined) {
    const headers = { "content-type": "application/json" };
    if (this.token) headers.authorization = "Bearer " + this.token;
    const r = await this.f(this.base + "/v1/" + via, { method: metodo, headers, body: corpo === undefined ? undefined : JSON.stringify(corpo) });
    const dati = await r.json().catch(() => null);
    if (!r.ok) throw new ErroreServer(r.status, dati);
    return dati;
  }

  primo(codice, dispositivo) { return this.chiama("POST", "primo", { codice, dispositivo }); }

  async entra(disp) {
    const { sfida } = await this.chiama("GET", "sfida?dev=" + disp.dev);
    const r = await this.chiama("POST", "accesso", { dev: disp.dev, sfida, sig: await disp.firmaAccesso(sfida) });
    this.token = r.token;
    return r;
  }

  // Il token non va nell'indirizzo (finirebbe nei log): si chiede un biglietto monouso di 30 secondi.
  async ws() {
    const { biglietto } = await this.chiama("POST", "biglietto");
    return this.apriWs(this.base.replace(/^http/, "ws") + "/v1/ws?biglietto=" + biglietto);
  }
}

// Registro locale di un dispositivo: chiavi, stato delle voci, coda delle modifiche non ancora inviate.
export class Registro {
  constructor(disp, server) {
    Object.assign(this, {
      disp, server,
      chiavi: new Map(), // `${spazio}/${kv}` → ChiaveSpazio
      firme: new Map(), // dev → chiave pubblica di firma
      persone: new Map(), // dev → persona (per controllare che chi scrive o dà chiavi veda quello spazio)
      stato: {}, // `${spazio}/${voce}` → {campi, eliminata, seq}
      ricevute: new C.Catena(), // catene di tutti i dispositivi, per accorgersi di pacchetti tolti
      mie: new Map(), // spazio → impronta dell'ultimo mio pacchetto accettato
      visti: new Set(), // id già applicati (doppioni scartati)
      coda: [], // {spazio, op}
      conflitti: [], avvisi: [], ultimo: {}, inLinea: true, // ultimo: spazio → ultimo numero visto
    });
  }

  get spazi() { return C.PERSONE[this.disp.persona]; }

  chiaveAttuale(spazio) {
    let k = null;
    for (const x of this.chiavi.values()) if (x.spazio === spazio && (!k || x.kv > k.kv)) k = x;
    return k;
  }

  async entra() {
    await this.server.entra(this.disp);
    await this.caricaDispositivi();
    await this.caricaChiavi();
  }

  async caricaDispositivi() {
    for (const d of (await this.server.chiama("GET", "dispositivi")).dispositivi) {
      if ((await C.idDispositivo(C.deb64(d.firma))) !== d.dev) continue;
      this.firme.set(d.dev, C.deb64(d.firma));
      this.persone.set(d.dev, d.persona);
    }
    return this.firme;
  }

  async firmaDi(dev) {
    if (!this.firme.has(dev)) await this.caricaDispositivi();
    const f = this.firme.get(dev);
    if (!f) throw new C.ErroreSync("dispositivo sconosciuto " + dev);
    return f;
  }

  async caricaChiavi() {
    for (const b of (await this.server.chiama("GET", "buste")).buste) {
      const k = await C.apriBusta(b, this.disp, await this.firmaDi(b.da), this.persone.get(b.da));
      this.chiavi.set(`${k.spazio}/${k.kv}`, k);
    }
  }

  // ---- scrivere ----

  voce(spazio, voce) { return this.stato[`${spazio}/${voce}`]; }

  async scrivi(spazio, op) {
    this.coda.push({ spazio, op, base: (this.voce(spazio, op.voce) || {}).seq || 0 });
    if (this.inLinea) await this.invia();
  }

  // Cifra e firma la coda. Un pacchetto già fatto si riusa uguale (stesso id, stessa impronta) finché non cambiano
  // la catena, la base o la chiave: così quello passato dalla riserva OneDrive e quello del server coincidono.
  async sigillaCoda() {
    const prev = new Map(this.mie);
    const pacchetti = [];
    for (const x of this.coda) {
      const k = this.chiaveAttuale(x.spazio);
      const pr = prev.get(x.spazio) || C.INIZIO_CATENA;
      if (!x.p || x.p.prev !== pr || x.p.base !== x.base || x.p.kv !== k.kv)
        x.p = await C.sigilla(this.disp, k, x.op, { voce: x.op.voce, base: x.base, prev: pr });
      prev.set(x.spazio, await C.impronta(x.p));
      pacchetti.push(x.p);
    }
    return pacchetti;
  }

  async invia() {
    while (this.coda.length) {
      const pacchetti = await this.sigillaCoda();
      const { esiti } = await this.server.chiama("POST", "invia", { pacchetti });
      let rifare = false;
      for (const [i, e] of esiti.entries()) {
        const x = this.coda[0];
        const p = pacchetti[i];
        if (e.esito === "ok" || e.esito === "doppione") {
          this.coda.shift();
          this.mie.set(p.spazio, await C.impronta(p));
          await this.applicaMio(p, x, e.seq);
        } else if (e.esito === "conflitto") {
          await this.risolviConflitto(x, e.ultimo);
          rifare = true;
          break;
        } else if (e.esito === "rifiutato" && e.motivo === "versione della chiave non valida") {
          await this.caricaChiavi();
          rifare = true;
          break;
        } else if (e.esito === "rifiutato") {
          throw new ErroreServer(409, e);
        }
      }
      if (!rifare) break;
    }
  }

  async applicaMio(p, x, seq) {
    if (this.visti.has(p.id)) return;
    this.visti.add(p.id);
    await this.ricevute.aggiungi(p);
    applica(this.stato, { ...x.op, voce: `${x.spazio}/${x.op.voce}` }, seq);
  }

  async risolviConflitto(x, ultimo) {
    const k = this.chiaveAttuale(x.spazio);
    const etichetta = await k.etichetta(x.op.voce);
    const { pacchetti } = await this.server.chiama("GET", `dopo?n=${x.base}&spazio=${x.spazio}&voce=${etichetta}`);
    const altre = [];
    for (const p of pacchetti) altre.push(await this.apri(p));
    const r = risolvi(x.op, altre);
    if (r.esito === "unito") {
      Object.assign(x, { op: r.op, base: ultimo, p: null });
    } else {
      this.coda.shift();
      if (r.esito === "conflitto") this.conflitti.push({ spazio: x.spazio, voce: x.op.voce, ...r, ultimo });
    }
    await this.aggiorna();
  }

  // ---- ricevere ----

  // «Tutto dopo il n. X», con un numero per ogni spazio.
  async aggiorna() {
    for (;;) {
      const q = this.spazi.map((s) => `${s}=${this.ultimo[s] || 0}`).join("&");
      const r = await this.server.chiama("GET", "dopo?" + q);
      await this.ricevi(r.pacchetti);
      for (const s of this.spazi) {
        const qui = r.pacchetti.filter((p) => p.spazio === s);
        this.ultimo[s] = r.altri[s] ? qui.at(-1).seq : Math.max(this.ultimo[s] || 0, r.ultimo[s]);
      }
      if (!Object.values(r.altri).some(Boolean)) break;
    }
  }

  async apri(p) {
    const f = await this.firmaDi(p.dev);
    return C.apri(p, f, this.chiavi, this.persone.get(p.dev));
  }

  // Pacchetti dal server (con seq) o dalla riserva OneDrive (senza): i doppioni si scartano per id.
  async ricevi(pacchetti) {
    for (const p of [...pacchetti].sort((a, b) => (a.seq || 0) - (b.seq || 0))) {
      if (this.visti.has(p.id)) continue;
      let op;
      try {
        op = await this.apri(p);
        await this.ricevute.aggiungi(p);
      } catch (e) {
        if (!(e instanceof C.ErroreSync)) throw e;
        if (/manca la chiave/.test(e.message)) {
          await this.caricaChiavi();
          op = await this.apri(p);
          await this.ricevute.aggiungi(p);
        } else {
          this.avvisi.push({ id: p.id, dev: p.dev, seq: p.seq, motivo: e.message });
          continue;
        }
      }
      this.visti.add(p.id);
      applica(this.stato, { ...op, voce: `${p.spazio}/${op.voce}` }, p.seq || 0);
    }
  }

  // ---- chiavi ----

  async ruota(spazio, { fermatiDopo = Infinity } = {}) {
    const { kv } = await this.server.chiama("POST", "rotazione/inizia", { spazio });
    const vecchia = this.chiaveAttuale(spazio);
    const nuova = new C.ChiaveSpazio(spazio, kv, C.casuali(32), vecchia.etichette);
    const dest = (await this.server.chiama("GET", "dispositivi")).dispositivi.filter((d) => !d.tolto && C.PERSONE[d.persona].includes(spazio));
    let mandate = 0;
    for (const d of dest) {
      if (mandate >= fermatiDopo) return { interrotta: true, kv }; // per provare la rotazione interrotta a metà
      await this.server.chiama("POST", "buste", { buste: [await C.busta(this.disp, d, nuova)] });
      mandate += 1;
    }
    await this.server.chiama("POST", "rotazione/fine", { spazio, kv });
    this.chiavi.set(`${spazio}/${kv}`, nuova);
    return { interrotta: false, kv };
  }

  // Dà le chiavi che ha a un dispositivo appena abbinato.
  async daiChiavi(nuovo) {
    const buste = [];
    for (const k of this.chiavi.values()) if (C.PERSONE[nuovo.persona].includes(k.spazio)) buste.push(await C.busta(this.disp, nuovo, k));
    await this.server.chiama("POST", "buste", { buste });
  }

  // «Togli dispositivo» (perso o rotto): poi vanno cambiate le chiavi degli spazi che vedeva.
  async togli(dev) {
    return this.server.chiama("POST", "togli", { dev, sig: await this.disp.firmaTogli(dev) });
  }

  async abbina(nuovo) {
    await this.server.chiama("POST", "abbina", { nuovo, sig: await this.disp.firmaAbbinamento(nuovo) });
    await this.caricaDispositivi();
    await this.daiChiavi(nuovo);
  }
}
