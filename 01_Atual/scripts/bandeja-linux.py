#!/usr/bin/env python3
# Icone do Teldra na bandeja (Linux com Cinnamon: XApp.StatusIcon; outros: Gtk.StatusIcon).
# Arrancado pelo servidor (src/janela.js) com: bandeja-linux.py <pasta-da-app> <pid-do-servidor>
# Sem python3-gi termina sem erro e o Teldra continua sem icone.
import json, os, subprocess, sys, threading, time, urllib.request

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


def pedir(caminho, metodo='POST', tempo=8):
    try:
        req = urllib.request.Request(BASE + caminho, data=(b'{}' if metodo == 'POST' else None), headers=CAB, method=metodo)
        with urllib.request.urlopen(req, timeout=tempo) as r:
            return json.loads(r.read().decode('utf-8') or '{}')
    except Exception:
        return None


# Os pedidos correm noutro fio: com o servidor preso, o menu continua a funcionar.
def api(caminho):
    threading.Thread(target=pedir, args=(caminho,), daemon=True).start()


# Sair e reiniciar: se o servidor nao responder em 10 s, termina-o pelos scripts de parar (e de arrancar).
def acao(tipo):
    def correr():
        if pedir('/_api/servidor/' + tipo, tempo=10) is not None or not vivo():
            return
        cmd = '"$1/parar-mint.sh"' + ('; exec "$1/iniciar-mint.sh"' if tipo == 'reiniciar' else '')
        subprocess.Popen(['bash', '-c', cmd, 'teldra', os.path.join(RAIZ, 'scripts')], start_new_session=True,
                         env=dict(os.environ, TELDRA_DIR=DADOS), stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    threading.Thread(target=correr, daemon=True).start()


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


# Idioma: o servidor passa TELDRA_IDIOMA (pt, pt-BR, en, zh, es, it, id ou ru); sem ele segue o LANG do sistema.
_lang = (os.environ.get('LC_ALL') or os.environ.get('LC_MESSAGES') or os.environ.get('LANG') or '').lower()
_idi = os.environ.get('TELDRA_IDIOMA') or (
    'pt-BR' if _lang.startswith('pt_br') or _lang.startswith('pt-br') else 'pt' if _lang.startswith('pt')
    else _lang[:2] if _lang[:2] in ('zh', 'es', 'it', 'id', 'ru') else 'en')

# Outras línguas (es, it, id, ru e pt-BR), pela frase inglesa.
_TX = {
    "Paused by Telegram": {
        "es": "Pausa pedida por Telegram",
        "it": "Pausa richiesta da Telegram",
        "id": "Dijeda atas permintaan Telegram",
        "ru": "Пауза по запросу Telegram"
    },
    "Open panel": {
        "es": "Abrir panel",
        "it": "Apri pannello",
        "id": "Buka panel",
        "ru": "Открыть панель"
    },
    "Close panel": {
        "es": "Cerrar panel",
        "it": "Chiudi pannello",
        "id": "Tutup panel",
        "ru": "Закрыть панель"
    },
    "Restart Teldra": {
        "es": "Reiniciar Teldra",
        "it": "Riavvia Teldra",
        "id": "Mulai ulang Teldra",
        "ru": "Перезапустить Teldra"
    },
    "Quit Teldra": {
        "es": "Salir de Teldra",
        "it": "Esci da Teldra",
        "id": "Keluar dari Teldra",
        "ru": "Выйти из Teldra"
    },
    "Unmounts the virtual disks, closes the panel and shuts down the server": {
        "es": "Desmonta los discos virtuales, cierra el panel y apaga el servidor",
        "it": "Smonta i dischi virtuali, chiude il pannello e spegne il server",
        "id": "Melepas disk virtual, menutup panel, dan mematikan server",
        "ru": "Отключает виртуальные диски, закрывает панель и останавливает сервер"
    },
    "Teldra (restarting...)": {
        "es": "Teldra (reiniciando...)",
        "it": "Teldra (riavvio...)",
        "id": "Teldra (memulai ulang...)",
        "ru": "Teldra (перезапуск...)",
        "pt-BR": "Teldra (reiniciando...)"
    },
    "Teldra (quitting...)": {
        "es": "Teldra (saliendo...)",
        "it": "Teldra (uscita...)",
        "id": "Teldra (keluar...)",
        "ru": "Teldra (выход...)",
        "pt-BR": "Teldra (saindo...)"
    },
    "Teldra (not responding...)": {
        "es": "Teldra (no responde...)",
        "it": "Teldra (non risponde...)",
        "id": "Teldra (tidak merespons...)",
        "ru": "Teldra (не отвечает...)",
        "pt-BR": "Teldra (não está respondendo...)"
    },
    "Teldra keeps running here. Right-click to quit or to open the panel again.": {
        "es": "Teldra sigue funcionando aquí. Haz clic derecho para salir o volver a abrir el panel.",
        "it": "Teldra continua a funzionare qui. Fai clic destro per uscire o riaprire il pannello.",
        "id": "Teldra tetap berjalan di sini. Klik kanan untuk keluar atau membuka panel lagi.",
        "ru": "Teldra продолжает работать здесь. Щёлкните правой кнопкой, чтобы выйти или снова открыть панель.",
        "pt-BR": "O Teldra continua funcionando aqui. Clique com o botão direito para sair ou abrir o painel de novo."
    }
}


def txt(pt, en, zh=None):
    if _idi == 'zh' and zh:
        return zh
    if _idi in _TX.get(en, {}):
        return _TX[en][_idi]
    return pt if _idi in ('pt', 'pt-BR') else en


menu = Gtk.Menu()
for texto, fn in [
    (txt('Abrir painel', 'Open panel', '打开面板'), abrir),
    (txt('Fechar painel', 'Close panel', '关闭面板'), lambda *_: api('/_api/janela/fechar')),
    (None, None),
    (txt('Reiniciar o Teldra', 'Restart Teldra', '重启 Teldra'), lambda *_: acao('reiniciar')),
    (txt('Sair do Teldra', 'Quit Teldra', '退出 Teldra'), lambda *_: acao('sair')),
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


# Velocidade (como num programa de torrent): o servidor manda-a em /_api/janela/estado. A dica mostra
# ↑ envio e ↓ rececao; o icone passa a setas de rede; no Cinnamon (XApp) a velocidade fica tambem ao
# lado do icone, no painel. Sem transferencias volta tudo ao normal.
ICONES = {'': ICONE, 'up': 'network-transmit', 'down': 'network-receive', 'both': 'network-transmit-receive'}
_estado = {'modo': '', 'dica': 'Teldra', 'rotulo': ''}


def fmt_vel(bps):
    bps = float(bps or 0)
    if bps < 1024:
        return '%d B/s' % bps
    if bps < 1048576:
        return '%d KB/s' % round(bps / 1024)
    v = '%.1f' % (bps / 1048576)
    return (v.replace('.', ',') if _idi in ('pt', 'pt-BR', 'es', 'it', 'id', 'ru') else v) + ' MB/s'


def por_icone(nome):
    try:
        if XApp is not None:
            icone.set_icon_name(nome)
        else:
            icone.set_from_icon_name(nome)
    except Exception:
        pass


def encurtar(n, maxi):
    if len(n) <= maxi:
        return n
    fim = min(10, maxi // 3)
    return n[:maxi - fim - 1] + '…' + n[-fim:]


def linha_ficheiro(f, maxi=48):
    # Nome do ficheiro a subir ou a descer (pedido do Bruno, 15/12), com % e «+N» se houver mais.
    if not f or not f.get('nome'):
        return ''
    extra = ''
    if f.get('pct') is not None:
        extra += ' (%s%%)' % f['pct']
    if f.get('mais'):
        extra += ' +%s' % f['mais']
    return '  ·  ' + encurtar(str(f['nome']), maxi - len(extra)) + extra


def mostrar_velocidade(v):
    modo, dica, rotulo = '', 'Teldra', ''
    if v:
        up, down = bool(v.get('ativoEnvio')), bool(v.get('ativoRececao'))
        modo = 'both' if up and down else 'up' if up else 'down' if down else ''
        fs = v.get('ficheiros') or {}
        partes, linhas = [], []
        if up or (v.get('pausaTelegram') and not down):
            partes.append('↑ ' + fmt_vel(v.get('envio')))
            linhas.append(partes[-1] + linha_ficheiro(fs.get('envio')))
        if down:
            partes.append('↓ ' + fmt_vel(v.get('rececao')))
            linhas.append(partes[-1] + linha_ficheiro(fs.get('rececao')))
        if partes:
            # Ao lado do ícone (Cinnamon) só a velocidade; os nomes ficam na dica.
            rotulo = '  '.join(partes)
            dica = 'Teldra\n' + '\n'.join(linhas)
        if v.get('pausaTelegram'):
            modo = modo or 'up'
            dica += '\n' + txt('Pausa pedida pelo Telegram', 'Paused by Telegram', '按 Telegram 要求暂停')
    if dica != _estado['dica']:
        _estado['dica'] = dica
        icone.set_tooltip_text(dica)
    if rotulo != _estado['rotulo'] and XApp is not None:
        _estado['rotulo'] = rotulo
        try:
            icone.set_label(rotulo)
        except Exception:
            pass
    if modo != _estado['modo']:
        _estado['modo'] = modo
        por_icone(ICONES[modo])


_resposta = {'em': time.monotonic(), 'ocupado': False}


def mostrar_estado(e):
    if e is not None:
        _resposta['em'] = time.monotonic()
        if not e.get('aSair'):
            mostrar_velocidade(e.get('velocidade'))
    elif time.monotonic() - _resposta['em'] > 10:
        dica = txt('Teldra (não responde...)', 'Teldra (not responding...)', 'Teldra（没有响应...）')
        if _estado['dica'] != dica:
            _estado['dica'] = dica
            icone.set_tooltip_text(dica)
    _resposta['ocupado'] = False
    return False


def vigiar():
    if not vivo():
        Gtk.main_quit()
        return False
    # Noutro fio, um pedido de cada vez: o menu nunca espera pelo servidor.
    if not _resposta['ocupado']:
        _resposta['ocupado'] = True
        threading.Thread(target=lambda: GLib.idle_add(mostrar_estado, pedir('/_api/janela/estado', 'GET', 5)), daemon=True).start()
    return True


GLib.timeout_add(1000, vigiar)
Gtk.main()
