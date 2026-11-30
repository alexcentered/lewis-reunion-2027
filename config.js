/* Paste the Apps Script web-app URL (ends in /exec) between the quotes. Nothing else here is secret. */
window.LR = {
  /* Which homepage is live at lewisfamilyroots.com: 'v1' (the current site) or 'v2' (Vincent's homepage, v2/).
     With 'v2', the main address sends visitors to v2/, keeping their family code, private link and #place. Both stay
     online either way: lewisfamilyroots.com/v2/ always shows v2, and lewisfamilyroots.com/?v1 always shows v1. */
  live: 'v1',
  apiUrl: "https://script.google.com/macros/s/AKfycbxWbuV2mx6wxx8uVqMmty6O1FfD86oX_Qe5o99j3ZjN97NHSLrTrm6HVSdnAdXIaYWOQQ/exec",
  photosEnabled: false,  // Set to true when ready to enable photo uploads
  /* Which tabs are live. Home is always on. Add 'family', 'photos' or 'market' here to turn that tab on;
     remove it to hide the tab, its section and its Home tile again. Remove the whole line to show everything. */
  sections: ['home', 'reunion', 'register', 'me'],
  /* Which founding lines the Register branch list offers. The Our Family cards still show every line in the Branches tab.
     Delete this line to offer every line again. */
  registerLines: ['Lewis']
};
