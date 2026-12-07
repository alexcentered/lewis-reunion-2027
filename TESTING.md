# Turning on photo sharing

Photo uploads are off until **two switches** are both on:

| Switch | Where | Off (now) | On |
|---|---|---|---|
| 1. Server | Google Sheet → **Config** tab → row `photosEnabled` | `No` | `Yes` |
| 2. Website | `config.js` in this repo → `photosEnabled` | `false` | `true` |

The Photos tab is a separate step: it shows only when `'photos'` is in the `sections` line of `config.js` (see "Turning tabs on" in README.md). For the two switches, either order is safe. If only one is on, nobody can upload: the website either hides the form or the server politely refuses. **One switch also covers the optional photos on tributes, veterans, the directory and the marketplace**, not just the Photos page.

---

## Step 0: before Sunday (one time, about 5 minutes)

The new `Code.gs` has to be live **before** you flip the switches. Photos stay off while you do this.

1. Open the **Lewis Reunion 2027 — Site Data** sheet → **Extensions → Apps Script**.
2. Select everything in `Code.gs`, delete it, paste in the new `apps-script/Code.gs` from this repo, and press **Save**.
3. In the function menu at the top, choose **`setup`** and press **Run**.
   - Google will ask for permission again because the script now installs a trigger. Approve it. If you see "Google hasn't verified this app", choose **Advanced → Go to project**.
   - The log at the bottom should end with `Setup complete … Photo uploads are OFF`.
   - Setup is safe to run again. It keeps the photo folder private, installs the "hide photo when Visible is unticked" trigger (only once), and matches every photo's Drive sharing to its Visible box. It does not change any rows.
4. **Deploy → Manage deployments →** pencil icon on the existing deployment → **Version: New version** → **Deploy**.
   - Use *Manage deployments*, **not** *New deployment*. That keeps the same `/exec` URL, so `config.js` does not change.
5. Merge the pull request so GitHub Pages serves the new `app.js` and `index.html` (about 1 minute).
6. Quick check while photos are still off: open the site on your phone with the family link → **Photos** shows "Photos are coming soon", and the photo fields on tributes, veterans, the directory and the marketplace are hidden.

## Step 1: Sunday, flip the switches

1. Sheet → **Config** tab → `photosEnabled` → type `Yes`.
2. GitHub → `config.js` → change `photosEnabled: false` to `photosEnabled: true` → commit to `main`.
3. Wait 1–2 minutes for GitHub Pages, then fully reload the site on your phone (close the tab and reopen the family link).

## Step 2: Sunday, check it (about 10 minutes, on an iPhone)

Use Safari on an iPhone, since that's what most of the family uses. Tick each box as you go.

**Upload**
- [ ] Open the family link → **Photos**. "Coming soon" is gone and **Add a photo** is there.
- [ ] Tap **Choose File → Photo Library**, pick a normal photo. A small preview appears with its size and "We will shrink it so it sends faster".
- [ ] Fill in "Who's in it" and your name → **Add photo**. You see "Getting your photo ready…", then "Uploading your photo (about 0.5 MB)…" with a moving bar, then "Shared. Thank you."
- [ ] The photo shows at the top of the gallery and in the scrolling strip. If it says "Photo is still processing", wait a minute and refresh: Google needs a few seconds to make the preview.
- [ ] Tap the photo. The full-size version opens in a new tab.
- [ ] Repeat with **Take Photo** (camera) instead of the library.

**Guard rails**
- [ ] Tap **Add photo** two or three times fast. Only **one** new photo appears.
- [ ] Choose the same photo again and send it. You see "That photo was already shared".
- [ ] Choose something that isn't a JPG/PNG/HEIC/WebP (a GIF, a PDF from Files). You see a plain message and nothing is sent.
- [ ] Turn on Airplane Mode and press **Add photo**. You see "You seem to be offline". Turn it off again.
- [ ] Optional slow-network test on a computer: Chrome → DevTools → Network → **Slow 3G**, then upload. You see "Still uploading…" after 15 seconds and it finishes. If it gives up, pressing the button again does **not** post twice.

**Other sections**
- [ ] **Our Family → In memoriam → Add a tribute** with a photo. It saves and shows the picture.

**Behind the scenes (on a computer)**
- [ ] Sheet → **Entries** tab: a new row with Type `photo` and a **Photo ID**.
- [ ] Drive → folder **Lewis Reunion 2027 — Shared Photos**: a file named like `E-1A2B3C4D.jpg`. Its **Share** setting says *Anyone with the link · Viewer*.
- [ ] The **folder's** Share setting says **Restricted** (only people added by name). This stops anyone from listing the uploads.
- [ ] Untick **Visible** on your test row. Within a few seconds the file's Share setting changes to **Restricted** and the photo disappears from the site after a refresh. Tick it again and the link opens again.
- [ ] Open the site in a private window **without** the family link → **Photos** asks for the family code and shows no pictures.

**Clean up:** untick **Visible** on your test uploads (or delete those rows and move the files to Drive's trash). Leave the existing test data rows alone.

---

## If something goes wrong

| What you see | What to do |
|---|---|
| "Photo sharing is not open yet" after flipping both | The Config value must read exactly `Yes`. Check that the Apps Script deployment was updated (Step 0.4). |
| Form still hidden | `config.js` change not live yet. Wait 2 minutes, close the tab, open the family link again. |
| "We could not save that photo" | Apps Script → **Executions** shows the error. Most often Drive permissions: run `setup` again and approve. |
| Photo stays "still processing" for more than 5 minutes | Check the file's Share setting in Drive is *Anyone with the link*. Run **Reunion → Sync photo privacy** from the Sheet menu. |
| "Lots of photos are coming in right now" | The site-wide brake (150 uploads per hour) kicked in. It resets on the hour. Change `PHOTO_UPLOADS_PER_HOUR` in `Code.gs` if you need more. |

**Emergency off switch:** set `photosEnabled` to `No` on the Config tab. Uploads stop at once, with no redeploy needed. Set `config.js` back to `false` afterwards so the form hides too. Photos already shared stay visible to family; untick **Visible** to hide any one of them.

## How photos are kept private

- **Family code on every request.** Uploading and loading the gallery both go to the server, which checks the family code each time. The code travels only inside the request body (POST), never in a web address, and is never logged or sent back. The server now refuses plain web-address (GET) requests for anything except public info.
- **What is public.** Each *visible* photo can be opened by someone who has its exact link, because that's how the gallery shows pictures from Drive. Those links are handed out only after the family-code check. The folder itself is private, so nobody can browse or list it. Hidden photos (Visible unticked) are made private in Drive.
- **Checked on both sides.** The phone accepts only JPG, PNG, HEIC or WebP up to 30 MB and shrinks the photo to at most 1600 px (usually 0.3–1 MB) before sending. The server checks the file's real contents (not just its name), refuses anything over 6 MB, and names the file itself.
- **Location data removed.** Shrinking redraws the picture, which drops the hidden camera and GPS data. One exception: a computer that cannot open HEIC files (most Windows PCs) sends the HEIC as it is, so its location data stays in the file. iPhones convert to JPG automatically, so this does not affect phone uploads.

## Apps Script redeploy notes (for any future `Code.gs` change)

- Paste → Save → **Deploy → Manage deployments → Edit → New version → Deploy**. Never "New deployment", which would change the URL. Or let GitHub do it: [docs/DEPLOY.md](docs/DEPLOY.md).
- A new version runs `setup` by itself on the first back office visit or the next hourly run. Run `setup` from the editor only when a change adds new Google permissions (Google will prompt you).
- The **Reunion** menu in the Sheet: *Refresh balances and status*, *Send queued mail now*, *Send me a test email*, *Send approved updates now*, *Send the money report now*, *Draft update with AI*, *Email me this draft*, *Sync photo privacy*, *Make review links*, *Run setup*.
- Keep `PHOTO_MAX_BYTES` in `Code.gs` and `PHOTO.maxUpload` in `app.js` the same (6 MB).

---

# Email and codes

Checks for the registration email, the two codes, and payment receipts. Do them after the email setup in **[docs/EMAIL.md](docs/EMAIL.md)** is done, `BREVO_API_KEY` is in Script Properties, `setup` has been run, the deployment has a new version, and the Config tab has `siteLive` = `Yes`, `email`, `siteUrl` and (if known) the fees.

Use your phone for the inbox checks and a computer for the Sheet. Use an email address you can read on the phone. Tick each box as you go.

**Register a test household**
- [ ] Open the family link on your phone → **Register**. Fill in a made-up household with your own email, two adults and one child, pick at least one day, tick the travel box → **Save registration**.
- [ ] The success panel shows "You're registered. Welcome home.", your private link, and under it **Family code** and **Registration code** with Copy buttons. The registration code is 32 letters and numbers in groups of 4.
- [ ] Within a minute an email arrives **from committee@lewisfamilyroots.com**, subject "You are registered: Lewis Family Reunion 2027". It is in the inbox, not spam. Check a Gmail, a Yahoo and an iCloud address if you can.
- [ ] The email has a green **Open my registration** button, a grey box with the link, the website, the Family code and the Registration code, who is coming, and either "Total due: $…" or "Registration fees will be announced soon".
- [ ] Tap the button. The site opens on **My Registration** with your household loaded.

**Type the codes**
- [ ] Open a **private window** (Safari: tabs button → Private) and go to `https://lewisfamilyroots.com/#me` with no `?c=` in the address.
- [ ] You see "Find your registration" with two boxes, **Family code** and **Registration code**. Type a wrong family code and the real registration code → **Open my registration**. You see "That family code is not right. Check it against your email."
- [ ] Type the real family code and a registration code with one character wrong. You see "That registration code did not match. Check it against your email, or use Email my link below." The Family code box disappears, because the site now knows the family code.
- [ ] Type the real registration code (spaces and dashes do not matter, capital letters do not matter) → **Open my registration**. Your household loads.

**Lost link**
- [ ] On **My Registration**, under "Lost the email?", enter your email → **Email my link**. The site says "If that email is registered, a new private link is on its way."
- [ ] A new email arrives, subject "Your Lewis Reunion registration link", saying older links and codes no longer work. The new registration code is different. In the private window, the old code now fails and the new one works.
- [ ] Press **Email my link** again straight away. The site says the same thing, but no second email arrives for 10 minutes. That is on purpose.

**Register twice**
- [ ] Wait until ten minutes have passed since the first registration. Close the private window and open a new one, so the browser does not remember the household. Open the family link there and register again with the same email. The site says "That email is already registered. We just emailed you a private link to view and change it." An email arrives. There is no "Something went wrong" message.

**Payment receipt (on a computer)**
- [ ] On your phone, **My Registration** → report a payment of $1 by Zelle.
- [ ] Sheet → **Payments** tab: the new row has Status `Reported`. Change it to `Confirmed`. **Confirmed on** and **Confirmed by** fill in, and within a few seconds **Receipt sent** reads `Confirmed · <time> · Brevo …` (or `MailApp`).
- [ ] One email arrives: "Payment confirmed: Lewis Family Reunion 2027" with the amount, confirmed total, balance (or "Fees to be announced") and the Family code. It does **not** contain the Registration code.
- [ ] Edit the same row again (add a note, or set `Confirmed` again). No second email. **Receipt sent** does not change.
- [ ] Change Status to `Not received`. One email arrives: "We have not found your payment yet". Change it back to `Reported`. No email.
- [ ] Paste `Confirmed` into two or three Reported rows at once. Each household gets one email.

**Gmail fallback (on a computer)**
- [ ] Apps Script → Project Settings → Script Properties → delete the `BREVO_API_KEY` row (keep a copy of the value) → Save.
- [ ] Register another test household on your phone. It saves. The email still arrives, this time from the Gmail address that deployed the script, with the sender name "Lewis Family Reunion 2027".
- [ ] Sheet → **MailQueue** tab: the newest row says `Sent`, Via `MailApp`. Apps Script → **Executions** shows the registration run without errors.
- [ ] Add the property back → Save. Sheet menu **Reunion → Send me a test email**. The email arrives and the new MailQueue row says Via `Brevo …`.
- [ ] If any row says `Queued`: **Reunion → Send queued mail now**. It changes to `Sent`.

**Replies**
- [ ] Reply to any of the test emails. It arrives in `lewisfamilyreunion2027@gmail.com`.
- [ ] Send a message to `info@lewisfamilyroots.com`. It arrives there too.

**Clean up:** delete your test rows on **Registrations** and **Payments** (or leave them and note them as tests). Leave **MailQueue** rows alone; they are the record. In the repo, `git grep -iE 'xkeysib-[0-9a-f]'` must find nothing.

| What you see | What to do |
|---|---|
| No email at all | Sheet → **MailQueue**. No row: look at Apps Script → **Executions**. Row `Queued`: read **Last error** and run **Send queued mail now**. |
| Email in spam | Mark it "Not spam". Then check the DNS records in [docs/EMAIL.md](docs/EMAIL.md). |
| "Brevo 401" or "403" in Last error | The key is missing or wrong. Fix Script Properties. Mail is using Gmail meanwhile. |
| Receipt did not send | Apps Script → **Triggers** (clock icon): `onPaymentsEdit` must be listed. If not, run `setup`. |
| Codes do not open the household | Check `siteLive` is `Yes` and the deployment was updated. Then use **Email my link** for fresh codes. |

---

# Sending an update

Checks for a committee update to every household. Do them after `setup` has been run on the new code (it adds the **Updates** tab, the **Mail opt-out** column on Registrations and the daily `sendUpdates` trigger) and the deployment has a new version. Use a computer for the Sheet and your phone for the inbox. The Config `email` address must be one you can read.

**Test audience run**
- [ ] Sheet → **Updates** tab. In a new row type Subject `Test update from the committee`, Draft `Hi,` on the first line, a blank line, then two short paragraphs. Set Audience to `test`. Tick **Approved**.
- [ ] Menu **Reunion → Send approved updates now**. Within a few seconds the row's **Sent at** changes to `sending…` and then to the time. **Sent** reads `1`, **Failed** is blank, **Skipped** `0`. **ID** reads `U-` and 8 characters.
- [ ] Apps Script → **Executions**: the `sendUpdates` run ends with `1 queued; Brevo allows about 300 a day, and the hourly drain carries the rest.`

**Check the committee inbox**
- [ ] Within a minute an email arrives at the Config `email` address from `committee@lewisfamilyroots.com` with your subject. It opens `Hi committee,`, shows your two paragraphs, then "Somehow, some way, your foundation is Lewis, and you belong here.", the committee address, and in small grey text "You are getting this because your household is registered for the Lewis Family Reunion. To stop these updates, reply with the word STOP."
- [ ] The sign-off appears once, not twice. There is no link, no Family code and no Registration code in the email.

**Check MailQueue**
- [ ] Sheet → **MailQueue** tab: one new row. **To** is the Config `email`, **Kind** `update`, **Key** `update:U-…:<that email>`, **Household ID** `COMMITTEE`, **Status** `Sent`, **Via** `Brevo …` (or `MailApp`).
- [ ] If the row says `Queued`: read **Last error**, then **Reunion → Send queued mail now**.

**A second run sends nothing**
- [ ] Leave **Approved** ticked. Menu **Reunion → Send approved updates now** again. **Sent at** does not change, no new MailQueue row appears, and Executions says `Updates: nothing approved and unsent.`
- [ ] Untick and re-tick **Approved**. Still nothing. (A row with anything in **Sent at** is finished. To send again, make a new row.)

**Send on check (a scheduled update)**
- [ ] After `setup`, the **Updates** tab ends with a **Send on** column.
- [ ] New row: any Subject and Draft, Audience `test`, **Approved** ticked, **Send on** = tomorrow's date. **Reunion → Send approved updates now**. **Sent at** stays blank, **Failed** reads `Scheduled: goes out on <tomorrow> at the 9 am run`, and no email arrives.
- [ ] Type `soon` in **Send on** and run again. **Failed** reads `Waiting: Send on is not a date...`. Nothing is sent.
- [ ] Change **Send on** to today's date and run again. **Sent at** gets the time, **Failed** clears, and the test email arrives.

**Opt-out check with a test household**
- [ ] Sheet → **Registrations**: find a test household with your own email (register one from the phone if there is none) and note its **Branch**. Type `Yes` in its **Mail opt-out** column (the last column; run `setup` if it is missing).
- [ ] Updates tab, new row: any Subject and Draft, Audience = that household's Branch name, **Approved** ticked. **Reunion → Send approved updates now**.
- [ ] The row shows **Skipped** `1` (plus any other opted-out rows in that branch) and **Sent** counts the rest of the branch. No email arrives at your address. If the branch has other real households, they will get this test email, so use a branch that holds only test rows or clear the row's Approved box first and skip this check.
- [ ] Clear **Mail opt-out** on your test household. New row, same Branch, **Approved** ticked, run again. **Sent** goes up by one and the email arrives, opening with that household's first name.
- [ ] Misspell the Audience on a new row (for example `Melvn`), tick **Approved**, run. **Sent** `0`, **Failed** reads `No households matched audience "Melvn"`, nothing in MailQueue. Fix the spelling, clear **Sent at**, run again if you want it to go.

**Whole-family check (Contacts and the welcome email)**
- [ ] After `setup`, the Sheet has a **Contacts** tab (`First`, `Last`, `Email`, `Branch`, `Notes`, `Mail opt-out`) and the **Templates** tab has a **Welcome from the committee** row.
- [ ] Contacts: add yourself with an email you can read that is **not** on Registrations.
- [ ] Updates, new row: Template `Welcome from the committee`, Audience `test`, **Approved** ticked, **Send approved updates now**. The proof arrives at the Config `email`: it opens `Hi committee,` and the family link under "Registration is open" opens the site with the family pages unlocked.
- [ ] New row, same Template, Audience `unregistered`, **Approved** ticked, run. **Sent** counts the Contacts who are not registered (you included). Your copy opens with your first name and ends "...has you on the Lewis family contact list. To stop these updates, reply with the word STOP." MailQueue shows Household ID `CONTACT`. Use `everyone` only for the real send: it reaches every registered household too.
- [ ] New row: Draft `Your balance is {{balance}}.`, Audience `contacts`, **Approved**, run. **Sent** `0` and **Failed** says `{{balance}} needs a registered household`. Nothing in MailQueue.
- [ ] Type `Yes` in your Contacts **Mail opt-out**. A new `unregistered` row skips you (**Skipped** goes up by one).

**AI draft check (only if `ANTHROPIC_API_KEY` is set)**
- [ ] Updates tab, new row: Subject `Hotel block`, Notes `hotel block open, code LEWIS27, closes June 1`, Draft empty. Menu **Reunion → Draft update with AI**.
- [ ] A dialog says `Draft written to row N. Read it, edit it, set the Audience, then tick Approved.` The **Draft** cell holds short paragraphs mentioning the code and the date, no greeting at the top, and **Approved** is unticked.
- [ ] Type `redo` into that Draft cell and run the menu item again. A new draft replaces it.
- [ ] Without the key (or with a wrong one): the menu item shows a dialog about `ANTHROPIC_API_KEY` and Project Settings, or writes `ERROR: HTTP 401 …` into Draft. Nothing is sent either way.

**Clean up:** leave the Updates rows; they are the record of what went out. Leave MailQueue alone. Clear `Mail opt-out` on your test household if you set it.

| What you see | What to do |
|---|---|
| **Sent at** stays blank after the menu item | Approved is not ticked, or the Sheet was busy. Tick it and run again. Check Executions. |
| **Sent at** stuck on `sending…` | A big list needs another run, or the run died. **Failed** says which. Run **Send approved updates now** again; households already queued are skipped. |
| **Failed** has words in it | Read them: blank Draft, misspelled Audience, blank Config `email`, an empty Contacts tab, or a household field such as `{{balance}}` sent to Contacts. Fix, clear **Sent at**, run again. |
| Email says `Hi cousin,` | The household has no Preferred or First name on Registrations. |
| **Draft** starts with `ERROR:` | The AI call failed; the text says why. Fix the key or credit, clear the cell, try again, or write the email by hand. |
| Only some households got it today | Normal for a big list. Brevo allows about 300 a day; the hourly drain sends the rest tomorrow. |

---

# Back office

Do these after the new `Code.gs` is deployed with a new version. You need a phone and an inbox you can read. The first back office visit sets the backend up by itself (it adds the **Admins**, **Audit** and **Requests** tabs and the `googleClientId` Config row), so the first page load can take half a minute.

**Sign in**
- [ ] Sheet → **Admins**: your row is there with Level `Admin` and **Active** ticked (`setup` adds whoever runs it).
- [ ] Open https://lewisfamilyroots.com/admin/ on your phone. Type your email, **Email me a code**. Within a minute a 6-digit code arrives from `committee@lewisfamilyroots.com`.
- [ ] Type a wrong code: "That code is not right". Type the right one: the Dashboard opens with your name at the top.
- [ ] Try an address that is not on Admins: the page says the same "If that address is on the committee list..." and no email arrives.
- [ ] Sheet → **Audit**: a `Signed in` row with your name. No code anywhere on the tab.

**Sign in with Google (after `googleClientId` is set, docs/ADMIN.md)**
- [ ] Reload the sign-in page: a **Sign in with Google** button sits above "or by email".
- [ ] Press it and pick the Google account on your Admins row: the Dashboard opens. **Audit** has `Signed in with Google`.
- [ ] Sign out, press it again and pick a Google account that is not on Admins: the page names that address and says it is not on the committee list.
- [ ] Clear `googleClientId`, reload: the button is gone and the email code still works.

**A payment**
- [ ] On the website, open your test household's private link and report a $1 payment on My Registration.
- [ ] Back office → **Payments** (Reload if it was already open): the $1 is under "Needs a look". Press **Confirm**, then **Confirm** in the box.
- [ ] One "Payment confirmed" email reaches the household. Sheet → **Payments**: Status `Confirmed`, **Confirmed by** your name, **Receipt sent** filled. **Audit** has `Payment Confirmed`.
- [ ] Press **Not received** on the same payment, then **Confirm** again: one more email each time, never two for the same change.

**A change request**
- [ ] My Registration → "Ask the committee for a change": type a test request and **Send to the committee**. It shows under the box as **Sent**.
- [ ] Back office → **Requests**: it is there with your household. Write a reply, **Save and email reply**. The reply email arrives, and after a reload My Registration shows the reply and **Done** (once you set Status to Done).

**An update**
- [ ] **Emails → + New email**: Subject `Back office test`, who gets it `test`, a short email. **Preview** shows it as Cousin Lewis gets it. **Save draft**, **Approve**, **Send now**. The proof reaches the Config `email`; the Updates tab row has **Sent at** and **Sent** `1`.

**A Viewer**
- [ ] Settings → **Who can sign in**: add a second address you can read as **Viewer**. Sign in with it in a private window: every screen opens, and there are no Confirm, Save or Send buttons.
- [ ] Untick its **Active** box on the Admins tab. Its next click in the back office goes back to the sign-in.


**Defaults, History, the owner's level and Versions**
- [ ] Sign in as the owner of the Sheet. The top bar reads **Super Admin**, and the Admins tab says so in your Level cell. The Sheet has a **Defaults** tab with one `Setting` row per setting on the Settings screen.
- [ ] **Settings**: every setting says "This is the default." Change **Who confirms payments** and save. It now says "Changed. Default: ..." with your name, and has a **Reset** button.
- [ ] **Settings → Defaults and resets**: that row shows the default, what it is now, and who changed it. Press **Reset**. The Config tab has the old value again.
- [ ] **History**: both lines are there (Setting changed, Setting reset to default) with your name and the old and new value. Pick your name in the list, then the **Settings and defaults** chip.
- [ ] Type a different value into the Config tab by hand. After **Reload**, History has a "Setting changed in the Sheet" line. Reset it.
- [ ] **Emails**: open a template, change a word, save. **Reset to the default wording** brings it back.
- [ ] Add a second address as **Admin** (leave **Email them the link** ticked). The invitation arrives with the link and the guide. Signed in as that Admin: the owner's row reads Admin with "site owner" where Edit would be, the Level list offers Admin and Viewer only, Defaults and resets has **Reset** but no **Make default** and no Versions card, and nothing on any screen, History included, says Super Admin.
- [ ] As the owner: **Settings → Defaults and resets → Versions** lists a Baseline. Type a note and press **Save a version now**. Change a fee and a template, press Reload: the saved version says what differs. **Roll back to this**: the fee and the wording are back, balances are worked out again, History has the rollback lines, and a new Automatic version ("Before rolling back to ...") is in the list, which rolls the rollback back.
