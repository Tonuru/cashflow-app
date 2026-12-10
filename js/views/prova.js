// Impostazioni → «Sincronizzazione nuova (in prova)»: interruttore, collegamento dal PC (QR o codice), sblocco con
// Face ID o PIN, blocco automatico. Spenta di base: finché è spenta l'app fa esattamente come prima.
import * as D from "../data.js";
import * as P from "../prova.js";
import { h, toast, busy, confirmBox, fill, sheet } from "../ui.js";

const nome = () => D.settings.device || "iPhone";
const persona = () => (D.profile().profilo === "tania" ? "tania" : "michele");

/** ⓘ accanto a una voce: tocca e spiega cos'è e a cosa serve. */
export function info(titolo, ...righe) {
  return h("button.info-dot", { type: "button", "aria-label": "Cos'è: " + titolo, onclick: (e) => {
    e.stopPropagation();
    const s = sheet(titolo);
    fill(s.body, righe.map((r) => h("p", {}, r)), h("button.btn.wide", { onclick: () => s.close() }, "Ho capito"));
  } }, "ⓘ");
}

const riga = (k, i, v, btn) => h("div.set-row", {}, h("div", {}, h("div.set-k", {}, k, " ", i), h("div.set-v", {}, v)), btn);

export async function provaCard(rerender) {
  const st = await P.stato();
  const solo = D.serverMode();
  const card = h("div.card.prova", {}, h("div.card-title", {}, solo ? "🔄 Collegamento con il PC" : "🔄 Sincronizzazione nuova (in prova)"));
  const sw = solo ? null : h("button.btn.small-btn" + (st.acceso ? ".primary" : ""), { onclick: () => {
    P.imposta({ on: !st.acceso });
    if (st.acceso) P.blocca();
    toast(st.acceso ? "Sincronizzazione in prova spenta" : "Sincronizzazione in prova accesa", "ok");
    rerender();
  } }, st.acceso ? "Accesa" : "Spenta");
  const rows = solo ? [riga("Server", info("Collegamento con il PC attraverso il server",
    "Questo telefono lavora solo con il server nuovo: ogni voce che aggiungi, modifichi o elimini parte cifrata e firmata "
    + "con le chiavi di questo telefono; il PC la riceve e la scrive negli Excel (se qualcuno ha già cambiato la stessa voce "
    + "non sovrascrive e te lo segnala). I dati arrivano dal PC nello stesso modo. Il server non vede mai i dati in chiaro.",
    "In tempo reale: con l'app aperta e sbloccata, quello che scrive qualcun altro (PC o telefono) arriva qui in pochi "
    + "secondi e la pagina si aggiorna da sola; le tue voci partono appena le aggiungi. Da bloccato non arriva e non si "
    + "legge niente: le novità compaiono dopo Face ID o il PIN. Senza rete l'app usa l'ultima copia arrivata e tiene "
    + "le voci in coda: partono appena torna la connessione."),
  st.collegato ? (st.bloccato ? "🔒 Bloccata" : "✓ Attiva") : "⚠ Da collegare", null)] : [riga("In prova", info("Sincronizzazione nuova (in prova)",
    "Prova della sincronizzazione nuova: ogni voce che aggiungi, modifichi o elimini va come sempre al foglio Google "
    + "e, in più, al server nuovo, cifrata e firmata con le chiavi di questo telefono. Il server non vede mai i dati in chiaro.",
    "Il dato vero resta quello del foglio Google e degli Excel: quello che arriva dal server finisce solo nel registro "
    + "nascosto di questo telefono, per controllare che tutto torni. Spenta (com'è di base) l'app fa esattamente come prima."),
  st.acceso ? (st.collegato ? (st.bloccato ? "🔒 Bloccata" : "✓ Attiva") : "⚠ Da collegare") : "Spenta", sw)];
  if (st.acceso || st.collegato) {
    rows.push(riga("Questo telefono", info("Collegamento al PC",
      "Il telefono si collega dal PC: sul PC apri Impostazioni → Collegamenti e sicurezza → Sincronizzazione nuova → "
      + "«Collega un telefono…», poi qui inquadri il QR o scrivi il codice. Telefono e PC mostrano 4 parole: se sono uguali, "
      + "confermi sul PC e il PC dà al telefono le chiavi per cifrare.",
      "Non serve nessun codice segreto da copiare: le chiavi nascono sul telefono e non lo lasciano mai."),
    st.collegato ? `Collegato (${st.dev.slice(0, 6)})` : "Non ancora collegato",
    st.collegato ? h("button.btn.small-btn.danger", { onclick: async () => {
      const n = D.pendingOps().length;
      if (await confirmBox(solo ? (n ? `Ci sono ${n} voci non ancora negli Excel: se non sono ancora partite andrebbero perse. ` : "")
        + "Scollegare questo telefono dal PC? Le chiavi e i dati su questo telefono si cancellano. Per ricollegarlo serve di nuovo il PC."
        : "Scollegare questo telefono dalla sincronizzazione nuova? Le chiavi su questo telefono si cancellano "
        + "(il foglio Google non cambia). Per ricollegarlo serve di nuovo il PC.", "Scollega")) {
        await P.scollega();
        if (solo) { D.resetAll(); location.reload(); return; }
        rerender();
      }
    } }, "Scollega") : h("button.btn.small-btn.primary", { onclick: () => collegaSheet(rerender) }, "Collega…")));
  }
  if (st.collegato) {
    rows.push(riga("Sblocco", info("Sblocco con Face ID o PIN",
      "Le chiavi di questo telefono sono chiuse due volte: dal telefono stesso (non si possono copiare altrove) e da Face ID "
      + "o dal PIN di 4 cifre. Senza sblocco le voci vanno comunque al foglio Google e aspettano in coda per il server.",
      "Dopo 5 PIN sbagliati bisogna aspettare, sempre di più; dopo 10 il PIN non vale più: si sblocca con Face ID o con "
      + "le 24 parole del codice di recupero, e si sceglie un PIN nuovo. Il PIN non si salva da nessuna parte."),
    st.bloccato ? "🔒 Bloccata" : "Sbloccata",
    st.bloccato ? h("button.btn.small-btn.primary", { onclick: () => sbloccoSheet(rerender) }, "Sblocca")
      : h("button.btn.small-btn", { onclick: () => { P.blocca(); rerender(); } }, "Blocca ora")));
    rows.push(riga("Face ID", info("Face ID",
      "Con Face ID l'iPhone apre le chiavi senza PIN, tramite una passkey di Cashflow salvata nel portachiavi (serve iOS 18 "
      + "o più recente). Se Face ID non riesce, c'è sempre il PIN."),
    st.faceId ? "Attivo" : "Non attivo",
    st.bloccato ? null : st.faceId ? h("button.btn.small-btn", { onclick: async () => { await P.togliFaceId(); rerender(); } }, "Togli")
      : h("button.btn.small-btn", { onclick: (e) => busy(e.target, P.attivaFaceId(nome()).then(() => { toast("Face ID attivo ✓", "ok"); rerender(); })
        .catch((x) => toast(x.name === "NotAllowedError" ? "Annullato" : x.message, "error", 4000)), "Attendi…") }, "Attiva")));
    rows.push(riga("PIN", info("PIN di questo telefono",
      "Il PIN di 4 cifre che sblocca la sincronizzazione nuova su questo telefono quando Face ID non c'è o non riesce. "
      + "Lo scegli quando colleghi il telefono; «Cambia» chiede quello attuale."),
    st.pinValido ? "Scelto al collegamento" : "⚠ Non vale più: scegline uno nuovo",
    h("button.btn.small-btn", { onclick: () => pinSheet(st, rerender) }, st.pinValido ? "Cambia" : "Nuovo")));
    rows.push(riga("24 parole", info("Codice di recupero sul telefono",
      "Facoltativo. Le 24 parole stampate quando hai collegato il PC: se le aggiungi qui, dopo 10 PIN sbagliati puoi "
      + "sbloccare il telefono con quelle. Non si salvano: servono solo a chiudere una copia della chiave.",
      "Senza, dopo 10 PIN sbagliati si sblocca con Face ID oppure si scollega e si ricollega il telefono dal PC."),
    st.bloccato ? "Prima sblocca" : "Aggiungi se vuoi",
    st.bloccato ? null : h("button.btn.small-btn", { onclick: () => paroleSheet(rerender) }, "Aggiungi")));
    const sel = h("select", { onchange: (e) => { P.imposta({ bloccoMin: Number(e.target.value) }); toast("Salvato ✓", "ok"); } },
      P.SCELTE_BLOCCO.map((m) => h("option", { value: m }, `Dopo ${m} minuti`)));
    sel.value = String(st.bloccoMin);
    rows.push(riga("Blocco automatico", info("Blocco automatico",
      "Dopo quanti minuti senza usare l'app la sincronizzazione nuova si blocca: le chiavi si tolgono dalla memoria e per "
      + "mandare o ricevere serve di nuovo Face ID o il PIN. Di base 15 minuti."), "", sel));
    rows.push(riga("Stato", info("Stato della sincronizzazione in prova",
      "In coda: voci non ancora arrivate al server. Registro: quante voci ha ricevuto questo telefono (le sue, del PC e "
      + "degli altri dispositivi). «In tempo reale»: l'app è in ascolto del server e le novità arrivano in pochi secondi "
      + "(solo da sbloccata e aperta). Il dato vero resta il foglio Google."),
    [st.inCoda ? `⏳ ${st.inCoda} in coda` : "niente in coda",
      st.bloccato ? null : `${st.voci} ${st.voci === 1 ? "voce" : "voci"} nel registro`,
      st.tempoReale ? "in tempo reale" : null,
      st.ultimoInvio ? `ultimo invio ${st.ultimoInvio.toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" })}` : null,
    ].filter(Boolean).join(" · "),
    st.bloccato ? null : h("button.btn.small-btn", { onclick: (e) => busy(e.target, P.giro().then(rerender), "Invio…") }, "Invia ora")));
    if (st.errore) rows.push(h("div.form-err", {}, "⚠ " + st.errore));
  }
  fill(card, card.firstChild, rows);
  return card;
}

// ---------------------------------------------------------------- sblocco
const campoPin = (ph = "PIN") => h("input.pin", { type: "password", inputmode: "numeric", pattern: "[0-9]*", maxlength: 4,
  autocomplete: "off", placeholder: ph, oninput: (e) => { e.target.value = e.target.value.replace(/\D/g, "").slice(0, 4); } });

export async function sbloccoSheet(rerender = () => {}) {
  const st = await P.stato();
  const s = sheet("Sblocca la sincronizzazione nuova");
  const msg = h("div.form-err");
  const pin = campoPin();
  const fatto = () => { s.close(); toast("Sbloccata ✓", "ok"); rerender(); D.sync(); };
  const errore = (e) => {
    msg.textContent = e.name === "NotAllowedError" ? "Face ID annullato: tocca di nuovo o usa il PIN." : e.message;
    pin.value = "";
  };
  const bPin = h("button.btn.primary.wide", {}, "Sblocca");
  bPin.onclick = () => busy(bPin, P.sbloccaPin(pin.value).then(fatto, errore), "Controllo…");
  pin.addEventListener("keydown", (e) => { if (e.key === "Enter") bPin.click(); });
  const bFace = st.faceId ? h("button.btn.primary.wide.big", {}, "Sblocca con Face ID") : null;
  if (bFace) bFace.onclick = () => busy(bFace, P.sbloccaFaceId().then(fatto, errore), "Face ID…");
  fill(s.body,
    h("p.muted", {}, D.serverMode() ? "Sblocca per ricevere le novità dal PC e mandargli le voci (anche quelle "
      + "messe intanto: aspettano qui, cifrate)." : "Le voci vanno comunque al foglio Google. Sbloccando, partono anche verso il server nuovo."),
    bFace,
    st.pinValido ? [h("label.field", {}, h("span", {}, "PIN di 4 cifre"), pin), bPin]
      : h("p", {}, "Dopo 10 PIN sbagliati il PIN non vale più: usa Face ID o le 24 parole."),
    msg,
    h("button.btn.wide", { onclick: () => { s.close(); recuperoSheet(rerender); } }, "Ho dimenticato il PIN…"),
    h("button.btn.wide", { onclick: () => s.close() }, "Non ora"));
  if (st.attesa > 0) msg.textContent = new P.Attendi(st.attesa).message;
  if (bFace) setTimeout(() => bFace.click(), 300);
}

// ---------------------------------------------------------------- telefono solo server: niente dati prima dello sblocco
/** Schermata di sblocco a tutta pagina, disegnata prima di leggere qualsiasi dato (richiesta di Michele del 09/12/2026).
 *  Face ID parte da solo; c'è il PIN di riserva. `fatto` si chiama a chiavi aperte. Nessun «Non ora». */
export async function schermoBlocco(contenitore, fatto) {
  const msg = h("div.blocco-msg");
  const pin = campoPin();
  let finito = false;
  const ok = () => { if (finito || !P.sbloccato()) return; finito = true; fatto(); };
  const errore = (e) => {
    msg.textContent = e.name === "NotAllowedError" ? "Face ID annullato: tocca «Sblocca con Face ID» o usa il PIN." : e.message;
  };
  const errorePin = (e) => { errore(e); pin.value = ""; };   // Face ID annullato non cancella il PIN che stai scrivendo
  const bPin = h("button.btn.primary.wide", {}, "Sblocca");
  bPin.onclick = () => busy(bPin, P.sbloccaPin(pin.value).then(ok, errorePin), "Controllo…");
  pin.addEventListener("keydown", (e) => { if (e.key === "Enter") bPin.click(); });
  const box = h("div.blocco-box");
  fill(contenitore, h("div.blocco", { role: "dialog", "aria-label": "Cashflow è bloccato" },
    h("div.lock-glow.g1"), h("div.lock-glow.g2"),
    h("div.blocco-brand", {}, h("img", { src: "icons/logo.png", alt: "" }), h("span", {}, "Cashflow")),
    h("div.blocco-titolo", {}, "🔒 Cashflow è bloccato"),
    box));
  const st = await P.stato();
  const bFace = st.faceId ? h("button.btn.primary.wide.big", {}, "Sblocca con Face ID") : null;
  if (bFace) bFace.onclick = () => busy(bFace, P.sbloccaFaceId().then(ok, errore), "Face ID…");
  fill(box,
    bFace,
    st.pinValido ? [h("label.field", {}, h("span", {}, "PIN di 4 cifre"), pin), bPin]
      : h("p", {}, "Dopo 10 PIN sbagliati il PIN non vale più: usa Face ID o le 24 parole."),
    msg,
    h("button.btn.wide", { onclick: () => recuperoSheet(ok) }, "Ho dimenticato il PIN…"),
    h("button.blocco-scollega", { onclick: async () => {
      if (await confirmBox("Scollegare questo telefono dal PC? Le chiavi e i dati su questo telefono si cancellano; le voci "
        + "non ancora partite andrebbero perse. Per ricollegarlo serve di nuovo il PC.", "Scollega")) {
        await P.scollega();
        D.resetAll();
        location.reload();
      }
    } }, "Non riesci a entrare? Scollega il telefono"));
  if (st.attesa > 0) msg.textContent = new P.Attendi(st.attesa).message;
  if (bFace) setTimeout(() => { if (!finito && document.visibilityState === "visible") bFace.click(); }, 300);
}

/** Copertura scura istantanea quando l'app va in sottofondo: l'anteprima nel selettore delle app non mostra dati. */
export function copri() {
  if (document.querySelector(".copri")) return;
  document.body.append(h("div.copri", { "aria-hidden": "true" },
    h("div.blocco-brand", {}, h("img", { src: "icons/logo.png", alt: "" }), h("span", {}, "Cashflow"))));
}
export function scopri() { document.querySelectorAll(".copri").forEach((x) => x.remove()); }

function recuperoSheet(rerender) {
  const s = sheet("PIN dimenticato");
  const parole = h("textarea.code", { rows: 4, placeholder: "le 24 parole, separate da spazi", autocapitalize: "off", autocorrect: "off", spellcheck: false });
  const p1 = campoPin("PIN nuovo"), p2 = campoPin("Ripeti il PIN nuovo");
  const msg = h("div.form-err");
  const b = h("button.btn.primary.wide", {}, "Sblocca e cambia il PIN");
  b.onclick = () => {
    if (p1.value !== p2.value) { msg.textContent = "I due PIN non sono uguali."; return; }
    busy(b, P.sbloccaConParole(parole.value, p1.value).then(() => { s.close(); toast("Sbloccata, PIN nuovo ✓", "ok"); rerender(); },
      (e) => { msg.textContent = e.message; }), "Controllo…");
  };
  fill(s.body,
    h("p.muted", {}, "Se le hai aggiunte su questo telefono, scrivi le 24 parole del codice di recupero e scegli un PIN nuovo. "
      + "Altrimenti: «Scollega» nelle Impostazioni e ricollega il telefono dal PC."),
    h("label.field", {}, h("span", {}, "24 parole"), parole), h("label.field", {}, h("span", {}, "PIN nuovo"), p1, p2), msg, b);
}

function pinSheet(st, rerender) {
  const s = sheet(st.pinValido ? "Cambia il PIN" : "PIN nuovo");
  const vecchio = campoPin("PIN attuale"), p1 = campoPin("PIN nuovo"), p2 = campoPin("Ripeti il PIN nuovo");
  const msg = h("div.form-err");
  const b = h("button.btn.primary.wide", {}, "Salva il PIN");
  b.onclick = () => {
    if (!P.pinValido(p1.value)) { msg.textContent = "Il PIN è di 4 cifre."; return; }
    if (p1.value !== p2.value) { msg.textContent = "I due PIN non sono uguali."; return; }
    const fai = st.pinValido ? P.cambiaPin(vecchio.value, p1.value) : P.nuovoPin(p1.value);
    busy(b, fai.then(() => { s.close(); toast("PIN cambiato ✓", "ok"); rerender(); }, (e) => { msg.textContent = e.message; }), "Salvo…");
  };
  if (!st.pinValido && st.bloccato) {
    fill(s.body, h("p", {}, "Prima sblocca con Face ID o con le 24 parole, poi scegli il PIN nuovo."),
      h("button.btn.wide", { onclick: () => { s.close(); sbloccoSheet(rerender); } }, "Sblocca"));
    return;
  }
  fill(s.body, st.pinValido ? h("label.field", {}, h("span", {}, "PIN attuale"), vecchio) : null,
    h("label.field", {}, h("span", {}, "PIN nuovo"), p1, p2), msg, b);
}

function paroleSheet(rerender) {
  const s = sheet("24 parole su questo telefono");
  const parole = h("textarea.code", { rows: 5, placeholder: "le 24 parole, separate da spazi", autocapitalize: "off", autocorrect: "off", spellcheck: false });
  const msg = h("div.form-err");
  const b = h("button.btn.primary.wide", {}, "Aggiungi");
  b.onclick = () => busy(b, P.aggiungiParole(parole.value).then(() => { s.close(); toast("24 parole aggiunte ✓", "ok"); rerender(); },
    (e) => { msg.textContent = e.message; }), "Controllo…");
  fill(s.body, h("p.muted", {}, "Le 24 parole stampate quando hai collegato il PC. Non si salvano: chiudono solo una copia della "
    + "chiave, per sbloccare dopo 10 PIN sbagliati."), parole, msg, b);
}

// ---------------------------------------------------------------- collegare dal PC
/** Pulsante «📷 …» che apre la fotocamera sotto di sé e legge i QR finché `accetta(testo)` non dice di sì.
 *  accetta: true = preso (fotocamera spenta), stringa = errore da mostrare (si continua a guardare), altro = ignora. */
function lettoreQr(testo, accetta, msg, fermo) {
  const video = h("video.qr-video", { playsinline: "", muted: "" });
  const b = h("button.btn.primary.wide", {}, testo);
  let flusso = null;
  const ferma = () => { if (flusso) flusso.getTracks().forEach((t) => t.stop()); flusso = null; video.remove(); };
  b.onclick = async () => {
    msg.textContent = "";
    if (flusso) return;
    try {
      await caricaJsQr();
      flusso = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
      b.after(video);
      video.srcObject = flusso;
      await video.play();
      const tela = document.createElement("canvas");
      const ctx = tela.getContext("2d", { willReadFrequently: true });
      const guarda = () => {
        if (!flusso || fermo()) return ferma();
        if (video.videoWidth) {
          tela.width = video.videoWidth;
          tela.height = video.videoHeight;
          ctx.drawImage(video, 0, 0);
          const r = window.jsQR(ctx.getImageData(0, 0, tela.width, tela.height).data, tela.width, tela.height);
          const esito = r ? accetta(r.data) : null;
          if (esito === true) { ferma(); return; }
          if (typeof esito === "string") msg.textContent = esito;
        }
        requestAnimationFrame(guarda);
      };
      guarda();
    } catch (e) {
      ferma();
      msg.textContent = e.name === "NotAllowedError" ? "Serve il permesso per la fotocamera: oppure scrivi il codice." : e.message;
    }
  };
  return { bottone: b, ferma };
}

function collegaSheet(rerender) { qrDalPcSheet({ rerender }); }

/** «Inquadra il QR dal PC» (prima schermata e Impostazioni): il QR di «Collega un telefono…» porta solo il codice
 *  dell'abbinamento (10 minuti, una volta sola). Poi nome del telefono, PIN e Face ID, 4 parole da confrontare sul
 *  PC: da lì il telefono lavora solo con il server (niente foglio Google). `collegato()` si chiama alla fine. */
export function qrDalPcSheet({ rerender = () => {}, collegato = () => {}, subito = false } = {}) {
  let fermo = false;
  const s = sheet("Collega dal PC", { onClose: () => { fermo = true; } });
  const codice = h("input.code1", { type: "text", placeholder: "XXXX-XXXX-XXXX", autocapitalize: "characters", autocorrect: "off", spellcheck: false });
  const msg = h("div.form-err");
  const ctx = { rerender, collegato, fermo: () => fermo };
  const avanti = () => {
    msg.textContent = "";
    let c;
    try { c = P.normalizzaCodice(codice.value); } catch (e) { msg.textContent = e.message; return; }
    lettore.ferma();
    passoNome(s, c, ctx);
  };
  const lettore = lettoreQr("📷 Inquadra il QR dal PC", (t) => {
    if (!t.startsWith("CFS1:")) return null;
    codice.value = t;
    avanti();
    return true;
  }, msg, () => fermo);
  fill(s.body,
    h("p", {}, "Sul PC apri Cashflow → Impostazioni → Collegamenti e sicurezza → «Collega un telefono…» e inquadra il QR."),
    lettore.bottone,
    h("details.help", {}, h("summary", {}, "La fotocamera non va? Scrivi il codice"),
      h("label.field", {}, h("span", {}, "Il codice che vedi sotto il QR"), codice),
      h("button.btn.wide", { onclick: avanti }, "Avanti")),
    msg);
  if (subito) lettore.bottone.click();
}

function passoNome(s, c, ctx) {
  const dev = h("input", { type: "text", value: D.settings.device || "iPhone", autocapitalize: "words" });
  const b = h("button.btn.primary.wide", {}, "Avanti");
  b.onclick = () => {
    D.saveSettings({ device: dev.value.trim() || "iPhone" });
    P.imposta({ on: true });
    passoPin(s, c, ctx);
  };
  fill(s.body,
    h("div.banner.green", {}, "QR letto ✓"),
    h("label.field", {}, h("span", {}, "Nome di questo telefono"), dev),
    h("p.small.muted", {}, "Serve solo a riconoscere da dove arrivano le voci: lo cambi quando vuoi in Impostazioni."),
    b);
}

function passoPin(s, c, ctx) {
  const p1 = campoPin("PIN"), p2 = campoPin("Ripeti il PIN");
  const msg = h("div.form-err");
  const conFace = h("input", { type: "checkbox", checked: true });
  const b = h("button.btn.primary.wide", {}, "Collega");
  b.onclick = () => {
    if (!P.pinValido(p1.value)) { msg.textContent = "Il PIN è di 4 cifre."; return; }
    if (p1.value !== p2.value) { msg.textContent = "I due PIN non sono uguali."; return; }
    busy(b, (async () => {
      let r;
      try {
        r = await P.proponi({ codice: c, persona: persona(), pin: p1.value, faceId: conFace.checked, nome: nome() });
      } catch (e) { msg.textContent = e.message; return; }
      passoParole(s, r, ctx);
    })(), "Preparo le chiavi…");
  };
  P.faceIdPossibile().then((si) => { if (!si) { conFace.checked = false; conFace.disabled = true; } });
  fill(s.body,
    h("p", {}, "Scegli un PIN di 4 cifre: serve a sbloccare l'app quando Face ID non c'è. Non si salva da nessuna parte."),
    h("label.field", {}, h("span", {}, "PIN"), p1, p2),
    h("label.check", {}, conFace, " Sblocca anche con Face ID"),
    msg, b);
}

function passoParole(s, r, { rerender, collegato, fermo }) {
  const stato = h("p.muted.center", {}, "Aspetto la conferma dal PC…");
  fill(s.body,
    h("p", {}, "Sul PC devono comparire queste 4 parole. Se sono uguali, conferma sul PC."),
    h("div.parole", {}, r.parole.map((p) => h("span", {}, p))),
    r.avviso ? h("div.banner.amber", {}, r.avviso) : null,
    stato,
    h("p.small.muted", {}, "Se le parole sono diverse, sul PC tocca «No» e chiudi qui: qualcosa non va."));
  P.attendiConferma({ fermo }).then(async () => {
    // da qui il telefono lavora solo con il server: prima un ultimo giro con il foglio, se c'era, poi le voci che
    // non ci sono arrivate ripartono dal server
    if (!D.serverMode() && D.isLinked() && D.unsentCount()) await D.sync().catch(() => {});
    await D.passaAlServer((op) => P.accoda(op, nome()));
    fill(s.body, h("div.banner.green", {}, "Telefono collegato ✓"),
      h("p", {}, "Da adesso le voci vanno al PC attraverso il server, cifrate, e il PC le scrive negli Excel. "
        + "I dati arrivano dal PC nello stesso modo: niente foglio Google."),
      h("button.btn.primary.wide", { onclick: () => s.close() }, "Fatto"));
    collegato();
    D.sync();
    rerender();
    document.dispatchEvent(new Event("cf-solo-server"));   // app.js: blocco, copertura e niente dati prima dello sblocco
  }, (e) => {
    if (fermo()) return;
    fill(stato, "⚠ " + e.message);
  });
}

let _jsqr = null;
function caricaJsQr() {
  if (window.jsQR) return Promise.resolve();
  if (!_jsqr) {
    _jsqr = new Promise((ok, ko) => {
      const sc = document.createElement("script");
      sc.src = "js/vendor/jsQR.js";
      sc.onload = ok;
      sc.onerror = () => { _jsqr = null; ko(new Error("Lettore del QR non disponibile: scrivi il codice.")); };
      document.head.append(sc);
    });
  }
  return _jsqr;
}

// ---------------------------------------------------------------- avvio dell'app
/** All'apertura: con la prova accesa e il telefono collegato, chiede lo sblocco (come il PIN sul PC). */
let avviata = false;
export async function avvio(quandoCambia) {
  if (avviata) return;
  avviata = true;
  P.quandoCambia(quandoCambia);
  P.collegaBloccoAutomatico();
  D.whenQueued.add((op) => { P.accoda(op, nome()).catch(() => {}); });
  const st = await P.stato();
  if (st.acceso && st.collegato && st.bloccato && !document.querySelector(".lock")) sbloccoSheet();
}
