// Chapter offsets in seconds. Each entry doubles as a text version of the scene.
type Guide = { duration: number, steps: [number, string, string][] }

export const films = {
  tour: {
    duration: 35,
    steps: [
      [0, 'Open the starter library', 'In a fresh Workspace, select Browse templates in Chat.'],
      [5, 'Choose the planner', 'Name the site Cedar Street Club and choose Volunteer Club Schedule. Leave the optional request blank.'],
      [10, 'Check access', 'Choose Only Me, select Next and check the audience before Create & Launch.'],
      [15, 'Explore the preview', 'The planner opens beside Chat with four shifts and fifteen available places.'],
      [20, 'Try a phone', 'On a narrow screen, tap Preview. Scroll through the shifts and check the registration link.'],
      [25, 'Run the checks', 'Select Test draft. Check the report at each width and read the review notes.'],
      [30, 'Find the saved version', 'Open History to see what visitors get. Hold live version keeps that version in place while you edit.']
    ]
  },
  install: {
    duration: 36,
    steps: [
      [0, 'Get the source', 'Clone the ALOHA Studio repository, enter the project directory and check the revision. Choose one installation method.'],
      [6, 'Docker Compose', 'Run docker compose up -d --build --wait and check the service with docker compose ps.'],
      [12, 'Native Ubuntu', 'Alternatively, review the installer and run it on a dedicated Ubuntu 24.04 host. Check the aloha-studio service.'],
      [19, 'Connect privately', 'For a remote server, forward the loopback port over SSH from your computer. Keep the tunnel open.'],
      [25, 'Sign in as admin', 'Read the generated password in a private terminal. Open http://127.0.0.1:3000/_studio/ and sign in.'],
      [31, 'Choose a starting point', 'Open Setup in Chat. Connect an account or choose Continue without AI to try a starter.']
    ]
  },
  isolate: {
    duration: 36,
    steps: [
      [0, 'Open Terminal', 'Expand Terminal in Chat. Choose Offline shell for a local experiment or Isolate for an agent.'],
      [5, 'Try the offline shell', 'Run uname -m and luajit -v in the temporary copy. It has no network. Close this guest before starting another.'],
      [11, 'Choose an agent', 'Select Isolate and pick a CLI. Check the initial download and guest memory.'],
      [16, 'Check destinations', 'Expand Allowed HTTPS destinations. If you trust the provider with the project copy, choose Start session.'],
      [22, 'Sign in inside the guest', 'For Antigravity, run agy login --no-browser in the guest and follow the provider instructions. Run agy-auto for a small edit, then return to the shell.'],
      [29, 'Review the edit', 'Select Review changes and compare the proposed files. Apply to draft only if you want the edit. Then run Test draft.']
    ]
  },
  riverfest: {
    duration: 56,
    steps: [
      [0, 'Define the goal', 'A festival team needs to see attendance by zone and assign crew requests. The walkthrough replays five recorded agy changes.'],
      [5, 'Start with a list', 'Ask for a dashboard with sample attendance, capacity and open requests. The first draft lists five zones and four requests.'],
      [11, 'Ask for a map', 'Ask for an illustrated map of the Rhine, with a pin for each zone and crew requests beside it.'],
      [17, 'Describe the layout problem', 'The original check found two pixels of overflow at 320 pixels. Ask for wrapping filters, stacked rows and larger tap targets.'],
      [23, 'Check the phone layout', 'Inspect the revised map on a narrow screen. All five numbered pins should fit.'],
      [28, 'Add an action', 'Ask for a button to assign Gate Stewards to Team Nova. The assignment must survive a reload.'],
      [34, 'Report a failed request', 'The fourth draft returns HTTP 500. Give agy the failing route and the location of the database query.'],
      [40, 'Check the draft', 'The fifth change fixes the query. In Studio’s embedded preview, select a map pin and check that four requests are open.'],
      [46, 'Assign a team', 'Choose Assign to Team Nova under Gate Stewards. The number of open requests drops to three.'],
      [51, 'Reload preview', 'Choose Reload preview next to the address field. Three requests remain open and Gate Stewards still shows Assigned to Team Nova.']
    ]
  }
} satisfies Record<string, Guide>
