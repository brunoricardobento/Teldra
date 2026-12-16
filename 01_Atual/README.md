# Teldra

Teldra — mounts your Google Drive account. Read, write, edit and stream. Cross-platform; compatible with the TeleDrive format.

## Highlights (v3.12.0)
- **Native Google Drive (API v3 + `changes.list`)**: real-time delta sync without `bisync` or duplicate versions, quick sign-in in the browser (rclone's public OAuth or your own credentials), resumable 8 MiB uploads, Range streaming, Google Docs export and native Trash/Starred.
- **Telegram (compatible with the TeleDrive `td1:` format)**: nested subfolders, videos over 2 GB in 512 MiB parts, anti-FloodWait protection and sharing of existing accounts without changing the identifiers on the drive.
- **Adaptive mode**: only Telegram → root `/`; only Google Drive → root `/`; both → `/Telegram` + `/GoogleDrive` with direct transfer between clouds.
- **Media player + document editor**: streaming with external/embedded subtitles (MKV), audio track switching, mini player, document viewer and editor in separate windows, and casting to Chromecast/DLNA (experimental).
- **Full cache control (`⚙️ Settings → 🧹 Cache`)**: automatic cleanup of orphan temporary files on start, `--vfs-cache-max-age 5m`, configurable limits and manual cleanup.

See the full guide in **[GUIA-DE-USO.md](GUIA-DE-USO.md)**.
