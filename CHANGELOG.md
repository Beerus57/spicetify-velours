# Changelog

All notable changes to Velours are listed here. Versions follow [Semantic Versioning](https://semver.org).

## [1.0.2] - 2026-12-12

### Fixed

- The Jam badge can be clicked again: it opens Spotify's Jam panel (copy the invite link, manage or end the Jam), in the player bar and in the Now Playing view.

## [1.0.1] - 2026-12-09

### Fixed

- After closing and reopening the Now Playing view, the karaoke sweep and the glow no longer came back until Spotify was restarted.

## [1.0.0] - 2026-12-09

First public release.

- Dark color scheme with slightly cool blacks; the accent color comes from the album art (Spotify's own color extraction, kept readable in OKLCH).
- Full-screen Now Playing view, opened by Spotify's **Lyrics** and **Full screen** buttons.
- Synced lyrics from Spotify, line by line, with a smooth karaoke sweep and a soft glow on the line being sung. Click a line to jump to it, scroll to browse (auto-follow resumes after 3 s).
- The artist's Canvas video as the backdrop (drawn at the display's refresh rate), or the high-resolution cover art. Toggle with `V`.
- Lossless badge with a live equalizer driven by Spotify's audio analysis.
- Queue panel, play count, Jam badge with participants' avatars.
- Keyboard shortcuts: `F`, `L`, `Q`, `V`, `Space`, `Esc`.
- Interface in US English, or French when Spotify is set to French.

[1.0.2]: https://github.com/Beerus57/spicetify-velours/releases/tag/v1.0.2
[1.0.1]: https://github.com/Beerus57/spicetify-velours/releases/tag/v1.0.1
[1.0.0]: https://github.com/Beerus57/spicetify-velours/releases/tag/v1.0.0
