# Design, editing and sharing

## Start with a real task

In **Workspace → Chat**, describe the visitor, the decision they need to make and the material you have. A useful first message might be

> We repair string instruments in Basel. A musician should know whether to bring a damaged instrument in today. Lead with today's walk-in hours and the photo of the violin bridge I attached. Keep the language as direct as a handwritten workshop notice.

For a new design, Studio asks the agent to consider different compositions, choose one based on the brief and carry it through the whole site. Its suggestions vary with the project and request. The same brief in the same project gets consistent starting points. A model can still produce similar results. Ask for a different composition if the first draft feels generic.

By default the agent avoids decorative section numbers, repeated tile grids, unnecessary labels and invented claims. The browser review can flag patterns such as a row of interchangeable cards without actions. A selectable product grid or a numbered procedure can still make sense. A small edit or faithful migration should keep the existing visual choices.

## Edit a sentence in Preview

As an editor or administrator, open **Workspace → Preview**, choose **Edit text** and click a heading or a short, self-contained paragraph. Correct the wording, then choose **Save text** or press **Cmd + Enter** on Mac or **Ctrl + Enter** elsewhere. **Esc** cancels the edit.

Studio applies the wording directly and runs the configured checks. Editors save to the draft. As an administrator, choose **Settings → Site → Safe Preview → Publish** before editing if you want to review the result first. **Instant Live** can publish a passing change automatically.

Studio needs to identify one static element in a saved view. If a repeated phrase is ambiguous, a value comes from a database or the sentence spans several tags, use **Pick Element** and describe the change in Chat. Reload if the draft changed while you were editing.

Chat formats headings, emphasis, lists, links, tables and code blocks. Raw HTML stays visible as text. Remote Markdown images show their alternative text so reading a message does not contact the image host.

## Check search and sharing

Open **SEO** in Preview to inspect the current page. The panel shows the title, description, canonical URL and sharing details. It displays Studio's generated artwork and lists other image URLs. Ask in Chat to change specific wording or select another image.

On ordinary public HTML pages, Studio fills gaps when serving the page. It uses the main heading and site name for missing or generic titles, the first substantial paragraph for a missing description and the configured public address without query parameters for the canonical URL. These defaults follow the rendered page when you edit the text. Specific authored titles and descriptions take priority. Review those separately when content changes.

Studio also fills missing Open Graph and Twitter card tags. To use a particular photo, ask the agent to mark an existing local landscape image in the page.

```html
<img data-share src="/static/photos/bridge.jpg" alt="A maple violin bridge on the workbench">
```

An explicit sharing image has priority. Otherwise Studio looks for a marked PNG, JPEG or WebP under `/static/`. With neither, it generates a 1200 × 630 PNG locally from the site name and host. The fallback is shared across pages. Use a dedicated image for a specific article or campaign.

Previews and restricted sites send a noindex header. A draft can still show the sharing details you would get after publication. Studio skips automatic additions on common sign-in and account routes, pages marked `noindex`, partial responses and documents above one million characters. Keep private data behind access controls. Search engines and social networks may cache or rewrite previews.

## Preview videos and admin approvals

Turn off **Pick Element** and **Edit text**, then click the video’s load button in Preview. Studio shows the provider before connecting. Choose **Load video** to share your IP address with that provider or **Cancel** to leave the poster in place. Studio opens the player separately from the draft and sends no referrer.

If you see “The operation is insecure”, open **Video won’t play?**. The browser may be restricting cookies or storage, or the provider may block embedded playback. Try the **Watch on** link when available. A missing player address needs a change to the page. Ask the editor to put the public HTTPS embed URL in `data-aloha-player-url` on the load button.

Studio recognises supported SRF, YouTube and Vimeo player URLs. If a different player is blocked, ask an administrator to review it.

1. Choose **Review in Settings** on the blocked player, or open **Settings → Site → Preview embeds**.
2. Check **Exact HTTPS embed URL** against the provider’s embed instructions. Use a public player outside the Studio and Live hosts. Omit credentials, tokens, redirects and wildcards. Anyone with preview access can see approved addresses.
3. Choose **Approve URL**, confirm the host and reopen the player. Each load still asks for confirmation. The project can have up to 32 additional addresses.
4. Choose **Remove** to block the next load. If another administrator changed the list, choose **Reload list** before editing.

Approvals apply only to Studio Preview. Check the published page’s click-to-load behaviour and privacy notice separately. Selecting a video in a [migration brief](migrate.md#review-links-and-fonts) only tells the agent which player to build.

## Stylesheets and optional presets

The blank starter gives the project its own `static/css/app.css`. Keep custom layout and typography there. Appearance settings update `static/css/theme.css`, which defines colours, spacing and font variables. Specialist starters also use the local `base.css` and `components.css` stylesheets. Use meaningful `data-aloha` labels to help people select elements in Preview.

| Preset ID | Personality | Accent | Background | Dark Mode | Radius | Density |
| --- | --- | --- | --- | --- | --- | --- |
| `clean` | Crisp everyday SaaS & workspace | `#0f766e` | `#f8fafc` | Auto/Light | `10px` | `1.0` |
| `warm-paper` | Editorial, notes & community newsletters | `#b45309` | `#faf7f2` | Light | `8px` | `1.05` |
| `verein` | Clubs, events & volunteer portals | `#1d4ed8` | `#f4f7fb` | Light | `12px` | `1.0` |
| `dark-studio` | Focused night mode & dashboards | `#14b8a6` | `#0f1419` | Dark | `10px` | `0.95` |
| `kompakt` | High-density tables, CRM & admin portals | `#0369a1` | `#f8fafc` | Light | `6px` | `0.85` |

## Studio logo

The orange geometric A (`#ff5429`) identifies ALOHA Studio. It appears on light and dark backgrounds with no tile behind it. Generated sites keep their own identity and favicon.

Edit the root `logo.svg` to change the mark. Studio uses it for the interface and browser tab through `src/web/logo.svg`. Cloudron and the README use the transparent 256 × 256 PNG. To refresh both PNG files from the repository root, use librsvg and run

```sh
rsvg-convert logo.svg -o logo.png
cp logo.png docs/public/logo.png
```

Use the same mark in the titles and posters of Studio walkthroughs.
