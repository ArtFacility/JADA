<p>
  <img src="web/public/icon.png" alt="JADA" width="72">
</p>

# JADA

**Just Another Drawing App** — a lightweight browser drawing tool made for game art.

I wanted a single place where my game sprites, animations, tiling textures, heightmaps, pixel art, and UI panels all share the same indexed colour palettes, keep their versions, and export cleanly to a game folder. Instead of bouncing between several programs and scripts, JADA puts those pieces together in one simple web app.

## What's in it

- **Indexed palettes** — every pixel stores a slot number rather than a raw colour. Change a palette colour once and every layer, frame, and drawing that uses it updates on the spot, with support for palette variants and colour ramps.
- **Drawing & animation** — brushes, erasers, gap-closing bucket fills, curves, shapes, selections and transforms, layers, frames, clips, onion skinning, and a live corner preview.
- **Pixel art & tilemaps** — crisp pixel mode, pixel grid, and tile painting where editing one tile updates every place it is used.
- **Seamless textures & heightmaps** — wrap-around painting across canvas edges, plus bump/height layers with live lighting preview and normal map export.
- **Game UI pieces** — nine-slice margin guides, multi-state widgets (normal, hover, pressed, focused, disabled), hand-drawn wobble frames, and direct Godot `Theme` export.
- **Library, to-do list & live viewing** — organise art by project, keep a shared request list of what the game still needs, save older versions automatically, and watch another user draw live in read-only mode.
- **Solo or self-hosted** — run locally on your own machine, or self-host a multi-user server with built-in accounts and per-project roles. One Go binary, plain files on disk, no database.

JADA is free software under the [Apache License 2.0](LICENSE) — anything you draw with it is completely yours.

## Getting started

You'll need **Node 22** (or newer) and **Go 1.26** (or newer):

```sh
npm install
npm run build
cd server
go run . -identity local -data ../data -web ../build/web
```

Then open `http://127.0.0.1:8109`.

To host a shared server with logins and per-project permissions (`-identity accounts`), see [docs/SELF_HOSTING.md](docs/SELF_HOSTING.md).

## Docs & links

| Topic | File |
|---|---|
| Self-hosting & accounts | [docs/SELF_HOSTING.md](docs/SELF_HOSTING.md) |
| Keyboard shortcuts | [docs/SHORTCUTS.md](docs/SHORTCUTS.md) |
| Third-party licences | [THIRD_PARTY.md](THIRD_PARTY.md) |

## CLI for scripts & coding agents

`tools/jada` lets scripts or coding agents list finished art, pull PNGs / sprite sheets / Godot resources straight into a game folder, or add entries to a project's to-do list:

```sh
tools/jada list --project "My Game"
tools/jada pull my-game/hero art/hero --godot
tools/jada pull "My Game" ui --ui
tools/jada todo add --project "My Game" --size 64x64 --frames idle,run "Player sprite"
```

Agents can only read finished art and manage their own requests — they can never modify or delete your drawings.
