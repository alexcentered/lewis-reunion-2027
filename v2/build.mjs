#!/usr/bin/env node
/* Builds the main page, index.html at the site root (lewisfamilyroots.com): the original site (og/index.html, kept online
   at /og/) with Vincent's homepage (v2/home.html) in place of its Home section, his wording on the Register and My
   Registration pages, and the v2 styles and scripts. Everything else (The Reunion, Register, My Registration, the family
   code, the backend) is the original site's own, so both work as whole websites.

   og/index.html is the page you edit by hand (its paths start with ../). Run this from the repo root after any change to
   it or to v2/home.html, and commit index.html with it:
     node v2/build.mjs
   It stops with an error if a piece of og/index.html it changes has moved or been reworded; fix the matching line below. */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const rootDir = join(here, '..');
let html = readFileSync(join(rootDir, 'og', 'index.html'), 'utf8');
const home = readFileSync(join(here, 'home.html'), 'utf8');
const V = '20261202a';   // bump with any change to v2.css or v2.js

function swap(from, to, label){
  const n = html.split(from).length - 1;
  if (n !== 1) throw new Error(`build: expected "${label}" once in og/index.html, found ${n}`);
  html = html.replace(from, () => to);
}

/* 1. Paths: og/ sits one folder down, so its relative src, href and srcset start with ../; the main page is at the root. */
html = html.replace(/(\s(?:src|href|srcset)=")\.\.\/(?!\.\.\/)/g, '$1');
if (/(?:src|href|srcset)="\.\.\//.test(html)) throw new Error('build: a path in og/index.html goes up more than one folder');
if (/url\((?!["']?(?:data:|https?:|#|%23))/.test(html)) throw new Error('build: a relative url() in og/index.html needs fixing for the root');

/* 2. The live switch, on the main page only. config.js says which version the main address shows: 'v2' (this page) or
   'v1' (the original site, og/). With 'v1', or ?v1 in the address (links from before Dec 2026), it sends visitors on to
   og/, keeping ?c= (the family code), ?t= (a private link) and the #place. */
const cfg = html.match(/<!-- The original site[^\n]*-->\n(<script src="config\.js\?v=[^"]*"><\/script>\n)/);
if (!cfg) throw new Error('build: the config.js line at the top of og/index.html not found');
swap(cfg[0], '<!-- live-switch: config.js says which version lewisfamilyroots.com shows (live: \'v2\' or \'v1\'). With \'v1\', or ?v1 in\n' +
  '     the address, this page sends visitors on to og/ (the original site), keeping ?c=, ?t= and the #place. -->\n' + cfg[1] +
  '<script>\n(function(){\n' +
  '  var q = location.search;\n' +
  '  /* ?v2 comes from the old /v2/ address (v2/index.html); take it out again. */\n' +
  '  if (/[?&]v2(=|&|$)/.test(q)) { q = q.replace(/[?&]v2(=[^&]*)?(?=&|$)/g, \'\').replace(/^&/, \'?\'); try { history.replaceState(null, \'\', location.pathname + q + location.hash); } catch (e) {} }\n' +
  '  if ((window.LR || {}).live === \'v1\' || /[?&]v1(=|&|$)/.test(q)) location.replace(\'og/\' + q + location.hash);\n' +
  '})();\n</script>\n<!-- /live-switch -->\n', 'config.js line');

/* 3. Vincent's homepage in place of the original one (a placeholder, filled in last). */
const homeSec = html.match(/<section data-view="home">[\s\S]*?<\/section>/);
if (!homeSec) throw new Error('build: Home section not found in og/index.html');
swap(homeSec[0], '@@V2_HOME@@', 'Home section');

/* 4. Vincent's words on the Register and My Registration pages (4. Registration on his review). */
const REG = [
  ['<p>One person fills this in for everyone traveling together. You can come back and change it any time before the reunion.</p>',
   '<p>One person fills this in for everyone traveling together. You can come back and update it at any time before the registration closes. This information will aid in building the family tree page to be released on this website at another date, TBD</p>', 'Register: the top'],
  ['<p class="sub">The main contact for your household.</p>',
   '<p class="sub">The main contact for your household. This section is used to register the household branch, which is later used to populate your family tree branch. Each person attending the reunion must be added to the Who\'s coming section below.</p>', 'Register: About you'],
  ['<p class="sub">Everyone in your household who is attending, including you. Age group is each person\'s age on July 2, 2027; fees go by age group.</p>',
   '<p class="sub">Enter the names of everyone in your household who is attending the reunion, including you. Our reunion registration fees are categorized by age group. Please select the age group the person coming falls within on July 2, 2027. Be sure to select a commemorative reunion T-Shirt size and any dietary needs for each person coming.</p>', 'Register: Who\'s coming'],
  ['<p class="sub">Which days will you be with us?</p>',
   '<p class="sub">Which days will you be with us? Once you have booked your lodging, please let us know here. The hotel group rate has a minimum participation requirement.</p>', 'Register: Dates & lodging'],
  ['<p class="hint">A payment counts toward your balance once the committee confirms it arrived.</p>',
   '<p class="hint">A payment counts toward your balance once the committee confirms it arrived. Payment confirmation is sent via email by the committee treasurer once your payment reaches the bank. The committee will confirm it, and it will be reflected here under your registration. No payment information is stored here.</p>', 'My Registration: Payments'],
  /* Vincent's Dec 1 email: The Reunion page, Good to know and the venue cards. */
  ['<summary>What does it cost?</summary>', '<summary>What does it cost to register?</summary>', 'Reunion: cost question'],
  ['<summary>My last name isn\'t Lewis or Antone.</summary>', '<summary>My last name isn\'t Lewis.</summary>', 'Reunion: last name question'],
  ['<p>Your contact details, attendees and payments are visible only to you and the reunion committee. The “Who\'s coming” list shows only your household name, branch, city and how many people are coming, and only if you tick that box. Stories, tributes and photos you share are visible to family members who have this page.</p>',
   '<p>Your contact details, attendees and payments are visible only to you and the reunion committee. The “Who\'s coming” list shows only your household name, branch, city, and how many people are coming, and only if you tick that box. Later, when the option is available, your stories, tributes, and photos you share will be visible to family members who have this page.</p>', 'Reunion: who can see what I enter'],
  ['<h3>Clo and Aunt Do\'s Place</h3>', '<h3>Uncle Clo and Aunt Dot\'s Place</h3>', 'Reunion: gathering place name'],
  ['<p id="faqPay">Pay the committee using the method they post here. Then go to My Registration and report the payment. Your balance updates once the committee\'s payment verifier confirms the money arrived. A reported payment shows as “awaiting confirmation” until then.</p>',
   '<p id="faqPay">Pay the committee using the method posted on your My Registration page. Then report the payment under your registration number. Your balance updates once the committee\'s treasurer confirms your payment has been deposited in the bank. Until then, it shows as “awaiting confirmation.”</p>', 'Reunion: how do I pay'],
];
REG.forEach(([from, to, label]) => swap(from, to, label));

/* The lines app.js writes itself (the family-code box, the T-shirt label, after Save, Report a payment). */
const WORDS = {
  faqFeesDue: 'Please register now and pay in installments.',
  faqPay: 'Pay the committee using the method posted on your My Registration page. Then report the payment under your registration number. Your balance updates once the committee\'s treasurer confirms your payment has been deposited in the bank. Until then, it shows as “awaiting confirmation.”',
  gateText: 'This part of the site is for members of the Lewis family. Open the link the reunion committee sent you, or enter the family code from it. This is the exciting part of this website. Please return often as the content will evolve. Enjoy',
  shirtLabel: 'Reunion T-shirt',
  doneText: 'We emailed you a private link to [their email]. It included the reunion registration fees, payment options, and a family code to return to this website to update your reservation. Use it to come back, change your registration, and report payments. This device will remember you too.',
  payHowMore: 'This section is to let the committee know you have made a payment and by which method. Please ensure your full name is on the payment option you choose or in the note section if you are sponsoring another family member in your or another family member\'s household branch.',
};

/* 5. v2's own styles, scripts and words. */
swap('</head>', '<link rel="stylesheet" href="v2/v2.css?v=' + V + '">\n</head>', '</head>');
const app = html.match(/<script src="app\.js[^"]*"><\/script>\n/);
if (!app) throw new Error('build: app.js script tag not found');
swap(app[0], '<script>window.LR_WORDS = ' + JSON.stringify(WORDS) + ';</script>\n' + app[0] + '<script src="v2/v2.js?v=' + V + '"></script>\n', 'app.js tag');
swap('@@V2_HOME@@', home.trim(), 'home placeholder');
swap('<!DOCTYPE html>\n', '<!DOCTYPE html>\n<!-- Made by v2/build.mjs from og/index.html and v2/home.html. Do not edit by hand: change those and run node v2/build.mjs. -->\n', 'doctype');

writeFileSync(join(rootDir, 'index.html'), html);
console.log('index.html written (' + html.length + ' bytes)');
