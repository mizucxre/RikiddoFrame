<p align="center">
  <img src="public/icon.png" width="120" alt="RikiddoFrame" />
</p>

<h1 align="center">RikiddoFrame</h1>
<p align="center">A video editor where the AI does most of the work.<br/>"Rikiddo" means liquid: a frame that flows wherever you tell it to.</p>
<p align="center"><b>English</b> · <a href="README.ru.md">Русский</a></p>

---

RikiddoFrame is a desktop editing suite with a regular timeline and an AI panel next to it. You describe the result you want — the AI cuts the clips, arranges them, writes titles and animations, finds footage and voices the text. Everything it makes is saved to a library and can be reused in one click, without generating it again and paying for the same tokens twice.

## Download

The Windows installer is on the [Releases](https://github.com/mizucxre/RikiddoFrame/releases/latest) page. The build is not code-signed, so Windows SmartScreen shows a warning on first launch.

## Status

Version 0.2.1 — an early build made for personal use. Editing, export, captions, auto-reframe, noise removal, Shorts and the AI tools were tested on real files. Voice-over engines (and therefore dubbing and "video from a script" end to end), sign-in with a Claude account and the stock search with real keys have not been tested yet.

## Features

**Manual editing**
- Multi-track timeline: drag, trim, razor, split at the playhead, snapping, copy and paste, undo and redo.
- Video, images, audio, text. Position, scale, rotation, opacity, crop, color correction, blend modes.
- Keyframe animation, ready-made entrances and exits, speed, volume, fades.
- Preview where clips can be dragged and scaled right in the frame.
- Hover scrub: move the mouse over the timeline and the preview shows the frame under the pointer while the playhead stays put.
- The playhead is dragged by its handle in the ruler; near the edge the timeline scrolls on by itself.
- **Transitions** as a first-class thing: 20 built-in types (dissolve, dip to black, flash, push, wipe, iris, zoom, whip pan, spin, blur, glitch, pixelate). A transition sits centred on the cut, the clips stay where they are, and it is shown on the timeline and edited in the clip properties.
- Detach audio from a video clip (for J-cuts and L-cuts), split a clip at scene changes, freeze frame at the playhead.
- Built-in sound effects generated on your computer: whoosh, swish, impact, riser, pop, click, ding, glitch.
- Safe-zone overlay for vertical video (TikTok, Reels, Shorts — approximate) and a rule-of-thirds grid in the preview.
- Markers on the ruler (the M key) that clips snap to.
- Recording of the screen, single windows and your voice from the microphone.
- Saving the current frame as an image — for a cover.

**Editing with AI**
- Sign in with a **Claude** or **ChatGPT** account, or use a key for the Claude API, **OpenRouter** or **AgentRouter**.
- The AI edits the project with the same operations you do: every change shows up on the timeline and can be reverted with one button.
- It looks at frames of the result and of the footage, finds and cuts pauses, searches the web for material and downloads it into the project.
- It writes **elements** — animations drawn by code: titles, lower thirds, counters, charts.
- **Editing know-how built in**: the AI has a reference on cuts and pacing, transitions, motion design, typography, short-form structure, sound and color, and opens the right topic before doing that kind of work.
- **Token-saving by design**: the reference is read on demand instead of being sent with every request; the project, the library and your style notes are re-sent only when they changed; unused ChatGPT (Codex) features are switched off; the chat warns when a conversation gets expensive.

**Speech and sound**
- **Captions from speech**: the voice is recognised on your computer and captions follow it word by word, highlighting the word being spoken. The text can be edited afterwards.
- **Editing by meaning**: the AI sees a transcript with timecodes and can cut slips, repeats and unneeded parts.
- **Music ducking**: the music volume drops by itself when someone speaks.
- **Loudness levelling** of clips to one level.
- **Beat detection**: tempo and beats of the music; cuts and accents land on the beat.
- **Filler words**: "um", "uh", "you know" (and their Russian counterparts) are cut by the transcript together with the pause after them; the list is editable.
- **Voice clean-up**: the noise is measured in a pause of the recording and exactly that noise is removed, plus low rumble. Three strengths; room echo is removed only partly.

**Ready-made AI workflows** (the lightning button in the message box)
- **Cut into Shorts**: the AI finds the most engaging parts of a long video by its transcript and turns each into a separate vertical project with captions.
- **Video from a script**: from plain text — a voice-over, footage for every line, captions.
- **Auto-reframe**: when the frame format changes (for example 16:9 → 9:16) the video fills the frame and smoothly follows the person. Person detection runs on your computer.
- **Translation and dubbing**: translated captions with the original timing, and a voice in the target language over the lowered original.
- **Variants to choose from**: the AI builds two or three versions of a part; you switch between them with buttons and keep the best one.
- **Images from a description** — from the Media panel or by the AI. Three ways: a ChatGPT account (only if the models available to it include an image generator — not all do), an OpenAI key, or the free Pollinations generator that you switch on yourself (their logo in the corner, up to 1024 px, about one image per 45 seconds; the description is sent to their server).
- **Style memory**: notes about your taste (fonts, colors, pace) — the AI reads them in every project and extends them when you correct it.

**Library — so nothing is made twice**
- Elements, effects, commands, style presets and templates.
- The AI checks the library first and reuses what is there: inserting an item with other parameters costs next to nothing.

**Extensions written by the AI**
- **Effects** — processing of a clip's picture by code: glitch, RGB split, shake, anything.
- **Commands** — scripts that change the whole project: "a flash on every cut", "a zoom on every clip".
- Extension code runs in an isolated sandbox with no access to the disk, the network or the rest of the program.

**Built-in presets**
- Cards for "top 10" videos, a "before / after" comparison, a reaction in the corner, flashes on the beat, chroma key, RGB split, camera shake.

**Footage**
- Search of free stock video and photos (Pexels, Pixabay) with your own free key — from the Media panel or by the AI.

**Voice-over**
- Built-in neural voices (Russian, English, Kazakh, Ukrainian, German, Spanish, French, Turkish, Chinese) that work offline. The engine and each voice are downloaded on first use.
- Cloud voices from OpenAI and ElevenLabs with your own key.

**Export**
- MP4 (H.264 + AAC). Frames are encoded by the graphics card right in the editor; the file matches the preview frame for frame.
- Presets for TikTok, Reels, Shorts and YouTube.

**Interface**
- A menu bar right in the window's title bar, like in professional editors: File, Edit, Timeline, AI, View, Window, Help. Alt moves focus to the menus, Alt + the underlined letter opens one, then arrows and Enter.
- Settings (Ctrl+, or File → Settings…): language, what to open on startup, accent color and interface scale, preview quality, frame overlay, snapping, AI account and model, speech language and default voice, service keys, export defaults, and a keyboard shortcut reference. Settings are searchable and apply immediately.
- A gray interface with sea-colored accents: turquoise, azure, aquamarine or sea foam.
- The interface is available in English and Russian (the language is in Settings). The AI answers in the language you write to it in.

**Saving**
- The project saves itself after every change; Ctrl+S saves right away. The last project opens on startup; the others are in File → Recent projects.
- Files added from disk are not copied: the project refers to the original file. Do not move or delete the originals while you need the project. Downloaded, recorded, voiced and generated media are stored inside the project.

**Windows**
- Any panel — preview, timeline, AI, media — can be popped out into its own window and moved to a second monitor: every panel has a button for it. The program remembers which windows were open and where. Panel borders can be dragged.

## Run from source

You need [Node.js](https://nodejs.org) 20 or newer.

```bash
npm install
npm run build
npm run app
```

For development (the interface reloads on the fly and opens in a browser):

```bash
npm run dev
```

then open http://127.0.0.1:5177.

## Build the Windows installer

```bash
npm run dist
```

The file `RikiddoFrame-Setup-<version>.exe` appears in the `release/` folder. A single-file portable build: `npm run dist:portable`.

## Connecting the AI

| Way | What you need | Billing |
| --- | --- | --- |
| **Claude** — account sign-in | A Claude Pro or Max subscription. The "Sign in with Claude" button opens the sign-in in a browser. | Your subscription |
| **ChatGPT** — account sign-in | The [Codex CLI](https://github.com/openai/codex) installed (`npm install -g @openai/codex`) and `codex login` done. | Your ChatGPT subscription |
| **Claude API** | A key from the Claude Console. | Per token |
| **OpenRouter** | A key from [openrouter.ai](https://openrouter.ai/settings/keys). Claude, GPT, Gemini, Grok, DeepSeek and other models; Claude models work best with the editor. | Per token, from your OpenRouter balance |
| **AgentRouter** | A key from the [agentrouter.org](https://agentrouter.org/console/token) console. The model list comes from their site; models with the Claude format run through the bundled Claude Code, OpenAI-only models through the Codex CLI (install it first). AgentRouter warns that people who use it for things other than programming may be charged double. | Their pricing |

> **About signing in with a Claude account.** It is meant for personal use: you work in the editor with your own subscription on your own computer. If you distribute a build to other people, Anthropic does not allow offering claude.ai sign-in in third-party products without its approval — the "Claude API" mode is the one for such users.

## Keyboard shortcuts

| Key | Action |
| --- | --- |
| Ctrl+N / Ctrl+O | New project / open project |
| Ctrl+S | Save right away (autosave is always on) |
| Ctrl+I | Import media |
| Ctrl+E or Ctrl+M | Export video |
| Ctrl+, | Settings |
| F1 | Keyboard shortcut reference |
| F11 | Full screen |
| Alt | Go to the menu bar |
| Space | Play and pause |
| ← → | One frame back and forward (with Shift — 10 frames) |
| ↑ ↓ | To the previous and next clip edge |
| S or Ctrl+B | Split at the playhead |
| M | Add or remove a marker at the playhead |
| V / C | Selection / razor |
| Delete | Delete (with Shift — close the gap) |
| Ctrl+Z / Ctrl+Shift+Z | Undo / redo |
| Ctrl+X / Ctrl+C / Ctrl+V / Ctrl+D | Cut / copy / paste / duplicate |
| Mouse wheel | Scroll the timeline (with Shift — always sideways) |
| Ctrl+wheel | Zoom the timeline around the pointer |
| + / − | Zoom in / out |
| Shift+Z | Fit the project to the timeline |

## How it works

```
electron/   desktop shell: window, screen recording, popped-out panel windows
server/     local server: projects, media, ffmpeg, voice-over, AI
  ai/       providers (Claude, ChatGPT, Claude API, OpenRouter, AgentRouter), tools, system prompt
src/        interface (React)
  state/    project model and editing operations — shared by the human and the AI
  engine/   preview, exact frame-by-frame render, export, code sandbox
  ui/       panels
  i18n/     interface languages
```

- A project is plain JSON: tracks, clips, properties. Every change goes through one set of operations (`src/state/ops.ts`), so the AI and the interface always agree.
- The AI gets the editor's tools over the MCP protocol: the local server passes the call to the editor window, where it is executed and lands in the undo history.
- The preview and the export are drawn by the same function, so the file is exactly what you see on screen.
- The server listens on `127.0.0.1` only and rejects requests from other sites.

## Adding a language

Strings in the code are written in Russian and serve as keys. A translation is a dictionary "Russian string → translation" in `src/i18n/`: copy `en.ts`, translate the values and register the language in `src/i18n.ts`. The AI's own instructions (`server/ai/`) stay in Russian; the AI replies in the language of the user's message.

## Where the data lives

- When run from source — in the `data/` folder next to the program.
- In the installed version — in the user profile (`%APPDATA%\RikiddoFrame\data`).

Inside: `projects/` (projects, their media and exports), `library/` (the library), `tts/` (the voice-over engine and voices), `models/` (speech recognition and person detection models), `style.md` (notes about your style).

## Third-party components

- [FFmpeg](https://ffmpeg.org) — encoding and probing of media (shipped via the `ffmpeg-static` package, a GPL build).
- [Piper](https://github.com/rhasspy/piper) — offline speech synthesis (downloaded on first use).
- [Whisper](https://github.com/openai/whisper) via [Transformers.js](https://github.com/huggingface/transformers.js) — speech recognition on your computer (the model is downloaded on first use).
- [YOLOS-tiny](https://huggingface.co/Xenova/yolos-tiny) via Transformers.js — person detection for auto-reframe (the model is downloaded on first use).
- [Pollinations](https://pollinations.ai) — an optional free image generator; off until you switch it on.
- [Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk), [Model Context Protocol SDK](https://modelcontextprotocol.io), Electron, React, Vite.
