# Avatar algorithm (termBot)

termBot draws each bot as a 12×12 header pixel sprite (6 terminal rows), a 10×10 pinned-grid sprite (5 rows),
and a 6×4 sidebar icon (2 rows, with row 3 always transparent `'......'` so stacked rows never bleed). This file
pins the algorithm so the Maestro web app can draw the same bot the same way. The shared spec, with golden values
both repos test, is Maestro's `docs/AVATARS.md`; the web app vendors this repo's `src/ui/avatar.ts`.

## Which body

| `avatar` | Body |
| --- | --- |
| unset, empty, the server default `🤖`, `✦`, a `data:` image or a `/avatars/…` path | robot |
| `🤖 ⚙ 🛠 💻 🧑‍💻 👾` | robot |
| `🍄` | mushroom |
| `👻` | ghost |
| `🐱 😺 😸 🐈 🦁 🐯 🦊` | cat |
| `🫧 💧 🧪 🐸` | slime |
| any other emoji | blob, mushroom, ghost, cat or slime, picked by a seeded RNG from `FNV-1a(id + "|" + emoji)` |

## Robot variation

```
h    = fnv1a32(id)            // offset 0x811c9dc5, prime 0x01000193, over UTF-16 code units
seed = fmix32(h)              // murmur3 finaliser: h^=h>>>16; h*=0x85ebca6b; h^=h>>>13; h*=0xc2b2ae35; h^=h>>>16
field(k, n) = ((seed >>> (8 + 4k)) & 15) % n

HUES = [4, 22, 38, 95, 150, 172, 192, 210, 232, 262, 286, 318, 340]
hue        = HUES[(seed & 0xff) % 13]
saturation = 62 + field(5, 16) * 1.2          // %
antenna    = ['single', 'double', 'none', 'bent'][field(0, 4)]
head       = ['square', 'dome', 'wide'][field(1, 3)]
eyes       = ['visor', 'round', 'square', 'cyclops'][field(2, 4)]
mouth      = ['grille', 'smile', 'flat', 'teeth'][field(3, 4)]
ears       = ['bolts', 'none', 'discs'][field(4, 3)]
```

A custom `agent.color` (anything but the server default `#6366f1`, with saturation above 15%) replaces the
hue and clamps saturation to 45–85%. The variant only depends on the id, so unset and `🤖` look the same.

Golden value: id `abc` → FNV-1a `0x1a47e90b` → seed `0x1cc93dbc` → hue 192, double antenna, square head,
round eyes, grille mouth, ear bolts. `test/unit/text.test.ts` checks this.

## Palette

From `hue` and `saturation` (`s`), HSL: outline `(hue, 0.6s, 27)`, body `(hue, s, 60)`, light
`(hue, s+10, 76)`, shadow `(hue, 0.9s, 44)`, eye white `#f6f7fb`, pupil `#1e1e2c`, cheek `(350, 85, 74)`,
accent `(hue+160, 90, 62)`.

The sprite shapes are in `src/ui/avatar.ts` (`robotSprite12`, `robotSprite10`, `SMALL_ROBOT`) — chunky 3-tone
(`l`/`b`/`s`) rounded smiling faces without heavy 1px outlines, and zero-bleed small icons (`row 3 = '......'`).
