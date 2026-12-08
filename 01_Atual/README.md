# Teldra

Teldra — monta a tua conta Google Drive. Lê, escreve, edita e faz streaming. Multiplataforma; compatível com o formato TeleDrive.

## Destaques (v3.8.1)
- **Google Drive nativo (API v3 + `changes.list`)**: sincronização delta em tempo real sem `bisync` nem versões duplicadas, ligação rápida no browser (OAuth público do rclone ou credenciais próprias), upload resumível em 8 MiB, streaming Range, exportação de Google Docs e Reciclagem/Estrelas nativos.
- **Telegram (compatível com o formato TeleDrive `td1:`)**: subpastas aninhadas, vídeos > 2 GB em fatias de 512 MiB, proteção anti-FloodWait e partilha de contas existentes sem alterar os identificadores no disco.
- **Modo adaptativo**: só Telegram → raiz `/`; só Google Drive → raiz `/`; ambos → `/Telegram` + `/GoogleDrive` com transferência direta entre nuvens.
- **Leitor Multimédia + Editor de Documentos**: streaming com legendas externas/embutidas (MKV), troca de áudio, mini-leitor, visualizador e editor de documentos em janelas independentes.
- **Controlo total de Cache (`⚙️ Definições → 🧹 Cache`)**: limpeza automática de temporários órfãos no arranque, `--vfs-cache-max-age 5m`, limites configuráveis e limpeza manual.

Consulte o guia completo em **[GUIA-DE-USO.md](GUIA-DE-USO.md)**.
