# Tutorial de Uso — Teldra

Cliente multi-nuvem para **Windows** e **Linux**:
- **Telegram (compatível com o formato TeleDrive `td1:`)**: subpastas aninhadas, vídeos > 2 GB em fatias de 512 MiB, Favoritos e Reciclagem de 30 dias, com proteção anti-FloodWait integrada.
- **Google Drive (API v3 em tempo real)**: sincronização delta via `changes.list` a cada **15 segundos** (sem `bisync`, sem conflitos nem versões duplicadas; pastas novas criadas no browser ou Android aparecem logo no Linux e Windows!).
- **Modo adaptativo automático**:
  - Só Telegram ligado → raiz `/` direta (`T:` / `~/<nome do disco>`);
  - Só Google Drive ligado → raiz `/` direta;
  - Ambos ligados → `/Telegram` e `/GoogleDrive` na mesma janela e disco (podes até **arrastar ficheiros entre Telegram e Google Drive**!).
- **Discos no sistema**: cada disco do Telegram aparece com o nome dele («Nome (T:)» no Explorador, pasta `~/Nome` no Linux). O Google Drive aparece como «Google Drive», com os ficheiros em `G:\O meu disco` (Linux: `~/Google Drive/O meu disco`), como no Google Drive para computador da Google. Por omissão o Telegram usa a letra `T:` e o Google Drive a `G:`, se estiverem livres; senão, outra livre. Para mudar, clique direito no disco → «Alterar letra da unidade».

---

## 1. Como ligar o Google Drive — AGORA É SÓ UM LOGIN NO BROWSER!

### Ligação rápida (recomendado — nada para configurar)
1. Abre **`⚙️ Definições → 🟢 Google Drive`** e clica em **`🟢 Entrar com a conta Google (browser)`**.
2. Abre-se o teu browser → entras na tua conta Google → clicas em **Permitir**.
3. Pronto! O Drive fica ligado, sincronizado em tempo real e montado na unidade automaticamente.

*Notas: o ecrã de consentimento mostrará **"rclone"** — é o cliente OAuth open-source público que o programa reutiliza (o mesmo binário rclone que já vem incluído em `vendor\`). Nada é criado nem configurado na Google Cloud. Para uso intensivo com quota OAuth pessoal completa, a secção **Avançado** na mesma aba permite introduzir as tuas próprias credenciais (Client ID + Secret). É opcional, mas recomendado: o acesso do rclone é partilhado por todos os seus utilizadores, os erros de quota (HTTP 403) já são frequentes e a Google anunciou limites mais apertados para este tipo de acesso a partir de 1 de abril de 2027. O separador tem um passo a passo («Como criar a tua credencial Google»), com links diretos e um botão para copiar os passos.*

---

## 2. Controlo de Cache (sem nunca encher o disco!)

- Em cada arranque o programa **apaga automaticamente temporários órfãos** (`dados/temp`).
- O disco virtual usa `--vfs-cache-mode writes` (ver vídeos não enche a cache) com retenção padrão de apenas **5 minutos** e limite **1 GB**.
- Em **`⚙️ Definições → 🧹 Cache`** vês o tamanho exato em disco (`VFS rclone`, `Prévias`, `Temporários`), podes ajustar os limites e tens o botão **`🧹 Limpar Cache Agora`**.

---

## 3. Como usar no Windows e no Linux

- **Windows**: duplo clique em **`Iniciar-Teldra-Windows.bat`** (ou atalho **`Teldra`** no Ambiente de Trabalho, que se cria com `Criar-Atalho-Windows.bat`). Para parar: `Parar-Teldra-Windows.bat`. Em `⚙️ Definições → 💾 Disco & Arranque` podes **ligar/desligar a unidade**, **mudar a letra (`E:`–`X:`)** e **ativar o arranque silencioso com o Windows** (sem janela preta).
- **Linux**: extrai o pacote **`Teldra-Linux`** (ou copia a pasta da app) e corre `./Instalar-Linux.sh` (1 vez). Depois usa **Menu → Teldra** ou `./Iniciar-Teldra-Linux.sh` (funciona só com Google Drive, só com Telegram, ou com ambos!).
- **Telegram**: em `⚙️ Definições → ✈️ Telegram` podes introduzir as tuas credenciais (`api_id`/`api_hash`), entrar por **QR Code** ou **Telefone+2FA**, e ajustar os **Limites de Taxa anti-FloodWait** (bolinhas **Padrão** 8 workers / **Padrão conservador** 4 workers + valores personalizados).
- **Git**: o projeto tem repositório Git configurado com `.gitignore` rigoroso (nunca inclui `dados/`, credenciais, tokens, `node_modules/` ou `vendor/`).

---

## 4. Funcionalidades principais da Janela HTML

- **Raiz `/` direta**: tudo 100% visível no Windows, Linux e Android (compatível com o formato TeleDrive).
- **Filtros globais**: **`🎬 Vídeos (Tudo)`**, **`🎵 Áudio (Tudo)`**, **`🖼️ Imagens (Tudo)`**, **`📄 Documentos (Tudo)`** listam em todas as pastas e subpastas das duas nuvens.
- **Navegação & Gestão estilo Google Drive**: setas **`←` `→` `↑`**, **`＋ Novo`** à direita da barra dos filtros (incluindo **Enviar pasta inteira**), seleção múltipla, arrastar e largar para mover (inclusive entre nuvens!), modal visual **Mover para...**, menu com botão direito, **Estrelas ⭐**, **Recentes 🕐**, **Lixo 🗑️** (Telegram 30 dias + Google Drive nativo) e painel **Detalhes `ⓘ`**.
- **Painel lateral modular**: as secções Drive, Subpastas, Definições & Contas e Discos virtuais recolhem com um clique no título e mudam de altura arrastando a risca por baixo (duplo clique repõe). A lateral muda de largura arrastando a margem direita e esconde-se com **`⇤`**, duplo clique na margem ou **Ctrl+B** (o **`☰`** no topo volta a mostrá-la). Tudo fica guardado.
- **Janela, bandeja e saída**: o painel abre numa janela própria. Fechá-la (✕ ou **Esc** sem nada aberto) deixa o Teldra a funcionar com um ícone na bandeja junto ao relógio; clique nele para voltar ao painel, e o clique direito tem Abrir painel, Fechar painel, Reiniciar o Teldra e Sair do Teldra. Em **Definições → Discos & Arranque** pode escolher que fechar o painel sai de tudo. No topo, o botão **⟳** reinicia o servidor e o **⏻** sai do Teldra (desmonta os discos, fecha o painel e desliga o servidor). O **Parar-Teldra** também fecha a janela. No Linux o ícone precisa do python3-gi (já vem com o Mint).
- **Português ou inglês (English)**: o painel fala a língua do navegador (português se for português, inglês nos outros casos). Para mudar, **Definições → Discos & Arranque → Idioma · Language**. O ícone da bandeja e o instalador do Windows seguem a mesma escolha.
- **Três vistas**: **Detalhes** (colunas Nome, Data de modificação, Tipo e Tamanho, que ordenam com um clique no título e mudam de largura arrastando a divisória), **Miniaturas** (cartões) e **Ícones** (ícones grandes). Mover, renomear e apagar estão no clique direito e na barra da seleção.
- **Player Áudio & Vídeo + Legendas (CC)**: playlist, anterior/seguinte, repetir, aleatório, mini-player de música e legendas **`.srt`/`.vtt`/`.ass`/`.ssa`/`.sub`/`.sbv`** (auto + do PC, com atraso ±0.5 s).
- **Vídeos que o painel não toca**: o Teldra tenta primeiro tocar direto e depois adaptar sem converter. Se só der convertendo, pergunta antes: **Abrir no programa do sistema** (recomendado), **Converter vídeo (pesado)** ou Cancelar, com a caixa "Lembrar a minha escolha" (muda-se em **Definições → Discos & Arranque**).
- **Abrir no programa do sistema**: no clique direito de cada ficheiro, no clique direito do vídeo e no botão **↗ Programa do sistema** do leitor. Vídeos e músicas abrem no **VLC**, se estiver instalado (o Teldra procura-o sozinho), pelo endereço local, sem precisar do disco montado. Sem VLC, ou para outros ficheiros, abre pelo disco montado com o programa que o sistema usa para esse tipo; se o disco não estiver montado, o Teldra propõe montá-lo. Os ficheiros cifrados funcionam nos dois casos.
- **📺 Transmitir para a TV (Chromecast e DLNA)**: o botão **📺 Transmitir** no leitor de vídeo, no leitor de música (e no mini-leitor) e no visor de fotos procura os aparelhos da rede (Chromecast, Google TV, Nest Mini e Smart TVs/recetores DLNA) e passa para lá o que está a tocar, no ponto onde ia, com as legendas escolhidas. Enquanto transmite, os botões do leitor comandam a TV (Play/Pausa, saltos, barra do tempo, volume, Anterior/Seguinte, a lista continua sozinha). **⏹ Parar a transmissão** volta a tocar no PC; fechar o leitor para a TV. Nas fotos há **◀ Anterior** e **Seguinte ▶**. O Chromecast (incluindo o v2) só lê vídeo H.264 e VP8: com o FFmpeg, os outros (Xvid/DivX, HEVC, WMV…) são convertidos neste PC em tempo real, e se só o som não servir (AC3, DTS) só o som é convertido. Sem FFmpeg vai o ficheiro como está. Para as TVs DLNA vai sempre o ficheiro original. A TV vai buscar o ficheiro ao PC (porta 8390): o instalador do Windows abre essa entrada na Firewall só para a rede privada; a partir da pasta, o Windows pergunta uma vez se o Node pode receber ligações (escolher «Redes privadas»).

## 5. Encriptação (compatível com o TeleDrive)
Em **Definições → 🔒 Encriptação** o Teldra usa a mesma cifra do TeleDrive (Android e Windows):
- **Restaurar chave**: escreve a frase de recuperação que usaste no TeleDrive. Os ficheiros cifrados desse canal passam a aparecer no painel e no disco, e abrem normalmente.
- **Cifrar envios** (por disco): o que enviares para esse disco vai cifrado. Se o canal ainda não tem cópia da chave, crias aqui a frase de recuperação. Se já tem, escreves a frase dela.
- No Telegram os ficheiros cifrados aparecem só como `….part`, sem nome nem miniatura. As prévias que o Teldra guarda no PC também ficam cifradas.
- A chave fica em `dados/cifra.json`, neste PC. Sem a frase e sem esta chave, os ficheiros cifrados ficam perdidos.
- **Mudar frase** (por disco): a chave fica a mesma e os ficheiros não mudam. O Teldra guarda no canal uma cópia nova da chave com a frase nova e apaga as antigas que a frase atual abre. No telemóvel não é preciso fazer nada.
- **Trocar chave**: cria uma chave nova (protegida pela mesma frase) e volta a enviar, em segundo plano, todos os ficheiros cifrados de todos os discos com ela. Depois tens de fazer **Restaurar chave** no TeleDrive do telemóvel.
- **Tirar a cifra** (por disco): volta a enviar sem cifra os ficheiros cifrados desse disco e desliga os envios cifrados.
- Trocar chave e Tirar a cifra mostram antes quantos ficheiros e quantos GB vão ser descarregados e enviados, e pedem APAGAR. Correm em segundo plano com barra de progresso, Pausar, Retomar e Cancelar, e continuam depois de reiniciar o Teldra. Cada original só é apagado depois de a cópia nova estar confirmada no Telegram. A chave antiga fica guardada neste PC.

## 5b. Sincronizar pastas (ao estilo do FreeFileSync)
No painel lateral, **🔄 Sincronizar pastas** liga uma pasta do PC a uma pasta de um disco do Teldra (Telegram ou Google Drive).
- **Espelho**: o disco fica igual à pasta do PC. O que já não está no PC vai para a **Reciclagem** do Teldra, nunca é apagado de vez.
- **Atualizar**: só envia ficheiros novos e alterados e nunca apaga nada no disco.
- **Comparar** mostra antes o que vai ser enviado, que pastas vão ser criadas e o que vai para a Reciclagem. Só depois carregas em **Sincronizar**. Se forem para a Reciclagem mais de 10% dos ficheiros do disco, é preciso marcar a caixa de confirmação. Sem ela, o Teldra só envia.
- A comparação usa o tamanho e a data de modificação e não gasta pedidos ao Telegram. Os ficheiros vazios (0 bytes) ficam de fora. Por omissão, a lista **Ignorar** já deixa de fora `Thumbs.db`, `desktop.ini`, `~$*` e `*.tmp`.
- A barra mostra a percentagem por bytes, o ficheiro atual, a velocidade e o tempo que falta, com **Pausar** e **Cancelar**. Os envios seguem os **Limites de Taxa**. Num FloodWait, a sincronização pausa e retoma sozinha. Se o disco tiver a cifra ligada, os ficheiros vão cifrados.
- **De N em N minutos**: a sincronização corre sozinha enquanto o Teldra está aberto. Numa sincronização automática, os apagamentos acima de 10% ficam à espera de confirmação.
- Os pares e a memória da última sincronização ficam em `dados/sincronizacao.json`.

## 6. Instaladores (Windows e Linux)

Para instalar o Teldra noutro PC sem instalar nada à parte. Os instaladores trazem o Node e o rclone e, se quiseres, o ffmpeg e, no Windows, o WinFsp. O painel abre no Edge ou no Chrome do sistema.

- **Construir (em qualquer dos dois sistemas):** na pasta `03_Instaladores` do projeto, duplo clique em `Construir-Instaladores.bat` (Windows) ou `Construir-Instaladores.sh` (Linux). Pergunta primeiro o sistema (Windows, Linux ou os dois) e depois o que entra (só o Teldra, ou o Teldra e as dependências: o ffmpeg). O Enter aceita a resposta por omissão (o sistema onde estás, com dependências). Se o `.deb` do ffmpeg da mesma versão já estiver em `03_Instaladores/dist`, pergunta se o reutiliza (Enter) ou refaz. Sem dependências, o Windows dá `Teldra-Setup-<versão>-leve.exe`, que atualiza o Teldra e mantém o ffmpeg já instalado. Para correr sem perguntas: `--windows`, `--linux` ou `--os-dois`, `--com-deps` ou `--sem-deps`, `--forcar` (refaz as dependências) e `--sim` (aceita tudo por omissão). Só é preciso o Node instalado; o resto descarrega-se na primeira vez. O `.exe` usa o Inno Setup: no Windows instala-se sozinho pelo winget; no Linux só se faz com o Wine (`sudo apt install wine`).
- **Portátil (zip, sem instalar):** em `03_Instaladores/Portatil`, duplo clique em `Fazer-Portatil.bat` (Windows) ou `Fazer-Portatil.sh` (Linux). Pergunta o sistema e se o zip vai **vazio** (Enter: sem contas nem chaves, para dar a alguém ou começar do zero) ou **com os teus dados** (sessão do Telegram, Google Drive, chaves e definições; a cache e o perfil da janela ficam de fora). O zip com dados dá acesso às tuas contas: é só para ti, não o partilhes. Fica em `Portatil/saida`. Sem perguntas: `--windows` ou `--linux`, `--vazio` ou `--com-dados`, `--sim`.
- **Escolher o que instalar (Windows):** o instalador tem "Completa", "Mínima" e "Escolher". Podes deixar de fora:
  - **ffmpeg:** sem ele, não há legendas embutidas, nem miniaturas de vídeo, nem conversão de vídeos que o navegador não lê.
  - **WinFsp** (marcado por omissão): sem ele, não há letra de disco no Explorador (o painel continua a funcionar). Se já estiver instalado, aparece como "já instalado" e fica como está.
- **Modo só Teldra (Windows instalado):** para PCs lentos que travam com o Windows Update. No menu Iniciar, **Ligar modo só Teldra** corta a internet a todos os programas menos ao Teldra (a Firewall do Windows passa a bloquear as saídas e só deixa passar o node, o rclone e o ffmpeg desta instalação). **Desligar modo só Teldra** repõe tudo como estava. Pede permissão de administrador. Com o modo ligado não há Windows Update nem atualizações do antivírus, e os links que abrem no navegador do sistema não carregam: liga o Google Drive pela primeira vez com o modo desligado. Desinstalar o Teldra desliga o modo sozinho. É um componente opcional do instalador, desmarcado por omissão: para o ter, escolhe "Escolher os componentes" e marca-o. Serve para PCs dedicados só ao Teldra, em que o resto do sistema não deve ter internet.
- **Instalar no Linux:** tudo com `sudo apt install ./teldra_<versão>_amd64.deb ./teldra-ffmpeg_<versão>_amd64.deb`. O segundo é opcional; o primeiro traz o `fuse3` como dependência.
- **O que está instalado:** no painel, em Definições → Discos & Arranque → Componentes, vês o que tens e o que perdes com o que falta. O Teldra funciona com qualquer combinação.
- **Linux sem apt (por exemplo Tiny Core):** usa a pasta portátil e copia para ela a pasta `vendor/ffmpeg` de um PC onde esteja instalada (`/opt/teldra/vendor/ffmpeg`), ou tira-a do `.deb` com `ar x pacote.deb && tar xzf data.tar.gz`. O painel precisa de um navegador no sistema.
- **Onde ficam os dados:** na versão instalada, em `%LOCALAPPDATA%\Teldra` no Windows e em `~/.local/share/teldra` no Linux. A pasta portátil (esta) continua a usar `dados/`.
- **Desinstalar:** no Windows, em Definições → Aplicações. Se foi o Teldra a instalar o WinFsp, ele sai também; se já existia antes, pergunta se o remove (por omissão, não). No fim pergunta se apaga os dados (por omissão, não). No Linux, `sudo apt remove teldra` (leva também o teldra-ffmpeg). Os dados nunca são apagados.
- As licenças dos programas incluídos ficam na pasta `licencas` da instalação.
