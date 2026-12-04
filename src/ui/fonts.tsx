/*
 * Geist + Geist Mono for the Console UI.
 *
 * `next/font` can't be used yet: the legacy webpack CSS rules in next.config.ts make Next disable its
 * built-in CSS support, which next/font depends on. Until that config goes (#69), the fonts load from
 * Google Fonts like the legacy UI kit's fonts do. globals.css maps `font-sans` / `font-mono` to them.
 */
export const GEIST_HREF = 'https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600;700&family=Geist+Mono:wght@400;500&display=swap'

/** Put inside <head>. */
export function FontLinks() {
  return (
    <>
      <link rel='preconnect' href='https://fonts.googleapis.com' />
      <link rel='preconnect' href='https://fonts.gstatic.com' crossOrigin='anonymous' />
      <link rel='stylesheet' href={GEIST_HREF} />
    </>
  )
}
