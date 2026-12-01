#!/usr/bin/env node
/* Builds v2/index.html: the live site (index.html) with Vincent's homepage (v2/home.html) in place of its Home section,
   his wording on the Register and My Registration pages, and the v2 styles and scripts. Everything else (The Reunion,
   Register, My Registration, the family code, the backend) is the live site's own, so v2 works as a whole website.

   Run it from the repo root after any change to index.html or v2/home.html, and commit v2/index.html with it:
     node v2/build.mjs
   It stops with an error if a piece of index.html it changes has moved or been reworded; fix the matching line below. */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const rootDir = join(here, '..');
let html = readFileSync(join(rootDir, 'index.html'), 'utf8');
const home = readFileSync(join(here, 'home.html'), 'utf8');
const V = '20261130c';   // bump with any change to v2.css or v2.js

function swap(from, to, label){
  const n = html.split(from).length - 1;
  if (n !== 1) throw new Error(`build: expected "${label}" once in index.html, found ${n}`);
  html = html.replace(from, () => to);
}

/* 1. The live-switch block stays on the main page only; v2 loads config.js on its own. */
const sw = html.match(/<!-- live-switch:[\s\S]*?<!-- \/live-switch -->\n/);
if (!sw) throw new Error('build: live-switch block not found in index.html');
swap(sw[0], '<script src="config.js?v=' + V + '"></script>\n', 'live-switch block');

/* 2. Vincent's homepage in place of the live one (a placeholder until paths are rewritten). */
const homeSec = html.match(/<section data-view="home">[\s\S]*?<\/section>/);
if (!homeSec) throw new Error('build: Home section not found in index.html');
swap(homeSec[0], '@@V2_HOME@@', 'Home section');

/* 3. Vincent's words on the Register and My Registration pages (4. Registration on his review). */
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
];
REG.forEach(([from, to, label]) => swap(from, to, label));

/* The lines app.js writes itself (the family-code box, the T-shirt label, after Save, Report a payment). */
const WORDS = {
  gateText: 'This part of the site is for members of the Lewis family. Open the link the reunion committee sent you, or enter the family code from it. This is the exciting part of this website. Please return often as the content will evolve. Enjoy',
  shirtLabel: 'Reunion T-shirt',
  doneText: 'We emailed you a private link to [their email]. It included the reunion registration fees, payment options, and a family code to return to this website to update your reservation. Use it to come back, change your registration, and report payments. This device will remember you too.',
  payHowMore: 'This section is to let the committee know you have made a payment and by which method. Please ensure your full name is on the payment option you choose or in the note section if you are sponsoring another family member in your or another family member\'s household branch.',
};

/* 4. Paths: v2/ sits one folder down, so every relative src, href and srcset gains ../ (not links to a #place, a full
   address, mailto: or tel:). home.html already has its own. */
html = html.replace(/(\s(?:src|href|srcset)=")(?!https?:|#|\/|mailto:|tel:|data:|\.\.\/)([^"]+)"/g, (m, a, p) => a + '../' + p + '"');
if (/url\((?!["']?(?:data:|https?:|#|%23))/.test(html)) throw new Error('build: a relative url() in the styles needs ../');

/* 5. v2's own styles, scripts and words. */
swap('</head>', '<link rel="stylesheet" href="v2.css?v=' + V + '">\n</head>', '</head>');
const app = html.match(/<script src="\.\.\/app\.js[^"]*"><\/script>\n/);
if (!app) throw new Error('build: app.js script tag not found');
swap(app[0], '<script>window.LR_WORDS = ' + JSON.stringify(WORDS) + ';</script>\n' + app[0] + '<script src="v2.js?v=' + V + '"></script>\n', 'app.js tag');
swap('@@V2_HOME@@', home.trim(), 'home placeholder');
swap('<!DOCTYPE html>\n', '<!DOCTYPE html>\n<!-- Made by v2/build.mjs from index.html and v2/home.html. Do not edit by hand: change those and run node v2/build.mjs. -->\n', 'doctype');

writeFileSync(join(here, 'index.html'), html);
console.log('v2/index.html written (' + html.length + ' bytes)');
