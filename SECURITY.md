# Security policy

Please report suspected vulnerabilities through GitHub's private vulnerability reporting feature for the CineWall repository. Do not include API tokens, private file paths, or other sensitive data in a public issue.

CineWall stores TMDB and FrameThrower tokens in the desktop keyring and passes size-limited token input through standard input rather than command arguments. All worker HTTP requests reject redirects. TMDB and FrameThrower JSON responses are streamed through an explicit byte limit before parsing, including when `Content-Length` is absent or incorrect. Provider strings and result counts are bounded before entering state or QML. TMDB poster and FrameThrower preview URLs must use HTTPS on an approved host, cannot contain credentials or custom ports, and are never returned to QML. Approved previews are downloaded with strict media-type and byte limits, converted sequentially under ImageMagick memory, map, disk, dimension, and execution-time limits into a local user-only cache file, and only that local path may be displayed.

Wallpaper downloads are constructed from validated TMDB paths, require the declared media type, file signature, and destination extension to agree, enforce streamed byte limits and a per-operation count limit, and are written only to the current Omarchy theme's background directory. Deletion and display are limited to regular CineWall-owned files under the Omarchy backgrounds root.

CineWall is unsandboxed user-level code loaded by Omarchy Shell. Review the repository before installation. Marketplace validation is not a security audit or warranty.
