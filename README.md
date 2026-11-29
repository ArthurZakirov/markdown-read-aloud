# Markdown Read Aloud — Local

The Markdown reader supports:

- A persistent document outline
- Local images
- Mermaid diagrams
- Rendered tables
- Word-by-word speech highlighting

English playback uses the same native macOS synthesizer as Codex Voice.

## Install on macOS

1. In VS Code, run **Extensions: Install from VSIX…** and choose the `markdown-read-aloud-local` package.
2. Open a Markdown file. If another editor opens, run **View: Reopen Editor With…**, choose **Configure default editor for '*.md'**, and select **Markdown Review (Local)**.
3. Press **Play** or click a sentence. English playback follows the Codex Voice `speech_voice` setting in `~/.config/codex-voice/config.json`. When unset, macOS selects its default voice.

## Privacy

The following privacy properties apply to the local reader. VS Code and other extensions have their own settings.

- **Speech and export.** Speech runs on the Mac. The package omits cloud speech clients and hosted audio export.
- **Telemetry.** The package contains no telemetry client.
- **Images.** The reader blocks remote document images.
- **Reading position.** The reader saves your position and a short text excerpt in local VS Code workspace storage.
