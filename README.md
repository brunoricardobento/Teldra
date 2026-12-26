# Teldra

**Your Google Drive and your Telegram channels as drives on Linux and Windows. One program, free and open source.**

Teldra is a Google Drive client that mounts Drive as a system drive, like the official Google Drive for desktop does, but also on **Linux**, where Google never released theirs. Changes made in the browser or on your phone show up on the drive within seconds. In the same program, your Telegram channels become drives with unlimited space, compatible with the TeleDrive app.

**Website:** [brunoricardobento.github.io/Teldra](https://brunoricardobento.github.io/Teldra/)

> Teldra is an independent project. It is not affiliated with Telegram, Google or the authors of TeleDrive.

## Why Teldra

Google ships Google Drive for desktop on Windows and macOS, but **never made it for Linux**. Until now, Linux users who wanted Drive as a normal drive had to pick between:

- **command-line tools** such as `rclone mount` or `google-drive-ocamlfuse`, powerful but hard to set up and to keep running day to day;
- **GNOME or KDE online accounts**, which show Drive in the file manager but not as a drive every program can use, and get slow in large folders;
- **closed-source apps**, some paid (such as Insync) and some free for personal use only (such as ExpanDrive).

Teldra fills that gap: **a desktop program with a window and a `.deb` installer, free and open source**, that mounts Drive at `~/Google Drive` and keeps it up to date with Google's own change feed (`changes.list`). No config files or commands, its own index of your Drive tree so large folders open straight away, and the same program and interface on Windows.

And it is not just Drive. Teldra brings together in one program things that used to take several apps:

- **Google Drive** as a drive, in real time, with Google documents as shortcuts.
- **Telegram** as a drive, with unlimited space, subfolders and files over 2 GB (read the [limitations](#limitations-what-to-expect) first).
- **Encryption** compatible with the TeleDrive app (Android and Windows).
- **Video and music player** with subtitles, covers and thumbnails, straight from the cloud.
- **Document editor** and **folder sync** between your PC and the cloud.
- **Drag between Telegram and Drive**, in the same panel.
- **Cast to your TV** (Chromecast and DLNA), with subtitles and MP4 conversion for videos the TV cannot play.

**Also on Android:** [Teldra for Android](#teldra-for-android) opens the same Telegram drives, with the same encryption, on your phone.

## If you use rclone to sync Drive

On Linux, the advice you find everywhere is to sync Drive with `rclone sync` or `rclone bisync`. It works, but rclone is a transfer tool, not a drive client, and anyone working on several computers ends up hitting these problems:

- **Syncing is a command you have to remember.** Between runs your computers drift apart, and the longer it has been, the riskier the next run gets.
- **`sync` deletes by design.** Run from a laptop that was off for weeks, it deletes from Drive everything that laptop does not have. "Update" and "delete" are one word apart in the command, with no warning.
- **There is no referee.** With several places writing, the last command to run wins.
- **Conflicts get postponed.** bisync creates `file.docx.conflict1`, then `.conflict2.conflict1`, and nothing tells you. They pile up for months.
- **bisync's state breaks.** Closing the lid or losing the network mid-run forces a `--resync`, which is exactly where files get lost.
- **Distro packages lag behind.** Installing a newer version by hand is not enough: the next system update puts the old one back.
- **Required flags you only find after the damage**, such as `--drive-skip-gdocs`, `--disable ListR` and `--tpslimit`.
- **A full copy on every computer**, even if you only open a handful of files a month.

The result can be a whole day comparing versions and recovering files by hand, if you notice in time.

### What changes with Teldra

| With `rclone sync` / `bisync` | With Teldra |
|---|---|
| Syncing is a command you have to run | Saving the file sends it: it reaches Drive within seconds |
| `sync` deletes whatever the source lacks | There is no destructive command to run. Folder sync, if you use it, shows everything that will change before touching anything |
| Several places writing, no referee | Drive is always the reference. Changes made elsewhere show up on the drive within 15 seconds |
| `.conflict1`, `.conflict2.conflict1` piling up | No `.conflict` copies. If you save over a file, Drive keeps the earlier versions, and when you copy over a file Teldra asks what to do |
| bisync listings that get corrupted | No listings to corrupt. The local index rebuilds itself from Drive |
| Old version that `apt` puts back | Teldra ships its own copy of rclone (only to mount the drive), which system updates leave alone |
| Drive flags to discover by trial and error | Handled by the program: Google documents as shortcuts, large folders listed reliably, API limits respected |
| A Google Cloud project for your own quota | Sign in with one button. For a quota of your own, the program walks you through it and imports the credential file |
| No sign of what is still uploading | The upload queue shows in Teldra's panel |
| A full copy on every computer | You see everything and only download what you open, with a small cache that cleans itself |

## Teldra and the alternatives

| | Google Drive for desktop | rclone mount / google-drive-ocamlfuse | GNOME/KDE online accounts | **Teldra** |
|---|---|---|---|---|
| Linux | No | Yes | Yes | **Yes** |
| Windows | Yes | Yes | No | **Yes** |
| Drive every program can use | Yes | Yes | Partly | **Yes** |
| Desktop app, no command line | Yes | No | Yes | **Yes** |
| Changes made elsewhere show up | Within seconds | About 1 minute | When you reopen the folder | **15 s** (own credential) |
| Telegram as a drive | No | No | No | **Yes** |
| Video and music player, thumbnails | No | No | No | **Yes** |
| Free and open source | Free, closed | Yes | Yes | **Yes** |

## Everything it does

- **System drives:** each Telegram drive shows up with its own name (drive letter `T:` by default) and Google Drive at `G:\O meu disco`. On Linux they live in `~/<drive name>` and `~/Google Drive`.
- **Telegram (TeleDrive format):** subfolders, files over 2 GB split into parts, Favourites, 30-day Recycle Bin, several drives (one per channel) and protection against Telegram rate limits (FloodWait).
- **TeleDrive-compatible encryption:** the same recovery phrase opens your files on your phone and on your PC. Optional per-drive key.
- **Real-time Google Drive:** changes made in the browser or on your phone show up within seconds; Google documents appear as shortcuts.
- **Panel:** Details, Thumbnails and Icons views, with photo thumbnails, video frames, album covers and document previews. Drag and drop (also between Telegram and Drive), area selection, video and music player with subtitles, document editor, open in VLC.
- **8 languages:** English, European and Brazilian Portuguese, Spanish, Italian, Indonesian, Russian and Simplified Chinese; switch the interface language in Settings.
- **Cast to your TV:** videos, music and photos to Chromecast, Nest or DLNA, with subtitle and audio track choice. Videos the TV cannot play can be converted to MP4 before uploading.
- **Folder sync** between your PC and a Teldra drive (Mirror or Update), with a preview before uploading.
- **Offline files and transfer history:** keep a local copy of any Telegram file or folder (it opens without internet and refreshes itself when the file changes), and see finished and failed transfers. Favourites are shared with the Android app.

The full user guide is in [01_Atual/GUIA-DE-USO.md](01_Atual/GUIA-DE-USO.md).

## Limitations: what to expect

Teldra makes Telegram look like a drive, but behind the drive letter there is no disk. Each file is stored as one or more messages in a private channel of your Telegram account, and the folder tree is an index kept in that same channel. Please read this before you trust it with your data.

**It is not a backup on its own.**
- **Delete the channel and the drive is gone.** Everything on a Telegram drive lives in its channel. If the channel, its messages or your Telegram account are deleted, the files are lost at once and cannot be recovered. The channel's name and description warn about this, but nothing can technically stop it.
- **Your account is the key.** Losing access to your Telegram account (phone number, ban, or the automatic deletion of inactive accounts set under *Privacy and Security → If away for*) means losing the drive. The same goes for an encryption key or passphrase you lose.
- **Keep your originals elsewhere.** Use Teldra as extra space or as a second copy, never as the only copy of anything you can't afford to lose. Teldra is an unofficial client: Telegram can limit or review accounts that use one.

**It is a network drive, not an SSD.**
- **Speed is set by Telegram, not only by your connection.** Uploads and downloads go through Telegram's servers, and Telegram slows them down depending on the account. Upload speeds measured by the author:

  | Telegram account | Upload speed |
  |---|---|
  | Free, little stored so far | about 2–5 MB/s |
  | Free, with many GB already stored | about 0.7 MB/s |
  | Premium | about 5–10 MB/s |

  These are real-world measurements, not official limits: Telegram can change them at any time. Either way, expect a few MB/s, not the speed of a local disk.
- **Saving a file uploads it again.** Changing a single byte of a file re-sends the whole file to Telegram. Many small edits, or many small files, mean many uploads and can hit Telegram's rate limits (FloodWait).
- **Changes from other devices take a few seconds** to show up on the drive.

**What works well**
- Archiving, browsing and finding files with your usual file manager.
- Streaming video and music, viewing photos, opening documents.
- Large files: over 2 GB they are split into 512 MB parts and joined back when read.
- Opening a single large file that a program reads mostly in order, such as a game disc image (ISO) in an emulator.

**What does not work well**
- Installing or running programs and games from the drive (thousands of small files and constant random reads).
- Databases, virtual machine disks, Git repositories, or project folders you edit all day.
- **AI models.** You can store model files (GGUF, safetensors and so on) on the drive as an archive, but copy them to a local disk before you run them. Loading a model straight from the drive downloads the whole file (often several GB) through Telegram every time, and tools that keep their models in their own folder, such as Ollama or LM Studio, should not have that folder on the drive.

## Screenshots

| | |
|---|---|
| ![Photo thumbnails](docs/screenshots/01-miniaturas-imagens.png)<br><sub>Photos as thumbnails, straight from Telegram</sub> | ![Videos](docs/screenshots/02-videos.png)<br><sub>Videos with frame thumbnails</sub> |
| ![Video player](docs/screenshots/03-leitor-video-legendas.png)<br><sub>Video player with .srt subtitles and style menu</sub> | ![Music player](docs/screenshots/05-leitor-musica.png)<br><sub>Music player with cover, artist and playlist</sub> |
| ![Documents](docs/screenshots/06-documentos.png)<br><sub>Documents with text preview</sub> | ![Encryption](docs/screenshots/08-encriptacao-duas-chaves.png)<br><sub>Shared TeleDrive key and per-disk Teldra key</sub> |
| ![Music](docs/screenshots/04-musica.png)<br><sub>Music with album covers</sub> | ![Right-click menu](docs/screenshots/09-menu-contexto.png)<br><sub>Right-click menu</sub> |

<sub>Sample media: Blender Foundation open movies (CC BY 3.0), music by Kevin MacLeod (incompetech.com, CC BY 3.0) and Musopen (public domain), photos CC0 from Wikimedia Commons.</sub>

## Teldra for Android

Teldra also has an Android app. It uses the same Telegram drives and the same encryption as the PC version, so a file uploaded on one opens on the other.

- **Telegram drives** in the TeleDrive format, several at once, plus **Google Drive**.
- **Encryption** compatible with Teldra for PC and with the TeleDrive app, with an optional per-drive key.
- **Music player** with an "Up next" queue, lyrics, playlists, sleep timer and lock-screen controls.
- **Video player** based on VLC, for formats the phone cannot play by itself, with subtitles.
- **Gallery** of photos, videos and music from every drive.
- **Cast to your TV** (Chromecast), with subtitles.
- **Telegram proxy** for countries where Telegram is blocked, and 8 languages.

<p>
<img src="docs/screenshots/android-01-home.jpg" width="200" alt="Teldra for Android: home">
<img src="docs/screenshots/android-04-music-player.jpg" width="200" alt="Teldra for Android: music player">
<img src="docs/screenshots/android-06-video.jpg" width="420" alt="Teldra for Android: video player">
</p>

**Install:** download `Teldra-Android.apk` from the [latest Android release](https://github.com/brunoricardobento/teldra-android/releases/latest) and open it on your phone (Android 8.0 or newer). The app checks that same page for updates.

**Source code:** [brunoricardobento/teldra-android](https://github.com/brunoricardobento/teldra-android), a fork of [TeleDrive](https://github.com/Mahmud0808/TeleDrive) under the Apache 2.0 license.

## Install

Download the latest version from **[Releases](../../releases)**.

- **Windows 10/11:** run `Teldra-Setup-<version>.exe`. The installer bundles Node.js, rclone, WinFsp (for the drive letter) and, optionally, ffmpeg.
- **Linux (Debian, Ubuntu and derivatives):**
  ```
  sudo apt install ./teldra_<version>_amd64.deb ./teldra-ffmpeg_<version>_amd64.deb
  ```
  The second package is optional (embedded subtitles, video thumbnails and conversion).
- **Android 8.0 or newer:** open [`Teldra-Android.apk`](https://github.com/brunoricardobento/teldra-android/releases/latest) on your phone. See [Teldra for Android](#teldra-for-android).

> **Windows warning (SmartScreen):** the installer is not digitally signed yet (signing costs money), so Windows may show "Windows protected your PC". Click **More info**, then **Run anyway**. All the code is here, and each release says how it was built.

To run from source: install Node.js 20.19, 22.12 or newer, go to `01_Atual`, run `npm install`, then `Iniciar-Teldra-Windows.bat` or `./Instalar-Linux.sh`.

## First run: your own credentials

Teldra **ships with nobody's credentials**. Everyone uses their own:

- **Telegram:** create an `api_id` and `api_hash` at [my.telegram.org](https://my.telegram.org) (any App title, without the word "Telegram"). Enter them in **Definições → Telegram** and log in with a QR code or your phone number. Your session stays on your PC only.
- **Google Drive:** the "Entrar com a conta Google" button works straight away, but it uses rclone's shared access, which Google will limit from 1 April 2027. We recommend creating your own OAuth credential: the **Definições → Google Drive** tab has step-by-step instructions.

Your data (session, tokens, encryption keys, settings) is kept in `%LOCALAPPDATA%\Teldra` on Windows and `~/.local/share/teldra` on Linux. Nothing is sent anywhere other than Telegram and Google.

## Teldra and Xerife TeleDisco

Teldra grew out of Xerife TeleDisco (see [Origin and credits](#origin-and-credits)). What changed:

| | Xerife TeleDisco 0.9.2 | Teldra |
|---|---|---|
| Systems | Windows | Windows and Linux, plus the Teldra for Android app |
| Folders | Each folder is a Telegram chat | Real subfolders, in the TeleDrive format (they open on the phone) |
| Drive cache | Up to 10 GB, kept for 7 days | 1 GB and 5 minutes by default (adjustable up to 16 GB and 1 hour), with automatic cleanup and a clear button |
| Deleting | Through the drive, very slow | Goes to Teldra's Recycle Bin (30 days), from the drive or the panel |
| Google Drive | No | Yes, in real time, also as a drive |
| Encryption | No | Compatible with TeleDrive's, with an optional per-drive key |
| Player and panel | Thumbnails only in Windows Explorer; no player | Own panel with thumbnails, video player with subtitles, music player with covers |
| Folder sync | No | Yes (Mirror or Update), with a preview first |
| Cast to TV | No | Chromecast, Nest and DLNA, with subtitles |
| Language | Brazilian Portuguese | 8 languages: English, European and Brazilian Portuguese, Spanish, Italian, Indonesian, Russian and Simplified Chinese |

## Support the project

Teldra is free and open source. If you find it useful and would like to help keep it going, you can chip in at:

**[☕ ko-fi.com/brunoricardobento](https://ko-fi.com/brunoricardobento)** (card or PayPal, no account needed)

## Origin and credits

Teldra started as a fork of **Xerife TeleDisco** 0.9.2 by Xerife Tech ([t.me/xerifetech](https://t.me/xerifetech)), released under the MIT License. It has since been heavily modified and extended: Google Drive, multiple drives, encryption, panel, media player, folder sync, Windows and Linux installers, and a cache that no longer fills up the disk. Parts of the Telegram code still descend from the original.

It also uses the **TeleDrive** app format ([github.com/Mahmud0808/TeleDrive](https://github.com/Mahmud0808/TeleDrive), Apache 2.0), reimplemented from scratch for compatibility, including encryption. Thanks to both projects. The Android app, [teldra-android](https://github.com/brunoricardobento/teldra-android), is a fork of TeleDrive itself.

The Simplified Chinese translation was reviewed by **爱分享** ([YouTube](https://www.youtube.com/@%E7%88%B1%E5%88%86%E4%BA%AB)). Thank you for the careful work!

## License

Teldra is released under the [MIT License](LICENSE). The installers include third-party programs under their own licenses (Node.js, rclone, WinFsp and ffmpeg): see [AVISOS-DE-TERCEIROS.md](AVISOS-DE-TERCEIROS.md).
