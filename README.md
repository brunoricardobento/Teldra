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
- **Painel:** vistas Detalhes, Miniaturas e Ícones, com miniaturas de fotografias, fotogramas de vídeos, capas de música e pré-visualização de documentos. Arrastar e largar (também entre o Telegram e o Drive), seleção por área, leitor de vídeo e música com legendas, editor de documentos, abrir no VLC.
- **Português e inglês:** a interface muda de língua nas Definições.
- **Sincronizar pastas** do PC com um disco do Teldra (Espelho ou Atualizar), com comparação antes de enviar.

O guia completo está em [01_Atual/GUIA-DE-USO.md](01_Atual/GUIA-DE-USO.md).

## Capturas

| | |
|---|---|
| ![Fotografias em miniaturas](docs/screenshots/01-miniaturas-imagens.png)<br><sub>Fotografias em miniaturas, direto do Telegram</sub> | ![Vídeos](docs/screenshots/02-videos.png)<br><sub>Vídeos com fotogramas como miniatura</sub> |
| ![Leitor de vídeo](docs/screenshots/03-leitor-video-legendas.png)<br><sub>Leitor de vídeo com legendas .srt e menu de estilo</sub> | ![Leitor de música](docs/screenshots/05-leitor-musica.png)<br><sub>Leitor de música com capa, artista e lista</sub> |
| ![Documentos](docs/screenshots/06-documentos.png)<br><sub>Documentos com pré-visualização do texto</sub> | ![Encriptação](docs/screenshots/08-encriptacao-duas-chaves.png)<br><sub>Chave TeleDrive partilhada e Chave Teldra por disco</sub> |
| ![Músicas](docs/screenshots/04-musica.png)<br><sub>Músicas com capas</sub> | ![Menu do clique direito](docs/screenshots/09-menu-contexto.png)<br><sub>Menu do clique direito</sub> |

<sub>Conteúdo de exemplo: filmes abertos da Blender Foundation (CC BY 3.0), música de Kevin MacLeod (incompetech.com, CC BY 3.0) e Musopen (domínio público), fotografias CC0 da Wikimedia Commons.</sub>

## Instalar

Descarrega a última versão em **[Releases](../../releases)**.

- **Windows 10/11:** corre `Teldra-Setup-<versão>.exe`. O instalador traz o Node.js, o rclone, o WinFsp (para a letra de disco) e, se quiseres, o ffmpeg.
- **Linux (Debian, Ubuntu e derivados):**
  ```
  sudo apt install ./teldra_<versão>_amd64.deb ./teldra-ffmpeg_<versão>_amd64.deb
  ```
  O segundo pacote é opcional (legendas embutidas, miniaturas de vídeo e conversão).

> **Aviso do Windows (SmartScreen):** o instalador ainda não tem assinatura digital, que é paga. Por isso o Windows pode mostrar «O Windows protegeu o computador». Carrega em **Mais informações** e depois em **Executar mesmo assim**. O código está todo aqui, e cada release diz como foi construída.

Também podes correr a partir do código: instala o Node.js 18 ou mais recente, entra em `01_Atual`, corre `npm install` e depois `Iniciar-Teldra-Windows.bat` ou `./Instalar-Linux.sh`.

## Primeiro arranque: as tuas credenciais

O Teldra **não traz credenciais de ninguém**. Cada pessoa usa as suas:

- **Telegram:** cria um `api_id` e um `api_hash` em [my.telegram.org](https://my.telegram.org) (App title à tua escolha, sem a palavra «Telegram»). Mete-os em **Definições → Telegram** e entra por código QR ou pelo telefone. A tua sessão fica só no teu PC.
- **Google Drive:** o botão «Entrar com a conta Google» funciona logo, mas usa o acesso partilhado do rclone, que a Google vai limitar a partir de 1 de abril de 2027. Recomendamos criar a tua própria credencial OAuth: o separador **Definições → Google Drive** tem o passo a passo.

Os dados (sessão, tokens, chaves de encriptação, definições) ficam em `%LOCALAPPDATA%\Teldra` no Windows e em `~/.local/share/teldra` no Linux. Nada é enviado para outro lado além do Telegram e da Google.

## Teldra e Xerife TeleDisco

O Teldra nasceu do Xerife TeleDisco (ver [Origem e créditos](#origem-e-créditos)). O que mudou:

| | Xerife TeleDisco 0.9.2 | Teldra |
|---|---|---|
| Sistemas | Windows | Windows e Linux |
| Pastas | Cada pasta é uma conversa do Telegram | Subpastas a sério, no formato do TeleDrive (abrem no telemóvel) |
| Cache do disco | Até 10 GB, guardada 7 dias | 1 GB e 5 minutos por omissão, com limpeza automática e botão para limpar |
| Apagar | Pelo disco, muito lento | Vai para a Reciclagem do Teldra (30 dias), pelo disco ou pelo painel |
| Google Drive | Não | Sim, em tempo real, também como disco |
| Encriptação | Não | Compatível com a do TeleDrive, com chave opcional por disco |
| Leitor e painel | Miniaturas só no Explorador do Windows; sem leitor | Painel próprio com miniaturas, leitor de vídeo com legendas e de música com capas |
| Sincronizar pastas | Não | Sim (Espelho ou Atualizar), com comparação antes |
| Língua | Português do Brasil | Português de Portugal e inglês |

## Apoiar o projeto

O Teldra é grátis e de código aberto. Se te dá jeito e quiseres ajudar a mantê-lo, podes contribuir em:

**[☕ ko-fi.com/teldra](https://ko-fi.com/teldra)** (cartão ou PayPal, sem precisares de conta)

## Origem e créditos

O Teldra começou como um fork do **Xerife TeleDisco** 0.9.2, da Xerife Tech ([t.me/xerifetech](https://t.me/xerifetech)), distribuído sob a licença MIT. Desde então foi muito modificado e alargado: Google Drive, vários discos, encriptação, painel, leitor, sincronização, instaladores para Windows e Linux, e uma cache que já não enche o disco. Partes do código do Telegram ainda descendem do original.

Usa também o formato da app **TeleDrive** ([github.com/Mahmud0808/TeleDrive](https://github.com/Mahmud0808/TeleDrive), Apache 2.0), reimplementado de raiz para ser compatível com ela, incluindo a encriptação. Obrigado a ambos os projetos.

## Licença

O Teldra é distribuído sob a [licença MIT](LICENSE). Os instaladores incluem programas de terceiros com as suas próprias licenças (Node.js, rclone, WinFsp e ffmpeg): ver [AVISOS-DE-TERCEIROS.md](AVISOS-DE-TERCEIROS.md).
