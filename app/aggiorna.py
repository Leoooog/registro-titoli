"""Aggiorna il codice dell'app (solo la cartella app/) dall'ultima release su GitHub.

Si esegue a ogni avvio, prima di server.py. Se qualcosa va storto resta la
versione installata. Per disattivarlo: TITOLI_NO_AGGIORNA=1
"""
import io
import json
import os
import shutil
import urllib.request
import zipfile
from pathlib import Path, PurePosixPath

URL_RELEASE = 'https://api.github.com/repos/Leoooog/registro-titoli/releases/latest'


def scarica_url(url):
    req = urllib.request.Request(url, headers={'User-Agent': 'registro-titoli'})
    with urllib.request.urlopen(req, timeout=8) as r:
        return r.read()


def numero(v):
    return tuple(int(x) for x in v.strip().lstrip('v').split('.'))


def leggi_codice(dati):
    """File sotto app/ contenuti nello zip della release: {percorso: contenuto}."""
    nuovi = {}
    with zipfile.ZipFile(io.BytesIO(dati)) as z:
        for info in z.infolist():
            parti = PurePosixPath(info.filename).parts[1:]  # via la cartella radice dello zip
            if info.is_dir() or len(parti) < 2 or parti[0] != 'app':
                continue
            if any(p == '..' or '\\' in p or ':' in p for p in parti):
                continue
            nuovi[Path(*parti[1:])] = z.read(info)
    if Path('server.py') not in nuovi:
        raise ValueError('release senza server.py')
    for nome, contenuto in nuovi.items():
        if nome.suffix == '.py':
            compile(contenuto, str(nome), 'exec')  # non installare codice che non parte
    return nuovi


def installa(app_dir, nuovi):
    """Sostituisce i file, tenendo copia dei vecchi; se fallisce li rimette."""
    copia = app_dir.parent / '_versione_precedente'
    shutil.rmtree(copia, ignore_errors=True)
    copia.mkdir()
    for nome in nuovi:
        if (app_dir / nome).is_file():
            (copia / nome).parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(app_dir / nome, copia / nome)
    scritti = []
    try:
        # VERSIONE per ultima: se si interrompe prima, al prossimo avvio riprova
        for nome in sorted(nuovi, key=lambda n: n.name == 'VERSIONE'):
            dest = app_dir / nome
            dest.parent.mkdir(parents=True, exist_ok=True)
            tmp = dest.with_name(dest.name + '.nuovo')
            tmp.write_bytes(nuovi[nome])
            os.replace(tmp, dest)
            scritti.append(nome)
    except OSError:
        for nome in scritti:
            if (copia / nome).is_file():
                shutil.copy2(copia / nome, app_dir / nome)
            else:
                (app_dir / nome).unlink()
        for tmp in app_dir.rglob('*.nuovo'):
            tmp.unlink()
        raise


def aggiorna(app_dir, scarica=scarica_url):
    """True se ha installato una versione più recente."""
    try:
        attuale = (app_dir / 'VERSIONE').read_text(encoding='utf-8')
        release = json.loads(scarica(URL_RELEASE))
        if numero(release['tag_name']) <= numero(attuale):
            return False
        print('Scarico la versione %s...' % release['tag_name'])
        installa(app_dir, leggi_codice(scarica(release['zipball_url'])))
        print('Aggiornamento installato.')
        return True
    except Exception as e:  # un aggiornamento fallito non deve mai impedire l'avvio
        print('Aggiornamento non riuscito (%s): uso la versione installata.' % e)
        return False


if __name__ == '__main__':
    if not os.environ.get('TITOLI_NO_AGGIORNA'):
        aggiorna(Path(__file__).resolve().parent)
