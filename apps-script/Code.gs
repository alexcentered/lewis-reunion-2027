/**
 * Lewis Family Reunion 2027 — site backend.
 *
 * Runs as a Google Apps Script bound to the "Lewis Reunion 2027 — Site Data" spreadsheet.
 * The public website (GitHub Pages) calls this script's web-app URL. All family data lives
 * in the spreadsheet and a private Drive folder; nothing is stored in the website's code.
 *
 * Setup (once): Extensions → Apps Script → paste this file → run setup() → Deploy → New
 * deployment → Web app → Execute as: Me · Who has access: Anyone → copy the /exec URL.
 *
 * Mail: every email goes through sendMail_ (section "mail"): Brevo API first (sender from Config mailFrom), the
 * deployer's Gmail (MailApp) second, and the MailQueue tab third, which drainMailQueue() empties every hour.
 * Script Properties (Project Settings → Script Properties): BREVO_API_KEY. Without it, MailApp is used.
 * ANTHROPIC_API_KEY is optional: the menu item "Draft update with AI" (draftUpdate) uses it to turn committee notes into a draft.
 * Committee Updates (section "committee updates"): the Updates tab holds one broadcast email per row; sendUpdates() (menu
 * "Send approved updates now" and a daily trigger) queues an Approved row to every registered household in its Audience.
 * Money (section "money"): Holders, Expenses, Transfers and Budget are the treasurer's tabs; the Money tab is a summary the
 * script rewrites after every edit (moneySummary_), and moneyReport() emails it to Config treasurerEmail every Monday.
 * Templates (section "templates"): reusable emails with {{fields}} for Updates rows, and two rows that word the registration email.
 * Admin portal (section "admin portal", at the end): the committee's back office at /admin/, signed in by an emailed code.
 * Tabs this file writes to: Registrations, Payments, Entries, Config, MailQueue, Updates, Templates, Contacts, Reviews, Admins, Audit, Defaults, Versions,
 * Requests and the money tabs (created by setup()).
 */

const TAB = { reg: 'Registrations', pay: 'Payments', ent: 'Entries', cfg: 'Config', agenda: 'Agenda', branches: 'Branches', names: 'Names', people: 'People', treeNotes: 'Tree notes', mail: 'MailQueue', updates: 'Updates',
  holders: 'Holders', exp: 'Expenses', xfer: 'Transfers', budget: 'Budget', money: 'Money', tpl: 'Templates', contacts: 'Contacts', reviews: 'Reviews',
  admins: 'Admins', audit: 'Audit', requests: 'Requests', defaults: 'Defaults', versions: 'Versions' };
/* Mail layer constants. MAIL_RESERVE keeps a few MailApp sends back so the committee's own scripts never hit zero. */
const MAIL_RESERVE = 5;
const MAIL_HEADERS = ['Queued', 'To', 'Subject', 'Html', 'Text', 'Status', 'Attempts', 'Last error', 'Sent', 'Via', 'Key', 'Kind', 'Household ID'];
const MAIL_MAX_ATTEMPTS = 20;      // a queued email that fails this often is marked Failed (never deleted)
const MAIL_CLAIM_MINUTES = 15;     // a MailQueue row left 'Sending' this long belongs to a drain that died and is claimed again
const BREVO_URL = 'https://api.brevo.com/v3/smtp/email';
/* Committee Updates (section "committee updates"). One Updates row per broadcast email. Approved (a checkbox) with a
   blank "Sent at" means sendUpdates() will send it; Sent, Failed and Skipped are the counts it writes back. Skipped =
   households left out for Mail opt-out = Yes or a blank email, so the committee can see why Sent differs from the roll. */
const UPDATE_HEADERS = ['ID', 'Created', 'Subject', 'Notes', 'Draft', 'Approved', 'Audience', 'Sent at', 'Sent', 'Failed', 'Skipped'];
const UPDATE_AUDIENCES = ['all', 'unpaid', 'paid', 'test', 'everyone', 'contacts', 'unregistered'];   // any other value is matched against the Registrations Branch column
/* Contacts (section "committee updates"). Relatives the committee wants to reach before they register: one row per person,
   typed or pasted by the committee. Audience everyone = registered households plus Contacts, contacts = the Contacts tab,
   unregistered = Contacts whose email is not on Registrations. One copy per email; an address with Mail opt-out = Yes on
   either tab is skipped everywhere. */
const CONTACT_HEADERS = ['First', 'Last', 'Email', 'Branch', 'Notes', 'Mail opt-out'];
const CONTACT_AUDIENCES = ['everyone', 'contacts', 'unregistered'];
const REG_OPTOUT = 'Mail opt-out';                            // Registrations column; the committee types Yes when a household replies STOP
const UPDATE_SEND_ON = 'Send on';                             // Updates column (appended by setup): an approved row waits until this date
const UPDATE_SENDING = 'sending…';                            // "Sent at" while a run holds the row or has not finished it; the next run resumes it
const UPDATE_QUEUE_MS = 4 * 60000;                            // sendUpdates stops queueing after this and leaves the rest to the next run
const RUN_MS = 6 * 60000;                                     // Apps Script stops any run at six minutes; the drain after queueing gets what is left
const UPDATE_FOOTER = 'You are getting this because your household is registered for the Lewis Family Reunion. To stop these updates, reply with the word STOP.';
const CONTACT_FOOTER = 'You are getting this because the reunion committee has you on the Lewis family contact list. To stop these updates, reply with the word STOP.';
const SIGNOFF = 'Somehow, some way, your foundation is Lewis, and you belong here.';
/* Claude API for draftUpdate(). Raw HTTP: Apps Script has no SDK. Key = Script Property ANTHROPIC_API_KEY (never logged). */
const CLAUDE_URL = 'https://api.anthropic.com/v1/messages';
const CLAUDE_MODEL = 'claude-opus-5-5';
/* Config tab keys the mail layer reads. config_() fills these in when the row is missing or blank;
   ensureConfigKeys_() (run by setup) appends the rows so the committee can see and change them. */
const CONFIG_DEFAULTS = {
  mailFrom: 'committee@lewisfamilyroots.com',   // Brevo sender address; must be a verified sender on the domain
  mailFromName: 'Lewis Family Reunion 2027',   // display name on every email (Brevo and MailApp)
  mailReplyTo: '',                              // blank = replies go to the Config "email" address
  notifyCommittee: 'No',                        // Yes = email the committee (Config "email") on each new registration
  notifyTo: '',                                 // more addresses that get those heads-ups too (comma-separated); notifyList_
  treasurerEmail: '',                           // gets the weekly money report (moneyReport); blank = no report
  feeYouth: '',                                 // fee for ages 16 to 22 at the reunion (FEE_BANDS)
  feeInfant: '',                                // fee for ages 3 and under; 0 = free
  firstPayment: '',                             // payment plan: first payment due (yyyy-mm-dd); blank = no plan (planSteps_)
  secondPayment: '',                            // payment plan: second payment due; the balance is due on deadline
  familyCodeAlso: '',                           // more family codes that also open the family pages (comma-separated); links still use familyCode
  openRegistration: 'Yes',                      // Yes = anyone can register without the family code (regOpen_); No = the family code is needed, as before
  googleClientId: ''                            // back office "Sign in with Google": the OAuth Client ID (public); blank = email code only
};
const CONFIG_NOTES = {
  mailFrom: 'Sender address for emails sent through Brevo', mailFromName: 'Sender name on every email',
  mailReplyTo: 'Reply-to address; blank means the "email" row', notifyCommittee: 'Yes = email the committee about each new registration and change request',
  notifyTo: 'Also send those heads-ups to these addresses (comma-separated), as well as the "email" row. Blank = the "email" row only',
  treasurerEmail: 'Gets the money report every Monday morning; blank = no report',
  feeYouth: 'Fee for ages 16 to 22 at the reunion (feeAdult is 23 and older, feeChild 4 to 15)',
  feeInfant: 'Fee for ages 3 and under at the reunion; 0 = free',
  familyCodeAlso: 'Other family codes that also work when typed or in a link, separated by commas (any capitals). Links and emails still use familyCode. Blank = only familyCode',
  openRegistration: 'Yes = anyone with the website address can register, no family code needed. No = registering needs the family code. The family pages always need it; family links and QR codes work either way',
  googleClientId: 'Back office: the Google OAuth Client ID (ends in .apps.googleusercontent.com). Blank = sign in by email code only',
  firstPayment: 'Payment plan: first payment due (helps secure the venues). Blank = no payment plan in the emails',
  secondPayment: 'Payment plan: second payment due. The balance is due on the deadline row'
};
/* Money tracking (section "money"). Payments land in different committee members' own accounts, so every dollar in or
   out names the person holding it: Payments "Received by", Expenses "Paid by", Transfers "From" and "To". Names come
   from the Holders tab. Methods on Holders ("Zelle, Cash App") let report_ fill "Received by" for a payment reported
   online. The Money tab is written only by moneySummary_. */
const HOLDER_HEADERS = ['Name', 'Methods', 'Email', 'Notes'];
const EXPENSE_HEADERS = ['Date', 'What', 'Vendor', 'Category', 'Amount', 'Status', 'Paid by', 'Receipt', 'Note'];
const TRANSFER_HEADERS = ['Date', 'From', 'To', 'Amount', 'Note'];
const BUDGET_HEADERS = ['Category', 'Budget', 'Notes'];
const BUDGET_CATEGORIES = ['Venue', 'Hotel', 'Food', 'Shirts', 'Printing', 'Decorations', 'Entertainment', 'Gifts', 'Fees and supplies', 'Other'];
const PAY_RECEIVED_BY = 'Received by';                        // Payments column, appended by setup()
const PAY_METHODS = ['Zelle', 'Cash App', 'Venmo', 'PayPal', 'Check', 'Cash to committee'];   // the same list as #pMethod in index.html
const PAY_STATUSES = ['Reported', 'Confirmed', 'Not received'];
const EXPENSE_STATUSES = ['Paid', 'Planned'];                 // a blank Status counts as Paid
const MONEY_STALE_DAYS = 3;                                   // a payment still Reported after this many days is listed as needing a look
const NO_MATCH_NOTE = 'Check: no single household matched';
/* Email templates (section "templates"). The Templates tab holds reusable emails: Name, Subject, Body, Notes. An Updates row
   whose Template cell names one gets its blank Subject and Draft from it. Bodies may use the fields in MERGE_FIELDS, written
   {{first name}} and so on, filled in per household when the email is built. Two reserved rows feed the registration email:
   TPL_REG_THANKS (its opening line) and TPL_REG_NEXT (extra "What happens next" lines, one per line). The household ID, the
   codes, the link and the money lines are never template text, so a typo cannot lock a family out or misstate a balance. */
const TEMPLATE_HEADERS = ['Name', 'Subject', 'Body', 'Notes'];
const TPL_REG_THANKS = 'Registration: thank you';
const TPL_REG_NEXT = 'Registration: what happens next';
const REG_THANKS_DEFAULT = 'Thank you for registering for the Lewis Family Reunion, July 2–5, 2027 in Fresno.';
const REG_NEXT_DEFAULT = 'The committee will email updates about the schedule and the venues as plans are confirmed.';
const TPL_WELCOME = 'Welcome from the committee';
const WELCOME_SEED = [TPL_WELCOME, 'Welcome to the Lewis Family Reunion 2027',
  'Hi,\n\nOn behalf of the reunion committee, welcome. From Friday, July 2 to Monday, July 5, 2027, the Lewis family is gathering in Fresno, California, and we want you there. Registration is now open.\n\n' +
  'Your family link opens the reunion website with our family code already in place:\n{{family link}}\n\n' +
  'Press "Register your household" and fill in one form for everyone traveling together: who is coming, each person\u2019s age, T-shirt size and any dietary needs. It takes about five minutes. We email you a private link right away. Keep that email; it is how you come back to change your registration and to report your payment.\n\n' +
  'The weekend: a meet-and-greet with swag bag pickup from Friday afternoon through the evening, reunion activities, a family photo and a semi-formal banquet on Saturday, prayer sessions and a picnic on Sunday with Fourth of July fireworks, and a farewell breakfast on Monday morning. The schedule on the website fills in as plans are confirmed.\n\n' +
  'Registration fees are per person, by age on July 2, 2027: {{fees}}. You can register now and pay later. Payment due date: {{deadline}}. {{ways to pay}} When you pay, put your household ID in the payment note. You get it as soon as you register.\n\n' +
  'The reunion hotel is Home2 Suites by Hilton Fresno Northwest, 6965 W. Farrington Avenue, Fresno, CA 93722, (559) 512-8410. Book with group code 501 (hotel code FATNOHT) for the family rate. Fresno Yosemite International Airport (FAT) is the closest airport.\n\n' +
  'Please keep the link within the family, and forward this email to relatives who did not get it, so every branch is counted.\n\n' +
  'Questions or ideas? Reply to this email and it reaches the committee.',
  'A welcome for the whole family. Send it with Audience everyone (registered households and the Contacts tab), after a test. Change the words freely; keep {{family link}} so people can register.'];
const TEMPLATE_SEED = [
  [TPL_REG_THANKS, '', REG_THANKS_DEFAULT, 'The first line of every registration email. Keep it to one or two sentences. Leave it blank to use the built-in line.'],
  [TPL_REG_NEXT, '', REG_NEXT_DEFAULT, 'Extra lines under "What happens next" in the registration email, one per line. The fee, payment and household ID lines are added by the script and cannot be changed here.'],
  ['Example: payment reminder', 'Lewis Reunion: your balance',
    'Hi,\n\nA reminder about the Lewis Family Reunion, July 2–5, 2027 in Fresno.\n\nYour household ID is {{household id}}. Your total is {{total due}}, you have paid {{paid so far}}, and your balance is {{balance}}. Payment due date: {{deadline}}.\n\n{{ways to pay}} Please put your household ID in the payment note.\n\nYou can see your registration at {{my registration}}.',
    'An example to copy. Pick a template in the Template column of the Updates tab, or use Reunion, Email me this draft, to see it as a family will.'],
  WELCOME_SEED
];
/* Fields a template may use. Each takes the household row and Config and returns plain text. A field the script does not
   know stops the send with a message in Failed, rather than mailing families a raw {{...}}. */
const MERGE_FIELDS = {
  'first name': r => str_(r.Preferred).trim() || str_(r.First).trim() || 'cousin',
  'last name': r => str_(r.Last).trim(),
  'household id': r => str_(r['Household ID']).trim(),
  'total due': r => num_(r.Due) === null ? 'to be announced' : money_(r.Due),
  'paid so far': r => money_(r.Confirmed),
  'balance': r => num_(r.Balance) === null ? 'to be announced' : money_(r.Balance),
  'deadline': (r, c) => dueWithPlan_(c) || 'to be announced',   // "April 30, 2027 (first payment by ...; second payment by ...)"
  'fees': (r, c) => feesLine_(c),
  'ways to pay': (r, c) => payLine_(c),
  'website': (r, c) => siteBase_(c),
  'my registration': (r, c) => siteBase_(c) + '#me',
  'family link': (r, c) => familyLink_(c)
};
const MERGE_LINKS = ['website', 'my registration', 'family link'];   // shown as links in the HTML part
/* Fields that only make sense for a registered household. An update whose audience reaches the Contacts tab and uses one of
   these is stopped with a message, rather than telling a relative who has not registered that their balance is $0. */
const HOUSEHOLD_FIELDS = ['household id', 'total due', 'paid so far', 'balance', 'my registration'];
const MERGE_RE = /\{\{\s*([^{}]*?)\s*\}\}/g;
/* The reunion hotel, as printed in the registration email (regDetails_). The hotel card in index.html shows the same
   facts; change both together. Config roomBlock adds a note under them (a booking cutoff, for example). */
const HOTEL = {
  name: 'Home2 Suites by Hilton Fresno Northwest', address: '6965 W. Farrington Avenue, Fresno, CA 93722', phone: '(559) 512-8410',
  groupCode: '501', hotelCode: 'FATNOHT'
};
/* Fees go by each person's age at the reunion (July 2, 2027), in four bands. Each band's fee is a Config row; fees count as
   set only when all four are numbers (0 is allowed). The Attendees cell stores the band's short label. Registrations made
   before the bands say Adult or Child: bandOf_ places them by the age they gave, or as 23+ / 4–15 when they gave none.
   The same bands are in app.js (FEE_BANDS); change both together. */
const FEE_BANDS = [
  { key: 'a23', label: '23 and older', short: '23+', min: 23, cfg: 'feeAdult' },
  { key: 'y16', label: '16 to 22', short: '16–22', min: 16, cfg: 'feeYouth' },
  { key: 'c4', label: '4 to 15', short: '4–15', min: 4, cfg: 'feeChild' },
  { key: 'i0', label: '3 and under', short: '0–3', min: 0, cfg: 'feeInfant' }
];
const TYPES = ['story','memoriam', 'veteran', 'directory', 'photo', 'market'];
const DAY_LABELS = { fri: 'Fri Jul 2', sat: 'Sat Jul 3', sun: 'Sun Jul 4', mon: 'Mon Jul 5' };
/* Photo rules. The browser shrinks photos before sending, so real uploads are well under the cap.
   Keep PHOTO_MAX_BYTES equal to PHOTO.maxUpload in app.js. */
const PHOTO_MAX_BYTES = 6 * 1024 * 1024;
const PHOTO_UPLOADS_PER_HOUR = 150;          // site-wide brake so a leaked code cannot fill the Drive
const PHOTO_DUPLICATE_SECONDS = 6 * 60 * 60; // the same photo twice within 6 hours is treated as a double tap
const HEIF_BRANDS = ['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1'];

/* ---------------- entry points ---------------- */

function doGet(e) {
  const p = (e && e.parameter) || {};
  if (p.action === 'signup') {
    try { return signup_(p); }
    catch (err) { console.error(err && err.stack || err); return page_('Something went wrong', '<p>Your registration may not have come through. Please email the committee.</p>'); }
  }
  // Only public info is served to plain links. Anything that needs the family code must come by POST,
  // so the code never ends up in a URL, a browser history, or a server log.
  if (p.action === 'info') return handle_({ action: 'info' });
  return out_({ ok: false, error: 'method', message: 'Please use the reunion website.' });
}

/* ---------------- sign-up by link ----------------
   The Claude page cannot send data in the background, so its Register button opens this URL in a new tab:
   ?action=signup&c=<family code>&d=<registration as base64url JSON>. The row is written and a confirmation page is shown. */
function signup_(p) {
  const cfg = config_();
  if (!regOpen_(cfg) && !codeOk_(p.c, cfg)) return page_('This link is not valid', '<p>Please open the registration page from the link the reunion committee sent you, and try again.</p>');
  let reg;
  try { reg = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(String(p.d || ''))).getDataAsString('UTF-8')); }
  catch (err) { return page_('Something went wrong', '<p>Your registration did not come through. Please go back to the registration page and press Send again.</p>'); }
  let res;
  try { res = locked_(() => register_({ reg: reg }, cfg)); }
  catch (err) { console.error(err && err.stack || err); return page_('Something went wrong', '<p>Please try again in a minute. If it keeps happening, email ' + htmlEsc_(cfg.email || 'the committee') + '.</p>'); }
  if (!res.ok && res.error === 'exists') {
    return page_('You are already registered', '<p>We already have a registration for <b>' + htmlEsc_(String(reg.email || '')) + '</b>, so nothing was changed.</p><p>To change who is coming or anything else, email the committee at <b>' + htmlEsc_(cfg.email || '') + '</b>.</p>');
  }
  if (!res.ok) return page_('A few things are missing', '<p>' + htmlEsc_(res.message || 'Please check the form.') + '</p><p>Go back to the registration page, fill them in, and press Send again.</p>');
  const r = res.mine.reg, s = res.mine.summary;
  const people = (r.attendees || []).map(a => '<li>' + htmlEsc_(a.name) + (a.band !== 'a23' ? ' <span>(' + htmlEsc_(bandShort_(a.band)) + (a.age ? ', age ' + htmlEsc_(a.age) : '') + ')</span>' : '') + (a.diet ? ' <span>' + htmlEsc_(a.diet) + '</span>' : '') + '</li>').join('');
  const due = s.due == null ? 'The committee will post fees soon.' : 'Total due: $' + s.due + '.';
  return page_('You’re registered!',
    '<p>Thank you, ' + htmlEsc_(r.preferred || r.first) + '. The ' + htmlEsc_(r.last) + ' household is on the list for the Lewis Family Reunion, July 2–5, 2027 in Fresno.</p>' +
    '<h2>Coming</h2><ul>' + people + '</ul>' +
    '<p>' + htmlEsc_(due) + ' We sent a confirmation to <b>' + htmlEsc_(r.email) + '</b>.</p>' +
    '<p>You can close this tab.</p>');
}
/* The confirmation is plain text on purpose: Google refuses to show HtmlService pages to people signed in to
   more than one Google account ("Sorry, unable to open the file"), but plain-text replies always get through. */
function page_(title, body) {
  const cfg = config_();
  const text = htmlToText_(body);
  const out = 'LEWIS FAMILY REUNION 2027 · FRESNO · JULY 2–5, 2027\n\n' + title.toUpperCase() + '\n' + '─'.repeat(Math.min(48, title.length)) + '\n\n' +
    text + '\n\n\nSomehow, some way, your foundation is Lewis, and you belong here.\n' + (cfg.email || '');
  return ContentService.createTextOutput(out).setMimeType(ContentService.MimeType.TEXT);
}


function doPost(e) {
  let p = {};
  try { p = JSON.parse((e && e.postData && e.postData.contents) || '{}'); }
  catch (err) { return out_({ ok: false, error: 'bad_request' }); }
  return handle_(p);
}

function handle_(p) {
  try {
    const action = String(p.action || '');
    let cfg = config_();
    if (action === 'info') return out_({ ok: true, info: publicInfo_(cfg) });
    // The review page has its own key per reviewer (Reviews tab), not the family code.
    if (action === 'review') return out_(review_(p, cfg, false));
    if (action === 'reviewPart') return out_(locked_(() => review_(p, cfg, true)));
    // Pages loaded before Nov 25, 2026 saved the whole review at once, which let a stale tab undo newer work. Refused.
    if (action === 'reviewSave') return out_({ ok: false, error: 'reload', message: 'Not saved: this page has been updated. Please reload it. Your changes are kept on this device.' });
    // The committee's back office signs in with its own emailed code and session (section "admin portal"), not the family code.
    if (action.indexOf('admin') === 0 && ensureSetup_()) cfg = config_();   // a new Code.gs sets itself up on the first back office visit
    if (action === 'adminInfo') return out_({ ok: true, google: googleClientId_(cfg) });
    if (action === 'adminCode') return out_(adminCode_(p, cfg));
    if (action === 'adminLogin') return out_(locked_(() => adminLogin_(p, cfg)));
    if (action === 'adminGoogle') return out_(locked_(() => adminGoogle_(p, cfg)));
    if (action === 'adminLogout') return out_(adminLogout_(p));
    if (action === 'admin') return out_(adminHandle_(p, cfg));
    // Open registration (Config openRegistration): a household can register, and then see and use its own registration by its
    // private token, without the family code. A code sent anyway is ignored here; the family pages below still need one.
    if (REG_OPEN_ACTIONS.indexOf(action) >= 0 && regOpen_(cfg) && !codeOk_(p.code, cfg)) {
      switch (action) {
        case 'register': return out_(locked_(() => register_(p, cfg)));
        case 'mine': return out_(mine_(p, cfg));
        case 'report': return out_(locked_(() => report_(p, cfg)));
        case 'resend': return out_(locked_(() => resend_(p, cfg)));
        case 'request': return out_(locked_(() => familyRequest_(p, cfg)));
      }
    }
    if (!codeOk_(p.code, cfg)) return out_({ ok: false, error: 'code', message: 'That family code is not right. Please use the link the committee sent you.' });
    switch (action) {
      case 'family': return out_(familyData_(cfg));
      case 'tree': return out_({ ok: true, tree: tree_(), treeNotes: treeNotes_() });
      case 'mine': return out_(mine_(p, cfg));
      case 'register': return out_(locked_(() => register_(p, cfg)));
      case 'report': return out_(locked_(() => report_(p, cfg)));
      case 'post': return out_(locked_(() => post_(p, cfg)));
      case 'resend': return out_(locked_(() => resend_(p, cfg)));
      case 'request': return out_(locked_(() => familyRequest_(p, cfg)));
    }
    return out_({ ok: false, error: 'unknown_action' });
  } catch (err) {
    // Log the error only, never the request: it carries the family code and the photo.
    console.error(err && err.stack || err);
    return out_({ ok: false, error: 'server', message: 'Something went wrong on our side. Please try again in a minute.' });
  }
}

/* ---------------- actions ---------------- */

function publicInfo_(cfg) {
  const open = regOpen_(cfg);
  return {
    openRegistration: open,
    // The Register form's branch list. With the family code it comes with the family data; open registration needs it here.
    branches: open ? branches_() : [],
    agenda: agenda_(),
    email: cfg.email || '',
    fees: FEE_BANDS.map(b => ({ key: b.key, label: b.label, fee: num_(cfg[b.cfg]) })),
    deadline: iso_(cfg.deadline), roomBlock: String(cfg.roomBlock || '')
  };
}

function branches_() {
  return rows_(TAB.branches).filter(r => r.Child).map(r => ({ line: String(r.Line), founders: String(r.Founders), child: String(r.Child) }));
}

function familyData_(cfg) {
  const branches = branches_();
  const names = rows_(TAB.names).filter(r => r.Name).map(r => ({ name: String(r.Name), note: String(r.Note || ''), question: String(r.Question || '') }));
  const roll = rows_(TAB.reg).filter(r => r['Household ID'] && yes_(r['Show on list'])).map(r => ({
    household: (r.Preferred || r.First) + ' ' + r.Last + ' household',
    branch: String(r.Branch || ''), place: [r.City, r.State].filter(String).join(', '),
    count: (Number(r.Adults) || 0) + (Number(r.Children) || 0)
  }));
  const entries = rows_(TAB.ent).filter(r => r['Entry ID'] && yes_(r.Visible) && TYPES.indexOf(String(r.Type)) >= 0).map(r => ({
    id: String(r['Entry ID']), type: String(r.Type), posted: iso_(r.Posted), by: String(r['Posted by'] || ''),
    title: String(r.Title || ''), subtitle: String(r.Subtitle || ''), meta: String(r.Meta || ''),
    body: String(r.Body || ''), contact: String(r.Contact || ''),
    photo: driveImage_(r['Photo ID'], 1600), thumb: driveImage_(r['Photo ID'], 640)
  })).reverse();
  return {
    ok: true, branches, names, roll, entries,
    pay: { zelle: String(cfg.zelle || ''), cashapp: String(cfg.cashapp || ''), venmo: String(cfg.venmo || ''), paypal: String(cfg.paypal || ''), verifier: String(cfg.verifier || '') }
  };
}

/** The family tree (People tab): one row per person; Parents and Partners hold comma-separated person IDs. */
function tree_() {
  let rows;
  try { rows = rows_(TAB.people); } catch (err) { return []; }
  const ids = s => String(s || '').split(',').map(x => x.trim()).filter(String);
  return rows.filter(r => r.ID && r.Name).map(r => ({
    id: String(r.ID), name: String(r.Name), nickname: str_(r.Nickname), born: str_(r.Born), place: str_(r.Place), story: str_(r.Story),
    parents: ids(r.Parents), partners: ids(r.Partners), createdAt: Number(r.Order) || 0
  }));
}
function treeNotes_() {
  try { return rows_(TAB.treeNotes).filter(r => r.Title || r.Note).map(r => ({ title: str_(r.Title), note: str_(r.Note) })); }
  catch (err) { return []; }
}

function mine_(p, cfg) {
  const found = findByToken_(p.token);
  if (!found) return { ok: false, error: 'token', message: 'We could not find that registration link. Ask us to email you a new one.' };
  return { ok: true, mine: mineData_(found.row, cfg) };
}

function register_(p, cfg) {
  const r = p.reg || {};
  const v = {
    first: clean_(r.first, 60), middle: clean_(r.middle, 60), last: clean_(r.last, 60), birthSurname: clean_(r.birthSurname, 60),
    preferred: clean_(r.preferred, 60), email: clean_(r.email, 120).toLowerCase(), phone: clean_(r.phone, 40),
    city: clean_(r.city, 80), state: clean_(r.state, 40), branch: clean_(r.branch, 120), parents: clean_(r.parents, 200),
    grandparent: clean_(r.grandparent, 200), spouse: clean_(r.spouse, 120), lodging: clean_(r.lodging, 80),
    diet: clean_(r.diet, 80), needs: clean_(r.needs, 1000), arrive: clean_(r.arrive, 10), depart: clean_(r.depart, 10)
  };
  const att = attendees_(r.attendees);
  const days = (Array.isArray(r.days) ? r.days : []).filter(d => DAY_LABELS[d]);
  const miss = [];
  if (!v.first) miss.push('first name'); if (!v.last) miss.push('last name');
  // Letters, digits and the usual marks only, starting with a letter or digit: an address shaped like a formula is refused.
  if (!/^[a-z0-9][a-z0-9._%+'-]*@[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/.test(v.email)) miss.push('a valid email');
  if (v.phone.replace(/\D/g, '').length < 10) miss.push('a cell phone number');   // required since Nov 2026; the site checks the same
  if (!v.city || !v.state) miss.push('city and state'); if (!v.branch) miss.push('branch');
  if (!att.length) miss.push('at least one person attending'); if (!days.length) miss.push('at least one day');
  if (miss.length) return { ok: false, error: 'invalid', message: 'Still needed: ' + miss.join(', ') + '.' };

  const sh = sheet_(TAB.reg), H = headers_(sh), now = new Date();
  let rowIndex = -1, existing = null, token = null;
  const byToken = p.token ? findByToken_(p.token) : null;
  if (byToken) { rowIndex = byToken.index; existing = byToken.row; }
  else {
    const dupe = rows_(TAB.reg).find(x => String(x.Email || '').toLowerCase() === v.email);
    if (dupe) {
      // One fresh link per address every ten minutes. Inside that window nothing is rotated or sent: a cousin whose first try
      // reached us on a weak signal and who pressed Save again keeps the link from the email they already have, and nobody
      // holding only the family code can flood a household with emails or keep retiring its link.
      let recent = false;
      const dupeKey = 'regdupe:' + v.email;
      try { const cache = CacheService.getScriptCache(); recent = !!cache.get(dupeKey); if (!recent) cache.put(dupeKey, '1', 600); } catch (err) {}
      if (recent) return { ok: false, error: 'exists', message: 'That email is already registered. We emailed its private link a few minutes ago. Check your inbox and spam folder, and open the link to see or change the registration.' };
      // A mail failure here must not turn into a server error: the answer is the same either way.
      try { sendLink_(dupe, cfg, true); } catch (err) { console.warn('email failed', err); }
      return { ok: false, error: 'exists', message: 'That email is already registered. We just emailed you a private link to view and change it.' };
    }
  }
  const nights = nights_(v.arrive, v.depart);
  const data = {
    'Updated': now, 'First': v.first, 'Middle': v.middle, 'Last': v.last, 'Birth surname': v.birthSurname, 'Preferred': v.preferred,
    'Email': v.email, 'Phone': v.phone, 'City': v.city, 'State': v.state, 'Branch': v.branch, 'Parents': v.parents,
    'Grandparent': v.grandparent, 'Spouse': v.spouse, 'Days': days.map(d => DAY_LABELS[d]).join(', '),
    'Arrive': v.arrive, 'Depart': v.depart, 'Nights': nights, 'Lodging': v.lodging, 'Needs': v.needs,
    'Show on list': r.showOnList === false ? 'No' : 'Yes'
  };
  Object.assign(data, attendeeCells_(att));   // Adults, Children, Attendees, Shirt sizes, Diet (shared with the portal's regAttendees_)
  data.Diet = data.Diet || v.diet;
  if (existing) {
    writeRow_(sh, H, rowIndex, Object.assign({}, existing, data));
  } else {
    token = newToken_();
    const id = 'H-' + Utilities.getUuid().slice(0, 8).toUpperCase();
    Object.assign(data, { 'Household ID': id, 'Registered': now, 'Token hash': hash_(token), 'Status': '' });
    sh.appendRow(H.names.map(n => data[n] !== undefined ? data[n] : ''));
    rowIndex = sh.getLastRow();
    ['Arrive', 'Depart'].forEach(n => sh.getRange(rowIndex, H.col[n] + 1).setNumberFormat('@').setValue(v[n.toLowerCase()]));
    try { CacheService.getScriptCache().put('regdupe:' + v.email, '1', 600); } catch (err) {}   // see the duplicate branch above
  }
  if (existing) ['Arrive', 'Depart'].forEach(n => sh.getRange(rowIndex, H.col[n] + 1).setNumberFormat('@').setValue(v[n.toLowerCase()]));
  // The row is saved at this point. A renamed header or a mail problem must not lose the confirmation.
  try { recompute_(); } catch (err) { console.error('recompute failed', err); }
  const row = rowAt_(sh, H, rowIndex);
  if (token) {
    try { sendLink_(row, cfg, false, token); } catch (err) { console.warn('email failed', err); }
    if (yes_(cfg.notifyCommittee)) notifyList_(cfg).forEach(to => {
      try { sendMail_(committeeEmail_(row, cfg, to), cfg); } catch (err) { console.warn('committee email failed', err); }
    });
  }
  return { ok: true, token: token, mine: mineData_(row, cfg) };
}

function report_(p, cfg) {
  const found = findByToken_(p.token);
  if (!found) return { ok: false, error: 'token', message: 'Register first, then report your payment.' };
  const pm = p.payment || {};
  const amount = Math.round(Number(pm.amount) * 100) / 100;
  if (!(amount > 0 && amount < 100000)) return { ok: false, error: 'invalid', message: 'Enter the amount you sent.' };
  const row = found.row, sh = sheet_(TAB.pay), H = headers_(sh);
  const data = {
    'Payment ID': 'P-' + Utilities.getUuid().slice(0, 8).toUpperCase(), 'Household ID': row['Household ID'],
    'Household': clean_(str_(row.Preferred || row.First) + ' ' + str_(row.Last), 130), 'Reported': new Date(), 'Amount': amount,
    'Method': clean_(pm.method, 40), 'Date sent': clean_(pm.date, 10), 'Reference': clean_(pm.ref, 80), 'Note': clean_(pm.note, 300), 'Status': 'Reported'
  };
  data[PAY_RECEIVED_BY] = holderFor_(data.Method, rowsIf_(TAB.holders));
  sh.appendRow(H.names.map(n => data[n] !== undefined ? data[n] : ''));
  sh.getRange(sh.getLastRow(), H.col['Date sent'] + 1).setNumberFormat('@').setValue(data['Date sent']);
  recompute_();
  return { ok: true, mine: mineData_(row, cfg) };
}

/** Saves a story, tribute, listing or photo. Runs inside the script lock, so retries line up one at a time. */
function post_(p, cfg) {
  const type = String(p.type || '');
  if (TYPES.indexOf(type) < 0) return { ok: false, error: 'invalid', message: 'Unknown section.' };
  const hasPhoto = !!(p.photo && typeof p.photo === 'object' && p.photo.data);
  // One switch covers every upload: the photo gallery and the optional pictures on tributes, veterans, directory and market.
  if ((type === 'photo' || hasPhoto) && !yes_(cfg.photosEnabled)) {
    return { ok: false, error: 'disabled', message: type === 'photo' ? 'Photo sharing is not open yet. Please check back soon.' : 'Photo uploads are not open yet. Remove the photo and press the button again.' };
  }
  if (type === 'photo' && !hasPhoto) return { ok: false, error: 'invalid', message: 'Choose a photo first.' };

  // A retry of the same submission (slow phone, double tap, lost answer) returns the first result instead of posting twice.
  const cache = CacheService.getScriptCache();
  const sid = /^[A-Za-z0-9-]{16,64}$/.test(String(p.submissionId || '')) ? 'post:' + p.submissionId : '';
  if (sid) { const prev = cache.get(sid); if (prev) return { ok: true, id: prev, repeat: true }; }

  const f = p.fields || {};
  const data = {
    'Entry ID': 'E-' + Utilities.getUuid().slice(0, 8).toUpperCase(), 'Type': type, 'Posted': new Date(),
    'Posted by': clean_(p.by, 80), 'Visible': true, 'Title': clean_(f.title, 160), 'Subtitle': clean_(f.subtitle, 160),
    'Meta': clean_(f.meta, 120), 'Body': clean_(f.body, 4000), 'Contact': clean_(f.contact, 200), 'Photo ID': '',
    'Token hash': p.token ? hash_(String(p.token)) : ''
  };
  if (!data.Title && !data.Body && !hasPhoto) return { ok: false, error: 'invalid', message: 'Add a name or some words first.' };

  let photo = null, file = null, dupKey = '', hourKey = '';
  if (hasPhoto) {
    photo = readPhoto_(p.photo);
    if (!photo.ok) return photo;
    dupKey = 'photo:' + type + ':' + photo.hash;
    if (cache.get(dupKey)) return { ok: false, error: 'duplicate', message: 'That photo was already shared. It is in the list now.' };
    hourKey = 'photos:' + Utilities.formatDate(new Date(), 'UTC', 'yyyyMMddHH');
    if (Number(cache.get(hourKey) || 0) >= PHOTO_UPLOADS_PER_HOUR) return { ok: false, error: 'busy', message: 'Lots of photos are coming in right now. Please try again in an hour.' };
    try {
      file = photoFolder_(cfg).createFile(Utilities.newBlob(photo.bytes, photo.mime, data['Entry ID'] + '.' + photo.ext));
      // Link-only viewing is what the gallery needs to show the picture. The folder stays private, so nobody can list it.
      file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    } catch (err) {
      console.error('Photo save failed: ' + (err && err.message));
      if (file) { try { file.setTrashed(true); } catch (e2) {} }
      return { ok: false, error: 'server', message: 'We could not save that photo. Please try again in a minute.' };
    }
    data['Photo ID'] = file.getId();
  }

  try {
    const sh = sheet_(TAB.ent), H = headers_(sh);
    sh.appendRow(H.names.map(n => data[n] !== undefined ? data[n] : ''));
  } catch (err) {
    if (file) { try { file.setTrashed(true); } catch (e2) {} }   // no orphan files in Drive
    throw err;
  }
  if (sid) cache.put(sid, data['Entry ID'], PHOTO_DUPLICATE_SECONDS);
  if (dupKey) cache.put(dupKey, data['Entry ID'], PHOTO_DUPLICATE_SECONDS);
  if (hourKey) cache.put(hourKey, String(Number(cache.get(hourKey) || 0) + 1), 3700);
  return { ok: true, id: data['Entry ID'] };
}

/** Checks an uploaded photo by its actual bytes, not by what the browser claims it is. */
function readPhoto_(ph) {
  const tooBig = { ok: false, error: 'too_big', message: 'That photo is too large. Please choose a smaller one (under ' + Math.round(PHOTO_MAX_BYTES / 1048576) + ' MB).' };
  const bad = { ok: false, error: 'invalid', message: 'That file is not a photo we can use. Please choose a JPG, PNG, HEIC or WebP picture.' };
  const b64 = String(ph.data || '');
  if (b64.length > Math.ceil(PHOTO_MAX_BYTES / 3) * 4 + 4) return tooBig;   // check before decoding anything
  if (b64.length < 64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return bad;
  let bytes;
  try { bytes = Utilities.base64Decode(b64); } catch (err) { return bad; }
  if (bytes.length > PHOTO_MAX_BYTES) return tooBig;
  const kind = sniffImage_(bytes);
  if (!kind) return bad;
  const hash = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, bytes).map(b => ('0' + (b & 255).toString(16)).slice(-2)).join('');
  return { ok: true, bytes: bytes, mime: kind.mime, ext: kind.ext, hash: hash };
}

/** Recognises JPEG, PNG, WebP and HEIC/HEIF from the first bytes of the file. Anything else is refused. */
function sniffImage_(bytes) {
  const b = i => i < bytes.length ? bytes[i] & 255 : -1;
  const ascii = (from, n) => { let s = ''; for (let i = from; i < from + n; i++) s += String.fromCharCode(b(i)); return s; };
  if (b(0) === 0xFF && b(1) === 0xD8 && b(2) === 0xFF) return { mime: 'image/jpeg', ext: 'jpg' };
  if (b(0) === 0x89 && ascii(1, 3) === 'PNG' && b(4) === 0x0D && b(5) === 0x0A && b(6) === 0x1A && b(7) === 0x0A) return { mime: 'image/png', ext: 'png' };
  if (ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') return { mime: 'image/webp', ext: 'webp' };
  if (ascii(4, 4) === 'ftyp' && HEIF_BRANDS.indexOf(ascii(8, 4)) >= 0) return /^(mif1|msf1)$/.test(ascii(8, 4)) ? { mime: 'image/heif', ext: 'heif' } : { mime: 'image/heic', ext: 'heic' };
  return null;
}

/** Gallery link for a Drive photo. Handed out only to people with the family code (see familyData_). */
function driveImage_(id, width) {
  id = String(id || '').trim();
  if (!/^[A-Za-z0-9_-]{10,}$/.test(id)) return '';
  return 'https://drive.google.com/thumbnail?id=' + encodeURIComponent(id) + '&sz=w' + width;
}

function resend_(p, cfg) {
  const email = clean_(p.email, 120).toLowerCase();
  const generic = { ok: true, message: 'If that email is registered, a new private link is on its way. Check your inbox and spam folder.' };
  if (!email) return generic;
  const cache = CacheService.getScriptCache(), key = 'resend:' + email;
  if (cache.get(key)) return generic;
  cache.put(key, '1', 600);
  const sh = sheet_(TAB.reg), H = headers_(sh), all = sh.getDataRange().getValues();
  for (let i = 1; i < all.length; i++) {
    if (String(all[i][H.col.Email] || '').toLowerCase() === email) {
      try { sendLink_(rowAt_(sh, H, i + 1), cfg, true); } catch (err) { console.warn('email failed', err); }
      break;
    }
  }
  return generic;
}

/* ---------------- committee side ---------------- */

/** Runs when a committee member edits the sheet: stamps confirmations and refreshes balances. */
function onEdit(e) {
  try {
    const sh = e.range.getSheet(), name = sh.getName();
    if (name === TAB.pay) {
      const H = headers_(sh), statusCol = H.col.Status + 1;
      if (e.range.getColumn() <= statusCol && e.range.getLastColumn() >= statusCol) {
        for (let r = e.range.getRow(); r <= e.range.getLastRow(); r++) {
          if (r < 2) continue;
          const st = sh.getRange(r, statusCol).getValue();
          const onCell = sh.getRange(r, H.col['Confirmed on'] + 1), byCell = sh.getRange(r, H.col['Confirmed by'] + 1);
          if (st === 'Confirmed' || st === 'Not received') {
            if (!onCell.getValue()) onCell.setValue(new Date());
            if (!byCell.getValue()) { const who = Session.getActiveUser().getEmail(); if (who) byCell.setValue(who); }
          }
        }
      }
      fillPayments_(sh, Math.max(2, e.range.getRow()), e.range.getLastRow());
      recompute_();
    } else if (name === TAB.cfg || name === TAB.reg) {
      if (name === TAB.cfg) sheetAudit_(e, sh, name);
      recompute_();
    } else if (name === TAB.admins || name === TAB.defaults) {
      sheetAudit_(e, sh, name);
    } else if ([TAB.exp, TAB.xfer, TAB.budget, TAB.holders].indexOf(name) >= 0) {
      moneySummary_();
    } else if (name === TAB.updates) {
      fillFromTemplate_(sh, Math.max(2, e.range.getRow()), e.range.getLastRow());
    }
  } catch (err) { console.warn(err); }
}

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Reunion')
    .addItem('Refresh balances and status', 'recompute_')
    .addItem('Send queued mail now', 'drainMailQueue')
    .addItem('Send me a test email', 'testSendMail')
    .addItem('Send approved updates now', 'sendUpdates')
    .addItem('Send the money report now', 'moneyReportNow')
    .addItem('Draft update with AI', 'draftUpdate')
    .addItem('Email me this draft', 'emailMeDraft')
    .addItem('Sync photo privacy', 'syncPhotoSharing')
    .addItem('Make review links', 'reviewLinks')
    .addItem('Run setup', 'setup')
    .addToUi();
}

/**
 * Installed by setup() as an "on edit" trigger. Runs as the script owner, so it may call Brevo (a simple onEdit
 * cannot). When a committee member sets a Payments Status to Confirmed or Not received, the household gets one
 * receipt email. The Payments column "Receipt sent" records "<Status> · <time> · <route>" and stops repeats:
 * editing the row again sends nothing, moving Confirmed to Not received sends one new email, and setting the
 * Status back to Reported sends nothing. The simple onEdit above still stamps Confirmed on/by.
 */
function onPaymentsEdit(e) {
  try {
    if (!e || !e.range) return;
    const sh = e.range.getSheet();
    if (sh.getName() !== TAB.pay) return;
    const H = headers_(sh);
    if (H.col.Status === undefined) return;
    const hits = c => e.range.getColumn() <= c && e.range.getLastColumn() >= c;
    if (!hits(H.col.Status + 1)) return;
    const first = Math.max(2, e.range.getRow()), last = e.range.getLastRow();
    if (last < first) return;
    const res = locked_(() => { paymentReceipts_(sh, first, last); return { ok: true }; });
    if (!res.ok) console.warn('Payment receipts: the sheet was busy; set the Status again to retry.');
  } catch (err) { console.warn('Payment receipts: ' + (err && err.message)); }
}

/** Sends the receipt for each Payments row in [first, last] whose Status changed. Runs inside the script lock. */
function paymentReceipts_(sh, first, last) {
  const cfg = config_();
  try { recompute_(); } catch (err) { console.warn('recompute failed', err); }   // so the receipt shows fresh totals
  ensureTab_(TAB.pay, ['Payment ID', 'Receipt sent']);
  const H = headers_(sh), regs = rows_(TAB.reg);
  for (let r = first; r <= last; r++) {
    const pay = rowAt_(sh, H, r), st = String(pay.Status || '');
    if (st !== 'Confirmed' && st !== 'Not received') continue;
    if (String(pay['Receipt sent'] || '').indexOf(st) === 0) continue;
    let reg = regs.find(x => x['Household ID'] && x['Household ID'] === pay['Household ID']);
    if (!reg) {   // the ID was typed by hand in another shape: fix the cell, count the payment, then send the receipt with fresh totals
      const loose = regByLooseId_(pay['Household ID'], regs);
      if (loose) {
        pay['Household ID'] = loose['Household ID'];
        sh.getRange(r, H.col['Household ID'] + 1).setValue(loose['Household ID']);
        try { recompute_(); } catch (err) { console.warn('recompute failed', err); }
        reg = rows_(TAB.reg).find(x => x['Household ID'] === loose['Household ID']) || loose;
      }
    }
    if (!reg || !reg.Email) { console.warn('Payment receipts: no registration with an email for row ' + r); continue; }
    // A row the committee typed by hand has no Payment ID. Give it one (same shape as report_) and store it first,
    // so the receipt key 'receipt:<Payment ID>:<Status>' is unique to this row instead of shared by every blank one.
    if (!str_(pay['Payment ID']).trim()) { pay['Payment ID'] = 'P-' + Utilities.getUuid().slice(0, 8).toUpperCase(); sh.getRange(r, H.col['Payment ID'] + 1).setValue(pay['Payment ID']); }
    const res = sendMail_(receiptEmail_(reg, pay, cfg), cfg);
    if (res.ok) sh.getRange(r, H.col['Receipt sent'] + 1).setValue(st + ' · ' + new Date().toISOString() + ' · ' + res.via);
    else console.warn('Payment receipts: row ' + r + ' not sent: ' + res.error);
  }
}

/**
 * Installed by setup() as an "on edit" trigger (simple onEdit cannot touch Drive).
 * Unticking Visible on the Entries tab makes that photo private in Drive; ticking it again re-opens the link.
 */
function onEntriesEdit(e) {
  try {
    if (!e || !e.range) return;
    const sh = e.range.getSheet();
    if (sh.getName() !== TAB.ent) return;
    const H = headers_(sh);
    if (H.col.Visible === undefined || H.col['Photo ID'] === undefined) return;
    const vc = H.col.Visible + 1, pc = H.col['Photo ID'] + 1;
    const hits = c => e.range.getColumn() <= c && e.range.getLastColumn() >= c;
    if (!hits(vc) && !hits(pc)) return;
    const folder = existingPhotoFolder_(config_());
    if (!folder) return;
    const first = Math.max(2, e.range.getRow()), last = e.range.getLastRow();
    if (last < first) return;
    const vals = sh.getRange(first, 1, last - first + 1, H.names.length).getValues();
    vals.forEach(r => { const id = String(r[pc - 1] || '').trim(); if (id) setPhotoSharing_(id, yes_(r[vc - 1]), folder); });
  } catch (err) { console.warn('Photo privacy sync: ' + (err && err.message)); }
}

/**
 * Menu: Reunion → Sync photo privacy. Visible photos can be opened by link (the gallery needs that);
 * hidden photos are private; the photo folder itself is never shared, so its contents cannot be listed.
 * Only files inside the photo folder are touched.
 */
function syncPhotoSharing() {
  const folder = existingPhotoFolder_(config_());
  if (!folder) { console.log('No photo folder yet. Run setup first.'); return; }
  lockFolder_(folder);
  let open = 0, closed = 0, skipped = 0;
  rows_(TAB.ent).forEach(r => {
    const id = String(r['Photo ID'] || '').trim();
    if (!id) return;
    const visible = yes_(r.Visible);
    if (setPhotoSharing_(id, visible, folder)) { if (visible) open++; else closed++; } else skipped++;
  });
  console.log('Photo privacy synced. Viewable by link: ' + open + '. Private (hidden): ' + closed + '. Skipped (not in the photo folder or missing): ' + skipped + '.');
}

function setPhotoSharing_(id, visible, folder) {
  try {
    const file = DriveApp.getFileById(id);
    let inFolder = false;
    const parents = file.getParents();
    while (parents.hasNext()) if (parents.next().getId() === folder.getId()) { inFolder = true; break; }
    if (!inFolder) return false;   // never change sharing on a file that is not a reunion upload
    const access = file.getSharingAccess();
    if (visible && access !== DriveApp.Access.ANYONE_WITH_LINK) file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    if (!visible && access !== DriveApp.Access.PRIVATE) file.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE);
    return true;
  } catch (err) { return false; }
}

/** The photo folder must never be shared by link or publicly: that would let anyone list every upload. */
function lockFolder_(folder) {
  const access = folder.getSharingAccess();
  if (access !== DriveApp.Access.PRIVATE) {
    folder.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE);
    console.warn('The photo folder was shared (' + access + '). It is private again; people you added by name keep their access.');
  }
}

/** Creates the trigger for handler fn unless one exists. build receives a TriggerBuilder and returns it configured. */
function ensureTrigger_(fn, build) {
  const have = ScriptApp.getProjectTriggers().some(t => t.getHandlerFunction() === fn);
  if (!have) build(ScriptApp.newTrigger(fn)).create();
}

/** Installable triggers: photo privacy and payment receipts on edit, the mail queue every hour, approved updates daily at 9, the money report Mondays at 8. Safe to run again. */
function installTriggers_() {
  const ss = SpreadsheetApp.getActive();
  ensureTrigger_('onEntriesEdit', b => b.forSpreadsheet(ss).onEdit());
  ensureTrigger_('onPaymentsEdit', b => b.forSpreadsheet(ss).onEdit());
  ensureTrigger_('drainMailQueue', b => b.timeBased().everyHours(1));
  ensureTrigger_('sendUpdates', b => b.timeBased().everyDays(1).atHour(9));
  ensureTrigger_('moneyReport', b => b.timeBased().onWeekDay(ScriptApp.WeekDay.MONDAY).atHour(8));
}

/** Creates the tab with these headers if it is missing; otherwise appends any header not yet present (never reorders). */
function ensureTab_(name, headers) {
  const ss = SpreadsheetApp.getActive();
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, headers.length).setValues([headers]);
    sh.setFrozenRows(1);
    return sh;
  }
  const lastCol = sh.getLastColumn();
  const have = lastCol ? sh.getRange(1, 1, 1, lastCol).getValues()[0].map(String) : [];
  const missing = headers.filter(h => have.indexOf(h) < 0);
  if (missing.length) sh.getRange(1, have.length + 1, 1, missing.length).setValues([missing]);
  return sh;
}

/** Appends a Config row for every key in CONFIG_DEFAULTS that the tab does not have yet. */
function ensureConfigKeys_() {
  const sh = sheet_(TAB.cfg), have = sh.getDataRange().getValues().slice(1).map(r => String(r[0]).trim());
  Object.keys(CONFIG_DEFAULTS).forEach(k => { if (have.indexOf(k) < 0) sh.appendRow([k, CONFIG_DEFAULTS[k], CONFIG_NOTES[k] || '']); });
}

/** Recalculates Due, Confirmed, Awaiting, Balance and Status for every household, then rewrites the Money tab. */
function recompute_() {
  balances_();
  // The Money tab is a convenience: a problem there must never fail a registration or a payment report.
  try { moneySummary_(); } catch (err) { console.warn('Money summary failed: ' + (err && err.message)); }
}

function balances_() {
  const cfg = config_(), sh = sheet_(TAB.reg), H = headers_(sh), last = sh.getLastRow();
  if (last < 2) return;
  const totals = {};
  rows_(TAB.pay).forEach(p => {
    const id = p['Household ID']; if (!id) return;
    totals[id] = totals[id] || { c: 0, a: 0 };
    if (p.Status === 'Confirmed') totals[id].c += Number(p.Amount) || 0;
    else if (p.Status === 'Reported' || !p.Status) totals[id].a += Number(p.Amount) || 0;
  });
  const fees = feesOf_(cfg), feeSet = !!fees;
  const ids = sh.getRange(2, H.col['Household ID'] + 1, last - 1, 1).getValues();
  const atts = sh.getRange(2, H.col.Attendees + 1, last - 1, 1).getValues();
  const outRows = ids.map((idRow, i) => {
    const id = idRow[0]; if (!id) return ['', '', '', '', ''];
    const t = totals[id] || { c: 0, a: 0 };
    const due = feeSet ? dueFor_(parseAttendees_(atts[i][0]), fees) : '';
    const bal = feeSet ? Math.max(0, due - t.c) : '';
    let st;
    if (feeSet && due > 0 && t.c >= due) st = 'Paid in full';
    else if (t.a > 0) st = 'Payment reported, awaiting confirmation';
    else if (t.c > 0) st = 'Partially paid';
    else if (!feeSet) st = 'Registered, fee to be announced';
    else st = 'Registered, payment pending';
    return [due, t.c, t.a, bal, st];
  });
  sh.getRange(2, H.col.Due + 1, outRows.length, 5).setValues(outRows);
}

/**
 * Run from the editor (safe to run again): creates the MailQueue and Updates tabs, the money tabs (Holders, Expenses,
 * Transfers, Budget, Money) with their dropdowns, and the mail Config rows, adds the "Receipt sent" and "Received by"
 * columns to Payments and "Mail opt-out" to Registrations, creates the private photo folder if needed and
 * keeps it private, installs the triggers, syncs photo sharing with the Visible boxes, and asks Google for permissions.
 */
/* Bump SETUP_VERSION whenever setup() learns something new (a tab, a column, a Config key, a trigger). A deployed Code.gs
   whose version the Script Properties have not seen runs setup() by itself, once, on the first back office visit or the
   next hourly mail run (ensureSetup_), so nobody has to remember "Run setup" after pasting or after an automatic deploy. */
const SETUP_VERSION = '2026-12-07c';

/** Runs setup() once per SETUP_VERSION. Returns true when it ran. A failure is logged and retried after 10 minutes. */
function ensureSetup_() {
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty('setupVersion') === SETUP_VERSION) return false;
  const cache = CacheService.getScriptCache();
  if (cache.get('setupfail')) return false;
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return false;
  try {
    if (props.getProperty('setupVersion') === SETUP_VERSION) return false;
    setup();
    console.log('Setup ran by itself for version ' + SETUP_VERSION + '.');
    return true;
  } catch (err) {
    cache.put('setupfail', '1', 600);
    console.error('Automatic setup failed (run setup from the editor to see why): ' + (err && err.message));
    return false;
  } finally { lock.releaseLock(); }
}

function setup() {
  ensureTab_(TAB.mail, MAIL_HEADERS);
  sheet_(TAB.pay);                              // a clear "Missing tab" error beats creating a one-column Payments tab
  ensureTab_(TAB.pay, ['Receipt sent', PAY_RECEIVED_BY]);
  sheet_(TAB.reg);
  ensureTab_(TAB.reg, [REG_OPTOUT]);            // appends the column; existing columns keep their places
  updatesSheet_();
  ensureTab_(TAB.contacts, CONTACT_HEADERS);
  templatesTab_();
  sendOnColumn_();
  moneyTabs_();
  ensureTab_(TAB.reviews, REVIEW_HEADERS);
  adminTabs_();
  ensureConfigKeys_();
  defaultsTab_();                               // after Config and Templates exist: an empty Defaults tab is filled from them
  versionsTab_();                               // and an empty Versions tab gets its first saved version
  const cfg = config_();
  const folder = photoFolder_(cfg);
  lockFolder_(folder);
  installTriggers_();
  syncPhotoSharing();
  recompute_();
  PropertiesService.getScriptProperties().setProperty('setupVersion', SETUP_VERSION);
  let hasKey = false, hasClaude = false;
  try { hasKey = !!PropertiesService.getScriptProperties().getProperty('BREVO_API_KEY'); } catch (err) {}
  try { hasClaude = !!PropertiesService.getScriptProperties().getProperty('ANTHROPIC_API_KEY'); } catch (err) {}
  console.log('Setup complete. Photo folder: ' + folder.getUrl() + '. Photo uploads are ' + (yes_(cfg.photosEnabled) ? 'ON' : 'OFF') + ' (Config tab: photosEnabled).');
  console.log('Updates tab is ready (tick Approved to send at 9 am, or use the Reunion menu). ' +
    (hasClaude ? 'ANTHROPIC_API_KEY is set, so "Draft update with AI" works.' : 'ANTHROPIC_API_KEY is not set (Project Settings → Script Properties), so "Draft update with AI" will ask for it; sending works without it.'));
  console.log('Mail: from ' + cfg.mailFromName + ' <' + cfg.mailFrom + '>, reply-to ' + (cfg.mailReplyTo || cfg.email || '(none)') + '. ' +
    (hasKey ? 'BREVO_API_KEY is set, so Brevo is tried first.' : 'BREVO_API_KEY is not set (Project Settings → Script Properties), so only MailApp is used.') +
    ' MailApp sends left today: ' + MailApp.getRemainingDailyQuota() + '.');
  console.log('Money: fill in the Holders tab (who receives money, and by which methods) and Config treasurerEmail (the Monday money report' +
    (String(cfg.treasurerEmail || '').trim() ? ' goes to ' + cfg.treasurerEmail : ' is off until it is set') + ').');
}

/* ---------------- reviews ----------------
   The review page (review/ on the site) lets a committee member try the homepage order, the email wording and the words
   on the registration pages on any phone or computer, and saves as they go. One Reviews row per reviewer
   (REVIEW_HEADERS). The committee types a Name; the menu "Make review links" (reviewLinks) fills a blank Key with the
   reviewer's first name (reviewKey_, such as vincent, or vincent-2 when that name is taken) and Link with
   siteUrl/review/#<Key>. Older 32-hex keys and #k= links still work. A name key is easy to guess, by the committee's
   choice: anyone who tries it can open that review. The key is in the part of the link after #, which browsers never send
   to a server, and the page sends it only in the POST body. A wrong or blank key gets the same answer as an unknown one.
   Clearing or changing a Key retires that link. The page writes Saved, the readable columns (REVIEW_PARTS) and Data (the
   page state as JSON, read back when the reviewer opens the page again). Nothing here sends mail. */
const REVIEW_HEADERS = ['Name', 'Key', 'Link', 'Saved', 'Homepage order', 'Email wording', 'Registration pages', 'Data', 'Notes'];
/* The parts of a review (one per editing page) and the column that holds each part's readable copy. A tab made before
   the registration pages has no Registration pages column: the first save of that part adds it at the end. */
const REVIEW_PARTS = { order: 'Homepage order', wording: 'Email wording', register: 'Registration pages' };
const REVIEW_TEXT_MAX = 45000;      // a Sheets cell holds 50,000 characters
const REVIEW_BAD = { ok: false, error: 'review', message: 'This review link is not working. Please ask the committee for a new one.' };

/** action review (load) or reviewPart (save, run inside locked_): p.key, and for a save p.part (a REVIEW_PARTS key), p.value
    (that page's state), p.rev (the rev of that part the page last saw) and p.text (the readable copy). Only that part and
    its column are written, and only when p.rev is still current; otherwise error 'conflict' returns the saved data and the
    page merges its changes into it and tries again. Data holds { order, wording, register, rev: { order, wording, register } }.
    The load answers v: 3, the first version that saves the registration pages; review.js holds that page until it sees it. */
function review_(p, cfg, save) {
  const key = String(p.key || '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{1,63}$/.test(key)) return REVIEW_BAD;
  const sh = SpreadsheetApp.getActive().getSheetByName(TAB.reviews);
  if (!sh || sh.getLastRow() < 2) return REVIEW_BAD;
  let H = headers_(sh);
  if (H.col.Key === undefined) return REVIEW_BAD;
  const keys = sh.getRange(2, H.col.Key + 1, sh.getLastRow() - 1, 1).getValues();
  let index = -1;
  for (let i = 0; i < keys.length; i++) if (str_(keys[i][0]).trim().toLowerCase() === key) { index = i + 2; break; }
  if (index < 0) return REVIEW_BAD;
  const row = rowAt_(sh, H, index);
  if (!save) {
    let data = null;
    try { data = str_(row.Data) ? JSON.parse(str_(row.Data)) : null; } catch (err) { data = null; }
    return { ok: true, v: 3, name: str_(row.Name), saved: row.Saved instanceof Date ? row.Saved.toISOString() : '', data: data };
  }
  const part = Object.prototype.hasOwnProperty.call(REVIEW_PARTS, p.part) ? p.part : '';
  if (!part || typeof p.value !== 'string') return { ok: false, error: 'bad_request' };
  let cur = {};
  if (str_(row.Data)) {
    try { cur = JSON.parse(str_(row.Data)); } catch (err) { cur = null; }
    // Never write over saved work that cannot be read: the committee can look at the cell.
    if (!cur || typeof cur !== 'object') return { ok: false, error: 'data', message: 'Not saved: please tell the committee the saved review needs a look. Your changes are kept on this device.' };
  }
  const rev = cur.rev && typeof cur.rev === 'object' ? cur.rev : {};
  if (Number(p.rev) !== (Number(rev[part]) || 0)) return { ok: false, error: 'conflict', data: cur };
  rev[part] = (Number(rev[part]) || 0) + 1;
  cur[part] = p.value; cur.rev = rev;
  const json = JSON.stringify(cur);
  if (json.length > REVIEW_TEXT_MAX) return { ok: false, error: 'big', message: 'That is more than this page can save. Please shorten some of your changes.' };
  const set = { Saved: new Date(), Data: json };
  if (p.text != null) {
    if (H.col[REVIEW_PARTS[part]] === undefined) { ensureTab_(TAB.reviews, REVIEW_HEADERS); H = headers_(sh); }
    set[REVIEW_PARTS[part]] = clean_(p.text, REVIEW_TEXT_MAX);
  }
  Object.keys(set).forEach(h => { if (H.col[h] !== undefined) sh.getRange(index, H.col[h] + 1).setValue(set[h]); });
  return { ok: true, saved: set.Saved.toISOString(), rev: rev[part] };
}

/** "Vincent Lewis" -> "vincent", or "vincent-2" (then -3...) when a Key in taken (lowercase keys already used) has it. */
function reviewKey_(name, taken) {
  let first = (String(name || '').toLowerCase().split(/[^a-z0-9]+/).filter(String)[0] || 'review').slice(0, 20);
  if (first.length < 2) first = 'review-' + first;
  let key = first, n = 1;
  while ((taken || []).indexOf(key) >= 0) key = first + '-' + (++n);
  return key;
}

/** Menu "Make review links": creates the Reviews tab if needed, and gives every row with a Name and no Key a key and a link. */
function reviewLinks() {
  const sh = ensureTab_(TAB.reviews, REVIEW_HEADERS), H = headers_(sh), last = sh.getLastRow();
  const base = siteBase_(config_()).replace(/\/+$/, '');
  let made = 0;
  const taken = last < 2 ? [] : sh.getRange(2, H.col.Key + 1, last - 1, 1).getValues().map(v => str_(v[0]).trim().toLowerCase()).filter(String);
  for (let r = 2; r <= last; r++) {
    const row = rowAt_(sh, H, r);
    if (!str_(row.Name).trim() || str_(row.Key).trim()) continue;
    const key = reviewKey_(row.Name, taken);
    taken.push(key);
    sh.getRange(r, H.col.Key + 1).setValue(key);
    sh.getRange(r, H.col.Link + 1).setValue(base + '/review/#' + key);
    made++;
  }
  alert_('Review links: ' + made + ' new. Type a name in the Reviews tab, then run this again for each new reviewer.');
}

/* ---------------- templates ----------------
   The Templates tab (TEMPLATE_HEADERS) and the merge fields in MERGE_FIELDS. Used by committee updates (the Template
   column on Updates), by "Email me this draft", and by the two reserved rows that word parts of the registration email. */

/** Creates the Templates tab with its starter rows when missing or empty, adds the welcome row to a tab that has none named
    TPL_WELCOME, and adds the Template column to Updates with a dropdown. */
function templatesTab_() {
  const sh = ensureTab_(TAB.tpl, TEMPLATE_HEADERS);
  if (sh.getLastRow() < 2) sh.getRange(2, 1, TEMPLATE_SEED.length, TEMPLATE_HEADERS.length).setValues(TEMPLATE_SEED);
  else if (!templateRow_(TPL_WELCOME, rows_(TAB.tpl))) {   // Sheets set up before the welcome existed get it once; a renamed copy stops this
    const H = headers_(sh); sh.appendRow(H.names.map(n => WELCOME_SEED[TEMPLATE_HEADERS.indexOf(n)] !== undefined ? WELCOME_SEED[TEMPLATE_HEADERS.indexOf(n)] : ''));
  }
  const upd = ensureTab_(TAB.updates, ['Template']);
  dropdown_(upd, 'Template', colRange_(sh, 'Name'));
}

/** The Templates row with this name (case and spaces ignored), or null. */
function templateRow_(name, tpls) {
  const k = nameKey_(name);
  return k ? tpls.find(t => nameKey_(t.Name) === k) || null : null;
}

/** A copy of an Updates row with a blank Subject or Draft taken from its Template. missingTemplate = a name with no such row. */
function withTemplate_(upd, tpls) {
  const out = Object.assign({}, upd), name = str_(upd.Template).trim();
  if (!name) return out;
  const t = templateRow_(name, tpls);
  if (!t) { out.missingTemplate = true; return out; }
  if (!str_(out.Subject).trim()) out.Subject = str_(t.Subject);
  if (!str_(out.Draft).trim()) out.Draft = str_(t.Body);
  return out;
}

/**
 * Simple onEdit for Updates rows first..last: a row whose Template names a template gets that template's Subject and Body in
 * its blank Subject and Draft cells, so the committee sees the words and can change them before ticking Approved. Cells that
 * already hold text are never overwritten. Rows already sent are left alone.
 */
function fillFromTemplate_(sh, first, last) {
  if (last < first) return;
  const H = headers_(sh);
  if (H.col.Template === undefined) return;
  let tpls = null;
  for (let r = first; r <= last; r++) {
    const row = rowAt_(sh, H, r);
    if (!str_(row.Template).trim() || str_(row['Sent at']).trim()) continue;
    tpls = tpls || rowsIf_(TAB.tpl);
    const t = templateRow_(row.Template, tpls);
    if (!t) continue;
    if (H.col.Subject !== undefined && !str_(row.Subject).trim() && str_(t.Subject).trim()) sh.getRange(r, H.col.Subject + 1).setValue(str_(t.Subject));
    if (H.col.Draft !== undefined && !str_(row.Draft).trim() && str_(t.Body).trim()) sh.getRange(r, H.col.Draft + 1).setValue(str_(t.Body));
  }
}

/** The {{...}} names in these texts that MERGE_FIELDS does not know, each once, as typed. */
function unknownFields_() {
  const bad = [];
  Array.prototype.slice.call(arguments).forEach(t => {
    String(t == null ? '' : t).replace(MERGE_RE, (m, k) => { if (!MERGE_FIELDS[nameKey_(k)] && bad.indexOf(m) < 0) bad.push(m); return m; });
  });
  return bad;
}
function unknownText_(bad) {
  return 'Unknown field' + (bad.length > 1 ? 's ' : ' ') + bad.join(', ') + '. Fields that work: ' + Object.keys(MERGE_FIELDS).map(k => '{{' + k + '}}').join(', ');
}

/** The household-only {{...}} fields (HOUSEHOLD_FIELDS) used in these texts, each once, as typed. */
function householdFields_() {
  const used = [];
  Array.prototype.slice.call(arguments).forEach(t => {
    String(t == null ? '' : t).replace(MERGE_RE, (m, k) => { if (HOUSEHOLD_FIELDS.indexOf(nameKey_(k)) >= 0 && used.indexOf(m) < 0) used.push(m); return m; });
  });
  return used;
}

/** The link relatives tap to open the family pages and register: siteUrl?c=<family code>. The website alone when either is blank. */
function familyLink_(cfg) {
  const base = siteBase_(cfg), code = String(cfg.familyCode || '').trim();
  return base && code ? base + '?c=' + encodeURIComponent(code) : base;
}

/** Plain text with every known field filled in for this household; unknown ones are left as typed. */
function mergeText_(text, row, cfg) {
  return String(text == null ? '' : text).replace(MERGE_RE, (m, k) => { const f = MERGE_FIELDS[nameKey_(k)]; return f ? String(f(row, cfg)) : m; });
}

/** The same for HTML that is already escaped: values are escaped, and the link fields become links. A field written inside a
    tag, such as <a href="{{family link}}"> in an HTML template, gets the bare escaped value so the committee's own button works. */
function mergeHtml_(html, row, cfg) {
  return String(html == null ? '' : html).replace(MERGE_RE, (m, k, at, all) => {
    const key = nameKey_(k), f = MERGE_FIELDS[key];
    if (!f) return m;
    const v = String(f(row, cfg)), inTag = all.lastIndexOf('<', at) > all.lastIndexOf('>', at);
    return MERGE_LINKS.indexOf(key) >= 0 && v && !inTag ? '<a href="' + htmlEsc_(v) + '">' + htmlEsc_(v) + '</a>' : htmlEsc_(v);
  });
}

/** "April 30, 2027" from a Date or a yyyy-mm-dd cell; '' when blank or not a date. */
function longDate_(v) {
  const s = iso_(v), m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return str_(v).trim();
  const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  return months[Number(m[2]) - 1] + ' ' + Number(m[3]) + ', ' + m[1];
}

/** "Fri, Jul 2" from a Date or a yyyy-mm-dd cell; the text as typed when it is not a date. */
function shortDay_(v) {
  const s = iso_(v), m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return str_(v).trim();
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12));
  return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getUTCDay()] + ', ' +
    ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m[2]) - 1] + ' ' + Number(m[3]);
}

/** A made-up household for previews and tests: two adults and a child, with amounts from the Config fees when they are set. */
function sampleRow_(cfg, email) {
  const att = 'Cousin Lewis · 23+\nPartner Lewis · 23+\nLittle Lewis · 4–15 · 8', d = dueFor_(parseAttendees_(att), feesOf_(cfg)), due = d === null ? '' : d;
  return {
    'Household ID': 'H-SAMPLE1', First: 'Cousin', Preferred: '', Last: 'Lewis', Email: email || '', Adults: 2, Children: 1,
    Attendees: att, Days: 'Fri Jul 2, Sat Jul 3, Sun Jul 4',
    Arrive: '2027-07-02', Depart: '2027-07-05', Lodging: 'Reunion hotel (Home2 Suites)', Due: due, Confirmed: 0, Balance: due
  };
}

/** The opening line of the registration email (escaped HTML): the TPL_REG_THANKS template, or the built-in line. */
function regThanks_(row, cfg) {
  const t = templateRow_(TPL_REG_THANKS, rowsIf_(TAB.tpl)), body = t ? str_(t.Body).trim() : '';
  if (!body || unknownFields_(body).length) { if (body) console.warn('Template "' + TPL_REG_THANKS + '": ' + unknownText_(unknownFields_(body)) + '; using the built-in line.'); return htmlEsc_(REG_THANKS_DEFAULT); }
  return mergeHtml_(htmlEsc_(body).replace(/\s*\n\s*/g, ' '), row, cfg);
}

/** Extra "What happens next" lines (escaped HTML): one per line of the TPL_REG_NEXT template, or the built-in line. */
function regNext_(row, cfg) {
  const t = templateRow_(TPL_REG_NEXT, rowsIf_(TAB.tpl));
  if (!t) return [htmlEsc_(REG_NEXT_DEFAULT)];   // the row was deleted: keep the built-in line; a blank Body means "no extra lines"
  const body = str_(t.Body), bad = unknownFields_(body);
  if (bad.length) { console.warn('Template "' + TPL_REG_NEXT + '": ' + unknownText_(bad) + '; using the built-in line.'); return [htmlEsc_(REG_NEXT_DEFAULT)]; }
  return body.split('\n').map(l => l.replace(/^\s*[-*•]\s*/, '').trim()).filter(String).map(l => mergeHtml_(htmlEsc_(l), row, cfg));
}

/**
 * Menu "Email me this draft". Click any cell in a row of the Updates or Templates tab, then choose the menu item: that email
 * goes to you (the person clicking), filled in for a made-up household (sampleRow_), with "[Draft]" in the subject. Nothing is
 * marked sent. On a registration template row it sends the registration email as a new household would get it.
 */
function emailMeDraft() {
  const cfg = config_(), sh = SpreadsheetApp.getActive().getActiveSheet(), name = sh.getName();
  const me = Session.getActiveUser().getEmail() || Session.getEffectiveUser().getEmail();
  if (name !== TAB.updates && name !== TAB.tpl) return alert_('Click a row on the Updates or Templates tab first, then choose Email me this draft.');
  const r = sh.getActiveRange().getRow();
  if (r < 2) return alert_('Click a row below the headings first.');
  if (!me) return alert_('Google did not say who you are, so there is nowhere to send the draft.');
  const row = rowAt_(sh, headers_(sh), r), sample = sampleRow_(cfg, me);
  let msg;
  if (name === TAB.tpl && /^registration:/i.test(str_(row.Name).trim())) {
    msg = yes_(cfg.siteLive) ? linkEmail_(sample, cfg, newToken_(), false) : receipt0Email_(sample, cfg);
  } else {
    const upd = name === TAB.tpl ? { ID: 'DRAFT', Subject: row.Subject, Draft: row.Body } : withTemplate_(Object.assign({}, row, { ID: 'DRAFT' }), rowsIf_(TAB.tpl));
    if (upd.missingTemplate) return alert_('There is no template named "' + str_(row.Template).trim() + '" on the Templates tab.');
    if (!str_(upd.Draft).trim()) return alert_('This row has no Draft (or Body) yet.');
    const bad = unknownFields_(upd.Subject, upd.Draft);
    if (bad.length) return alert_(unknownText_(bad) + '.');
    msg = updateEmail_(sample, upd, cfg);
  }
  msg.to = me; msg.subject = '[Draft] ' + msg.subject; msg.key = 'draft:' + Utilities.getUuid(); msg.kind = 'test'; msg.householdId = 'DRAFT';
  const res = sendMail_(msg, cfg);
  alert_(res.ok ? 'Sent to ' + me + '. It is filled in for a made-up household (Cousin Lewis, ' + sample['Household ID'] + ').' : 'Not sent: ' + res.error);
  return res;
}

/* ---------------- money ----------------
   The treasurer's tabs: Holders (who holds reunion money), Expenses (money out), Transfers (money handed between
   holders, or deposited), Budget (a target per category). Payments is money in. Everything here is cell edits and
   dropdowns, so it works from the Google Sheets phone app, where the Reunion menu does not show. The Money tab is a
   summary written by moneySummary_ after every edit; moneyReport() emails the same numbers to Config treasurerEmail. */

/** Creates the money tabs if missing, seeds Budget categories into an empty Budget tab, and adds dropdowns where a column has none. */
function moneyTabs_() {
  const holders = ensureTab_(TAB.holders, HOLDER_HEADERS), exp = ensureTab_(TAB.exp, EXPENSE_HEADERS);
  const xfer = ensureTab_(TAB.xfer, TRANSFER_HEADERS), budget = ensureTab_(TAB.budget, BUDGET_HEADERS);
  if (budget.getLastRow() < 2) budget.getRange(2, 1, BUDGET_CATEGORIES.length, 1).setValues(BUDGET_CATEGORIES.map(c => [c]));
  if (!SpreadsheetApp.getActive().getSheetByName(TAB.money)) {
    const m = SpreadsheetApp.getActive().insertSheet(TAB.money);
    try { m.protect().setDescription('Written by the script').setWarningOnly(true); } catch (err) { console.warn('Money tab protection: ' + err.message); }
    try { m.setColumnWidth(1, 320); } catch (err) {}
  }
  const names = colRange_(holders, 'Name'), cats = colRange_(budget, 'Category'), pay = sheet_(TAB.pay);
  dropdown_(pay, 'Status', PAY_STATUSES);
  dropdown_(pay, 'Method', PAY_METHODS);
  dropdown_(pay, PAY_RECEIVED_BY, names);
  dropdown_(exp, 'Category', cats);
  dropdown_(exp, 'Status', EXPENSE_STATUSES);
  dropdown_(exp, 'Paid by', names);
  dropdown_(xfer, 'From', names);
  dropdown_(xfer, 'To', names);
}

/** Rows 2 to the bottom of one column, found by header; null when the header is missing. */
function colRange_(sh, header) {
  const c = headers_(sh).col[header];
  return c === undefined ? null : sh.getRange(2, c + 1, Math.max(1, sh.getMaxRows() - 1), 1);
}

/** Adds a dropdown (a list, or the values of a range) to a column, unless its first data cell already has validation.
    Other values are allowed with a warning, so rows typed before the dropdown existed stay as they are. */
function dropdown_(sh, header, source) {
  const rg = colRange_(sh, header);
  if (!rg || !source || rg.getCell(1, 1).getDataValidation()) return;
  const b = SpreadsheetApp.newDataValidation().setAllowInvalid(true);
  if (Array.isArray(source)) b.requireValueInList(source, true); else b.requireValueInRange(source, true);
  rg.setDataValidation(b.build());
}

/** Rows of a tab as objects, or [] when the tab does not exist yet (setup has not run). */
function rowsIf_(name) {
  return SpreadsheetApp.getActive().getSheetByName(name) ? rows_(name) : [];
}

function nameKey_(s) { return str_(s).trim().replace(/\s+/g, ' ').toLowerCase(); }

/** The one holder whose Methods list names this method (case and spaces ignored), or '' when none or several do. */
function holderFor_(method, holders) {
  const m = nameKey_(method);
  if (!m) return '';
  const hits = holders.filter(h => str_(h.Name).trim() && String(h.Methods || '').split(',').some(x => nameKey_(x) === m));
  return hits.length === 1 ? str_(hits[0].Name).trim() : '';
}

/**
 * Called by onEdit for Payments rows first..last. A row the treasurer typed by hand (cash, a check) gets its
 * Household ID from the Household cell when exactly one registration matches it by email or by name
 * ("Preferred or First" + Last, or First + Last); otherwise the Note says to check it. A blank "Received by" is
 * filled from the Holders methods. Simple trigger: no network, so it also works from the phone app.
 */
function fillPayments_(sh, first, last) {
  if (last < first) return;
  const H = headers_(sh);
  if (H.col['Household ID'] === undefined || H.col.Household === undefined) return;
  let regs = null, holders = null;
  for (let r = first; r <= last; r++) {
    const row = rowAt_(sh, H, r), who = nameKey_(row.Household);
    // The treasurer copied the ID from a Zelle note ("h-1a2b3c4d", no dash, a stray space): write it the way Registrations has it,
    // or the payment would match nobody and count toward nothing.
    if (str_(row['Household ID']).trim()) {
      regs = regs || rowsIf_(TAB.reg);
      if (!regs.some(x => x['Household ID'] && x['Household ID'] === row['Household ID'])) {
        const hit = regByLooseId_(row['Household ID'], regs);
        if (hit) sh.getRange(r, H.col['Household ID'] + 1).setValue(hit['Household ID']);
      }
    }
    if (!str_(row['Household ID']).trim() && who) {
      regs = regs || rowsIf_(TAB.reg);
      const hits = regs.filter(x => str_(x['Household ID']).trim() && (nameKey_(x.Email) === who ||
        nameKey_((x.Preferred || x.First) + ' ' + x.Last) === who || nameKey_(x.First + ' ' + x.Last) === who));
      if (hits.length === 1) sh.getRange(r, H.col['Household ID'] + 1).setValue(hits[0]['Household ID']);
      else if (H.col.Note !== undefined && String(row.Note || '').indexOf(NO_MATCH_NOTE) < 0) {
        sh.getRange(r, H.col.Note + 1).setValue(cell_((str_(row.Note).trim() ? str_(row.Note).trim() + ' · ' : '') + NO_MATCH_NOTE));
      }
    }
    if (H.col[PAY_RECEIVED_BY] !== undefined && !str_(row[PAY_RECEIVED_BY]).trim() && str_(row.Method).trim()) {
      holders = holders || rowsIf_(TAB.holders);
      const h = holderFor_(row.Method, holders);
      if (h) sh.getRange(r, H.col[PAY_RECEIVED_BY] + 1).setValue(h);
    }
  }
}

function cents_(n) { return Math.round((Number(n) || 0) * 100) / 100; }
function dayOf_(v) {
  if (v instanceof Date) return v;
  const s = str_(v).trim().slice(0, 10);
  const d = /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(s + 'T12:00:00') : null;
  return d && !isNaN(d) ? d : null;
}

/**
 * Every number the Money tab and the money report show, from the tabs as they stand. Payments count by Status:
 * Confirmed is money in hand; Reported (or blank) is waiting for the treasurer; Not received is neither. Expenses
 * count as Paid unless their Status is Planned. A holder's "holds now" = confirmed payments they received +
 * transfers in - transfers out - expenses they paid; below zero, the reunion owes them that much (a Transfer to
 * them settles it). Cash on hand = confirmed in - paid out, which is also the sum of "holds now".
 */
function moneyData_(cfg, now) {
  now = now || new Date();
  const amt = x => num_(x.Amount) || 0, sum = (a, f) => cents_(a.reduce((s, x) => s + f(x), 0)), st = x => str_(x.Status).trim();
  const regs = rowsIf_(TAB.reg).filter(r => str_(r['Household ID']).trim());
  const pays = rowsIf_(TAB.pay).filter(p => num_(p.Amount) !== null);
  const exps = rowsIf_(TAB.exp).filter(x => num_(x.Amount) !== null);
  const xfers = rowsIf_(TAB.xfer).filter(x => num_(x.Amount) !== null);
  const confirmed = pays.filter(p => st(p) === 'Confirmed'), waiting = pays.filter(p => st(p) === 'Reported' || !st(p));
  const missing = pays.filter(p => st(p) === 'Not received');
  const paid = exps.filter(x => !/^planned$/i.test(st(x))), planned = exps.filter(x => /^planned$/i.test(st(x)));
  const fees = !!feesOf_(cfg);
  const full = regs.filter(r => str_(r.Status) === 'Paid in full').length;
  const partly = regs.filter(r => (num_(r.Confirmed) || 0) > 0 && str_(r.Status) !== 'Paid in full').length;
  const moneyIn = {
    households: regs.length, paidInFull: full, partly: partly, nothing: regs.length - full - partly,
    expected: fees ? sum(regs, r => num_(r.Due) || 0) : null, owed: fees ? sum(regs, r => num_(r.Balance) || 0) : null,
    confirmed: sum(confirmed, amt), confirmedCount: confirmed.length,
    waiting: sum(waiting, amt), waitingCount: waiting.length, missing: sum(missing, amt), missingCount: missing.length
  };

  const cats = [], byCat = {};
  const cat = name => {
    const k = nameKey_(name);
    if (!byCat[k]) { byCat[k] = { name: k ? str_(name).trim() : 'No category', budget: null, paid: 0, planned: 0, listed: false }; cats.push(byCat[k]); }
    return byCat[k];
  };
  rowsIf_(TAB.budget).filter(b => str_(b.Category).trim()).forEach(b => {
    const c = cat(b.Category); c.listed = true;
    if (num_(b.Budget) !== null) c.budget = cents_((c.budget || 0) + num_(b.Budget));
  });
  paid.forEach(x => { const c = cat(x.Category); c.paid = cents_(c.paid + amt(x)); });
  planned.forEach(x => { const c = cat(x.Category); c.planned = cents_(c.planned + amt(x)); });
  cats.forEach(c => { c.left = c.budget === null ? null : cents_(c.budget - c.paid - c.planned); });
  const budgets = cats.filter(c => c.budget !== null);
  const moneyOut = {
    categories: cats.filter(c => c.listed || c.paid || c.planned),
    budget: budgets.length ? sum(budgets, c => c.budget) : null, paid: sum(paid, amt), planned: sum(planned, amt)
  };
  moneyOut.left = moneyOut.budget === null ? null : cents_(moneyOut.budget - moneyOut.paid - moneyOut.planned);

  const people = [], byName = {};
  const person = name => {
    const k = nameKey_(name);
    if (!byName[k]) { byName[k] = { name: k ? str_(name).trim() : 'Not filled in', blank: !k, listed: false, received: 0, xin: 0, xout: 0, spent: 0 }; people.push(byName[k]); }
    return byName[k];
  };
  rowsIf_(TAB.holders).filter(h => str_(h.Name).trim()).forEach(h => { person(h.Name).listed = true; });
  confirmed.forEach(p => { const x = person(p[PAY_RECEIVED_BY]); x.received = cents_(x.received + amt(p)); });
  paid.forEach(e => { const x = person(e['Paid by']); x.spent = cents_(x.spent + amt(e)); });
  xfers.forEach(t => { const a = person(t.From), b = person(t.To); a.xout = cents_(a.xout + amt(t)); b.xin = cents_(b.xin + amt(t)); });
  people.forEach(x => { x.holds = cents_(x.received + x.xin - x.xout - x.spent); });
  const holders = people.filter(x => !x.blank).concat(people.filter(x => x.blank && (x.received || x.xin || x.xout || x.spent)));

  const stale = waiting.filter(p => {
    const d = dayOf_(p.Reported) || dayOf_(p['Date sent']);
    return d && (now - d) >= MONEY_STALE_DAYS * 864e5;
  });
  return {
    moneyIn: moneyIn, moneyOut: moneyOut, holders: holders, cash: cents_(moneyIn.confirmed - moneyOut.paid),
    stale: stale, noReceipt: paid.filter(x => !str_(x.Receipt).trim()), unassigned: people.some(x => x.blank && (x.received || x.xin || x.xout || x.spent))
  };
}

/** "Owed back $40" for a negative holding, else "$120". */
function holds_(n) { return n < 0 ? 'Owed back ' + money_(-n) : money_(n); }
function payWho_(p) { return str_(p.Household).trim() || str_(p['Household ID']).trim() || 'Unknown household'; }

/** Rewrites the Money tab from moneyData_. Does nothing until setup() has created the tab. */
function moneySummary_() {
  const sh = SpreadsheetApp.getActive().getSheetByName(TAB.money);
  if (!sh) return;
  const cfg = config_(), d = moneyData_(cfg), i = d.moneyIn, o = d.moneyOut, W = 6, rows = [], titles = [];
  const add = (r, title) => { if (title) titles.push(rows.length + 1); rows.push(r); };
  add(['Money summary. The script rewrites this tab after every edit. Change Payments, Expenses, Transfers, Budget or Holders instead.']);
  add(['Updated', Utilities.formatDate(new Date(), Session.getScriptTimeZone() || 'America/Los_Angeles', 'yyyy-MM-dd HH:mm')]);
  add([]);
  add(['CASH ON HAND', money_(d.cash)], true);
  add(['Confirmed payments minus paid expenses. It equals the "Holds now" total below.']);
  add([]);
  add(['MONEY IN', 'Dollars', 'Count'], true);
  add(['Expected from registered households', i.expected === null ? 'Fees not set' : money_(i.expected), i.households]);
  add(['Confirmed', money_(i.confirmed), i.confirmedCount]);
  add(['Reported, waiting for confirmation', money_(i.waiting), i.waitingCount]);
  add(['Marked Not received', money_(i.missing), i.missingCount]);
  add(['Still owed by households', i.owed === null ? 'Fees not set' : money_(i.owed), '']);
  add(['Households paid in full', '', i.paidInFull]);
  add(['Households partly paid', '', i.partly]);
  add(['Households with nothing confirmed yet', '', i.nothing]);
  add([]);
  add(['WHO HOLDS WHAT', 'Received', 'Transfers in', 'Transfers out', 'Spent', 'Holds now'], true);
  d.holders.forEach(x => add([x.name + (x.blank ? ' (fill in Received by, Paid by, From or To)' : x.listed ? '' : ' (not on Holders tab)'),
    money_(x.received), money_(x.xin), money_(x.xout), money_(x.spent), holds_(x.holds)]));
  if (!d.holders.length) add(['Nobody yet. Add each person who receives or spends reunion money to the Holders tab.']);
  add(['Total', money_(d.holders.reduce((s, x) => s + x.received, 0)), '', '', money_(d.holders.reduce((s, x) => s + x.spent, 0)), money_(d.cash)]);
  add([]);
  add(['MONEY OUT', 'Budget', 'Paid', 'Planned', 'Left'], true);
  o.categories.forEach(c => add([c.name + (c.listed ? '' : ' (not on Budget tab)'), c.budget === null ? '' : money_(c.budget), money_(c.paid), money_(c.planned), c.left === null ? '' : money_(c.left)]));
  add(['Total', o.budget === null ? '' : money_(o.budget), money_(o.paid), money_(o.planned), o.left === null ? '' : money_(o.left)]);
  add([]);
  add(['NEEDS A LOOK', 'Amount', 'Method', 'Received by', 'Date sent'], true);
  d.stale.forEach(p => add(['Waiting ' + MONEY_STALE_DAYS + '+ days: ' + payWho_(p), money_(p.Amount), str_(p.Method), str_(p[PAY_RECEIVED_BY]), iso_(p['Date sent'])]));
  d.noReceipt.forEach(x => add(['No receipt link: ' + (str_(x.What).trim() || str_(x.Vendor).trim() || 'expense'), money_(x.Amount), '', str_(x['Paid by']), iso_(x.Date)]));
  if (!d.stale.length && !d.noReceipt.length) add(['Nothing. Every payment older than ' + MONEY_STALE_DAYS + ' days is settled and every paid expense has a receipt link.']);
  sh.clear();
  sh.getRange(1, 1, rows.length, W).setValues(rows.map(r => r.concat(Array(W - r.length).fill('')).slice(0, W).map(cell_)));
  titles.forEach(r => sh.getRange(r, 1, 1, W).setFontWeight('bold'));
}

/** Weekly trigger (Mondays at 8): emails the money report to Config treasurerEmail. Once a day at most. */
function moneyReport() { return moneyReport_(false); }
/** Menu "Send the money report now": the same email, sent even if one already went out today. */
function moneyReportNow() { return moneyReport_(true); }

function moneyReport_(now) {
  const cfg = config_(), to = str_(cfg.treasurerEmail).trim();
  if (!to) { alert_('The money report is off: put the treasurer\'s email address in the Config row treasurerEmail.'); return { ok: false, error: 'no treasurerEmail' }; }
  try { recompute_(); } catch (err) { console.warn('recompute failed', err); }
  const msg = moneyEmail_(moneyData_(cfg), cfg, SpreadsheetApp.getActive().getUrl());
  const day = Utilities.formatDate(new Date(), Session.getScriptTimeZone() || 'America/Los_Angeles', 'yyyy-MM-dd');
  msg.to = to; msg.key = 'money:' + day + (now ? ':' + Utilities.getUuid() : '');
  const res = sendMail_(msg, cfg);
  console.log('Money report to ' + to + ': ' + (res.ok ? 'sent via ' + res.via : 'not sent') + (res.error ? ' (' + res.error + ')' : ''));
  if (now) alert_(res.ok ? 'The money report is on its way to ' + to + '.' : 'The money report did not go out: ' + res.error);
  return res;
}

/** The money report: the Money tab in short form. Names households and amounts, so it goes to the treasurer only. */
function moneyEmail_(d, cfg, sheetUrl) {
  const i = d.moneyIn, o = d.moneyOut, e = htmlEsc_, li = a => '<ul>' + a.map(x => '<li>' + x + '</li>').join('') + '</ul>';
  const attention = d.stale.map(p => e('Waiting ' + MONEY_STALE_DAYS + '+ days: ' + payWho_(p) + ', ' + money_(p.Amount) + ' by ' + (str_(p.Method) || 'unknown method') +
      (str_(p[PAY_RECEIVED_BY]).trim() ? ' to ' + str_(p[PAY_RECEIVED_BY]).trim() : '') + (iso_(p['Date sent']) ? ', sent ' + iso_(p['Date sent']) : '')))
    .concat(d.noReceipt.map(x => e('No receipt link: ' + (str_(x.What).trim() || str_(x.Vendor).trim() || 'expense') + ', ' + money_(x.Amount))));
  if (d.unassigned) attention.push('Some money has no name in Received by, Paid by, From or To. It shows as "Not filled in" on the Money tab.');
  const html = mailWrap_(
    '<p>Here is where the reunion money stands.</p>' +
    '<p><b>Cash on hand: ' + e(money_(d.cash)) + '</b><br>Confirmed payments minus paid expenses.</p>' +
    '<p><b>Money in</b></p>' + li([
      'Confirmed: ' + e(money_(i.confirmed)) + ' (' + i.confirmedCount + (Number(i.confirmedCount) === 1 ? ' payment)' : ' payments)'),
      'Waiting for confirmation: ' + e(money_(i.waiting)) + ' (' + i.waitingCount + ')',
      i.owed === null ? 'Still owed: fees not set yet' : 'Still owed by households: ' + e(money_(i.owed)) + ' of ' + e(money_(i.expected)) + ' expected',
      i.households + (Number(i.households) === 1 ? ' household: ' : ' households: ') + i.paidInFull + ' paid in full, ' + i.partly + ' partly paid, ' + i.nothing + ' with nothing confirmed'
    ]) +
    '<p><b>Who holds what</b></p>' + (d.holders.length ? li(d.holders.map(x => e(x.name + ': ' + holds_(x.holds)))) : '<p>Nobody is on the Holders tab yet.</p>') +
    '<p><b>Money out</b></p>' + li([
      'Paid: ' + e(money_(o.paid)), 'Planned: ' + e(money_(o.planned)),
      o.budget === null ? 'No budget amounts set yet' : 'Budget left: ' + e(money_(o.left)) + ' of ' + e(money_(o.budget))
    ]) +
    '<p><b>Needs a look</b></p>' + (attention.length ? li(attention) : '<p>Nothing this week.</p>') +
    (sheetUrl ? '<p>Details are on the Money tab: <a href="' + e(sheetUrl) + '">open the Sheet</a>.</p>' : ''), cfg);
  return { to: '', toName: 'Reunion treasurer', subject: 'Reunion money report: ' + money_(d.cash) + ' on hand', html: html, text: htmlToText_(html), key: '', kind: 'money', householdId: '' };
}

/* ---------------- helpers ---------------- */

function mineData_(row, cfg) {
  const pays = rows_(TAB.pay).filter(p => p['Household ID'] === row['Household ID']).map(p => ({
    amount: Number(p.Amount) || 0, method: String(p.Method || ''), date: iso_(p['Date sent']), ref: String(p.Reference || ''),
    status: String(p.Status || 'Reported'), confirmedOn: iso_(p['Confirmed on'])
  }));
  const att = parseAttendees_(row.Attendees);
  const dayKeys = Object.keys(DAY_LABELS).filter(k => String(row.Days || '').indexOf(DAY_LABELS[k]) >= 0);
  return {
    householdId: row['Household ID'],
    reg: {
      first: str_(row.First), middle: str_(row.Middle), last: str_(row.Last), birthSurname: str_(row['Birth surname']),
      preferred: str_(row.Preferred), email: str_(row.Email), phone: str_(row.Phone), city: str_(row.City), state: str_(row.State),
      branch: str_(row.Branch), parents: str_(row.Parents), grandparent: str_(row.Grandparent), spouse: str_(row.Spouse),
      attendees: att, days: dayKeys, arrive: iso_(row.Arrive), depart: iso_(row.Depart), nights: Number(row.Nights) || 0,
      lodging: str_(row.Lodging), diet: str_(row.Diet), needs: str_(row.Needs), showOnList: yes_(row['Show on list']), travelAck: true
    },
    summary: {
      due: row.Due === '' ? null : Number(row.Due), confirmed: Number(row.Confirmed) || 0, awaiting: Number(row.Awaiting) || 0,
      balance: row.Balance === '' ? null : Number(row.Balance), status: str_(row.Status) || 'Registered'
    },
    payments: pays,
    requests: familyRequests_(row['Household ID'])
  };
}

/** The household's own change requests (Source family), newest first, for My Registration: what they asked, where it stands, the reply. */
function familyRequests_(id) {
  if (!id || !SpreadsheetApp.getActive().getSheetByName(TAB.requests)) return [];
  return rows_(TAB.requests).filter(r => r.ID && str_(r['Household ID']) === str_(id) && str_(r.Source) === 'family').map(r => ({
    created: iso_(r.Created), request: str_(r.Request), status: str_(r.Status) || 'Open', reply: str_(r.Reply), replied: iso_(r.Replied)
  })).reverse().slice(0, 20);
}

/**
 * Emails the household its private link. rotate = true makes a new token first (older links stop working);
 * a token passed in is used as is (register_ has just stored its hash). Returns sendMail_'s result.
 */
function sendLink_(row, cfg, rotate, token) {
  // Before the site is live there is no link to send, so the token is left alone and a plain receipt goes out.
  if (!yes_(cfg.siteLive)) return sendReceipt_(row, cfg);
  if (!token) {
    token = newToken_();
    const sh = sheet_(TAB.reg), H = headers_(sh), all = sh.getDataRange().getValues();
    for (let i = 1; i < all.length; i++) {
      if (all[i][H.col['Household ID']] === row['Household ID']) { sh.getRange(i + 1, H.col['Token hash'] + 1).setValue(hash_(token)); break; }
    }
  }
  return sendMail_(linkEmail_(row, cfg, token, rotate), cfg);
}

/** Until the full site is live, registrants get a plain receipt instead of a private edit link. */
function sendReceipt_(row, cfg) { return sendMail_(receipt0Email_(row, cfg), cfg); }

/** The pre-launch receipt as a sendMail_ message (sendReceipt_ sends it; emailMeDraft previews it). */
function receipt0Email_(row, cfg) {
  const name = row.Preferred || row.First || 'cousin';
  const html = mailWrap_(
    '<p>Hi ' + htmlEsc_(name) + ',</p>' +
    '<p>' + regThanks_(row, cfg) + ' Here is what we have for your household.</p>' +
    regDetails_(row, cfg, false) +
    '<p>To change anything, or with any question, reply to this email. It reaches the committee.</p>', cfg);
  return {
    to: String(row.Email), toName: name, subject: 'You are registered: Lewis Family Reunion 2027', html: html, text: htmlToText_(html),
    // The minute in the key: a double tap sends one email, but a resend asked for later the same day still goes out.
    key: 'receipt0:' + row['Household ID'] + ':' + Utilities.formatDate(new Date(), 'UTC', 'yyyyMMddHHmm'), kind: 'receipt0', householdId: String(row['Household ID'] || '')
  };
}

/* ---------------- mail ----------------
   One door for every email: sendMail_(msg, cfg). It tries Brevo (sender = Config mailFrom, key = Script Property
   BREVO_API_KEY), then the deployer's Gmail through MailApp (about 100 recipients a day), and otherwise parks the
   message in the MailQueue tab for drainMailQueue() to send later. Every email, sent or queued, is a MailQueue row,
   so the committee has one place to look. Nothing in this section throws; callers get { ok, via, error }.
   msg = { to, toName, subject, html, text, key, kind, householdId }. key makes a repeat of the same email within
   6 hours a no-op (via 'dupe'). opts (tests only): { skipBrevo, skipMailApp }. */

function sendMail_(msg, cfg, opts) {
  opts = opts || {};
  const res = { ok: false, via: '', error: '' };
  if (!msg || !msg.to) { res.error = 'no recipient'; return res; }
  if (!msg.text) msg.text = htmlToText_(msg.html);
  const cacheKey = msg.key ? 'mail:' + msg.key : '';
  let cache = null;
  try { cache = CacheService.getScriptCache(); if (cacheKey && cache.get(cacheKey)) return { ok: true, via: 'dupe', error: '' }; } catch (err) { console.warn('mail cache: ' + (err && err.message)); }
  const errors = [];
  if (opts.skipBrevo) errors.push('Brevo skipped');
  else {
    try {
      const b = brevoSend_(msg, cfg);
      if (b.ok) { res.ok = true; res.via = 'Brevo ' + b.id; } else errors.push(b.error);
    } catch (err) { errors.push('Brevo: ' + (err && err.message)); }
  }
  if (!res.ok) {
    if (opts.skipMailApp) errors.push('MailApp skipped');
    else {
      try {
        if (MailApp.getRemainingDailyQuota() > MAIL_RESERVE) { mailAppSend_(msg, cfg); res.ok = true; res.via = 'MailApp'; }
        else errors.push('MailApp daily quota used up');
      } catch (err) { errors.push('MailApp: ' + (err && err.message)); }
    }
  }
  if (res.ok) {
    try { logMail_(msg, res.via); } catch (err) { console.warn('MailQueue log: ' + (err && err.message)); }
    try { if (cacheKey && cache) cache.put(cacheKey, '1', 6 * 3600); } catch (err) {}
    return res;
  }
  res.error = errors.join('; ');
  try { enqueue_(msg, res.error); res.ok = true; res.via = 'queued'; }
  catch (err) { res.error += '; queue: ' + (err && err.message); console.error('Mail lost: ' + res.error); }
  return res;
}

/** The MailApp (Gmail) send. Kept in one place so the only MailApp.sendEmail calls are here and in send_. */
function mailAppSend_(msg, cfg) {
  MailApp.sendEmail({
    to: String(msg.to), subject: String(msg.subject || ''), htmlBody: String(msg.html || ''), body: String(msg.text || ''),
    name: cfg.mailFromName, replyTo: cfg.mailReplyTo || cfg.email || undefined
  });
}

/**
 * One transactional email through the Brevo API. Returns { ok, id, error, quota, config }: any 2xx is ok (Brevo
 * answers 201 with a messageId), config = the key is missing or refused (401/403), quota = 402/429. Callers treat every
 * other failure (4xx, 5xx, network) alike: try MailApp, else leave the row queued. The key and the message body are never logged.
 */
function brevoSend_(msg, cfg) {
  let key = '';
  try { key = PropertiesService.getScriptProperties().getProperty('BREVO_API_KEY') || ''; } catch (err) {}
  if (!key) return { ok: false, error: 'Brevo: no BREVO_API_KEY script property', config: true };
  const to = { email: String(msg.to) };
  if (msg.toName) to.name = String(msg.toName);
  const replyTo = String(cfg.mailReplyTo || cfg.email || '').trim();
  const payload = {
    sender: { name: String(cfg.mailFromName || ''), email: String(cfg.mailFrom || '') }, to: [to],
    subject: String(msg.subject || ''), htmlContent: String(msg.html || ''), textContent: String(msg.text || htmlToText_(msg.html))
  };
  if (replyTo) payload.replyTo = { email: replyTo };
  let resp;
  try {
    resp = UrlFetchApp.fetch(BREVO_URL, { method: 'post', contentType: 'application/json', headers: { 'api-key': key }, muteHttpExceptions: true, payload: JSON.stringify(payload) });
  } catch (err) { return { ok: false, error: 'Brevo: ' + (err && err.message) }; }
  const status = resp.getResponseCode();
  let body = {};
  try { body = JSON.parse(resp.getContentText() || '{}') || {}; } catch (err) {}
  if (status >= 200 && status < 300) return { ok: true, id: String(body.messageId || '') };
  const error = 'Brevo ' + status + (body.code ? ' ' + body.code : '') + (body.message ? ': ' + String(body.message).slice(0, 200) : '');
  // "not_enough_credits" is the daily limit; it must wait for tomorrow like any other quota answer, not use up the 20 attempts.
  const credits = body.code === 'not_enough_credits';
  return { ok: false, error: error, config: !credits && (status === 401 || status === 403), quota: credits || status === 402 || status === 429 };
}

/** Plain-text version of simple HTML (paragraphs, lists, line breaks, links). Used for email text parts and page_. */
function htmlToText_(html) {
  return String(html == null ? '' : html)
    // A link whose words are not its address keeps the address ("Register now: https://..."); a button would otherwise be a dead label.
    .replace(/<a\b[^>]*\bhref="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g, (m, href, label) => {
      const t = label.replace(/<[^>]+>/g, '').trim(), bare = href.replace(/^(mailto|tel):/i, '');
      if (bare !== href) return t || bare;   // an email address or phone number: the words are enough
      return !t || t === href ? href : t + ': ' + href;
    })
    .replace(/<li[^>]*>/g, '  • ').replace(/<\/li>/g, '\n').replace(/<ul[^>]*>/g, '').replace(/<\/ul>/g, '\n')
    .replace(/<h2[^>]*>/g, '\n').replace(/<\/h2>/g, '\n').replace(/<\/p>/g, '\n\n').replace(/<br\s*\/?>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n').trim();
}

/** The shared email frame: Georgia body plus the committee sign-off. bodyHtml is already escaped HTML. smallPrint (escaped
    HTML, optional) goes last, under the signature: the "why you are getting this, reply STOP" line on committee updates. */
function mailWrap_(bodyHtml, cfg, smallPrint) {
  return '<div style="font-family:Georgia,serif;font-size:16px;line-height:1.6;color:#1b1b18;max-width:560px">' + bodyHtml +
    '<p>' + SIGNOFF + '</p>' +
    '<p>The Lewis Family Reunion Committee<br>' + htmlEsc_(cfg.email || '') + '</p>' +
    (smallPrint ? '<p style="font-size:13px;color:#666;border-top:1px solid #e3dccd;padding-top:12px;margin-top:22px">' + smallPrint + '</p>' : '') + '</div>';
}

/** One MailQueue row as { header: value }; appendMail_ lays it out in the tab's live header order. */
function mailRow_(msg, status, attempts, error, sent, via) {
  return {
    Queued: new Date(), To: String(msg.to || ''), Subject: String(msg.subject || ''), Html: String(msg.html || ''), Text: String(msg.text || ''),
    Status: status, Attempts: attempts, 'Last error': String(error || ''), Sent: sent || '', Via: String(via || ''),
    Key: String(msg.key || ''), Kind: String(msg.kind || ''), 'Household ID': String(msg.householdId || '')
  };
}
/** Appends a MailQueue row by header name (the register_ pattern), so a moved or deleted column cannot misalign it. */
function appendMail_(data) {
  const sh = ensureTab_(TAB.mail, MAIL_HEADERS), H = headers_(sh);
  sh.appendRow(H.names.map(n => cell_(data[n] !== undefined ? data[n] : '')));
}
/** Parks an email for drainMailQueue(). lastError says why the direct send did not happen. */
function enqueue_(msg, lastError) { appendMail_(mailRow_(msg, 'Queued', 0, lastError, '', '')); }
/** Records an email that went out directly, so MailQueue is the full log. */
function logMail_(msg, via) { appendMail_(mailRow_(msg, 'Sent', 1, '', new Date(), via)); }

/**
 * Hourly trigger and menu item "Send queued mail now". Two steps so the script lock is held for a moment, not for the
 * whole run (registrations used to get "Lots of cousins at once!" during a drain). claim_ (under locked_) takes the
 * Queued rows, oldest first and at most 100, marks each Status 'Sending' with 'claimed <ISO time>' in Last error, and
 * releases the lock. send_ then works through them for at most 4.5 minutes without the lock, writing Status, Attempts,
 * Last error, Sent and Via per row as it goes; rows it does not reach go back to Queued. A row left 'Sending' for more
 * than MAIL_CLAIM_MINUTES (a run that died) is claimed again by the next run.
 * Brevo is used until a quota or key problem closes it for the run (no attempt counted), then MailApp within today's
 * quota. Any other Brevo failure (bad address, 5xx, network) falls through to MailApp the same way the live path does.
 * A row that could not be sent gets exactly one more Attempt per run and is marked Failed at MAIL_MAX_ATTEMPTS; what
 * was not tried (both routes closed) stays Queued with the reason. The committee retries a Failed row by typing Queued.
 * MailQueue rows are never deleted by code, so a row number noted under the lock still points at the same row later;
 * do not delete rows by hand while a drain is running.
 */
function drainMailQueue(maxMs) {
  ensureSetup_();                    // the hourly run also finishes setting up a newly deployed Code.gs
  const claim = locked_(claim_);
  if (claim.error === 'busy') { console.log('Mail queue: the sheet is busy; try again in a minute.'); return claim; }
  const res = send_(claim, maxMs);   // the trigger passes an event object here, which send_ ignores
  console.log('Mail queue: ' + res.sent + ' sent, ' + res.failed + ' failed, ' + res.left + ' still queued' + (res.dupes ? ', ' + res.dupes + ' already sent (dupe)' : '') + '.');
  return res;
}

/** Status cell text as the committee may have typed it ('queued ' counts as Queued). */
function mailStatus_(v) { return String(v == null ? '' : v).trim().toLowerCase(); }

/** Under the lock: pick the rows to send and mark them 'Sending'. Returns { ok, sh, H, todo: [{ row, r }], left }. */
function claim_() {
  const sh = ensureTab_(TAB.mail, MAIL_HEADERS), H = headers_(sh), last = sh.getLastRow(), col = n => H.col[n];
  const out = { ok: true, sh: sh, H: H, todo: [], left: 0 };
  if (last < 2) return out;
  const all = sh.getRange(2, 1, last - 1, H.names.length).getValues(), stale = Date.now() - MAIL_CLAIM_MINUTES * 60000;
  const todo = [];
  all.forEach((r, i) => {
    const st = mailStatus_(r[col('Status')]);
    if (st === 'queued') todo.push({ row: i + 2, r: r });
    else if (st === 'sending') {   // a claim with no readable time, or an old one, belongs to a run that died
      const m = /^claimed (\S+)/.exec(String(r[col('Last error')] || '')), t = m ? new Date(m[1]).getTime() : NaN;
      if (isNaN(t) || t < stale) todo.push({ row: i + 2, r: r });
    }
  });
  todo.sort((a, b) => new Date(a.r[col('Queued')]) - new Date(b.r[col('Queued')]));
  out.todo = todo.slice(0, 100);
  out.left = todo.length - out.todo.length;   // rows the cap left for the next run
  const now = new Date().toISOString();
  out.todo.forEach(item => mailWrite_(sh, H, item.row, { Status: 'Sending', 'Last error': 'claimed ' + now }));
  SpreadsheetApp.flush();   // the 'Sending' marks must be on the sheet before locked_ releases the lock, or a parallel run claims the same rows
  return out;
}

/** Writes some of Status, Attempts, Last error, Sent, Via on one MailQueue row, as one block when they sit side by side. */
function mailWrite_(sh, H, row, vals) { cells_(sh, H, row, ['Status', 'Attempts', 'Last error', 'Sent', 'Via'], vals); }
/** Writes vals[name] for each header in order that vals has and the tab knows, as one block when the columns sit side by side. */
function cells_(sh, H, row, order, vals) {
  const names = order.filter(n => vals[n] !== undefined && H.col[n] !== undefined);
  const cols = names.map(n => H.col[n]);
  if (cols.length && cols.every((c, i) => c === cols[0] + i)) sh.getRange(row, cols[0] + 1, 1, cols.length).setValues([names.map(n => vals[n])]);
  else names.forEach((n, i) => sh.getRange(row, cols[i] + 1).setValue(vals[n]));
}

/**
 * Outside the lock: sends the claimed rows for at most maxMs (default and cap 4.5 minutes; sendUpdates passes what is left of
 * its own run). A row whose key the script cache saw go out in the last 6 hours (sendMail_'s guard, now applied to queued rows
 * too) is marked Sent with Via 'dupe' and not sent again. Returns { ok, sent, failed, left, dupes }.
 */
function send_(claim, maxMs) {
  const start = Date.now(), limit = typeof maxMs === 'number' && maxMs > 0 ? Math.min(maxMs, 270000) : 270000;
  const out = { ok: true, sent: 0, failed: 0, left: claim.left, dupes: 0 };
  const sh = claim.sh, H = claim.H, col = n => H.col[n];
  if (!claim.todo.length) return out;
  const cfg = config_();
  let cache = null;
  try { cache = CacheService.getScriptCache(); } catch (err) {}
  let brevoOpen = true, budget = 0, n = 0;
  try { budget = MailApp.getRemainingDailyQuota() - MAIL_RESERVE; } catch (err) { budget = 0; }
  for (const item of claim.todo) {
    if (Date.now() - start > limit) break;
    n++;
    const r = item.r;
    const msg = { to: r[col('To')], subject: r[col('Subject')], html: r[col('Html')], text: r[col('Text')], key: r[col('Key')] };
    let attempts = Number(r[col('Attempts')]) || 0, status = 'Queued', via = '', sent = '', tried = false, seen = false;
    const errs = [];
    try { seen = !!(msg.key && cache && cache.get('mail:' + msg.key)); } catch (err) {}
    if (seen) { status = 'Sent'; via = 'dupe'; out.dupes++; }   // a second copy of an email that already went out
    else try {
      if (brevoOpen) {
        const b = brevoSend_(msg, cfg);
        if (b.ok) { status = 'Sent'; via = 'Brevo ' + b.id; }
        else { errs.push(b.error); if (b.quota || b.config) brevoOpen = false; else tried = true; }   // quota/key: not this message's fault
      } else errs.push('Brevo closed for this run');
      if (status === 'Queued') {
        if (budget > 0) {
          try { mailAppSend_(msg, cfg); budget--; status = 'Sent'; via = 'MailApp'; }
          catch (err) { tried = true; errs.push('MailApp: ' + (err && err.message)); }
        } else errs.push('MailApp daily quota used up');
      }
    } catch (err) { tried = true; errs.push(String(err && err.message || err)); }
    if (status === 'Sent') {
      sent = new Date(); attempts++; if (!seen) out.sent++;
      try { if (msg.key && cache) cache.put('mail:' + msg.key, '1', 6 * 3600); } catch (err) {}
    } else if (tried) { attempts++; if (attempts >= MAIL_MAX_ATTEMPTS) status = 'Failed'; }
    if (status === 'Failed') out.failed++; else if (status === 'Queued') out.left++;
    mailWrite_(sh, H, item.row, { Status: status, Attempts: attempts, 'Last error': status === 'Sent' ? '' : errs.join('; '), Sent: sent, Via: via });
  }
  // Rows the clock left: hand them back now instead of waiting MAIL_CLAIM_MINUTES for a reclaim.
  claim.todo.slice(n).forEach(item => { mailWrite_(sh, H, item.row, { Status: 'Queued', 'Last error': String(item.r[col('Last error')] || '') }); out.left++; });
  return out;
}

/* ---------------- committee updates ----------------
   The Updates tab is the committee's broadcast tool. They write a Subject and either a Draft (plain text or simple HTML)
   or bullet Notes for draftUpdate() to turn into a Draft, choose an Audience, read the Draft, and tick Approved. sendUpdates()
   (daily trigger at 9, or menu "Send approved updates now") takes every Approved row whose "Sent at" is blank or still
   'sending…' (a run that stopped or died), queues one MailQueue row per household through enqueue_ (never a direct send:
   Brevo allows about 300 a day and drainMailQueue() paces the rest over the following hours), and writes Sent at, Sent,
   Failed and Skipped back. The MailQueue key update:<ID>:<email> is the record of who has been queued: a recipient whose
   key is already there is never queued twice, so a run can stop, die or be repeated safely. Opt-out is by a STOP reply:
   the committee types Yes in the Registrations column "Mail opt-out" by hand. */

/**
 * Menu "Send approved updates now" and the daily trigger. onlyId (tests) limits the run to one Updates row; the trigger
 * passes an event object, which is ignored. The script lock is held only for claimUpdates_, which marks the rows it takes
 * with Sent at = 'sending…' so an overlapping run or a second click takes nothing twice. Recipients are then built and
 * queued outside the lock, skipping keys already in MailQueue. Queueing stops after UPDATE_QUEUE_MS: the row then keeps
 * 'sending…' with an "In progress" note in Failed and the next run (menu, or the trigger next morning) carries on from
 * there. Sent = recipients present in MailQueue for this update; Sent at becomes a date only when all of them are. An
 * error leaves 'sending…' and an "ERROR:" note so the next run retries. drainMailQueue() runs once at the end, with what
 * is left of the six-minute run, so the first batch leaves at once; otherwise the hourly drain sends.
 */
function sendUpdates(onlyId, opts) {
  if (typeof onlyId !== 'string') onlyId = undefined;
  const drainMs = opts && Number(opts.drainMs) > 0 ? Number(opts.drainMs) : 0;   // the portal's Send now: a short drain, so the page gets its answer
  const start = Date.now();
  const claim = locked_(() => claimUpdates_(onlyId));
  if (claim.error === 'busy') { console.log('Updates: the sheet is busy; try again in a minute.'); return claim; }
  const out = { ok: true, updates: claim.todo.length, queued: 0, pending: 0 };
  out.waiting = claim.waiting || 0;
  if (!claim.todo.length) { console.log('Updates: nothing approved and unsent' + (out.waiting ? '; ' + out.waiting + ' waiting for a Send on date (see Failed).' : '.')); return out; }
  const cfg = config_(), regs = rows_(TAB.reg), contacts = rowsIf_(TAB.contacts), sh = claim.sh, H = claim.H, keys = updateKeys_(), tpls = rowsIf_(TAB.tpl);
  claim.todo.forEach(item => {
    const upd = withTemplate_(item.upd, tpls), res = { 'Sent at': new Date(), Sent: 0, Failed: '', Skipped: 0 };
    try {
      const aud = audience_(upd.Audience, regs, cfg, contacts), bad = unknownFields_(upd.Subject, upd.Draft);
      const hh = aud.contacts ? householdFields_(upd.Subject, upd.Draft) : [];
      res.Skipped = aud.skipped;
      if (upd.missingTemplate) res.Failed = 'No template named "' + str_(upd.Template).trim() + '" on the Templates tab; nothing was sent';
      else if (!String(upd.Draft == null ? '' : upd.Draft).trim()) res.Failed = 'Draft is blank; nothing was sent';
      else if (bad.length) res.Failed = unknownText_(bad) + '; nothing was sent';
      else if (hh.length) res.Failed = hh.join(', ') + (hh.length > 1 ? ' need' : ' needs') + ' a registered household, and Audience "' + str_(upd.Audience).trim() + '" includes people on the Contacts tab. Use all, unpaid or paid, or take ' + (hh.length > 1 ? 'them' : 'it') + ' out; nothing was sent';
      else if (!aud.rows.length) res.Failed = aud.known ? (aud.why || 'No households matched') : 'No households matched audience "' + str_(upd.Audience).trim() + '"';
      else {
        let stopped = false;
        for (const row of aud.rows) {
          const msg = updateEmail_(row, upd, cfg);
          if (keys.has(msg.key)) { res.Sent++; continue; }   // queued by an earlier run
          if (Date.now() - start > UPDATE_QUEUE_MS) { stopped = true; break; }
          enqueue_(msg, 'update ' + upd.ID); keys.add(msg.key); res.Sent++; out.queued++;
        }
        if (stopped) { res['Sent at'] = UPDATE_SENDING; res.Failed = 'In progress: ' + res.Sent + ' of ' + aud.rows.length + ' queued; the next run continues'; out.pending++; }
      }
    } catch (err) {
      res['Sent at'] = UPDATE_SENDING; res.Failed = 'ERROR: ' + (err && err.message || err) + '; the next run retries'; out.pending++;
      console.error('Update ' + upd.ID + ': ' + (err && err.stack || err));
    }
    cells_(sh, H, item.row, ['Sent at', 'Sent', 'Failed', 'Skipped'], res);
    console.log('Update ' + upd.ID + ' (' + str_(upd.Audience) + '): ' + res.Sent + ' queued, ' + res.Skipped + ' skipped' + (res.Failed ? ', ' + res.Failed : '') + '.');
  });
  if (out.queued) {
    const left = RUN_MS - (Date.now() - start);
    if (left > 60000) { try { drainMailQueue(drainMs ? Math.min(drainMs, left - 30000) : left - 30000); } catch (err) { console.warn('Updates: drain after queueing: ' + (err && err.message)); } }
    else console.log('Updates: no time left in this run to send; the hourly drain will.');
  }
  console.log('Updates: ' + out.queued + ' queued' + (out.pending ? ', ' + out.pending + ' update(s) still in progress' : '') + '; Brevo allows about 300 a day, and the hourly drain carries the rest.');
  return out;
}

/**
 * Under the lock, briefly: the Approved rows whose "Sent at" is blank or 'sending…' (a run that stopped or died, resumed now)
 * get an ID (and Created) if blank and Sent at = 'sending…'. onlyId limits the claim to that one ID. Returns { ok, sh, H, todo: [{ row, upd }] }.
 */
function claimUpdates_(onlyId) {
  const sh = updatesSheet_(), H = headers_(sh), last = sh.getLastRow(), out = { ok: true, sh: sh, H: H, todo: [], waiting: 0 };
  if (last < 2 || H.col.Approved === undefined || H.col['Sent at'] === undefined) return out;
  const today = Utilities.formatDate(new Date(), Session.getScriptTimeZone() || 'America/Los_Angeles', 'yyyy-MM-dd');
  const all = sh.getRange(2, 1, last - 1, H.names.length).getValues();
  all.forEach((r, i) => {
    const upd = {}; H.names.forEach((n, j) => { if (n) upd[n] = r[j]; });
    const at = String(upd['Sent at'] == null ? '' : upd['Sent at']).trim().toLowerCase();
    if (!yes_(upd.Approved) || (at && at !== UPDATE_SENDING)) return;
    if (onlyId && str_(upd.ID).trim() !== onlyId) return;
    const row = i + 2;
    if (!at) {   // a row already started ("sending…") always finishes; only a new one waits for its Send on date
      const wait = sendOnWait_(upd[UPDATE_SEND_ON], today);
      if (wait) {
        out.waiting++;
        if (H.col.Failed !== undefined && str_(upd.Failed) !== wait) sh.getRange(row, H.col.Failed + 1).setValue(wait);
        return;
      }
    }
    if (!str_(upd.ID).trim()) { upd.ID = 'U-' + Utilities.getUuid().slice(0, 8).toUpperCase(); if (H.col.ID !== undefined) sh.getRange(row, H.col.ID + 1).setValue(upd.ID); }
    if (H.col.Created !== undefined && !upd.Created) sh.getRange(row, H.col.Created + 1).setValue(new Date());
    sh.getRange(row, H.col['Sent at'] + 1).setValue(UPDATE_SENDING);
    out.todo.push({ row: row, upd: upd });
  });
  SpreadsheetApp.flush();   // the marks must be on the sheet before locked_ releases the lock, or a parallel run claims the same rows
  return out;
}

/**
 * Why an approved, unsent row should wait, as the note for its Failed cell, or '' when it may go now. The Send on cell may
 * be blank (send at the next run), a date (a Sheets date, or text such as 2026-12-01): the row goes at the first run on or
 * after that day, normally the 9 am trigger. Anything else waits with a note saying how to fix it, so nothing goes early.
 */
function sendOnWait_(v, today) {
  if (v === '' || v === null || v === undefined || (typeof v === 'string' && !v.trim())) return '';
  const d = iso_(v instanceof Date ? v : str_(v).trim());
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || isNaN(new Date(d + 'T12:00:00'))) return 'Waiting: Send on is not a date. Type a date such as 2026-12-01, or clear it to send at the next run';
  return d > today ? 'Scheduled: goes out on ' + longDate_(d) + ' at the 9 am run' : '';
}

/** Appends the Send on column to Updates and gives it a date check (other values allowed with a warning) unless it has one. */
function sendOnColumn_() {
  const sh = ensureTab_(TAB.updates, [UPDATE_SEND_ON]), rg = colRange_(sh, UPDATE_SEND_ON);
  if (rg && !rg.getCell(1, 1).getDataValidation()) rg.setDataValidation(SpreadsheetApp.newDataValidation().requireDate().setAllowInvalid(true).build());
}

/** Every update:<ID>:<email> key already in MailQueue, read once per run: who has been queued for which update. */
function updateKeys_() {
  const sh = ensureTab_(TAB.mail, MAIL_HEADERS), H = headers_(sh), last = sh.getLastRow(), keys = new Set();
  if (last < 2 || H.col.Key === undefined) return keys;
  sh.getRange(2, H.col.Key + 1, last - 1, 1).getValues().forEach(r => { const k = String(r[0] || ''); if (k.indexOf('update:') === 0) keys.add(k); });
  return keys;
}

/** The Updates tab, created with its headers and an Approved checkbox column (rows 2 to 200) when missing. An existing tab is left as it is. */
function updatesSheet_() {
  const had = !!SpreadsheetApp.getActive().getSheetByName(TAB.updates), sh = ensureTab_(TAB.updates, UPDATE_HEADERS);
  if (!had) {
    const c = headers_(sh).col.Approved;
    if (c !== undefined) sh.getRange(2, c + 1, 199, 1).setDataValidation(SpreadsheetApp.newDataValidation().requireCheckbox().build());
  }
  return sh;
}

/**
 * Who gets an update. value is the Audience cell: all (every household), unpaid (Balance > 0), paid (Status "Paid in full"),
 * test (only the committee address from Config), everyone (every household plus the Contacts tab), contacts (the Contacts tab),
 * unregistered (Contacts whose email is not on Registrations), or a Branch name matched against Registrations (case does not
 * matter). Rows with a blank email, or whose address has Mail opt-out = Yes on Registrations or Contacts, are counted in
 * skipped; one row per email, and a registered household wins over its Contacts row. Contacts rows come back with
 * _contact: true. Returns { rows, skipped, known, why, contacts }: known = the value is a keyword or matched at least one
 * Branch, so an empty list with known false means a misspelt audience; contacts = the audience reaches the Contacts tab.
 */
function audience_(value, regs, cfg, contacts) {
  const a = String(value == null ? '' : value).trim().toLowerCase(), out = { rows: [], skipped: 0, known: UPDATE_AUDIENCES.indexOf(a) >= 0, why: '', contacts: CONTACT_AUDIENCES.indexOf(a) >= 0 };
  if (a === 'test') {
    const to = String(cfg.email || '').trim();
    // Sample amounts so merge fields show something real-looking in a test; the greeting still says "Hi committee,".
    if (to) out.rows.push(Object.assign(sampleRow_(cfg, to), { 'Household ID': 'COMMITTEE', Preferred: 'committee' })); else out.why = 'Config "email" is blank, so a test has nowhere to go';
    return out;
  }
  contacts = contacts || [];
  const emailOf = r => str_(r.Email).trim().toLowerCase();
  const stopped = {};   // an address that said STOP on either tab
  regs.concat(contacts).forEach(r => { const e = emailOf(r); if (e && yes_(r[REG_OPTOUT])) stopped[e] = true; });
  const seen = {};
  const take = (r, contact) => {
    const email = emailOf(r);
    if (!email || stopped[email]) { out.skipped++; return; }
    if (seen[email]) return;   // two households (or a household and its Contacts row) sharing an address get one copy
    seen[email] = true;
    out.rows.push(contact ? Object.assign({}, r, { _contact: true }) : r);
  };
  if (out.contacts) {
    const registered = {};
    regs.forEach(r => { const e = emailOf(r); if (e) registered[e] = true; });
    if (a === 'everyone') regs.forEach(r => take(r, false));
    contacts.forEach(r => {
      if (!str_(r.Email).trim() && !str_(r.First).trim() && !str_(r.Last).trim()) return;   // an empty row is not a person
      if (a === 'unregistered' && registered[emailOf(r)]) return;
      take(r, true);
    });
    if (!out.rows.length && !out.skipped) out.why = a === 'everyone' ? 'Nobody is on Registrations or Contacts yet' : 'The Contacts tab has no one ' + (a === 'unregistered' ? 'who is not already registered' : 'on it yet');
    return out;
  }
  let pick;
  if (a === 'all') pick = () => true;
  else if (a === 'unpaid') pick = r => (num_(r.Balance) || 0) > 0;
  else if (a === 'paid') pick = r => str_(r.Status).trim() === 'Paid in full';
  else pick = r => str_(r.Branch).trim().toLowerCase() === a && !!a;
  regs.forEach(r => {
    if (!pick(r)) return;
    out.known = true;
    take(r, false);
  });
  return out;
}

/** One MailQueue message for a household or a Contacts row: the Draft as HTML with "Hi <name>," on top, inside the usual frame,
    with the STOP footer that says why they are getting it under the signature. */
function updateEmail_(row, upd, cfg) {
  const name = str_(row.Preferred).trim() || str_(row.First).trim() || 'cousin', email = str_(row.Email).trim();
  const body = greet_(mergeHtml_(draftHtml_(upd.Draft), row, cfg), name);
  const html = mailWrap_(body, cfg, htmlEsc_(row._contact ? CONTACT_FOOTER : UPDATE_FOOTER));
  return {
    to: email, toName: name, subject: mergeText_(str_(upd.Subject), row, cfg).replace(/\s+/g, ' ').trim() || 'An update from the Lewis Family Reunion committee', html: html, text: htmlToText_(html),
    key: 'update:' + upd.ID + ':' + email.toLowerCase(), kind: 'update', householdId: row._contact ? 'CONTACT' : String(row['Household ID'] || '')
  };
}

/**
 * The Draft cell as HTML. Anything with <p> or <br> is trusted as written by the committee. Plain text is split into paragraphs
 * at blank lines, escaped, with single line breaks kept as <br>. A closing sign-off line is dropped because mailWrap_ adds it:
 * in plain text before the split (so a paragraph it ended is still closed), in HTML with the <br> before it, and an emptied <p> goes too.
 */
function draftHtml_(draft) {
  const s = String(draft == null ? '' : draft).replace(/\r\n?/g, '\n').trim();
  if (/<p[\s>]|<br/i.test(s)) {
    return s.replace(/\s*(?:<br\s*\/?>)?\s*Somehow, some way, your foundation is Lewis[^<\n]*belong here\.?\s*(?=(?:<\/p>)?\s*$)/i, '').replace(/<p[^>]*>\s*<\/p>\s*$/i, '');
  }
  return s.replace(/\s*Somehow, some way, your foundation is Lewis[^<\n]*belong here\.?\s*$/i, '')
    .split(/\n\s*\n/).map(p => p.trim()).filter(String).map(p => '<p>' + htmlEsc_(p).replace(/\n/g, '<br>') + '</p>').join('');
}

/**
 * Puts "Hi <name>," first. If the first line (up to a tag or line break, optionally opening the first <p>) is a greeting such as
 * "Hi,", "Hello everyone," or "Dear family," it is replaced; otherwise a greeting paragraph is added in front.
 */
function greet_(html, name) {
  const hi = 'Hi ' + htmlEsc_(name) + ',', m = /^(\s*(?:<p[^>]*>)?\s*)([^<\n]*)/.exec(html);
  if (m && /^(hi|hello|hey|dear|greetings)\b[^\n<]{0,40},\s*$/i.test(m[2])) return m[1] + hi + html.slice(m[0].length);
  return '<p>' + hi + '</p>' + html;
}

/**
 * Menu "Draft update with AI". Takes the first Updates row with Notes and an empty Draft (or a Draft that says just "redo"),
 * asks Claude for the email body, and writes it into Draft with Approved unticked so a person reads it before anything is sent.
 * Needs the Script Property ANTHROPIC_API_KEY; costs pennies per draft. Problems are written into Draft starting "ERROR:".
 */
function draftUpdate() {
  const sh = updatesSheet_(), H = headers_(sh), last = sh.getLastRow();
  if (H.col.Notes === undefined || H.col.Draft === undefined) { alert_('The Updates tab needs Notes and Draft columns.'); return; }
  let target = null;
  for (let r = 2; r <= last && !target; r++) {
    const row = rowAt_(sh, H, r), draft = str_(row.Draft).trim();
    if (str_(row.Notes).trim() && (!draft || draft.toLowerCase() === 'redo')) target = { r: r, row: row };
  }
  if (!target) { alert_('Nothing to draft. Put bullet notes in the Notes column of a row with an empty Draft.'); return; }
  let key = '';
  try { key = PropertiesService.getScriptProperties().getProperty('ANTHROPIC_API_KEY') || ''; } catch (err) {}
  if (!key) { alert_('No ANTHROPIC_API_KEY yet. In the Apps Script editor open Project Settings, then Script Properties, and add ANTHROPIC_API_KEY with a key from the Anthropic Console. Sending updates works without it.'); return; }
  const cfg = config_(), text = clean_(claudeDraft_(key, updatePrompt_(), updateContext_(target.row, cfg)), 20000);
  sh.getRange(target.r, H.col.Draft + 1).setValue(text);
  if (H.col.Approved !== undefined) sh.getRange(target.r, H.col.Approved + 1).setValue(false);
  const ok = !/^ERROR:/.test(text);
  console.log('Draft update: row ' + target.r + (ok ? ' drafted (' + text.length + ' characters).' : ' ' + text.slice(0, 200)));
  alert_(ok ? 'Draft written to row ' + target.r + '. Read it, edit it, set the Audience, then tick Approved.' : 'The draft did not come back. Row ' + target.r + ' says: ' + text.slice(0, 300));
}

/** The voice the drafts are written in. The greeting is left out because updateEmail_ adds "Hi <name>," per household. */
function updatePrompt_() {
  return 'You write email updates from the Lewis Family Reunion 2027 committee to the registered families. ' +
    'Voice: a warm cousin on the committee writing to family. Plain English, short sentences, short paragraphs. No emojis. ' +
    'No subject line. Do not open with a greeting or a name; the script adds the greeting itself, so start directly with the news. ' +
    'Use only the facts in the notes and the context; do not invent dates, prices, places or deadlines. ' +
    'End with this exact line on its own: ' + SIGNOFF + ' ' +
    'Output only the email body as plain text with a blank line between paragraphs.';
}

/** The notes plus the facts Claude may use: dates and city, fees and deadline when Config has them, payment handles, the website. */
function updateContext_(upd, cfg) {
  const facts = ['Lewis Family Reunion, July 2-5, 2027, Fresno, California.'];
  const fees = feesOf_(cfg);
  if (fees) facts.push('Fees by age at the reunion: ' + FEE_BANDS.map(b => b.label + ' ' + (fees[b.key] ? money_(fees[b.key]) : 'free')).join(', ') + '.');
  if (cfg.deadline) facts.push('Payment deadline: ' + iso_(cfg.deadline) + '.');
  if (planSteps_(cfg).length) facts.push(planSentence_(cfg));
  const pay = payLine_(cfg); if (pay) facts.push(pay);
  const site = siteBase_(cfg); if (site) facts.push('Website: ' + site);
  return 'Subject the committee chose (do not repeat it as a heading): ' + (str_(upd.Subject).trim() || '(none yet)') + '\n\n' +
    'Notes from the committee:\n' + str_(upd.Notes).trim() + '\n\n' +
    'Facts you may use when the notes call for them:\n' + facts.join('\n');
}

/**
 * One Claude API call (POST /v1/messages). Returns the drafted text, or a line starting "ERROR:" for the committee to read:
 * a refusal (HTTP 200 with stop_reason "refusal"), a draft cut off at max_tokens (stop_reason "max_tokens"; a whole email
 * is a few hundred tokens, so 16000 only runs out on runaway output), a non-2xx status with the first 200 characters of the
 * body, or a network error.
 * fallbacks: "default" lets Anthropic retry a declined request on another model inside the same call. No thinking, temperature or
 * tool settings are sent. The key and the request are never logged.
 */
function claudeDraft_(key, system, user) {
  const body = { model: CLAUDE_MODEL, max_tokens: 16000, fallbacks: 'default', system: system, messages: [{ role: 'user', content: user }] };
  let resp;
  try {
    resp = UrlFetchApp.fetch(CLAUDE_URL, {
      method: 'post', contentType: 'application/json', muteHttpExceptions: true, payload: JSON.stringify(body),
      headers: { 'x-api-key': key, 'anthropic-version': '2026-10-21', 'anthropic-beta': 'server-side-fallback-2026-07-01' }
    });
  } catch (err) { return 'ERROR: ' + (err && err.message || err); }
  const status = resp.getResponseCode(), raw = String(resp.getContentText() || '');
  if (status < 200 || status >= 300) return 'ERROR: HTTP ' + status + ' ' + raw.slice(0, 200);
  let data = {};
  try { data = JSON.parse(raw) || {}; } catch (err) { return 'ERROR: the reply was not JSON. ' + raw.slice(0, 200); }
  if (data.stop_reason === 'refusal') return 'ERROR: the AI declined to draft this one. ' + (data.stop_details && data.stop_details.explanation || '');
  if (data.stop_reason === 'max_tokens') return 'ERROR: the draft was cut off. Shorten the notes and try again.';
  const text = (data.content || []).filter(b => b && b.type === 'text').map(b => String(b.text || '')).join('').trim();
  return text || 'ERROR: the reply had no text.';
}

/** A dialog when run from the menu, a log line when run from the editor (where there is no UI). */
function alert_(msg) {
  try { SpreadsheetApp.getUi().alert(msg); } catch (err) { console.log(msg); }
}

/* ---------------- email templates ----------------
   Each builder returns a sendMail_ message: { to, toName, subject, html, text, key, kind, householdId }.
   Wording ("Family code", "Registration code", "My Registration") matches the website; keep them in step. */

/** Website address without query or hash, from Config siteUrl. */
function siteBase_(cfg) { return String(cfg.siteUrl || '').replace(/[?#].*$/, ''); }
/** Attendee names from the Registrations "Attendees" cell (one "name · band · age · shirt" line per person). */
function attendeeNames_(row) { return String(row.Attendees || '').split('\n').filter(String).map(l => { const f = l.split(' · '); return f[0] + (f[4] ? ' (' + f[4] + ')' : ''); }); }
/** "abcd1234..." as "abcd 1234 ..." so a code can be read aloud or typed from paper. */
function groups_(s) { return (String(s || '').match(/.{1,4}/g) || []).join(' '); }
/** $25 or $12.50. */
function money_(n) { n = Math.round((Number(n) || 0) * 100) / 100; return '$' + (n % 1 ? n.toFixed(2) : String(n)); }
/** The button plus the same link spelled out, for mail clients that strip styles or links. */
function linkButton_(link, label) {
  return '<p><a href="' + htmlEsc_(link) + '" style="display:inline-block;background:#2f6e4e;color:#fff;padding:12px 20px;border-radius:999px;text-decoration:none">' + label + '</a></p>';
}
/** The grey "codes" box. lines are already-escaped HTML fragments, one per line. */
function codeBox_(lines) {
  return '<p style="font-size:14px;background:#f4f1ea;padding:12px 16px;border-radius:8px">' + lines.join('<br>') + '</p>';
}

/** "Total due: $N (2 × $245 for 23 and older, 1 × $55 for 4 to 15). Due by April 30, 2027." or the fees-pending sentence.
    While Config deadline is blank it says the date is still to come, so nobody wonders whether they are late. */
function dueLine_(row, cfg) {
  const fees = feesOf_(cfg);
  if (!fees) return 'Registration fees will be announced soon; nothing is due yet.';
  const att = parseAttendees_(row.Attendees), c = bandCounts_(att);
  const parts = FEE_BANDS.filter(b => c[b.key]).map(b => c[b.key] + (fees[b.key] ? ' × ' + money_(fees[b.key]) : ' free') + ' for ' + b.label);
  const total = dueFor_(att, fees), paid = cents_(num_(row.Confirmed) || 0), left = cents_(total - paid);
  let s = 'Total due: ' + money_(total) + (parts.length ? ' (' + parts.join(', ') + ')' : '') + '.';
  // A link asked for again months later goes to households that have paid: say what was paid, not only what the total is.
  if (paid > 0) s += ' Paid so far: ' + money_(paid) + '.' + (left > 0 ? ' Balance: ' + money_(left) + '.' : ' Paid in full. Thank you.');
  if (left <= 0) return s + (paid > 0 ? '' : ' There is nothing to pay.');
  s += ' ' + (planSentence_(cfg) || 'You can pay any time; the committee will announce the due date.');
  return s;
}

/* The payment plan (Vincent, Nov 29, 2026): Config firstPayment and secondPayment come before the deadline, when the balance
   is due. A step whose date has passed, or that is not before the deadline, is left out, so a later email never lists an
   old date. With no steps left, the emails give the deadline alone, as before. */
function planSteps_(cfg) {
  const today = Utilities.formatDate(new Date(), Session.getScriptTimeZone() || 'America/Los_Angeles', 'yyyy-MM-dd'), end = iso_(cfg.deadline);
  return [['first payment', cfg.firstPayment, ', which helps secure the venues'], ['second payment', cfg.secondPayment, '']]
    .filter(p => /^\d{4}-\d{2}-\d{2}$/.test(iso_(p[1])) && iso_(p[1]) >= today && (!end || iso_(p[1]) < end))
    .map(p => p[0] + ' by ' + longDate_(p[1]) + p[2]);
}
/** "April 30, 2027 (first payment by December 15, 2026, which helps secure the venues; second payment by March 1, 2027)", or the deadline alone, or ''. Follows "Payment due date:" in the templates ({{deadline}}). */
function dueWithPlan_(cfg) {
  const due = longDate_(cfg.deadline), steps = planSteps_(cfg);
  return due && steps.length ? due + ' (' + steps.join('; ') + ')' : due;
}
/** "Payment plan: first payment by ..., which helps secure the venues; second payment by ...; and the balance by April 30, 2027." or "Due by April 30, 2027." or ''. */
function planSentence_(cfg) {
  const due = longDate_(cfg.deadline), steps = planSteps_(cfg);
  if (!due) return '';
  return steps.length ? 'Payment plan: ' + steps.join('; ') + '; and the balance by ' + due + '.' : 'Due by ' + due + '.';
}
/** True while the household still owes something: fees are set and its confirmed payments do not cover its total. */
function owes_(row, cfg) {
  const fees = feesOf_(cfg);
  return !!fees && cents_(dueFor_(parseAttendees_(row.Attendees), fees) - (num_(row.Confirmed) || 0)) > 0;
}

/** "23 and older $245, 16 to 22 $95, 4 to 15 $55, 3 and under free" from the Config fees, or "to be announced" until all four are set. */
function feesLine_(cfg) {
  const fees = feesOf_(cfg);
  return fees ? FEE_BANDS.map(b => b.label + ' ' + (fees[b.key] ? money_(fees[b.key]) : 'free')).join(', ') : 'to be announced';
}

/** "Ways to pay: Zelle ..., Cash App ..." from the Config handles, or '' when none is set. */
function payLine_(cfg) {
  const ways = [['Zelle', cfg.zelle], ['Cash App', cfg.cashapp], ['Venmo', cfg.venmo], ['PayPal', cfg.paypal]]
    .filter(w => String(w[1] || '').trim()).map(w => w[0] + ' ' + String(w[1]).trim());
  return ways.length ? 'Ways to pay: ' + ways.join(', ') + '.' : '';
}

/**
 * The middle of both registration emails (linkEmail_ and sendReceipt_): the household's details with its Household ID,
 * what happens next, and the reunion hotel with the group-rate codes. live = the site is live, so payments are reported
 * on My Registration; otherwise by replying. HOTEL holds the same facts as the hotel card in index.html.
 */
function regDetails_(row, cfg, live) {
  const id = str_(row['Household ID']).trim(), people = attendeeNames_(row);
  const travel = [iso_(row.Arrive) ? 'arriving ' + shortDay_(row.Arrive) : '', iso_(row.Depart) ? 'leaving ' + shortDay_(row.Depart) : ''].filter(String).join(', ');
  const mine = [
    id ? ['Household ID', '<b>' + htmlEsc_(id) + '</b>'] : null,
    people.length ? ['Coming', htmlEsc_(people.join(', '))] : null,
    str_(row.Days) ? ['Days', htmlEsc_(str_(row.Days))] : null,
    travel ? ['Travel', htmlEsc_(travel)] : null,
    str_(row.Lodging) ? ['Staying', htmlEsc_(str_(row.Lodging))] : null
  ].filter(Boolean).map(l => l[0] + ': ' + l[1]);
  const fees = !!feesOf_(cfg), pay = payLine_(cfg);
  const next = fees && !owes_(row, cfg) ? [htmlEsc_(dueLine_(row, cfg))] : fees ? [   // paid in full: no "ways to pay", no "after you pay"
    htmlEsc_(dueLine_(row, cfg) + (pay ? ' ' + pay : '')),
    (live ? 'After you pay, report the payment on your My Registration page.' : 'After you pay, reply to this email with the amount, the method and the date.') +
      (id ? ' Please put your household ID, ' + htmlEsc_(id) + ', in the payment note so we can match it to you.' : ''),
    'The committee confirms each payment and emails you a receipt.'
  ] : [
    'Registration fees will be announced soon. Nothing is due yet; we will email you when they are set.',
    'Keep your household ID, ' + (id ? htmlEsc_(id) : 'shown above') + '. You will put it in the note when you pay.'
  ];
  regNext_(row, cfg).forEach(l => next.push(l));
  const block = str_(cfg.roomBlock).trim();
  return '<p><b>Your registration</b><br>' + mine.join('<br>') + '</p>' +
    '<p><b>What happens next</b></p><ul>' + next.map(n => '<li>' + n + '</li>').join('') + '</ul>' +
    '<p><b>Reunion hotel</b><br>' + htmlEsc_(HOTEL.name) + '<br>' + htmlEsc_(HOTEL.address) + '<br>' + htmlEsc_(HOTEL.phone) + '<br>' +
    'Group rate available. Group code: <b>' + HOTEL.groupCode + '</b>. Hotel code: <b>' + HOTEL.hotelCode + '</b>.' +
    (block ? '<br>' + htmlEsc_(block) : '') + '</p>';
}

/** The registration email: private link as a button, then the same link, family code and registration code in plain text. */
function linkEmail_(row, cfg, token, rotate) {
  const name = row.Preferred || row.First || 'cousin', base = siteBase_(cfg), code = String(cfg.familyCode || '');
  const link = base + '?c=' + encodeURIComponent(code) + '&t=' + token + '#me';
  const html = mailWrap_(
    '<p>Hi ' + htmlEsc_(name) + ',</p>' +
    '<p>' + (rotate ? 'Here is a fresh private link to your registration. Older links and codes no longer work.' : regThanks_(row, cfg)) + '</p>' +
    linkButton_(link, 'Open my registration') +
    codeBox_([
      'Link: <a href="' + htmlEsc_(link) + '" style="word-break:break-all">' + htmlEsc_(link) + '</a>',   // a long address must wrap inside the box on a phone
      'Website: ' + htmlEsc_(base),
      'Family code: <b>' + htmlEsc_(code) + '</b>',
      'Registration code: <b>' + htmlEsc_(groups_(token)) + '</b>',
      'If the link does not open, go to the website, open My Registration, and type the family code and the registration code.'
    ]) +
    regDetails_(row, cfg, true) +
    '<p>Use the link to update who is coming, report a payment, and see when the committee confirms it. Please keep this email; anyone with the link or codes can change your registration.</p>' +
    '<p>Questions? Reply to this email. It reaches the committee.</p>', cfg);
  return {
    to: String(row.Email), toName: name, subject: rotate ? 'Your Lewis Reunion registration link' : 'You are registered: Lewis Family Reunion 2027',
    html: html, text: htmlToText_(html), key: 'link:' + row['Household ID'] + ':' + hash_(token).slice(0, 12), kind: 'link', householdId: String(row['Household ID'] || '')
  };
}

/**
 * Receipt for a Payments row the committee marked Confirmed or Not received. Carries the family code and the
 * site link but never the registration code: only its hash is stored, and making a new one would log the cousin out.
 */
function receiptEmail_(row, pay, cfg) {
  const name = row.Preferred || row.First || 'cousin', st = String(pay.Status || ''), ok = st === 'Confirmed';
  const base = siteBase_(cfg), code = String(cfg.familyCode || ''), link = base + '?c=' + encodeURIComponent(code) + '#me';
  const feesSet = row.Due !== '' && row.Due !== null && row.Due !== undefined;
  const hid = str_(row['Household ID']).trim();
  const details = [   // a line the committee left blank is left out, rather than printed as "not given"
    'Amount: ' + htmlEsc_(money_(pay.Amount)), str_(pay.Method).trim() ? 'Method: ' + htmlEsc_(str_(pay.Method).trim()) : '',
    longDate_(pay['Date sent']) ? 'Date sent: ' + htmlEsc_(longDate_(pay['Date sent'])) : '',
    str_(pay.Reference) ? 'Reference: ' + htmlEsc_(str_(pay.Reference)) : '', hid ? 'Household ID: ' + htmlEsc_(hid) : ''
  ].filter(String);
  const html = mailWrap_(
    '<p>Hi ' + htmlEsc_(name) + ',</p>' +
    '<p>' + (ok ? 'The committee has confirmed your payment. Thank you!'
      : 'The committee has not found the payment you reported yet. Please check the details below and reply to this email so we can sort it out together.') + '</p>' +
    '<p>' + details.join('<br>') + '</p>' +
    '<p>Confirmed so far: ' + htmlEsc_(money_(row.Confirmed)) + '<br>' + (feesSet ? 'Remaining balance: ' + htmlEsc_(money_(row.Balance)) : 'Fees to be announced') +
      (feesSet && num_(row.Balance) > 0 && planSentence_(cfg) ? '<br>' + htmlEsc_(planSentence_(cfg)) : '') + '</p>' +
    linkButton_(link, 'Open the reunion website') +
    codeBox_([
      'Website: <a href="' + htmlEsc_(link) + '" style="word-break:break-all">' + htmlEsc_(link) + '</a>',
      'Family code: <b>' + htmlEsc_(code) + '</b>',
      'To open your registration, use the private link from your registration email, or choose Email my link on the My Registration page.'
    ]), cfg);
  return {
    to: String(row.Email), toName: name, subject: (ok ? 'Payment confirmed' : 'We have not found your payment yet') + ': Lewis Family Reunion 2027',
    html: html, text: htmlToText_(html), key: 'receipt:' + pay['Payment ID'] + ':' + st, kind: 'receipt', householdId: String(row['Household ID'] || '')
  };
}

/**
 * Who gets the committee heads-ups (new registration, family change request) when Config notifyCommittee is Yes:
 * Config email, then every valid address in Config notifyTo, lowercased and without repeats. An address that does
 * not look like one is skipped and logged by position only.
 */
function notifyList_(cfg) {
  const out = [];
  const add = a => { a = String(a || '').trim().toLowerCase(); if (a && out.indexOf(a) < 0) out.push(a); };
  if (EMAIL_RE.test(String(cfg.email || '').trim().toLowerCase())) add(cfg.email);
  String(cfg.notifyTo || '').split(/[,;\s]+/).forEach((a, i) => {
    if (!a.trim()) return;
    if (EMAIL_RE.test(a.trim().toLowerCase())) add(a); else console.warn('notifyTo: entry ' + (i + 1) + ' is not an email address');
  });
  return out;
}

/** Heads-up to one committee address (notifyList_) about a new household. Sent when Config notifyCommittee is Yes. */
function committeeEmail_(row, cfg, to) {
  const who = ((row.Preferred || row.First || '') + ' ' + (row.Last || '')).trim(), id = String(row['Household ID'] || '');
  const lines = [
    ['Household', who + (id ? ' (' + id + ')' : '')], ['Branch', row.Branch], ['Adults', row.Adults], ['Children', row.Children], ['Days', row.Days],
    ['From', [row.City, row.State].filter(String).join(', ')], ['Email', row.Email], ['Phone', row.Phone], ['Dietary needs', row.Diet], ['Other needs', row.Needs]
  ].filter(l => String(l[1] == null ? '' : l[1]).trim()).map(l => '<b>' + l[0] + ':</b> ' + htmlEsc_(str_(l[1])));
  const html = mailWrap_('<p>A new household registered on the website.</p><p>' + lines.join('<br>') + '</p><p>Details are in the Registrations tab.</p>', cfg);
  return {
    to: String(to || cfg.email), toName: 'Reunion Committee', subject: 'New registration: ' + who, html: html, text: htmlToText_(html),
    key: 'committee:' + id + ':' + String(to || cfg.email).toLowerCase(), kind: 'committee', householdId: id
  };
}

/* ---------------- operator tests (run from the editor or the menu) ---------------- */

/**
 * Menu "Send me a test email" / editor: sends a sample registration email to the person running it through the
 * full chain and logs the route. testSendMail('mailapp') skips Brevo so the Gmail fallback can be checked.
 */
function testSendMail(mode) {
  const cfg = config_(), me = Session.getEffectiveUser().getEmail();
  const row = { 'Household ID': 'H-TEST', First: 'Test', Last: 'Lewis', Email: me, Adults: 2, Children: 1, Attendees: 'Test Lewis · Adult\nCousin Lewis · Adult\nLittle Lewis · Child · 7' };
  const msg = linkEmail_(row, cfg, newToken_(), false);
  msg.subject = '[Test] ' + msg.subject; msg.key = 'test:' + Utilities.getUuid(); msg.kind = 'test';
  const res = sendMail_(msg, cfg, { skipBrevo: mode === 'mailapp' });
  console.log('Test email to ' + me + ': ' + (res.ok ? 'sent via ' + res.via : 'not sent') + (res.error ? ' (' + res.error + ')' : '') + '. The link in it leads nowhere; only the email itself is being tested.');
  return res;
}

/** Forces one row into MailQueue (no Brevo, no MailApp), then runs drainMailQueue() and logs the row before and after. */
function testEnqueue() {
  const cfg = config_(), me = Session.getEffectiveUser().getEmail();
  const html = mailWrap_('<p>This email waited in the MailQueue tab and was sent by drainMailQueue().</p>', cfg);
  const msg = { to: me, toName: 'Test', subject: '[Test] Queued mail: Lewis Family Reunion 2027', html: html, text: htmlToText_(html), key: 'test:' + Utilities.getUuid(), kind: 'test', householdId: '' };
  const before = sendMail_(msg, cfg, { skipBrevo: true, skipMailApp: true });
  const find = () => rows_(TAB.mail).find(r => r.Key === msg.key);
  const q = find();
  console.log('Before drain: ' + JSON.stringify(before) + '; row status ' + (q ? q.Status : 'missing'));
  drainMailQueue();
  const a = find();
  console.log('After drain: ' + (a ? a.Status + (a.Via ? ' via ' + a.Via : '') + (a['Last error'] ? ' (' + a['Last error'] + ')' : '') : 'row missing'));
}

/**
 * Appends an approved Updates row with its own ID and Audience "test" (goes only to the Config email), runs sendUpdates() for
 * that row alone (other Approved rows wait for the trigger or the menu), and logs its MailQueue row.
 */
function testUpdate() {
  const sh = updatesSheet_(), H = headers_(sh), id = 'U-TEST-' + Utilities.getUuid().replace(/-/g, '').slice(0, 6).toUpperCase();
  const data = { ID: id, Created: new Date(), Subject: 'Test update', Notes: 'test', Draft: 'This is a test update from the committee.\n\nNothing to do.', Approved: true, Audience: 'test' };
  // The checkbox validation makes Sheets treat rows 2-200 as used, so appendRow would land at row 201. Use the first empty row.
  writeRow_(sh, H, firstEmptyRow_(sh, H), data);
  sendUpdates(id);
  const row = rows_(TAB.mail).filter(r => String(r.Key).indexOf('update:' + id + ':') === 0).slice(-1)[0];
  console.log('Test update ' + id + ': MailQueue row is ' + (row ? row.To + ' | ' + row.Subject + ' | ' + row.Status : 'missing') + '. The Updates row shows Sent at, Sent 1.');
}

function findByToken_(token) {
  token = String(token || '');
  if (token.length < 32) return null;
  const h = hash_(token), sh = sheet_(TAB.reg), H = headers_(sh), all = sh.getDataRange().getValues();
  for (let i = 1; i < all.length; i++) {
    if (all[i][H.col['Token hash']] === h) return { index: i + 1, row: rowAt_(sh, H, i + 1) };
  }
  return null;
}

function agenda_() {
  const days = [];
  rows_(TAB.agenda).forEach(r => {
    if (!r.Day && !r.What) return;
    // Sheets turns a typed "July 2" into a date; show it as text again ("July 2"), never a raw timestamp.
    const date = r.Date instanceof Date ? Utilities.formatDate(r.Date, Session.getScriptTimeZone() || 'America/Los_Angeles', 'MMMM d') : String(r.Date || '');
    let d = days.find(x => x.title === String(r.Day) && x.date === date);
    if (!d) { d = { title: String(r.Day), date: date, items: [] }; days.push(d); }
    d.items.push({ time: String(r.Time || ''), what: String(r.What || ''), where: String(r.Where || '') });
  });
  return { days };
}

/** The Config tab as { key: value }, with CONFIG_DEFAULTS filled in where a row is missing or blank. */
function config_() {
  const out = {};
  rows_(TAB.cfg).forEach(r => { if (r.Key) out[String(r.Key).trim()] = r.Value; });
  Object.keys(CONFIG_DEFAULTS).forEach(k => { if (out[k] === undefined || String(out[k]).trim() === '') out[k] = CONFIG_DEFAULTS[k]; });
  return out;
}

function photoFolder_(cfg) {
  const id = String(cfg.photoFolderId || '');
  if (id) { try { return DriveApp.getFolderById(id); } catch (err) {} }
  const ss = SpreadsheetApp.getActive(), parents = DriveApp.getFileById(ss.getId()).getParents();
  const parent = parents.hasNext() ? parents.next() : DriveApp.getRootFolder();
  const folder = parent.createFolder('Lewis Reunion 2027 — Shared Photos');
  const sh = sheet_(TAB.cfg), all = sh.getDataRange().getValues();
  for (let i = 1; i < all.length; i++) if (all[i][0] === 'photoFolderId') { sh.getRange(i + 1, 2).setValue(folder.getId()); return folder; }
  sh.appendRow(['photoFolderId', folder.getId(), 'Filled in automatically by setup()']);
  return folder;
}

/** The photo folder if setup has made one; never creates anything. */
function existingPhotoFolder_(cfg) {
  const id = String(cfg.photoFolderId || '').trim();
  if (!id) return null;
  try { return DriveApp.getFolderById(id); } catch (err) { return null; }
}

/* What open registration lets through without the family code: registering, and the household's own registration (found
   by its private token, or a fresh link emailed to its own address). Nothing here shows another household or the family pages. */
const REG_OPEN_ACTIONS = ['register', 'mine', 'report', 'resend', 'request'];
/** Config openRegistration: Yes (the default) = no family code needed to register. */
function regOpen_(cfg) { return yes_(cfg.openRegistration); }

/** The family code check. Capitals never matter. familyCode is the code links are built with; familyCodeAlso lists more
    codes (comma-separated) that open the same pages, e.g. a shorter one people remember. */
function codeOk_(code, cfg) {
  const got = String(code || '').trim().toLowerCase();
  if (!got) return false;
  const ok = [cfg.familyCode].concat(String(cfg.familyCodeAlso || '').split(','))
    .map(c => String(c || '').trim().toLowerCase()).filter(Boolean);
  return ok.indexOf(got) >= 0;
}

function sheet_(name) {
  const sh = SpreadsheetApp.getActive().getSheetByName(name);
  if (!sh) throw new Error('Missing tab: ' + name);
  return sh;
}
function headers_(sh) {
  const names = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
  const col = {}; names.forEach((n, i) => { if (n) col[n] = i; });
  return { names, col };
}
function rows_(name) {
  const sh = sheet_(name), all = sh.getDataRange().getValues();
  if (all.length < 2) return [];
  const head = all[0].map(String);
  return all.slice(1).map(r => { const o = {}; head.forEach((h, i) => { if (h) o[h] = r[i]; }); return o; });
}
function rowAt_(sh, H, index) {
  const vals = sh.getRange(index, 1, 1, H.names.length).getValues()[0], o = {};
  H.names.forEach((n, i) => { if (n) o[n] = vals[i]; });
  return o;
}
/** First row below the header whose ID and Subject (or the first two columns) are blank; the row after the last one when none. */
function firstEmptyRow_(sh, H) {
  const last = sh.getLastRow();
  if (last < 2) return 2;
  const a = H.col.ID !== undefined ? H.col.ID : 0, b = H.col.Subject !== undefined ? H.col.Subject : 1;
  const vals = sh.getRange(2, 1, last - 1, H.names.length).getValues();
  for (let i = 0; i < vals.length; i++) if (String(vals[i][a] || '') === '' && String(vals[i][b] || '') === '') return i + 2;
  return last + 1;
}
function writeRow_(sh, H, index, obj) {
  sh.getRange(index, 1, 1, H.names.length).setValues([H.names.map(n => cell_(obj[n] !== undefined ? obj[n] : ''))]);
}
function locked_(fn) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(25000)) return { ok: false, error: 'busy', message: 'Lots of cousins at once! Please try again in a moment.' };
  try { return fn(); } finally { lock.releaseLock(); }
}
function out_(obj) { return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON); }

/** A Household ID as letters and digits only, so "h-1a2b3c4d", "H1A2B3C4D" and "H-1A2B3C4D " all mean the same household. */
function idKey_(v) { return str_(v).toUpperCase().replace(/[^A-Z0-9]/g, ''); }
/** The one registration whose Household ID matches v once case, spaces and the dash are ignored, or null. */
function regByLooseId_(v, regs) {
  const k = idKey_(v);
  if (!k) return null;
  const hits = regs.filter(x => idKey_(x['Household ID']) === k);
  return hits.length === 1 ? hits[0] : null;
}

/** Trims, caps length, and stops text from being read as a spreadsheet formula. */
function clean_(v, max) {
  let s = String(v == null ? '' : v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim().slice(0, max || 200);
  if (/^[=+\-@\t\r|]/.test(s)) s = "'" + s;
  return s;
}
/** A value that is safe to put in a cell. clean_ guards what a visitor types, but a name read back from the Sheet has lost
    its leading apostrophe; written again as it is, "=IMAGE(...)" would run as a formula and could send family data elsewhere.
    Every write of text that came out of the Sheet (MailQueue rows, the Payments "Household", a rewritten row, the Money tab)
    goes through this. */
function cell_(v) { return typeof v === 'string' && /^[=+\-@\t\r|]/.test(v) ? "'" + v : v; }
function str_(v) { return v instanceof Date ? iso_(v) : String(v == null ? '' : v).replace(/^'/, ''); }
function num_(v) { return v === '' || v === null || v === undefined || isNaN(Number(v)) ? null : Number(v); }
function yes_(v) { return v === true || /^(yes|true|y|1)$/i.test(String(v).trim()); }
function iso_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, Session.getScriptTimeZone() || 'America/Los_Angeles', 'yyyy-MM-dd');
  return String(v == null ? '' : v).replace(/^'/, '').slice(0, 10);
}
/** A band key from a plain-number age, else from a band key or short label, else from a looser age, else from the old Adult/Child word. */
function bandOf_(band, age) {
  const a = str_(age).trim();
  // Fees go by age. An age given as a plain number decides the group, whatever group came with it; "6 months" does not, so the group is used.
  if (/^\d{1,3}$/.test(a) && Number(a) < 130) return FEE_BANDS.filter(x => Number(a) >= x.min)[0].key;
  const b = str_(band).trim(), hit = FEE_BANDS.filter(x => x.key === b || x.short === b)[0];
  if (hit) return hit.key;
  const n = parseInt(a, 10);
  if (!isNaN(n) && n >= 0 && n < 130) return FEE_BANDS.filter(x => n >= x.min)[0].key;
  return /child/i.test(b) ? 'c4' : 'a23';
}
function bandShort_(key) { return (FEE_BANDS.filter(b => b.key === key)[0] || FEE_BANDS[0]).short; }
function adultBand_(key) { return key === 'a23' || key === 'y16'; }   // the Adults column counts 16 and over
/** { a23: 245, ... } from Config, or null until every band has a number. */
function feesOf_(cfg) {
  const f = {};
  for (let i = 0; i < FEE_BANDS.length; i++) { const v = num_(cfg[FEE_BANDS[i].cfg]); if (v === null) return null; f[FEE_BANDS[i].key] = v; }
  return f;
}
/** The Attendees cell ("name · band · age · shirt · diet" per line) as objects, each with a band key. */
function parseAttendees_(cell) {
  return str_(cell).split('\n').filter(l => l.trim()).map(l => {
    const f = l.split(' · ');
    return { name: f[0] || '', band: bandOf_(f[1], f[2]), age: f[2] || '', shirt: f[3] || '', diet: f[4] || '' };
  });
}
function bandCounts_(att) { const c = {}; FEE_BANDS.forEach(b => { c[b.key] = 0; }); att.forEach(a => { c[a.band] = (c[a.band] || 0) + 1; }); return c; }
/** Total fee for a household's attendees, or null when fees are not set. */
function dueFor_(att, fees) { return fees ? cents_(att.reduce((t, a) => t + (fees[a.band] || 0), 0)) : null; }
function nights_(a, d) {
  const x = new Date(a + 'T12:00:00'), y = new Date(d + 'T12:00:00'), n = Math.round((y - x) / 864e5);
  return isNaN(n) || n < 0 ? 0 : n;
}
/** "Name: Vegan; Name: Gluten-free" for the Diet column, from the per-person choices. Blank when nobody needs anything. */
function dietSummary_(att) { return att.filter(a => a.diet).map(a => a.name + ': ' + a.diet).join('; '); }
function shirtSummary_(att) {
  const c = {}; att.forEach(a => { if (a.shirt && a.shirt !== 'No shirt') c[a.shirt] = (c[a.shirt] || 0) + 1; });
  return Object.keys(c).map(k => c[k] + '×' + k).join(', ');
}
/* 32 hex characters (one UUID), printed in the email as eight groups of four. Tokens issued before this change were
   64 characters long; they keep working because findByToken_ compares hashes and only requires 32 or more characters. */
function newToken_() { return Utilities.getUuid().replace(/-/g, ''); }
function hash_(s) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(s), Utilities.Charset.UTF_8)
    .map(b => ('0' + (b & 255).toString(16)).slice(-2)).join('');
}
function htmlEsc_(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

/* ---------------- admin portal ----------------
   The committee's back office (admin/ on the site): sign in with a one-time code sent by email, then every routine job
   (payments, households, committee emails, requests, money, settings) through buttons instead of cell edits. The Sheet is
   still the database and keeps working exactly as before; the portal only calls the helpers above, so a receipt, a balance
   or an update follows the same rules whichever way it was started.
   Tabs: Admins (who may sign in, and at which Level), Audit (one row per change made in the portal), Requests (change
   requests from the committee and from families). Sign-in: adminCode emails a 6-digit code (kept only as a hash in the
   script cache for ADMIN_CODE_MINUTES, burned after ADMIN_CODE_TRIES wrong tries); adminLogin trades it for a session token
   whose hash is a Script Property (adm:<hash>) for ADMIN_SESSION_DAYS. Every admin call checks the session and reads the
   Admins row again, so unticking Active or changing Level takes effect on the next click. A Viewer can read everything and
   change nothing. The session token rides only in the POST body and is never logged; nor is the code. */
const ADMIN_HEADERS = ['Name', 'Email', 'Level', 'Active', 'Last login', 'Notes'];
const AUDIT_HEADERS = ['When', 'Who', 'Level', 'Action', 'Target', 'Detail'];
const REQUEST_HEADERS = ['ID', 'Created', 'Source', 'From', 'Household ID', 'Area', 'Request', 'Status', 'Assigned to', 'Reply', 'Replied', 'Updated'];
const LEVEL_SUPER = 'Super Admin';    // everything an Admin does, plus: the Defaults, and adding or changing a Super Admin
const ADMIN_LEVELS = [LEVEL_SUPER, 'Admin', 'Viewer'];
/* Defaults (section "defaults", at the end): the baseline the back office can go back to. One row per setting the portal may
   change (Type Setting, Key = the Config key) and two per template (Template subject, Template body, Key = its Name). setup
   fills an empty tab from the Config and Templates tabs as they stand, so "the defaults" are the settings on the day this
   shipped. Any Admin can put a setting or a template back to its default; only a Super Admin can change a default. */
const DEFAULT_HEADERS = ['Type', 'Key', 'Default', 'Set by', 'Set on'];
const DEF_SETTING = 'Setting', DEF_TPL_SUBJECT = 'Template subject', DEF_TPL_BODY = 'Template body';
/* Versions (section "versions", at the end): saved copies of every portal setting and every template, for the Super Admin to
   roll back to. One row each: Data is JSON { cfg: { key: text }, tpl: [{ name, subject, body }] }. Kind is Baseline (the first,
   made by setup), Saved (the Super Admin pressed Save) or Automatic (made just before a change, at most one an hour, and
   before every rollback). Only a Super Admin sees or uses them, and nothing about them is sent to anyone else. */
const VERSION_HEADERS = ['ID', 'Saved', 'Saved by', 'Kind', 'Note', 'Data'];
const VERSION_AUTO_KEEP = 60;        // automatic versions kept; older ones are deleted. Baseline and Saved versions are never deleted
const VERSION_AUTO_MS = 3600000;     // at most one automatic version an hour
const VERSION_MAX_CHARS = 45000;     // a cell holds 50,000 characters; a longer copy is kept without the template wording
const VERSION_SHOW = 40;             // versions the portal lists, newest first
/* Audit actions only a Super Admin is shown. Everyone else sees an Admin where the Level says Super Admin. */
const AUDIT_SUPER_ONLY = ['Super Admin set', 'Default changed', 'Defaults set from the current settings', 'Template default changed', 'Version saved'];
const OWNER_ONLY = 'That can only be changed by the site owner.';
const AUDIT_KEEP = 500;              // Audit rows the portal loads for its History screen (the tab keeps them all)
const CFG_SECRET_KEYS = ['familyCode', 'familyCodeAlso'];   // their values are never written to Audit
const REQUEST_AREAS = ['Website', 'Emails', 'Registration', 'Money', 'Other'];
const REQUEST_STATUSES = ['Open', 'In progress', 'Done', 'Won’t do'];
const ADMIN_CODE_MINUTES = 10;       // a sign-in code works this long, once
const ADMIN_CODE_TRIES = 5;          // wrong tries before the code is thrown away
const ADMIN_CODES_PER_HOUR = 5;      // codes one address may ask for in an hour (and at most one a minute)
const ADMIN_SESSION_DAYS = 7;        // a sign-in lasts this long on a device
const REQUESTS_PER_HOUR = 5;         // change requests one household may send in an hour
const ADMIN_GENERIC = { ok: true, message: 'If that address is on the committee list, a sign-in code is on its way. It works for ' + ADMIN_CODE_MINUTES + ' minutes. Check your spam folder too.' };
const GOOGLE_TOKENINFO = 'https://oauth2.googleapis.com/tokeninfo?id_token=';
const GOOGLE_ISSUERS = ['accounts.google.com', 'https://accounts.google.com'];
const GOOGLE_BAD = { ok: false, error: 'login', message: 'Google sign-in did not work. Try again, or use the email code.' };
const ADMIN_BAD_CODE = { ok: false, error: 'login', message: 'That code is not right, or it has expired. Ask for a new one.' };
/* Registrations columns the portal may change. Attendees have their own op (regAttendees) because they decide the fee. */
const ADMIN_REG_FIELDS = ['First', 'Middle', 'Last', 'Preferred', 'Email', 'Phone', 'City', 'State', 'Branch', 'Parents', 'Grandparent', 'Spouse',
  'Arrive', 'Depart', 'Lodging', 'Needs', 'Show on list', REG_OPTOUT];
/* Config rows the portal may change. familyCode, familyCodeAlso, siteUrl, mailFrom and photoFolderId stay Sheet-only: a slip there retires
   every family link or stops all mail. */
const ADMIN_CFG_KEYS = ['feeAdult', 'feeYouth', 'feeChild', 'feeInfant', 'deadline', 'firstPayment', 'secondPayment', 'roomBlock',
  'zelle', 'cashapp', 'venmo', 'paypal', 'verifier', 'notifyCommittee', 'notifyTo', 'treasurerEmail', 'siteLive', 'openRegistration'];
const ADMIN_CFG_FEES = ['feeAdult', 'feeYouth', 'feeChild', 'feeInfant'];
const ADMIN_CFG_DATES = ['deadline', 'firstPayment', 'secondPayment'];
const ADMIN_CFG_YESNO = ['notifyCommittee', 'siteLive', 'openRegistration'];
const EMAIL_RE = /^[a-z0-9][a-z0-9._%+'-]*@[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/;

/** Creates Admins, Audit and Requests (run by setup). An empty Admins tab gets the person running setup as the first Admin. */
function adminTabs_() {
  const had = !!SpreadsheetApp.getActive().getSheetByName(TAB.admins);
  const sh = ensureTab_(TAB.admins, ADMIN_HEADERS);
  if (!had) {
    const c = headers_(sh).col.Active;
    if (c !== undefined) sh.getRange(2, c + 1, 99, 1).setDataValidation(SpreadsheetApp.newDataValidation().requireCheckbox().build());
  }
  levelDropdown_(sh);
  const H = headers_(sh);
  let me = '';
  try { me = str_(Session.getEffectiveUser().getEmail()).trim().toLowerCase(); } catch (err) {}
  if (!rowsIf_(TAB.admins).some(r => str_(r.Email).trim())) {
    if (me) writeRow_(sh, H, firstEmptyRow_(sh, H), { Name: me.split('@')[0], Email: me, Level: LEVEL_SUPER, Active: true, Notes: 'Added by setup' });
  }
  ensureTab_(TAB.audit, AUDIT_HEADERS);
  firstSuper_(sh, H, me);
  const req = ensureTab_(TAB.requests, REQUEST_HEADERS);
  dropdown_(req, 'Status', REQUEST_STATUSES);
  dropdown_(req, 'Area', REQUEST_AREAS);
}

/** The Level dropdown on Admins. A list from before Super Admin existed is replaced; any other rule set by hand is left alone. */
function levelDropdown_(sh) {
  const rg = colRange_(sh, 'Level');
  if (!rg) return;
  const v = rg.getCell(1, 1).getDataValidation();
  if (v) {
    let old = false;
    try { old = v.getCriteriaType() === SpreadsheetApp.DataValidationCriteria.VALUE_IN_LIST && v.getCriteriaValues()[0].indexOf(LEVEL_SUPER) < 0; } catch (err) {}
    if (!old) return;
  }
  rg.setDataValidation(SpreadsheetApp.newDataValidation().setAllowInvalid(true).requireValueInList(ADMIN_LEVELS, true).build());
}

/** Once per project: when nobody on Admins is a Super Admin, the person running setup (for an automatic setup that is the
    owner of the script, because the web app runs as them) becomes one, if they are on the list. The superSeeded Script
    Property stops this from ever happening again, so a later demotion in the Sheet stands. */
function firstSuper_(sh, H, me) {
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty('superSeeded')) return;
  const rows = rowsIf_(TAB.admins);
  if (rows.some(r => str_(r.Email).trim() && levelOf_(r.Level) === LEVEL_SUPER)) { props.setProperty('superSeeded', '1'); return; }
  if (!me || H.col.Level === undefined) return;
  for (let i = 0; i < rows.length; i++) {
    if (str_(rows[i].Email).trim().toLowerCase() !== me) continue;
    sh.getRange(i + 2, H.col.Level + 1).setValue(LEVEL_SUPER);
    props.setProperty('superSeeded', '1');
    audit_({ name: 'Setup', email: '', level: '' }, 'Super Admin set', me, 'The owner of the script became the first Super Admin');
    return;
  }
}

/** Admins "Level" as one of ADMIN_LEVELS. Anything that is not Admin or Super Admin (any capitals or spacing) is a Viewer. */
function levelOf_(v) {
  const k = nameKey_(v).replace(/[^a-z]/g, '');
  return k === 'superadmin' ? LEVEL_SUPER : k === 'admin' ? 'Admin' : 'Viewer';
}

/** The Active Admins row for this address: { index, name, email, level, admin, super }, or null. admin is true for an Admin
    and for a Super Admin (both may change things); super only for a Super Admin. */
function adminFind_(email) {
  email = str_(email).trim().toLowerCase();
  const sh = SpreadsheetApp.getActive().getSheetByName(TAB.admins);
  if (!email || !sh || sh.getLastRow() < 2) return null;
  const H = headers_(sh), all = sh.getRange(2, 1, sh.getLastRow() - 1, H.names.length).getValues();
  for (let i = 0; i < all.length; i++) {
    const r = {}; H.names.forEach((n, j) => { if (n) r[n] = all[i][j]; });
    if (str_(r.Email).trim().toLowerCase() !== email || !yes_(r.Active)) continue;
    const level = levelOf_(r.Level);
    return { index: i + 2, name: str_(r.Name).trim() || email.split('@')[0], email: email, level: level, admin: level !== 'Viewer', super: level === LEVEL_SUPER };
  }
  return null;
}

/** action adminCode: emails a sign-in code to an Active admin. Same answer for every address, rate-limited per address. */
function adminCode_(p, cfg) {
  const email = clean_(p.email, 120).toLowerCase();
  if (!EMAIL_RE.test(email)) return { ok: false, error: 'invalid', message: 'Type the email address the committee has for you.' };
  const cache = CacheService.getScriptCache(), hourKey = 'admrate:' + email, n = Number(cache.get(hourKey)) || 0;
  if (cache.get('admwait:' + email) || n >= ADMIN_CODES_PER_HOUR) return ADMIN_GENERIC;
  cache.put('admwait:' + email, '1', 60);
  cache.put(hourKey, String(n + 1), 3600);
  const a = adminFind_(email);
  if (!a) return ADMIN_GENERIC;
  const code = ('00000' + (parseInt(Utilities.getUuid().replace(/-/g, '').slice(0, 10), 16) % 1000000)).slice(-6);
  cache.put('admcode:' + email, JSON.stringify({ h: hash_(email + ':' + code), t: 0, x: Date.now() + ADMIN_CODE_MINUTES * 60000 }), ADMIN_CODE_MINUTES * 60);
  const html = mailWrap_('<p>Hi ' + htmlEsc_(a.name) + ',</p><p>Your sign-in code for the reunion back office:</p>' +
    codeBox_(['<b style="font-size:24px;letter-spacing:6px">' + code + '</b>']) +
    '<p>It works once, for ' + ADMIN_CODE_MINUTES + ' minutes. If you did not ask for it, you can ignore this email: nobody can sign in without it.</p>', cfg);
  try {
    sendMail_({ to: email, toName: a.name, subject: 'Your sign-in code: Lewis Reunion back office', html: html, text: htmlToText_(html),
      key: 'admin:' + Utilities.getUuid(), kind: 'admin', householdId: '' }, cfg);
  } catch (err) { console.warn('admin code email failed'); }
  return ADMIN_GENERIC;
}

/** action adminLogin (inside locked_, so wrong tries are counted one at a time): a right code gives a session token. */
function adminLogin_(p, cfg) {
  const email = clean_(p.email, 120).toLowerCase(), code = String(p.code || '').replace(/\D/g, '');
  const cache = CacheService.getScriptCache(), k = 'admcode:' + email, raw = cache.get(k);
  if (!raw || code.length !== 6) return ADMIN_BAD_CODE;
  let c = null;
  try { c = JSON.parse(raw); } catch (err) { c = null; }
  if (!c || c.x < Date.now()) { cache.remove(k); return ADMIN_BAD_CODE; }
  if (c.h !== hash_(email + ':' + code)) {
    c.t = (Number(c.t) || 0) + 1;
    if (c.t >= ADMIN_CODE_TRIES) cache.remove(k);
    else cache.put(k, JSON.stringify(c), Math.max(1, Math.round((c.x - Date.now()) / 1000)));
    return ADMIN_BAD_CODE;
  }
  cache.remove(k);
  const a = adminFind_(email);
  if (!a) return ADMIN_BAD_CODE;
  return adminIssue_(a, 'Signed in');
}

/** A new 7-day session for an admin who has just proved who they are (email code or Google). Stores only its hash. */
function adminIssue_(a, how) {
  const token = newToken_(), props = PropertiesService.getScriptProperties(), now = Date.now();
  // Throw away sessions that have run out, so the Script Properties never fill up.
  const all = props.getProperties();
  Object.keys(all).forEach(key => {
    if (key.indexOf('adm:') !== 0) return;
    let s = null;
    try { s = JSON.parse(all[key]); } catch (err) {}
    if (!s || !(s.x > now)) props.deleteProperty(key);
  });
  props.setProperty('adm:' + hash_(token), JSON.stringify({ e: a.email, x: now + ADMIN_SESSION_DAYS * 864e5 }));
  const sh = sheet_(TAB.admins), H = headers_(sh);
  if (H.col['Last login'] !== undefined) sh.getRange(a.index, H.col['Last login'] + 1).setValue(new Date());
  audit_(a, how, a.email, '');
  return { ok: true, session: token, me: { name: a.name, email: a.email, level: a.level } };
}

/** The signed-in admin for a session token, or null when it is unknown, expired, or the Admins row is no longer Active. */
function adminSession_(token) {
  token = String(token || '');
  if (!/^[a-f0-9]{32,64}$/.test(token)) return null;
  const props = PropertiesService.getScriptProperties(), key = 'adm:' + hash_(token), raw = props.getProperty(key);
  if (!raw) return null;
  let s = null;
  try { s = JSON.parse(raw); } catch (err) {}
  if (!s || !(s.x > Date.now())) { props.deleteProperty(key); return null; }
  const a = adminFind_(s.e);
  if (a) a.key = key;
  return a;
}

/** action adminLogout: forgets this session. */
function adminLogout_(p) {
  const token = String(p.session || '');
  if (/^[a-f0-9]{32,64}$/.test(token)) PropertiesService.getScriptProperties().deleteProperty('adm:' + hash_(token));
  return { ok: true };
}

/** The Config googleClientId when it looks like a Google OAuth Client ID, else ''. Public: the page needs it to show the button. */
function googleClientId_(cfg) {
  const id = str_(cfg.googleClientId).trim();
  return /^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/.test(id) ? id : '';
}

/**
 * action adminGoogle { credential } (inside locked_): "Sign in with Google". The credential is the ID token Google gave the
 * page. Google's tokeninfo endpoint checks its signature; this checks it was made for our Client ID, by Google, for a
 * verified address, and has not expired. Then the address must be an active Admins row, as with the email code. The
 * address is shown back only to the person who proved they own it. Neither the token nor Google's answer is logged.
 */
function adminGoogle_(p, cfg) {
  const cid = googleClientId_(cfg);
  if (!cid) return { ok: false, error: 'google', message: 'Google sign-in is not set up yet. Use the email code.' };
  const cred = String(p.credential || '');
  if (cred.length > 4096 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(cred)) return GOOGLE_BAD;
  let info = null;
  try {
    const res = UrlFetchApp.fetch(GOOGLE_TOKENINFO + encodeURIComponent(cred), { muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) return GOOGLE_BAD;
    info = JSON.parse(res.getContentText());
  } catch (err) { console.warn('Google sign-in check failed'); return GOOGLE_BAD; }
  if (!info || info.aud !== cid || GOOGLE_ISSUERS.indexOf(info.iss) < 0 || String(info.email_verified) !== 'true' || !(Number(info.exp) * 1000 > Date.now())) return GOOGLE_BAD;
  const email = String(info.email || '').toLowerCase();
  const a = adminFind_(email);
  if (!a) return { ok: false, error: 'login', message: 'The Google account ' + email + ' is not on the committee list. Ask an Admin to add it under Settings, or sign in with the email code.' };
  return adminIssue_(a, 'Signed in with Google');
}

/** One Audit row: who did what to which row. Never holds a code, a token or a request body. */
function audit_(me, action, target, detail) {
  try {
    const sh = ensureTab_(TAB.audit, AUDIT_HEADERS), H = headers_(sh);
    const data = { When: new Date(), Who: me ? (me.email ? me.name + ' <' + me.email + '>' : str_(me.name)) : '', Level: me ? me.level : '', Action: action, Target: str_(target).slice(0, 200), Detail: str_(detail).slice(0, 1000) };
    sh.appendRow(H.names.map(n => cell_(data[n] !== undefined ? data[n] : '')));
  } catch (err) { console.warn('audit failed: ' + (err && err.message)); }
}

/* Every portal action. write: changes something (refused for a Viewer, and audited). super: only for a Super Admin. lock: runs
   inside locked_. Actions that start their own lock (sendUpdates, drainMailQueue) or wait on the network (the AI draft) run
   outside it. */
const ADMIN_OPS = {
  load: { fn: (p, cfg, me) => adminLoad_(cfg, me) },
  updPreview: { fn: (p, cfg, me) => updPreview_(p, cfg, me) },
  paySet: { write: true, lock: true, fn: (p, cfg, me) => paySet_(p, cfg, me) },
  payAdd: { write: true, lock: true, fn: (p, cfg, me) => payAdd_(p, cfg, me) },
  regEdit: { write: true, lock: true, fn: (p, cfg, me) => regEdit_(p, cfg, me) },
  regAttendees: { write: true, lock: true, fn: (p, cfg, me) => regAttendees_(p, cfg, me) },
  regResend: { write: true, lock: true, fn: (p, cfg, me) => regResend_(p, cfg, me) },
  updSave: { write: true, lock: true, fn: (p, cfg, me) => updSave_(p, cfg, me) },
  updApprove: { write: true, lock: true, fn: (p, cfg, me) => updApprove_(p, cfg, me) },
  updDiscard: { write: true, lock: true, fn: (p, cfg, me) => updDiscard_(p, cfg, me) },
  updSendNow: { write: true, fn: (p, cfg, me) => updSendNow_(p, cfg, me) },
  updTestMe: { write: true, fn: (p, cfg, me) => updTestMe_(p, cfg, me) },
  updDraftAI: { write: true, fn: (p, cfg, me) => updDraftAI_(p, cfg, me) },
  tplSave: { write: true, lock: true, fn: (p, cfg, me) => tplSave_(p, cfg, me) },
  mailRetry: { write: true, lock: true, fn: (p, cfg, me) => mailRetry_(p, cfg, me) },
  mailDrain: { write: true, fn: (p, cfg, me) => mailDrain_(p, cfg, me) },
  contactSave: { write: true, lock: true, fn: (p, cfg, me) => contactSave_(p, cfg, me) },
  reqAdd: { write: true, lock: true, fn: (p, cfg, me) => reqAdd_(p, cfg, me) },
  reqSet: { write: true, lock: true, fn: (p, cfg, me) => reqSet_(p, cfg, me) },
  expSave: { write: true, lock: true, fn: (p, cfg, me) => moneySave_(TAB.exp, p, cfg, me) },
  xferSave: { write: true, lock: true, fn: (p, cfg, me) => moneySave_(TAB.xfer, p, cfg, me) },
  holderSave: { write: true, lock: true, fn: (p, cfg, me) => moneySave_(TAB.holders, p, cfg, me) },
  budgetSet: { write: true, lock: true, fn: (p, cfg, me) => budgetSet_(p, cfg, me) },
  cfgSet: { write: true, lock: true, fn: (p, cfg, me) => cfgSet_(p, cfg, me) },
  cfgReset: { write: true, lock: true, fn: (p, cfg, me) => cfgReset_(p, cfg, me) },
  cfgResetAll: { write: true, lock: true, fn: (p, cfg, me) => cfgResetAll_(p, cfg, me) },
  tplReset: { write: true, lock: true, fn: (p, cfg, me) => tplReset_(p, cfg, me) },
  defSet: { write: true, super: true, lock: true, fn: (p, cfg, me) => defSet_(p, cfg, me) },
  defAdopt: { write: true, super: true, lock: true, fn: (p, cfg, me) => defAdopt_(p, cfg, me) },
  tplDefault: { write: true, super: true, lock: true, fn: (p, cfg, me) => tplDefault_(p, cfg, me) },
  verSave: { write: true, super: true, lock: true, fn: (p, cfg, me) => verSave_(p, cfg, me) },
  verRestore: { write: true, super: true, lock: true, fn: (p, cfg, me) => verRestore_(p, cfg, me) },
  entryVisible: { write: true, lock: true, fn: (p, cfg, me) => entryVisible_(p, cfg, me) },
  entryAdd: { write: true, lock: true, fn: (p, cfg, me) => entryAdd_(p, cfg, me) },
  regAdd: { write: true, lock: true, fn: (p, cfg, me) => regAdd_(p, cfg, me) },
  dataSave: { write: true, lock: true, fn: (p, cfg, me) => dataSave_(p, cfg, me) },
  dataRemove: { write: true, lock: true, fn: (p, cfg, me) => dataRemove_(p, cfg, me) },
  adminSave: { write: true, lock: true, fn: (p, cfg, me) => adminSave_(p, cfg, me) }
};

/** action admin: { session, op, ... }. Checks the session and the Level, then runs the op. */
function adminHandle_(p, cfg) {
  const me = adminSession_(p.session);
  if (!me) return { ok: false, error: 'session', message: 'Please sign in again.' };
  const op = Object.prototype.hasOwnProperty.call(ADMIN_OPS, p.op) ? ADMIN_OPS[p.op] : null;
  if (!op) return { ok: false, error: 'unknown_op', message: 'This page is out of date. Please reload it.' };
  if (op.write && !me.admin) return { ok: false, error: 'level', message: 'Your access is view only. Ask an Admin to make this change.' };
  if (op.super && !me.super) return { ok: false, error: 'level', message: OWNER_ONLY };
  return op.lock ? locked_(() => op.fn(p, cfg, me)) : op.fn(p, cfg, me);
}

/* ---------- reading ---------- */

/** A cell as JSON: a date with no time of day becomes yyyy-mm-dd, any other date an ISO time, text loses its guard apostrophe. */
function plain_(v) {
  if (v instanceof Date) {
    if (isNaN(v)) return '';
    const tz = Session.getScriptTimeZone() || 'America/Los_Angeles';
    return Utilities.formatDate(v, tz, 'HH:mm:ss') === '00:00:00' ? Utilities.formatDate(v, tz, 'yyyy-MM-dd') : v.toISOString();
  }
  return typeof v === 'string' ? v.replace(/^'/, '') : v;
}
/** A tab's rows as plain objects with _row (the sheet row number), leaving out the columns in skip. [] when the tab is missing. */
function plainRows_(name, skip) {
  const sh = SpreadsheetApp.getActive().getSheetByName(name);
  if (!sh || sh.getLastRow() < 2) return [];
  const all = sh.getDataRange().getValues(), head = all[0].map(String);
  return all.slice(1).map((r, i) => {
    const o = { _row: i + 2 };
    head.forEach((h, j) => { if (h && (!skip || skip.indexOf(h) < 0)) o[h] = plain_(r[j]); });
    return o;
  });
}
/** The last n MailQueue rows without the Html and Text columns (they can be large), newest first, and the count per Status. */
function mailLog_(n) {
  const sh = SpreadsheetApp.getActive().getSheetByName(TAB.mail), out = { rows: [], counts: {} };
  if (!sh || sh.getLastRow() < 2) return out;
  const H = headers_(sh), last = sh.getLastRow(), first = Math.max(2, last - n + 1);
  if (H.col.Status !== undefined) sh.getRange(2, H.col.Status + 1, last - 1, 1).getValues().forEach(r => {
    const s = str_(r[0]).trim() || 'Blank'; out.counts[s] = (out.counts[s] || 0) + 1;
  });
  const cols = MAIL_HEADERS.filter(h => h !== 'Html' && h !== 'Text' && H.col[h] !== undefined);
  const vals = {};
  cols.forEach(h => { vals[h] = sh.getRange(first, H.col[h] + 1, last - first + 1, 1).getValues(); });
  for (let i = last - first; i >= 0; i--) {
    const o = { _row: first + i };
    cols.forEach(h => { o[h] = plain_(vals[h][i][0]); });
    out.rows.push(o);
  }
  return out;
}

/** op load: everything the portal shows, in one round trip. The registration token hash never leaves the Sheet. */
function adminLoad_(cfg, me) {
  const regs = plainRows_(TAB.reg, ['Token hash']).filter(r => str_(r['Household ID']).trim());
  const auditRows = plainRows_(TAB.audit);
  // Only a Super Admin is shown that the level exists: for everyone else those lines are left out and the Level reads Admin.
  const seen = me.super ? auditRows : auditRows.filter(a => AUDIT_SUPER_ONLY.indexOf(str_(a.Action)) < 0).map(a => Object.assign({}, a, {
    Level: str_(a.Level) === LEVEL_SUPER ? 'Admin' : a.Level, Detail: str_(a.Detail).split(LEVEL_SUPER).join('Admin') }));
  const ents = plainRows_(TAB.ent, ['Token hash']).filter(r => str_(r['Entry ID']).trim());
  const cfgOut = {};
  ADMIN_CFG_KEYS.concat(['email', 'siteUrl', 'mailFrom', 'mailFromName']).forEach(k => { cfgOut[k] = plain_(cfg[k] === undefined ? '' : cfg[k]); });
  const branches = [];
  regs.forEach(r => { const b = str_(r.Branch).trim(); if (b && branches.indexOf(b) < 0) branches.push(b); });
  let hasAI = false;
  try { hasAI = !!PropertiesService.getScriptProperties().getProperty('ANTHROPIC_API_KEY'); } catch (err) {}
  return {
    ok: true, me: { name: me.name, email: me.email, level: me.level }, now: new Date().toISOString(),
    regs: regs, pays: plainRows_(TAB.pay), updates: plainRows_(TAB.updates).filter(u => str_(u.ID).trim() || str_(u.Subject).trim() || str_(u.Draft).trim() || str_(u.Notes).trim()),
    templates: plainRows_(TAB.tpl).filter(t => str_(t.Name).trim()), contacts: plainRows_(TAB.contacts).filter(c => str_(c.Email).trim() || str_(c.First).trim() || str_(c.Last).trim()),
    requests: plainRows_(TAB.requests).filter(r => str_(r.Request).trim()),
    holders: plainRows_(TAB.holders).filter(h => str_(h.Name).trim()), expenses: plainRows_(TAB.exp).filter(x => str_(x.What).trim() || num_(x.Amount) !== null),
    transfers: plainRows_(TAB.xfer).filter(x => num_(x.Amount) !== null), budget: plainRows_(TAB.budget).filter(b => str_(b.Category).trim()),
    entries: ents.slice(-300).reverse(), data: dataOut_(), mail: mailLog_(200), audit: seen.slice(-AUDIT_KEEP).reverse(), auditTotal: seen.length,
    defaults: defaultsOut_(), cfgLast: cfgLast_(auditRows), adminLink: adminLink_(cfg), versions: me.super ? versionsOut_(cfg) : undefined,
    admins: me.admin ? plainRows_(TAB.admins).filter(a => str_(a.Email).trim()).map(a => {
      if (me.super || levelOf_(a.Level) !== LEVEL_SUPER) return a;
      return Object.assign({}, a, { Level: 'Admin', _owner: true });   // the owner reads as an Admin whose row cannot be edited
    }) : [],
    money: JSON.parse(JSON.stringify(moneyData_(cfg), (k, v) => k === 'Token hash' ? undefined : v)),
    cfg: cfgOut, familyLink: me.admin ? familyLink_(cfg) : '', hasAI: hasAI,
    lists: {
      audiences: UPDATE_AUDIENCES.filter(a => a !== 'test').concat(['test']), branches: branches, mergeFields: Object.keys(MERGE_FIELDS), householdFields: HOUSEHOLD_FIELDS,
      payMethods: PAY_METHODS, payStatuses: PAY_STATUSES, expenseStatuses: EXPENSE_STATUSES, requestAreas: REQUEST_AREAS, requestStatuses: REQUEST_STATUSES,
      levels: me.super ? ADMIN_LEVELS : ADMIN_LEVELS.filter(l => l !== LEVEL_SUPER), cfgKeys: ADMIN_CFG_KEYS, regFields: ADMIN_REG_FIELDS, notes: CONFIG_NOTES,
      bands: FEE_BANDS.map(b => ({ key: b.key, label: b.label, short: b.short, min: b.min, fee: num_(cfg[b.cfg]) })), days: DAY_LABELS,
      tplReserved: [TPL_REG_THANKS, TPL_REG_NEXT], entryTypes: TYPES, dataTabs: DATA_TABS
    }
  };
}

/* ---------- finding rows ---------- */

/** The sheet row for an op: by its ID when the client has one, else by the row number it loaded, but only when that row still
    has no ID and still matches what the client saw (match: { header: value }), so a row that moved is never changed by mistake. */
function adminRow_(sh, H, idHeader, id, row, match) {
  const last = sh.getLastRow();
  id = str_(id).trim();
  if (id && H.col[idHeader] !== undefined) {
    if (last < 2) return -1;
    const vals = sh.getRange(2, H.col[idHeader] + 1, last - 1, 1).getValues();
    for (let i = 0; i < vals.length; i++) if (str_(vals[i][0]).trim() === id) return i + 2;
    return -1;
  }
  row = Number(row);
  if (!(row >= 2 && row <= last)) return -1;
  const r = rowAt_(sh, H, row);
  if (H.col[idHeader] !== undefined && str_(r[idHeader]).trim()) return -1;
  const m = match && typeof match === 'object' ? match : {};
  const keys = Object.keys(m).filter(k => H.col[k] !== undefined);
  if (!keys.length) return -1;
  return keys.every(k => String(plain_(r[k])).trim() === String(m[k] == null ? '' : m[k]).trim()) ? row : -1;
}
const MOVED = { ok: false, error: 'moved', message: 'That row has changed in the Sheet since this page loaded. Press Reload and try again.' };

/** The Registrations row index for a Household ID (exact, then the loose match used on Payments), or -1. */
function regIndex_(sh, H, id) {
  const last = sh.getLastRow(), want = str_(id).trim();
  if (!want || last < 2) return -1;
  const vals = sh.getRange(2, H.col['Household ID'] + 1, last - 1, 1).getValues();
  for (let i = 0; i < vals.length; i++) if (str_(vals[i][0]).trim() === want) return i + 2;
  for (let i = 0; i < vals.length; i++) if (idKey_(vals[i][0]) && idKey_(vals[i][0]) === idKey_(want)) return i + 2;
  return -1;
}
function regOut_(sh, H, index) { const r = rowAt_(sh, H, index), o = { _row: index }; Object.keys(r).forEach(k => { if (k !== 'Token hash') o[k] = plain_(r[k]); }); return o; }
function rowOut_(sh, H, index) { const r = rowAt_(sh, H, index), o = { _row: index }; Object.keys(r).forEach(k => { o[k] = plain_(r[k]); }); return o; }
function isoDay_(v) { const s = clean_(v, 10); return /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(new Date(s + 'T12:00:00')) ? s : null; }

/* ---------- payments ---------- */

/** op paySet { paymentId | row + match, status, email }: sets the Status the way a committee edit would, then sends the receipt
    (script writes do not fire onPaymentsEdit). email false records the status without emailing the household. */
function paySet_(p, cfg, me) {
  const st = String(p.status || '');
  if (PAY_STATUSES.indexOf(st) < 0) return { ok: false, error: 'invalid', message: 'Unknown status.' };
  ensureTab_(TAB.pay, ['Payment ID', 'Receipt sent', PAY_RECEIVED_BY, 'Confirmed on', 'Confirmed by']);
  const sh = sheet_(TAB.pay), H = headers_(sh), r = adminRow_(sh, H, 'Payment ID', p.paymentId, p.row, p.match);
  if (r < 0) return MOVED;
  const before = rowAt_(sh, H, r), was = str_(before.Status).trim() || 'Reported';
  if (was === st) return { ok: true, payment: rowOut_(sh, H, r), message: 'It was already ' + st + '.' };
  sh.getRange(r, H.col.Status + 1).setValue(st);
  if (st !== 'Reported') {
    sh.getRange(r, H.col['Confirmed on'] + 1).setValue(new Date());
    sh.getRange(r, H.col['Confirmed by'] + 1).setValue(cell_(me.name));
  }
  if (!str_(before['Payment ID']).trim()) sh.getRange(r, H.col['Payment ID'] + 1).setValue('P-' + Utilities.getUuid().slice(0, 8).toUpperCase());
  fillPayments_(sh, r, r);
  let note = '';
  if (st === 'Reported') recompute_();
  else if (p.email === false) {
    sh.getRange(r, H.col['Receipt sent'] + 1).setValue(st + ' · ' + new Date().toISOString() + ' · not emailed (portal)');
    recompute_(); note = 'No email was sent.';
  } else {
    paymentReceipts_(sh, r, r);
    const sent = str_(rowAt_(sh, H, r)['Receipt sent']);
    note = sent.indexOf(st) === 0 ? 'The household was emailed.' : 'No email went out: check that the payment has a Household ID with an email.';
  }
  const after = rowAt_(sh, H, r);
  audit_(me, 'Payment ' + st, str_(after['Payment ID']), payWho_(after) + ', ' + money_(after.Amount) + ' (was ' + was + '). ' + note);
  return { ok: true, payment: rowOut_(sh, H, r), message: note };
}

/** op payAdd: a payment the committee received by hand (cash, a check, a transfer nobody reported). */
function payAdd_(p, cfg, me) {
  const f = p.payment || {}, amount = Math.round(Number(f.amount) * 100) / 100, st = PAY_STATUSES.indexOf(f.status) >= 0 ? f.status : 'Confirmed';
  if (!(amount > 0 && amount < 100000)) return { ok: false, error: 'invalid', message: 'Enter the amount.' };
  const rs = sheet_(TAB.reg), RH = headers_(rs), ri = regIndex_(rs, RH, f.householdId);
  if (ri < 0) return { ok: false, error: 'invalid', message: 'Pick the household this payment is from.' };
  const reg = rowAt_(rs, RH, ri), date = f.date ? isoDay_(f.date) : '';
  if (date === null) return { ok: false, error: 'invalid', message: 'The date should look like 2026-12-15.' };
  ensureTab_(TAB.pay, ['Payment ID', 'Receipt sent', PAY_RECEIVED_BY]);
  const sh = sheet_(TAB.pay), H = headers_(sh), now = new Date();
  const data = {
    'Payment ID': 'P-' + Utilities.getUuid().slice(0, 8).toUpperCase(), 'Household ID': str_(reg['Household ID']),
    'Household': clean_(str_(reg.Preferred || reg.First) + ' ' + str_(reg.Last), 130), 'Reported': now, 'Amount': amount,
    'Method': clean_(f.method, 40), 'Date sent': date, 'Reference': clean_(f.ref, 80), 'Note': clean_((f.note ? f.note + ' · ' : '') + 'Recorded by ' + me.name, 300), 'Status': st
  };
  data[PAY_RECEIVED_BY] = clean_(f.receivedBy, 80) || holderFor_(data.Method, rowsIf_(TAB.holders));
  if (st !== 'Reported') { data['Confirmed on'] = now; data['Confirmed by'] = clean_(me.name, 80); }
  if (st !== 'Reported' && f.email === false) data['Receipt sent'] = st + ' · ' + now.toISOString() + ' · not emailed (portal)';
  sh.appendRow(H.names.map(n => data[n] !== undefined ? data[n] : ''));
  const r = sh.getLastRow();
  sh.getRange(r, H.col['Date sent'] + 1).setNumberFormat('@').setValue(date);
  if (st !== 'Reported' && f.email !== false) paymentReceipts_(sh, r, r); else recompute_();
  audit_(me, 'Payment recorded', data['Payment ID'], data.Household + ', ' + money_(amount) + ' ' + data.Method + ', ' + st + (f.email === false ? ', not emailed' : ''));
  return { ok: true, payment: rowOut_(sh, H, r), reg: regOut_(rs, RH, ri) };
}

/* ---------- households ---------- */

/** Attendees as register_ keeps them: [{ name, band, age, shirt, diet }], at most 30, nameless ones dropped. */
function attendees_(list) {
  return (Array.isArray(list) ? list : []).slice(0, 30).map(a => ({
    name: clean_(a.name, 80), band: bandOf_(a.ageBand || a.band, clean_(a.age, 10)), age: clean_(a.age, 10), shirt: clean_(a.shirt, 12),
    diet: /^none$/i.test(clean_(a.diet, 40)) ? '' : clean_(a.diet, 40)
  })).filter(a => a.name);
}
/** The Registrations cells that follow from the attendees. */
function attendeeCells_(att) {
  return {
    'Adults': att.filter(a => adultBand_(a.band)).length, 'Children': att.filter(a => !adultBand_(a.band)).length,
    'Attendees': att.map(a => [a.name, bandShort_(a.band), a.age, a.shirt, a.diet].join(' · ')).join('\n'),
    'Shirt sizes': shirtSummary_(att), 'Diet': dietSummary_(att)
  };
}

/** op regEdit { householdId, fields }: changes the ADMIN_REG_FIELDS columns given, and Days when fields.days is a list of day keys. */
function regEdit_(p, cfg, me) {
  const sh = sheet_(TAB.reg), H = headers_(sh), r = regIndex_(sh, H, p.householdId);
  if (r < 0) return MOVED;
  const f = p.fields || {}, cur = rowAt_(sh, H, r), set = {}, changed = [];
  for (const k of Object.keys(f)) {
    if (k === 'days') continue;
    if (ADMIN_REG_FIELDS.indexOf(k) < 0 || H.col[k] === undefined) continue;
    let v = clean_(f[k], k === 'Needs' ? 1000 : 200);
    if (k === 'Email') {
      v = v.toLowerCase();
      if (!EMAIL_RE.test(v)) return { ok: false, error: 'invalid', message: 'That email address does not look right.' };
      const dupe = rows_(TAB.reg).some((x, i) => i + 2 !== r && str_(x.Email).trim().toLowerCase() === v);
      if (dupe) return { ok: false, error: 'invalid', message: 'Another household already uses that email. Each household needs its own.' };
    }
    if ((k === 'First' || k === 'Last') && !v) return { ok: false, error: 'invalid', message: 'First and last name cannot be blank.' };
    if (k === 'Arrive' || k === 'Depart') { if (v && !isoDay_(v)) return { ok: false, error: 'invalid', message: k + ' should look like 2027-07-02.' }; }
    if (k === 'Show on list') v = yes_(v) ? 'Yes' : 'No';
    if (k === REG_OPTOUT) v = yes_(v) ? 'Yes' : '';
    if (String(plain_(cur[k])).trim() !== String(v).replace(/^'/, '').trim()) { set[k] = v; changed.push(k); }
  }
  if (Array.isArray(f.days)) {
    const days = f.days.filter(d => DAY_LABELS[d]);
    if (!days.length) return { ok: false, error: 'invalid', message: 'Pick at least one day.' };
    const v = days.map(d => DAY_LABELS[d]).join(', ');
    if (H.col.Days !== undefined && str_(cur.Days) !== v) { set.Days = v; changed.push('Days'); }
  }
  if (!changed.length) return { ok: true, reg: regOut_(sh, H, r), message: 'Nothing changed.' };
  Object.keys(set).forEach(k => {
    const c = sh.getRange(r, H.col[k] + 1);
    if (k === 'Arrive' || k === 'Depart') c.setNumberFormat('@');
    c.setValue(set[k]);
  });
  if ((set.Arrive !== undefined || set.Depart !== undefined) && H.col.Nights !== undefined) {
    const a = set.Arrive !== undefined ? set.Arrive : iso_(cur.Arrive), d = set.Depart !== undefined ? set.Depart : iso_(cur.Depart);
    sh.getRange(r, H.col.Nights + 1).setValue(nights_(a, d));
  }
  if (H.col.Updated !== undefined) sh.getRange(r, H.col.Updated + 1).setValue(new Date());
  recompute_();
  audit_(me, 'Household changed', str_(cur['Household ID']), changed.join(', '));
  return { ok: true, reg: regOut_(sh, H, r) };
}

/** op regAttendees { householdId, attendees }: who is coming. Rewrites the same cells register_ does, then the balances. */
function regAttendees_(p, cfg, me) {
  const sh = sheet_(TAB.reg), H = headers_(sh), r = regIndex_(sh, H, p.householdId);
  if (r < 0) return MOVED;
  const att = attendees_(p.attendees);
  if (!att.length) return { ok: false, error: 'invalid', message: 'A household needs at least one person attending.' };
  const cells = attendeeCells_(att);
  Object.keys(cells).forEach(k => { if (H.col[k] !== undefined) sh.getRange(r, H.col[k] + 1).setValue(cell_(cells[k])); });
  if (H.col.Updated !== undefined) sh.getRange(r, H.col.Updated + 1).setValue(new Date());
  recompute_();
  const out = regOut_(sh, H, r);
  audit_(me, 'Attendees changed', str_(out['Household ID']), att.length + (att.length === 1 ? ' person' : ' people') + (out.Due !== '' ? ', due ' + money_(out.Due) : ''));
  return { ok: true, reg: out };
}

/** op regResend { householdId }: a fresh private link by email (older links stop working), or the plain receipt before launch. */
function regResend_(p, cfg, me) {
  const sh = sheet_(TAB.reg), H = headers_(sh), r = regIndex_(sh, H, p.householdId);
  if (r < 0) return MOVED;
  const row = rowAt_(sh, H, r);
  if (!str_(row.Email).trim()) return { ok: false, error: 'invalid', message: 'This household has no email address.' };
  const res = sendLink_(row, cfg, true), live = yes_(cfg.siteLive);
  audit_(me, live ? 'Sent a new private link' : 'Sent the registration email again', str_(row['Household ID']), res.ok ? 'via ' + res.via : res.error);
  return { ok: res.ok, via: res.via, message: res.ok ? (live ? 'A new private link is on its way. Older links no longer work.' : 'The registration email is on its way.') : 'Not sent: ' + res.error };
}

/* ---------- committee emails ---------- */

/** An update built from what the portal sends (the editor's current words), with its template applied. */
function updFrom_(p) {
  const u = p.update || {};
  return withTemplate_({ ID: str_(u.ID).trim() || 'PREVIEW', Subject: clean_(u.Subject, 300), Draft: clean_(u.Draft, 20000), Template: clean_(u.Template, 120), Audience: clean_(u.Audience, 120) }, rowsIf_(TAB.tpl));
}
/** What would stop this update, as plain sentences ([] when it is ready). */
function updProblems_(upd, aud) {
  const out = [], bad = unknownFields_(upd.Subject, upd.Draft), hh = aud && aud.contacts ? householdFields_(upd.Subject, upd.Draft) : [];
  if (upd.missingTemplate) out.push('There is no template named "' + str_(upd.Template).trim() + '".');
  if (!str_(upd.Draft).trim()) out.push('The email has no words yet.');
  if (bad.length) out.push(unknownText_(bad) + '.');
  if (hh.length) out.push(hh.join(', ') + ' only work for registered households, and this audience includes the Contacts tab.');
  if (!str_(upd.Audience).trim()) out.push('Choose who gets it.');
  else if (aud && !aud.rows.length) out.push(aud.known ? (aud.why || 'Nobody matches this audience yet.') : 'Nobody matches the audience "' + str_(upd.Audience).trim() + '".');
  return out;
}

/** op updPreview { update }: the email as the made-up sample household gets it, how many it would reach, and what stops it. */
function updPreview_(p, cfg, me) {
  const upd = updFrom_(p), aud = str_(upd.Audience).trim() ? audience_(upd.Audience, rowsIf_(TAB.reg), cfg, rowsIf_(TAB.contacts)) : null;
  const problems = updProblems_(upd, aud);
  let msg = null;
  if (str_(upd.Draft).trim()) msg = updateEmail_(sampleRow_(cfg, me.email), upd, cfg);
  return { ok: true, subject: msg ? msg.subject : '', html: msg ? msg.html : '', count: aud ? aud.rows.length : 0, skipped: aud ? aud.skipped : 0, problems: problems };
}

/** op updSave { update: { ID?, _row?, match?, Subject, Notes, Draft, Audience, Template, Send on } }: a new row, or changes to
    one that has not been sent. Any change takes the Approved tick off, so what goes out is always what was approved last. */
function updSave_(p, cfg, me) {
  const u = p.update || {}, sh = updatesSheet_();
  ensureTab_(TAB.updates, ['Template', UPDATE_SEND_ON]);
  const H2 = headers_(sh);
  const data = { Subject: clean_(u.Subject, 300), Notes: clean_(u.Notes, 4000), Draft: clean_(u.Draft, 20000), Audience: clean_(u.Audience, 120).toLowerCase(), Template: clean_(u.Template, 120) };
  const sendOn = u['Send on'] ? isoDay_(u['Send on']) : '';
  if (sendOn === null) return { ok: false, error: 'invalid', message: 'The Send on date should look like 2026-12-15.' };
  data[UPDATE_SEND_ON] = sendOn;
  if (!data.Subject && !data.Draft && !data.Notes && !data.Template) return { ok: false, error: 'invalid', message: 'Add a subject or some words first.' };
  let r;
  if (str_(u.ID).trim() || u._row) {
    r = adminRow_(sh, H2, 'ID', u.ID, u._row, u.match);
    if (r < 0) return MOVED;
    const cur = rowAt_(sh, H2, r);
    if (str_(cur['Sent at']).trim()) return { ok: false, error: 'sent', message: 'This one has been sent (or is sending), so it cannot change. Make a new one.' };
    if (!str_(cur.ID).trim()) data.ID = 'U-' + Utilities.getUuid().slice(0, 8).toUpperCase();
  } else {
    r = firstEmptyRow_(sh, H2);
    data.ID = 'U-' + Utilities.getUuid().slice(0, 8).toUpperCase(); data.Created = new Date();
  }
  data.Approved = false; data.Failed = '';
  Object.keys(data).forEach(k => { if (H2.col[k] !== undefined) sh.getRange(r, H2.col[k] + 1).setValue(data[k]); });
  const out = rowOut_(sh, H2, r);
  audit_(me, data.Created ? 'Email drafted' : 'Email changed', str_(out.ID), str_(out.Subject));
  return { ok: true, update: out };
}

/** op updApprove { ID, approved }: ticks or unticks Approved on an unsent row. Approving checks it first, as sendUpdates would. */
function updApprove_(p, cfg, me) {
  const sh = updatesSheet_(), H = headers_(sh), r = adminRow_(sh, H, 'ID', p.ID, 0, null);
  if (r < 0) return MOVED;
  const cur = rowAt_(sh, H, r);
  if (str_(cur['Sent at']).trim()) return { ok: false, error: 'sent', message: 'This one has been sent (or is sending).' };
  if (p.approved) {
    const upd = withTemplate_(cur, rowsIf_(TAB.tpl)), aud = audience_(upd.Audience, rowsIf_(TAB.reg), cfg, rowsIf_(TAB.contacts)), problems = updProblems_(upd, aud);
    if (problems.length) return { ok: false, error: 'invalid', message: problems.join(' ') };
  }
  sh.getRange(r, H.col.Approved + 1).setValue(!!p.approved);
  const out = rowOut_(sh, H, r), wait = p.approved ? sendOnWait_(cur[UPDATE_SEND_ON], Utilities.formatDate(new Date(), Session.getScriptTimeZone() || 'America/Los_Angeles', 'yyyy-MM-dd')) : '';
  audit_(me, p.approved ? 'Email approved' : 'Email unapproved', str_(out.ID), str_(out.Subject) + ' → ' + str_(out.Audience));
  return { ok: true, update: out, message: p.approved ? (wait ? wait.replace(/^Scheduled: /, 'Approved. It ') + '.' : 'Approved. It goes out at the next 9 am run, or press Send now.') : 'Approval taken off.' };
}

/** op updDiscard { ID | _row + match }: clears an unsent, unapproved draft so its row can be used again. */
function updDiscard_(p, cfg, me) {
  const sh = updatesSheet_(), H = headers_(sh), r = adminRow_(sh, H, 'ID', p.ID, p._row, p.match);
  if (r < 0) return MOVED;
  const cur = rowAt_(sh, H, r);
  if (str_(cur['Sent at']).trim() || yes_(cur.Approved)) return { ok: false, error: 'invalid', message: 'Only a draft that is not approved or sent can be thrown away.' };
  ['ID', 'Created', 'Subject', 'Notes', 'Draft', 'Audience', 'Failed', 'Template', UPDATE_SEND_ON].forEach(k => { if (H.col[k] !== undefined) sh.getRange(r, H.col[k] + 1).setValue(''); });
  audit_(me, 'Email draft thrown away', str_(cur.ID), str_(cur.Subject));
  return { ok: true };
}

/** op updSendNow { ID }: sends one approved row now (sendUpdates for that ID), then gives the mail queue up to 45 seconds. */
function updSendNow_(p, cfg, me) {
  const sh = updatesSheet_(), H = headers_(sh), id = str_(p.ID).trim(), r = adminRow_(sh, H, 'ID', id, 0, null);
  if (!id || r < 0) return MOVED;
  const cur = rowAt_(sh, H, r);
  if (!yes_(cur.Approved)) return { ok: false, error: 'invalid', message: 'Approve it first.' };
  if (str_(cur['Sent at']).trim() && str_(cur['Sent at']).trim().toLowerCase() !== UPDATE_SENDING) return { ok: false, error: 'sent', message: 'This one has already been sent.' };
  const res = sendUpdates(id, { drainMs: 45000 });
  if (res && res.error === 'busy') return res;
  const out = rowOut_(sh, H, r);
  audit_(me, 'Email sent now', id, str_(out.Subject) + ': ' + (out.Sent || 0) + ' queued' + (out.Failed ? ', ' + str_(out.Failed) : ''));
  return { ok: true, update: out, message: res && res.waiting ? 'It has a Send on date in the future, so it waits for that day.' :
    (out.Failed ? str_(out.Failed) : (out.Sent || 0) + ' emails queued. The first ones go out now; the hourly mail run sends the rest.') };
}

/** op updTestMe { update }: the email, filled in for the sample household, to the signed-in admin only. */
function updTestMe_(p, cfg, me) {
  const upd = updFrom_(p), bad = unknownFields_(upd.Subject, upd.Draft);
  if (upd.missingTemplate || !str_(upd.Draft).trim() || bad.length) return { ok: false, error: 'invalid', message: updProblems_(upd, null).filter(x => !/Choose who/.test(x)).join(' ') };
  const msg = updateEmail_(sampleRow_(cfg, me.email), upd, cfg);
  msg.to = me.email; msg.subject = '[Draft] ' + msg.subject; msg.key = 'draft:' + Utilities.getUuid(); msg.kind = 'test'; msg.householdId = 'DRAFT';
  const res = sendMail_(msg, cfg);
  audit_(me, 'Test email to self', str_(upd.ID), str_(upd.Subject));
  return { ok: res.ok, message: res.ok ? 'Sent to ' + me.email + ', filled in for the made-up Cousin Lewis household.' : 'Not sent: ' + res.error };
}

/** op updDraftAI { update: { Subject, Notes } }: Claude's draft of the email from the notes. Returned, not saved: the person reads it first. */
function updDraftAI_(p, cfg, me) {
  const u = p.update || {}, notes = clean_(u.Notes, 4000);
  if (!notes) return { ok: false, error: 'invalid', message: 'Write a few notes first: what the email should say.' };
  let key = '';
  try { key = PropertiesService.getScriptProperties().getProperty('ANTHROPIC_API_KEY') || ''; } catch (err) {}
  if (!key) return { ok: false, error: 'config', message: 'The AI draft needs ANTHROPIC_API_KEY in the Apps Script Script Properties. Writing by hand works without it.' };
  const text = clean_(claudeDraft_(key, updatePrompt_(), updateContext_({ Subject: clean_(u.Subject, 300), Notes: notes }, cfg)), 20000);
  const ok = !/^ERROR:/.test(text);
  audit_(me, 'AI draft', str_(u.ID), ok ? text.length + ' characters' : text.slice(0, 200));
  return ok ? { ok: true, draft: text } : { ok: false, error: 'ai', message: text };
}

/** op tplSave { template: { _row?, match?, Name, Subject, Body, Notes } }: a new template, or changes to one. */
function tplSave_(p, cfg, me) {
  const t = p.template || {}, s = ensureTab_(TAB.tpl, TEMPLATE_HEADERS), H = headers_(s);
  const data = { Name: clean_(t.Name, 120), Subject: clean_(t.Subject, 300), Body: clean_(t.Body, 20000), Notes: clean_(t.Notes, 1000) };
  if (!data.Name) return { ok: false, error: 'invalid', message: 'Give the template a name.' };
  const bad = unknownFields_(data.Subject, data.Body);
  if (bad.length) return { ok: false, error: 'invalid', message: unknownText_(bad) + '.' };
  const clash = rows_(TAB.tpl).map((x, i) => ({ x: x, row: i + 2 })).find(o => nameKey_(o.x.Name) === nameKey_(data.Name) && o.row !== Number(t._row));
  if (clash) return { ok: false, error: 'invalid', message: 'There is already a template with that name.' };
  let r;
  if (t._row) { r = adminRow_(s, H, '__none__', '', t._row, t.match); if (r < 0) return MOVED; autoVersion_(me); }
  else { s.appendRow(H.names.map(n => data[n] !== undefined ? data[n] : '')); r = s.getLastRow(); }
  Object.keys(data).forEach(k => { if (H.col[k] !== undefined) s.getRange(r, H.col[k] + 1).setValue(data[k]); });
  audit_(me, t._row ? 'Template changed' : 'Template added', data.Name, '');
  return { ok: true, template: rowOut_(s, H, r) };
}

/* ---------- mail ---------- */

/** op mailRetry { row, key }: puts a Failed MailQueue row back in the queue with a fresh count of attempts. */
function mailRetry_(p, cfg, me) {
  const sh = ensureTab_(TAB.mail, MAIL_HEADERS), H = headers_(sh), r = Number(p.row);
  if (!(r >= 2 && r <= sh.getLastRow())) return MOVED;
  const cur = rowAt_(sh, H, r);
  if (str_(cur.Key) !== String(p.key || '')) return MOVED;
  if (mailStatus_(cur.Status) !== 'failed') return { ok: false, error: 'invalid', message: 'Only a Failed email can be tried again.' };
  mailWrite_(sh, H, r, { Status: 'Queued', Attempts: 0, 'Last error': 'Retried by ' + me.name });
  audit_(me, 'Email retried', str_(cur.To), str_(cur.Subject));
  return { ok: true };
}

/** op mailDrain: "Send queued mail now", with a one-minute budget so the page gets its answer. */
function mailDrain_(p, cfg, me) {
  const res = drainMailQueue(60000);
  if (res && res.error === 'busy') return res;
  audit_(me, 'Sent queued mail', '', (res.sent || 0) + ' sent, ' + (res.failed || 0) + ' failed, ' + (res.left || 0) + ' still queued');
  return { ok: true, sent: res.sent || 0, failed: res.failed || 0, left: res.left || 0, message: (res.sent || 0) + ' sent, ' + (res.failed || 0) + ' failed, ' + (res.left || 0) + ' still waiting.' };
}

/* ---------- contacts ---------- */

/** op contactSave { contact: { _row?, match?, First, Last, Email, Branch, Notes, Mail opt-out } }. */
function contactSave_(p, cfg, me) {
  const c = p.contact || {}, sh = ensureTab_(TAB.contacts, CONTACT_HEADERS), H = headers_(sh);
  const data = { First: clean_(c.First, 60), Last: clean_(c.Last, 60), Email: clean_(c.Email, 120).toLowerCase(), Branch: clean_(c.Branch, 120), Notes: clean_(c.Notes, 500) };
  data[REG_OPTOUT] = yes_(c[REG_OPTOUT]) ? 'Yes' : '';
  if (!data.First && !data.Last && !data.Email) return { ok: false, error: 'invalid', message: 'Add a name or an email.' };
  if (data.Email && !EMAIL_RE.test(data.Email)) return { ok: false, error: 'invalid', message: 'That email address does not look right.' };
  let r;
  if (c._row) { r = adminRow_(sh, H, '__none__', '', c._row, c.match); if (r < 0) return MOVED; }
  else {
    if (data.Email && rows_(TAB.contacts).some(x => str_(x.Email).trim().toLowerCase() === data.Email)) return { ok: false, error: 'invalid', message: 'That email is already on the Contacts tab.' };
    sh.appendRow(H.names.map(n => data[n] !== undefined ? data[n] : '')); r = sh.getLastRow();
  }
  Object.keys(data).forEach(k => { if (H.col[k] !== undefined) sh.getRange(r, H.col[k] + 1).setValue(data[k]); });
  audit_(me, c._row ? 'Contact changed' : 'Contact added', (data.First + ' ' + data.Last).trim() || data.Email, data[REG_OPTOUT] ? 'Mail opt-out' : '');
  return { ok: true, contact: rowOut_(sh, H, r) };
}

/* ---------- requests ---------- */

/** A new Requests row. */
function addRequest_(data) {
  const sh = ensureTab_(TAB.requests, REQUEST_HEADERS), H = headers_(sh), now = new Date();
  const row = Object.assign({ ID: 'R-' + Utilities.getUuid().slice(0, 8).toUpperCase(), Created: now, Status: 'Open', Updated: now }, data);
  sh.appendRow(H.names.map(n => row[n] !== undefined ? row[n] : ''));
  return rowOut_(sh, H, sh.getLastRow());
}

/** op reqAdd { request: { Area, Request, Household ID? } }: a change request from the committee. */
function reqAdd_(p, cfg, me) {
  const q = p.request || {}, text = clean_(q.Request, 2000);
  if (!text) return { ok: false, error: 'invalid', message: 'Say what should change.' };
  const out = addRequest_({ Source: 'committee', From: clean_(me.name, 80), 'Household ID': clean_(q['Household ID'], 20), Area: REQUEST_AREAS.indexOf(q.Area) >= 0 ? q.Area : 'Other', Request: text, 'Assigned to': clean_(q['Assigned to'], 80) });
  audit_(me, 'Request added', out.ID, text.slice(0, 120));
  return { ok: true, request: out };
}

/** op reqSet { ID | _row + match, Status?, Assigned to?, Reply?, emailReply? }: moves a request along; a reply to a family can be emailed. */
function reqSet_(p, cfg, me) {
  const sh = ensureTab_(TAB.requests, REQUEST_HEADERS), H = headers_(sh), r = adminRow_(sh, H, 'ID', p.ID, p._row, p.match);
  if (r < 0) return MOVED;
  const cur = rowAt_(sh, H, r), set = {}, changed = [];
  if (p.Status !== undefined) { if (REQUEST_STATUSES.indexOf(p.Status) < 0) return { ok: false, error: 'invalid', message: 'Unknown status.' }; set.Status = p.Status; }
  if (p['Assigned to'] !== undefined) set['Assigned to'] = clean_(p['Assigned to'], 80);
  if (p.Area !== undefined && REQUEST_AREAS.indexOf(p.Area) >= 0) set.Area = p.Area;
  if (p.Reply !== undefined) set.Reply = clean_(p.Reply, 4000);
  Object.keys(set).forEach(k => { if (String(plain_(cur[k])) !== String(set[k]).replace(/^'/, '')) changed.push(k); });
  let note = '';
  if (p.emailReply) {
    const reply = str_(set.Reply !== undefined ? set.Reply : cur.Reply).trim();
    const rs = sheet_(TAB.reg), RH = headers_(rs), ri = regIndex_(rs, RH, cur['Household ID']), reg = ri > 0 ? rowAt_(rs, RH, ri) : null;
    if (!reply) return { ok: false, error: 'invalid', message: 'Write the reply first.' };
    if (!reg || !str_(reg.Email).trim()) return { ok: false, error: 'invalid', message: 'This request has no household with an email to reply to.' };
    const name = str_(reg.Preferred).trim() || str_(reg.First).trim() || 'cousin';
    const html = mailWrap_('<p>Hi ' + htmlEsc_(name) + ',</p><p>Thank you for your message to the committee:</p>' +
      '<p style="border-left:3px solid #d8d0c0;padding-left:12px;color:#555">' + htmlEsc_(str_(cur.Request)).replace(/\n/g, '<br>') + '</p>' +
      draftHtml_(reply) + '<p>Questions? Reply to this email. It reaches the committee.</p>', cfg);
    const res = sendMail_({ to: str_(reg.Email).trim(), toName: name, subject: 'About your request: Lewis Family Reunion 2027', html: html, text: htmlToText_(html),
      key: 'request:' + str_(cur.ID) + ':' + hash_(reply).slice(0, 10), kind: 'request', householdId: str_(reg['Household ID']) }, cfg);
    if (!res.ok) return { ok: false, error: 'mail', message: 'Not sent: ' + res.error };
    set.Replied = new Date().toISOString().slice(0, 16).replace('T', ' ') + ' · ' + me.name + ' · ' + res.via;
    changed.push('emailed reply'); note = 'The reply is on its way to ' + str_(reg.Email).trim() + '.';
  }
  if (!changed.length) return { ok: true, request: rowOut_(sh, H, r) };
  set.Updated = new Date();
  Object.keys(set).forEach(k => { if (H.col[k] !== undefined) sh.getRange(r, H.col[k] + 1).setValue(set[k]); });
  audit_(me, 'Request updated', str_(cur.ID), changed.join(', ') + (set.Status ? ' → ' + set.Status : ''));
  return { ok: true, request: rowOut_(sh, H, r), message: note };
}

/** action request (family code + registration token): a family asks the committee for a change. */
function familyRequest_(p, cfg) {
  const found = findByToken_(p.token);
  if (!found) return { ok: false, error: 'token', message: 'Open your registration first, then send your request.' };
  const text = clean_(p.request, 1500);
  if (!text) return { ok: false, error: 'invalid', message: 'Tell the committee what you would like changed.' };
  const row = found.row, id = str_(row['Household ID']), cache = CacheService.getScriptCache(), k = 'reqs:' + id, n = Number(cache.get(k)) || 0;
  if (n >= REQUESTS_PER_HOUR) return { ok: false, error: 'busy', message: 'You have sent several requests in the last hour. The committee has them; please wait for a reply.' };
  cache.put(k, String(n + 1), 3600);
  const who = (str_(row.Preferred || row.First) + ' ' + str_(row.Last)).trim();
  const out = addRequest_({ Source: 'family', From: clean_(who, 130), 'Household ID': id, Area: 'Registration', Request: text });
  if (yes_(cfg.notifyCommittee)) {
    try {
      const html = mailWrap_('<p>A family sent a change request from My Registration.</p><p><b>From:</b> ' + htmlEsc_(who) + ' (' + htmlEsc_(id) + ')<br><b>Request:</b> ' +
        htmlEsc_(text).replace(/\n/g, '<br>') + '</p><p>Answer it in the back office, under Requests.</p>', cfg);
      notifyList_(cfg).forEach(to => sendMail_({ to: to, toName: 'Reunion Committee', subject: 'Change request: ' + who, html: html, text: htmlToText_(html),
        key: 'reqnote:' + out.ID + ':' + to, kind: 'request', householdId: id }, cfg));
    } catch (err) { console.warn('request note failed'); }
  }
  return { ok: true, message: 'Sent to the committee. They will reply by email.', mine: mineData_(row, cfg) };
}

/* ---------- money ---------- */

/** op expSave / xferSave / holderSave { item: { _row?, match?, ...columns } }: adds or changes one row of a money tab. */
function moneySave_(tab, p, cfg, me) {
  const headers = tab === TAB.exp ? EXPENSE_HEADERS : tab === TAB.xfer ? TRANSFER_HEADERS : HOLDER_HEADERS;
  const it = p.item || {}, sh = ensureTab_(tab, headers), H = headers_(sh), data = {};
  headers.forEach(h => { if (it[h] !== undefined) data[h] = clean_(it[h], h === 'Note' || h === 'Notes' ? 500 : 200); });
  if (data.Amount !== undefined) {
    const a = Math.round(Number(String(data.Amount).replace(/[$,\s]/g, '')) * 100) / 100;
    if (!(a > 0 && a < 1000000)) return { ok: false, error: 'invalid', message: 'Enter the amount.' };
    data.Amount = a;
  }
  if (data.Date !== undefined && data.Date !== '' && !isoDay_(data.Date)) return { ok: false, error: 'invalid', message: 'The date should look like 2026-12-15.' };
  if (data.Receipt && !/^https:\/\//i.test(data.Receipt)) return { ok: false, error: 'invalid', message: 'The receipt should be a link that starts with https://.' };
  if (data.Email) { data.Email = data.Email.toLowerCase(); if (!EMAIL_RE.test(data.Email)) return { ok: false, error: 'invalid', message: 'That email address does not look right.' }; }
  if (tab === TAB.exp && !it._row && (!data.What || data.Amount === undefined)) return { ok: false, error: 'invalid', message: 'Say what it was for and the amount.' };
  if (tab === TAB.xfer && !it._row && (!data.From || !data.To || data.Amount === undefined)) return { ok: false, error: 'invalid', message: 'Fill in From, To and the amount.' };
  if (tab === TAB.holders && !data.Name && !it._row) return { ok: false, error: 'invalid', message: 'Give the holder a name.' };
  if (tab === TAB.exp && data.Status !== undefined && data.Status && EXPENSE_STATUSES.indexOf(data.Status) < 0) return { ok: false, error: 'invalid', message: 'Status is Paid or Planned.' };
  let r;
  if (it._row) { r = adminRow_(sh, H, '__none__', '', it._row, it.match); if (r < 0) return MOVED; }
  else { if (tab !== TAB.holders && !data.Date) data.Date = Utilities.formatDate(new Date(), Session.getScriptTimeZone() || 'America/Los_Angeles', 'yyyy-MM-dd'); sh.appendRow(H.names.map(n => data[n] !== undefined ? data[n] : '')); r = sh.getLastRow(); }
  Object.keys(data).forEach(k => { if (H.col[k] !== undefined) sh.getRange(r, H.col[k] + 1).setValue(data[k]); });
  moneySummary_();
  const out = rowOut_(sh, H, r), label = tab === TAB.exp ? 'Expense' : tab === TAB.xfer ? 'Transfer' : 'Holder';
  audit_(me, label + (it._row ? ' changed' : ' added'), str_(out.What || out.Name || (out.From + ' → ' + out.To)), out.Amount !== undefined && out.Amount !== '' ? money_(out.Amount) : '');
  return { ok: true, item: out, money: JSON.parse(JSON.stringify(moneyData_(config_()))) };
}

/** op budgetSet { category, budget }: the budget for one category (a new Budget row when the category is new). */
function budgetSet_(p, cfg, me) {
  const sh = ensureTab_(TAB.budget, BUDGET_HEADERS), H = headers_(sh), name = clean_(p.category, 80);
  if (!name) return { ok: false, error: 'invalid', message: 'Name the category.' };
  const raw = String(p.budget == null ? '' : p.budget).replace(/[$,\s]/g, ''), amt = raw === '' ? '' : Math.round(Number(raw) * 100) / 100;
  if (amt !== '' && !(amt >= 0 && amt < 1000000)) return { ok: false, error: 'invalid', message: 'Enter the budget as a number.' };
  let r = -1;
  rows_(TAB.budget).forEach((b, i) => { if (r < 0 && nameKey_(b.Category) === nameKey_(name)) r = i + 2; });
  if (r < 0) { sh.appendRow(H.names.map(n => n === 'Category' ? name : '')); r = sh.getLastRow(); }
  sh.getRange(r, H.col.Budget + 1).setValue(amt);
  moneySummary_();
  audit_(me, 'Budget set', name, amt === '' ? 'cleared' : money_(amt));
  return { ok: true, money: JSON.parse(JSON.stringify(moneyData_(config_()))), budget: plainRows_(TAB.budget).filter(b => str_(b.Category).trim()) };
}

/* ---------- settings ---------- */

/** A typed value for one of ADMIN_CFG_KEYS, checked for its kind (fee, date, Yes/No, email): { ok, v } or the refusal. */
function cfgCheck_(key, value) {
  if (ADMIN_CFG_KEYS.indexOf(key) < 0) return { ok: false, error: 'invalid', message: 'That setting can only be changed in the Sheet.' };
  let v = clean_(value, 500);
  if (ADMIN_CFG_FEES.indexOf(key) >= 0 && v !== '') { const n = Number(v.replace(/[$,\s]/g, '')); if (!(n >= 0 && n < 10000)) return { ok: false, error: 'invalid', message: 'A fee is a number, such as 245, or 0 for free.' }; v = n; }
  if (ADMIN_CFG_DATES.indexOf(key) >= 0 && v !== '' && !isoDay_(v)) return { ok: false, error: 'invalid', message: 'A date should look like 2027-04-30.' };
  if (ADMIN_CFG_YESNO.indexOf(key) >= 0) v = yes_(v) ? 'Yes' : 'No';
  if (key === 'treasurerEmail' && v !== '') { v = String(v).toLowerCase(); if (!EMAIL_RE.test(v)) return { ok: false, error: 'invalid', message: 'That email address does not look right.' }; }
  if (key === 'notifyTo' && v !== '') {
    const list = String(v).toLowerCase().split(/[,;\s]+/).filter(String);
    const bad = list.filter(a => !EMAIL_RE.test(a));
    if (bad.length) return { ok: false, error: 'invalid', message: 'Not an email address: ' + bad.join(', ') + '. Separate addresses with commas.' };
    v = list.filter((a, i) => list.indexOf(a) === i).join(', ');
  }
  return { ok: true, v: v };
}
/** Writes one Config value (a new row when the key has none) and returns what the cell held before, as text. */
function cfgPut_(key, v) {
  const sh = sheet_(TAB.cfg), all = sh.getDataRange().getValues();
  let r = -1;
  for (let i = 1; i < all.length; i++) if (String(all[i][0]).trim() === key) { r = i + 1; break; }
  const was = r > 0 ? plain_(all[r - 1][1]) : '';
  if (r < 0) { sh.appendRow([key, cell_(v), CONFIG_NOTES[key] || '']); r = sh.getLastRow(); }
  const c = sh.getRange(r, 2);
  if (ADMIN_CFG_DATES.indexOf(key) >= 0) c.setNumberFormat('@');
  c.setValue(cell_(v));
  return String(was);
}

/** op cfgSet { key, value }: one of ADMIN_CFG_KEYS, checked for its kind (fee, date, Yes/No, email), then the balances. */
function cfgSet_(p, cfg, me) {
  const key = String(p.key || ''), chk = cfgCheck_(key, p.value);
  if (!chk.ok) return chk;
  autoVersion_(me);
  const was = cfgPut_(key, chk.v);
  recompute_();
  audit_(me, 'Setting changed', key, was + ' → ' + String(chk.v));
  return { ok: true, key: key, value: plain_(chk.v) };
}

/** op entryVisible { entryId, visible }: shows or hides a post on the site, and its photo with it (as onEntriesEdit does). */
function entryVisible_(p, cfg, me) {
  const sh = sheet_(TAB.ent), H = headers_(sh), r = adminRow_(sh, H, 'Entry ID', p.entryId, 0, null);
  if (r < 0) return MOVED;
  sh.getRange(r, H.col.Visible + 1).setValue(!!p.visible);
  const cur = rowAt_(sh, H, r), photo = str_(cur['Photo ID']).trim();
  if (photo) { const folder = existingPhotoFolder_(cfg); if (folder) setPhotoSharing_(photo, !!p.visible, folder); }
  audit_(me, p.visible ? 'Post shown' : 'Post hidden', str_(cur['Entry ID']), str_(cur.Type) + ': ' + (str_(cur.Title) || str_(cur.Body).slice(0, 60)));
  const out = rowOut_(sh, H, r); delete out['Token hash'];
  return { ok: true, entry: out };
}

/* ---------------- site data ----------------
   The tabs the website reads that have no screen of their own: Agenda, Branches, Names, People (the family tree) and
   Tree notes. The back office's Site data screen adds, changes and removes their rows through dataSave and dataRemove.
   DATA_TABS says, per tab, its columns (as AGENTS.md lists them), which must be filled in (need: all of them; any: at
   least one), each column's longest text, and the columns kept as typed text (so "July 2" is never turned into a date).
   Columns the committee added to a tab by hand are left alone. Every add, change and removal writes an Audit row; a
   removal writes the whole row, so it can be typed back. */
const DATA_TABS = {
  agenda: { tab: TAB.agenda, label: 'Agenda', cols: ['Day', 'Date', 'Time', 'What', 'Where'], need: ['Day', 'What'], text: ['Date', 'Time'],
    long: {}, title: ['Day', 'Time', 'What'] },
  branches: { tab: TAB.branches, label: 'Branches', cols: ['Line', 'Founders', 'Child'], need: ['Child'], text: [], long: {}, title: ['Line', 'Child'] },
  names: { tab: TAB.names, label: 'Names', cols: ['Name', 'Note', 'Question'], need: ['Name'], text: [], long: { Note: 1000, Question: 500 }, title: ['Name'] },
  people: { tab: TAB.people, label: 'Family tree', cols: ['ID', 'Name', 'Nickname', 'Born', 'Place', 'Story', 'Parents', 'Partners', 'Order'], need: ['Name'],
    text: ['ID', 'Born', 'Parents', 'Partners'], long: { Story: 4000 }, title: ['ID', 'Name'] },
  treeNotes: { tab: TAB.treeNotes, label: 'Tree notes', cols: ['Title', 'Note'], any: ['Title', 'Note'], text: [], long: { Note: 4000 }, title: ['Title'] }
};
const DATA_KIND = { [TAB.agenda]: 'Agenda item', [TAB.branches]: 'Branch', [TAB.names]: 'Name', [TAB.people]: 'Person', [TAB.treeNotes]: 'Tree note' };

/** Every DATA_TABS tab as plain rows (blank rows left out), for the back office. */
function dataOut_() {
  const out = {};
  Object.keys(DATA_TABS).forEach(k => {
    const d = DATA_TABS[k];
    out[k] = plainRows_(d.tab).filter(r => d.cols.some(c => String(r[c] == null ? '' : r[c]).trim() !== ''));
  });
  return out;
}
/** A short name for a row in Audit and messages. */
function dataTitle_(d, row) { return d.title.map(c => str_(row[c]).trim()).filter(String).join(' · ').slice(0, 120) || '(blank)'; }
/** The row as "Column: value; ..." for Audit, blank columns left out. */
function dataDetail_(d, row) { return d.cols.filter(c => str_(plain_(row[c])).trim()).map(c => c + ': ' + str_(plain_(row[c])).trim().slice(0, 200)).join('; '); }
/** Comma-separated person IDs, trimmed, each once. */
function idList_(v) { const a = str_(v).split(',').map(x => x.trim()).filter(String); return a.filter((x, i) => a.indexOf(x) === i); }

/** op dataSave { tab, item: { _row?, match?, <column>: value } }: adds a row (no _row) or changes one. */
function dataSave_(p, cfg, me) {
  const d = Object.prototype.hasOwnProperty.call(DATA_TABS, p.tab) ? DATA_TABS[p.tab] : null;
  if (!d) return { ok: false, error: 'invalid', message: 'This page is out of date. Please reload it.' };
  const it = p.item || {}, sh = ensureTab_(d.tab, d.cols), H = headers_(sh), data = {};
  d.cols.forEach(c => { if (it[c] !== undefined) data[c] = clean_(it[c], d.long[c] || 300); });
  const editing = !!it._row;
  let r = -1, before = null;
  if (editing) {
    r = adminRow_(sh, H, '__none__', '', it._row, it.match);
    if (r < 0) return MOVED;
    before = rowAt_(sh, H, r);
  }
  const after = c => data[c] !== undefined ? str_(data[c]).replace(/^'/, '') : (before ? str_(plain_(before[c])) : '');
  if (d.need) { const miss = d.need.filter(c => !after(c).trim()); if (miss.length) return { ok: false, error: 'invalid', message: 'Fill in ' + miss.join(' and ') + '.' }; }
  if (d.any && !d.any.some(c => after(c).trim())) return { ok: false, error: 'invalid', message: 'Fill in ' + d.any.join(' or ') + '.' };

  if (d.tab === TAB.people) {
    // A person's ID is what Parents and Partners point at: it must be unique, and those lists must name people who exist.
    const people = rowsIf_(TAB.people), others = people.filter((x, i) => i + 2 !== r);
    let id = after('ID').trim();
    if (!id) {
      let n = people.length + 1;
      const taken = {}; people.forEach(x => { taken[str_(x.ID).trim().toLowerCase()] = true; });
      while (taken[('p' + n).toLowerCase()]) n++;
      id = 'p' + n;
    }
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/.test(id)) return { ok: false, error: 'invalid', message: 'An ID is letters and digits (dots, dashes and underscores too), such as p12, and no spaces.' };
    if (others.some(x => str_(x.ID).trim().toLowerCase() === id.toLowerCase())) return { ok: false, error: 'invalid', message: 'Another person already has the ID ' + id + '.' };
    data.ID = id;
    const known = {}; others.forEach(x => { if (str_(x.ID).trim()) known[str_(x.ID).trim()] = true; });
    for (const c of ['Parents', 'Partners']) {
      const ids = idList_(after(c));
      if (ids.indexOf(id) >= 0) return { ok: false, error: 'invalid', message: 'Someone cannot be their own ' + (c === 'Parents' ? 'parent' : 'partner') + '.' };
      const unknown = ids.filter(x => !known[x]);
      if (unknown.length) return { ok: false, error: 'invalid', message: c + ' names an ID nobody has: ' + unknown.join(', ') + '. Use the IDs from the list, separated by commas.' };
      if (data[c] !== undefined) data[c] = ids.join(', ');
    }
    if (data.Order !== undefined && data.Order !== '') { const o = Number(data.Order); if (!isFinite(o)) return { ok: false, error: 'invalid', message: 'Order is a number, such as 12.' }; data.Order = o; }
    if (!editing && (data.Order === undefined || data.Order === '')) data.Order = people.reduce((m, x) => Math.max(m, Number(x.Order) || 0), 0) + 1;
  }

  if (!editing) {
    r = sh.getLastRow() + 1;
    // A typed date or time keeps its words: the text format goes on before the value does.
    d.text.forEach(c => { if (H.col[c] !== undefined) sh.getRange(r, H.col[c] + 1).setNumberFormat('@'); });
  }
  const changed = [];
  Object.keys(data).forEach(c => {
    if (H.col[c] === undefined) return;
    if (editing && str_(plain_(before[c])).trim() === str_(data[c]).replace(/^'/, '').trim()) return;
    const cell = sh.getRange(r, H.col[c] + 1);
    if (d.text.indexOf(c) >= 0) cell.setNumberFormat('@');
    cell.setValue(data[c]);
    changed.push(c);
  });
  if (editing && !changed.length) return { ok: true, tab: p.tab, item: rowOut_(sh, H, r), message: 'Nothing changed.' };
  const out = rowOut_(sh, H, r), kind = DATA_KIND[d.tab];
  audit_(me, kind + (editing ? ' changed' : ' added'), dataTitle_(d, out),
    editing ? changed.map(c => c + ': ' + (str_(plain_(before[c])).trim() || '(blank)') + ' → ' + (str_(out[c]).trim() || '(blank)')).join('; ').slice(0, 1500) : dataDetail_(d, out).slice(0, 1500));
  return { ok: true, tab: p.tab, item: out };
}

/** op dataRemove { tab, item: { _row, match } }: deletes one row. Audit keeps every value, so it can be typed back. A person
    still named in someone's Parents or Partners is refused, so the tree never points at nobody. */
function dataRemove_(p, cfg, me) {
  const d = Object.prototype.hasOwnProperty.call(DATA_TABS, p.tab) ? DATA_TABS[p.tab] : null;
  if (!d) return { ok: false, error: 'invalid', message: 'This page is out of date. Please reload it.' };
  const sh = SpreadsheetApp.getActive().getSheetByName(d.tab);
  if (!sh) return MOVED;
  const H = headers_(sh), it = p.item || {}, r = adminRow_(sh, H, '__none__', '', it._row, it.match);
  if (r < 0) return MOVED;
  const row = rowAt_(sh, H, r);
  if (d.tab === TAB.people) {
    const id = str_(row.ID).trim();
    const users = id ? rows_(TAB.people).filter((x, i) => i + 2 !== r && (idList_(x.Parents).indexOf(id) >= 0 || idList_(x.Partners).indexOf(id) >= 0)) : [];
    if (users.length) return { ok: false, error: 'invalid', message: 'Take ' + id + ' out of ' + users.map(x => str_(x.Name) || str_(x.ID)).slice(0, 5).join(', ') + (users.length > 5 ? ' and others' : '') + ' (Parents or Partners) first.' };
  }
  sh.deleteRow(r);
  audit_(me, DATA_KIND[d.tab] + ' removed', dataTitle_(d, row), dataDetail_(d, row).slice(0, 1500));
  return { ok: true, tab: p.tab, removed: r };
}

/** op entryAdd { entry: { Type, Title, Subtitle, Meta, Body, Contact, Posted by, Visible } }: a post typed in by the
    committee (a story someone sent by email, a tribute read out on the phone). The same Entries row post_ writes, with no
    photo and no family token. */
function entryAdd_(p, cfg, me) {
  const e = p.entry || {}, type = String(e.Type || '');
  if (TYPES.indexOf(type) < 0 || type === 'photo') return { ok: false, error: 'invalid', message: 'Pick what kind of post it is.' };
  const data = {
    'Entry ID': 'E-' + Utilities.getUuid().slice(0, 8).toUpperCase(), 'Type': type, 'Posted': new Date(),
    'Posted by': clean_(e['Posted by'], 80) || clean_(me.name, 80), 'Visible': e.Visible !== false, 'Title': clean_(e.Title, 160),
    'Subtitle': clean_(e.Subtitle, 160), 'Meta': clean_(e.Meta, 120), 'Body': clean_(e.Body, 4000), 'Contact': clean_(e.Contact, 200), 'Photo ID': '', 'Token hash': ''
  };
  if (!data.Title && !data.Body) return { ok: false, error: 'invalid', message: 'Add a title or some words first.' };
  const sh = sheet_(TAB.ent), H = headers_(sh);
  sh.appendRow(H.names.map(n => data[n] !== undefined ? data[n] : ''));
  const r = sh.getLastRow(), out = rowOut_(sh, H, r);
  delete out['Token hash'];
  audit_(me, 'Post added', data['Entry ID'], type + ': ' + (str_(data.Title) || str_(data.Body).slice(0, 60)) + (data.Visible ? '' : ' (hidden)'));
  return { ok: true, entry: out };
}

/** op regAdd { reg: { First, Last, Email, ... }, days: [dayKey], attendees: [...], sendLink }: a household the committee
    registers for someone (by phone, on paper, at a gathering). Same Registrations row register_ writes. Email is optional
    here: a household with none gets no link and no mail. With sendLink and an email, the household gets the registration
    email (its private link once the site is live), exactly as if they had registered themselves. */
function regAdd_(p, cfg, me) {
  const f = p.reg || {}, v = {};
  ADMIN_REG_FIELDS.forEach(k => { if (f[k] !== undefined) v[k] = clean_(f[k], k === 'Needs' ? 1000 : 200); });
  if (!v.First || !v.Last) return { ok: false, error: 'invalid', message: 'Give the first and last name.' };
  v.Email = str_(v.Email).toLowerCase();
  if (v.Email && !EMAIL_RE.test(v.Email)) return { ok: false, error: 'invalid', message: 'That email address does not look right.' };
  if (v.Email && rows_(TAB.reg).some(x => str_(x.Email).trim().toLowerCase() === v.Email)) return { ok: false, error: 'invalid', message: 'That email is already registered. Find the household under Households.' };
  for (const k of ['Arrive', 'Depart']) if (v[k] && !isoDay_(v[k])) return { ok: false, error: 'invalid', message: k + ' should look like 2027-07-02.' };
  const att = attendees_(p.attendees);
  if (!att.length) return { ok: false, error: 'invalid', message: 'Add at least one person who is coming.' };
  const days = (Array.isArray(p.days) ? p.days : []).filter(dk => DAY_LABELS[dk]);
  if (!days.length) return { ok: false, error: 'invalid', message: 'Pick at least one day.' };

  const sh = sheet_(TAB.reg), H = headers_(sh), now = new Date(), token = newToken_();
  const data = Object.assign({}, v, {
    'Household ID': 'H-' + Utilities.getUuid().slice(0, 8).toUpperCase(), 'Registered': now, 'Updated': now, 'Token hash': hash_(token), 'Status': '',
    'Days': days.map(dk => DAY_LABELS[dk]).join(', '), 'Nights': nights_(v.Arrive || '', v.Depart || ''),
    'Show on list': f['Show on list'] === false || /^no$/i.test(str_(f['Show on list'])) ? 'No' : 'Yes'
  }, attendeeCells_(att));
  data[REG_OPTOUT] = yes_(f[REG_OPTOUT]) ? 'Yes' : '';
  sh.appendRow(H.names.map(n => cell_(data[n] !== undefined ? data[n] : '')));
  const r = sh.getLastRow();
  ['Arrive', 'Depart'].forEach(n => { if (H.col[n] !== undefined) sh.getRange(r, H.col[n] + 1).setNumberFormat('@').setValue(v[n] || ''); });
  try { recompute_(); } catch (err) { console.error('recompute failed', err); }
  const row = rowAt_(sh, H, r);
  let sent = null;
  if (p.sendLink && v.Email) { try { sent = sendLink_(row, cfg, false, token); } catch (err) { console.warn('email failed', err); sent = { ok: false }; } }
  audit_(me, 'Household added', data['Household ID'], (v.First + ' ' + v.Last).trim() + ', ' + att.length + (att.length === 1 ? ' person' : ' people') +
    (sent ? (sent.ok ? ', registration email sent' : ', registration email not sent') : ''));
  const message = sent ? (sent.ok ? 'Registered. The registration email is on its way to ' + v.Email + '.' : 'Registered, but the email could not be sent. Use "Email a new private link" on the household.') : 'Registered.';
  return { ok: true, reg: regOut_(sh, H, r), message: message };
}

/** op adminSave { admin: { _row?, match?, Name, Email, Level, Active, Notes }, invite? }: who may sign in. Only a Super Admin
    may add, change or switch off a Super Admin. At least one active Admin stays, and once there is an active Super Admin at
    least one of those stays too. invite emails the person the back office link. */
function adminSave_(p, cfg, me) {
  const a = p.admin || {}, sh = ensureTab_(TAB.admins, ADMIN_HEADERS), H = headers_(sh);
  const data = { Name: clean_(a.Name, 80), Email: clean_(a.Email, 120).toLowerCase(), Level: ADMIN_LEVELS.indexOf(a.Level) >= 0 ? a.Level : 'Viewer', Active: a.Active !== false, Notes: clean_(a.Notes, 300) };
  if (!data.Name || !EMAIL_RE.test(data.Email)) return { ok: false, error: 'invalid', message: 'Give a name and a valid email address.' };
  const rows = rows_(TAB.admins);
  let r;
  if (a._row) { r = adminRow_(sh, H, '__none__', '', a._row, a.match); if (r < 0) return MOVED; }
  else {
    if (rows.some(x => str_(x.Email).trim().toLowerCase() === data.Email)) return { ok: false, error: 'invalid', message: 'That email is already on the list.' };
    r = firstEmptyRow_(sh, H);
  }
  const before = a._row ? rows[r - 2] : null, wasLevel = before ? levelOf_(before.Level) : '';
  if (!me.super && (data.Level === LEVEL_SUPER || wasLevel === LEVEL_SUPER)) return { ok: false, error: 'level', message: OWNER_ONLY };
  const after = rows.map((x, i) => i + 2 === r ? data : x);
  if (r > rows.length + 1) after.push(data);
  const live = x => yes_(x.Active) && str_(x.Email).trim();
  if (!after.some(x => live(x) && levelOf_(x.Level) !== 'Viewer')) return { ok: false, error: 'invalid', message: 'Keep at least one active Admin, or nobody can manage the list.' };
  if (rows.some(x => live(x) && levelOf_(x.Level) === LEVEL_SUPER) && !after.some(x => live(x) && levelOf_(x.Level) === LEVEL_SUPER)) return { ok: false, error: 'invalid', message: 'Keep at least one active Super Admin. Make someone else a Super Admin first.' };
  if (a._row && rows.some((x, i) => i + 2 !== r && str_(x.Email).trim().toLowerCase() === data.Email)) return { ok: false, error: 'invalid', message: 'That email is already on the list.' };
  Object.keys(data).forEach(k => { if (H.col[k] !== undefined) sh.getRange(r, H.col[k] + 1).setValue(data[k]); });
  const state = (lv, on) => lv + (on ? '' : ', not active');
  audit_(me, a._row ? 'Access changed' : 'Access added', data.Email, state(data.Level, data.Active) + (before ? ' (was ' + state(wasLevel, yes_(before.Active)) + ')' : ''));
  let invited = false;
  if (p.invite && data.Active) { invited = adminInvite_(data, cfg, me); if (invited) audit_(me, 'Back office link emailed', data.Email, ''); }
  return { ok: true, admin: rowOut_(sh, H, r), message: invited ? 'Saved, and the link is on its way to ' + data.Email + '.' : (p.invite && data.Active ? 'Saved, but the email could not be sent. Share the link yourself.' : '') };
}

/** The back office address, built from Config siteUrl ('' when that is blank). */
function adminLink_(cfg) { const b = siteBase_(cfg).replace(/\/+$/, ''); return b ? b + '/admin/' : ''; }

/** Emails someone on Admins the back office link and how to sign in. It carries no code and no family data. True when sent or queued. */
function adminInvite_(a, cfg, me) {
  const link = adminLink_(cfg);
  if (!link) return false;
  const can = a.Level === 'Viewer' ? 'You can look at everything and change nothing.' : 'You can confirm payments, fix a household, write and send committee emails, answer requests, track money and change settings.';
  const html = mailWrap_('<p>Hi ' + htmlEsc_(a.Name) + ',</p>' +
    '<p>' + htmlEsc_(me.name) + ' has added you to the Lewis Family Reunion back office, the committee’s private page for payments, households, emails and settings.</p>' +
    linkButton_(link, 'Open the back office') +
    '<p>' + htmlEsc_(link) + '</p>' +
    '<p>To sign in, type this email address (' + htmlEsc_(a.Email) + '). A 6-digit code arrives by email within a minute. Type it and you stay signed in on that device for a week.</p>' +
    '<p>Your access is <b>' + htmlEsc_(a.Level) + '</b>. ' + can + ' Every change is written down with your name under History.</p>' +
    '<p>A short guide: <a href="' + htmlEsc_(link + 'guide.html') + '">' + htmlEsc_(link + 'guide.html') + '</a></p>' +
    '<p>Please keep this within the committee. The link works only for people on the committee list.</p>', cfg);
  try {
    const res = sendMail_({ to: a.Email, toName: a.Name, subject: 'You have access to the Lewis Reunion back office', html: html, text: htmlToText_(html),
      key: 'admininvite:' + Utilities.getUuid(), kind: 'admin', householdId: '' }, cfg);
    return !!(res && res.ok);
  } catch (err) { console.warn('admin invite email failed'); return false; }
}

/* ---------------- defaults ----------------
   The Defaults tab (DEFAULT_HEADERS) is the baseline: what each portal setting and each template was when the back office
   shipped, or what a Super Admin has since made the default. Admins put things back with cfgReset, cfgResetAll and tplReset;
   a Super Admin moves the baseline with defSet, defAdopt and tplDefault. Every one of them writes an Audit row. A setting
   with no row falls back to the built-in value (CONFIG_DEFAULTS, else blank). */

/** A Config value as the text the portal compares and shows: Yes/No keys as Yes or No, fees as plain numbers, dates as yyyy-mm-dd. */
function cfgText_(key, v) {
  v = plain_(v === undefined || v === null ? '' : v);
  if (ADMIN_CFG_YESNO.indexOf(key) >= 0) return yes_(v) ? 'Yes' : 'No';
  let s = String(v).trim();
  if (ADMIN_CFG_FEES.indexOf(key) >= 0 && s !== '') { const n = Number(s.replace(/[$,\s]/g, '')); if (!isNaN(n)) s = String(n); }
  return s;
}

/** Creates the Defaults tab (run by setup) and fills an empty one from the Config and Templates tabs as they stand. */
function defaultsTab_() {
  const had = !!SpreadsheetApp.getActive().getSheetByName(TAB.defaults);
  const sh = ensureTab_(TAB.defaults, DEFAULT_HEADERS), H = headers_(sh);
  if (!had) {
    try { sh.protect().setDescription('The back office defaults. Change them from the back office (Settings, Defaults).').setWarningOnly(true); } catch (err) { console.warn('Defaults tab protection: ' + err.message); }
  }
  if (sh.getLastRow() >= 2) return;
  const cfg = config_(), now = new Date(), by = 'Setup (as things stood)', rows = [];
  ADMIN_CFG_KEYS.forEach(k => rows.push({ Type: DEF_SETTING, Key: k, Default: cfgText_(k, cfg[k]) }));
  rowsIf_(TAB.tpl).forEach(t => {
    const n = str_(t.Name).trim();
    if (!n) return;
    rows.push({ Type: DEF_TPL_SUBJECT, Key: n, Default: str_(t.Subject) });
    rows.push({ Type: DEF_TPL_BODY, Key: n, Default: str_(t.Body) });
  });
  if (!rows.length) return;
  if (H.col.Default !== undefined) sh.getRange(2, H.col.Default + 1, Math.max(1, sh.getMaxRows() - 1), 1).setNumberFormat('@');   // "0" and "2027-04-30" stay as typed
  sh.getRange(2, 1, rows.length, H.names.length).setValues(rows.map(r => H.names.map(n => cell_(n === 'Set by' ? by : n === 'Set on' ? now : (r[n] !== undefined ? r[n] : '')))));
}

/** The Defaults tab as { cfg: { key: { value, by, on, row } }, tpl: { nameKey: { name, subject, body, by, on } } }. */
function defaults_() {
  const out = { cfg: {}, tpl: {} };
  rowsIf_(TAB.defaults).forEach((r, i) => {
    const type = nameKey_(r.Type), key = str_(r.Key).trim();
    if (!key) return;
    const value = String(plain_(r.Default === undefined || r.Default === null ? '' : r.Default)), by = str_(r['Set by']), on = plain_(r['Set on']);
    if (type === nameKey_(DEF_SETTING)) out.cfg[key] = { value: cfgText_(key, value), by: by, on: on, row: i + 2 };
    else if (type === nameKey_(DEF_TPL_SUBJECT) || type === nameKey_(DEF_TPL_BODY)) {
      const t = out.tpl[nameKey_(key)] = out.tpl[nameKey_(key)] || { name: key, subject: '', body: '', by: by, on: on };
      if (type === nameKey_(DEF_TPL_SUBJECT)) t.subject = value; else { t.body = value; t.has = true; }
      t.by = by; t.on = on;
    }
  });
  return out;
}
/** The default for one portal setting: its Defaults row, else the built-in value. */
function defaultFor_(key, defs) {
  const d = (defs || defaults_()).cfg[key];
  return d ? d : { value: cfgText_(key, CONFIG_DEFAULTS[key] === undefined ? '' : CONFIG_DEFAULTS[key]), by: 'Built in', on: '', builtin: true };
}
/** What op load sends: every portal setting's default, and each template's default wording. */
function defaultsOut_() {
  const defs = defaults_(), cfg = {};
  ADMIN_CFG_KEYS.forEach(k => { const d = defaultFor_(k, defs); cfg[k] = { value: d.value, by: d.by, on: d.on, builtin: !!d.builtin }; });
  return { cfg: cfg, tpl: defs.tpl };
}
/** The latest Audit line about each setting: { key: { who, when, action, detail } }. Reads the whole tab, so old changes count. */
function cfgLast_(auditRows) {
  const out = {};
  auditRows.forEach(a => {
    const act = str_(a.Action), key = str_(a.Target).trim();
    if (!key || !/^Setting (changed|reset|rolled back)/.test(act)) return;
    out[key] = { who: str_(a.Who).replace(/\s*<.*>$/, ''), when: a.When, action: act, detail: str_(a.Detail) };
  });
  return out;
}

/** Writes one Defaults row (found by Type and Key, else added) with who set it and when. Returns the Default it held before, or null. */
function defPut_(type, key, value, me) {
  const sh = ensureTab_(TAB.defaults, DEFAULT_HEADERS), H = headers_(sh), rows = rows_(TAB.defaults);
  let r = -1, was = null;
  for (let i = 0; i < rows.length; i++) if (nameKey_(rows[i].Type) === nameKey_(type) && nameKey_(rows[i].Key) === nameKey_(key)) { r = i + 2; was = String(plain_(rows[i].Default)); break; }
  if (r < 0) r = Math.max(2, sh.getLastRow() + 1);
  const data = { Type: type, Key: key, Default: String(value), 'Set by': me.name + ' <' + me.email + '>', 'Set on': new Date() };
  if (H.col.Default !== undefined) sh.getRange(r, H.col.Default + 1).setNumberFormat('@');
  Object.keys(data).forEach(k => { if (H.col[k] !== undefined) sh.getRange(r, H.col[k] + 1).setValue(cell_(data[k])); });
  return was;
}

/** Puts one setting back to its default. A default that would not pass today's checks (typed before a rule existed) is
    written as it is: it was the working value once. Returns { key, was, value } or null when it already matched. */
function cfgBack_(key, cfg, defs, me) {
  const d = defaultFor_(key, defs), now = cfgText_(key, cfg[key]);
  if (now === d.value) return null;
  autoVersion_(me);
  const chk = cfgCheck_(key, d.value), v = chk.ok ? chk.v : d.value;
  cfgPut_(key, v);
  return { key: key, was: now, value: cfgText_(key, v) };
}

/** op cfgReset { key }: one setting back to its default, then the balances. */
function cfgReset_(p, cfg, me) {
  const key = String(p.key || '');
  if (ADMIN_CFG_KEYS.indexOf(key) < 0) return { ok: false, error: 'invalid', message: 'That setting can only be changed in the Sheet.' };
  const done = cfgBack_(key, cfg, defaults_(), me);
  if (!done) return { ok: true, key: key, value: cfgText_(key, cfg[key]), message: 'It is already the default.' };
  recompute_();
  audit_(me, 'Setting reset to default', key, done.was + ' → ' + done.value);
  return { ok: true, key: key, value: done.value, message: 'Back to the default.' };
}

/** op cfgResetAll: every portal setting that differs goes back to its default. One Audit row per setting, one recompute. */
function cfgResetAll_(p, cfg, me) {
  const defs = defaults_(), out = {};
  let n = 0;
  ADMIN_CFG_KEYS.forEach(key => {
    const done = cfgBack_(key, cfg, defs, me);
    if (!done) return;
    n++; out[key] = done.value;
    audit_(me, 'Setting reset to default', key, done.was + ' → ' + done.value);
  });
  if (n) recompute_();
  return { ok: true, values: out, count: n, message: n ? n + (n === 1 ? ' setting is' : ' settings are') + ' back to the default.' : 'Every setting already matches its default.' };
}

/** op defSet { key, value } (Super Admin): the default for one setting. Leave value out to use what the setting is now. */
function defSet_(p, cfg, me) {
  const key = String(p.key || '');
  if (ADMIN_CFG_KEYS.indexOf(key) < 0) return { ok: false, error: 'invalid', message: 'That setting has no default here.' };
  let v;
  if (p.value === undefined || p.value === null) v = cfgText_(key, cfg[key]);
  else { const chk = cfgCheck_(key, p.value); if (!chk.ok) return chk; v = cfgText_(key, chk.v); }
  const was = defaultFor_(key).value;
  if (was === v) return { ok: true, key: key, def: defaultsOut_().cfg[key], message: 'That is already the default.' };
  defPut_(DEF_SETTING, key, v, me);
  audit_(me, 'Default changed', key, was + ' → ' + v);
  return { ok: true, key: key, def: defaultsOut_().cfg[key], message: 'Default saved.' };
}

/** op defAdopt (Super Admin): what every portal setting is now becomes its default. */
function defAdopt_(p, cfg, me) {
  const defs = defaults_(), changed = [];
  ADMIN_CFG_KEYS.forEach(key => {
    const v = cfgText_(key, cfg[key]), d = defaultFor_(key, defs);
    if (d.value === v && !d.builtin) return;
    defPut_(DEF_SETTING, key, v, me);
    if (d.value !== v) changed.push(key + ': ' + d.value + ' → ' + v);
  });
  audit_(me, 'Defaults set from the current settings', changed.length + (changed.length === 1 ? ' default' : ' defaults') + ' changed', changed.join('; '));
  return { ok: true, defaults: defaultsOut_(), message: changed.length ? 'The current settings are now the defaults.' : 'The defaults already matched.' };
}

/** op tplReset { _row, match: { Name } }: a template's Subject and Body back to its default wording. */
function tplReset_(p, cfg, me) {
  const s = ensureTab_(TAB.tpl, TEMPLATE_HEADERS), H = headers_(s), r = adminRow_(s, H, '__none__', '', p._row, p.match);
  if (r < 0) return MOVED;
  const cur = rowAt_(s, H, r), name = str_(cur.Name).trim(), d = defaults_().tpl[nameKey_(name)];
  if (!d) return { ok: false, error: 'invalid', message: 'This template has no default yet, so it cannot be reset.' };
  if (str_(cur.Subject) === d.subject && str_(cur.Body) === d.body) return { ok: true, template: rowOut_(s, H, r), message: 'It already matches the default.' };
  autoVersion_(me);
  if (H.col.Subject !== undefined) s.getRange(r, H.col.Subject + 1).setValue(cell_(d.subject));
  if (H.col.Body !== undefined) s.getRange(r, H.col.Body + 1).setValue(cell_(d.body));
  audit_(me, 'Template reset to default', name, '');
  return { ok: true, template: rowOut_(s, H, r), message: 'Back to the default wording.' };
}

/** op tplDefault { _row, match: { Name } } (Super Admin): a template's wording as it stands becomes its default. */
function tplDefault_(p, cfg, me) {
  const s = ensureTab_(TAB.tpl, TEMPLATE_HEADERS), H = headers_(s), r = adminRow_(s, H, '__none__', '', p._row, p.match);
  if (r < 0) return MOVED;
  const cur = rowAt_(s, H, r), name = str_(cur.Name).trim();
  if (!name) return { ok: false, error: 'invalid', message: 'Give the template a name first.' };
  defPut_(DEF_TPL_SUBJECT, name, str_(cur.Subject), me);
  defPut_(DEF_TPL_BODY, name, str_(cur.Body), me);
  audit_(me, 'Template default changed', name, '');
  return { ok: true, defaults: defaultsOut_(), message: 'This wording is now the default.' };
}

/* ---------------- versions ----------------
   Saved copies of the portal settings and the templates (VERSION_HEADERS), for the Super Admin alone. verSave keeps one on
   request; autoVersion_ keeps one just before a change made in the portal, at most one an hour; verRestore rolls everything
   back to one, after first keeping a copy of how things stood, so a rollback can itself be rolled back. A version never
   holds a family code, a token or anything from the Sheet-only settings. */

/** The portal settings and every template as they are now: { cfg: { key: text }, tpl: [{ name, subject, body }] }. */
function snapshot_(cfg) {
  const out = { cfg: {}, tpl: [] };
  ADMIN_CFG_KEYS.forEach(k => { out.cfg[k] = cfgText_(k, cfg[k]); });
  rowsIf_(TAB.tpl).forEach(t => { const n = str_(t.Name).trim(); if (n) out.tpl.push({ name: n, subject: str_(t.Subject), body: str_(t.Body) }); });
  return out;
}

/** Appends a Versions row unless the newest row already holds exactly this state. Returns its ID ('' when nothing was added). */
function versionAdd_(who, kind, note) {
  const sh = ensureTab_(TAB.versions, VERSION_HEADERS), H = headers_(sh), snap = snapshot_(config_());
  let json = JSON.stringify(snap), extra = '';
  if (json.length > VERSION_MAX_CHARS) { json = JSON.stringify({ cfg: snap.cfg, tpl: null }); extra = ' (settings only: the templates were too long to keep)'; }
  const rows = rows_(TAB.versions), last = rows.length ? rows[rows.length - 1] : null;
  if (last && kind === 'Automatic' && str_(last.Data) === json) return '';
  const id = 'V-' + Utilities.getUuid().replace(/-/g, '').slice(0, 8).toUpperCase(), r = Math.max(2, sh.getLastRow() + 1);
  const data = { ID: id, Saved: new Date(), 'Saved by': who, Kind: kind, Note: clean_(note, 200) + extra, Data: json };
  if (H.col.Data !== undefined) sh.getRange(r, H.col.Data + 1).setNumberFormat('@');
  sh.getRange(r, 1, 1, H.names.length).setValues([H.names.map(n => cell_(data[n] !== undefined ? data[n] : ''))]);
  // Old automatic versions make room; a Baseline or a Saved version is never deleted.
  const autos = [];
  rows.forEach((x, i) => { if (str_(x.Kind) === 'Automatic') autos.push(i + 2); });
  if (kind === 'Automatic') autos.push(r);
  for (let n = autos.length - VERSION_AUTO_KEEP, i = 0; n > 0; n--, i++) sh.deleteRow(autos[i] - i);
  return id;
}

/** Creates the Versions tab (run by setup). An empty one gets the Baseline: how things stand at that moment. */
function versionsTab_() {
  const had = !!SpreadsheetApp.getActive().getSheetByName(TAB.versions);
  const sh = ensureTab_(TAB.versions, VERSION_HEADERS);
  if (!had) { try { sh.protect().setDescription('Saved versions of the back office settings. Use the back office to roll back.').setWarningOnly(true); } catch (err) { console.warn('Versions tab protection: ' + err.message); } }
  if (sh.getLastRow() < 2) versionAdd_('Setup', 'Baseline', 'How things stood when versions began');
}

/** Called just before a portal change to a setting or a template: keeps a copy of how things stand, at most once an hour. */
function autoVersion_(me) {
  try {
    const props = PropertiesService.getScriptProperties(), last = Number(props.getProperty('verAuto')) || 0, now = Date.now();
    if (now - last < VERSION_AUTO_MS) return;
    props.setProperty('verAuto', String(now));
    versionAdd_(me ? me.name + ' <' + me.email + '>' : '', 'Automatic', 'Before a change' + (me ? ' by ' + me.name : ''));
  } catch (err) { console.warn('automatic version failed: ' + (err && err.message)); }
}

/** One Versions row's Data, or null when it is missing or not JSON. */
function versionData_(row) {
  try { const d = JSON.parse(str_(row.Data)); return d && d.cfg ? d : null; } catch (err) { return null; }
}

/** What op load sends a Super Admin: the newest versions, each with what differs from now (not the copies themselves). */
function versionsOut_(cfg) {
  const now = snapshot_(cfg), nowTpl = {};
  now.tpl.forEach(t => { nowTpl[nameKey_(t.name)] = t; });
  return rowsIf_(TAB.versions).map(v => {
    const d = versionData_(v);
    if (!str_(v.ID).trim() || !d) return null;
    const settings = ADMIN_CFG_KEYS.filter(k => d.cfg[k] !== undefined && d.cfg[k] !== now.cfg[k]).map(k => ({ key: k, then: d.cfg[k], now: now.cfg[k] }));
    const templates = (d.tpl || []).filter(t => { const n = nowTpl[nameKey_(t.name)]; return !n || n.subject !== t.subject || n.body !== t.body; }).map(t => t.name);
    return { id: str_(v.ID).trim(), saved: plain_(v.Saved), by: str_(v['Saved by']).replace(/\s*<.*>$/, ''), kind: str_(v.Kind), note: str_(v.Note), settings: settings, templates: templates, hasTemplates: !!d.tpl };
  }).filter(Boolean).slice(-VERSION_SHOW).reverse();
}

/** op verSave { note } (Super Admin): keeps a copy of the settings and templates as they are now. */
function verSave_(p, cfg, me) {
  const id = versionAdd_(me.name + ' <' + me.email + '>', 'Saved', p.note || '');
  audit_(me, 'Version saved', id, clean_(p.note, 200));
  return { ok: true, versions: versionsOut_(cfg), message: 'Version ' + id + ' saved.' };
}

/** op verRestore { id } (Super Admin): every portal setting and every template in that version goes back to what it was then.
    A copy of how things stand is kept first. A template that has since been deleted is added back; one made since is left alone. */
function verRestore_(p, cfg, me) {
  const id = str_(p.id).trim(), row = rowsIf_(TAB.versions).filter(v => str_(v.ID).trim() === id)[0], d = row ? versionData_(row) : null;
  if (!id || !d) return { ok: false, error: 'invalid', message: 'That version is not there any more. Press Reload.' };
  versionAdd_(me.name + ' <' + me.email + '>', 'Automatic', 'Before rolling back to ' + id);
  const values = {};
  let nSet = 0, nTpl = 0;
  ADMIN_CFG_KEYS.forEach(key => {
    if (d.cfg[key] === undefined) return;
    const was = cfgText_(key, cfg[key]), want = String(d.cfg[key]);
    if (was === want) return;
    const chk = cfgCheck_(key, want);
    cfgPut_(key, chk.ok ? chk.v : want);
    nSet++; values[key] = want;
    audit_(me, 'Setting rolled back', key, was + ' → ' + want);
  });
  if (d.tpl && d.tpl.length) {
    const s = ensureTab_(TAB.tpl, TEMPLATE_HEADERS), H = headers_(s), cur = rows_(TAB.tpl);
    d.tpl.forEach(t => {
      let r = -1;
      for (let i = 0; i < cur.length; i++) if (nameKey_(cur[i].Name) === nameKey_(t.name)) { r = i + 2; break; }
      if (r > 0 && str_(cur[r - 2].Subject) === t.subject && str_(cur[r - 2].Body) === t.body) return;
      if (r < 0) { s.appendRow(H.names.map(n => n === 'Name' ? cell_(t.name) : n === 'Notes' ? 'Brought back from version ' + id : '')); r = s.getLastRow(); }
      if (H.col.Subject !== undefined) s.getRange(r, H.col.Subject + 1).setValue(cell_(t.subject));
      if (H.col.Body !== undefined) s.getRange(r, H.col.Body + 1).setValue(cell_(t.body));
      nTpl++;
      audit_(me, 'Template rolled back', t.name, '');
    });
  }
  if (nSet) recompute_();
  const what = nSet + (nSet === 1 ? ' setting' : ' settings') + ' and ' + nTpl + (nTpl === 1 ? ' template' : ' templates');
  audit_(me, 'Rolled back to a saved version', id, what + (d.tpl ? '' : '; that version holds no template wording'));
  const fresh = config_();
  return { ok: true, values: values, templates: plainRows_(TAB.tpl).filter(t => str_(t.Name).trim()), versions: versionsOut_(fresh),
    message: nSet || nTpl ? 'Rolled back: ' + what + '.' : 'Everything already matched that version.' };
}

/** Run by the simple onEdit: one Audit row when someone changes Config, Admins or Defaults by hand in the Sheet, so the
    History screen shows changes made outside the back office too. Family codes are never written out. */
function sheetAudit_(e, sh, name) {
  try {
    const rg = e.range, r0 = rg.getRow(), rows = Math.min(rg.getNumRows(), 20), one = rg.getNumRows() === 1 && rg.getNumColumns() === 1;
    let who = '';
    try { who = str_(Session.getActiveUser().getEmail()).trim(); } catch (err) {}
    const me = { name: who || 'Someone with the Sheet open', email: '', level: 'Sheet' };
    const txt = v => str_(plain_(v === undefined || v === null ? '' : v)).slice(0, 200);
    const H = headers_(sh);
    for (let r = Math.max(2, r0); r < r0 + rows; r++) {
      const row = rowAt_(sh, H, r);
      if (name === TAB.cfg) {
        const key = str_(sh.getRange(r, 1).getValue()).trim();
        if (!key || rg.getColumn() > 2 || rg.getLastColumn() < 2) continue;
        const secret = CFG_SECRET_KEYS.indexOf(key) >= 0;
        audit_(me, 'Setting changed in the Sheet', key, secret ? 'changed (codes are not written here)' : (one ? txt(e.oldValue) + ' → ' : '→ ') + txt(sh.getRange(r, 2).getValue()));
      } else if (name === TAB.admins) {
        const col = one ? H.names[rg.getColumn() - 1] : '';
        audit_(me, 'Admins tab changed in the Sheet', str_(row.Email).trim() || 'row ' + r, one && col && col !== 'Last login' ? col + ': ' + txt(e.oldValue) + ' → ' + txt(e.value !== undefined ? e.value : sh.getRange(r, rg.getColumn()).getValue()) : levelOf_(row.Level) + (yes_(row.Active) ? '' : ', not active'));
      } else if (name === TAB.defaults) {
        audit_(me, 'Defaults tab changed in the Sheet', str_(row.Key).trim() || 'row ' + r, str_(row.Type));
      }
    }
  } catch (err) { console.warn('sheet audit failed: ' + (err && err.message)); }
}
