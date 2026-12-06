'use strict';

const APP_ORIGINS = [
  'http://127.0.0.1:7791/*',
  'http://localhost:7791/*',
];
const GOOGLE_ORIGINS = [
  'https://gemini.google.com/*',
  'https://accounts.google.com/*',
];

async function allowEmbeddedLogin() {
  if (!chrome.contentSettings?.cookies) return;
  for (const primaryPattern of APP_ORIGINS) {
    for (const secondaryPattern of GOOGLE_ORIGINS) {
      try {
        await chrome.contentSettings.cookies.set({
          primaryPattern,
          secondaryPattern,
          setting: 'allow',
          scope: 'third-party',
        });
      } catch (error) {
        console.warn('Unable to configure embedded Gemini login', error);
      }
    }
  }
}

chrome.runtime.onInstalled.addListener(() => { void allowEmbeddedLogin(); });
chrome.runtime.onStartup.addListener(() => { void allowEmbeddedLogin(); });
void allowEmbeddedLogin();
