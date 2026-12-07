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
OutputBaseFilename=Teldra-Setup-{#AppVer}-leve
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
; O instalador escolhe sozinho pelo idioma do Windows (português ou inglês) e deixa mudar no início
Name: "pt"; MessagesFile: "compiler:Languages\Portuguese.isl"
Name: "en"; MessagesFile: "compiler:Default.isl"

[CustomMessages]
pt.TipoCompleta=Completa (recomendada)
en.TipoCompleta=Full (recommended)
pt.TipoMinima=Mínima (só o Teldra)
en.TipoMinima=Minimal (Teldra only)
pt.TipoEscolher=Escolher os componentes
en.TipoEscolher=Choose the components
pt.CompPrincipal=Teldra (obrigatório)
en.CompPrincipal=Teldra (required)
pt.CompWinFsp=WinFsp (necessário para os discos no Explorador; sem ele só há o painel). Se foi o Teldra a instalá-lo, sai com a desinstalação do Teldra.
en.CompWinFsp=WinFsp (needed for the disks in File Explorer; without it there is only the panel). If Teldra installed it, it is removed when Teldra is uninstalled.
pt.CompWinFspJa=WinFsp: já instalado neste PC (fica como está)
en.CompWinFspJa=WinFsp: already installed on this PC (left as it is)
pt.CompFfmpeg=FFmpeg (legendas embutidas, troca de áudio e vídeos que o navegador não lê). Sem ele, essas funções ficam desligadas.
en.CompFfmpeg=FFmpeg (embedded subtitles, audio track switching and videos the browser cannot read). Without it, those features are off.
pt.CompSoTeldra=Modo só Teldra (opcional). Útil para PCs dedicados só ao Teldra, em que o resto do sistema não deve ter internet: atalhos no menu Iniciar cortam a internet a tudo (incluindo o Windows Update) menos ao Teldra. Fica desligado até o ligares.
en.CompSoTeldra=Teldra-only mode (optional). Useful for PCs dedicated to Teldra, where the rest of the system should not have internet: Start menu shortcuts cut the internet to everything (including Windows Update) except Teldra. It stays off until you turn it on.
pt.TarefaAtalho=Criar atalho no Ambiente de Trabalho
en.TarefaAtalho=Create a desktop shortcut
pt.GrupoAtalhos=Atalhos:
en.GrupoAtalhos=Shortcuts:
pt.IconeParar=Parar o Teldra
en.IconeParar=Stop Teldra
pt.IconeLigarSo=Ligar modo só Teldra
en.IconeLigarSo=Turn on Teldra-only mode
pt.IconeLigarSoNota=Corta a internet a todos os programas menos ao Teldra
en.IconeLigarSoNota=Cuts the internet to every program except Teldra
pt.IconeDesligarSo=Desligar modo só Teldra
en.IconeDesligarSo=Turn off Teldra-only mode
pt.IconeDesligarSoNota=Repõe a internet para todos os programas
en.IconeDesligarSoNota=Restores the internet for every program
pt.EstadoWinFsp=A instalar o WinFsp (necessário para o disco)...
en.EstadoWinFsp=Installing WinFsp (needed for the disk)...
pt.EstadoPreparar=A preparar o primeiro arranque do Teldra (pode demorar um minuto)...
en.EstadoPreparar=Preparing Teldra's first start (may take a minute)...
pt.AbrirAgora=Abrir o Teldra agora
en.AbrirAgora=Open Teldra now
pt.PerguntaWinFsp=Remover também o WinFsp?
en.PerguntaWinFsp=Also remove WinFsp?
pt.PerguntaWinFspNota=O WinFsp já estava neste PC antes do Teldra e outros programas podem precisar dele.
en.PerguntaWinFspNota=WinFsp was already on this PC before Teldra and other programs may need it.
pt.PerguntaDados=Apagar também os dados do Teldra neste PC?
en.PerguntaDados=Also delete Teldra's data on this PC?
pt.PerguntaDadosNota=São as sessões do Telegram, a ligação ao Google Drive, as definições e a cache, em:
en.PerguntaDadosNota=These are the Telegram sessions, the Google Drive connection, the settings and the cache, in:
pt.PerguntaDadosFim=Os ficheiros guardados na nuvem não são apagados. Se escolher Não, voltam a ser usados se reinstalar.
en.PerguntaDadosFim=Files stored in the cloud are not deleted. If you choose No, they are used again if you reinstall.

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
; runasoriginaluser: arranca como o utilizador que abriu o instalador, nunca como administrador
; (dados em %LOCALAPPDATA% certo e discos visíveis no Explorador)
Filename: "{app}\Iniciar-Teldra-Windows.bat"; WorkingDir: "{app}"; Description: "{cm:AbrirAgora}"; Flags: postinstall nowait skipifsilent shellexec runasoriginaluser

[UninstallRun]
; Se o modo só Teldra estiver ligado, repõe a Firewall antes de tirar os ficheiros
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\scripts\modo-so-teldra.ps1"" -Desligar -Silencioso"; Flags: runhidden waituntilterminated; RunOnceId: "ModoSoTeldra"
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\scripts\parar-windows.ps1"""; Flags: runhidden waituntilterminated; RunOnceId: "PararTeldra"

[UninstallDelete]
; Atalho do arranque automático criado pela própria app (Definições)
Type: files; Name: "{userstartup}\Teldra.lnk"

[Code]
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
