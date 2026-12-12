# Third-party notices

Teldra's own code is MIT. The installers bundle these third-party programs, **unmodified**, each under its own license. Full license texts are installed in the `licencas` folder.

| Program | Version | License | Source code |
|---|---|---|---|
| Node.js | 26.14.0 | MIT (and the free licenses of its components) | https://github.com/nodejs/node |
| rclone | 1.76.0 | MIT | https://github.com/rclone/rclone |
| WinFsp (Windows only) | 2.2 (2.2.26323) | GPLv3 with FLOSS exception | https://github.com/winfsp/winfsp |
| FFmpeg (optional) | n8.1, BtbN "gpl-shared" builds | GPLv3 | https://github.com/FFmpeg/FFmpeg/tree/n8.1 and https://github.com/BtbN/FFmpeg-Builds |

**WinFsp:** distributed under the FLOSS exception of the WinFsp license, because Teldra is free software (MIT). `winfsp.msi` is the official installer, unmodified.

**FFmpeg (GPLv3):** ffmpeg and ffprobe are separate programs that Teldra runs as external processes; they are not linked into Teldra's code. They are the BtbN build binaries, unmodified. Under the GPLv3, anyone can request the source code corresponding to the included binaries by opening an issue in this repository, for at least three years after the last release that includes them; the code is also at the addresses above.

## Xerife TeleDisco (Teldra's origin)

Teldra was derived from Xerife TeleDisco 0.9.2, by Xerife Tech (https://t.me/xerifetech), declared under the MIT license (the `license` field of its `package.json`). Parts of the Telegram code (`src/telegram.js`, `src/index-store.js` and `src/chave-api.js`) descend from that code and are therefore also covered by this notice:

> Portions Copyright (c) Xerife Tech (Xerife TeleDisco 0.9.2, MIT)

The MIT license text is the same as in Teldra's [LICENSE](LICENSE).

## TeleDrive (compatible format)

Teldra reads and writes the file and encryption format of the TeleDrive app (https://github.com/Mahmud0808/TeleDrive, Apache License 2.0). Teldra's compatible part was written from scratch, in JavaScript.

## npm packages (node_modules)

Teldra uses these packages directly: `telegram` (MIT), `big-integer` (Unlicense), `jszip` (MIT or GPLv3, used under MIT), `mammoth` (BSD-2-Clause), `qrcode` (MIT) and `xlsx` (Apache-2.0). Their dependencies use the MIT, ISC, Apache-2.0, BSD-2/3-Clause, 0BSD, Zlib and BlueOak-1.0.0 licenses. Each package ships its license text in its own folder inside `node_modules`.

## Trademarks

Telegram is a trademark of Telegram FZ-LLC. Google Drive is a trademark of Google LLC. TeleDrive is a third-party project. Teldra is not affiliated with, sponsored or endorsed by any of them.
