// Génère les images de l'installateur NSIS (BMP 24 bits) à partir du logo Relay :
//   build/installerSidebar.bmp    164×314  accueil et fin de l'installateur
//   build/uninstallerSidebar.bmp  164×314  accueil et fin du désinstallateur
//   build/installerHeader.bmp     150×57   en-tête des pages intermédiaires
// Lancé automatiquement par « npm run dist:win » et « npm run release:win » (npm run installer:art pour le lancer seul).
// Les couleurs reprennent les tokens de src/index.css (--bg, --surface, --text, --text-3, --accent) ; le logo est celui de BrandMark.tsx.
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outDir = path.join(root, 'build')

const colors = { bg: '#07080c', top: '#10131c', text: '#eef0f7', muted: '#7b849b', accent: '#8b6bff' }
const font = "Bahnschrift, 'Segoe UI', Arial, sans-serif"

const logoPath = 'M456.4 436.8C401.6 384.7 341 326.7 324 310.2L308.5 295.1L385.6 295C468.4 295 467.6 295 475.3 289.8C477.3 288.5 493.9 273.9 512.2 257.4C542.6 230 558.9 215.5 592.2 186.2C607.9 172.3 612.2 167.4 617.3 157.2C621.4 148.8 621.5 148.5 621.5 138.1C621.5 128.1 621.3 127 618.3 121C611.6 107.5 599.1 98.1 580.5 92.6C573.6 90.6 571.6 90.6 383.4 90L193.2 89.5L155.4 53.5C134.6 33.7 114.5 14.5 110.6 10.8L103.5 4.1L358 4.3L612.5 4.5L622.4 6.8C691.6 22.7 732.3 68.8 732.4 131C732.4 198.2 683.8 259.3 609 286.3C590 293.1 570.5 297 541.1 299.7L532.7 300.5L591.6 358.5C624 390.4 662.5 428.2 677.1 442.5C691.7 456.8 703.8 468.8 703.9 469.2C703.9 469.7 656.1 470 597.7 470L491.3 470L456.4 436.8ZM5.6 413.8C6.7 412.5 17.3 400.5 29 387C40.8 373.5 56.3 355.9 63.5 347.9C70.6 339.9 81.7 327.6 88 320.5C94.3 313.4 105.6 300.8 113 292.5C120.5 284.3 143.6 258.1 164.5 234.5C185.3 210.8 207.1 186.2 212.9 179.8L223.3 168L372.2 168C454 168 521 168.3 520.9 168.8C520.8 169.2 514.9 175.1 507.7 181.9C500.4 188.7 479.6 208.4 461.3 225.6L428.2 257L348.6 257L269.1 257L266.7 259.2C265.3 260.5 252.6 274.3 238.3 290C224 305.7 202.3 329.5 189.9 343C177.6 356.5 164.9 370.4 161.8 373.9L156.1 380.2L99.8 393.6C68.8 401 39.5 408 34.5 409.1C29.5 410.2 21.1 412.2 15.8 413.6C3.8 416.6 3.1 416.6 5.6 413.8Z'

/** Logo 128×128 (même dessin que BrandMark.tsx), à placer dans un groupe transformé. */
const logo = `
  <rect x="2" y="2" width="124" height="124" rx="30" fill="#0b0d13" stroke="#2a3042" stroke-width="2"/>
  <path transform="translate(18 34.42) scale(0.12483)" fill="#fff" d="${logoPath}"/>`

function sidebarSvg() {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="164" height="314" viewBox="0 0 164 314">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${colors.top}"/><stop offset="1" stop-color="${colors.bg}"/></linearGradient>
    <radialGradient id="glow" cx="50%" cy="36%" r="62%"><stop offset="0" stop-color="${colors.accent}" stop-opacity="0.4"/><stop offset="1" stop-color="${colors.accent}" stop-opacity="0"/></radialGradient>
  </defs>
  <rect width="164" height="314" fill="url(#bg)"/>
  <rect width="164" height="314" fill="url(#glow)"/>
  <g transform="translate(34 76) scale(0.75)">${logo}</g>
  <text x="82" y="204" text-anchor="middle" font-family="${font}" font-size="21" font-weight="600" letter-spacing="6" fill="${colors.text}">RELAY</text>
  <text x="82" y="226" text-anchor="middle" font-family="${font}" font-size="9.5" fill="${colors.muted}">Votre bibliothèque de jeux</text>
</svg>`
}

function headerSvg() {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="150" height="57" viewBox="0 0 150 57">
  <defs>
    <radialGradient id="glow" cx="50%" cy="50%" r="60%"><stop offset="0" stop-color="${colors.accent}" stop-opacity="0.3"/><stop offset="1" stop-color="${colors.accent}" stop-opacity="0"/></radialGradient>
  </defs>
  <rect width="150" height="57" fill="${colors.bg}"/>
  <rect width="150" height="57" fill="url(#glow)"/>
  <g transform="translate(97 10.5) scale(0.28)">${logo}</g>
</svg>`
}

/** BMP 24 bits : l'encodeur de sharp ne gère pas ce format, NSIS ne lit que lui. Lignes de bas en haut, en BGR, alignées sur 4 octets. */
function encodeBmp({ data, info }) {
  const { width, height } = info
  const rowSize = Math.ceil((width * 3) / 4) * 4
  const pixelBytes = rowSize * height
  const header = Buffer.alloc(54)
  header.write('BM', 0, 'ascii')
  header.writeUInt32LE(54 + pixelBytes, 2)
  header.writeUInt32LE(54, 10)
  header.writeUInt32LE(40, 14)
  header.writeInt32LE(width, 18)
  header.writeInt32LE(height, 22)
  header.writeUInt16LE(1, 26)
  header.writeUInt16LE(24, 28)
  header.writeUInt32LE(pixelBytes, 34)
  header.writeInt32LE(2835, 38)
  header.writeInt32LE(2835, 42)
  const body = Buffer.alloc(pixelBytes)
  for (let y = 0; y < height; y += 1) {
    const sourceRow = height - 1 - y
    for (let x = 0; x < width; x += 1) {
      const source = (sourceRow * width + x) * 3
      const target = y * rowSize + x * 3
      body[target] = data[source + 2]
      body[target + 1] = data[source + 1]
      body[target + 2] = data[source]
    }
  }
  return Buffer.concat([header, body])
}

async function renderBmp(svg) {
  const raw = await sharp(Buffer.from(svg)).flatten({ background: colors.bg }).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  return encodeBmp(raw)
}

await mkdir(outDir, { recursive: true })
const sidebar = await renderBmp(sidebarSvg())
await writeFile(path.join(outDir, 'installerSidebar.bmp'), sidebar)
await writeFile(path.join(outDir, 'uninstallerSidebar.bmp'), sidebar)
await writeFile(path.join(outDir, 'installerHeader.bmp'), await renderBmp(headerSvg()))
console.log('Images de l’installateur générées dans build/ (installerSidebar, uninstallerSidebar, installerHeader).')
