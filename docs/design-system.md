# ALOHA UI Kit & Studio Design System

ALOHA Studio separates **what the Studio looks like** from **what generated apps look like** while sharing one disciplined CSS token language. Generated apps remain **100% zero-build, zero-CDN, and class-clean** (no Tailwind utility soup, no npm build pipelines).

## Studio logo

The orange geometric A (`#ff5429`) identifies ALOHA Studio. It appears on light and dark backgrounds with no tile behind it. Generated sites keep their own identity and favicon.

Edit the root `logo.svg` to change the mark. Studio uses it for the interface and browser tab through `src/web/logo.svg`. Cloudron and the README use the transparent 256 × 256 PNG. To refresh both PNG files from the repository root, use librsvg and run

```sh
rsvg-convert logo.svg -o logo.png
cp logo.png docs/public/logo.png
```

Use the same mark in the titles and posters of Studio walkthroughs.

---

## 1. Zero-Build Generated App Architecture ("ALOHA UI Kit")

New sites start with a minimal heading, semantic HTML, theme variables and an app-owned `static/css/app.css`. Choose layout and visual style based on the audience, content and primary task. Keep existing custom styles when adding features. The optional specialist starters also link the two UI Kit stylesheets. All starters load `app.css` last, so the app can define its own palette, typography, density and components without losing those changes when Studio rewrites the theme.

The available stylesheets include

1. **`/static/css/theme.css` (Studio-managed variables):**
   Defines `:root` custom properties and optional `[data-theme="dark"]` overrides:
   - Colors: `--aloha-bg`, `--aloha-surface`, `--aloha-surface-alt`, `--aloha-text`, `--aloha-text-muted`, `--aloha-border`, `--aloha-accent`, `--aloha-accent-contrast`, `--aloha-accent-soft`, `--aloha-success`, `--aloha-warning`, `--aloha-danger`
   - Geometry & Typography: `--aloha-radius`, `--aloha-space-unit`, `--aloha-font-sans`, `--aloha-font-mono`, `--aloha-shadow`
   - Density multiplier: `--aloha-density` (`0.85` compact · `1` comfortable · `1.15` airy)
2. **`/static/css/base.css` (Classless Semantic Foundation):**
   Clean Pico-inspired defaults for `<main>`, `<header>`, `<nav>`, `<article>`, `<section>`, `<table>`, `<form>`, `<input>`, `<select>`, `<textarea>`, `<button>`, and `<dialog>` using only `var(--aloha-*)` tokens.
3. **`/static/css/components.css` (15–20 Curated Components with `data-aloha` Picker Labels):**
   - `.aloha-shell`, `.aloha-nav`, `.aloha-hero`, `.aloha-card`, `.aloha-stat-grid`
   - `.aloha-btn`, `.aloha-btn-primary`, `.aloha-btn-ghost`, `.aloha-btn-danger`
   - `.aloha-badge`, `.aloha-alert`, `.aloha-auth-card`, `.aloha-table-wrap`
   - `.aloha-tabs`, `.aloha-modal`, `.aloha-empty`, `.aloha-avatar`, `.aloha-chip`
   Every structural element carries human-readable `data-aloha="..."` attributes (e.g. `data-aloha="Navigation Bar"`, `data-aloha="Sign-In Card"`, `data-aloha="Project Table"`) so **Click-to-Edit** displays approachable names instead of CSS selectors.

---

## 2. Five Built-in Appearance ("Aussehen") Presets

Editing **Aussehen** in Studio updates `static/css/theme.css` directly through the Control Plane, triggers zero LLM calls (**€0.00**), passes the Pre-Serve Gate, and creates an immediate **Time Machine** checkpoint (`Trigger: appearance`):

| Preset ID | Personality | Accent | Background | Dark Mode | Radius | Density |
| --- | --- | --- | --- | --- | --- | --- |
| `clean` | Crisp everyday SaaS & workspace | `#0f766e` | `#f8fafc` | Auto/Light | `10px` | `1.0` |
| `warm-paper` | Editorial, notes & community newsletters | `#b45309` | `#faf7f2` | Light | `8px` | `1.05` |
| `verein` | Clubs, events & volunteer portals | `#1d4ed8` | `#f4f7fb` | Light | `12px` | `1.0` |
| `dark-studio` | Focused night mode & dashboards | `#14b8a6` | `#0f1419` | Dark | `10px` | `0.95` |
| `kompakt` | High-density tables, CRM & admin portals | `#0369a1` | `#f8fafc` | Light | `6px` | `0.85` |

---

## 3. Automated Style & Accessibility Lints (Gate + Auto-Review)

- **Hard-blocked in Safe Mode / Gate:** External `<script src="https://...">` or `<link rel="stylesheet" href="https://...">` CDNs (must use `/static/vendor/*` or `/static/css/*`).
- **Linted & Flagged by Auto-Review:**
  - Hardcoded `#hex` / `rgb(...)` colors inside `.lua`, `.etlua`, or `components.css` outside `theme.css`.
  - Unescaped output tags `<%- ... %>` without explicit security justification.
  - Inline click-to-edit components missing semantic labels or form inputs missing `<label>`.

---

## 4. Studio Control Plane Visual Language

- **Calm Craftsmanship:** High-craft neutral surfaces (`#f6f7f9` light / `#0f1418` dark) with a single restrained coastal-teal accent (`#0f766e` / `#14b8a6`) — deliberately avoiding purple-on-dark gradients, noisy card nesting, or developer IDE clutter.
- **System Typography & Zero External Asset Dependencies:** Uses native system UI stack + tabular figures for costs, counts, and timestamps, with inline crisp Lucide-style SVG icons instead of random emojis.
- **Reduced Motion:** All transitions respect `@media (prefers-reduced-motion: reduce)`.
