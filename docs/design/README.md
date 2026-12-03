# ZimaTools design — ZimaOS-inspired

The web UI follows the visual language of the ZimaOS WebUI so it feels at home next to it,
and pushes a few things further.

## Taken from ZimaOS (the language, not the files)

| ZimaOS | ZimaTools |
| --- | --- |
| Monochrome "silk" wallpaper (black / light grey) | Our own silk SVG (`apps/web/src/assets/silk-*.svg`), drawn from scratch, inlined in the CSS |
| Frosted-glass panels, `backdrop-filter: blur(24px)` | `.card-z`, sidebar, app cards: `--glass`, `--blur: 24px`, inner highlight + soft shadow |
| Very round corners (20–28 px) | `--radius: 26px`, `--radius-md: 20px`, `--radius-sm: 14px` |
| One blue accent (`#0057FF`) on neutral greys | `--accent` = `#0057ff` (light) / `#3d7bff` (dark) |
| Squircle app icons on white tiles | `.app-icon` (14–18 px radius, white tile for logos), home "app dock" |
| 270° ring gauges with a gradient | `Ring` in `components/Gauge.tsx` |
| Space Grotesk display font | `@fontsource-variable/space-grotesk` (SIL OFL 1.1), headings and figures |

## "En mieux"

- **Readable gauges**: value in the centre, unit, label, sub-line outside the ring, threshold
  ticks (warning / critical) on the arc, colour by level, legend for used vs reserved VRAM.
- **Charts**: theme-aware axes and tooltips (re-coloured live on theme switch), larger ticks,
  an explicit "collecting live samples…" state instead of an empty grey block.
- **Storage alert**: a glass card with a coloured rail, an icon, a count, one block per issue
  and the action highlighted; sits at the top of the home page, before everything else.
- **Hierarchy**: alerts → system widgets (clock, CPU, memory, storage) → GPU → apps dock + MCP.
- **Empty and loading states**: `EmptyState` component (apps, search with "clear search"),
  skeletons shaped like the final content.
- **Mobile**: glass bottom dock with icons + labels, 2-column widgets, 4-column app dock;
  tablet: icon-only sidebar.
- **Dark and light mode**: `auto` (follows the system) → light → dark, toggle in the sidebar
  and in the mobile top bar, saved in `localStorage` (`zt-mode`), applied before first paint.

## Licence notes

- **Not reused**: IceWhale logos, ZimaOS wallpapers (`zimaos01/02.jpg`), illustrations
  (`images/welcome`, `images/storage`, …) and the BrittiSans font are IceWhale property and are
  **not** shipped here. They were only looked at (read-only copy from the NAS WebUI) as a reference.
- **Ours**: the silk wallpapers, tokens, CSS, ring gauge and every inline SVG icon (simple
  Lucide-style strokes drawn for this project).
- **Third-party, free**: Space Grotesk (SIL Open Font License 1.1, via Fontsource). App logos
  keep coming from the sources already used by ZimaTools (CasaOS labels / known logos).

## Screenshots (mock API)

| Before | After |
| --- | --- |
| ![](screens/before-index-1440.jpg) | ![](screens/after-index-1440.jpg) |
| ![](screens/before-index-390.jpg) | ![](screens/after-index-390.jpg) |
| ![](screens/before-disks-1440.jpg) | ![](screens/after-disks-1440.jpg) |

More: `after-apps-1440`, `after-apps-390`, `after-gpu-1440`, light mode in French
`after-light-fr-index-1440` / `-390`.
