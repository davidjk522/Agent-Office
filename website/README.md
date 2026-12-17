# Agent Office homepage

The site at https://davidjk522.github.io/Agent-Office/. It is built with Astro from the
[AstroWind](https://github.com/arthelokyo/astrowind) template (MIT, see `LICENSE.md`), cut down to
the parts this page uses and given the app's colors.

```sh
npm install
npm run dev       # http://localhost:4321/Agent-Office/
npm run build
```

- Text: `src/i18n/ko.ts` (shown at `/`) and `src/i18n/en.ts` (shown at `/en/`). Change both.
- Sections: `src/components/Homepage.astro`. Menu and footer: `src/navigation.ts`.
- Colors: `src/components/CustomStyles.astro` and `src/assets/styles/tailwind.css`.
- Screenshots: `src/assets/images`. The video and its first frame: `public/video`.

Pushing a change in this folder to `main` publishes it (`.github/workflows/website.yml`).
