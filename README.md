<div align="center">

<img src="build/icon.png" width="96" alt="Factorio Mod Organizer icon">

# Factorio Mod Organizer

**A desktop mod manager for Factorio, in the spirit of Vortex and Mod Organizer 2.**

Browse and install from the mod portal, keep mods up to date, switch between mod sets in one click, and rebuild the exact mod list of any save.

[![Latest release](https://img.shields.io/github/v/release/SouthAsh1/Factorio-Mod-Organizer?style=flat-square&color=f29b26&label=download)](https://github.com/SouthAsh1/Factorio-Mod-Organizer/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/SouthAsh1/Factorio-Mod-Organizer/total?style=flat-square&color=5eb663)](https://github.com/SouthAsh1/Factorio-Mod-Organizer/releases)
![Windows](https://img.shields.io/badge/platform-Windows%2010%20%7C%2011-7dcaed?style=flat-square)
![Factorio](https://img.shields.io/badge/Factorio-0.14%20to%202.1-ffa200?style=flat-square)
[![License: MIT](https://img.shields.io/badge/license-MIT-b892ff?style=flat-square)](LICENSE)

<img src="docs/screenshots/installed.png" alt="Installed mods with the details panel and color-coded dependencies" width="100%">

</div>

## Download

Grab **`Factorio-Mod-Organizer-Setup-<version>.exe`** from the [latest release](https://github.com/SouthAsh1/Factorio-Mod-Organizer/releases/latest) and run it. Once installed, the app checks GitHub for new versions by itself and updates from **Settings → App updates**.

While this repository is private, GitHub only shows its releases to someone signed in, so the app needs a token to see them:
1. On GitHub, open **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**.
2. Under *Repository access*, pick **Only select repositories** and choose `SouthAsh1/Factorio-Mod-Organizer`. Under *Permissions*, set **Contents** to **Read-only**.
3. Paste the token into **Settings → App updates → GitHub access token** and click **Save token**. It is checked with GitHub, then stored encrypted on your PC.

> [!NOTE]
> The installer isn't code-signed, so Windows SmartScreen may say "Windows protected your PC" the first time. Click **More info → Run anyway**.

The app finds your Factorio folders, game version and mod portal login automatically (`%APPDATA%\Factorio`, the Steam install, and the token Factorio keeps in `player-data.json`). Everything can be overridden in Settings.

## Features

### Installed mods
- Enable and disable mods (writes `mod-list.json`), search and filter, pick which version loads when several are installed, delete to the Recycle Bin.
- Dependency problems are flagged (missing, disabled, wrong version, conflicts, wrong game version), with a one-click **Fix dependencies**.
- Dependencies are **color coded like the mod portal**: required green, optional blue, recommended purple, incompatible red, built-in orange.
- Click a dependency to jump to that mod. Your **mouse back and forward buttons** move through the trail.

### Updates, the way the game does them
Every installed mod is checked against the mod portal for the newest release built for *your* game version, on startup and on demand. **Update all** downloads them, verifies SHA1, and moves old versions to the Recycle Bin.

### Browse the mod portal
<img src="docs/screenshots/browse.png" alt="Browse Mods" width="100%">

The full mod list for your game version with search, categories, sorting and thumbnails. Each mod opens with its description and image gallery, every release (install any version), the changelog, and clickable dependencies.

<table>
<tr>
<td width="50%"><img src="docs/screenshots/details.png" alt="Mod details with gallery"></td>
<td width="50%"><img src="docs/screenshots/dependencies.png" alt="Mod dependencies"></td>
</tr>
</table>

There's also a **Mod Portal tab** with the real mods.factorio.com inside the app: download buttons install the mod and its required dependencies straight into your mods folder.

### Collections
<img src="docs/screenshots/collections.png" alt="A collection made from a save" width="100%">

Named sets of mods. **Activate** rewrites `mod-list.json` so exactly those mods load, built-in and DLC mods included.
- Before writing anything it shows what will change, what gets added, what still needs downloading, and any conflicts or mods built for another game version.
- Locked versions are pinned, and the required dependencies of the versions that will load are enabled automatically.
- Collections made from a save can lock the save's exact versions, like the game's *Sync mods with save*.
- They also keep the save's **startup mod settings** and write them to `mod-settings.dat` on activation (backed up first), so your settings match the save too.
- Install missing mods, add or remove mods, duplicate, and export or import (`.json`, a plain `mod-list.json`, or a save file).

### Saves
<img src="docs/screenshots/saves.png" alt="Saves" width="100%">

Reads the mod list each save was last played with (from `level.dat0`) for Factorio 0.14 through 2.1, and shows which mods are installed, newer, older or missing. **Create collection & activate** and download what's missing in one go.

### And also
- **Live sync with the game.** The mods folder is watched, so changes made in Factorio's own Mods menu, *Sync mods with save*, or in-game downloads show up immediately.
- **Safety.** Every change to `mod-list.json` keeps a timestamped backup you can restore from Settings, and the app warns you when Factorio is running (the game rewrites `mod-list.json` when it closes).
- **Your look.** UI scale from 70% to 175%, plus custom accent and background colors.
- **Remembers the window.** Size, position and maximized state are restored on the next launch.

<img src="docs/screenshots/settings.png" alt="Settings: appearance, app updates and about" width="100%">

## Building from source

Requires Node.js 22+ on Windows.

```powershell
npm install
npx install-electron   # newer npm versions skip Electron's download step
npm start
```

| Command | What it does |
| --- | --- |
| `npm test` | Unit tests, plus read-only checks against your real mods and saves folders. |
| `node test/dev-server.js` | Serves the UI at http://localhost:5174 in a normal browser, backed by the real logic but sandboxed (a temporary copy of `mod-list.json` and `mod-settings.dat`; deleting and downloading are disabled). |
| `npm run dist` | Builds `dist\Factorio-Mod-Organizer-Setup-<version>.exe`. `npm run dist:portable` builds a single portable `.exe`. |
| `npm run icon` | Regenerates the app icon from `build/make-icon.js`. |

Running a newer installer upgrades the existing install in place and keeps your settings. Uninstalling keeps your settings and collections in `%APPDATA%\Factorio Mod Organizer`.

### Publishing a release

1. Bump `version` in `package.json`.
2. Run `npm run release` with a `GH_TOKEN` environment variable that can write to this repository. It builds the installer and uploads it to a GitHub release together with `latest.yml` and the `.blockmap`.
3. Installed copies find the new version through `latest.yml`. Without it, **Check for updates** can't see the release.

### Project layout

```
src/main/          Electron main process and pure-Node logic
  manager.js         orchestration (install, updates, collections, saves)
  mods.js            mods folder scanner, mod-list.json read/write/backups
  modsettings.js     mod-settings.dat read/write/backups
  propertytree.js    Factorio property-tree format (mod-settings.dat, save settings)
  saves.js           save-file header parser
  portal.js          mods.factorio.com API client and cache
  downloader.js      download queue with SHA1 verification
  collections.js     collection storage, import/export
  updater.js         app self-update from GitHub releases
  windowstate.js     window size/position restore
src/renderer/      UI (plain ES modules, no build step)
test/              tests and the browser preview server
```

## License

[MIT](LICENSE). Factorio is a trademark of Wube Software Ltd. This project is not affiliated with or endorsed by Wube Software.
