// No 'use client': the root layout (a server component) inlines this script, so it must be a plain string here.

export const THEME_STORAGE_KEY = 'ada-drop:theme'

/**
 * Inline in <head> before anything paints: applies the stored choice, or the OS preference
 * when nothing is stored, so there is no theme flash on load. The storage key is a constant with no quotes
 * or `<`, so it goes in as a plain string literal.
 */
export const themeInitScript = `(function(){try{var k='${THEME_STORAGE_KEY}';var s=localStorage.getItem(k);var d=s==='dark'||(s!=='light'&&window.matchMedia('(prefers-color-scheme: dark)').matches);document.documentElement.classList.toggle('dark',d);document.documentElement.dataset.theme=d?'dark':'light'}catch(e){}})()`
