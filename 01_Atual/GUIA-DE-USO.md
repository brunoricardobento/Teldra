# User Guide — Teldra

Multi-cloud client for **Windows** and **Linux**:
- **Telegram (compatible with the TeleDrive `td1:` format)**: nested subfolders, videos over 2 GB split into 512 MiB parts, Favourites and a 30-day Recycle Bin, with built-in anti-FloodWait protection.
- **Google Drive (real-time API v3)**: delta sync through `changes.list` every **15 seconds** (no `bisync`, no conflicts or duplicate versions; new folders created in the browser or on Android show up right away on Linux and Windows).
- **Automatic adaptive mode**:
  - Only Telegram connected → direct root `/` (`T:` / `~/<drive name>`);
  - Only Google Drive connected → direct root `/`;
  - Both connected → `/Telegram` and `/GoogleDrive` in the same window and drive (you can even **drag files between Telegram and Google Drive**).
- **System drives**: each Telegram drive shows up with its own name ("Name (T:)" in Explorer, folder `~/Name` on Linux). Google Drive shows up as "Google Drive", with the files in `G:\O meu disco` (Linux: `~/Google Drive/O meu disco`), like Google's own Drive for desktop. By default Telegram uses the letter `T:` and Google Drive `G:`, if they are free; otherwise another free letter. To change it, right-click the drive → "Change drive letter".

---

## 1. Connecting Google Drive — just one sign-in in the browser

### Quick connection (recommended — nothing to configure)
1. Open **`⚙️ Settings → 🟢 Google Drive`** and click **`🟢 Sign in with your Google account (browser)`**.
2. Your browser opens → sign in to your Google account → click **Allow**.
3. Done. Drive is connected, synced in real time and mounted as a drive automatically.

*Notes: the consent screen shows **"rclone"** — that is the public open-source OAuth client the program reuses (the same rclone binary already bundled in `vendor\`). Nothing is created or configured in Google Cloud. For heavy use with a full personal OAuth quota, the **Advanced** section in the same tab lets you enter your own credentials (Client ID + Secret). It is optional but recommended: rclone's access is shared by all its users, quota errors (HTTP 403) are already common, and Google has announced tighter limits for this kind of access from 1 April 2027. The tab has a step-by-step guide ("How to create your Google credential"), with direct links and a button to copy the steps.*

---

## 2. Cache control (never fills your disk)

- On every start the program **automatically deletes orphan temporary files** (`dados/temp`).
- The virtual drive uses `--vfs-cache-mode writes` (watching videos does not fill the cache) with a default retention of only **5 minutes** and a **1 GB** limit.
- In **`⚙️ Settings → 🧹 Cache`** you see the exact size on disk (`VFS rclone`, `Previews`, `Temporary`), can adjust the limits and have the **`🧹 Clear Cache Now`** button.

---

## 3. Using it on Windows and Linux

- **Windows**: double-click **`Iniciar-Teldra-Windows.bat`** (or the **`Teldra`** desktop shortcut, created with `Criar-Atalho-Windows.bat`). To stop: `Parar-Teldra-Windows.bat`. In `⚙️ Settings → 💾 Disks & Startup` you can **turn the drive on/off**, **change the letter (`E:`–`X:`)** and **enable silent start with Windows** (no black window).
- **Linux**: extract the **`Teldra-Linux`** package (or copy the app folder) and run `./Instalar-Linux.sh` (once). Then use **Menu → Teldra** or `./Iniciar-Teldra-Linux.sh` (works with only Google Drive, only Telegram, or both).
- **Telegram**: in `⚙️ Settings → ✈️ Telegram` you can enter your credentials (`api_id`/`api_hash`), sign in with a **QR code** or **phone + 2FA**, and adjust the **anti-FloodWait Rate Limits** (**Default** 8 workers / **Conservative default** 4 workers, plus custom values).
- **Git**: the project has a Git repository with a strict `.gitignore` (it never includes `dados/`, credentials, tokens, `node_modules/` or `vendor/`).

---

## 4. Main features of the panel

- **Direct root `/`**: everything fully visible on Windows, Linux and Android (compatible with the TeleDrive format).
- **Global filters**: **`🎬 Videos (All)`**, **`🎵 Audio (All)`**, **`🖼️ Images (All)`**, **`📄 Documents (All)`** list items from every folder and subfolder of both clouds.
- **Google Drive-style navigation and management**: **`←` `→` `↑`** arrows, **`＋ New`** to the right of the filter bar (including **Upload whole folder**), multiple selection, drag and drop to move (even between clouds), a visual **Move to...** dialog, right-click menu, **Starred ⭐**, **Recent 🕐**, **Trash 🗑️** (Telegram 30 days + native Google Drive) and the **Details `ⓘ`** pane.
- **Modular side panel**: the Drive, Subfolders, Settings & Accounts and Virtual disks sections collapse with a click on their title and change height by dragging the line below them (double-click resets). The side panel changes width by dragging its right edge and hides with **`⇤`**, a double-click on the edge or **Ctrl+B** (the **`☰`** at the top shows it again). Everything is remembered.
- **Window, tray and quitting**: the panel opens in its own window. Closing it (✕ or **Esc** with nothing open) leaves Teldra running with an icon in the tray next to the clock; click it to get back to the panel, and its right-click menu has Open panel, Close panel, Restart Teldra and Quit Teldra. In **Settings → 💾 Disks & Startup** you can choose that closing the panel quits everything. At the top, the **⟳** button restarts the server and **⏻** quits Teldra (unmounts the drives, closes the panel and stops the server). **Parar-Teldra** also closes the window. On Linux the tray icon needs python3-gi (it comes with Mint).
- **Languages (Portuguese, English, Simplified Chinese)**: the panel follows the browser's language (Portuguese for Portuguese, Chinese for Chinese, English otherwise). To change it, **Settings → 💾 Disks & Startup → Language**. The tray icon and the Windows installer follow the same choice.
- **Three views**: **Details** (Name, Date modified, Type and Size columns, sorted by clicking the title and resized by dragging the divider), **Thumbnails** (cards) and **Icons** (large icons). Move, rename and delete are in the right-click menu and in the selection bar.
- **Audio & video player + subtitles (CC)**: playlist, previous/next, repeat, shuffle, music mini player and **`.srt`/`.vtt`/`.ass`/`.ssa`/`.sub`/`.sbv`** subtitles (automatic + from the PC, with ±0.5 s delay). With a single subtitle file in the folder it is picked automatically, whatever its name. Holding Previous/Next rewinds or fast-forwards. **✕** (or Esc) stops and closes the player. **🗕 Minimise** keeps it playing while you browse: videos go to a system window you can move anywhere, on top of other programs, with Teldra's controls and subtitles (Edge and Chrome; other browsers use the simple Picture-in-Picture or a small window in the corner of the panel), and music goes to the mini player. Closing that window brings the video back to the player.
- **Videos the panel cannot play**: Teldra first tries to play them directly and then to adapt them without converting. If only conversion works, it asks first: **Open in the system program** (recommended), **Convert video (heavy)** or Cancel, with a "Remember my choice" box (changed in **Settings → 💾 Disks & Startup**).
- **Heavy videos**: read-ahead buffer, a "Loading… X%" pause only when the video really stalls (with "Continue now"), a warning when the video needs more than Telegram delivers, and **Create light version** in the right-click menu (~5 Mbps, up to 1080p, the original is kept).
- **Convert to MP4**: before uploading videos the TV cannot play (Xvid/DivX, WMV, MPEG-2, HEVC…), Teldra asks whether to convert them to MP4 (H.264) or upload them as they are; the default is in Settings. For videos already in the cloud, **Convert to MP4** is in the right-click menu, with the exact codec, the estimated size and an option to keep a copy on the PC.
- **Open in the system program**: in the right-click menu of each file, in the video's right-click menu and in the player's **↗ System program** button. Videos and music open in **VLC** if it is installed (Teldra finds it by itself), through the local address, without needing the mounted drive. Without VLC, or for other files, it opens through the mounted drive with the program the system uses for that type; if the drive is not mounted, Teldra offers to mount it. Encrypted files work in both cases.
- **📺 Cast to your TV (Chromecast and DLNA, experimental)**: the **📺 Cast** button in the video player, the music player (and mini player) and the photo viewer looks for devices on the network (Chromecast, Google TV, Nest Mini and DLNA Smart TVs/receivers) and sends what is playing there, from where it was, with the chosen subtitles. While casting, the player's buttons control the TV (Play/Pause, skips, time bar, volume, Previous/Next; the list keeps going on its own). The **📺** button at the top of the panel is always there: it lights up while casting, shows the device and the file, and its **⏹ Stop casting** disconnects even if sending is stuck. **⏹ Stop**, shown only while casting, stops the TV and closes the player; closing the player with **✕** leaves the TV playing and shows the «Casting to…» bar. Changing the subtitles does not restart the video: a Chromecast switches at once, a DLNA TV reloads the video and continues from the same point. Photos have **◀ Previous** and **Next ▶**. Chromecast (including v2) only plays H.264 and VP8 video: with FFmpeg, the others (Xvid/DivX, HEVC, WMV…) are converted on this PC in real time, and if only the sound is the problem (AC3, DTS) only the sound is converted. Without FFmpeg the file is sent as it is. DLNA TVs always get the original file. The TV fetches the file from the PC (port 8390): the Windows installer opens that port in the Firewall for private networks only; when running from the folder, Windows asks once whether Node may accept connections (choose "Private networks"). If the rule is missing or Windows blocks Teldra, the Cast menu says so and offers **Allow in Firewall** (asks for administrator permission; private and domain networks only). The menu shows the known devices at once and always searches again in the background. Some TVs (such as Samsung) ask on their own screen, the first time, whether to allow this device: nothing plays until you accept. If a DLNA TV does not appear, use **➕ Add TV by IP**: it works directly with Samsung TVs, and for other brands you can enter the full address of the TV's description. The TV is saved, checked on every search and can be removed with **✕**. The networks searched, who answered and why a device was refused are written to `servidor.log`.

## 5. Encryption (compatible with TeleDrive)
In **Settings → 🔒 Encryption** Teldra uses the same encryption as TeleDrive (Android and Windows):
- **Restore key**: type the recovery phrase you used in TeleDrive. The encrypted files of that channel then appear in the panel and on the drive, and open normally.
- **Encrypt uploads** (per drive): whatever you upload to that drive is encrypted. If the channel has no copy of the key yet, you create the recovery phrase here. If it already has one, you type its phrase.
- In Telegram, encrypted files only show up as `….part`, with no name or thumbnail. The previews Teldra keeps on the PC are encrypted too.
- The key is stored in `dados/cifra.json`, on this PC. Without the phrase and without this key, the encrypted files are lost.
- **Change phrase** (per drive): the key stays the same and the files do not change. Teldra stores a new copy of the key in the channel with the new phrase and deletes the old ones that the current phrase opens. Nothing needs to be done on the phone.
- **Change key**: creates a new key (protected by the same phrase) and, in the background, re-uploads every encrypted file of every drive with it. Afterwards you need to do **Restore key** again on the phone (Teldra or TeleDrive).
- **Remove encryption** (per drive): re-uploads that drive's encrypted files without encryption and turns encrypted uploads off.
- Change key and Remove encryption first show how many files and how many GB will be downloaded and uploaded, and ask you to type APAGAR. They run in the background with a progress bar, Pause, Resume and Cancel, and carry on after Teldra restarts. Each original is only deleted after the new copy is confirmed in Telegram. The old key stays stored on this PC.

## 5b. Sync folders (FreeFileSync style)
In the side panel, **🔄 Sync folders** links a folder on the PC to a folder on a Teldra drive (Telegram or Google Drive).
- **Mirror**: the drive becomes identical to the PC folder. What is no longer on the PC goes to Teldra's **Recycle Bin**; it is never deleted for good.
- **Update**: only uploads new and changed files and never deletes anything on the drive.
- **Compare** first shows what will be uploaded, which folders will be created and what goes to the Recycle Bin. Only then do you click **Sync**. If more than 10% of the drive's files would go to the Recycle Bin, you have to tick the confirmation box. Without it, Teldra only uploads.
- The comparison uses size and modification date and does not spend requests to Telegram. Empty files (0 bytes) are left out. By default the **Ignore** list already leaves out `Thumbs.db`, `desktop.ini`, `~$*` and `*.tmp`.
- The bar shows the percentage by bytes, the current file, the speed and the time left, with **Pause** and **Cancel**. Uploads follow the **Rate Limits**. On a FloodWait, the sync pauses and resumes by itself. If the drive has encryption on, files are uploaded encrypted.
- **Every N minutes**: the sync runs by itself while Teldra is open. In an automatic sync, deletions above 10% wait for confirmation.
- The pairs and the memory of the last sync are stored in `dados/sincronizacao.json`.

## 6. Installers (Windows and Linux)

To install Teldra on another PC without installing anything else. The installers bundle Node and rclone and, if you want, ffmpeg and, on Windows, WinFsp. The panel opens in the system's Edge or Chrome.

- **Build (on either system):** in the project's `03_Instaladores` folder, double-click `Construir-Instaladores.bat` (Windows) or `Construir-Instaladores.sh` (Linux). It first asks for the system (Windows, Linux or both) and then what to include (only Teldra, or Teldra and the dependencies: ffmpeg). Enter accepts the default answer (the system you are on, with dependencies). If the ffmpeg `.deb` of the same version is already in `03_Instaladores/dist`, it asks whether to reuse it (Enter) or rebuild it. Without dependencies, Windows gives `Teldra-Setup-<version>-light.exe`, which updates Teldra and keeps the ffmpeg already installed. To run without questions: `--windows`, `--linux` or `--os-dois`, `--com-deps` or `--sem-deps`, `--forcar` (rebuilds the dependencies) and `--sim` (accepts all defaults). Only Node needs to be installed; the rest is downloaded the first time. The `.exe` uses Inno Setup: on Windows it installs itself through winget; on Linux it only works with Wine (`sudo apt install wine`).
- **Portable (zip, no install):** in `03_Instaladores/Portatil`, double-click `Fazer-Portatil.bat` (Windows) or `Fazer-Portatil.sh` (Linux). It asks for the system and whether the zip is **empty** (Enter: no accounts or keys, to give to someone or start from scratch) or **with your data** (Telegram session, Google Drive, keys and settings; the cache and the window profile are left out). The zip with data gives access to your accounts: it is only for you, do not share it. It goes to `Portatil/saida`. Without questions: `--windows` or `--linux`, `--vazio` or `--com-dados`, `--sim`.
- **Choosing what to install (Windows):** the installer has "Full", "Minimal" and "Custom". You can leave out:
  - **ffmpeg:** without it there are no embedded subtitles, no video thumbnails, no conversion of videos the browser cannot play and no conversion for the TV.
  - **WinFsp** (ticked by default): without it there is no drive letter in Explorer (the panel still works). If it is already installed, it shows as "already installed" and is left as it is.
- **Teldra-only mode (installed Windows):** for slow PCs that choke on Windows Update. In the Start menu, **Turn on Teldra-only mode** cuts internet access for every program except Teldra (Windows Firewall blocks outgoing connections and only lets through this installation's node, rclone and ffmpeg). **Turn off Teldra-only mode** puts everything back. It asks for administrator permission. With the mode on there is no Windows Update or antivirus updates, and links that open in the system browser do not load: connect Google Drive for the first time with the mode off. Uninstalling Teldra turns the mode off. It is an optional installer component, unticked by default: to get it, choose "Custom" and tick it. It is meant for PCs dedicated to Teldra, where the rest of the system should not have internet.
- **Installing on Linux:** everything with `sudo apt install ./teldra_<version>_amd64.deb ./teldra-ffmpeg_<version>_amd64.deb`. The second one is optional; the first brings `fuse3` as a dependency.
- **What is installed:** in the panel, in Settings → 💾 Disks & Startup → Components, you see what you have and what you lose with what is missing. Teldra works with any combination.
- **Linux without apt (for example Tiny Core):** use the portable folder and copy into it the `vendor/ffmpeg` folder from a PC where it is installed (`/opt/teldra/vendor/ffmpeg`), or take it from the `.deb` with `ar x package.deb && tar xzf data.tar.gz`. The panel needs a browser on the system.
- **Where the data is kept:** in the installed version, in `%LOCALAPPDATA%\Teldra` on Windows and in `~/.local/share/teldra` on Linux. The portable folder (this one) keeps using `dados/`.
- **Uninstalling:** on Windows, in Settings → Apps. If Teldra installed WinFsp, it is removed too; if it was there before, it asks whether to remove it (default: no). At the end it asks whether to delete the data (default: no). On Linux, `sudo apt remove teldra` (also removes teldra-ffmpeg). The data is never deleted.
- The licenses of the bundled programs are in the installation's `licencas` folder.
