# Run a festival with Atlas

Try dispatching a team to refill a water station at a simulated festival. The board starts with three open requests and five available teams. You can run it without an AI account.

On a fresh installation, sign in as an administrator and open **Workspace → Chat → Browse templates**. Select **Atlas Festival Operations**, leave the optional request empty and keep mail off. Choose **Only Me**, then **Next → Create & Launch**. Keep the site private and use fictional data. Anyone with access can assign teams and export the journal.

This walkthrough shows an English version of the demo. The bundled starter opens in German. You can use your browser’s page translation to follow along. Some labels may differ.

![Atlas at 18:30 with Rhine Stage at the lower right of the map and three requests in Dispatch](/atlas.png)

## Follow a request

1. On **Overview**, select **Rhine Stage** at the lower right of the map, then **Report here**. Enter *Refill the water station*, set the priority to **Urgent** and choose **Create request**.
2. Open the new request in **Dispatch**. Select **Nova** under **Available team** and choose **Assign team**. Nova is now busy, leaving four teams available.
3. Open **Schedule** and press **+15 min**. The simulated clock advances to 18:45. Filter by **Rhine Stage** to see five acts.
4. Open **Teams**, select Nova’s request and choose **Close request**. Nova is available again.
5. Reload the page and open **Journal**. Check that the water station request was completed. Choose **CSV** to download the sequence of events as `atlas.csv`.

On a default installation, SQLite saves the board between visits. Reload to see changes from other tabs. If a tab sends an old revision, Atlas rejects the change and refreshes the board. The clock stops at 23:30 and the board holds up to 200 requests, including closed ones.

## Change the look with an isolated agent

Open **Workspace → Chat → Terminal → Isolate**. Select Antigravity, review **Allowed HTTPS destinations** and choose **Start session**. At the guest prompt, try this before signing in.

```sh
agy-auto --explain 'Style .urgent in static/css/atlas.css'
```

Sign in with `agy login --no-browser` in the isolated guest. Ask for a visible change.

```sh
agy-auto 'In static/css/atlas.css give .urgent a pale amber background and a bold orange left border.'
```

Check **Settings → Site → Publishing mode**. If **Instant Live** is active, choose **History → Hold live version** before importing, or switch to **Safe Preview → Publish**. Return to the guest and open **Review changes**. Check the actual file, select **Close guest after applying** and choose **Apply to draft**. Check the urgent card in Preview, including a narrow viewport. Run **Test draft**, then publish the tested version in History. Run the included UI journey in Studio to check navigation without creating tickets. For other CLIs see [Isolated agents](./isolated-agents).
