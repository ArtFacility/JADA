# Shortcuts beside those of Paint.NET and Clip Studio Paint

Compared on 2026-12-27 with the official lists: [Paint.NET](https://paint.net/doc/latest/KeyboardMouseCommands.html) (revision of 14 October 2026) and Clip Studio Paint
([tools](https://help.clip-studio.com/en-us/manual_en/780_shortcuts/Tool_Shortcuts.htm), [menus](https://help.clip-studio.com/en-us/manual_en/780_shortcuts/Menu_Shortcuts.htm)).
The list the app uses is `web/src/draw/commands.ts`; the sheet under `?` is made from it. "Both" is the default, the other two are presets on the screen "Change keys".

| What | Paint.NET | Clip Studio | JADA, both | Preset Paint.NET | Preset Clip Studio |
|---|---|---|---|---|---|
| Brush | B, P (pencil) | P (pen, pencil), B | B, P | same | same |
| Eraser | E | E | E | same | same |
| Fill | F | G | F, G | F | G |
| Select | S | M | S, M | S | M, S |
| Select what touches | S four times | W | W | same | same |
| Move | M | K | V, T | M, V, T | K, V, T |
| Take a colour | K | I | K, I | K | I |
| Lines and shapes | O | U | O, U | same | same |
| Move the canvas | H, Space | H, Space | H, Space | same | same |
| Swap colours | X | X | X | same | same |
| Size | [ and ] | [ and ] | [ and ] | same | same |
| Whole drawing | Ctrl+B | Ctrl+0 | Ctrl+0, Ctrl+B | Ctrl+B | Ctrl+0 |
| Real size | Ctrl+0 | Ctrl+Alt+0 | Ctrl+Alt+0 | Ctrl+0 | same |
| Merge down | Ctrl+M | Ctrl+E | Ctrl+M, Ctrl+E | Ctrl+M | Ctrl+E |
| Layer above, below | Alt+PgUp, PgDn | Alt+], Alt+[ | all four | PgUp, PgDn | brackets |
| Invert the selection | Ctrl+I | Ctrl+Shift+I | both | Ctrl+I, Ctrl+Shift+I | Ctrl+Shift+I |
| Hide all panels | none | Tab | Tab | same | same |

**Different on purpose:** Chrome keeps Ctrl+N, Ctrl+T, Ctrl+W, Ctrl+Shift+N and Ctrl+Shift+T for itself. So transforming (Ctrl+T in Clip Studio) is V or T here, and a new layer (Ctrl+Shift+N in both) is N.
T is the text tool in both programs; JADA has none.

## Frames

| What | Key | In quick mode (Q) |
|---|---|---|
| Previous, next frame | comma, full stop | A, D, round in the clip; held down they flip at its speed |
| New empty frame | Alt+W | W |
| Copy | Alt+Shift+W, all chosen frames | Shift+W, this drawing |
| Play and stop | Shift+Enter | S |
| Onion skin | Alt+C | C |
| Hold for 1 to 4 | none, a field in the timeline | 1, 2, 3, 4 |
| Take the frame out | none, a button in the timeline | Shift+X |

Quick mode takes its keys first: S, W and C do something else there than outside. The screen "Change keys" says so beside each command that loses a key.

## Pixel art and game UI

| What | Key |
|---|---|
| The painting or its heights | Alt+H |
| Outline around what is painted | Shift+O |
| Replace a colour | Shift+K |
| Place tiles; on an ordinary layer: make it a tilemap | Shift+T |
| Grid and guides, on and off | Shift+G |
| Move the guides of a piece of UI | Shift+U |
| Start with a rough shape | Shift+S |
| A line with even steps | Shift while drawing it with the shape tool |

While the tile tool is chosen, the keys for flipping (Shift+H, Shift+V) and turning (Shift+R) turn the tile that will be placed.
