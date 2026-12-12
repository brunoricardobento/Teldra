# Avisos de terceiros / Third-party notices

O código do Teldra é MIT. Os instaladores trazem estes programas de terceiros, **sem alterações**, cada um com a sua licença. Os textos completos das licenças vão na pasta `licencas` da instalação.

*Teldra's own code is MIT. The installers bundle these third-party programs, **unmodified**, each under its own license. Full license texts are installed in the `licencas` folder.*

| Programa | Versão | Licença | Código-fonte |
|---|---|---|---|
| Node.js | 26.14.0 | MIT (e licenças livres dos seus componentes) | https://github.com/nodejs/node |
| rclone | 1.76.0 | MIT | https://github.com/rclone/rclone |
| WinFsp (só Windows) | 2.2 (2.2.26323) | GPLv3 com exceção FLOSS | https://github.com/winfsp/winfsp |
| FFmpeg (opcional) | n8.1, builds BtbN «gpl-shared» | GPLv3 | https://github.com/FFmpeg/FFmpeg/tree/n8.1 e https://github.com/BtbN/FFmpeg-Builds |

**WinFsp:** distribuído com a exceção FLOSS da licença do WinFsp, porque o Teldra é software livre (MIT). O `winfsp.msi` é o instalador oficial, sem alterações.

**FFmpeg (GPLv3):** o ffmpeg e o ffprobe são programas à parte, que o Teldra chama como processos externos; não estão ligados ao código do Teldra. São os binários dos builds BtbN, sem alterações. Ao abrigo da GPLv3, qualquer pessoa pode pedir o código-fonte correspondente aos binários incluídos através de uma issue neste repositório, durante pelo menos três anos depois da última versão que os inclua; o código está também nos endereços acima.

## Xerife TeleDisco (origem do Teldra)

O Teldra derivou do Xerife TeleDisco 0.9.2, de Xerife Tech (https://t.me/xerifetech), declarado sob a licença MIT (campo `license` do seu `package.json`). Partes do código do Telegram (`src/telegram.js`, `src/index-store.js` e `src/chave-api.js`) descendem desse código, e por isso ficam também sob este aviso:

> Portions Copyright (c) Xerife Tech (Xerife TeleDisco 0.9.2, MIT)

O texto da licença MIT é o mesmo do [LICENSE](LICENSE) do Teldra.

## TeleDrive (formato compatível)

O Teldra lê e escreve o formato de ficheiros e de encriptação da app TeleDrive (https://github.com/Mahmud0808/TeleDrive, Apache License 2.0). A parte compatível do Teldra foi escrita de raiz, em JavaScript.

## Pacotes npm (node_modules)

O Teldra usa estes pacotes diretamente: `telegram` (MIT), `big-integer` (Unlicense), `jszip` (MIT ou GPLv3, usado sob MIT), `mammoth` (BSD-2-Clause), `qrcode` (MIT) e `xlsx` (Apache-2.0). As dependências deles usam licenças MIT, ISC, Apache-2.0, BSD-2/3-Clause, 0BSD, Zlib e BlueOak-1.0.0. Cada pacote traz o texto da sua licença na própria pasta dentro de `node_modules`.

## Marcas

Telegram é uma marca da Telegram FZ-LLC. Google Drive é uma marca da Google LLC. TeleDrive é um projeto de terceiros. O Teldra não é afiliado, patrocinado nem aprovado por nenhum deles.
