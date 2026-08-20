# CineWall

CineWall is an Omarchy Quattro bar widget that searches TMDB for a movie, detects the focused Hyprland display, downloads every suitable 4K backdrop with live progress, and sets the highest-rated match as the current Omarchy background.

The plugin ID is `zen.cinewall`. Upgrades from the earlier `zen.premiere-pulse` build automatically copy the legacy keyring credential and read the previous state.

## Installation

```bash
omarchy plugin add https://github.com/ZenDeveloper7/CineWall.git --enable
```

## Selection rules

Before fetching image files, the helper reads `hyprctl -j monitors` and selects the focused active display (or the largest active display as a fallback). It then requests the movie's image metadata and keeps only backdrops that:

- are at least 3840 pixels wide;
- are large enough for the detected display;
- are landscape images;
- are within 10% of the display's aspect ratio, avoiding severe cropping.

All matching originals are downloaded. The highest-rated match is set immediately; the others are available through Omarchy's regular background cycle.

## Requirements

- Omarchy 4 (Quattro) on Hyprland
- Node.js 20 or newer
- `libsecret` (`secret-tool`) and a working desktop keyring
- A free [TMDB API Read Access Token](https://www.themoviedb.org/settings/api)

## API credentials and marketplace releases

CineWall deliberately ships without an API key. Every user supplies their own TMDB API Read Access Token, which is stored only in that user's desktop keyring. Never commit an API key or bearer token to the repository, manifest, screenshots, examples, or marketplace package.

TMDB's developer API is for non-commercial use with attribution. A paid, ad-supported, or otherwise revenue-generating release requires a separate written commercial agreement with TMDB; it is not enabled by generating a different token in account settings.

## Storage

The token is stored in the desktop keyring. Downloaded images are placed in the supported per-theme user background folder:

```text
${XDG_CONFIG_HOME:-~/.config}/omarchy/backgrounds/<current-theme>/
```

Widget state is stored with user-only permissions at:

```text
${XDG_STATE_HOME:-~/.local/state}/omarchy-cinewall/state.json
```

Remove the token with:

```bash
secret-tool clear service zen.cinewall credential tmdb-read-token
```

## Usage

1. Open CineWall from the bar.
2. Paste a TMDB API Read Access Token if one is not already stored.
3. Search for a movie.
4. Choose **Get all 4K**.
5. Use **Set** on any downloaded image, or middle-click the bar icon to cycle backgrounds.

## Validation

```bash
node tests/worker.test.mjs
qmllint -I /usr/share/omarchy/shell Service.qml BarWidget.qml
omarchy plugin validate .
```

This product uses the TMDB API but is not endorsed or certified by TMDB.

Before marketplace submission, include one of TMDB's approved logos in an About or Credits area and review the current TMDB API terms, including attribution and cache-retention requirements.

## License

MIT
