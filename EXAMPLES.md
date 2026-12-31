# Examples

## Assistant
A small example using `fm serve` on macOS 27.

```shell
patchwork --model system "who are you?"
Workspace: /Users/dszlucha/workspace/patchwork
Provider: http://127.0.0.1:1976
Model: system
```

I am a coding agent developed by Apple.

```shell
Summary: success; 1/20 model calls; 0 tool calls (0 ok, 0 errors); 2.4s
         usage: prompt 584; completion 19; total 603; latest prompt 584; peak prompt 584 tokens
         tools: 0 read-only, 0 mutating; finish reasons: stop
```

## Tools
A small qwen model served by Ollama.

```shell
patchwork --model qwen3.5:4b "what tools do you have?"
Workspace: /Users/dszlucha/workspace/patchwork
Provider: http://127.0.0.1:11434
Model: qwen3.5:4b
```

I have access to four file manipulation tools:

1. **`list_files`** - Recursively lists files under a directory, skipping .git and node_modules folders, not following symlinks, and truncating at 500 files. It returns workspace-relative paths.

2. **`read_file`** - Reads UTF-8 text files from the workspace and returns their raw contents. Fails for files larger than 256 KB or binary files.

3. **`write_file`** - Creates or overwrites UTF-8 text files in the workspace, automatically creating any missing parent directories.

4. **`replace_in_file`** - Replaces exact text occurrences in a file. The `old_text` must match exactly once, so I need enough surrounding context to make it unique.

These tools all operate within the workspace you're working in. If you'd like me to use any of these for specific tasks, just let me know!

```shell
Summary: success; 1/20 model calls; 0 tool calls (0 ok, 0 errors); 11.5s
         usage: prompt 779; completion 316; total 1095; latest prompt 779; peak prompt 779 tokens
         tools: 0 read-only, 0 mutating; finish reasons: stop
```

## Game of Life
This example uses a smaller model served by openrouter.ai, capable of running on a consumer computer.

```shell
patchwork --model thinkingmachines/inkling-2-mini "write the game of life in typescript" --max-model-calls 50 --auto-approve
Workspace: /Users/dszlucha/workspace/test
Provider: https://openrouter.ai/api
Model: thinkingmachines/inkling-2-mini
[tool] list_files {}
       ok: Listed 0 files under workspace root
[tool] write_file {"path":"src/game.ts", "content":"export interface GameOfLifeConfig {\n width?: number;\n height?: number;\n /** Wrap-around (toroidal) topology. Defaults to tr…
       ok: Created src/game.ts (3035 bytes)
[tool] write_file {"path":"src/patterns.ts", "content":"import type { GameOfLife } from './game';\n\nexport type PatternCell = [number, number];\n\nexport interface PatternDef {\…
       ok: Created src/patterns.ts (1504 bytes)
[tool] write_file {"path":"src/main.ts", "content":"import { GameOfLife } from './game';\nimport { PATTERNS, placePattern } from './patterns';\n\nconst GRID_WIDTH = 110;\nconst G…
       ok: Created src/main.ts (5764 bytes)
[tool] write_file {"path":"src/styles.css", "content":"* {\n box-sizing: border-box;\n}\n\n:root {\n --bg: #0d1117;\n --panel: #161b22;\n --panel-border: #2a3340;\n --text: #e6ed…
       ok: Created src/styles.css (2645 bytes)
[tool] replace_in_file {"path":"src/game.ts", "old_text":" readonly width: number;\n readonly height: number;\n readonly wrap: boolean;", "new_text":" readonly width: number;\n readon…
       ok: Replaced 1 occurrence in src/game.ts
[tool] write_file {"path":"index.html", "content":"<!doctype html>\n<html lang=\"en\">\n <head>\n <meta charset=\"UTF-8\" />\n <meta name=\"viewport\" content=\"width=device-widt…
       ok: Created index.html (1714 bytes)
[tool] write_file {"path":"package.json", "content":"{\n \"name\": \"game-of-life\",\n \"version\": \"1.0.0\",\n \"private\": true,\n \"description\": \"Conway's Game of Life in …
       ok: Created package.json (335 bytes)
[tool] write_file {"path":"tsconfig.json", "content":"{\n \"compilerOptions\": {\n \"target\": \"ES2020\",\n \"module\": \"ESNext\",\n \"moduleResolution\": \"bundler\",\n \"lib\…
       ok: Created tsconfig.json (410 bytes)
[tool] replace_in_file {"path":"src/styles.css", "old_text":"label.speed {", "new_text":"#patterns {\n display: contents;\n}\n\nlabel.speed {"}
       ok: Replaced 1 occurrence in src/styles.css
[tool] write_file {"path":"README.md", "content":"# Conway's Game of Life\n\nA TypeScript implementation of Conway's cellular automaton.\n\n## Rules\n\nFor every cell:\n\n- a liv…
       ok: Created README.md (985 bytes)
[tool] write_file {"path":".gitignore", "content":"node_modules/\ndist/\n"}
       ok: Created .gitignore (20 bytes)
[tool] read_file {"path":"src/main.ts"}
       ok: Read src/main.ts (5764 bytes)
[tool] write_file {"path":"src/patterns.ts", "content":"import type { GameOfLife } from './game';\n\nexport type PatternCell = [number, number];\n\nexport interface PatternDef {\…
       ok: Overwrote src/patterns.ts (1578 bytes)
[tool] replace_in_file {"path":"src/main.ts", "old_text":" function loop(now: number): void {\n const dt = now - lastTime;\n lastTime = now;", "new_text":" function loop(now: number):…
       ok: Replaced 1 occurrence in src/main.ts
[tool] replace_in_file {"path":"README.md", "old_text":"drop classic patterns (glider, block, blinker, toad, beacon) at random positions.", "new_text":"drop classic patterns (glider, …
       ok: Replaced 1 occurrence in README.md
[tool] list_files {}
       ok: Listed 9 files under workspace root
[tool] read_file {"path":"src/game.ts"}
       ok: Read src/game.ts (3026 bytes)
```

The Game of Life implementation is complete. Nothing has been executed (no shell/network in this environment), so files are in place but untested — the TypeScript compile, the Vite build, and runtime behavior are unverified.

**What was created:**

- **`src/game.ts`** — the engine: a pure, DOM-free `GameOfLife` class. Grid stored in two reusable `Uint8Array` buffers (no per-frame allocations), toroidal wrap (toggleable), neighbor counting, the standard rules (survive with 2–3, revive with exactly 3), plus `step()`, `randomize()`, `clear()`, `snapshot()`, and `countAlive()`.
- **`src/patterns.ts`** — verified-classic patterns (glider, block, blinker, beehive) and a placement helper that drops a pattern at a random fully-inside position.
- **`src/main.ts`** — browser demo: canvas rendering with dark theme, paint/erase by clicking and dragging, Play/Pause/Step/Random/Clear, speed slider (1–60 gen/s via an accumulator in a `requestAnimationFrame` loop), wrap toggle, pattern spawn chips, live generation/alive-count HUD, and a delta-clamp so tab-restoral doesn't dump hundreds of steps at once.
- **`index.html`** + **`src/styles.css`** — page shell and dark aesthetic.
- **`package.json`**, **`tsconfig.json`**, **`README.md`**, **`.gitignore`** — scaffolding; `npm run dev` / `npm run build` (type-check + build) / `npm run preview`.

One design note: the README/demo originally offered toad/beacon, but I only shipped patterns I can verify confidently by hand — glider, block, blinker, and beehive.

```shell
Summary: success; 12/50 model calls; 18 tool calls (18 ok, 0 errors); 48.1s
         usage: prompt 94674; completion 30885; total 125559; latest prompt 13338; peak prompt 13338 tokens
         tools: 4 read-only, 14 mutating; finish reasons: tool_calls, tool_calls, tool_calls, tool_calls, tool_calls, tool_calls, tool_calls, tool_calls, tool_calls, tool_calls, tool_calls, stop
```

## Output
A playable game with one issue with play/pause.
![alt text](image.png)

## Issues
There was one bug in which the play/pause button doesn't pause the game. While prompting the model to fix the pause issue in main.ts it kept rereading main.ts and got stuck. I suspect that because the tool loop is not pruning old calls it's confusing the model.