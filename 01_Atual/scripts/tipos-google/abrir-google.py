#!/usr/bin/env python3
# Teldra: abre um atalho .gdoc/.gsheet/.glink/... do Google Drive no navegador por omissão (Linux).
# Também abre um endereço vindo do painel: abrir-google.py --url <endereço> [<e-mail>].
# Se o navegador for Chrome, Chromium, Brave, Edge ou Vivaldi, abre no perfil que tem a sessão da mesma
# conta Google do atalho ("email"), em vez do perfil que o navegador escolher sozinho.
# Só abre endereços https da Google; não descarrega nem grava nada.
import json, os, re, shutil, subprocess, sys

CASA = os.path.expanduser('~')
CFG = os.environ.get('XDG_CONFIG_HOME') or os.path.join(CASA, '.config')
# ficheiro .desktop do navegador -> (pasta de dados, comandos possíveis)
NAVEGADORES = {
    'google-chrome': (os.path.join(CFG, 'google-chrome'), [['google-chrome'], ['google-chrome-stable']]),
    'google-chrome-beta': (os.path.join(CFG, 'google-chrome-beta'), [['google-chrome-beta']]),
    'chromium': (os.path.join(CFG, 'chromium'), [['chromium'], ['chromium-browser']]),
    'chromium-browser': (os.path.join(CFG, 'chromium'), [['chromium-browser'], ['chromium']]),
    'brave-browser': (os.path.join(CFG, 'BraveSoftware', 'Brave-Browser'), [['brave-browser'], ['brave']]),
    'microsoft-edge': (os.path.join(CFG, 'microsoft-edge'), [['microsoft-edge'], ['microsoft-edge-stable']]),
    'vivaldi-stable': (os.path.join(CFG, 'vivaldi'), [['vivaldi'], ['vivaldi-stable']]),
    'com.google.Chrome': (os.path.join(CASA, '.var', 'app', 'com.google.Chrome', 'config', 'google-chrome'), [['flatpak', 'run', 'com.google.Chrome']]),
    'org.chromium.Chromium': (os.path.join(CASA, '.var', 'app', 'org.chromium.Chromium', 'config', 'chromium'), [['flatpak', 'run', 'org.chromium.Chromium']]),
    'com.brave.Browser': (os.path.join(CASA, '.var', 'app', 'com.brave.Browser', 'config', 'BraveSoftware', 'Brave-Browser'), [['flatpak', 'run', 'com.brave.Browser']]),
}


def ler_atalho(f):
    try:
        with open(f, 'r', encoding='utf-8', errors='replace') as h:
            d = json.load(h)
        return d if isinstance(d, dict) else {}
    except Exception:
        return {}


def endereco(d):
    url = str(d.get('url') or '')
    if not url:
        doc = str(d.get('doc_id') or '')
        url = ('https://drive.google.com/open?id=' + doc) if re.fullmatch(r'[A-Za-z0-9_-]+', doc) else 'https://drive.google.com/'
    return url if re.match(r'^https://([a-z0-9-]+\.)*google\.com/', url, re.I) else ''


def navegador_padrao():
    try:
        r = subprocess.run(['xdg-settings', 'get', 'default-web-browser'], capture_output=True, text=True, timeout=5)
        return re.sub(r'\.desktop$', '', r.stdout.strip())
    except Exception:
        return ''


def perfil_da_conta(pasta, email):
    """Pasta do perfil (ex. «Profile 2») com sessão na conta do atalho, ou None."""
    try:
        with open(os.path.join(pasta, 'Local State'), 'r', encoding='utf-8') as h:
            estado = json.load(h)
    except Exception:
        return None
    perfis = (estado.get('profile') or {}).get('info_cache') or {}
    email = (email or '').strip().lower()
    if email:
        for nome, info in perfis.items():
            if str((info or {}).get('user_name') or '').strip().lower() == email:
                return nome
    return None


def abrir(url, email):
    nav = navegador_padrao()
    if nav in NAVEGADORES and email:
        pasta, comandos = NAVEGADORES[nav]
        perfil = perfil_da_conta(pasta, email)
        if perfil:
            for cmd in comandos:
                if shutil.which(cmd[0]):
                    subprocess.Popen(cmd + ['--profile-directory=' + perfil, url], stdin=subprocess.DEVNULL,
                                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
                    return
    # Outro navegador (ou conta sem perfil próprio): o navegador por omissão do sistema.
    os.execvp('xdg-open', ['xdg-open', url])


if __name__ == '__main__' and len(sys.argv) > 1:
    if sys.argv[1] == '--url' and len(sys.argv) > 2:
        # Chamado pelo painel do Teldra: abrir-google.py --url <endereço> [<e-mail da conta>]
        d = {'url': sys.argv[2], 'email': sys.argv[3] if len(sys.argv) > 3 else ''}
    else:
        d = ler_atalho(sys.argv[1])
    url = endereco(d)
    if url:
        abrir(url, str(d.get('email') or ''))
