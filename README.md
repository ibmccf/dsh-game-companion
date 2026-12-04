# 肥鱼实况 / Fat Fish Live

Screen access for a model playing a **story-driven puzzle game** with you — it looks, you play.

- `game_look` — capture the game window now, return a PNG path for `read_image`; `frames:2–9` returns a grid of the last few moments, `hd` keeps the full width.
- `game_watch` — report the background sampler that saves a frame only when the scene changes, and remembers when it last moved.
- `game_events` — read the timestamped timeline of picture changes, on-screen text and speech (`lastSec` for "just now", `sinceId` to continue).

The sidebar **盯屏** switch is the single entry point for every capture feature: only the player turns it on or off. While it is off, nothing samples the screen, transcribes audio, or wakes the model — and no tool can start it.

No input control, no packaging of native modules, Windows only. See [docs/DETAIL.md](docs/DETAIL.md) for configuration and limits,
and [docs/INSTALL.md](docs/INSTALL.md) for the optional OCR / speech-to-text sidecars (they live in `ocr/` and `asr/`, not in this repo).

## Install

Installed as a local directory through the app: **Plugins → Add plugin**, or the profile's patch layer:

```yaml
- insert:
    - id: game-companion
      name: 'dsh-game-companion'
      config:
        windowTitle: 'The Room|Rusty Lake'
```

Set the game to borderless-windowed: exclusive fullscreen often captures black.

## License

MIT — see [LICENSE](LICENSE).
