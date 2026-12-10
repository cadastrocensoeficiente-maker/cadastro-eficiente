// Mapa do contrato no app: pontos do censo anterior despachados para mim
// (coloridos como o painel definiu; cinza = já editado), meus limites,
// transformadores/medidores e minha posição. Funciona sem internet.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { db, type CensoLocal } from '../lib/db'
import { COR_EDITADO, COR_PADRAO, corDoPonto, editado, valorAnterior } from '../lib/censo'
import { ATRIBUICAO, CamadaSatelite, URL_SATELITE, ZOOM_MAX_NATIVO, baixarArea, imagensGuardadas, limparImagens, planejar } from '../lib/mapaOffline'
import { useOnline } from './BarraStatus'
import type { Tela, Usuario } from '../App'

const forma = (tipo: string, cor: string) => {
  const f = tipo === 'transformador' ? '<polygon points="9,1 17,16 1,16" />'
    : tipo === 'medidor' ? '<rect x="2" y="2" width="14" height="14" rx="2" />' : '<polygon points="9,1 17,9 9,17 1,9" />'
  return `<svg width="18" height="18" viewBox="0 0 18 18"><g fill="${cor}" stroke="#111" stroke-width="1.5">${f}</g></svg>`
}

function distancia(a: L.LatLng, b: L.LatLng) {
  const m = a.distanceTo(b)
  return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(1)} km`
}

export default function Mapa({ usuario, contractId, irPara }: { usuario: Usuario; contractId: string; irPara: (t: Tela) => void }) {
  const online = useOnline()
  const contrato = useLiveQuery(() => db.contratos.get(contractId).then((c) => c ?? null), [contractId])
  const censo = useLiveQuery(() => db.censo.where('contractId').equals(contractId).toArray(), [contractId])
  const areas = useLiveQuery(() => db.areas.where('contractId').equals(contractId).toArray(), [contractId])
  const camadas = useLiveQuery(() => db.camadas.where('contractId').equals(contractId).toArray(), [contractId])
  const itens = useLiveQuery(() => db.camadaItens.where('contractId').equals(contractId).toArray(), [contractId])
  const meus = useLiveQuery(() => db.pontos.where('[contractId+userId]').equals([contractId, usuario.id]).toArray(), [contractId, usuario.id])

  const div = useRef<HTMLDivElement>(null)
  const mapa = useRef<L.Map | null>(null)
  const g = useRef<{ censo: L.LayerGroup; areas: L.LayerGroup; camadas: L.LayerGroup; meus: L.LayerGroup; eu: L.LayerGroup } | null>(null)
  const enquadrado = useRef(false)
  const [eu, setEu] = useState<{ ll: L.LatLng; prec: number } | null>(null)
  const [sel, setSel] = useState<CensoLocal | null>(null)
  const [soPendentes, setSoPendentes] = useState(false)
  const [legenda, setLegenda] = useState(false)
  const [offline, setOffline] = useState<null | { fase: 'plano' | 'baixando' | 'fim'; total: number; mb: number; feito: number; falhas: number; zMax: number }>(null)
  const cancelar = useRef(false)
  const [guardadas, setGuardadas] = useState<number | null>(null)

  const cfg = contrato?.censoConfig

  // o mapa ocupa a tela toda abaixo da barra de status (que muda de altura no APK)
  const raiz = useRef<HTMLElement>(null)
  const [topo, setTopo] = useState(58)
  useLayoutEffect(() => {
    const medir = () => {
      let y = 0
      let el = raiz.current?.previousElementSibling as HTMLElement | null
      while (el) { y = Math.max(y, el.getBoundingClientRect().bottom); el = el.previousElementSibling as HTMLElement | null }
      setTopo(y)
      mapa.current?.invalidateSize()
    }
    medir()
    window.addEventListener('resize', medir)
    const t = setInterval(medir, 1500)
    return () => { window.removeEventListener('resize', medir); clearInterval(t) }
  })

  // ---------- mapa ----------
  useEffect(() => {
    if (!div.current || mapa.current) return
    const m = L.map(div.current, { preferCanvas: true, zoomControl: false, maxZoom: 21 }).setView([-4.5, -39.3], 8)
    new CamadaSatelite(URL_SATELITE, { maxZoom: 21, maxNativeZoom: ZOOM_MAX_NATIVO, attribution: ATRIBUICAO }).addTo(m)
    L.control.zoom({ position: 'topright' }).addTo(m)
    L.control.scale({ imperial: false, position: 'bottomleft' }).addTo(m)
    g.current = { areas: L.layerGroup().addTo(m), camadas: L.layerGroup().addTo(m), censo: L.layerGroup().addTo(m), meus: L.layerGroup().addTo(m), eu: L.layerGroup().addTo(m) }
    m.on('click', () => setSel(null))
    mapa.current = m
    // tamanho certo depois que a tela termina de montar
    setTimeout(() => m.invalidateSize(), 100)
    return () => { m.remove(); mapa.current = null; g.current = null }
  }, [])

  // minha posição (GPS contínuo enquanto o mapa está aberto)
  useEffect(() => {
    if (!navigator.geolocation) return
    const id = navigator.geolocation.watchPosition(
      (p) => setEu({ ll: L.latLng(p.coords.latitude, p.coords.longitude), prec: p.coords.accuracy }),
      () => {},
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 30000 },
    )
    return () => navigator.geolocation.clearWatch(id)
  }, [])
  useEffect(() => {
    const gg = g.current
    if (!gg || !eu) return
    gg.eu.clearLayers()
    L.circle(eu.ll, { radius: eu.prec, color: '#2563eb', weight: 1, fillOpacity: 0.12, interactive: false }).addTo(gg.eu)
    L.circleMarker(eu.ll, { radius: 8, color: '#fff', weight: 3, fillColor: '#2563eb', fillOpacity: 1, interactive: false }).addTo(gg.eu)
  }, [eu])

  // pontos do censo
  useEffect(() => {
    const gg = g.current
    if (!gg || !censo) return
    gg.censo.clearLayers()
    for (const c of censo) {
      if (c.latitude === null || c.longitude === null) continue
      if (soPendentes && editado(c)) continue
      const selecionado = sel?.id === c.id
      L.circleMarker([c.latitude, c.longitude], {
        radius: selecionado ? 11 : 8, color: selecionado ? '#fff' : '#111', weight: selecionado ? 3 : 1.5,
        fillColor: corDoPonto(c, cfg), fillOpacity: 0.95, bubblingMouseEvents: false,
      }).on('click', () => setSel(c)).addTo(gg.censo)
    }
  }, [censo, cfg, soPendentes, sel?.id])

  // meus pontos novos ainda no celular
  useEffect(() => {
    const gg = g.current
    if (!gg || !meus) return
    gg.meus.clearLayers()
    for (const p of meus) {
      if (p.latitude === null || p.longitude === null || p.censoId) continue
      L.circleMarker([p.latitude, p.longitude], { radius: 6, color: '#0b4ea2', weight: 3, fillColor: '#fff', fillOpacity: 1, bubblingMouseEvents: false })
        .on('click', () => irPara({ nome: 'cadastro', contractId, localId: p.localId, voltarMapa: true }))
        .addTo(gg.meus)
    }
  }, [meus])

  // limites
  useEffect(() => {
    const gg = g.current
    if (!gg || !areas) return
    gg.areas.clearLayers()
    for (const a of areas) {
      L.geoJSON(a.geojson as GeoJSON.GeoJsonObject, {
        style: a.geral ? { color: a.cor, weight: 3, dashArray: '8 6', fill: false } : { color: a.cor, weight: 4, fillOpacity: 0.06 },
        interactive: false,
      }).addTo(gg.areas)
    }
  }, [areas])

  // transformadores / medidores
  useEffect(() => {
    const gg = g.current
    if (!gg || !camadas || !itens) return
    gg.camadas.clearLayers()
    const porId = new Map(camadas.map((c) => [c.id, c]))
    const icones = new Map(camadas.map((c) => [c.id, L.divIcon({ className: 'icone-camada', html: forma(c.tipo, c.cor), iconSize: [18, 18], iconAnchor: [9, 9] })]))
    for (const it of itens) {
      const c = porId.get(it.camadaId)
      if (!c) continue
      L.marker([it.latitude, it.longitude], { icon: icones.get(c.id)! })
        .bindPopup(`<b>${c.nome}</b>${it.rotulo ? `<br>${it.rotulo.replace(/</g, '&lt;')}` : ''}`)
        .addTo(gg.camadas)
    }
  }, [camadas, itens])

  // enquadra a área de trabalho na primeira abertura
  const limitesTrabalho = useMemo(() => {
    const pts: [number, number][] = []
    for (const a of (areas ?? []).filter((x) => !x.geral)) {
      const b = L.geoJSON(a.geojson as GeoJSON.GeoJsonObject).getBounds()
      if (b.isValid()) pts.push([b.getSouth(), b.getWest()], [b.getNorth(), b.getEast()])
    }
    if (!pts.length) for (const c of censo ?? []) if (c.latitude !== null && c.longitude !== null) pts.push([c.latitude, c.longitude])
    if (!pts.length) for (const p of meus ?? []) if (p.latitude !== null && p.longitude !== null) pts.push([p.latitude, p.longitude])
    // sem limite do cadastrador nem pontos: usa o limite do município
    if (!pts.length) for (const a of (areas ?? []).filter((x) => x.geral)) {
      const b = L.geoJSON(a.geojson as GeoJSON.GeoJsonObject).getBounds()
      if (b.isValid()) pts.push([b.getSouth(), b.getWest()], [b.getNorth(), b.getEast()])
    }
    return pts.length ? L.latLngBounds(pts) : null
  }, [areas, censo, meus])

  useEffect(() => {
    const m = mapa.current
    if (!m || enquadrado.current || !censo || !areas || !meus) return
    if (limitesTrabalho) m.fitBounds(limitesTrabalho, { padding: [30, 30], maxZoom: 17 })
    else if (eu) m.setView(eu.ll, 16)
    else return
    enquadrado.current = true
  }, [limitesTrabalho, eu, censo, areas, meus])

  useEffect(() => { imagensGuardadas().then(setGuardadas).catch(() => {}) }, [offline?.fase])

  const contagem = useMemo(() => {
    const total = censo?.length ?? 0
    const feitos = censo?.filter(editado).length ?? 0
    return { total, feitos }
  }, [censo])

  function centralizarEmMim() {
    if (eu) mapa.current?.setView(eu.ll, Math.max(mapa.current.getZoom(), 17))
    else alert('Aguardando sinal do GPS…')
  }

  function abrirOffline() {
    const b = limitesTrabalho ?? mapa.current?.getBounds()
    if (!b) return
    const p = planejar(b.pad(0.05))
    setOffline({ fase: 'plano', total: p.total, mb: p.mb, feito: 0, falhas: 0, zMax: p.zMax })
  }

  async function baixar() {
    const b = (limitesTrabalho ?? mapa.current!.getBounds()).pad(0.05)
    const p = planejar(b)
    cancelar.current = false
    setOffline({ fase: 'baixando', total: p.total, mb: p.mb, feito: 0, falhas: 0, zMax: p.zMax })
    const nav = navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<{ release: () => Promise<void> }> } }
    const trava = await nav.wakeLock?.request('screen').catch(() => undefined)
    const r = await baixarArea(b, p, (feito, total) => setOffline((o) => (o ? { ...o, feito, total } : o)), () => cancelar.current)
    trava?.release().catch(() => {})
    localStorage.setItem(`mapa-offline-${contractId}`, new Date().toISOString())
    setOffline((o) => (o ? { ...o, fase: 'fim', feito: r.feito, falhas: r.falhas } : o))
  }

  function abrirPonto(c: CensoLocal) {
    const local = meus?.find((p) => p.censoId === c.id)
    if (local) irPara({ nome: 'cadastro', contractId, localId: local.localId, voltarMapa: true })
    else irPara({ nome: 'cadastro', contractId, censoId: c.id })
  }

  if (contrato === null) return <div className="centro">Este contrato não está mais disponível neste aparelho.</div>

  const ultimoOffline = localStorage.getItem(`mapa-offline-${contractId}`)
  const comCenso = contrato?.modo === 'censo_anterior'
  const coresLeg = Object.entries(cfg?.cores ?? {})

  return (
    <main className="tela-mapa" ref={raiz} style={{ top: topo }}>
      <div className="mapa-topo">
        <button className="voltar" onClick={() => irPara({ nome: 'contratos' })}>‹</button>
        <div className="mapa-titulo">
          <b>{contrato?.nome ?? 'Carregando…'}</b>
          <small>
            {comCenso ? `${contagem.feitos} de ${contagem.total} do censo editados` : `${meus?.length ?? 0} ponto(s) no celular`}
            {!online && ' · sem internet'}
          </small>
        </div>
        <button className="btn mini-btn" onClick={() => irPara({ nome: 'lista', contractId })}>Lista</button>
      </div>

      <div className="mapa-corpo">
        <div ref={div} className="mapa-leaflet" />

        <div className="mapa-botoes">
          <button onClick={centralizarEmMim} aria-label="Minha posição" title="Minha posição">📍</button>
          <button onClick={() => setLegenda(!legenda)} aria-label="Legenda" title="Legenda">☰</button>
          <button onClick={abrirOffline} aria-label="Baixar mapa offline" title="Baixar mapa offline" disabled={!online}>⬇</button>
        </div>

        {legenda && (
          <div className="mapa-legenda">
            {comCenso && (
              <label className="leg-filtro"><input type="checkbox" checked={soPendentes} onChange={(e) => setSoPendentes(e.target.checked)} /> Só os que faltam</label>
            )}
            <ul>
              {comCenso && cfg?.cor_coluna && <li className="leg-titulo">{cfg.cor_coluna}</li>}
              {comCenso && coresLeg.map(([v, c]) => <li key={v}><i style={{ background: c }} />{v}</li>)}
              {comCenso && <li><i style={{ background: cfg?.cor_padrao || COR_PADRAO }} />{coresLeg.length ? 'outros' : 'a editar'}</li>}
              {comCenso && <li><i style={{ background: COR_EDITADO }} />já editado</li>}
              <li><i className="novo" />ponto novo (no celular)</li>
              <li><i className="eu" />você</li>
              {areas?.some((a) => a.geral) && <li><i className="geral" />limite do município</li>}
              {camadas?.map((c) => <li key={c.id}><span className="leg-icone" dangerouslySetInnerHTML={{ __html: forma(c.tipo, c.cor) }} />{c.nome}</li>)}
            </ul>
            <p className="pequeno">
              Mapa offline: {guardadas ? `${guardadas.toLocaleString('pt-BR')} imagens guardadas` : 'nenhuma imagem guardada'}
              {ultimoOffline ? ` · baixado em ${new Date(ultimoOffline).toLocaleDateString('pt-BR')}` : ''}
            </p>
          </div>
        )}

        {sel && <FichaCenso c={sel} cfg={cfg} contratoColunas={contrato?.colunas ?? []} eu={eu?.ll ?? null} local={!!meus?.some((p) => p.censoId === sel.id)}
          onAbrir={() => abrirPonto(sel)} onFechar={() => setSel(null)} />}

        {!sel && (
          <button className="btn primario mapa-novo" onClick={() => irPara({ nome: 'cadastro', contractId, voltarMapa: true })}>+ PONTO NOVO</button>
        )}
      </div>

      {offline && (
        <div className="dialogo-fundo" role="dialog" aria-modal="true">
          <div className="dialogo">
            <h3>Mapa offline</h3>
            {offline.fase === 'plano' && (
              <>
                <p>Baixa as imagens de satélite {areas?.some((a) => !a.geral) ? 'dos seus limites' : limitesTrabalho ? 'da sua área de trabalho' : 'da área que aparece na tela'} para usar sem internet.</p>
                <p className="pequeno">{offline.total.toLocaleString('pt-BR')} imagens · cerca de {offline.mb} MB · aproximação até o nível {offline.zMax}. Use Wi-Fi se puder.</p>
                <button className="btn primario grande" onClick={baixar}>Baixar agora</button>
                {!!guardadas && <button className="btn" onClick={async () => { if (confirm('Apagar todas as imagens guardadas? (os pontos não são afetados)')) { await limparImagens(); setOffline(null) } }}>Apagar imagens guardadas ({guardadas.toLocaleString('pt-BR')})</button>}
                <button className="btn" onClick={() => setOffline(null)}>Cancelar</button>
              </>
            )}
            {offline.fase === 'baixando' && (
              <>
                <div className="progresso-barra"><div style={{ width: `${(offline.feito / Math.max(offline.total, 1)) * 100}%` }} /></div>
                <p>{offline.feito.toLocaleString('pt-BR')} de {offline.total.toLocaleString('pt-BR')} imagens… mantenha o app aberto.</p>
                <button className="btn" onClick={() => { cancelar.current = true }}>Parar</button>
              </>
            )}
            {offline.fase === 'fim' && (
              <>
                <p>{cancelar.current ? 'Download interrompido.' : 'Pronto! O mapa desta área funciona sem internet.'}{offline.falhas ? ` (${offline.falhas} imagens falharam — baixe de novo com sinal melhor.)` : ''}</p>
                <button className="btn primario grande" onClick={() => setOffline(null)}>OK</button>
              </>
            )}
          </div>
        </div>
      )}
    </main>
  )
}

function FichaCenso({ c, cfg, contratoColunas, eu, local, onAbrir, onFechar }: {
  c: CensoLocal; cfg: import('../lib/db').CensoConfig | undefined; contratoColunas: import('../lib/db').ColunaCampo[]
  eu: L.LatLng | null; local: boolean; onAbrir: () => void; onFechar: () => void
}) {
  const linhas = contratoColunas
    .map((col) => [col.rotulo, valorAnterior(c, cfg, col)] as const)
    .filter(([, v]) => v !== null)
    .slice(0, 6)
  const extras = linhas.length ? [] : Object.entries(c.dados).slice(0, 6)
  const longe = eu && c.latitude !== null && c.longitude !== null ? distancia(eu, L.latLng(c.latitude, c.longitude)) : null
  const enviado = c.editado
  return (
    <div className="ficha">
      <div className="ficha-topo">
        <i className="ficha-cor" style={{ background: corDoPonto(c, cfg) }} />
        <div>
          <b>Censo anterior {c.refId ? `· ID ${c.refId}` : ''}</b>
          <small>{enviado ? 'Já editado e enviado' : local ? 'Editado — salvo no celular' : 'A editar'}{longe ? ` · ${longe} de você` : ''}</small>
        </div>
        <button className="ficha-x" onClick={onFechar} aria-label="Fechar">×</button>
      </div>
      <dl>
        {linhas.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
        {extras.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
      </dl>
      {enviado ? (
        <p className="nota">Este ponto já foi cadastrado e enviado. Correções são feitas pelo painel.</p>
      ) : (
        <button className="btn primario grande" onClick={onAbrir}>{local ? 'ABRIR PONTO SALVO' : 'ABRIR E EDITAR'}</button>
      )}
    </div>
  )
}
