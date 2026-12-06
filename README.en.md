# Teldra

**Teldra mounts your Telegram channels and your Google Drive as drives on Windows and Linux.** Open Explorer (or your Linux file manager) and work with your files as if they were on your PC. It also has a browser panel to browse, watch videos with subtitles, play music and edit documents.

It is compatible with the TeleDrive app format (Android and Windows): files you upload on your phone show up on your PC and the other way round, including encrypted ones.

*Versão em português: [README.md](README.md)* (the app's interface is in Portuguese)

> Teldra is an independent project. It is not affiliated with Telegram, Google or the authors of TeleDrive.

## Features

- **System drives:** each Telegram drive shows up with its own name (drive letter `T:` by default) and Google Drive at `G:\O meu disco`. On Linux they live in `~/<drive name>` and `~/Google Drive`.
- **Telegram (TeleDrive format):** subfolders, files over 2 GB split into parts, Favourites, 30-day Recycle Bin, several drives (one per channel) and protection against Telegram rate limits (FloodWait).
- **TeleDrive-compatible encryption:** the same recovery phrase opens your files on your phone and on your PC. Optional per-drive key.
- **Real-time Google Drive:** changes made in the browser or on your phone show up within seconds; Google documents appear as shortcuts.
- **Panel:** Details, Thumbnails and Icons views, drag and drop (also between Telegram and Drive), video and music player with subtitles, document editor, open in VLC.
- **Folder sync** between your PC and a Teldra drive (Mirror or Update), with a preview before uploading.

## Install

Download the latest version from **[Releases](../../releases)**.

- **Windows 10/11:** run `Teldra-Setup-<version>.exe`. The installer bundles Node.js, rclone, WinFsp (for the drive letter) and, optionally, ffmpeg.
- **Linux (Debian, Ubuntu and derivatives):**
  ```
  sudo apt install ./teldra_<version>_amd64.deb ./teldra-ffmpeg_<version>_amd64.deb
  ```
  The second package is optional (embedded subtitles, video thumbnails and conversion).

To run from source: install Node.js 18 or newer, go to `01_Atual`, run `npm install`, then `Iniciar-Teldra-Windows.bat` or `./Instalar-Linux.sh`.

## First run: your own credentials

Teldra **ships with nobody's credentials**. Everyone uses their own:

- **Telegram:** create an `api_id` and `api_hash` at [my.telegram.org](https://my.telegram.org) (any App title, without the word "Telegram"). Enter them in **Definições → Telegram** and log in with a QR code or your phone number. Your session stays on your PC only.
- **Google Drive:** the "Entrar com a conta Google" button works straight away, but it uses rclone's shared access, which Google will limit from 1 April 2027. We recommend creating your own OAuth credential: the **Definições → Google Drive** tab has step-by-step instructions.

Your data (session, tokens, encryption keys, settings) is kept in `%LOCALAPPDATA%\Teldra` on Windows and `~/.local/share/teldra` on Linux. Nothing is sent anywhere other than Telegram and Google.

## Support the project

Teldra is free and open source. If you find it useful and would like to help keep it going, you can chip in at:

**[☕ ko-fi.com/teldra](https://ko-fi.com/teldra)** (card or PayPal, no account needed)

## Origin and credits

Teldra started as a fork of **Xerife TeleDisco** 0.9.2 by Xerife Tech ([t.me/xerifetech](https://t.me/xerifetech)), released under the MIT License. It has since been heavily modified and extended: Google Drive, multiple drives, encryption, panel, media player, folder sync, Windows and Linux installers, and a cache that no longer fills up the disk. Parts of the Telegram code still descend from the original.

It also uses the **TeleDrive** app format ([github.com/Mahmud0808/TeleDrive](https://github.com/Mahmud0808/TeleDrive), Apache 2.0), reimplemented from scratch for compatibility, including encryption. Thanks to both projects.

## License

Teldra is released under the [MIT License](LICENSE). The installers include third-party programs under their own licenses (Node.js, rclone, WinFsp and ffmpeg): see [AVISOS-DE-TERCEIROS.md](AVISOS-DE-TERCEIROS.md).
