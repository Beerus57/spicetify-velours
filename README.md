<div align="center">

# Velours

**A calm dark theme for [Spicetify](https://spicetify.app), with a full-screen Now Playing view built for lyrics.**

[![Release](https://img.shields.io/github/v/release/Beerus57/spicetify-velours)](https://github.com/Beerus57/spicetify-velours/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Spotify 1.3.x](https://img.shields.io/badge/Spotify-1.3.x-1db954)
![Spicetify 2.x](https://img.shields.io/badge/Spicetify-2.x-orange)

![Velours: Now Playing view with synced lyrics](images/demo-espresso.gif)

</div>

## Features

- **Album art accent.** The accent color follows the song playing, picked by Spotify's own color extraction and adjusted in OKLCH so text stays readable.
- **Now Playing view.** Spotify's **Lyrics** and **Full screen** buttons open a full-window view: the artist's Canvas video (or the cover art) on the left, lyrics on the right, player controls at the bottom left.
- **Synced lyrics.** Spotify's lyrics, line by line. The current line fills with a smooth karaoke sweep and a soft glow; the rest of the block glides into place. Click a line to jump to it, scroll to browse; auto-follow resumes after 3 seconds.
- **Canvas or cover art.** The looping Canvas video is drawn at your display's refresh rate. No Canvas? The high-resolution cover art takes its place. Press `V` to choose.
- **Live equalizer.** When Spotify plays Lossless, the badge shows an equalizer driven by Spotify's audio analysis of the song.
- **The details.** Queue panel, play count, Jam badge with participants' avatars, no flash when the Canvas loads.
- **Light on resources.** No `MutationObserver`, no `backdrop-filter`; animations stay on the GPU and the view does nothing while closed.

| With lyrics | Without lyrics |
| --- | --- |
| ![Lyrics view](images/lyrics-espresso.png) | ![Cover art view](images/no-lyrics.png) |

## Keyboard shortcuts

| Key | Action |
| --- | --- |
| `Space` | Play / pause |
| `F` | Full screen on / off |
| `L` | Show / hide lyrics |
| `Q` | Show / hide the queue |
| `V` | Background: Canvas video or cover art |
| `Esc` | Exit full screen, then close the view |

## Install

### From the Marketplace

Open **Marketplace** in Spotify, go to **Themes**, search for **Velours** and select **Install**.

### Manually

1. Download this repository and copy the `Velours` folder into Spicetify's `Themes` folder (run `spicetify path userdata` to find it).
2. Run:

   ```sh
   spicetify config current_theme Velours color_scheme Dark inject_css 1 replace_colors 1 inject_theme_js 1
   spicetify apply
   ```

### Uninstall

```sh
spicetify config current_theme "" color_scheme ""
spicetify apply
```

## Compatibility

Tested with Spotify 1.3.12 and Spicetify 2.46 on Windows. The Canvas video, lyrics and audio analysis come from Spotify itself: when a song has none, Velours falls back to the cover art.

## Credits

- Icons: [Phosphor Icons](https://phosphoricons.com) (MIT).
- Lyrics, Canvas videos, colors and audio analysis: Spotify.

## License

[MIT](LICENSE)
