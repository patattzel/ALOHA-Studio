# Run a festival with Atlas

On a fresh installation, sign in as an administrator and open **Workspace → Chat → Browse templates**. Select **Atlas Festival Operations**, leave the optional request empty and keep mail off. Choose **Only Me**, then **Next → Create & Launch**. You can run the simulation without an AI account. The German interface uses fictional people, locations, times and attendance estimates. This is a shared demo board. Anyone with site access can dispatch teams and read or export the journal. Keep it private.

![Atlas showing three open requests on a simulated festival map](/atlas.png)

## Follow a request

1. On **Übersicht**, select **Rheinbühne → Hier melden**. Enter *Wasserstation auffüllen* and choose **Dringend**.
2. Open the new ticket, choose **Nova** and press **Team zuweisen**. The team is now busy and disappears from the list of available teams.
3. Under **Programm**, press **+15 min** and filter by stage. Only the simulated clock advances. It stops at 23:30.
4. Under **Teams**, select Nova's ticket and press **Einsatz abschliessen**. Export **Journal → CSV** to check the sequence.

SQLite stores the board across reloads on a default installation. Reload to see changes from other tabs. If a tab sends an old revision, Atlas rejects the write and refreshes the board. Use synthetic data only. The starter holds up to 200 tickets including closed ones.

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
