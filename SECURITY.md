# Security policy

Please report suspected vulnerabilities through GitHub's private vulnerability reporting feature for the CineWall repository. Do not include API tokens, private file paths, or other sensitive data in a public issue.

CineWall stores TMDB and FrameThrower tokens in the desktop keyring and passes token input through standard input rather than command arguments. All worker HTTP requests reject redirects. FrameThrower preview URLs must use HTTPS on an approved host, cannot contain credentials or custom ports, and are never returned to QML. Approved previews are downloaded with strict media-type and byte limits, converted to a local user-only cache file, and only that local path may be displayed.

Wallpaper downloads are constructed from validated TMDB paths, accept only supported raster media types, enforce streamed byte limits, and are written only to the current Omarchy theme's background directory. Deletion is limited to regular CineWall-owned files under the Omarchy backgrounds root.

CineWall is unsandboxed user-level code loaded by Omarchy Shell. Review the repository before installation. Marketplace validation is not a security audit or warranty.
