# Back office runbook

The back office is a private page at **https://lewisfamilyroots.com/admin/** where committee members do the routine jobs (confirming payments, fixing a household, writing and sending updates, answering requests, tracking money) without opening the Google Sheet. The Sheet is still the database and the safety net: everything the page does is a normal edit to a normal tab, and every change is written to the **Audit** tab.

The page is not linked from the site and is marked noindex. It works on a phone.

## Signing in

1. Open https://lewisfamilyroots.com/admin/. Press **Sign in with Google** if it is there and your Admins email is a Google account (see "Sign in with Google" below), or type your email.
2. If that address is an active row on the **Admins** tab, a 6-digit code arrives within a minute (from `committee@lewisfamilyroots.com`; check spam). The page shows the same answer for any address, so it cannot be used to find out who is on the committee.
3. Type the code. It works once, for 10 minutes. Five wrong tries throw it away; ask for a new one.
4. You stay signed in on that device for 7 days. **Sign out** ends it at once.

Limits: one code a minute and five an hour per address.

## Who can get in: the Admins tab

| Column | Meaning |
|---|---|
| `Name` | Shown in the page and written into Audit, `Confirmed by` and `Assigned to`. |
| `Email` | The address the code goes to. |
| `Level` | `Super Admin`, `Admin` or `Viewer`. See "The three levels" below. |
| `Active` | Checkbox. Untick it and that person is signed out on their next click. |
| `Last login` | Filled in by the server. |
| `Notes` | The committee's. |

`setup` makes the tab and adds the person who runs it as the first Super Admin. After that, add people from **Settings → Who can sign in** in the page or by typing a row on the tab. The page will not demote or deactivate the last active Admin.

### The three levels

| Level | What it can do |
|---|---|
| `Viewer` | Looks only. Every button that changes something is hidden, and the server refuses it anyway. |
| `Admin` | Everything a Viewer can, and every change: payments, households, emails, requests, money, settings, adding or changing Admins and Viewers, and putting any setting or template back to its default. |
| `Super Admin` | Everything an Admin can, and: deciding what the defaults are, and adding, changing or switching off a Super Admin. An Admin cannot change, demote or switch off a Super Admin, and cannot make one. |

Alex, who owns the Sheet and the script, became the first Super Admin when this version was deployed (the backend promotes the owner once, and never again). The page will not let the last active Super Admin step down: make someone else a Super Admin first.

### Giving someone access

**Settings → Who can sign in → + Add person.** Type the name and email, choose the level, leave **Email them the link** ticked, and save. They get an email with the back office link, how to sign in, and a link to the guide. **Copy link** gives the same link to send by text. The link is `https://lewisfamilyroots.com/admin/`; it does nothing for anyone who is not on the list, so it is safe to share. The guide for committee members is `https://lewisfamilyroots.com/admin/guide.html` (no sign-in, no family information).

## What each screen does

- **Dashboard**: households and people by age group, money expected, confirmed, waiting and still owed, payments waiting for a look, open requests, failed mail, scheduled updates, and the latest Audit lines.
- **Payments**: "Needs a look" first (payments families reported that nobody has confirmed, with how many days they have waited). **Confirm** or **Not received** sends the household one receipt email, exactly as typing the Status in the Sheet does; untick **Email receipts** first to record the status without an email (`Receipt sent` then reads `not emailed (portal)`). **Record a payment** adds cash, a check, or anything a family did not report; pick the household from the search.
- **Households**: search and filter (Owes, Paid in full, Opted out of mail, branch). A household's page shows contact details, the attendees with their age group and fee, payments, mail sent to them, and their change requests. **Save changes** writes the fields; the attendee editor rewrites Attendees, Adults, Children, Shirt sizes and Diet the way the website does, and the balance is recomputed. **Email a new private link** sends a fresh one; the old link and registration code stop working.
- **Emails**: every committee update with its state (draft, approved, scheduled, sent N, skipped M). **+ New email** opens the composer: subject, who gets it (with a live count), Send on, template, the email, merge-field buttons, **Preview** (the email as the made-up Cousin Lewis household gets it), **Email me a test**, **Draft from notes with AI** (open "Notes for the AI draft" first; needs the optional key; the draft comes back into the box and nothing is saved until you press **Save draft**), **Approve**, and **Send now**. Editing an approved email takes its approval away. Templates and Contacts are under the same screen.
- **Requests**: one inbox for the committee's own to-do items (website, wording, emails, money) and the change requests families send from **My Registration**. Set the status, assign it, and write a reply; **Save and email reply** sends it to the family.
- **Money**: who holds what, spending against the budget, expenses, transfers, holders, and the "needs a look" list from the Money tab. Add or change an expense, transfer or holder; set a budget line.
- **Mail log**: counts by status and the last 100 MailQueue rows (no message bodies). **Retry** puts a Failed row back in the queue; **Send queued mail now** runs the queue for up to a minute.
- **History**: who changed what. Every Audit line, newest first, with the person, their level, the time, what they changed and what it was before. Search, pick one person, or pick a kind: Changes (everything but sign-ins), Settings and defaults, Who can sign in, Payments, Households, Emails, Money, Sign-ins, Everything. Every signed-in person can read it, a Viewer included. The newest 500 lines are loaded; the Audit tab has them all.
- **Settings → Defaults and resets**: every setting with its default, what it is now, and who last changed it. See "Defaults" below.
- **Settings**: a setting that differs from its default says so, shows the default and who changed it, and has a **Reset** button. The Config values the committee changes (fees, payment dates, room block, payment handles, verifier, notifyCommittee, notifyTo (more addresses that get the registration and request emails), treasurerEmail, siteLive, openRegistration: Yes lets anyone register without the family code), **Who can sign in**, **Posts on the site** (show or hide a story, photo or listing), and the family link to copy. `familyCode`, `familyCodeAlso`, `siteUrl`, `mailFrom` and `photoFolderId` stay Sheet-only on purpose.

If someone edits the same row in the Sheet while the page is open, the page refuses the save with "That row has changed in the Sheet since this page loaded" instead of writing over it. Press **Reload**.

## Defaults

The **Defaults** tab is the baseline: what each setting on the Settings screen, and each email template, was when this version was deployed on Dec 7, 2026. The backend filled it in once, from the Config and Templates tabs as they stood. It has five columns: `Type` (`Setting`, `Template subject`, `Template body`), `Key` (the Config key, or the template's name), `Default`, `Set by`, `Set on`.

- **Reset one setting** (Admin): Settings, the **Reset** button beside a changed setting; or Defaults and resets, the **Reset** button on its row.
- **Reset every setting** (Admin): Defaults and resets → **Reset all settings to the defaults**. The dialog lists each setting and what it goes back to.
- **Reset a template** (Admin): Emails → the template → **Reset to the default wording**.
- **Change a default** (Super Admin only): Defaults and resets → **Make default** on a row makes what the setting is now its default; **Make the current settings the defaults** does that for all of them. For a template: save it, then **Make this the default**.
- **Reset this device's view** (anyone): the theme goes back to automatic and the filters and half-typed forms are cleared. Nothing in the Sheet changes.

Every reset and every change to a default is in History with who did it and the old and new value, so a reset can itself be undone by typing the old value back. Changing or resetting a fee works every household's balance out again. Changing a default never changes the setting itself.

The family code, `familyCodeAlso`, the site address, the sender address and the photo folder have no default here: they stay Sheet-only. A template added after Dec 7, 2026 has no default until a Super Admin saves one.

To see the defaults without the back office, open the Defaults tab. Do not edit it by hand (the Sheet warns you); if someone does, History says so.

## The Audit tab

`When`, `Who`, `Level`, `Action`, `Target`, `Detail`. One row per change made through the page and one per sign-in. It never holds codes, sessions, tokens or message bodies. Do not edit it. The History screen shows it.

A change typed straight into the Sheet is written here too when it is to a value on the **Config** tab, a cell on the **Admins** tab or a cell on the **Defaults** tab: Level reads `Sheet`, and Who is the editor's Google address when Google gives it, else "Someone with the Sheet open". A change to the family code is noted without the code. Edits typed into other tabs (Registrations, Payments and so on) are not listed; Google's own File → Version history covers those.

## The Requests tab

`ID` (`R-` and 8 characters), `Created`, `Source` (`committee` or `family`), `From`, `Household ID`, `Area` (Website, Emails, Registration, Money, Other), `Request`, `Status` (Open, In progress, Done, Won’t do), `Assigned to`, `Reply`, `Replied`, `Updated`.

A family request comes from the "Ask the committee for a change" box on My Registration, behind the household's private link. A household can send five an hour. When Config `notifyCommittee` is `Yes`, the committee address, and each address in `notifyTo`, gets an email about each one. The household sees its requests, their status and the reply on My Registration.

## Deploying a change to the back office

The page itself (`admin/`) goes live with a commit to `main`, like the rest of the site. Bump the `?v=` on `admin.css`, `admin-theme.js` and `admin.js` in `admin/index.html` when they change.

The backend is `apps-script/Code.gs`:

Either let GitHub deploy it (set up once, see [DEPLOY.md](DEPLOY.md)), or by hand:

1. Extensions → Apps Script. Select all, paste the new file, Save.
2. Deploy → **Manage deployments** → pencil → Version **New version** → Deploy. Never "New deployment": that makes a new `/exec` URL and breaks `config.js`.
3. Open the page. The first visit after a new version sets the backend up by itself (the Admins, Audit and Requests tabs, you as the first Admin, new Config rows) before it answers, so it can take half a minute. Running `setup` from the editor does the same and does no harm.
4. Sign in and add the rest of the committee under **Settings → Who can sign in**.

## Troubleshooting

| What you see | What to do |
|---|---|
| No code arrives | Check spam. Check the address is on Admins with Active ticked. Look at the MailQueue tab for a row with Kind `admin`. Wait a minute before asking again (one code a minute). |
| "Please sign in again" | The 7 days ran out, someone unticked Active, or you signed out on another tab. |
| "Your access is view only" | Your Level is Viewer. An Admin can change it under Settings. |
| "Only a Super Admin can change the defaults" or "...add or change a Super Admin" | Your Level is Admin. Ask a Super Admin. |
| "This template has no default yet" | It was added after the defaults were recorded. A Super Admin opens it and presses **Save this as the default**. |
| Nobody is a Super Admin | Type `Super Admin` in the Level cell of the right row on the Admins tab. History records it. |
| "Lots of cousins at once!" | Another change was being saved. The page tries again twice by itself; if it still fails, wait a few seconds. |
| "That row has changed in the Sheet" | Someone edited or sorted the tab. Press Reload. |
| Page says "Not connected" | `config.js` has no `apiUrl`. |

## Sign in with Google

Committee members whose Admins email is a Google account (Gmail, or a work or school Google account) can press **Sign in with Google** instead of waiting for a code. It is free and needs no billing. The button appears only once the Config tab has a `googleClientId`. Setting it up takes about 10 minutes, once:

1. Open https://console.cloud.google.com/ with the reunion's Google account. Make a project (any name, such as "Lewis Reunion").
2. APIs & Services → **OAuth consent screen** (Google Auth Platform → Branding): app name "Lewis Reunion back office", your email as support and developer contact. Audience: **External**. Publish it (In production). It asks only for name, email and profile, so Google does not review it.
3. APIs & Services → **Credentials** → Create credentials → **OAuth client ID** → Application type **Web application**, name "Back office". Under **Authorized JavaScript origins** add `https://lewisfamilyroots.com`. No redirect URIs. Create.
4. Copy the **Client ID** (it ends in `.apps.googleusercontent.com`; there is no secret to keep). Paste it into the Config tab as the value of `googleClientId` (the row is added by setup).
5. Open https://lewisfamilyroots.com/admin/ and press **Sign in with Google**.

The page hands Google's answer (an ID token) to the backend, which checks it with Google: made for this Client ID, by Google, for a verified address, not expired. The address must then be an active Admins row, exactly as for the email code, and the same 7-day session follows. The Audit tab says `Signed in with Google`. Someone whose Google address is not on Admins is told so and gets nothing. Clearing `googleClientId` takes the button away; the email code always works.
