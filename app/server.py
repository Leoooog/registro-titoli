#!/usr/bin/env python3
"""Registro Titoli: server locale (solo libreria standard).

Avvio:  python3 server.py      poi apri http://127.0.0.1:8765
Variabili d'ambiente opzionali:
  TITOLI_DB    percorso del database SQLite   (default titoli.db nella cartella sopra app/)
  TITOLI_DOCS  cartella dei documenti PDF     (default la cartella sopra app/)
  TITOLI_PORT  porta                          (default 8765)
"""
import base64
import csv
import hashlib
import hmac
import io
import ipaddress
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import threading
import time
import urllib.parse
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

APP_DIR = Path(__file__).resolve().parent
DOCS_DIR = Path(os.environ.get('TITOLI_DOCS', APP_DIR.parent))
DB_PATH = Path(os.environ.get('TITOLI_DB', DOCS_DIR / 'titoli.db'))
PORT = int(os.environ.get('TITOLI_PORT', '8765'))
HOST = os.environ.get('TITOLI_HOST', '127.0.0.1')  # 0.0.0.0 per servire anche la rete locale
STATIC = APP_DIR / 'static'

SEZIONI = {
    'Studio':        {'prefisso': 'ACC', 'cartella': '01_Accademici'},
    'Professionale': {'prefisso': 'PRO', 'cartella': '02_Professionali'},
    'Didattico':     {'prefisso': 'DID', 'cartella': '03_Didattici'},
}
TIPI = {
    'Studio':        ['Diploma', 'Diploma vecchio ordinamento', 'Corso', 'Masterclass'],
    # le voci della sezione c) dell'Allegato F: ognuna compare solo se c'è almeno un titolo di quel tipo
    'Professionale': ['Concorso', 'Contratto', 'Concerto', 'Servizio banda militare', 'Banda militare',
                      'Complesso bandistico', 'Idoneità banda militare', 'Pubblicazione', 'Incisione CD/DVD',
                      'Composizione'],
    'Didattico':     ['Insegnamento'],
}
CAMPI = [  # chiave, etichetta, tipo input
    ('titolo', 'Titolo', 'text'),
    ('ente', 'Ente / Presso', 'text'),
    ('data', 'Data / Periodo', 'text'),
    ('luogo', 'Luogo', 'text'),
    ('n_concerti', 'N. concerti', 'number'),
    ('direttore', 'Direttore/i', 'text'),
    ('formazione', 'Formazione', 'text'),
    ('categoria', 'Categoria', 'text'),
    ('esito', 'Esito / Punteggio', 'text'),
    ('commissione', 'Commissione', 'text'),
    ('programma', 'Programma (un brano per riga)', 'textarea'),
    ('attestazione', 'Attestazione rilasciata da (nome, ruolo, data)', 'text'),
    ('note', 'Note', 'textarea'),
]
# Campi richiesti per tipo: se vuoti il titolo è "critico".
RICHIESTI_BASE = ['titolo', 'ente', 'data']
RICHIESTI = {
    'Diploma':      ['esito'],
    'Diploma vecchio ordinamento': ['esito'],
    'Corso':        [],
    'Masterclass':  [],
    'Concorso':     ['luogo', 'categoria', 'esito', 'commissione'],
    'Contratto':    ['luogo'],
    'Concerto':     ['luogo', 'n_concerti', 'formazione', 'programma', 'attestazione'],
    'Insegnamento': [],
    'Servizio banda militare': [],
    'Banda militare': ['esito'],
    'Complesso bandistico': [],
    'Idoneità banda militare': ['esito'],
    'Pubblicazione': ['categoria'],
    'Incisione CD/DVD': ['formazione'],
    'Composizione': ['categoria'],
}
# Campi visibili nel modulo per tipo (oltre a titolo/ente/data/luogo/note).
VISIBILI = {
    'Diploma':      ['esito'],
    'Diploma vecchio ordinamento': ['esito'],
    'Corso':        [],
    'Masterclass':  [],
    'Concorso':     ['categoria', 'esito', 'commissione', 'formazione', 'programma'],
    'Contratto':    ['n_concerti', 'direttore', 'formazione', 'programma', 'attestazione'],
    'Concerto':     ['n_concerti', 'direttore', 'formazione', 'programma', 'attestazione'],
    'Insegnamento': [],
    'Servizio banda militare': [],
    'Banda militare': ['esito'],
    'Complesso bandistico': [],
    'Idoneità banda militare': ['esito'],
    'Pubblicazione': ['categoria', 'formazione'],
    'Incisione CD/DVD': ['formazione'],
    'Composizione': ['categoria', 'formazione'],
}
# Etichette dei campi diverse per tipo, con le parole dell'Allegato F (i dati restano nelle stesse colonne).
_BANDA = {'titolo': 'Intestazione concorso', 'ente': 'Forza Armata / Corpo di Polizia',
          'esito': 'Posizione in graduatoria; punteggio (es. 3°; 87,50/100)'}
_EDITO = {'ente': 'Casa editrice', 'data': 'Anno', 'categoria': 'Genere',
          'formazione': 'Per lo strumento (vuoto = il tuo strumento)'}
ETICHETTE = {
    'Diploma vecchio ordinamento': {'ente': 'Istituto', 'esito': 'Voto'},
    'Servizio banda militare': {'titolo': 'Specializzazione / reparto', 'ente': 'Forza Armata / Corpo',
                                'data': 'Periodo di servizio (dal - al)'},
    'Banda militare': _BANDA,
    'Idoneità banda militare': _BANDA,
    'Complesso bandistico': {'titolo': 'Intestazione concorso', 'ente': 'Complesso bandistico (militare o civile)',
                             'data': 'Dal'},
    'Pubblicazione': _EDITO,
    'Incisione CD/DVD': {**_EDITO, 'formazione': 'Tipo di formazione strumentale'},
    'Composizione': _EDITO,
}

SCHEMA = """
CREATE TABLE IF NOT EXISTS titoli (
    id TEXT PRIMARY KEY,
    sezione TEXT NOT NULL,
    tipo TEXT NOT NULL,
    titolo TEXT DEFAULT '',
    ente TEXT DEFAULT '',
    data TEXT DEFAULT '',
    luogo TEXT DEFAULT '',
    n_concerti INTEGER,
    direttore TEXT DEFAULT '',
    formazione TEXT DEFAULT '',
    categoria TEXT DEFAULT '',
    esito TEXT DEFAULT '',
    commissione TEXT DEFAULT '',
    programma TEXT DEFAULT '',
    attestazione TEXT DEFAULT '',
    note TEXT DEFAULT '',
    pagina TEXT DEFAULT '',
    file TEXT DEFAULT '',
    non_applicabili TEXT DEFAULT '',
    programma_sala INTEGER DEFAULT 0,
    ordine INTEGER,
    creato TEXT,
    modificato TEXT
);
CREATE TABLE IF NOT EXISTS impostazioni (
    chiave TEXT PRIMARY KEY,
    valore TEXT DEFAULT ''
);
"""
IMPOSTAZIONI = {  # chiave: (etichetta, valore predefinito)
    'nome': ('Il/La sottoscritto/a', ''),
    'luogo_nascita': ('Nato/a a', ''),
    'provincia': ('Provincia', ''),
    'data_nascita': ('Il (data di nascita)', ''),
    'strumento': ('Strumento', ''),
    'luogo_firma': ('Luogo della firma', ''),
}
COLONNE = ['id', 'sezione', 'tipo'] + [c[0] for c in CAMPI] + ['pagina', 'file', 'non_applicabili', 'programma_sala', 'creato', 'modificato']


def db():
    con = sqlite3.connect(DB_PATH, timeout=10)
    con.row_factory = sqlite3.Row
    return con


def ora():
    return datetime.now().isoformat(timespec='seconds')


def percorso_file(row):
    if not row['file']:
        return None
    p = DOCS_DIR / SEZIONI[row['sezione']]['cartella'] / row['file']
    return p if p.exists() else None


def documento_critico():
    """Se vero (predefinito), un titolo senza PDF è segnato come critico. Si sceglie dalla dashboard."""
    with db() as con:
        r = con.execute("SELECT valore FROM impostazioni WHERE chiave='documento_critico'").fetchone()
    return r is None or r[0] != '0'


def criticita(row, doc_critico=None):
    if doc_critico is None:
        doc_critico = documento_critico()
    na = set(filter(None, (row['non_applicabili'] or '').split(',')))
    mancanti = []
    if percorso_file(row) is None:
        if doc_critico:
            mancanti.append('documento')
    elif not row['pagina']:
        mancanti.append('pagina')
    for campo in RICHIESTI_BASE + RICHIESTI.get(row['tipo'], []):
        if campo in na or (campo == 'attestazione' and row['programma_sala']):
            continue
        v = row[campo]
        if v is None or str(v).strip() == '':
            mancanti.append(campo)
    if not data_valida(row['data']):
        mancanti.append('formato_data')
    return mancanti


def a_dict(row, doc_critico=None):
    d = {k: row[k] for k in row.keys()}
    d['mancanti'] = criticita(row, doc_critico)
    d['documento_presente'] = percorso_file(row) is not None
    cart = PARTI_DIR / row['id']
    d['n_parti'] = len(pdf_in(cart)) if cart.is_dir() else (1 if d['documento_presente'] else 0)
    return d


# ---------------------------------------------------------------- documenti in più parti
# Ogni titolo può avere più PDF (attestato, programma, contratto...). Gli originali stanno in
# _Parti/<ID>/ con un numero d'ordine ("01 - nome.pdf"); il PDF combinato, l'unico usato dal
# fascicolo e dall'Allegato F, sta nella cartella della sezione come "<ID> - <nome>.pdf".
PARTI_DIR = DOCS_DIR / '_Parti'


def archivia(p):
    """Non si cancella mai niente: i file tolti finiscono in _Sostituiti/."""
    arch = DOCS_DIR / '_Sostituiti'
    arch.mkdir(exist_ok=True)
    dest = arch / f"{datetime.now():%Y%m%d-%H%M%S} {p.name}"
    n = 2
    while dest.exists():
        dest = dest.with_name(f"{datetime.now():%Y%m%d-%H%M%S} ({n}) {p.name}")
        n += 1
    shutil.move(str(p), dest)


def pdf_in(cart):
    """I PDF di una cartella, qualunque sia la maiuscola dell'estensione (.pdf, .PDF...)."""
    return sorted(p for p in cart.iterdir() if p.is_file() and p.suffix.lower() == '.pdf')


def elenco_parti(row):
    """Le parti in ordine. Un titolo con un solo documento caricato prima di questa funzione
    viene convertito: il suo PDF diventa la parte 01."""
    cart = PARTI_DIR / row['id']
    if not cart.is_dir():
        p = percorso_file(row)
        if p is None:
            return []
        cart.mkdir(parents=True)
        shutil.copy2(p, cart / f"01 - {re.sub(r'^[A-Z]{3}\d+ - ', '', p.name)}")
    return pdf_in(cart)


def numera(parti):
    """Rinomina le parti 01, 02, ... nell'ordine dato (passando da nomi temporanei)."""
    tmp = []
    for i, p in enumerate(parti):
        t = p.with_name(f'.tmp{i:03d}')
        p.rename(t)
        tmp.append((t, re.sub(r'^\d+ - ', '', p.name)))
    return [t.rename(t.with_name(f'{i + 1:02d} - {nome}')) for i, (t, nome) in enumerate(tmp)]


def pagine_pdf(p):
    try:
        out = subprocess.run(['pdfinfo', str(p)], capture_output=True, text=True)
    except FileNotFoundError:
        raise RuntimeError('pdfinfo non trovato: installa Poppler (vedi LEGGIMI.txt)')
    m = re.search(r'^Pages:\s+(\d+)', out.stdout, re.M)
    return int(m.group(1)) if m else None


def pagine_se_possibile(p):
    try:
        return pagine_pdf(p)
    except (RuntimeError, FileNotFoundError):
        return None


def combina(con, row, nome=None):
    """Ricrea il PDF combinato del titolo dalle sue parti e aggiorna il database."""
    parti = elenco_parti(row)
    cartella = DOCS_DIR / SEZIONI[row['sezione']]['cartella']
    cartella.mkdir(exist_ok=True)
    vecchio = percorso_file(row)
    if not nome:
        nome = re.sub(r'^[A-Z]{3}\d+ - ', '', vecchio.stem) if vecchio else pulisci_nome(row['ente'] or row['titolo'])
    nuovo = cartella / f"{row['id']} - {nome}.pdf"
    if vecchio and vecchio != nuovo:
        archivia(vecchio)
    if not parti:
        if nuovo.exists():
            archivia(nuovo)
        con.execute("UPDATE titoli SET file='', pagina='', modificato=? WHERE id=?", (ora(), row['id']))
        return
    tmp = nuovo.with_name('.combinando.pdf')
    if len(parti) == 1:
        shutil.copyfile(parti[0], tmp)
    else:
        try:
            subprocess.run(['pdfunite', *map(str, parti), str(tmp)], check=True, capture_output=True)
        except FileNotFoundError:
            raise RuntimeError('pdfunite non trovato: installa Poppler (vedi LEGGIMI.txt)')
    tmp.replace(nuovo)
    con.execute("UPDATE titoli SET file=?, pagina='', modificato=? WHERE id=?", (nuovo.name, ora(), row['id']))


def pulisci_nome(s):
    s = re.sub(r'[\\/:*?"<>|\n\r\t]+', ' ', s)
    return re.sub(r'\s+', ' ', s).strip()[:120]


def prossimo_id(con, sezione):
    pref = SEZIONI[sezione]['prefisso']
    n = con.execute("SELECT MAX(CAST(SUBSTR(id, 4) AS INTEGER)) FROM titoli WHERE id LIKE ?", (pref + '%',)).fetchone()[0] or 0
    return f'{pref}{n + 1:02d}'


# ---------------------------------------------------------------- import iniziale
def importa_csv(con, path):
    """Popola il database da REGISTRO.csv (separatore ;) se è vuoto."""
    mappa = {'Titolo': 'titolo', 'Ente': 'ente', 'Data / Periodo': 'data', 'Luogo': 'luogo',
             'N. concerti': 'n_concerti', 'Direttore': 'direttore', 'Formazione': 'formazione',
             'Categoria': 'categoria', 'Esito / Punteggio': 'esito', 'Commissione': 'commissione',
             'Programma': 'programma', 'Attestazione rilasciata da': 'attestazione',
             'Pagina': 'pagina', 'File locale': 'file', 'ID': 'id', 'Sezione': 'sezione', 'Tipo': 'tipo'}
    with open(path, newline='', encoding='utf-8') as f:
        righe = list(csv.DictReader(f, delimiter=';', quoting=csv.QUOTE_NONE))
    for r in righe:
        rec = {mappa[k]: (v or '').strip() for k, v in r.items() if k in mappa}
        if rec.get('file') == 'MANCANTE':
            rec['file'] = ''
        if rec.get('programma'):
            rec['programma'] = '\n'.join(re.sub(r'^\d+\.\s*', '', p.strip()) for p in rec['programma'].split(' | '))
        rec['n_concerti'] = int(rec['n_concerti']) if rec.get('n_concerti') else None
        rec['non_applicabili'] = 'categoria,commissione' if rec['id'] == 'PRO01' else ''
        rec['creato'] = rec['modificato'] = ora()
        cols = list(rec)
        con.execute(f"INSERT INTO titoli ({','.join(cols)}) VALUES ({','.join('?' * len(cols))})", [rec[c] for c in cols])
    con.commit()
    return len(righe)


def inizializza():
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    con = db()
    con.executescript(SCHEMA)
    colonne = {r[1] for r in con.execute('PRAGMA table_info(titoli)')}
    if 'programma_sala' not in colonne:
        con.execute('ALTER TABLE titoli ADD COLUMN programma_sala INTEGER DEFAULT 0')
        con.commit()
    if 'ordine' not in colonne:
        con.execute('ALTER TABLE titoli ADD COLUMN ordine INTEGER')
        con.commit()
    # titoli senza posizione (database vecchi, import): in coda alla loro sezione, nell'ordine degli ID
    for sez in SEZIONI:
        massimo = con.execute('SELECT COALESCE(MAX(ordine), 0) FROM titoli WHERE sezione=?', (sez,)).fetchone()[0]
        for i, (tid,) in enumerate(con.execute('SELECT id FROM titoli WHERE sezione=? AND ordine IS NULL ORDER BY id', (sez,)).fetchall()):
            con.execute('UPDATE titoli SET ordine=? WHERE id=?', (massimo + i + 1, tid))
    con.commit()
    if con.execute('SELECT COUNT(*) FROM titoli').fetchone()[0] == 0:
        csv_path = DOCS_DIR / 'REGISTRO.csv'
        if csv_path.exists():
            print(f'Importati {importa_csv(con, csv_path)} titoli da {csv_path}')
    # copia di sicurezza a ogni avvio
    shutil.copy2(DB_PATH, DB_PATH.with_suffix('.bak.db'))
    con.close()


# ---------------------------------------------------------------- ordine
# L'ordine dei titoli (elenco, fascicolo, CSV) è la colonna "ordine", dentro ogni sezione. Gli ID non cambiano.
ORDINE_SQL = "ORDER BY CASE sezione WHEN 'Studio' THEN 1 WHEN 'Professionale' THEN 2 ELSE 3 END, ordine, id"


# ---------------------------------------------------------------- date
# REGOLA per il campo "Data / Periodo" (il salvataggio converte da solo le forme vecchie, es. "11 giugno 2022"):
#   giorno singolo        GG/MM/AAAA                   05/10/2026
#   periodo continuo      GG/MM/AAAA - GG/MM/AAAA      30/08/2021 - 04/09/2021
#   più giorni sparsi     GG/MM/AAAA, GG/MM/AAAA       06/12/2026, 07/12/2026  (due concerti lo stesso giorno: "12/08/2024 (2)")
#   solo mese             MM/AAAA   (periodo: MM/AAAA - MM/AAAA)
#   solo anno             AAAA      (periodo: AAAA - AAAA; anni sparsi: AAAA, AAAA)
#   anno accademico       a.a. AAAA/AAAA
# Niente date senza anno ("24/10"): se l'anno non si sa, lascia il campo vuoto e scrivilo nelle note.
# Nel riordino conta la PRIMA data scritta; una data incompleta vale come inizio del suo periodo
# (MM/AAAA = giorno 1, AAAA = 1 gennaio, a.a. = 1 settembre del primo anno).
MESI_IT = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto',
           'settembre', 'ottobre', 'novembre', 'dicembre']
_MESE_RE = '|'.join(MESI_IT)
_TOKEN_DATA = [  # (regex, funzione -> chiave di ordinamento)
    (r'a\.a\. ((?:19|20)\d{2})/((?:19|20)\d{2})', lambda m: (int(m[1]), 9, 1)),
    (r'(\d{2})/(\d{2})/((?:19|20)\d{2})', lambda m: (int(m[3]), int(m[2]), int(m[1]))),
    (r'(\d{2})/((?:19|20)\d{2})', lambda m: (int(m[2]), int(m[1]), 1)),
    (r'((?:19|20)\d{2})', lambda m: (int(m[1]), 1, 1)),
]
_FORMA_VALIDA = re.compile(r'(?:{t})(?: \([^()]*\))?(?:(?: - |, )(?:{t})(?: \([^()]*\))?)*'.format(
    t='|'.join(r for r, _ in _TOKEN_DATA)))


def normalizza_data(testo):
    """Porta le forme comuni alla regola: mesi in lettere -> numeri, giorni a due cifre, spazi di "-" e ","."""
    t = re.sub(r'\s+', ' ', (testo or '').strip())
    if not t:
        return ''
    mese = lambda nome: MESI_IT.index(nome.lower()) + 1  # noqa: E731

    def giorni_mese(m):
        g1, g2, me, a = m[1], m[2], mese(m[3]), m[4]
        return f'{int(g1):02d}/{me:02d}/{a}' + (f' - {int(g2):02d}/{me:02d}/{a}' if g2 else '')
    t = re.sub(rf'\b(\d{{1,2}})(?:\s*-\s*(\d{{1,2}}))?\s+({_MESE_RE})\s+(\d{{4}})\b', giorni_mese, t, flags=re.I)
    t = re.sub(rf'\b({_MESE_RE})\s+(\d{{4}})\b', lambda m: f'{mese(m[1]):02d}/{m[2]}', t, flags=re.I)
    t = re.sub(r'(?<![\d/])(\d{1,2})/(\d{1,2})/(\d{4})\b', lambda m: f'{int(m[1]):02d}/{int(m[2]):02d}/{m[3]}', t)
    t = re.sub(r'(?<![\d/])(\d)/(\d{4})\b', r'0\1/\2', t)
    t = re.sub(r'^a\.?\s*a\.?\s*', 'a.a. ', t, flags=re.I)
    t = re.sub(r'\s*-\s*', ' - ', t)
    t = re.sub(r'\s*,\s*', ', ', t)
    return t


def data_valida(testo):
    return not testo or _FORMA_VALIDA.fullmatch(testo) is not None


def chiave_data(testo):
    """Chiave di ordinamento (anno, mese, giorno) della prima data scritta, o None se non c'è un anno."""
    testo = normalizza_data(testo)
    candidati = []
    for regex, chiave in _TOKEN_DATA:
        for m in re.finditer(rf'(?<![\d/.]){regex}(?![\d/])', testo):
            candidati.append((m.start(), chiave(m)))
    return min(candidati)[1] if candidati else None


def riordina(con, sezione, ids=None, verso=None):
    """Riordina una sezione: con ids nell'ordine dato (tutti gli ID della sezione), oppure per data
    (verso 'asc' o 'desc'; i titoli senza data riconoscibile vanno in fondo, nel loro ordine attuale)."""
    righe = con.execute('SELECT id, data FROM titoli WHERE sezione=? ORDER BY ordine, id', (sezione,)).fetchall()
    attuali = [r['id'] for r in righe]
    if ids is not None:
        if sorted(ids) != sorted(attuali):
            raise ValueError('L\'elenco non corrisponde ai titoli della sezione: ricarica la pagina')
        nuovi = ids
    else:
        con_data = [r for r in righe if chiave_data(r['data'])]
        senza = [r['id'] for r in righe if not chiave_data(r['data'])]
        con_data.sort(key=lambda r: chiave_data(r['data']), reverse=(verso == 'desc'))  # sort stabile
        nuovi = [r['id'] for r in con_data] + senza
    for i, tid in enumerate(nuovi, 1):
        con.execute('UPDATE titoli SET ordine=? WHERE id=?', (i, tid))
    return nuovi != attuali


def fascicolo_da_aggiornare():
    if (DOCS_DIR / '_Fascicolo' / 'Titoli.pdf').exists():
        return True
    with db() as con:
        return con.execute("SELECT 1 FROM titoli WHERE pagina <> '' LIMIT 1").fetchone() is not None


# ---------------------------------------------------------------- fascicolo
def rigenera_fascicolo():
    con = db()
    righe = con.execute("SELECT * FROM titoli " + ORDINE_SQL).fetchall()
    files, pagina, report = [], 1, []
    for r in righe:
        p = percorso_file(r)
        if p is None:
            con.execute("UPDATE titoli SET pagina='' WHERE id=?", (r['id'],))
            continue
        n = pagine_pdf(p)
        if not n:
            report.append(f"{r['id']}: impossibile leggere il numero di pagine")
            continue
        pag = str(pagina) if n == 1 else f'{pagina}-{pagina + n - 1}'
        con.execute('UPDATE titoli SET pagina=? WHERE id=?', (pag, r['id']))
        files.append(str(p))
        pagina += n
    con.commit()
    con.close()
    dest = DOCS_DIR / '_Fascicolo' / 'Titoli.pdf'
    dest.parent.mkdir(exist_ok=True)
    if files:
        try:
            subprocess.run(['pdfunite', *files, str(dest)], check=True)
        except FileNotFoundError:
            raise RuntimeError('pdfunite non trovato: installa Poppler (vedi LEGGIMI.txt)')
    return {'pagine': pagina - 1, 'documenti': len(files), 'file': str(dest), 'avvisi': report}


# ---------------------------------------------------------------- impostazioni e PDF
def leggi_impostazioni():
    with db() as con:
        salvate = dict(con.execute('SELECT chiave, valore FROM impostazioni').fetchall())
    return {k: {'etichetta': e, 'valore': salvate.get(k, predef)} for k, (e, predef) in IMPOSTAZIONI.items()}


def trova_chrome():
    # Chrome, Chromium, Edge o Brave: tutti sanno stampare in PDF allo stesso modo
    for nome in ('google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser',
                 'microsoft-edge', 'microsoft-edge-stable', 'brave-browser', 'brave'):
        p = shutil.which(nome)
        if p:
            return p
    # Su Windows e macOS di solito non sono nel PATH: si guarda dove vengono installati
    percorsi = []
    if sys.platform == 'win32':
        radici = [os.environ.get(v) for v in ('PROGRAMFILES', 'PROGRAMFILES(X86)', 'LOCALAPPDATA')]
        percorsi = [os.path.join(r, p) for r in radici if r for p in (
            'Google/Chrome/Application/chrome.exe', 'Chromium/Application/chrome.exe',
            'Microsoft/Edge/Application/msedge.exe', 'BraveSoftware/Brave-Browser/Application/brave.exe')]
    elif sys.platform == 'darwin':
        percorsi = [f'{r}/{n}.app/Contents/MacOS/{n}'
                    for r in ('/Applications', os.path.expanduser('~/Applications'))
                    for n in ('Google Chrome', 'Chromium', 'Microsoft Edge', 'Brave Browser')]
    return next((p for p in percorsi if os.path.isfile(p)), None)


def html_a_pdf(html):
    chrome = trova_chrome()
    if not chrome:
        raise RuntimeError('Chrome, Chromium, Edge o Brave non trovato: usa Stampa > Salva come PDF dal browser')
    import tempfile
    with tempfile.TemporaryDirectory() as tmp:
        src, out = Path(tmp) / 'allegato.html', Path(tmp) / 'allegato.pdf'
        src.write_text(html, encoding='utf-8')
        cmd = [chrome, '--headless=new', '--disable-gpu', f'--user-data-dir={tmp}/profilo',
               '--no-pdf-header-footer', f'--print-to-pdf={out}', src.as_uri()]
        subprocess.run(cmd, capture_output=True, timeout=90)
        if not out.exists():
            raise RuntimeError('Chrome non è riuscito a creare il PDF')
        return out.read_bytes()


# ---------------------------------------------------------------- IP consentiti
# Se nella cartella del profilo c'è consentiti.txt (un IP o una rete per riga, # per i commenti), si connettono
# solo quegli indirizzi più questo PC; gli altri vengono chiusi senza risposta. Il file si rilegge a ogni richiesta.
CONSENTITI = DOCS_DIR / 'consentiti.txt'
_rifiutati_visti = set()


def ip_consentito(ip):
    if not CONSENTITI.exists():
        return True
    indirizzo = ipaddress.ip_address(ip)
    if indirizzo.is_loopback:
        return True
    for riga in CONSENTITI.read_text(encoding='utf-8').splitlines():
        riga = riga.split('#', 1)[0].strip()
        if not riga:
            continue
        try:
            if indirizzo in ipaddress.ip_network(riga, strict=False):
                return True
        except ValueError:
            sys.stderr.write(f'consentiti.txt: riga non valida: {riga}\n')
    return False


class Server(ThreadingHTTPServer):
    def verify_request(self, request, client_address):
        ip = client_address[0]
        if ip_consentito(ip):
            return True
        if ip not in _rifiutati_visti:  # una riga per IP, per non riempire il terminale
            _rifiutati_visti.add(ip)
            sys.stderr.write(f'{datetime.now():%d/%m %H:%M:%S} RIFIUTATO {ip} (non è in {CONSENTITI.name})\n')
        return False


# ---------------------------------------------------------------- log degli accessi
# Ogni richiesta: data e ora, IP, metodo, percorso, codice di risposta. In console e in accessi.log del profilo.
LOG_ACCESSI = DOCS_DIR / 'accessi.log'
_log_lock = threading.Lock()


def scrivi_log(riga):
    sys.stderr.write(riga + '\n')
    with _log_lock, open(LOG_ACCESSI, 'a', encoding='utf-8') as f:
        f.write(riga + '\n')


# ---------------------------------------------------------------- login
# Se nella cartella del profilo c'è login.json, chi non si collega da questo PC deve inserire nome utente e
# password (autenticazione HTTP Basic: il browser mostra la finestra e li ricorda). Nel file c'è solo l'hash.
#   python3 server.py --imposta-login UTENTE PASSWORD   (con TITOLI_DOCS del profilo)
LOGIN = DOCS_DIR / 'login.json'
_login_ok = set()  # hash delle intestazioni già verificate, per non ricalcolare PBKDF2 a ogni richiesta


def _pbkdf2(password, sale, iterazioni):
    return hashlib.pbkdf2_hmac('sha256', password.encode(), bytes.fromhex(sale), iterazioni).hex()


def imposta_login(utente, password):
    sale = os.urandom(16).hex()
    LOGIN.write_text(json.dumps({'utente': utente, 'sale': sale, 'iterazioni': 300000,
                                 'hash': _pbkdf2(password, sale, 300000)}, indent=1))
    LOGIN.chmod(0o600)


def login_valido(intestazione):
    if not intestazione or not intestazione.startswith('Basic '):
        return False
    chiave = hashlib.sha256(intestazione.encode()).hexdigest()
    if chiave in _login_ok:
        return True
    try:
        utente, _, password = base64.b64decode(intestazione[6:]).decode().partition(':')
        conf = json.loads(LOGIN.read_text())
    except Exception:  # noqa: BLE001
        return False
    ok = hmac.compare_digest(utente, conf['utente']) & hmac.compare_digest(
        _pbkdf2(password, conf['sale'], conf['iterazioni']), conf['hash'])
    if ok:
        _login_ok.add(chiave)
    return ok


# ---------------------------------------------------------------- HTTP
class Handler(BaseHTTPRequestHandler):
    def _registra(self, esito):
        # Con richieste malformate (es. scanner da internet) command e path non esistono ancora.
        scrivi_log(f"{datetime.now():%Y-%m-%d %H:%M:%S} {self.client_address[0]} "
                   f"{getattr(self, 'command', None) or '-'} {getattr(self, 'path', None) or '-'} {esito}")

    def parse_request(self):
        if not super().parse_request():
            return False
        if not LOGIN.exists() or ipaddress.ip_address(self.client_address[0]).is_loopback:
            return True
        if login_valido(self.headers.get('Authorization')):
            return True
        time.sleep(1)  # rallenta i tentativi a raffica
        self.send_response(401)
        self.send_header('WWW-Authenticate', 'Basic realm="Registro Titoli", charset="UTF-8"')
        self.send_header('Content-Type', 'text/plain; charset=utf-8')
        corpo = 'Accesso riservato.'.encode()
        self.send_header('Content-Length', str(len(corpo)))
        self.end_headers()
        self.wfile.write(corpo)
        return False

    def log_request(self, code='-', size='-'):
        self._registra(getattr(code, 'value', code))

    def log_message(self, fmt, *args):  # errori (richieste malformate, ecc.)
        self._registra(fmt % args)

    def invia(self, codice, corpo, tipo='application/json; charset=utf-8', extra=None):
        if isinstance(corpo, (dict, list)):
            corpo = json.dumps(corpo, ensure_ascii=False).encode()
        elif isinstance(corpo, str):
            corpo = corpo.encode()
        self.send_response(codice)
        self.send_header('Content-Type', tipo)
        self.send_header('Content-Length', str(len(corpo)))
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(corpo)

    def errore(self, codice, msg):
        self.invia(codice, {'errore': msg})

    def corpo(self):
        n = int(self.headers.get('Content-Length') or 0)
        return self.rfile.read(n) if n else b''

    def json_corpo(self):
        return json.loads(self.corpo() or b'{}')

    def do_GET(self):
        url = urllib.parse.urlparse(self.path)
        parti = [p for p in url.path.split('/') if p]
        try:
            if url.path == '/api/config':
                return self.invia(200, {'sezioni': list(SEZIONI), 'tipi': TIPI, 'campi': CAMPI,
                                        'richiesti_base': RICHIESTI_BASE, 'richiesti': RICHIESTI,
                                        'visibili': VISIBILI, 'etichette': ETICHETTE, 'db': str(DB_PATH), 'docs': str(DOCS_DIR),
                                        'documento_critico': documento_critico()})
            if url.path == '/api/impostazioni':
                return self.invia(200, leggi_impostazioni())
            if url.path == '/api/titoli':
                with db() as con:
                    righe = con.execute("SELECT * FROM titoli " + ORDINE_SQL).fetchall()
                dc = documento_critico()
                return self.invia(200, [a_dict(r, dc) for r in righe])
            if url.path == '/api/prossimo-id':
                sez = urllib.parse.parse_qs(url.query).get('sezione', ['Professionale'])[0]
                with db() as con:
                    return self.invia(200, {'id': prossimo_id(con, sez)})
            if url.path == '/api/export.csv':
                return self.esporta_csv()
            if len(parti) == 4 and parti[:2] == ['api', 'titoli'] and parti[3] == 'documento':
                with db() as con:
                    r = con.execute('SELECT * FROM titoli WHERE id=?', (parti[2],)).fetchone()
                p = percorso_file(r) if r else None
                if not p:
                    return self.errore(404, 'Documento non trovato')
                return self.invia(200, p.read_bytes(), 'application/pdf',
                                  {'Content-Disposition': 'inline; filename="%s"' % urllib.parse.quote(p.name)})
            if len(parti) in (4, 5) and parti[:2] == ['api', 'titoli'] and parti[3] == 'parti':
                with db() as con:
                    r = con.execute('SELECT * FROM titoli WHERE id=?', (parti[2],)).fetchone()
                if not r:
                    return self.errore(404, 'Titolo non trovato')
                elenco = elenco_parti(r)
                if len(parti) == 4:
                    return self.invia(200, [{'nome': p.name, 'pagine': pagine_se_possibile(p)} for p in elenco])
                p = next((x for x in elenco if x.name == urllib.parse.unquote(parti[4])), None)
                if not p:
                    return self.errore(404, 'Parte non trovata')
                return self.invia(200, p.read_bytes(), 'application/pdf',
                                  {'Content-Disposition': 'inline; filename="%s"' % urllib.parse.quote(p.name)})
            # file statici
            nome = 'index.html' if url.path in ('/', '') else url.path.lstrip('/')
            f = (STATIC / nome).resolve()
            if STATIC.resolve() not in f.parents or not f.is_file():
                return self.errore(404, 'Non trovato')
            tipo = {'.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css'}.get(f.suffix, 'application/octet-stream')
            return self.invia(200, f.read_bytes(), tipo + '; charset=utf-8')
        except Exception as e:  # noqa: BLE001
            return self.errore(500, str(e))

    def do_POST(self):
        try:
            if self.path == '/api/titoli':
                return self.crea()
            if self.path == '/api/fascicolo':
                return self.invia(200, rigenera_fascicolo())
            if self.path == '/api/allegato-f.pdf':
                return self.allegato_pdf()
            return self.errore(404, 'Non trovato')
        except Exception as e:  # noqa: BLE001
            return self.errore(500, str(e))

    def do_PUT(self):
        parti = [p for p in urllib.parse.urlparse(self.path).path.split('/') if p]
        try:
            if self.path == '/api/impostazioni':
                dati = self.json_corpo()
                with db() as con:
                    for k in IMPOSTAZIONI:
                        if k in dati:
                            con.execute('INSERT OR REPLACE INTO impostazioni (chiave, valore) VALUES (?, ?)', (k, str(dati[k]).strip()))
                return self.invia(200, leggi_impostazioni())
            if self.path == '/api/documento-critico':
                valore = bool(self.json_corpo().get('valore'))
                with db() as con:
                    con.execute("INSERT OR REPLACE INTO impostazioni (chiave, valore) VALUES ('documento_critico', ?)",
                                ('1' if valore else '0',))
                return self.invia(200, {'documento_critico': valore})
            if self.path == '/api/ordine':
                return self.ordina()
            if len(parti) == 3 and parti[:2] == ['api', 'titoli']:
                return self.aggiorna(parti[2])
            if len(parti) == 4 and parti[:2] == ['api', 'titoli'] and parti[3] == 'documento':
                return self.carica_documento(parti[2])
            if len(parti) == 4 and parti[:2] == ['api', 'titoli'] and parti[3] == 'parti':
                return self.riordina_parti(parti[2])
            return self.errore(404, 'Non trovato')
        except Exception as e:  # noqa: BLE001
            return self.errore(500, str(e))

    # -------------------------------------------------------- azioni
    def valori(self, dati):
        rec = {}
        for k, _, t in CAMPI:
            if k in dati:
                v = dati[k]
                if t == 'number':
                    v = int(v) if str(v).strip() else None
                else:
                    v = (v or '').strip()
                if k == 'data':
                    v = normalizza_data(v)
                rec[k] = v
        if 'non_applicabili' in dati:
            rec['non_applicabili'] = ','.join(dati['non_applicabili'])
        if 'programma_sala' in dati:
            rec['programma_sala'] = 1 if dati['programma_sala'] else 0
        return rec

    def crea(self):
        dati = self.json_corpo()
        sez, tipo = dati.get('sezione'), dati.get('tipo')
        if sez not in SEZIONI or tipo not in TIPI[sez]:
            return self.errore(400, 'Sezione o tipo non validi')
        rec = self.valori(dati)
        with db() as con:
            nid = prossimo_id(con, sez)
            ultimo = con.execute('SELECT COALESCE(MAX(ordine), 0) FROM titoli WHERE sezione=?', (sez,)).fetchone()[0]
            rec.update(id=nid, sezione=sez, tipo=tipo, ordine=ultimo + 1, creato=ora(), modificato=ora())
            cols = list(rec)
            con.execute(f"INSERT INTO titoli ({','.join(cols)}) VALUES ({','.join('?' * len(cols))})", [rec[c] for c in cols])
            r = con.execute('SELECT * FROM titoli WHERE id=?', (nid,)).fetchone()
        return self.invia(201, a_dict(r))

    def ordina(self):
        """{"sezione": S, "ids": [...]} ordine manuale; {"sezione": S|null, "verso": "asc"|"desc"} per data
        (sezione null = tutte). Se c'è un fascicolo lo rigenera, perché cambiano le pagine."""
        dati = self.json_corpo()
        sezioni = [dati['sezione']] if dati.get('sezione') else list(SEZIONI)
        if any(s not in SEZIONI for s in sezioni) or ('ids' not in dati and dati.get('verso') not in ('asc', 'desc')):
            return self.errore(400, 'Richiesta di ordinamento non valida')
        with db() as con:
            try:
                cambiato = any([riordina(con, s, dati.get('ids'), dati.get('verso')) for s in sezioni])
            except ValueError as e:
                return self.errore(409, str(e))
        fascicolo = rigenera_fascicolo() if cambiato and fascicolo_da_aggiornare() else None
        return self.invia(200, {'cambiato': cambiato, 'fascicolo': fascicolo})

    def aggiorna(self, tid):
        dati = self.json_corpo()
        rec = self.valori(dati)
        if 'tipo' in dati:
            rec['tipo'] = dati['tipo']
        rec['modificato'] = ora()
        with db() as con:
            r = con.execute('SELECT * FROM titoli WHERE id=?', (tid,)).fetchone()
            if not r:
                return self.errore(404, 'Titolo non trovato')
            if 'tipo' in rec and rec['tipo'] not in TIPI[r['sezione']]:
                return self.errore(400, 'Tipo non valido per la sezione')
            con.execute(f"UPDATE titoli SET {', '.join(c + '=?' for c in rec)} WHERE id=?", [*rec.values(), tid])
            r = con.execute('SELECT * FROM titoli WHERE id=?', (tid,)).fetchone()
        return self.invia(200, a_dict(r))

    def carica_documento(self, tid):
        """Aggiunge un PDF alle parti del titolo (?modo=sostituisci archivia prima quelle esistenti)
        e ricrea il documento combinato. X-Nome-File: nome del combinato; X-Nome-Parte: nome originale."""
        q = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
        modo = q.get('modo', ['aggiungi'])[0]
        nome = pulisci_nome(urllib.parse.unquote(self.headers.get('X-Nome-File', '')))
        nome_parte = pulisci_nome(urllib.parse.unquote(self.headers.get('X-Nome-Parte', ''))) or 'documento.pdf'
        nome_parte = re.sub(r'\.pdf$', '', nome_parte, flags=re.I) + '.pdf'
        dati = self.corpo()
        if not dati.startswith(b'%PDF'):
            return self.errore(400, 'Il file caricato non è un PDF')
        with db() as con:
            r = con.execute('SELECT * FROM titoli WHERE id=?', (tid,)).fetchone()
            if not r:
                return self.errore(404, 'Titolo non trovato')
            elenco = elenco_parti(r)
            if modo == 'sostituisci':
                for p in elenco:
                    archivia(p)
                elenco = []
            cart = PARTI_DIR / tid
            cart.mkdir(parents=True, exist_ok=True)
            (cart / f'{len(elenco) + 1:02d} - {nome_parte}').write_bytes(dati)
            combina(con, r, nome)
            r = con.execute('SELECT * FROM titoli WHERE id=?', (tid,)).fetchone()
        return self.invia(200, a_dict(r))

    def riordina_parti(self, tid):
        """Corpo {"ordine": [nomi delle parti]}: le parti assenti vengono archiviate."""
        ordine = self.json_corpo().get('ordine', [])
        with db() as con:
            r = con.execute('SELECT * FROM titoli WHERE id=?', (tid,)).fetchone()
            if not r:
                return self.errore(404, 'Titolo non trovato')
            per_nome = {p.name: p for p in elenco_parti(r)}
            if any(n not in per_nome for n in ordine):
                return self.errore(409, 'Le parti sono cambiate: ricarica la pagina')
            for n, p in per_nome.items():
                if n not in ordine:
                    archivia(p)
            numera([per_nome[n] for n in ordine])
            combina(con, r)
            r = con.execute('SELECT * FROM titoli WHERE id=?', (tid,)).fetchone()
        return self.invia(200, a_dict(r))

    def allegato_pdf(self):
        html = self.json_corpo().get('html', '')
        if '<html' not in html:
            return self.errore(400, 'Documento non valido')
        pdf = html_a_pdf(html)
        dest = DOCS_DIR / '_Fascicolo' / f"Allegato F {datetime.now():%Y-%m-%d %H%M}.pdf"
        dest.parent.mkdir(exist_ok=True)
        dest.write_bytes(pdf)
        return self.invia(200, pdf, 'application/pdf',
                          {'Content-Disposition': 'attachment; filename="%s"' % urllib.parse.quote(dest.name),
                           'X-Salvato-In': urllib.parse.quote(str(dest))})

    def esporta_csv(self):
        with db() as con:
            righe = con.execute("SELECT * FROM titoli " + ORDINE_SQL).fetchall()
        dc = documento_critico()
        buf = io.StringIO()
        w = csv.writer(buf, delimiter=';')
        intest = ['ID', 'Sezione', 'Tipo'] + [c[1] for c in CAMPI] + ['Pagina', 'File locale', 'Programma di sala', 'Dati mancanti']
        w.writerow(intest)
        for r in righe:
            w.writerow([r['id'], r['sezione'], r['tipo']] + [r[c[0]] if r[c[0]] is not None else '' for c in CAMPI]
                       + [r['pagina'], r['file'] or 'MANCANTE', 'sì' if r['programma_sala'] else '', ', '.join(criticita(r, dc))])
        return self.invia(200, '﻿' + buf.getvalue(), 'text/csv; charset=utf-8',
                          {'Content-Disposition': 'attachment; filename="registro_titoli.csv"'})


if __name__ == '__main__':
    if len(sys.argv) == 4 and sys.argv[1] == '--imposta-login':
        imposta_login(sys.argv[2], sys.argv[3])
        sys.exit(f'Login salvato in {LOGIN}')
    inizializza()
    print(f'Database: {DB_PATH}\nDocumenti: {DOCS_DIR}\nApri http://{HOST}:{PORT}')
    print(f'Log degli accessi: {LOG_ACCESSI}')
    if LOGIN.exists():
        print('Login richiesto per chi non si collega da questo PC')
    if CONSENTITI.exists():
        print(f'Accesso limitato agli IP in {CONSENTITI}')
    Server((HOST, PORT), Handler).serve_forever()
