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

[Languages]
Name: "pt"; MessagesFile: "compiler:Languages\Portuguese.isl"

[Types]
Name: "completa"; Description: "Completa (recomendada)"
Name: "minima"; Description: "Mínima (só o Teldra)"
Name: "escolher"; Description: "Escolher os componentes"; Flags: iscustom

[Components]
Name: "principal"; Description: "Teldra (obrigatório)"; Types: completa minima escolher; Flags: fixed
; WinFsp: marcado por omissão. Se já existir neste PC aparece como "já instalado" e fica como está
Name: "winfsp"; Description: "WinFsp (necessário para os discos no Explorador; sem ele só há o painel). Se foi o Teldra a instalá-lo, sai com a desinstalação do Teldra."; Types: completa; Check: not WinFspInstalado
Name: "winfspja"; Description: "WinFsp: já instalado neste PC (fica como está)"; Types: completa minima escolher; Flags: fixed; Check: WinFspInstalado
; Instalador leve (/DSemDeps=1): sem ffmpeg; uma reinstalação mantém o que já lá estiver
#ifndef SemDeps
Name: "ffmpeg"; Description: "FFmpeg (legendas embutidas, troca de áudio e vídeos que o navegador não lê). Sem ele, essas funções ficam desligadas."; Types: completa
#endif
; Desmarcado por omissão (não está em nenhum tipo): só entra se o escolheres
Name: "sotelra"; Description: "Modo só Teldra (opcional). Útil para PCs dedicados só ao Teldra, em que o resto do sistema não deve ter internet: atalhos no menu Iniciar cortam a internet a tudo (incluindo o Windows Update) menos ao Teldra. Fica desligado até o ligares."

[Tasks]
Name: "atalho"; Description: "Criar atalho no Ambiente de Trabalho"; GroupDescription: "Atalhos:"

[InstallDelete]
; A janela própria (Electron) saiu a 05/12: tira-a das instalações antigas
Type: filesandordirs; Name: "{app}\vendor\electron"
Type: filesandordirs; Name: "{app}\electron"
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
Name: "{group}\Parar o Teldra"; Filename: "{app}\Parar-Teldra-Windows.bat"; WorkingDir: "{app}"
Name: "{autodesktop}\Teldra"; Filename: "{app}\Iniciar-Teldra-Windows.bat"; WorkingDir: "{app}"; Tasks: atalho
Name: "{group}\Ligar modo só Teldra"; Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\scripts\modo-so-teldra.ps1"" -Ligar"; WorkingDir: "{app}"; Comment: "Corta a internet a todos os programas menos ao Teldra"; Components: sotelra
Name: "{group}\Desligar modo só Teldra"; Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\scripts\modo-so-teldra.ps1"" -Desligar"; WorkingDir: "{app}"; Comment: "Repõe a internet para todos os programas"; Components: sotelra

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
Filename: "msiexec.exe"; Parameters: "/i ""{app}\vendor\winfsp.msi"" /qn /norestart"; StatusMsg: "A instalar o WinFsp (necessário para o disco)..."; Components: winfsp; Flags: runhidden waituntilterminated
; Primeira execução feita aqui, escondida: o antivírus do Windows verifica o node.exe, o rclone.exe e os
; ficheiros de node_modules com a barra do instalador, e não com a consola preta do primeiro arranque
Filename: "{app}\node\node.exe"; Parameters: """{app}\scripts\preparar-arranque.js"""; WorkingDir: "{app}"; StatusMsg: "A preparar o primeiro arranque do Teldra (pode demorar um minuto)..."; Flags: runhidden waituntilterminated
Filename: "{app}\vendor\rclone.exe"; Parameters: "version"; WorkingDir: "{app}"; StatusMsg: "A preparar o primeiro arranque do Teldra (pode demorar um minuto)..."; Flags: runhidden waituntilterminated
; runasoriginaluser: arranca como o utilizador que abriu o instalador, nunca como administrador
; (dados em %LOCALAPPDATA% certo e discos visíveis no Explorador)
Filename: "{app}\Iniciar-Teldra-Windows.bat"; WorkingDir: "{app}"; Description: "Abrir o Teldra agora"; Flags: postinstall nowait skipifsilent shellexec runasoriginaluser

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
      else if SuppressibleMsgBox('Remover também o WinFsp?' + #13#10#13#10 +
                'O WinFsp já estava neste PC antes do Teldra e outros programas podem precisar dele.',
                mbConfirmation, MB_YESNO or MB_DEFBUTTON2, IDNO) = IDYES then
        RemoverWinFsp;
    end;
    Dados := ExpandConstant('{localappdata}\Teldra');
    if DirExists(Dados) then
      if MsgBox('Apagar também os dados do Teldra neste PC?' + #13#10#13#10 +
                'São as sessões do Telegram, a ligação ao Google Drive, as definições e a cache, em:' + #13#10 + Dados + #13#10#13#10 +
                'Os ficheiros guardados na nuvem não são apagados. Se escolher Não, voltam a ser usados se reinstalar.',
                mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES then
        DelTree(Dados, True, True, True);
  end;
end;
