; Instalador Windows do Teldra (Inno Setup 6).
; Não se compila à mão: corre Construir-Instaladores.bat (ou .sh no Linux), que prepara a pasta
; e chama o ISCC com /DAppVer, /DStage e /DSaida.
#ifndef AppVer
  #define AppVer "0.0.0"
#endif
#ifndef Stage
  #define Stage "dist\_stage-windows"
#endif
#ifndef Saida
  #define Saida "dist"
#endif

[Setup]
AppId={{6E0B6C1E-3D2F-4C49-9B0A-7E1D5A8C2F41}
AppName=Teldra
AppVersion={#AppVer}
AppVerName=Teldra {#AppVer}
AppPublisher=Bruno Bento
DefaultDirName={autopf}\Teldra
DefaultGroupName=Teldra
DisableProgramGroupPage=yes
PrivilegesRequired=admin
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir={#Saida}
#ifdef SemDeps
OutputBaseFilename=Teldra-Setup-{#AppVer}-light
#else
OutputBaseFilename=Teldra-Setup-{#AppVer}
#endif
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
UninstallDisplayName=Teldra {#AppVer}
UninstallDisplayIcon={app}\node\node.exe
CloseApplications=no
; Os atalhos e os dados são do utilizador que instala; sem isto o ISCC avisa sobre privilégios
UsedUserAreasWarning=no
; Mostra a escolha de idioma no início, já com o do Windows marcado
ShowLanguageDialog=auto

[Languages]
; O instalador escolhe sozinho pelo idioma do Windows (as 8 línguas do Teldra) e deixa mudar no início.
; O ChineseSimplified.isl (oficial do Inno Setup 6.5+) e o Indonesian.isl (não oficial, do repositório do Inno Setup) vão em idiomas\.
Name: "pt"; MessagesFile: "compiler:Languages\Portuguese.isl"
Name: "en"; MessagesFile: "compiler:Default.isl"
Name: "zh"; MessagesFile: "idiomas\ChineseSimplified.isl"
Name: "br"; MessagesFile: "compiler:Languages\BrazilianPortuguese.isl"
Name: "es"; MessagesFile: "compiler:Languages\Spanish.isl"
Name: "it"; MessagesFile: "compiler:Languages\Italian.isl"
Name: "id"; MessagesFile: "idiomas\Indonesian.isl"
Name: "ru"; MessagesFile: "compiler:Languages\Russian.isl"

[CustomMessages]
pt.TipoCompleta=Completa (recomendada)
en.TipoCompleta=Full (recommended)
zh.TipoCompleta=完整安装（推荐）
br.TipoCompleta=Completa (recomendada)
es.TipoCompleta=Completa (recomendada)
it.TipoCompleta=Completa (consigliata)
id.TipoCompleta=Lengkap (disarankan)
ru.TipoCompleta=Полная (рекомендуется)
pt.TipoMinima=Mínima (só o Teldra)
en.TipoMinima=Minimal (Teldra only)
zh.TipoMinima=最小安装（仅 Teldra）
br.TipoMinima=Mínima (só o Teldra)
es.TipoMinima=Mínima (solo Teldra)
it.TipoMinima=Minima (solo Teldra)
id.TipoMinima=Minimal (hanya Teldra)
ru.TipoMinima=Минимальная (только Teldra)
pt.TipoEscolher=Escolher os componentes
en.TipoEscolher=Choose the components
zh.TipoEscolher=选择组件
br.TipoEscolher=Escolher os componentes
es.TipoEscolher=Elegir los componentes
it.TipoEscolher=Scegli i componenti
id.TipoEscolher=Pilih komponen
ru.TipoEscolher=Выбрать компоненты
pt.CompPrincipal=Teldra (obrigatório)
en.CompPrincipal=Teldra (required)
zh.CompPrincipal=Teldra（必需）
br.CompPrincipal=Teldra (obrigatório)
es.CompPrincipal=Teldra (obligatorio)
it.CompPrincipal=Teldra (obbligatorio)
id.CompPrincipal=Teldra (wajib)
ru.CompPrincipal=Teldra (обязательно)
pt.CompWinFsp=WinFsp (necessário para os discos no Explorador; sem ele só há o painel). Se foi o Teldra a instalá-lo, sai com a desinstalação do Teldra.
en.CompWinFsp=WinFsp (needed for the disks in File Explorer; without it there is only the panel). If Teldra installed it, it is removed when Teldra is uninstalled.
zh.CompWinFsp=WinFsp（在资源管理器中显示磁盘所必需；没有它只能使用面板）。如果是由 Teldra 安装的，卸载 Teldra 时会一并移除。
br.CompWinFsp=WinFsp (necessário para os discos no Explorador de Arquivos; sem ele só há o painel). Se foi o Teldra que o instalou, ele sai junto com a desinstalação do Teldra.
es.CompWinFsp=WinFsp (necesario para los discos en el Explorador de archivos; sin él solo está el panel). Si lo instaló Teldra, se quita al desinstalar Teldra.
it.CompWinFsp=WinFsp (necessario per i dischi in Esplora file; senza, c'è solo il pannello). Se l'ha installato Teldra, viene rimosso quando si disinstalla Teldra.
id.CompWinFsp=WinFsp (diperlukan untuk disk di File Explorer; tanpanya hanya ada panel). Jika Teldra yang memasangnya, WinFsp ikut dihapus saat Teldra dilepas.
ru.CompWinFsp=WinFsp (нужен для дисков в Проводнике; без него будет только панель). Если его установил Teldra, он удаляется вместе с Teldra.
pt.CompWinFspJa=WinFsp: já instalado neste PC (fica como está)
en.CompWinFspJa=WinFsp: already installed on this PC (left as it is)
zh.CompWinFspJa=WinFsp：此电脑上已安装（保持不变）
br.CompWinFspJa=WinFsp: já instalado neste PC (fica como está)
es.CompWinFspJa=WinFsp: ya instalado en este PC (se queda como está)
it.CompWinFspJa=WinFsp: già installato su questo PC (resta com'è)
id.CompWinFspJa=WinFsp: sudah terpasang di PC ini (dibiarkan apa adanya)
ru.CompWinFspJa=WinFsp: уже установлен на этом ПК (остаётся как есть)
pt.CompFfmpeg=FFmpeg (legendas embutidas, troca de áudio e vídeos que o navegador não lê). Sem ele, essas funções ficam desligadas.
en.CompFfmpeg=FFmpeg (embedded subtitles, audio track switching and videos the browser cannot read). Without it, those features are off.
zh.CompFfmpeg=FFmpeg（内嵌字幕、切换音轨以及浏览器无法读取的视频）。没有它，这些功能将关闭。
br.CompFfmpeg=FFmpeg (legendas embutidas, troca de áudio e vídeos que o navegador não lê). Sem ele, essas funções ficam desligadas.
es.CompFfmpeg=FFmpeg (subtítulos incrustados, cambio de pista de audio y vídeos que el navegador no puede leer). Sin él, esas funciones quedan desactivadas.
it.CompFfmpeg=FFmpeg (sottotitoli incorporati, cambio traccia audio e video che il browser non legge). Senza, queste funzioni restano disattivate.
id.CompFfmpeg=FFmpeg (subtitle tertanam, ganti trek audio, dan video yang tidak bisa dibaca peramban). Tanpanya, fitur-fitur itu nonaktif.
ru.CompFfmpeg=FFmpeg (встроенные субтитры, смена звуковой дорожки и видео, которые браузер не читает). Без него эти функции отключены.
pt.CompSoTeldra=Modo só Teldra (opcional). Útil para PCs dedicados só ao Teldra, em que o resto do sistema não deve ter internet: atalhos no menu Iniciar cortam a internet a tudo (incluindo o Windows Update) menos ao Teldra. Fica desligado até o ligares.
en.CompSoTeldra=Teldra-only mode (optional). Useful for PCs dedicated to Teldra, where the rest of the system should not have internet: Start menu shortcuts cut the internet to everything (including Windows Update) except Teldra. It stays off until you turn it on.
zh.CompSoTeldra=仅 Teldra 模式（可选）。适用于专门运行 Teldra 的电脑，其余系统不应联网：开始菜单中的快捷方式会切断除 Teldra 以外所有程序（包括 Windows 更新）的网络。在你开启之前保持关闭。
br.CompSoTeldra=Modo só Teldra (opcional). Útil para PCs dedicados só ao Teldra, em que o resto do sistema não deve ter internet: atalhos no menu Iniciar cortam a internet de tudo (inclusive o Windows Update) menos do Teldra. Fica desligado até você ligar.
es.CompSoTeldra=Modo solo Teldra (opcional). Útil para PC dedicados a Teldra, donde el resto del sistema no debe tener internet: los accesos directos del menú Inicio cortan internet a todo (incluido Windows Update) excepto a Teldra. Queda desactivado hasta que lo actives.
it.CompSoTeldra=Modalità solo Teldra (facoltativa). Utile per PC dedicati a Teldra, in cui il resto del sistema non deve avere internet: i collegamenti nel menu Start tolgono internet a tutto (incluso Windows Update) tranne Teldra. Resta disattivata finché non la attivi.
id.CompSoTeldra=Mode hanya Teldra (opsional). Berguna untuk PC khusus Teldra, di mana sistem lainnya tidak boleh punya internet: pintasan di menu Start memutus internet untuk semua (termasuk Windows Update) kecuali Teldra. Tetap nonaktif sampai Anda menyalakannya.
ru.CompSoTeldra=Режим «только Teldra» (необязательно). Полезен для ПК, выделенных под Teldra, где остальная система не должна выходить в интернет: ярлыки в меню «Пуск» отключают интернет всему (включая Центр обновления Windows), кроме Teldra. Выключен, пока вы его не включите.
pt.TarefaAtalho=Criar atalho no Ambiente de Trabalho
en.TarefaAtalho=Create a desktop shortcut
zh.TarefaAtalho=在桌面创建快捷方式
br.TarefaAtalho=Criar atalho na Área de Trabalho
es.TarefaAtalho=Crear un acceso directo en el escritorio
it.TarefaAtalho=Crea un collegamento sul desktop
id.TarefaAtalho=Buat pintasan di desktop
ru.TarefaAtalho=Создать ярлык на рабочем столе
pt.GrupoAtalhos=Atalhos:
en.GrupoAtalhos=Shortcuts:
zh.GrupoAtalhos=快捷方式：
br.GrupoAtalhos=Atalhos:
es.GrupoAtalhos=Accesos directos:
it.GrupoAtalhos=Collegamenti:
id.GrupoAtalhos=Pintasan:
ru.GrupoAtalhos=Ярлыки:
pt.IconeParar=Parar o Teldra
en.IconeParar=Stop Teldra
zh.IconeParar=停止 Teldra
br.IconeParar=Parar o Teldra
es.IconeParar=Detener Teldra
it.IconeParar=Arresta Teldra
id.IconeParar=Hentikan Teldra
ru.IconeParar=Остановить Teldra
pt.IconeLigarSo=Ligar modo só Teldra
en.IconeLigarSo=Turn on Teldra-only mode
zh.IconeLigarSo=开启仅 Teldra 模式
br.IconeLigarSo=Ligar modo só Teldra
es.IconeLigarSo=Activar el modo solo Teldra
it.IconeLigarSo=Attiva la modalità solo Teldra
id.IconeLigarSo=Nyalakan mode hanya Teldra
ru.IconeLigarSo=Включить режим «только Teldra»
pt.IconeLigarSoNota=Corta a internet a todos os programas menos ao Teldra
en.IconeLigarSoNota=Cuts the internet to every program except Teldra
zh.IconeLigarSoNota=切断除 Teldra 以外所有程序的网络
br.IconeLigarSoNota=Corta a internet de todos os programas menos do Teldra
es.IconeLigarSoNota=Corta internet a todos los programas excepto a Teldra
it.IconeLigarSoNota=Toglie internet a tutti i programmi tranne Teldra
id.IconeLigarSoNota=Memutus internet untuk semua program kecuali Teldra
ru.IconeLigarSoNota=Отключает интернет всем программам, кроме Teldra
pt.IconeDesligarSo=Desligar modo só Teldra
en.IconeDesligarSo=Turn off Teldra-only mode
zh.IconeDesligarSo=关闭仅 Teldra 模式
br.IconeDesligarSo=Desligar modo só Teldra
es.IconeDesligarSo=Desactivar el modo solo Teldra
it.IconeDesligarSo=Disattiva la modalità solo Teldra
id.IconeDesligarSo=Matikan mode hanya Teldra
ru.IconeDesligarSo=Выключить режим «только Teldra»
pt.IconeDesligarSoNota=Repõe a internet para todos os programas
en.IconeDesligarSoNota=Restores the internet for every program
zh.IconeDesligarSoNota=恢复所有程序的网络
br.IconeDesligarSoNota=Devolve a internet para todos os programas
es.IconeDesligarSoNota=Devuelve internet a todos los programas
it.IconeDesligarSoNota=Ripristina internet per tutti i programmi
id.IconeDesligarSoNota=Memulihkan internet untuk semua program
ru.IconeDesligarSoNota=Возвращает интернет всем программам
pt.EstadoWinFsp=A instalar o WinFsp (necessário para o disco)...
en.EstadoWinFsp=Installing WinFsp (needed for the disk)...
zh.EstadoWinFsp=正在安装 WinFsp（磁盘所必需）...
br.EstadoWinFsp=Instalando o WinFsp (necessário para o disco)...
es.EstadoWinFsp=Instalando WinFsp (necesario para el disco)...
it.EstadoWinFsp=Installazione di WinFsp (necessario per il disco)...
id.EstadoWinFsp=Memasang WinFsp (diperlukan untuk disk)...
ru.EstadoWinFsp=Установка WinFsp (нужен для диска)...
pt.EstadoPreparar=A preparar o primeiro arranque do Teldra (pode demorar um minuto)...
en.EstadoPreparar=Preparing Teldra's first start (may take a minute)...
zh.EstadoPreparar=正在准备 Teldra 的首次启动（可能需要一分钟）...
br.EstadoPreparar=Preparando a primeira inicialização do Teldra (pode demorar um minuto)...
es.EstadoPreparar=Preparando el primer inicio de Teldra (puede tardar un minuto)...
it.EstadoPreparar=Preparazione del primo avvio di Teldra (può richiedere un minuto)...
id.EstadoPreparar=Menyiapkan mulai pertama Teldra (bisa memakan waktu semenit)...
ru.EstadoPreparar=Подготовка первого запуска Teldra (может занять минуту)...
pt.AbrirAgora=Abrir o Teldra agora
en.AbrirAgora=Open Teldra now
zh.AbrirAgora=立即打开 Teldra
br.AbrirAgora=Abrir o Teldra agora
es.AbrirAgora=Abrir Teldra ahora
it.AbrirAgora=Apri Teldra ora
id.AbrirAgora=Buka Teldra sekarang
ru.AbrirAgora=Открыть Teldra сейчас
pt.PerguntaWinFsp=Remover também o WinFsp?
en.PerguntaWinFsp=Also remove WinFsp?
zh.PerguntaWinFsp=同时移除 WinFsp？
br.PerguntaWinFsp=Remover também o WinFsp?
es.PerguntaWinFsp=¿Quitar también WinFsp?
it.PerguntaWinFsp=Rimuovere anche WinFsp?
id.PerguntaWinFsp=Hapus juga WinFsp?
ru.PerguntaWinFsp=Удалить также WinFsp?
pt.PerguntaWinFspNota=O WinFsp já estava neste PC antes do Teldra e outros programas podem precisar dele.
en.PerguntaWinFspNota=WinFsp was already on this PC before Teldra and other programs may need it.
zh.PerguntaWinFspNota=在安装 Teldra 之前，此电脑上就已有 WinFsp，其他程序可能需要它。
br.PerguntaWinFspNota=O WinFsp já estava neste PC antes do Teldra e outros programas podem precisar dele.
es.PerguntaWinFspNota=WinFsp ya estaba en este PC antes de Teldra y otros programas pueden necesitarlo.
it.PerguntaWinFspNota=WinFsp era già su questo PC prima di Teldra e altri programmi potrebbero averne bisogno.
id.PerguntaWinFspNota=WinFsp sudah ada di PC ini sebelum Teldra dan program lain mungkin membutuhkannya.
ru.PerguntaWinFspNota=WinFsp был на этом ПК ещё до Teldra, и он может быть нужен другим программам.
pt.PerguntaDados=Apagar também os dados do Teldra neste PC?
en.PerguntaDados=Also delete Teldra's data on this PC?
zh.PerguntaDados=同时删除此电脑上的 Teldra 数据？
br.PerguntaDados=Apagar também os dados do Teldra neste PC?
es.PerguntaDados=¿Borrar también los datos de Teldra en este PC?
it.PerguntaDados=Eliminare anche i dati di Teldra su questo PC?
id.PerguntaDados=Hapus juga data Teldra di PC ini?
ru.PerguntaDados=Удалить также данные Teldra на этом ПК?
pt.PerguntaDadosNota=São as sessões do Telegram, a ligação ao Google Drive, as definições e a cache, em:
en.PerguntaDadosNota=These are the Telegram sessions, the Google Drive connection, the settings and the cache, in:
zh.PerguntaDadosNota=包括 Telegram 会话、Google Drive 连接、设置和缓存，位于：
br.PerguntaDadosNota=São as sessões do Telegram, a conexão com o Google Drive, as configurações e o cache, em:
es.PerguntaDadosNota=Son las sesiones de Telegram, la conexión con Google Drive, los ajustes y la caché, en:
it.PerguntaDadosNota=Sono le sessioni di Telegram, il collegamento a Google Drive, le impostazioni e la cache, in:
id.PerguntaDadosNota=Ini adalah sesi Telegram, koneksi Google Drive, pengaturan, dan cache, di:
ru.PerguntaDadosNota=Это сеансы Telegram, подключение к Google Drive, настройки и кэш в папке:
pt.PerguntaDadosFim=Os ficheiros guardados na nuvem não são apagados. Se escolher Não, voltam a ser usados se reinstalar.
en.PerguntaDadosFim=Files stored in the cloud are not deleted. If you choose No, they are used again if you reinstall.
zh.PerguntaDadosFim=保存在云端的文件不会被删除。如果选择“否”，重新安装后会再次使用这些数据。
br.PerguntaDadosFim=Os arquivos salvos na nuvem não são apagados. Se escolher Não, eles voltam a ser usados se reinstalar.
es.PerguntaDadosFim=Los archivos guardados en la nube no se borran. Si eliges No, se vuelven a usar si reinstalas.
it.PerguntaDadosFim=I file salvati nel cloud non vengono eliminati. Se scegli No, verranno riutilizzati se reinstalli.
id.PerguntaDadosFim=File yang tersimpan di cloud tidak dihapus. Jika Anda memilih Tidak, data ini dipakai lagi saat memasang ulang.
ru.PerguntaDadosFim=Файлы в облаке не удаляются. Если выбрать «Нет», данные снова будут использованы при переустановке.

[Types]
Name: "completa"; Description: "{cm:TipoCompleta}"
Name: "minima"; Description: "{cm:TipoMinima}"
Name: "escolher"; Description: "{cm:TipoEscolher}"; Flags: iscustom

[Components]
Name: "principal"; Description: "{cm:CompPrincipal}"; Types: completa minima escolher; Flags: fixed
; WinFsp: marcado por omissão. Se já existir neste PC aparece como "já instalado" e fica como está
Name: "winfsp"; Description: "{cm:CompWinFsp}"; Types: completa; Check: not WinFspInstalado
Name: "winfspja"; Description: "{cm:CompWinFspJa}"; Types: completa minima escolher; Flags: fixed; Check: WinFspInstalado
; Instalador leve (/DSemDeps=1): sem ffmpeg; uma reinstalação mantém o que já lá estiver
#ifndef SemDeps
Name: "ffmpeg"; Description: "{cm:CompFfmpeg}"; Types: completa
#endif
; Desmarcado por omissão (não está em nenhum tipo): só entra se o escolheres
Name: "sotelra"; Description: "{cm:CompSoTeldra}"

[Tasks]
Name: "atalho"; Description: "{cm:TarefaAtalho}"; GroupDescription: "{cm:GrupoAtalhos}"

[InstallDelete]
; A janela própria (Electron) saiu a 05/12: tira-a das instalações antigas
Type: filesandordirs; Name: "{app}\vendor\electron"
Type: filesandordirs; Name: "{app}\electron"
; O abridor antigo dos atalhos do Google Drive (o Defender bloqueava-o) saiu a 07/12
Type: files; Name: "{app}\scripts\tipos-google\abrir-google.js"
; O _postinstall.js do es5-ext (o Dr.Web marca-o) deixou de ir no instalador: tira-o das versões anteriores
Type: files; Name: "{app}\node_modules\es5-ext\_postinstall.js"
; Se um componente deixar de ser escolhido numa reinstalação, sai
#ifndef SemDeps
Type: filesandordirs; Name: "{app}\vendor\ffmpeg"; Components: not ffmpeg
#endif

[Files]
Source: "{#Stage}\app\*"; DestDir: "{app}"; Flags: recursesubdirs createallsubdirs ignoreversion; Components: principal
#ifndef SemDeps
Source: "{#Stage}\ffmpeg\*"; DestDir: "{app}\vendor\ffmpeg"; Flags: recursesubdirs createallsubdirs ignoreversion; Components: ffmpeg
#endif

[Icons]
Name: "{group}\Teldra"; Filename: "{app}\Iniciar-Teldra-Windows.bat"; WorkingDir: "{app}"
Name: "{group}\{cm:IconeParar}"; Filename: "{app}\Parar-Teldra-Windows.bat"; WorkingDir: "{app}"
Name: "{autodesktop}\Teldra"; Filename: "{app}\Iniciar-Teldra-Windows.bat"; WorkingDir: "{app}"; Tasks: atalho
Name: "{group}\{cm:IconeLigarSo}"; Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\scripts\modo-so-teldra.ps1"" -Ligar"; WorkingDir: "{app}"; Comment: "{cm:IconeLigarSoNota}"; Components: sotelra
Name: "{group}\{cm:IconeDesligarSo}"; Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\scripts\modo-so-teldra.ps1"" -Desligar"; WorkingDir: "{app}"; Comment: "{cm:IconeDesligarSoNota}"; Components: sotelra

[Registry]
; Tipos de documentos da Google (.gsheet, .gdoc...) que o Teldra regista quando a app oficial não está: saem ao desinstalar.
Root: HKCU; Subkey: "Software\Classes\Teldra.gdoc"; Flags: uninsdeletekey dontcreatekey
Root: HKCU; Subkey: "Software\Classes\Teldra.gsheet"; Flags: uninsdeletekey dontcreatekey
Root: HKCU; Subkey: "Software\Classes\Teldra.gslides"; Flags: uninsdeletekey dontcreatekey
Root: HKCU; Subkey: "Software\Classes\Teldra.gform"; Flags: uninsdeletekey dontcreatekey
Root: HKCU; Subkey: "Software\Classes\Teldra.gdraw"; Flags: uninsdeletekey dontcreatekey
Root: HKCU; Subkey: "Software\Classes\Teldra.gsite"; Flags: uninsdeletekey dontcreatekey
Root: HKCU; Subkey: "Software\Classes\Teldra.gmap"; Flags: uninsdeletekey dontcreatekey
Root: HKCU; Subkey: "Software\Classes\Teldra.gscript"; Flags: uninsdeletekey dontcreatekey
Root: HKCU; Subkey: "Software\Classes\Teldra.gjam"; Flags: uninsdeletekey dontcreatekey
Root: HKCU; Subkey: "Software\Classes\Teldra.gtable"; Flags: uninsdeletekey dontcreatekey
Root: HKCU; Subkey: "Software\Classes\Teldra.glink"; Flags: uninsdeletekey dontcreatekey
; Marca que foi o Teldra a instalar o WinFsp: a desinstalação do Teldra remove-o sem perguntar
Root: HKLM; Subkey: "Software\Teldra"; ValueType: dword; ValueName: "WinFspPeloTeldra"; ValueData: 1; Components: winfsp; Flags: uninsdeletevalue uninsdeletekeyifempty

[Run]
; O WinFsp só se instala se ainda não existir (outros programas podem já o ter posto)
Filename: "msiexec.exe"; Parameters: "/i ""{app}\vendor\winfsp.msi"" /qn /norestart"; StatusMsg: "{cm:EstadoWinFsp}"; Components: winfsp; Flags: runhidden waituntilterminated
; Primeira execução feita aqui, escondida: o antivírus do Windows verifica o node.exe, o rclone.exe e os
; ficheiros de node_modules com a barra do instalador, e não com a consola preta do primeiro arranque
Filename: "{app}\node\node.exe"; Parameters: """{app}\scripts\preparar-arranque.js"""; WorkingDir: "{app}"; StatusMsg: "{cm:EstadoPreparar}"; Flags: runhidden waituntilterminated
Filename: "{app}\vendor\rclone.exe"; Parameters: "version"; WorkingDir: "{app}"; StatusMsg: "{cm:EstadoPreparar}"; Flags: runhidden waituntilterminated
; Transmitir para a TV (Chromecast/DLNA): a TV vai buscar o ficheiro ao Teldra (porta 8390), por isso o node.exe
; tem de receber ligações na rede privada. Apaga primeiro a regra antiga (reinstalação) para não duplicar.
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""Teldra - transmitir para a TV"""; Flags: runhidden waituntilterminated
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall add rule name=""Teldra - transmitir para a TV"" dir=in action=allow program=""{app}\node\node.exe"" enable=yes profile=private,domain"; StatusMsg: "{cm:EstadoPreparar}"; Flags: runhidden waituntilterminated
; runasoriginaluser: arranca como o utilizador que abriu o instalador, nunca como administrador
; (dados em %LOCALAPPDATA% certo e discos visíveis no Explorador)
Filename: "{app}\Iniciar-Teldra-Windows.bat"; WorkingDir: "{app}"; Description: "{cm:AbrirAgora}"; Flags: postinstall nowait skipifsilent shellexec runasoriginaluser
; Atualização pedida pelo próprio Teldra (/SILENT /ATUALIZACAO): volta a abrir o Teldra no fim, sem perguntar
Filename: "{app}\Iniciar-Teldra-Windows.bat"; WorkingDir: "{app}"; Flags: nowait shellexec runasoriginaluser; Check: EmAtualizacao

[UninstallRun]
; Se o modo só Teldra estiver ligado, repõe a Firewall antes de tirar os ficheiros
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\scripts\modo-so-teldra.ps1"" -Desligar -Silencioso"; Flags: runhidden waituntilterminated; RunOnceId: "ModoSoTeldra"
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\scripts\parar-windows.ps1"""; Flags: runhidden waituntilterminated; RunOnceId: "PararTeldra"
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""Teldra - transmitir para a TV"""; Flags: runhidden waituntilterminated; RunOnceId: "FirewallTransmitir"

[UninstallDelete]
; Atalho do arranque automático criado pela própria app (Definições)
Type: files; Name: "{userstartup}\Teldra.lnk"

[Code]
{ O Teldra abre o instalador com /ATUALIZACAO quando o utilizador aceita atualizar (src/atualizacoes.js) }
function EmAtualizacao: Boolean;
var
  I: Integer;
begin
  Result := False;
  for I := 1 to ParamCount do
    if CompareText(ParamStr(I), '/ATUALIZACAO') = 0 then
      Result := True;
end;

function WinFspInstalado: Boolean;
begin
  Result := FileExists(ExpandConstant('{commonpf32}\WinFsp\bin\winfsp-x64.dll'))
         or FileExists(ExpandConstant('{commonpf64}\WinFsp\bin\winfsp-x64.dll'));
end;

{ Antes de atualizar, pára o Teldra que estiver a correr a partir desta pasta }
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Codigo: Integer;
  Script: String;
begin
  Result := '';
  Script := ExpandConstant('{app}\scripts\parar-windows.ps1');
  if FileExists(Script) then
    Exec('powershell.exe', '-NoProfile -ExecutionPolicy Bypass -File "' + Script + '"', '', SW_HIDE, ewWaitUntilTerminated, Codigo);
end;

var
  WinFspPeloTeldra: Boolean;

{ Código de produto do WinFsp (MSI) a partir das entradas de desinstalação do Windows; vazio se não houver }
function ProdutoWinFsp: String;
var
  Chaves: TArrayOfString;
  Raizes: array[0..1] of String;
  I, J: Integer;
  Nome: String;
begin
  Result := '';
  Raizes[0] := 'SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall';
  Raizes[1] := 'SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall';
  for J := 0 to 1 do
    if RegGetSubkeyNames(HKLM, Raizes[J], Chaves) then
      for I := 0 to GetArrayLength(Chaves) - 1 do
        if RegQueryStringValue(HKLM, Raizes[J] + '\' + Chaves[I], 'DisplayName', Nome) then
          if (Pos('WinFsp', Nome) = 1) and (Copy(Chaves[I], 1, 1) = '{') then
          begin
            Result := Chaves[I];
            exit;
          end;
end;

procedure RemoverWinFsp;
var
  Produto: String;
  Codigo: Integer;
begin
  Produto := ProdutoWinFsp;
  if Produto <> '' then
    Exec('msiexec.exe', '/x ' + Produto + ' /qn /norestart', '', SW_HIDE, ewWaitUntilTerminated, Codigo);
end;

{ Desinstalação: o WinFsp sai sem perguntar se foi o Teldra a instalá-lo; se já existia, pergunta (Não por omissão).
  No fim pergunta se apaga os dados. Por omissão: Não. }
procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  Dados: String;
  Marca: Cardinal;
begin
  if CurUninstallStep = usUninstall then
    { lê a marca antes de o desinstalador apagar o registo }
    WinFspPeloTeldra := RegQueryDWordValue(HKLM, 'Software\Teldra', 'WinFspPeloTeldra', Marca) and (Marca = 1);
  if CurUninstallStep = usPostUninstall then
  begin
    if WinFspInstalado then
    begin
      if WinFspPeloTeldra then
        RemoverWinFsp
      else if SuppressibleMsgBox(CustomMessage('PerguntaWinFsp') + #13#10#13#10 +
                CustomMessage('PerguntaWinFspNota'),
                mbConfirmation, MB_YESNO or MB_DEFBUTTON2, IDNO) = IDYES then
        RemoverWinFsp;
    end;
    Dados := ExpandConstant('{localappdata}\Teldra');
    if DirExists(Dados) then
      if MsgBox(CustomMessage('PerguntaDados') + #13#10#13#10 +
                CustomMessage('PerguntaDadosNota') + #13#10 + Dados + #13#10#13#10 +
                CustomMessage('PerguntaDadosFim'),
                mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES then
        DelTree(Dados, True, True, True);
  end;
end;
