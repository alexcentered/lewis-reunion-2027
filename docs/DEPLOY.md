# Deploying the backend (Code.gs)

The website deploys itself: a commit to `main` is live on GitHub Pages in about a minute. The backend, `apps-script/Code.gs`, lives in the Google Sheet's Apps Script project, so it has to be sent there. There are two ways.

## By hand (works today)

1. Open the latest file: https://raw.githubusercontent.com/alexcentered/lewis-reunion-2027/main/apps-script/Code.gs, select all, copy.
2. In the Sheet: Extensions → Apps Script. Click in `Code.gs`, select all, paste, Save.
3. Deploy → **Manage deployments** → pick the deployment described **LIVE SITE, always deploy here** (its ID ends in the same characters as the `/exec` URL in `config.js`) → pencil icon → Version: **New version** → Deploy. Never "New deployment": that makes a new `/exec` URL and the site stops talking to the Sheet. On Dec 3, 2026 a new version went to an older deployment by mistake and the site kept the old code, so the ten older deployments were archived the same day; besides LIVE SITE the list holds only the editor's own Test deployment (@HEAD), which the site never uses. The GitHub Action keeps the LIVE SITE label when it deploys.

There is no need to run `setup` any more. When a new `Code.gs` is deployed, it sets itself up the first time anyone opens the back office (or at the next hourly mail run): new tabs, columns, Config rows and triggers are added once. It tracks this with `SETUP_VERSION` in `Code.gs` and the `setupVersion` Script Property. Running `setup` from the editor still works and does no harm. If the automatic run fails (for example a change needs a new Google permission), it is logged in Executions and tried again every 10 minutes; run `setup` from the editor once to approve the permission.

## Automatically, from GitHub (set up once, about 10 minutes)

Set up on Dec 3, 2026: both secrets exist, made from Alex's account (the owner of the Sheet and the script). The steps below are for redoing it, for example after the sign-in is revoked.

After this, merging a change to `Code.gs` on `main` deploys it: the GitHub Action `.github/workflows/apps-script.yml` checks the file, pulls the project, replaces `Code.gs`, pushes it, makes a new version on the **same** deployment (the one in `config.js`), and wakes the backend so it sets itself up. Until the two secrets below exist, the Action only says "not set up yet" and does nothing.

1. **Turn on the Apps Script API** for the Google account that owns the script: https://script.google.com/home/usersettings → Google Apps Script API → On.
2. **Make a sign-in file for GitHub.** On your own computer, with Node.js installed, run:

   ```bash
   npx @google/clasp@2.4.2 login
   ```

   A browser opens. Sign in with the account that owns the script and allow access. This writes a file called `.clasprc.json` in your home folder (Mac: `/Users/<you>/.clasprc.json`; Windows: `C:\Users\<you>\.clasprc.json`).
3. **Find the Script ID:** Apps Script editor → Project Settings (the gear) → IDs → Script ID → Copy.
4. **Add two repository secrets** on GitHub: the repo → Settings → Secrets and variables → Actions → New repository secret.
   - `CLASPRC_JSON`: the whole contents of `.clasprc.json`.
   - `APPS_SCRIPT_ID`: the Script ID.
5. **Try it:** the repo → Actions → Deploy Apps Script → Run workflow. It should end green, and Manage deployments in the editor shows a new version described "LIVE SITE, always deploy here · GitHub" and a commit number.

### What the secret can do, and how to take it back

`CLASPRC_JSON` is a long-lived sign-in for that Google account with clasp's permissions: manage Apps Script projects and their deployments, see the names of Drive files, and manage Google Cloud projects. Treat it like a password. If you would rather not give GitHub that, keep deploying by hand; the automatic setup still saves the `setup` step. GitHub keeps it encrypted, never shows it again, and gives it only to workflow runs started from this repo by people with write access; pull requests from other people's copies of the repo never see it. So keep write access to the committee members who need it. To revoke it at any time: https://myaccount.google.com/permissions → find clasp (the Apps Script command line tool) → Remove access, then delete the secret. Rotating is the same steps 2 and 4 again.

### When it goes wrong

| What you see | What to do |
|---|---|
| "Automatic deploy is not set up yet" | The two secrets are missing or misspelled. |
| "User has not enabled the Apps Script API" | Step 1. Wait a few minutes after turning it on. |
| `invalid_grant` or "unauthorized" | The sign-in expired or was removed. Redo steps 2 and 4. |
| "The Apps Script project has no file named Code" | The editor's file was renamed. Name it `Code` again. |
| "config.js has no Apps Script /exec URL" | `config.js` lost its `apiUrl`. |
| "The backend did not answer as expected" | The deploy went through; look at Executions in the editor. |
