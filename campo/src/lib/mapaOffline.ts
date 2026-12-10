// Imagens de satélite para uso sem internet.
// Com internet, toda imagem vista no mapa fica guardada no aparelho; o botão
// "Baixar mapa offline" baixa de uma vez a área de trabalho do cadastrador.
import L from 'leaflet'
import { db } from './db'

export const URL_SATELITE = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'
export const ATRIBUICAO = 'Imagens © Esri, Maxar, Earthstar Geographics'
export const ZOOM_MAX_NATIVO = 19
/** Limite de imagens por download (≈ 25 KB cada → ~150 MB no máximo). */
export const MAX_TILES = 6000

/** imagem transparente para quando não há satélite (sem o ícone de imagem quebrada) */
const VAZIO = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'

const chave = (z: number, x: number, y: number) => `sat/${z}/${x}/${y}`
const urlDe = (z: number, x: number, y: number) => URL_SATELITE.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y))

/** Camada que lê primeiro do aparelho e, com internet, busca e guarda. */
export const CamadaSatelite = L.TileLayer.extend({
  createTile(coords: L.Coords, done: L.DoneCallback) {
    const img = document.createElement('img')
    img.alt = ''
    img.setAttribute('role', 'presentation')
    const k = chave(coords.z, coords.x, coords.y)
    const mostrar = (blob: Blob) => {
      const u = URL.createObjectURL(blob)
      img.onload = () => { URL.revokeObjectURL(u); done(undefined, img) }
      img.onerror = () => { URL.revokeObjectURL(u); done(new Error('imagem'), img) }
      img.src = u
    }
    db.tiles.get(k).then(async (t) => {
      if (t) return mostrar(t.blob)
      if (!navigator.onLine) { img.src = VAZIO; return done(undefined, img) } // sem imagem: fundo liso
      try {
        const r = await fetch(urlDe(coords.z, coords.x, coords.y))
        if (!r.ok) throw new Error(String(r.status))
        const blob = await r.blob()
        db.tiles.put({ chave: k, blob, em: Date.now() }).catch(() => {})
        mostrar(blob)
      } catch {
        // sem CORS ou falha de rede: mostra direto (não fica guardada)
        img.onload = () => done(undefined, img)
        img.onerror = () => { img.src = VAZIO; done(undefined, img) }
        img.src = urlDe(coords.z, coords.x, coords.y)
      }
    }).catch(() => done(undefined, img))
    return img
  },
}) as unknown as new (url: string, o?: L.TileLayerOptions) => L.TileLayer

function tilesDaArea(b: L.LatLngBounds, z: number) {
  const n = 2 ** z
  const x = (lon: number) => Math.floor(((lon + 180) / 360) * n)
  const y = (lat: number) => {
    const r = (lat * Math.PI) / 180
    return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n)
  }
  return { x0: x(b.getWest()), x1: x(b.getEast()), y0: y(b.getNorth()), y1: y(b.getSouth()) }
}

/** Planeja o download: do zoom 12 até o maior zoom que caiba no limite. */
export function planejar(b: L.LatLngBounds, zMin = 12, zMax = ZOOM_MAX_NATIVO) {
  let total = 0
  let ate = zMin
  for (let z = zMin; z <= zMax; z++) {
    const t = tilesDaArea(b, z)
    const n = (t.x1 - t.x0 + 1) * (t.y1 - t.y0 + 1)
    if (total + n > MAX_TILES && z > zMin + 2) break
    total += n
    ate = z
  }
  return { zMin, zMax: ate, total, mb: Math.round((total * 25) / 1024) }
}

export async function baixarArea(b: L.LatLngBounds, plano: { zMin: number; zMax: number; total: number },
  aoAvancar: (feito: number, total: number) => void, cancelado: () => boolean) {
  const fila: [number, number, number][] = []
  for (let z = plano.zMin; z <= plano.zMax; z++) {
    const t = tilesDaArea(b, z)
    for (let x = t.x0; x <= t.x1; x++) for (let y = t.y0; y <= t.y1; y++) fila.push([z, x, y])
  }
  let feito = 0
  let falhas = 0
  let i = 0
  async function trabalhador() {
    while (i < fila.length && !cancelado()) {
      const [z, x, y] = fila[i++]
      const k = chave(z, x, y)
      try {
        if (!(await db.tiles.get(k))) {
          const r = await fetch(urlDe(z, x, y))
          if (!r.ok) throw new Error(String(r.status))
          await db.tiles.put({ chave: k, blob: await r.blob(), em: Date.now() })
        }
      } catch {
        falhas++
      }
      aoAvancar(++feito, fila.length)
    }
  }
  await Promise.all(Array.from({ length: 6 }, trabalhador))
  return { feito, falhas }
}

export async function imagensGuardadas() {
  return db.tiles.count()
}

/** Apaga as imagens guardadas (libera espaço). */
export async function limparImagens() {
  await db.tiles.clear()
}
