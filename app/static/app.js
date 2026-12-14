'use strict';

const $ = (s, el = document) => el.querySelector(s);
const stato = { config: null, titoli: [], corrente: null, nuovi: [], parti: [], filtroMancanti: null };
const ETICHETTE = { formato_data: 'data da correggere', documento: 'documento', pagina: 'pagina', attestazione: 'firmatario attestazione', n_concerti: 'n. concerti' };

async function api(url, opzioni = {}) {
  const r = await fetch(url, opzioni);
  const dati = r.headers.get('Content-Type')?.includes('json') ? await r.json() : null;
  if (!r.ok) throw new Error(dati?.errore || `Errore ${r.status}`);
  return dati;
}

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('visibile');
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.remove('visibile'), 3500);
}

function etichetta(campo) {
  if (ETICHETTE[campo]) return ETICHETTE[campo];
  const c = stato.config.campi.find(([k]) => k === campo);
  return c ? c[1].replace(/\s*\(.*\)$/, '').toLowerCase() : campo;
}

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ------------------------------------------------------------ lista
async function carica() {
  stato.titoli = await api('/api/titoli');
  disegnaRiepilogo();
  disegnaTabella();
}

function disegnaRiepilogo() {
  const t = stato.titoli;
  const critici = t.filter(x => x.mancanti.length).length;
  const senzaDoc = t.filter(x => !x.documento_presente).length;
  const tessere = [
    ['Titoli', t.length, '', null],
    ['Completi', t.length - critici, 'ok', null],
    ['Con criticità', critici, critici ? 'allarme' : 'ok', 'tutti'],
    ['Documenti mancanti', senzaDoc, !senzaDoc ? 'ok' : stato.config.documento_critico ? 'allarme' : '', 'documento'],
  ];
  // conteggio per campo mancante
  const perCampo = {};
  t.forEach(x => x.mancanti.forEach(m => { if (m !== 'documento') perCampo[m] = (perCampo[m] || 0) + 1; }));
  Object.entries(perCampo).sort((a, b) => b[1] - a[1])
    .forEach(([campo, n]) => tessere.push([campo === 'formato_data' ? 'Date da correggere' : `Senza ${etichetta(campo)}`, n, 'allarme', campo]));

  $('#riepilogo').innerHTML = tessere.map(([nome, n, cls, filtro]) =>
    `<div class="tessera ${cls} ${filtro ? 'cliccabile' : ''}" data-filtro="${filtro || ''}"><b>${n}</b><span>${esc(nome)}</span></div>`).join('');
  $('#riepilogo').querySelectorAll('.cliccabile').forEach(el => el.onclick = () => {
    const f = el.dataset.filtro;
    stato.filtroMancanti = f === 'tutti' ? null : f;
    $('#f-critici').checked = true;
    disegnaTabella();
  });
}

function filtrati() {
  const q = $('#f-cerca').value.trim().toLowerCase();
  const sez = $('#f-sezione').value, tipo = $('#f-tipo').value, soloCritici = $('#f-critici').checked;
  return stato.titoli.filter(x =>
    (!sez || x.sezione === sez) &&
    (!tipo || x.tipo === tipo) &&
    (!soloCritici || (stato.filtroMancanti === 'documento' ? !x.documento_presente
      : x.mancanti.length && (!stato.filtroMancanti || x.mancanti.includes(stato.filtroMancanti)))) &&
    (!q || [x.id, x.titolo, x.ente, x.luogo, x.data, x.direttore, x.programma].join(' ').toLowerCase().includes(q)));
}

function disegnaTabella() {
  const righe = filtrati();
  let sezione = null, html = '';
  for (const x of righe) {
    if (x.sezione !== sezione) {
      sezione = x.sezione;
      html += `<tr class="sezione"><td colspan="9">Titoli ${sezione === 'Studio' ? 'di studio' : sezione === 'Professionale' ? 'professionali' : 'didattici'}</td></tr>`;
    }
    const doc = x.documento_presente
      ? `<a class="doc-ok" href="/api/titoli/${x.id}/documento" target="_blank" title="${esc(x.file)}" onclick="event.stopPropagation()">PDF</a>${x.n_parti > 1 ? ` <span class="n-parti" title="Unione di ${x.n_parti} documenti">×${x.n_parti}</span>` : ''}${x.programma_sala ? ' <span class="prog-sala" title="Programma di sala, senza attestazione">prog.</span>' : ''}`
      : '<span class="doc-no">manca</span>';
    const crit = x.mancanti.length
      ? x.mancanti.map(m => `<span class="etichetta">${esc(etichetta(m))}</span>`).join('')
      : '<span class="completo">completo</span>';
    html += `<tr data-id="${x.id}" data-sezione="${esc(x.sezione)}" class="${x.mancanti.length ? 'critico' : ''}">
      <td class="maniglia" title="Trascina per spostare">⠿</td><td class="id">${x.id}</td><td>${esc(x.tipo)}</td><td>${esc(x.titolo)}</td><td>${esc(x.ente)}</td>
      <td class="data">${esc(x.data.length > 40 ? x.data.slice(0, 38) + '…' : x.data)}</td>
      <td>${esc(x.pagina)}</td><td>${doc}</td><td>${crit}</td></tr>`;
  }
  $('#tabella tbody').innerHTML = html || '<tr><td colspan="9">Nessun titolo con questi filtri.</td></tr>';
  $('#tabella tbody').querySelectorAll('tr[data-id]').forEach(tr =>
    tr.onclick = () => apri(stato.titoli.find(x => x.id === tr.dataset.id)));
  attivaTrascinamento();
}

// ------------------------------------------------------------ riordino
// Si trascina dalla maniglia ⠿, dentro la stessa sezione. L'ordine salvato vale per elenco, fascicolo e CSV.
function attivaTrascinamento() {
  const corpo = $('#tabella tbody');
  let trascinato = null;
  const pulisci = () => corpo.querySelectorAll('.sopra-prima, .sopra-dopo').forEach(r => r.classList.remove('sopra-prima', 'sopra-dopo'));
  corpo.querySelectorAll('tr[data-id]').forEach(tr => {
    const maniglia = $('td.maniglia', tr);
    maniglia.onclick = e => e.stopPropagation();
    maniglia.onmousedown = () => { tr.draggable = true; };
    tr.ondragstart = e => { trascinato = tr; tr.classList.add('trascinato'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', tr.dataset.id); };
    tr.ondragend = () => { tr.draggable = false; tr.classList.remove('trascinato'); pulisci(); trascinato = null; };
    tr.ondragover = e => {
      if (!trascinato || trascinato === tr || trascinato.dataset.sezione !== tr.dataset.sezione) return;
      e.preventDefault();
      const r = tr.getBoundingClientRect();
      pulisci();
      tr.classList.add(e.clientY < r.top + r.height / 2 ? 'sopra-prima' : 'sopra-dopo');
    };
    tr.ondrop = e => {
      e.preventDefault();
      if (!trascinato || trascinato === tr || trascinato.dataset.sezione !== tr.dataset.sezione) return;
      const dopo = tr.classList.contains('sopra-dopo');
      pulisci();
      sposta_titolo(trascinato.dataset.id, tr.dataset.id, dopo);
    };
  });
}

async function sposta_titolo(id, rispettoA, dopo) {
  // l'ordine completo della sezione, anche dei titoli nascosti dai filtri
  const sezione = stato.titoli.find(x => x.id === id).sezione;
  const ids = stato.titoli.filter(x => x.sezione === sezione).map(x => x.id).filter(x => x !== id);
  ids.splice(ids.indexOf(rispettoA) + (dopo ? 1 : 0), 0, id);
  await salvaOrdine({ sezione, ids }, `${id} spostato`);
}

async function ordinaPerData(verso) {
  const sezione = $('#f-sezione').value || null;
  const dove = sezione ? `la sezione ${sezione}` : 'tutte le sezioni';
  if (!confirm(`Riordinare ${dove} per data, ${verso === 'asc' ? 'dal più vecchio al più recente' : 'dal più recente al più vecchio'}?\n` +
               "L'ordine manuale attuale verrà sostituito. I titoli senza una data riconoscibile vanno in fondo.")) return;
  await salvaOrdine({ sezione, verso }, `Riordinato per data (${verso === 'asc' ? 'crescente' : 'decrescente'})`);
}

async function salvaOrdine(corpo, messaggio) {
  try {
    const r = await api('/api/ordine', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) });
    await carica();
    if (!r.cambiato) return toast("L'ordine era già questo.");
    const f = r.fascicolo;
    toast(f ? `${messaggio}. Fascicolo rigenerato: ${f.documenti} documenti, ${f.pagine} pagine.${f.avvisi.length ? ' ' + f.avvisi.join('; ') : ''}` : `${messaggio}.`);
  } catch (e) { toast(e.message); await carica(); }
}

// ------------------------------------------------------------ modulo
function opzioni(sel, valori, scelto, vuoto) {
  sel.innerHTML = (vuoto ? `<option value="">${esc(vuoto)}</option>` : '') +
    valori.map(v => `<option value="${esc(v)}" ${v === scelto ? 'selected' : ''}>${esc(v)}</option>`).join('');
}

function richiesti(tipo) {
  const r = [...stato.config.richiesti_base, ...(stato.config.richiesti[tipo] || [])];
  return $('#m-progsala').checked ? r.filter(k => k !== 'attestazione') : r;
}

function disegnaCampi() {
  const tipo = $('#m-tipo').value;
  const t = stato.corrente || {};
  // conserva quanto già scritto se si cambia tipo
  const scritto = {};
  $('#m-campi').querySelectorAll('[name]').forEach(el => scritto[el.name] = el.value);
  const na = new Set((t.non_applicabili || '').split(',').filter(Boolean));
  $('#m-campi').querySelectorAll('.na input:checked').forEach(el => na.add(el.dataset.campo));
  $('#m-campi').querySelectorAll('.na input:not(:checked)').forEach(el => na.delete(el.dataset.campo));

  const visibili = new Set(['titolo', 'ente', 'data', 'luogo', ...(stato.config.visibili[tipo] || []), ...richiesti(tipo), 'note']);
  const req = new Set(richiesti(tipo));
  const base = new Set(stato.config.richiesti_base);

  $('#m-campi').innerHTML = stato.config.campi.filter(([k]) => visibili.has(k)).map(([k, nome, tipoInput]) => {
    const v = scritto[k] ?? t[k] ?? '';
    const input = (tipoInput === 'textarea'
      ? `<textarea name="${k}">${esc(v)}</textarea>`
      : `<input name="${k}" type="${tipoInput}" value="${esc(v)}" ${tipoInput === 'number' ? 'min="0"' : ''}${k === 'data' ? ' placeholder="es. 05/10/2026 oppure 30/08/2021 - 04/09/2021"' : ''}>`)
      + (k === 'data' ? `<p class="aiuto aiuto-data">${REGOLA_DATA}</p>` : '');
    const naBox = req.has(k) && !base.has(k)
      ? `<label class="na"><input type="checkbox" data-campo="${k}" ${na.has(k) ? 'checked' : ''}> non applicabile</label>` : '';
    return `<div class="campo ${req.has(k) ? 'richiesto' : ''}" data-campo="${k}">
      <div class="riga-etichetta"><span>${esc((stato.config.etichette?.[tipo] || {})[k] || nome)}</span>${naBox}</div>${input}</div>`;
  }).join('');
  $('#m-campi').querySelectorAll('input, textarea').forEach(el => el.addEventListener('input', evidenzia));
  evidenzia();
}

const REGOLA_DATA = 'Giorno <b>GG/MM/AAAA</b> · periodo <b>GG/MM/AAAA - GG/MM/AAAA</b> · più giorni separati da <b>virgola</b> · '
  + 'solo mese <b>MM/AAAA</b> · solo anno <b>AAAA</b> · anno accademico <b>a.a. AAAA/AAAA</b>. Sempre con l\'anno; '
  + 'le forme come "11 giugno 2022" vengono convertite al salvataggio.';
// stessa regola di data_valida() in server.py
const T_DATA = String.raw`a\.a\. (?:19|20)\d{2}/(?:19|20)\d{2}|\d{2}/\d{2}/(?:19|20)\d{2}|\d{2}/(?:19|20)\d{2}|(?:19|20)\d{2}`;
const RE_DATA_VALIDA = new RegExp(String.raw`^(?:(?:${T_DATA})(?: \([^()]*\))?(?:(?: - |, )(?:${T_DATA})(?: \([^()]*\))?)*)?$`);
const MESI_IT = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
function normalizzaData(t) {  // come normalizza_data() in server.py, per controllare mentre si scrive
  const mese = n => String(MESI_IT.indexOf(n.toLowerCase()) + 1).padStart(2, '0'), d2 = x => String(+x).padStart(2, '0');
  return String(t || '').trim().replace(/\s+/g, ' ')
    .replace(new RegExp(String.raw`\b(\d{1,2})(?:\s*-\s*(\d{1,2}))?\s+(${MESI_IT.join('|')})\s+(\d{4})\b`, 'gi'),
      (_, g1, g2, m, a) => `${d2(g1)}/${mese(m)}/${a}` + (g2 ? ` - ${d2(g2)}/${mese(m)}/${a}` : ''))
    .replace(new RegExp(String.raw`\b(${MESI_IT.join('|')})\s+(\d{4})\b`, 'gi'), (_, m, a) => `${mese(m)}/${a}`)
    .replace(/(?<![\d\/])(\d{1,2})\/(\d{1,2})\/(\d{4})\b/g, (_, g, m, a) => `${d2(g)}/${d2(m)}/${a}`)
    .replace(/(?<![\d\/])(\d)\/(\d{4})\b/g, '0$1/$2')
    .replace(/^a\.?\s*a\.?\s*/i, 'a.a. ').replace(/\s*-\s*/g, ' - ').replace(/\s*,\s*/g, ', ');
}

function evidenzia() {
  const data = $('#m-campi [name=data]');
  if (data) data.closest('.campo').classList.toggle('data-errata', !RE_DATA_VALIDA.test(normalizzaData(data.value)));
  $('#m-campi').querySelectorAll('.campo.richiesto').forEach(div => {
    const k = div.dataset.campo;
    const v = div.querySelector('[name]').value.trim();
    const na = div.querySelector('.na input')?.checked;
    div.classList.toggle('mancante', !v && !na);
  });
}

function suggerisciNome() {
  const ente = $('#m-campi [name=ente]')?.value || '';
  const anno = (($('#m-campi [name=data]')?.value || '').match(/(19|20)\d\d(?!.*(19|20)\d\d)/) || [''])[0];
  return `${ente} ${anno}`.trim();
}

async function apri(titolo) {
  stato.corrente = titolo || null;
  stato.nuovi = [];
  stato.parti = [];
  $('#m-file').value = '';
  $('#m-sostituisci').checked = false;
  $('#m-file-scelto').textContent = '';
  $('#m-errore').textContent = '';
  const nuovo = !titolo;
  $('#m-titolo').textContent = nuovo ? 'Nuovo titolo' : `${titolo.id} · ${titolo.titolo}`;
  const sez = titolo?.sezione || 'Professionale';
  opzioni($('#m-sezione'), stato.config.sezioni, sez);
  $('#m-sezione').disabled = !nuovo;
  opzioni($('#m-tipo'), stato.config.tipi[sez], titolo?.tipo);
  $('#m-progsala').checked = !!titolo?.programma_sala;
  $('#m-campi').innerHTML = '';
  disegnaCampi();
  await aggiornaPrefisso();
  $('#m-nomefile').value = titolo?.file ? titolo.file.replace(/^[A-Z]{3}\d+ - /, '').replace(/\.pdf$/i, '') : '';
  $('#m-nomefile').placeholder = 'si compila dall\'ente e dall\'anno';
  disegnaDocumento();
  disegnaNuovi();
  $('#modale').showModal();
  if (titolo?.documento_presente) {
    stato.parti = await api(`/api/titoli/${titolo.id}/parti`);
    disegnaDocumento();
  }
}

// ------------------------------------------------------------ documenti in più parti
function bottoniOrdine(i, n) {
  const elimina = `<button type="button" data-az="togli" data-i="${i}" title="Elimina documento">×</button>`;
  if (n === 1) return elimina; // un solo documento: niente da riordinare
  return `<button type="button" data-az="su" data-i="${i}" ${i === 0 ? 'disabled' : ''} title="Sposta su">↑</button>` +
    `<button type="button" data-az="giu" data-i="${i}" ${i === n - 1 ? 'disabled' : ''} title="Sposta giù">↓</button>` + elimina;
}

function sposta(lista, i, az) {
  const l = [...lista];
  if (az === 'togli') l.splice(i, 1);
  else { const j = az === 'su' ? i - 1 : i + 1; [l[i], l[j]] = [l[j], l[i]]; }
  return l;
}

function disegnaDocumento() {
  const t = stato.corrente;
  if (!t?.file) $('#m-doc-attuale').innerHTML = '<span class="doc-no">Nessun documento caricato.</span>';
  else if (!t.documento_presente) $('#m-doc-attuale').innerHTML = `<span class="doc-no">Il file ${esc(t.file)} non è nella cartella.</span>`;
  else $('#m-doc-attuale').innerHTML = `PDF del titolo: <a href="/api/titoli/${t.id}/documento" target="_blank">${esc(t.file)}</a>` +
    (stato.parti.length > 1 ? `, unione di ${stato.parti.length} documenti:` : '');
  const n = stato.parti.length;
  $('#m-parti').innerHTML = n ? stato.parti.map((p, i) => `<li><div class="riga-parte">
    <a class="nome" href="/api/titoli/${t.id}/parti/${encodeURIComponent(p.nome)}" target="_blank" title="${esc(p.nome)}">${esc(p.nome.replace(/^\d+ - /, ''))}</a>
    <span class="pag">${p.pagine ?? '?'} pag.</span>${bottoniOrdine(i, n)}</div></li>`).join('') : '';
  $('#m-sostituisci-riga').hidden = !(n && stato.nuovi.length);
}

async function modificaParti(ev) {
  const b = ev.target.closest('button[data-az]');
  if (!b) return;
  const i = +b.dataset.i, az = b.dataset.az;
  const nome = stato.parti[i].nome.replace(/^\d+ - /, '');
  if (az === 'togli' && !confirm(`Eliminare "${nome}" dal titolo?\nUna copia resta in _Sostituiti/.`)) return;
  try {
    const ordine = sposta(stato.parti, i, az).map(p => p.nome);
    const t = await api(`/api/titoli/${stato.corrente.id}/parti`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ordine }) });
    stato.corrente = t;
    stato.parti = t.documento_presente ? await api(`/api/titoli/${t.id}/parti`) : [];
    disegnaDocumento();
    await carica();
    toast(`${t.id}: ${az === 'togli' ? 'documento eliminato' : 'PDF ricombinato'}. Ricorda di rigenerare il fascicolo.`);
  } catch (e) { $('#m-errore').textContent = e.message; }
}

function disegnaNuovi() {
  const n = stato.nuovi.length;
  $('#m-nuovi').innerHTML = stato.nuovi.map((f, i) => `<li><div class="riga-parte">
    <span class="nome" title="${esc(f.name)}">${esc(f.name)}</span><span class="pag">${Math.round(f.size / 1024)} KB</span>${bottoniOrdine(i, n)}</div></li>`).join('');
  $('#m-file-scelto').textContent = n
    ? `Al salvataggio ${n === 1 ? 'il file viene aggiunto' : `i ${n} file vengono aggiunti`} in coda e tutto viene unito in "${$('#m-prefisso').textContent}${$('#m-nomefile').value || '…'}.pdf".`
    : '';
  disegnaDocumento();
}

async function aggiornaPrefisso() {
  const id = stato.corrente?.id || (await api(`/api/prossimo-id?sezione=${encodeURIComponent($('#m-sezione').value)}`)).id;
  $('#m-prefisso').textContent = `${id} - `;
}

function sceltoFile(files) {
  const pdf = [...files].filter(f => f.type === 'application/pdf' || /\.pdf$/i.test(f.name));
  if (pdf.length < files.length) toast('Solo i file PDF sono stati aggiunti');
  if (!pdf.length) return;
  stato.nuovi.push(...pdf);
  if (!$('#m-nomefile').value) $('#m-nomefile').value = suggerisciNome();
  $('#m-file').value = '';
  disegnaNuovi();
}

async function salva(ev) {
  ev.preventDefault();
  const btn = $('#m-salva');
  btn.disabled = true;
  $('#m-errore').textContent = '';
  try {
    const dati = { tipo: $('#m-tipo').value, sezione: $('#m-sezione').value, non_applicabili: [], programma_sala: $('#m-progsala').checked };
    $('#m-campi').querySelectorAll('[name]').forEach(el => dati[el.name] = el.value);
    $('#m-campi').querySelectorAll('.na input:checked').forEach(el => dati.non_applicabili.push(el.dataset.campo));
    if (!dati.titolo?.trim()) throw new Error('Il titolo è obbligatorio');
    let t = stato.corrente
      ? await api(`/api/titoli/${stato.corrente.id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(dati) })
      : await api('/api/titoli', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(dati) });
    const nuovi = stato.nuovi.length;
    const nome = $('#m-nomefile').value.trim() || suggerisciNome();
    stato.corrente = t;  // se un caricamento fallisce, un nuovo Salva non ricrea il titolo
    while (stato.nuovi.length) {  // uno alla volta: in caso di errore restano in elenco solo quelli non caricati
      const f = stato.nuovi[0];
      const modo = $('#m-sostituisci').checked ? 'sostituisci' : 'aggiungi';
      t = await api(`/api/titoli/${t.id}/documento?modo=${modo}`, {
        method: 'PUT', body: f,
        headers: { 'Content-Type': 'application/pdf', 'X-Nome-File': encodeURIComponent(nome), 'X-Nome-Parte': encodeURIComponent(f.name) },
      });
      stato.nuovi.shift();
      $('#m-sostituisci').checked = false;
      stato.corrente = t;
    }
    $('#modale').close();
    await carica();
    toast(`${t.id} salvato${nuovi ? ` con ${nuovi === 1 ? 'un documento' : nuovi + ' documenti'} in ${t.file}` : ''}.${t.mancanti.length ? ' Manca ancora: ' + t.mancanti.map(etichetta).join(', ') + '.' : ''}`);
  } catch (e) {
    $('#m-errore').textContent = e.message;
    disegnaNuovi();
  } finally {
    btn.disabled = false;
  }
}

async function fascicolo() {
  const btn = $('#btn-fascicolo');
  btn.disabled = true;
  try {
    const r = await api('/api/fascicolo', { method: 'POST' });
    await carica();
    toast(`Fascicolo rigenerato: ${r.documenti} documenti, ${r.pagine} pagine.${r.avvisi.length ? ' ' + r.avvisi.join('; ') : ''}`);
  } catch (e) { toast(e.message); } finally { btn.disabled = false; }
}

// ------------------------------------------------------------ avvio
async function avvio() {
  stato.config = await api('/api/config');
  opzioni($('#f-sezione'), stato.config.sezioni, null, 'Tutte le sezioni');
  const tutti = [...new Set(Object.values(stato.config.tipi).flat())];
  opzioni($('#f-tipo'), tutti, null, 'Tutti i tipi');

  ['#f-cerca', '#f-sezione', '#f-tipo'].forEach(s => $(s).addEventListener('input', disegnaTabella));
  $('#f-sezione').addEventListener('input', () => { $('#riordina-dove').textContent = $('#f-sezione').value ? `sezione ${$('#f-sezione').value}` : 'tutte le sezioni'; });
  $('#btn-data-asc').onclick = () => ordinaPerData('asc');
  $('#btn-data-desc').onclick = () => ordinaPerData('desc');
  $('#f-critici').addEventListener('change', () => { if (!$('#f-critici').checked) stato.filtroMancanti = null; disegnaTabella(); });
  $('#f-doccritico').checked = stato.config.documento_critico;
  $('#f-doccritico').addEventListener('change', async e => {
    try {
      const r = await api('/api/documento-critico', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ valore: e.target.checked }) });
      stato.config.documento_critico = r.documento_critico;
      await carica();
    } catch (err) { e.target.checked = !e.target.checked; toast(err.message); }
  });
  $('#btn-nuovo').onclick = () => apri(null);
  $('#btn-fascicolo').onclick = fascicolo;
  $('#m-chiudi').onclick = $('#m-annulla').onclick = () => $('#modale').close();
  $('#m-sezione').onchange = async () => { opzioni($('#m-tipo'), stato.config.tipi[$('#m-sezione').value]); disegnaCampi(); await aggiornaPrefisso(); };
  $('#m-tipo').onchange = disegnaCampi;
  $('#m-progsala').onchange = disegnaCampi;
  $('#m-campi').addEventListener('change', e => { if (e.target.matches('.na input')) evidenzia(); });
  $('#modulo').addEventListener('submit', salva);
  $('#m-file').onchange = e => sceltoFile(e.target.files);
  $('#m-parti').onclick = modificaParti;
  $('#m-nuovi').onclick = e => {
    const b = e.target.closest('button[data-az]');
    if (b) { stato.nuovi = sposta(stato.nuovi, +b.dataset.i, b.dataset.az); disegnaNuovi(); }
  };
  $('#m-nomefile').addEventListener('input', () => stato.nuovi.length && disegnaNuovi());
  const drop = $('#drop');
  drop.ondragover = e => { e.preventDefault(); drop.classList.add('sopra'); };
  drop.ondragleave = () => drop.classList.remove('sopra');
  drop.ondrop = e => { e.preventDefault(); drop.classList.remove('sopra'); sceltoFile(e.dataTransfer.files); };
  await carica();
  const daAprire = stato.titoli.find(x => x.id === location.hash.slice(1));
  if (daAprire) apri(daAprire);
}

avvio().catch(e => { document.body.insertAdjacentHTML('afterbegin', `<p class="errore">Errore: ${esc(e.message)}. Il server è avviato?</p>`); });
