# Teldra

**O teu Google Drive e os teus canais do Telegram como discos no Linux e no Windows. Num só programa, gratuito e de código aberto.**

O Teldra é um cliente do Google Drive que monta o Drive como uma unidade do sistema, como faz o Google Drive para computador oficial, mas também no **Linux**, onde a Google nunca lançou o seu. As alterações feitas no navegador ou no telemóvel aparecem no disco em segundos. No mesmo programa, os teus canais do Telegram passam a ser discos com espaço ilimitado, compatíveis com a app TeleDrive.

*English version: [README.en.md](README.en.md)*

> O Teldra é um projeto independente. Não tem qualquer ligação ao Telegram, à Google nem aos autores do TeleDrive.

## Porquê o Teldra

A Google tem o Google Drive para computador no Windows e no macOS, mas **nunca o fez para Linux**. Até aqui, quem usa Linux e queria o Drive como um disco normal tinha de escolher entre:

- **ferramentas de linha de comandos** como o `rclone mount` ou o `google-drive-ocamlfuse`, poderosas mas difíceis de configurar e de manter a funcionar no dia a dia;
- **as contas online do GNOME ou do KDE**, que mostram o Drive no gestor de ficheiros mas não como um disco que todos os programas consigam usar, e ficam lentas em pastas grandes;
- **programas de código fechado**, uns pagos (como o Insync) e outros gratuitos só para uso pessoal (como o ExpanDrive).

O Teldra preenche esse espaço: **um programa com janela, instalador `.deb`, gratuito e aberto**, que monta o Drive em `~/Google Drive` e o mantém atualizado com o motor de alterações da própria Google (`changes.list`). Sem ficheiros de configuração nem comandos, com um índice próprio da árvore do Drive para as pastas grandes abrirem logo, e com o mesmo programa e a mesma interface no Windows.

E não é só o Drive. O Teldra junta num só programa coisas que antes pediam várias aplicações:

- **Google Drive** como disco, em tempo real, com os documentos da Google como atalhos.
- **Telegram** como disco, com espaço ilimitado, subpastas e ficheiros acima de 2 GB.
- **Encriptação** compatível com a app TeleDrive (Android e Windows).
- **Leitor de vídeo e de música** com legendas, capas e miniaturas, direto da nuvem.
- **Editor de documentos** e **sincronização de pastas** do PC com a nuvem.
- **Arrastar entre o Telegram e o Drive**, no mesmo painel.
- **Transmitir para a TV** (Chromecast e DLNA), com legendas e conversão para MP4 dos vídeos que a TV não lê.

## Se usas o rclone para sincronizar o Drive

No Linux, o conselho que se encontra em todo o lado é sincronizar o Drive com o `rclone sync` ou o `rclone bisync`. Funciona, mas o rclone é uma ferramenta de transferência, não um cliente de drive, e quem trabalha em vários computadores acaba por dar com estes problemas:

- **Sincronizar é um comando de que te tens de lembrar.** Entre duas execuções os computadores afastam-se, e quanto mais tempo passa mais perigosa fica a seguinte.
- **O `sync` apaga por desenho.** Corrido a partir de um portátil que esteve semanas desligado, apaga no Drive tudo o que esse portátil não tem. Entre «atualizar» e «apagar» vai uma palavra no comando, sem aviso.
- **Não há árbitro.** Com vários sítios a escrever, ganha o último comando a correr.
- **Os conflitos ficam adiados.** O bisync cria `ficheiro.docx.conflict1`, depois `.conflict2.conflict1`, e nada avisa. Acumulam-se durante meses.
- **O estado do bisync parte-se.** Fechar a tampa ou perder a rede a meio obriga a um `--resync`, que é precisamente onde se perdem ficheiros.
- **A versão das distribuições fica para trás.** Instalar uma mais recente à mão não chega: a próxima atualização do sistema repõe a antiga.
- **Opções obrigatórias que só se descobrem depois do estrago**, como `--drive-skip-gdocs`, `--disable ListR` e `--tpslimit`.
- **Cópia completa em cada computador**, mesmo que só abras uns poucos ficheiros por mês.

O resultado pode ser um dia inteiro a comparar versões e a recuperar ficheiros à mão, quando se dá por isso a tempo.

### O que muda com o Teldra

| Com o `rclone sync` / `bisync` | Com o Teldra |
|---|---|
| Sincronizar é um comando que tens de correr | Gravar o ficheiro é enviá-lo: sobe para o Drive em segundos |
| `sync` apaga o que a origem não tem | Não há nenhum comando destrutivo para correr. A sincronização de pastas, se a usares, mostra tudo o que vai mudar antes de mexer |
| Vários sítios a escrever, sem árbitro | O Drive é sempre a referência. O que mudas noutro sítio aparece no disco em 15 segundos |
| `.conflict1`, `.conflict2.conflict1` acumulados | Não cria cópias `.conflict`. Se gravares por cima, o Drive guarda as versões anteriores, e ao copiar por cima o Teldra pergunta o que fazer |
| Listagens do bisync que se corrompem | Não há listagens para corromper. O índice local refaz-se sozinho a partir do Drive |
| Versão antiga que o `apt` repõe | O Teldra traz a sua própria cópia do rclone (só para montar o disco), que as atualizações do sistema não tocam |
| Opções do Drive a descobrir por tentativa | Tratadas pelo programa: documentos da Google como atalhos, pastas grandes listadas sem falhas, limites da API respeitados |
| Projeto no Google Cloud para ter quota própria | Entras com um botão. Para teres quota só tua, o programa mostra o passo a passo e importa o ficheiro da credencial |
| Nenhum sinal do que está por enviar | A fila de envios aparece no painel do Teldra |
| Cópia completa em cada computador | Vês tudo e só descarregas o que abres, com uma cache pequena que se limpa sozinha |

## O Teldra e as alternativas

| | Google Drive para computador | rclone mount / google-drive-ocamlfuse | Contas online GNOME/KDE | **Teldra** |
|---|---|---|---|---|
| Linux | Não | Sim | Sim | **Sim** |
| Windows | Sim | Sim | Não | **Sim** |
| Disco que todos os programas usam | Sim | Sim | Parcial | **Sim** |
| Programa com janela, sem linha de comandos | Sim | Não | Sim | **Sim** |
| Alterações feitas noutro lado aparecem | Em segundos | Cerca de 1 minuto | Ao reabrir a pasta | **15 s** (credencial própria) |
| Telegram como disco | Não | Não | Não | **Sim** |
| Leitor de vídeo e música, miniaturas | Não | Não | Não | **Sim** |
| Gratuito e de código aberto | Grátis, fechado | Sim | Sim | **Sim** |

## Tudo o que faz

- **Discos no sistema:** cada disco do Telegram aparece com o seu nome (por omissão na letra `T:`) e o Google Drive em `G:\O meu disco`. No Linux ficam em `~/Nome do disco` e `~/Google Drive`.
- **Telegram (formato TeleDrive):** subpastas, ficheiros acima de 2 GB em fatias, Favoritos, Reciclagem de 30 dias, vários discos (um por canal) e proteção contra os limites do Telegram (FloodWait).
- **Encriptação compatível com o TeleDrive:** a mesma frase de recuperação abre os ficheiros no telemóvel e no PC. Chave opcional própria por disco.
- **Google Drive em tempo real:** alterações feitas no navegador ou no telemóvel aparecem em segundos; documentos da Google aparecem como atalhos.
- **Painel:** vistas Detalhes, Miniaturas e Ícones, com miniaturas de fotografias, fotogramas de vídeos, capas de música e pré-visualização de documentos. Arrastar e largar (também entre o Telegram e o Drive), seleção por área, leitor de vídeo e música com legendas, editor de documentos, abrir no VLC.
- **Português, inglês e chinês simplificado:** a interface muda de língua nas Definições.
- **Transmitir para a TV:** vídeos, música e fotografias para Chromecast, Nest ou DLNA, com escolha de legendas e faixa de áudio. Os vídeos que a TV não lê podem ser convertidos para MP4 antes de enviar.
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
| Língua | Português do Brasil | Português de Portugal, inglês e chinês simplificado |

## Apoiar o projeto

O Teldra é grátis e de código aberto. Se te dá jeito e quiseres ajudar a mantê-lo, podes contribuir em:

**[☕ ko-fi.com/teldra](https://ko-fi.com/teldra)** (cartão ou PayPal, sem precisares de conta)

## Origem e créditos

O Teldra começou como um fork do **Xerife TeleDisco** 0.9.2, da Xerife Tech ([t.me/xerifetech](https://t.me/xerifetech)), distribuído sob a licença MIT. Desde então foi muito modificado e alargado: Google Drive, vários discos, encriptação, painel, leitor, sincronização, instaladores para Windows e Linux, e uma cache que já não enche o disco. Partes do código do Telegram ainda descendem do original.

Usa também o formato da app **TeleDrive** ([github.com/Mahmud0808/TeleDrive](https://github.com/Mahmud0808/TeleDrive), Apache 2.0), reimplementado de raiz para ser compatível com ela, incluindo a encriptação. Obrigado a ambos os projetos.

## Licença

O Teldra é distribuído sob a [licença MIT](LICENSE). Os instaladores incluem programas de terceiros com as suas próprias licenças (Node.js, rclone, WinFsp e ffmpeg): ver [AVISOS-DE-TERCEIROS.md](AVISOS-DE-TERCEIROS.md).
