type OgFont = { name: string; data: ArrayBuffer; weight: 400 | 700; style: 'normal' }

/**
 * A Google Fonts subset holding only `text`, as TrueType (the image renderer can't read WOFF2), or null when it
 * can't be fetched: the image then falls back to the renderer's built-in font rather than failing the build.
 */
async function googleFont(family: string, weight: 400 | 700, text: string): Promise<OgFont | null> {
  try {
    const query = `family=${family.replace(/ /g, '+')}:wght@${weight}&text=${encodeURIComponent(text)}`
    const css = await (await fetch(`https://fonts.googleapis.com/css2?${query}`)).text()
    const url = css.match(/src: url\((.+?)\) format\('(?:opentype|truetype)'\)/)?.[1]
    if (!url) return null
    const res = await fetch(url)
    return res.ok ? { name: family, data: await res.arrayBuffer(), weight, style: 'normal' } : null
  } catch {
    return null
  }
}

/**
 * Geist (the site's font) for `text`, plus Inter Tight for the ₳ sign, which Geist doesn't have. Fetched at build
 * time, when the share images are rendered.
 */
export async function ogFonts(text: { regular: string; bold: string }): Promise<OgFont[]> {
  const fonts = await Promise.all([
    googleFont('Geist', 400, text.regular),
    googleFont('Geist', 700, text.bold),
    googleFont('Inter Tight', 700, '₳'),
  ])
  const loaded = fonts.filter((f): f is OgFont => !!f)
  if (loaded.length < fonts.length) console.warn('Share image: some fonts could not be loaded; using the built-in font for them')
  return loaded
}
