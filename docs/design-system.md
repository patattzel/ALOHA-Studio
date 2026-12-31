# Design, editing and sharing

Can a musician tell whether to bring in a damaged violin today?

## Start with a real task

Attach a photo in **Workspace → Chat**. Tell Studio what the visitor needs to decide.

> We repair string instruments in Basel. Today we take walk-ins from 2 to 5 pm. Put those hours beside my photo of a violin bridge. Write it like a notice on the workshop door.

Open the draft on a phone. Can you find the hours without scrolling?

::: details If the first design feels generic

Ask for a different composition. Try “Make the hours the largest thing on the page. Keep the photo below them on phones.”

Studio asks the agent to consider several layouts and avoid invented claims, decorative numbering and rows of interchangeable cards. A product grid or a numbered procedure can still make sense. Small edits and faithful migrations should preserve existing choices.

Chat supports headings, emphasis, lists, links, tables and code. It shows raw HTML as text and displays alt text for remote Markdown images so reading a message does not contact the image host.
:::

## Edit a sentence in Preview

Editors save to the draft. Administrators using **Instant Live** can publish a passing edit automatically. To review first, choose **Settings → Site → Safe Preview → Publish**.

1. Open **Workspace → Preview → Edit text**.
2. Click a heading or a short paragraph and change the hours.
3. Choose **Save text**. Studio applies the wording and runs the configured checks.

::: details Shortcuts and text you cannot select

Save with **Cmd + Enter** on Mac or **Ctrl + Enter** elsewhere. **Esc** cancels.

Studio needs one identifiable static element in a saved view. For repeated text, database values or sentences spanning several tags, use **Pick Element** and describe the change in Chat. Reload if someone changed the draft while you edited.
:::

## Check search and sharing

Open **SEO** in Preview. Check the title, description, canonical URL and sharing image. If the hours changed, check for an old time in the description too.

::: details How Studio fills missing tags

For ordinary public HTML pages, Studio uses the main heading and site name for missing or generic titles, the first substantial paragraph for a missing description and the public address without query parameters for the canonical URL. These defaults follow the rendered page. Specific authored titles and descriptions take priority.

Studio fills missing Open Graph and Twitter card tags. It skips automatic additions on common sign-in and account routes, `noindex` pages, partial responses and documents above one million characters.

Previews and restricted sites send a `noindex` header. A draft can still show its future sharing details. Protect private content with access controls. Search engines and social networks may cache or rewrite previews.
:::

::: details Use your own sharing image

Ask Chat to mark a local landscape photo.

```html
<img data-share src="/static/photos/bridge.jpg" alt="A maple violin bridge on the workbench">
```

An explicit sharing image wins. Otherwise Studio looks for a marked PNG, JPEG or WebP under `/static/`. Its fallback is one locally generated 1200 × 630 PNG with the site name and host, shared across pages. The SEO panel displays this artwork and lists other image URLs.
:::

## Preview videos and admin approvals

Turn off **Pick Element** and **Edit text**. Click the video’s load button and check the provider.

**Load video** shares your IP address with that provider. The player opens separately without a referrer. **Cancel** keeps the poster.

::: details If the video will not play

Open **Video won’t play?** if you see “The operation is insecure”. The browser may restrict cookies or storage. The provider may block embeds. Try **Watch on** when available.

For a missing player address, ask the editor to add a public HTTPS embed URL to `data-aloha-player-url` on the load button. Studio recognises supported SRF, YouTube and Vimeo player URLs. Ask an administrator to check other players.
:::

::: details Approve or remove an exact player address

1. Choose **Review in Settings** on the blocked player or open **Settings → Site → Preview embeds**.
2. Compare **Exact HTTPS embed URL** with the provider’s instructions. Use a public player outside the Studio and Live hosts. Omit credentials, tokens, redirects and wildcards. Anyone with preview access can see approved addresses.
3. Choose **Approve URL**, confirm the host and reopen the player. Each load still requires confirmation. A project can have up to 32 additional addresses.
4. Choose **Remove** to block the next load. If another administrator changed the list, choose **Reload list** first.

Approval covers Studio Preview only. Selecting a video in a [migration brief](migrate.md#review-links-and-fonts) tells the agent which player to build. Check the published page’s click-to-load behaviour and privacy notice separately.
:::

## Stylesheets and optional presets

In a blank starter, put custom styles in `static/css/app.css`. Appearance settings update `static/css/theme.css` with colours, spacing and font variables.

::: details Preset values and specialist starters

Specialist starters also use local `base.css` and `components.css` files. Add clear `data-aloha` labels to help editors pick elements in Preview.

| Preset ID | Use | Accent | Background | Mode | Radius | Density |
| --- | --- | --- | --- | --- | --- | --- |
| `clean` | Workspaces | `#0f766e` | `#f8fafc` | Auto/Light | `10px` | `1.0` |
| `warm-paper` | Newsletters | `#b45309` | `#faf7f2` | Light | `8px` | `1.05` |
| `verein` | Clubs and events | `#1d4ed8` | `#f4f7fb` | Light | `12px` | `1.0` |
| `dark-studio` | Dashboards | `#14b8a6` | `#0f1419` | Dark | `10px` | `0.95` |
| `kompakt` | Dense tables | `#0369a1` | `#f8fafc` | Light | `6px` | `0.85` |
:::

## Studio logo

Generated sites keep their own logo and favicon.

::: details Update Studio’s orange A

Edit the root `logo.svg`. Studio uses it through `src/web/logo.svg` for the interface and browser tab. Keep the mark orange (`#ff5429`) on light and dark backgrounds without a tile. Use the same mark in walkthrough titles and posters.

Refresh the transparent 256 × 256 PNG for Cloudron, the README and documentation with librsvg from the repository root.

```sh
rsvg-convert logo.svg -o logo.png
cp logo.png docs/public/logo.png
```
:::
