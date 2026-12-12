#!/usr/bin/env python3
# Icone do Teldra na bandeja (Linux com Cinnamon: XApp.StatusIcon; outros: Gtk.StatusIcon).
# Arrancado pelo servidor (src/janela.js) com: bandeja-linux.py <pasta-da-app> <pid-do-servidor>
# Sem python3-gi termina sem erro e o Teldra continua sem icone.
import json, os, sys, time, urllib.request

try:
    import gi
    gi.require_version('Gtk', '3.0')
    from gi.repository import Gtk, GLib
except Exception:
    sys.exit(0)

XApp = None
try:
    gi.require_version('XApp', '1.0')
    from gi.repository import XApp
except Exception:
    XApp = None

RAIZ, PID = sys.argv[1], int(sys.argv[2])
DADOS = sys.argv[3] if len(sys.argv) > 3 else os.path.join(RAIZ, 'dados')
SRV = os.path.join(DADOS, 'servidor.json')


def vivo():
    try:
        os.kill(PID, 0)
        return True
    except OSError:
        return False


def ler_servidor():
    for _ in range(60):
        if not vivo():
            return None
        try:
            with open(SRV, encoding='utf-8') as f:
                s = json.load(f)
            if s.get('pid') == PID and s.get('port') and s.get('token'):
                return s
        except Exception:
            pass
        time.sleep(0.5)
    return None


srv = ler_servidor()
if not srv:
    sys.exit(0)
BASE = 'http://127.0.0.1:%s' % srv['port']
CAB = {'Authorization': 'Bearer ' + srv['token'], 'Content-Type': 'application/json'}


def api(caminho, metodo='POST'):
    try:
        req = urllib.request.Request(BASE + caminho, data=(b'{}' if metodo == 'POST' else None), headers=CAB, method=metodo)
        with urllib.request.urlopen(req, timeout=8) as r:
            return json.loads(r.read().decode('utf-8') or '{}')
    except Exception:
        return None


# Um duplo clique no icone chega como 2 ou 3 «activate» seguidos. So o primeiro abre o painel: os outros,
# dentro de 2 s (contados desde que o anterior acabou), sao ignorados. O servidor tambem recusa abrir uma
# segunda janela enquanto a primeira ainda esta a arrancar, e traz para a frente a que ja estiver aberta.
_ultimo_abrir = [0.0]


def abrir(*_):
    agora = time.monotonic()
    if agora - _ultimo_abrir[0] < 2.0:
        return
    _ultimo_abrir[0] = agora
    api('/_api/janela/abrir')
    _ultimo_abrir[0] = time.monotonic()


# Idioma: o servidor passa TELDRA_IDIOMA (pt, en ou zh); sem ele segue o LANG do sistema.
_lang = (os.environ.get('LC_ALL') or os.environ.get('LC_MESSAGES') or os.environ.get('LANG') or '').lower()
_idi = os.environ.get('TELDRA_IDIOMA') or ('pt' if _lang.startswith('pt') else 'zh' if _lang.startswith('zh') else 'en')


def txt(pt, en, zh=None):
    if _idi == 'zh' and zh:
        return zh
    return pt if _idi == 'pt' else en


menu = Gtk.Menu()
for texto, fn in [
    (txt('Abrir painel', 'Open panel', '打开面板'), abrir),
    (txt('Fechar painel', 'Close panel', '关闭面板'), lambda *_: api('/_api/janela/fechar')),
    (None, None),
    (txt('Reiniciar o Teldra', 'Restart Teldra', '重启 Teldra'), lambda *_: api('/_api/servidor/reiniciar')),
    (txt('Sair do Teldra', 'Quit Teldra', '退出 Teldra'), lambda *_: api('/_api/servidor/sair')),
]:
    if texto is None:
        menu.append(Gtk.SeparatorMenuItem())
        continue
    it = Gtk.MenuItem(label=texto)
    it.connect('activate', fn)
    menu.append(it)
menu.show_all()

ICONE = 'folder-remote'
if XApp is not None:
    icone = XApp.StatusIcon()
    icone.set_icon_name(ICONE)
    icone.set_tooltip_text('Teldra')
    icone.set_primary_menu(None)
    icone.set_secondary_menu(menu)
    icone.connect('activate', lambda *a: abrir())
else:
    icone = Gtk.StatusIcon()
    icone.set_from_icon_name(ICONE)
    icone.set_tooltip_text('Teldra')
    icone.connect('activate', abrir)
    icone.connect('popup-menu', lambda i, b, t: menu.popup(None, None, Gtk.StatusIcon.position_menu, i, b, t))


def vigiar():
    if not vivo():
        Gtk.main_quit()
        return False
    return True


GLib.timeout_add_seconds(2, vigiar)
Gtk.main()
