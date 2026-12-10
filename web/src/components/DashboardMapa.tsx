// Mapa do dashboard: pontos cadastrados no período, coloridos por cadastrador.
import { useEffect, useMemo, useRef, useState } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { pontosCadastrados, PALETA, type PontoCadastradoMapa } from '../lib/mapa'
import { msgErro } from '../lib/supabase'

const ESRI_SAT = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'
const OSM = 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png'

export default function DashboardMapa({ contrato, de, ate, colaborador }: { contrato: string; de: string | null; ate: string | null; colaborador: string }) {
  const div = useRef<HTMLDivElement>(null)
  const mapa = useRef<L.Map | null>(null)
  const grupo = useRef<L.LayerGroup | null>(null)
  const [pontos, setPontos] = useState<PontoCadastradoMapa[]>([])
  const [carregando, setCarregando] = useState(false)
  const [erro, setErro] = useState('')

  useEffect(() => {
    if (!div.current || mapa.current) return
    const m = L.map(div.current, { preferCanvas: true }).setView([-4.5, -39.3], 7)
    const ruas = L.tileLayer(OSM, { maxZoom: 20, maxNativeZoom: 19, attribution: '© OpenStreetMap' }).addTo(m)
    const sat = L.tileLayer(ESRI_SAT, { maxZoom: 20, maxNativeZoom: 19, attribution: 'Imagens © Esri' })
    L.control.layers({ Ruas: ruas, Satélite: sat }).addTo(m)
    grupo.current = L.layerGroup().addTo(m)
    mapa.current = m
    return () => { m.remove(); mapa.current = null }
  }, [])

  useEffect(() => {
    setCarregando(true)
    setErro('')
    pontosCadastrados(contrato || null, de ?? undefined, ate ?? undefined)
      .then(setPontos)
      .catch((e) => setErro(msgErro(e)))
      .finally(() => setCarregando(false))
  }, [contrato, de, ate])

  const filtrados = useMemo(
    () => pontos.filter((p) => !colaborador || (colaborador.startsWith('nome:') ? `nome:${p.colaborador}` === colaborador : p.created_by === colaborador)),
    [pontos, colaborador])
  const cores = useMemo(() => {
    const nomes = [...new Set(filtrados.map((p) => p.colaborador))].sort()
    return new Map(nomes.map((nm, i) => [nm, PALETA[i % PALETA.length]]))
  }, [filtrados])

  useEffect(() => {
    const g = grupo.current, m = mapa.current
    if (!g || !m) return
    g.clearLayers()
    for (const p of filtrados) {
      L.circleMarker([p.latitude, p.longitude], { radius: 4, weight: 1, color: '#0e1a2b', fillColor: cores.get(p.colaborador), fillOpacity: 0.95 })
        .bindPopup(`<b>${p.codigo}</b><br>${p.colaborador}<br>${p.dia.split('-').reverse().join('/')} · ${p.posicao ?? 'sem posição'}`)
        .addTo(g)
    }
    if (filtrados.length) m.fitBounds(L.latLngBounds(filtrados.map((p) => [p.latitude, p.longitude] as [number, number])), { padding: [20, 20], maxZoom: 17 })
  }, [filtrados, cores])

  return (
    <div className="painel">
      <h3>Mapa da produção {carregando && <small className="nota">carregando…</small>}</h3>
      {erro && <div className="alerta erro">{erro}</div>}
      <div className="dash-mapa">
        <div ref={div} className="mapa-leaflet" />
        <div className="mapa-legenda">
          <ul>{[...cores.entries()].map(([nm, c]) => <li key={nm}><i style={{ background: c }} />{nm} ({filtrados.filter((p) => p.colaborador === nm).length})</li>)}</ul>
        </div>
      </div>
      <p className="nota">{filtrados.length.toLocaleString('pt-BR')} ponto(s) com localização no período e filtros escolhidos.</p>
    </div>
  )
}
