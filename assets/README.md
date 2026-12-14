# Assets

Phase 1 ships no image files. The office is drawn with temporary pixel art generated in code by
`apps/desktop/renderer/src/game/assets/placeholderAtlas.ts`.

To use real artwork, add sprite sheets here and implement the `SpriteAtlas` interface
(`apps/desktop/renderer/src/game/assets/atlas.ts`) on top of them, then pass that atlas to
`OfficeCanvas.create`. The interface documents the size and anchor conventions; the game engine
itself does not need to change.
