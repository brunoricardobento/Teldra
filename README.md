# Teldra

**O Teldra monta os teus canais do Telegram e o teu Google Drive como discos no Windows e no Linux.** Abres o Explorador (ou o gestor de ficheiros do Linux) e trabalhas com os ficheiros como se estivessem no PC. Tem também um painel no navegador para navegar, ver vídeos com legendas, ouvir música e editar documentos.

É compatível com o formato da app TeleDrive (Android e Windows): os ficheiros que envias no telemóvel aparecem no PC e vice-versa, incluindo os cifrados.

*English version: [README.en.md](README.en.md)*

> O Teldra é um projeto independente. Não tem qualquer ligação ao Telegram, à Google nem aos autores do TeleDrive.

## O que faz

- **Discos no sistema:** cada disco do Telegram aparece com o seu nome (por omissão na letra `T:`) e o Google Drive em `G:\O meu disco`. No Linux ficam em `~/Nome do disco` e `~/Google Drive`.
- **Telegram (formato TeleDrive):** subpastas, ficheiros acima de 2 GB em fatias, Favoritos, Reciclagem de 30 dias, vários discos (um por canal) e proteção contra os limites do Telegram (FloodWait).
- **Encriptação compatível com o TeleDrive:** a mesma frase de recuperação abre os ficheiros no telemóvel e no PC. Chave opcional própria por disco.
- **Google Drive em tempo real:** alterações feitas no navegador ou no telemóvel aparecem em segundos; documentos da Google aparecem como atalhos.
- **Painel:** vistas Detalhes, Miniaturas e Ícones, arrastar e largar (também entre o Telegram e o Drive), leitor de vídeo e música com legendas, editor de documentos, abrir no VLC.
- **Sincronizar pastas** do PC com um disco do Teldra (Espelho ou Atualizar), com comparação antes de enviar.

O guia completo está em [01_Atual/GUIA-DE-USO.md](01_Atual/GUIA-DE-USO.md).

## Instalar

Descarrega a última versão em **[Releases](../../releases)**.

- **Windows 10/11:** corre `Teldra-Setup-<versão>.exe`. O instalador traz o Node.js, o rclone, o WinFsp (para a letra de disco) e, se quiseres, o ffmpeg.
- **Linux (Debian, Ubuntu e derivados):**
  ```
  sudo apt install ./teldra_<versão>_amd64.deb ./teldra-ffmpeg_<versão>_amd64.deb
  ```
  O segundo pacote é opcional (legendas embutidas, miniaturas de vídeo e conversão).

Também podes correr a partir do código: instala o Node.js 18 ou mais recente, entra em `01_Atual`, corre `npm install` e depois `Iniciar-Teldra-Windows.bat` ou `./Instalar-Linux.sh`.

## Primeiro arranque: as tuas credenciais

O Teldra **não traz credenciais de ninguém**. Cada pessoa usa as suas:

- **Telegram:** cria um `api_id` e um `api_hash` em [my.telegram.org](https://my.telegram.org) (App title à tua escolha, sem a palavra «Telegram»). Mete-os em **Definições → Telegram** e entra por código QR ou pelo telefone. A tua sessão fica só no teu PC.
- **Google Drive:** o botão «Entrar com a conta Google» funciona logo, mas usa o acesso partilhado do rclone, que a Google vai limitar a partir de 1 de abril de 2027. Recomendamos criar a tua própria credencial OAuth: o separador **Definições → Google Drive** tem o passo a passo.

Os dados (sessão, tokens, chaves de encriptação, definições) ficam em `%LOCALAPPDATA%\Teldra` no Windows e em `~/.local/share/teldra` no Linux. Nada é enviado para outro lado além do Telegram e da Google.

## Apoiar o projeto

O Teldra é grátis e de código aberto. Se te dá jeito e quiseres ajudar a mantê-lo, podes contribuir em:

**[☕ ko-fi.com/teldra](https://ko-fi.com/teldra)** (cartão ou PayPal, sem precisares de conta)

## Origem e créditos

O Teldra começou como um fork do **Xerife TeleDisco** 0.9.2, da Xerife Tech ([t.me/xerifetech](https://t.me/xerifetech)), distribuído sob a licença MIT. Desde então foi muito modificado e alargado: Google Drive, vários discos, encriptação, painel, leitor, sincronização, instaladores para Windows e Linux, e uma cache que já não enche o disco. Partes do código do Telegram ainda descendem do original.

Usa também o formato da app **TeleDrive** ([github.com/Mahmud0808/TeleDrive](https://github.com/Mahmud0808/TeleDrive), Apache 2.0), reimplementado de raiz para ser compatível com ela, incluindo a encriptação. Obrigado a ambos os projetos.

## Licença

O Teldra é distribuído sob a [licença MIT](LICENSE). Os instaladores incluem programas de terceiros com as suas próprias licenças (Node.js, rclone, WinFsp e ffmpeg): ver [AVISOS-DE-TERCEIROS.md](AVISOS-DE-TERCEIROS.md).
