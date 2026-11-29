# Markdown Read Aloud — Local

Review Markdown in VS Code with an outline, rendered tables and word-by-word highlighting. Playback uses installed system voices and prefers Premium voices for the selected locale. When no matching local voice is available, the reader pauses.

## Install on macOS

1. In VS Code, run **Extensions: Install from VSIX…** and choose the `markdown-read-aloud-local` package.
2. Open a Markdown file. If another editor opens, run **View: Reopen Editor With…**, choose **Configure default editor for '*.md'**, and select **Markdown Review (Local)**.
3. Optional: For the English voice tested with this reader, install **Ava (Premium)** in macOS Accessibility voice settings.
4. Press **Play** or click a sentence to start listening.

## Privacy

The following privacy properties apply to the local reader. VS Code and other extensions have their own settings.

- **Speech and export.** Speech runs on the Mac. The package omits cloud speech clients and hosted audio export.
- **Telemetry.** The package contains no telemetry client.
- **Images.** The reader blocks remote document images.
- **Reading position.** The reader saves your position and a short text excerpt in local VS Code workspace storage.
