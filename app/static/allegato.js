'use strict';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const stato = { titoli: [], imp: {}, manuale: {} };  // manuale: id -> true/false scelto a mano
// tutte le voci dell'Allegato F, nell'ordine del modulo; una voce senza titoli non compare nel documento
const CATEGORIE = ['Diploma vecchio ordinamento', 'Diploma', 'Insegnamento', 'Servizio banda militare', 'Contratto', 'Concerto',
  'Concorso', 'Banda militare', 'Complesso bandistico', 'Idoneità banda militare', 'Pubblicazione', 'Incisione CD/DVD', 'Composizione'];
// testo fisso del modulo, non modificabile
const RIFERIMENTO_BANDO = '(articolo 13, comma 4 del bando di concorso)';
const ALTRE_VOCI = CATEGORIE.slice(7);
const MESI = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];

const PRESET = {
  'Come l\'Allegato F originale': { cat: CATEGORIE, x: { nopremio: true } },
  'Tutti': { cat: CATEGORIE, x: {} },
  'Con attestazione o certificato': { cat: CATEGORIE, x: { progsala: true, senzadoc: true, senzaattest: true, nopremio: true } },
  'Senza programmi di sala': { cat: CATEGORIE, x: { progsala: true, nopremio: true } },
  'Solo contratti': { cat: ['Diploma vecchio ordinamento', 'Diploma', 'Contratto'], x: {} },
  'Solo concorsi': { cat: ['Diploma vecchio ordinamento', 'Diploma', 'Concorso'], x: { nopremio: true } },
  'Solo titoli completi': { cat: CATEGORIE, x: { critici: true, nopremio: true } },
};

async function api(url, opzioni = {}) {
  const r = await fetch(url, opzioni);
  if (!r.ok) {
    let msg = `Errore ${r.status}`;
    try { msg = (await r.json()).errore || msg; } catch { /* corpo non JSON */ }
    throw new Error(msg);
  }
  return r;
}

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('visibile');
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.remove('visibile'), 5000);
}

// ------------------------------------------------------------ date
// Forme ammesse dal campo "Data / Periodo" (regola in server.py): GG/MM/AAAA, MM/AAAA, AAAA, a.a. AAAA/AAAA,
// unite da " - " (periodo) o ", " (date sparse). Ogni pezzo ha un inizio, una fine e un testo per esteso.
const RE_DATE = /a\.a\. ((?:19|20)\d{2})\/((?:19|20)\d{2})|(\d{1,2})\/(\d{1,2})\/((?:19|20)\d{2})|(?<![\d\/])(\d{1,2})\/((?:19|20)\d{2})(?![\d\/])|(?<![\d\/.])((?:19|20)\d{2})(?![\d\/])/g;
function periodi(testo) {
  return [...String(testo || '').matchAll(RE_DATE)].map(m => {
    if (m[1]) return { tipo: 'aa', inizio: new Date(+m[1], 8, 1), fine: new Date(+m[2], 7, 31), testo: `anno accademico ${m[1]}/${m[2]}` };
    if (m[3]) { const d = new Date(+m[5], +m[4] - 1, +m[3]); return { tipo: 'giorno', inizio: d, fine: d, testo: `${+m[3]} ${MESI[+m[4] - 1]} ${m[5]}` }; }
    if (m[6]) return { tipo: 'mese', inizio: new Date(+m[7], +m[6] - 1, 1), fine: new Date(+m[7], +m[6], 0), testo: `${MESI[+m[6] - 1]} ${m[7]}` };
    return { tipo: 'anno', inizio: new Date(+m[8], 0, 1), fine: new Date(+m[8], 11, 31), testo: m[8] };
  });
}
const date = testo => periodi(testo).map(p => p.inizio);
const dataLunga = testo => String(testo || '').replace(RE_DATE, x => periodi(x)[0].testo);
const ultimaData = t => periodi(t.data).at(-1)?.fine || null;

// ------------------------------------------------------------ selezione
function filtri() {
  return {
    cat: new Set($$('[data-cat]').filter(c => c.checked).map(c => c.dataset.cat)),
    progsala: $('#x-progsala').checked, senzadoc: $('#x-senzadoc').checked,
    senzaattest: $('#x-senzaattest').checked, critici: $('#x-critici').checked,
    nopremio: $('#x-nopremio').checked, masterclass: $('#x-masterclass').checked, corsi: $('#x-corsi').checked, entro: $('#x-entro').value ? new Date($('#x-entro').value + 'T23:59') : null,
  };
}

// motivo per cui i filtri escludono un titolo (null = incluso)
function motivoEsclusione(t, f) {
  if (t.tipo === 'Masterclass') { if (!f.masterclass) return 'masterclass non incluse'; }
  else if (t.tipo === 'Corso') { if (!f.corsi) return 'corsi non inclusi'; }
  else if (!f.cat.has(t.tipo)) return 'categoria esclusa';
  if (f.progsala && t.programma_sala) return 'programma di sala';
  if (f.senzadoc && !t.documento_presente) return 'senza documento';
  if (f.senzaattest && t.tipo === 'Concerto' && !t.attestazione) return 'senza firmatario';
  if (f.critici && t.mancanti.length) return 'con criticità';
  if (f.nopremio && t.tipo === 'Concorso' && !/premio|classificat/i.test(t.esito)) return 'senza premio';
  if (f.entro) {
    const d = ultimaData(t);
    if (!d) return 'data non leggibile';
    if (d > f.entro) return 'dopo la data limite';
  }
  return null;
}

function inclusi() {
  const f = filtri();
  return stato.titoli.filter(t => stato.manuale[t.id] ?? !motivoEsclusione(t, f));
}

// ------------------------------------------------------------ testo dell'allegato
const V = s => `<span class="v">${esc(s)}</span>`;                 // valore compilato (sottolineato)
const VUOTO = n => `<span class="vuoto">${'_'.repeat(n)}</span>`;
const parti = titolo => String(titolo || '').split(' - ').map(s => s.trim());
const programma = t => (t.programma || '').split('\n').map(s => s.trim()).filter(Boolean).join('; ');
const luoghi = t => (t.luogo || '').replace(/\s+\/\s+/g, '; ');

function specifiche(t, ruolo) {
  const s = [ruolo];
  if (t.n_concerti) s.push(`n. concerti: ${t.n_concerti}`);
  let testo = s.filter(Boolean).join('; ');
  if (t.direttore) testo += `; ${t.direttore.includes(',') ? 'direttori' : 'direttore'}: ${t.direttore}`;
  const p = programma(t);
  if (p) testo += `. Programma: ${p}`;
  return testo;
}

function denominazioneConcerto(t) {
  const tit = t.titolo || '';
  const par = tit.match(/\(([^)]+)\)\s*$/);
  if (par) return par[1];
  const p = parti(tit);
  if (p.length >= 3) return p.slice(2).join(' - ');
  return p[0] || 'Concerto';
}

function attestazione(t) {
  if (!t.attestazione || t.programma_sala) return `${VUOTO(28)} in data ${VUOTO(17)}`;
  const m = t.attestazione.match(/^(.*?),?\s*(\d{1,2}\/\d{1,2}\/\d{4}(?:\s*e\s*\d{1,2}\/\d{1,2}\/\d{4})*)\s*$/);
  return m ? `${V(m[1].replace(/,\s*$/, ''))} in data ${V(m[2])}` : `${V(t.attestazione)} in data ${VUOTO(17)}`;
}

function bloccoDiploma(t) {
  const liv = /\bII\s+Livello/i.test(t.titolo) ? '2°' : /\bI\s+Livello/i.test(t.titolo) ? '1°' : '';
  const strumento = parti(t.titolo)[1] || stato.imp.strumento;
  return `<li>diploma conservatorio${liv ? ` di ${liv} livello` : ''} conseguito presso l'istituto ${V(t.ente)}, il ${V(t.data)}, con il voto di ${V(t.esito || '')}, nel seguente strumento ${V(strumento)};</li>`;
}

function bloccoDiplomaVO(t) {
  const strumento = parti(t.titolo)[1] || stato.imp.strumento;
  return `<li>diploma conservatorio (vecchio ordinamento), conseguito presso l’istituto ${V(t.ente)}, il ${V(t.data)}, con il voto di ${V(t.esito || '')}, nel seguente strumento ${V(strumento)};</li>`;
}

function bloccoInsegnamento(t) {
  return `<li>insegnamento presso ${V(t.ente)}, ${V(dataLunga(t.data))}, della seguente materia ${V(t.titolo)}.</li>`;
}

function bloccoContratto(t) {
  const [den, ...resto] = parti(t.titolo);
  const p = periodi(t.data);
  const durata = !p.length ? V(t.data)
    : p.length === 1 && p[0].tipo !== 'giorno' ? V(p[0].testo)
    : `dal ${V(p[0].testo)} al ${V(p.at(-1).testo)}`;
  return `<li>Denominazione contratto ${V(den)};<br>
    istituzione con la quale il contratto è stato stipulato ${V(t.ente)};<br>
    durata del contratto ${durata};<br>
    strumento ed eventuali specifiche ${V(specifiche(t, resto.join(' - ')))};</li>`;
}

function bloccoConcerto(t) {
  const strumento = stato.imp.strumento || '';
  const form = t.formazione ? `${t.formazione} – ${strumento}` : strumento;
  const dl = [dataLunga(t.data), luoghi(t)].filter(Boolean).join(' – ');
  return `<li>Denominazione concerto ${V(denominazioneConcerto(t))};<br>
    istituzione concertistica musicale ${V(t.ente)};<br>
    data e luogo di esecuzione ${V(dl)};<br>
    tipo di formazione cameristica con specifica dello strumento utilizzato ${V(specifiche(t, form))};<br>
    attestazione di partecipazione rilasciata da (Pres./D.A.) ${attestazione(t)};</li>`;
}

function bloccoConcorso(t) {
  const esito = t.esito || '';
  const punteggio = (esito.match(/\d+\s*\/\s*100/) || [''])[0];
  const posto = esito.replace(punteggio, '').replace(/[,;\s]+$/, '').trim();
  return `<li class="trattino">vincita concorso<br>
    ${V(`${t.ente} (${t.data})`)};<br>
    categoria (solista, da camera, ecc) ${t.categoria ? V(t.categoria) : VUOTO(18)}, classificatosi al posto ${posto ? V(posto) : VUOTO(8)} con il punteggio di ${punteggio ? V(punteggio) : VUOTO(6)};<br>
    commissione esaminatrice ${t.commissione ? V(t.commissione) : VUOTO(50)};<br>
    per lo strumento ${V(stato.imp.strumento || '')};</li>`;
}

function bloccoMasterclass(t) {
  const [nome, ...docente] = parti(t.titolo);
  const luogo = luoghi(t);
  return `<li>partecipazione a ${V(nome)}${docente.length ? ` con il M° ${V(docente.join(' - '))}` : ''};<br>
    ente organizzatore ${t.ente ? V(t.ente) : VUOTO(40)}${luogo ? `, ${V(luogo)}` : ''};<br>
    data ${t.data ? V(dataLunga(t.data)) : VUOTO(30)};</li>`;
}

function bloccoCorso(t) {
  const luogo = luoghi(t);
  return `<li>${V(t.titolo)};<br>
    ente ${t.ente ? V(t.ente) : VUOTO(40)}${luogo ? `, ${V(luogo)}` : ''};<br>
    data ${t.data ? V(dataLunga(t.data)) : VUOTO(30)};</li>`;
}

const strumento = () => stato.imp.strumento || '';
const opp = (v, n) => v ? V(v) : VUOTO(n);
function dalAl(t) {
  const p = periodi(t.data);
  if (!p.length) return `dal ${opp(t.data, 26)} al ${VUOTO(29)}`;
  return `dal ${V(p[0].testo)} al ${p.length > 1 ? V(p.at(-1).testo) : VUOTO(29)}`;
}
// "3°; 87,50/100" -> posizione e punteggio; senza ";" si cerca un punteggio del tipo NN/100
function graduatoria(esito) {
  const e = String(esito || '');
  if (e.includes(';')) { const [pos, ...pun] = e.split(';'); return [pos.trim(), pun.join(';').trim()]; }
  const pun = (e.match(/\d+(?:[.,]\d+)?\s*\/\s*100/) || [''])[0];
  return [e.replace(pun, '').replace(/[,;\s]+$/, '').trim(), pun];
}
const intestazione = t => [t.titolo, t.ente, t.data].filter(Boolean).join(' – ');

function bloccoServizio(t) {
  const dove = [t.titolo, t.ente].filter(Boolean).join(' – ');
  return `<li>Aver prestato servizio senza demeriti nella specializzazione musicante${dove ? ` (${V(dove)})` : ''} ${dalAl(t)};</li>`;
}
function bloccoBanda(t, idoneita) {
  const [pos, pun] = graduatoria(t.esito);
  return `<li>${idoneita ? 'idoneità concorso nelle' : 'far parte delle'} bande musicali di Forza Armata e di altri Corpi di Polizia<br>
    intestazione concorso ${V(intestazione(t))};<br>posizione in graduatoria ${opp(pos, 9)} con il punteggio di ${opp(pun, 8)};<br>per lo strumento ${V(strumento())};</li>`;
}
function bloccoComplesso(t) {
  const p = periodi(t.data);
  return `<li>far parte di altri complessi bandistici militari o complessi bandistici civili<br>
    intestazione concorso ${V([t.titolo, t.ente].filter(Boolean).join(' – '))};<br>dal ${p.length ? V(p[0].testo) : opp(t.data, 10)} per lo strumento ${V(strumento())};</li>`;
}
const anno = t => (String(t.data || '').match(/(?:19|20)\d{2}/) || [t.data])[0];
function bloccoPubblicazione(t) {
  return `<li>pubblicazioni<br>genere ${opp(t.categoria, 38)} titolo ${V(t.titolo)}<br>casa editrice ${opp(t.ente, 31)}, anno ${opp(anno(t), 14)}, per lo strumento ${V(t.formazione || strumento())};</li>`;
}
function bloccoIncisione(t) {
  return `<li>incisioni su CD e DVD<br>titolo ${V(t.titolo)}<br>casa editrice ${opp(t.ente, 31)}, anno ${opp(anno(t), 14)}, per lo strumento ${V(strumento())};<br>tipo di formazione strumentale ${opp(t.formazione, 47)};</li>`;
}
function bloccoComposizione(t) {
  return `<li>composizioni<br>genere ${opp(t.categoria, 66)}<br>titolo ${V(t.titolo)}<br>casa editrice ${opp(t.ente, 31)}, anno ${opp(anno(t), 14)}<br>per lo strumento ${V(t.formazione || strumento())};</li>`;
}
const BLOCCHI_ALTRI = {
  'Banda militare': t => bloccoBanda(t, false), 'Complesso bandistico': bloccoComplesso,
  'Idoneità banda militare': t => bloccoBanda(t, true), 'Pubblicazione': bloccoPubblicazione,
  'Incisione CD/DVD': bloccoIncisione, 'Composizione': bloccoComposizione,
};

// masterclass e corsi (sezione Studio) tra i professionali, se scelti nelle impostazioni, all'inizio o alla fine
// della sezione c) come scelto per ciascun tipo, nell'ordine del registro
const BLOCCHI_STUDIO = { Masterclass: t => bloccoMasterclass(t), Corso: t => bloccoCorso(t) };
const POSIZIONE_STUDIO = { Masterclass: 'masterclass', Corso: 'corsi' };
const studio = (sel, dove) => sel.filter(t => t.tipo in BLOCCHI_STUDIO && $(`#pos-${POSIZIONE_STUDIO[t.tipo]}`).value === dove)
  .map(t => BLOCCHI_STUDIO[t.tipo](t));

const BLOCCHI_PRO = { Contratto: t => bloccoContratto(t), Concerto: t => bloccoConcerto(t), Concorso: t => bloccoConcorso(t) };

function documento() {
  // stesso ordine del registro (colonna "ordine" scelta nell'elenco), come arriva da /api/titoli
  const sel = inclusi();
  const per = tipo => sel.filter(t => t.tipo === tipo);
  const imp = stato.imp;
  const diplomi = per('Diploma');
  const didattici = per('Insegnamento');
  const campo = (v, n) => v ? V(v) : VUOTO(n);
  // una sezione senza titoli non compare (tranne b, che resta con "nessuno")
  const sezioni = [
    ['a) Titoli accademici:', [...per('Diploma vecchio ordinamento').map(bloccoDiplomaVO), ...diplomi.map(bloccoDiploma)]],
    ['b) Titoli didattici:', didattici.length ? didattici.map(bloccoInsegnamento) : ['<li>nessuno.</li>']],
    ['c) Titoli professionali:', [
      ...studio(sel, 'inizio'),
      ...per('Servizio banda militare').map(bloccoServizio),
      ...sel.filter(t => t.tipo in BLOCCHI_PRO).map(t => BLOCCHI_PRO[t.tipo](t)),
      ...ALTRE_VOCI.flatMap(tipo => per(tipo).map(BLOCCHI_ALTRI[tipo])),
      ...studio(sel, 'fine'),
    ]],
  ].filter(([, voci]) => voci.length);
  const titoletto = nome => `<p class="sezione">${nome}</p>`;
  const elenco = (voci, classe = '') => `<ul class="trattini${classe}">\n    ${voci.join('\n    ')}\n  </ul>`;
  // l'ultima voce e la firma stanno sempre sulla stessa pagina, così la firma non resta mai da sola
  const [ultimoNome, ultimeVoci] = sezioni.pop();
  const prima = ultimeVoci.slice(0, -1);

  return `
  <p class="destra">Allegato F</p>
  <p class="titolo">DICHIARAZIONI SOSTITUTIVE DI CERTIFICAZIONE E DI ATTO DI NOTORIETA’</p>
  <p class="centro">Articoli 46 e 47 del D.P.R. 28.12.2000, n. 445<br>${RIFERIMENTO_BANDO}</p>
  <p class="piccolo">(La presente dichiarazione deve contenere puntuali indicazioni che permettano all’Amministrazione di effettuare i prescritti controlli).</p>
  <p>Il/La sottoscritto/a ${campo(imp.nome, 65)},<br>
  nato/a a ${campo(imp.luogo_nascita, 45)} (prov.${campo(imp.provincia, 5)}) il ${campo(imp.data_nascita, 15)},<br>
  ai sensi degli artt. 46 e 47 del D.P.R. 28.12.2000, n.445 e successive modifiche e integrazioni, consapevole del fatto che, in caso di dichiarazioni mendaci, falsità in atti o relativo uso, verranno applicate nei suoi riguardi le sanzioni previste dal codice penale, come disposto dall’art. 76 del citato D.P.R.</p>
  <p class="titolo">DICHIARA</p>
  <p>di essere in possesso dei seguenti titoli di merito conseguiti alla data di scadenza del termine ultimo per la presentazione delle domande di partecipazione al concorso e validi agli effetti della valutazione di merito:</p>

  ${sezioni.map(([nome, voci]) => titoletto(nome) + elenco(voci)).join('\n  ')}
  ${prima.length ? titoletto(ultimoNome) + elenco(prima, ' continua') : ''}

  <div class="insieme">
  ${prima.length ? '' : titoletto(ultimoNome)}
  ${elenco(ultimeVoci.slice(-1))}
  <div class="firma">
    <p>${campo(imp.luogo_firma, 21)}, ${VUOTO(16)}<br><span class="didascalia">(luogo) &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; (data)</span></p>
    <p class="destra">${VUOTO(46)}<br><span class="didascalia">(Firma leggibile del dichiarante)</span></p>
  </div>
  </div>`;
}

const DOC_CSS = `
.doc { font-family: "Times New Roman", "Liberation Serif", serif; font-size: 11.5pt; line-height: 1.45; color: #000; }
.doc p { margin: 0 0 8pt; text-align: justify; }
.doc .destra { text-align: right; }
.doc .centro { text-align: center; }
.doc .titolo { text-align: center; font-weight: bold; margin-top: 10pt; }
.doc .piccolo { font-size: 10.5pt; }
.doc .sezione { margin: 12pt 0 4pt; }
.doc ul.trattini { list-style: none; padding-left: 22pt; margin: 0 0 6pt; }
.doc ul.trattini > li { position: relative; margin-bottom: 7pt; text-align: justify; break-inside: avoid; }
.doc ul.trattini > li::before { content: "–"; position: absolute; left: -14pt; }
.doc .v { text-decoration: underline; }
.doc .vuoto { letter-spacing: -0.5pt; }
.doc .firma { margin-top: 28pt; display: flex; justify-content: space-between; align-items: flex-end; break-inside: avoid; }
.doc .insieme { break-inside: avoid; }
.doc ul.trattini.continua { margin-bottom: 0; }
.doc .firma p { margin: 0; }
.doc .didascalia { font-size: 10pt; }
`;

function htmlCompleto() {
  return `<!DOCTYPE html><html lang="it"><head><meta charset="utf-8"><title>Allegato F</title>
<style>@page { size: A4; margin: 18mm 20mm 20mm; } body { margin: 0; } ${DOC_CSS}</style></head>
<body><div class="doc">${documento()}</div></body></html>`;
}

// ------------------------------------------------------------ interfaccia
function disegnaLista() {
  const f = filtri();
  const gruppi = { 'Diploma vecchio ordinamento': 'Diplomi vecchio ordinamento', Diploma: 'Diplomi', Insegnamento: 'Didattici',
    'Servizio banda militare': 'Servizio in banda militare', Contratto: 'Contratti', Concerto: 'Concerti', Concorso: 'Concorsi',
    'Banda militare': 'Bande di Forza Armata / Polizia', 'Complesso bandistico': 'Altri complessi bandistici',
    'Idoneità banda militare': 'Idoneità bande militari', Pubblicazione: 'Pubblicazioni', 'Incisione CD/DVD': 'Incisioni CD/DVD',
    Composizione: 'Composizioni', Masterclass: 'Masterclass', Corso: 'Corsi' };
  let html = '', n = 0;
  for (const [tipo, nome] of Object.entries(gruppi)) {
    const righe = stato.titoli.filter(t => t.tipo === tipo);
    if (!righe.length) continue;
    html += `<div class="gruppo">${nome}</div>`;
    for (const t of righe) {
      const motivo = motivoEsclusione(t, f);
      const man = stato.manuale[t.id];
      const incl = man ?? !motivo;
      if (incl) n++;
      html += `<label class="${man !== undefined ? 'manuale' : ''}" title="${esc(t.titolo)}">
        <input type="checkbox" data-id="${t.id}" ${incl ? 'checked' : ''}>
        <span><b>${t.id}</b> ${esc(denominazioneBreve(t))} <span class="motivo">${esc(t.data.length > 24 ? date(t.data).length + ' date' : t.data)}${motivo ? ' · ' + motivo : ''}${man !== undefined ? ' · scelto a mano' : ''}</span></span>
      </label>`;
    }
  }
  $('#lista').innerHTML = html;
  $('#conteggio').textContent = `(${n} inclusi)`;
  $$('#lista input').forEach(c => c.onchange = () => {
    const t = stato.titoli.find(x => x.id === c.dataset.id);
    const automatico = !motivoEsclusione(t, filtri());
    if (c.checked === automatico) delete stato.manuale[t.id]; else stato.manuale[t.id] = c.checked;
    aggiorna();
  });
}

function denominazioneBreve(t) {
  if (t.tipo === 'Concorso') return t.ente;
  if (t.tipo === 'Concerto') return `${denominazioneConcerto(t)} · ${t.ente}`;
  return `${parti(t.titolo)[0]} · ${t.ente}`;
}

// l'anteprima mostra un foglio per pagina: ogni foglio è una finestra sulla colonna corrispondente
function impagina(html) {
  const contenitore = $('#foglio');
  const foglio = i => `<div class="foglio"><div class="finestra"><div class="colonne doc" style="transform: translateX(-${i * 210}mm)">${html}</div></div></div>`;
  contenitore.innerHTML = foglio(0);
  const colonne = contenitore.querySelector('.colonne');
  const passo = colonne.offsetWidth * 210 / 170; // colonna + spazio tra colonne
  const pagine = Math.max(1, Math.round((colonne.scrollWidth + passo - colonne.offsetWidth) / passo));
  contenitore.innerHTML = Array.from({ length: pagine }, (_, i) => foglio(i)).join('');
}

function aggiorna() {
  disegnaLista();
  impagina(documento());
}

function applicaPreset(nome) {
  const p = PRESET[nome];
  $$('[data-cat]').forEach(c => c.checked = p.cat.includes(c.dataset.cat));
  for (const k of ['progsala', 'senzadoc', 'senzaattest', 'critici', 'nopremio']) $(`#x-${k}`).checked = !!p.x[k];
  stato.manuale = {};
  $$('#preset button').forEach(b => b.classList.toggle('attivo', b.textContent === nome));
  aggiorna();
}

function disegnaImpostazioni(imp) {
  $('#impostazioni').innerHTML = Object.entries(imp).map(([k, { etichetta, valore }]) =>
    `<label>${esc(etichetta)}<input data-imp="${k}" value="${esc(valore)}"></label>`).join('');
  stato.imp = Object.fromEntries(Object.entries(imp).map(([k, v]) => [k, v.valore]));
  $$('[data-imp]').forEach(i => i.oninput = () => { stato.imp[i.dataset.imp] = i.value; aggiorna(); });
}

async function salvaImpostazioni() {
  const r = await api('/api/impostazioni', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(stato.imp) });
  disegnaImpostazioni(await r.json());
  toast('Dati del dichiarante salvati.');
}

async function scaricaPdf() {
  const btn = $('#btn-pdf');
  btn.disabled = true;
  btn.textContent = 'Creo il PDF…';
  try {
    const r = await api('/api/allegato-f.pdf', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ html: htmlCompleto() }) });
    const blob = await r.blob();
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: 'Allegato F.pdf' });
    a.click();
    URL.revokeObjectURL(a.href);
    toast(`PDF creato e salvato anche in ${decodeURIComponent(r.headers.get('X-Salvato-In') || '_Fascicolo')}`);
  } catch (e) {
    toast(e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Scarica PDF';
  }
}

async function avvio() {
  document.head.insertAdjacentHTML('beforeend', `<style>${DOC_CSS}</style>`);
  const [titoli, imp] = await Promise.all([api('/api/titoli').then(r => r.json()), api('/api/impostazioni').then(r => r.json())]);
  stato.titoli = titoli.filter(t => CATEGORIE.includes(t.tipo) || t.tipo === 'Masterclass' || t.tipo === 'Corso');
  disegnaImpostazioni(imp);
  $('#preset').innerHTML = Object.keys(PRESET).map(n => `<button type="button">${esc(n)}</button>`).join('');
  $$('#preset button').forEach(b => b.onclick = () => applicaPreset(b.textContent));
  $$('aside .opzioni input, #x-entro').forEach(i => i.addEventListener('change', () => {
    $$('#preset button').forEach(b => b.classList.remove('attivo'));
    aggiorna();
  }));
  for (const k of ['masterclass', 'corsi']) {  // impostazioni salvate nel browser, indipendenti dai preset
    $(`#x-${k}`).checked = localStorage.getItem(`allegato-${k}`) === '1';
    $(`#x-${k}`).addEventListener('change', e => { localStorage.setItem(`allegato-${k}`, e.target.checked ? '1' : '0'); aggiorna(); });
    $(`#pos-${k}`).value = localStorage.getItem(`allegato-pos-${k}`) === 'inizio' ? 'inizio' : 'fine';
    $(`#pos-${k}`).addEventListener('change', e => { localStorage.setItem(`allegato-pos-${k}`, e.target.value); aggiorna(); });
  }
  $('#btn-salva-imp').onclick = () => salvaImpostazioni().catch(e => toast(e.message));
  $('#btn-pdf').onclick = scaricaPdf;
  applicaPreset('Come l\'Allegato F originale');
}

avvio().catch(e => document.body.insertAdjacentHTML('afterbegin', `<p class="errore">Errore: ${esc(e.message)}. Il server è avviato?</p>`));
