# Run a festival with Atlas

A water station needs a refill. Can you send a team, close the job and find it again tomorrow?

![Atlas at 18:30 with Rhine Stage at the lower right of the map and three requests in Dispatch](/atlas.png)

On a fresh installation, choose **Workspace → Chat → Browse templates → Atlas Festival Operations**. Leave the request empty and mail off. Select **Only Me → Next → Create & Launch**. No AI account is needed.

Keep the demo private. Anyone with access can assign teams and export the journal. The screenshot uses an English copy. The starter opens in German. Browser translation can help.

## Follow a request

1. **Overview** → **Rhine Stage** → **Report here**. Enter *Refill the water station*. Choose **Urgent → Create request**.
2. **Dispatch** → select the request and assign **Nova**. Four teams remain available.
3. **Teams** → open Nova’s request and choose **Close request**. Five teams are available again.
4. Reload. Open **Journal** and find the completed job. Choose **CSV** to download `atlas.csv`.

::: details Advance the clock and try another tab

In **Schedule**, choose **+15 min**. The clock advances to 18:45. Filter by **Rhine Stage** to see five acts. The simulation stops at 23:30.

Reload to see another tab’s changes. Atlas rejects edits based on an older version and refreshes the board. The limit is 200 requests including closed ones.
:::

## Change the look with an isolated agent

Make urgent requests stand out on a phone. Switch to **Safe Preview** or [hold Live](aloha-review.md#hold-a-live-version) before applying changes.

::: details Try the change with Antigravity

[Start an isolated session](isolated-agents.md#start-a-session). Before signing in, check the proposed scope.

```sh
agy-auto --explain 'Style .urgent in static/css/atlas.css'
```

Sign in with `agy login --no-browser` in the guest. Ask for one change.

```sh
agy-auto 'In static/css/atlas.css give .urgent a pale amber background and a bold orange left border.'
```

Open **Review changes**, check the file and select **Close guest after applying → Apply to draft**. Check an urgent request at phone width and run **Test draft**. The included test checks navigation without adding requests. Publish from **History** when ready.
:::
