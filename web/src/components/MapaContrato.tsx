// Aba "Mapa" do contrato: censo anterior (com cores), pontos já cadastrados,
// camadas de transformadores/medidores e limites de cada cadastrador (despacho).
// Tudo o que é feito aqui chega no app de campo de quem está no contrato.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import '@geoman-io/leaflet-geoman-free'
import '@geoman-io/leaflet-geoman-free/dist/leaflet-geoman.css'
import type { CensoConfig, Contract, LayoutItem } from '../lib/types'
import { msgErro } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { lerPlanilha, normalizarCabecalho, type PlanilhaLida } from '../lib/excel'
import {
  COR_EDITADO, COR_PADRAO, NOME_TIPO, PALETA, atualizarCamada, corDoCenso, dadosCenso, equipe, excluirArea, excluirCamada,
  importarCamada, importarCenso, itensCamadas, listarAreas, listarCamadas, mapaCenso, pontosCadastrados, resumoCenso,
  salvarArea, salvarCensoConfig, valoresDaColuna,
  type Area, type Camada, type ItemCamada, type LinhaCenso, type Membro, type PontoCadastradoMapa, type PontoCensoMapa,
  type ResumoCenso, type TipoCamada,
} from '../lib/mapa'
import { acharMunicipio, aplicarLimiteIbge, limiteDoContrato, salvarLimite, type LimiteContrato } from '../lib/ibge'

const ESRI_SAT = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'
const OSM = 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png'

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

/** Ícone das camadas: transformador = triângulo, medidor = quadrado, outro = losango. */
export function iconeCamada(tipo: TipoCamada, cor: string) {
  const forma = tipo === 'transformador'
    ? '<polygon points="9,1 17,16 1,16" />'
    : tipo === 'medidor' ? '<rect x="2" y="2" width="14" height="14" rx="2" />' : '<polygon points="9,1 17,9 9,17 1,9" />'
  return L.divIcon({
    className: 'icone-camada',
    html: `<svg width="18" height="18" viewBox="0 0 18 18"><g fill="${cor}" stroke="#111" stroke-width="1.5">${forma}</g></svg>`,
    iconSize: [18, 18],
    iconAnchor: [9, 9],
  })
}

type Painel = null | 'censo' | 'cores' | 'mapeamento' | 'camada' | 'area'

export default function MapaContrato({ contrato, layout, onContratoMudou }: {
  contrato: Contract; layout: LayoutItem[]; onContratoMudou: (c: Contract) => void
}) {
  const { isAdmin } = useAuth()
  const divMapa = useRef<HTMLDivElement>(null)
  const mapa = useRef<L.Map | null>(null)
  const grupos = useRef<{ censo: L.LayerGroup; cad: L.LayerGroup; camadas: L.LayerGroup; areas: L.FeatureGroup; geral: L.LayerGroup } | null>(null)
  /** o que o próximo desenho vira: limite de cadastrador ou limite geral do contrato */
  const alvoDesenho = useRef<'area' | 'geral'>('area')
  const enquadrado = useRef(false)

  const [censo, setCenso] = useState<PontoCensoMapa[]>([])
  const [cadastrados, setCadastrados] = useState<PontoCadastradoMapa[]>([])
  const [camadas, setCamadas] = useState<Camada[]>([])
  const [itens, setItens] = useState<ItemCamada[]>([])
  const [areas, setAreas] = useState<Area[]>([])
  const [membros, setMembros] = useState<Membro[]>([])
  const [resumo, setResumo] = useState<ResumoCenso | null>(null)
  const [painel, setPainel] = useState<Painel>(null)
  const [desenho, setDesenho] = useState<GeoJSON.Geometry | null>(null)
  const [carregando, setCarregando] = useState(true)
  const [erro, setErro] = useState('')
  const [aviso, setAviso] = useState('')
  const [ver, setVer] = useState({ censo: true, cad: true, camadas: true, areas: true, geral: true })
  const [limite, setLimite] = useState<LimiteContrato | null>(null)
  const [ocupadoLimite, setOcupadoLimite] = useState('')

  const cfg: CensoConfig = contrato.censo_config ?? {}
  const comCenso = contrato.modo === 'censo_anterior'
  const nomes = useMemo(() => new Map(membros.map((m) => [m.user_id, m.nome || m.email || '—'])), [membros])
  const equipeAtiva = membros.filter((m) => m.membro)

  const recarregar = useCallback(async () => {
    setErro('')
    try {
      const [c, p, cam, it, ar, eq, rs, lim] = await Promise.all([
        comCenso ? mapaCenso(contrato.id) : Promise.resolve([]),
        pontosCadastrados(contrato.id),
        listarCamadas(contrato.id),
        itensCamadas(contrato.id),
        listarAreas(contrato.id),
        isAdmin ? equipe(contrato.id) : Promise.resolve([]),
        comCenso && isAdmin ? resumoCenso(contrato.id) : Promise.resolve(null),
        limiteDoContrato(contrato.id),
      ])
      setCenso(c); setCadastrados(p); setCamadas(cam); setItens(it); setAreas(ar); setMembros(eq); setResumo(rs); setLimite(lim)
    } catch (e) {
      setErro(msgErro(e))
    } finally {
      setCarregando(false)
    }
  }, [contrato.id, comCenso, isAdmin])

  useEffect(() => { recarregar() }, [recarregar])

  // ---------- mapa ----------
  useEffect(() => {
    if (!divMapa.current || mapa.current) return
    const m = L.map(divMapa.current, { preferCanvas: true, zoomControl: true }).setView([-4.5, -39.3], 7)
    const sat = L.tileLayer(ESRI_SAT, { maxZoom: 20, maxNativeZoom: 19, attribution: 'Imagens © Esri, Maxar, Earthstar Geographics' }).addTo(m)
    const ruas = L.tileLayer(OSM, { maxZoom: 20, maxNativeZoom: 19, attribution: '© OpenStreetMap' })
    L.control.layers({ Satélite: sat, Ruas: ruas }, undefined, { position: 'topright' }).addTo(m)
    L.control.scale({ imperial: false }).addTo(m)
    grupos.current = { geral: L.layerGroup().addTo(m), censo: L.layerGroup().addTo(m), cad: L.layerGroup().addTo(m), camadas: L.layerGroup().addTo(m), areas: L.featureGroup().addTo(m) }
    m.pm.setLang('pt_br')
    m.on('pm:create', (e) => {
      const layer = (e as unknown as { layer: L.Polygon }).layer
      const geo = layer.toGeoJSON().geometry
      layer.remove()
      if (alvoDesenho.current === 'geral') {
        alvoDesenho.current = 'area'
        setLimiteGeral(geo, 'Desenhado no painel')
        return
      }
      setDesenho(geo)
      setPainel('area')
    })
    mapa.current = m
    return () => { m.remove(); mapa.current = null; grupos.current = null }
  }, [])

  // censo anterior
  useEffect(() => {
    const g = grupos.current
    if (!g) return
    g.censo.clearLayers()
    if (!ver.censo) return
    for (const p of censo) {
      const cor = p.editado ? COR_EDITADO : corDoCenso(cfg, p.valor_cor)
      const mk = L.circleMarker([p.latitude, p.longitude], {
        radius: 5, color: p.atribuido_a ? '#111' : '#fff', weight: p.atribuido_a ? 1 : 2, fillColor: cor, fillOpacity: 0.95,
      })
      mk.on('click', async () => {
        mk.bindPopup('Carregando…').openPopup()
        try {
          const d = await dadosCenso(p.id)
          const linhas = Object.entries(d.dados).map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join('')
          mk.setPopupContent(`<div class="popup-censo"><b>Censo anterior ${esc(d.ref_id ?? '')}</b>
            <p>${p.editado ? '✔ Já editado em campo' : 'Ainda não editado'} · ${d.atribuido_a ? `Despachado para <b>${esc(nomes.get(d.atribuido_a) ?? 'cadastrador')}</b>` : 'Não despachado'}</p>
            <table>${linhas}</table></div>`)
        } catch (e) {
          mk.setPopupContent(esc(msgErro(e)))
        }
      })
      mk.addTo(g.censo)
    }
  }, [censo, cfg.cor_coluna, JSON.stringify(cfg.cores), cfg.cor_padrao, ver.censo, nomes])

  // pontos já cadastrados (novos e editados)
  useEffect(() => {
    const g = grupos.current
    if (!g) return
    g.cad.clearLayers()
    if (!ver.cad) return
    for (const p of cadastrados) {
      L.circleMarker([p.latitude, p.longitude], { radius: 4, color: '#0b4ea2', weight: 2, fillColor: p.do_censo ? COR_EDITADO : '#ffffff', fillOpacity: 1 })
        .bindPopup(`<b>Ponto ${esc(p.codigo)}</b><br>${esc(p.colaborador)} · ${p.dia.split('-').reverse().join('/')}<br>${p.posicao ?? 'sem posição'}${p.do_censo ? ' · do censo anterior' : ' · ponto novo'}`)
        .addTo(g.cad)
    }
  }, [cadastrados, ver.cad])

  // camadas
  useEffect(() => {
    const g = grupos.current
    if (!g) return
    g.camadas.clearLayers()
    if (!ver.camadas) return
    const porId = new Map(camadas.map((c) => [c.id, c]))
    const icones = new Map(camadas.map((c) => [c.id, iconeCamada(c.tipo, c.cor)]))
    for (const it of itens) {
      const c = porId.get(it.camada_id)
      if (!c) continue
      L.marker([it.latitude, it.longitude], { icon: icones.get(c.id)!, title: it.rotulo ?? c.nome })
        .bindPopup(`<b>${esc(c.nome)}</b>${it.rotulo ? ` · ${esc(it.rotulo)}` : ''}<table>${Object.entries(it.dados ?? {}).map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join('')}</table>`)
        .addTo(g.camadas)
    }
  }, [camadas, itens, ver.camadas])

  // limites
  useEffect(() => {
    const g = grupos.current
    if (!g) return
    g.areas.clearLayers()
    if (!ver.areas) return
    for (const a of areas) {
      L.geoJSON(a.geojson as GeoJSON.GeoJsonObject, { style: { color: a.cor, weight: 3, fillOpacity: 0.08 }, pmIgnore: true } as L.GeoJSONOptions)
        .bindTooltip(`${a.nome}${a.colaborador ? ` — ${a.colaborador}` : ''}`, { sticky: true })
        .addTo(g.areas)
    }
  }, [areas, ver.areas])

  // limite geral do contrato (município)
  useEffect(() => {
    const g = grupos.current
    if (!g) return
    g.geral.clearLayers()
    if (!ver.geral || !limite) return
    L.geoJSON(limite.geojson as GeoJSON.GeoJsonObject, {
      style: { color: '#facc15', weight: 3, dashArray: '8 6', fillOpacity: 0, interactive: false }, pmIgnore: true,
    } as L.GeoJSONOptions).addTo(g.geral)
  }, [limite, ver.geral])

  // enquadra tudo na primeira carga
  useEffect(() => {
    const m = mapa.current
    if (!m || carregando || enquadrado.current) return
    const pts: L.LatLngExpression[] = [
      ...censo.map((p) => [p.latitude, p.longitude] as [number, number]),
      ...cadastrados.map((p) => [p.latitude, p.longitude] as [number, number]),
      ...itens.slice(0, 2000).map((p) => [p.latitude, p.longitude] as [number, number]),
    ]
    if (pts.length) {
      m.fitBounds(L.latLngBounds(pts), { padding: [30, 30], maxZoom: 17 })
      enquadrado.current = true
    } else if (limite) {
      m.fitBounds(L.geoJSON(limite.geojson as GeoJSON.GeoJsonObject).getBounds(), { padding: [20, 20] })
      enquadrado.current = true
    }
  }, [carregando, censo, cadastrados, itens, limite])

  async function setLimiteGeral(geo: GeoJSON.Geometry, fonte: string) {
    setOcupadoLimite('Salvando limite…')
    setErro('')
    try {
      await salvarLimite(contrato.id, geo, fonte)
      setLimite(await limiteDoContrato(contrato.id))
      setAviso('Limite geral salvo. Ele aparece no mapa do app na próxima atualização (automática com internet).')
    } catch (e) {
      setErro(msgErro(e))
    } finally {
      setOcupadoLimite('')
    }
  }

  async function atualizarDoIbge() {
    setErro('')
    setOcupadoLimite('Buscando o limite no IBGE…')
    try {
      let codigo = contrato.municipio_ibge ?? null
      if (!codigo && contrato.municipio && contrato.uf) codigo = (await acharMunicipio(contrato.municipio, contrato.uf))?.id ?? null
      if (!codigo) throw new Error(`Não achei "${contrato.municipio ?? ''}/${contrato.uf ?? ''}" na lista do IBGE. Corrija o município em "Dados do contrato".`)
      const r = await aplicarLimiteIbge(contrato.id, codigo)
      const novo = await limiteDoContrato(contrato.id)
      setLimite(novo)
      onContratoMudou({ ...contrato, municipio_ibge: codigo })
      if (novo) mapa.current?.fitBounds(L.geoJSON(novo.geojson as GeoJSON.GeoJsonObject).getBounds(), { padding: [20, 20] })
      setAviso(`Limite atualizado: ${r.fonte}${r.area ? ` · ${r.area.toLocaleString('pt-BR')} km²` : ''}.`)
    } catch (e) {
      setErro(msgErro(e))
    } finally {
      setOcupadoLimite('')
    }
  }

  async function removerLimite() {
    if (!confirm('Remover o limite geral deste contrato? (limites dos cadastradores e pontos não são afetados)')) return
    setOcupadoLimite('Removendo…')
    try {
      await salvarLimite(contrato.id, null, null)
      setLimite(null)
    } catch (e) {
      setErro(msgErro(e))
    } finally {
      setOcupadoLimite('')
    }
  }

  function desenhar(forma: 'Polygon' | 'Rectangle', alvo: 'area' | 'geral' = 'area') {
    alvoDesenho.current = alvo
    setAviso(alvo === 'geral' ? 'Desenhe o limite geral do contrato no mapa (clique ponto a ponto e feche no primeiro).' : '')
    mapa.current?.pm.enableDraw(forma, { snappable: false, templineStyle: { color: '#facc15' }, hintlineStyle: { color: '#facc15', dashArray: '5,5' } })
  }

  const contagem = useMemo(() => {
    const editados = censo.filter((p) => p.editado).length
    return { total: censo.length, editados, despachados: censo.filter((p) => p.atribuido_a).length }
  }, [censo])

  return (
    <div className="mapa-contrato">
      <div className="mapa-area">
        <div ref={divMapa} className="mapa-leaflet" />
        {carregando && <div className="mapa-carregando">Carregando mapa…</div>}
        <Legenda cfg={cfg} comCenso={comCenso} camadas={camadas} />
      </div>

      <aside className="mapa-lado">
        {erro && <div className="alerta erro">{erro}</div>}
        {aviso && <div className="alerta ok">{aviso}</div>}

        <section className="mapa-bloco">
          <h3>Mostrar</h3>
          <div className="mapa-toggles">
            {comCenso && <label><input type="checkbox" checked={ver.censo} onChange={(e) => setVer({ ...ver, censo: e.target.checked })} />Censo anterior ({contagem.total.toLocaleString('pt-BR')})</label>}
            <label><input type="checkbox" checked={ver.cad} onChange={(e) => setVer({ ...ver, cad: e.target.checked })} />Pontos cadastrados ({cadastrados.length.toLocaleString('pt-BR')})</label>
            <label><input type="checkbox" checked={ver.camadas} onChange={(e) => setVer({ ...ver, camadas: e.target.checked })} />Transformadores / medidores ({itens.length.toLocaleString('pt-BR')})</label>
            <label><input type="checkbox" checked={ver.areas} onChange={(e) => setVer({ ...ver, areas: e.target.checked })} />Limites dos cadastradores ({areas.length})</label>
            <label><input type="checkbox" checked={ver.geral} onChange={(e) => setVer({ ...ver, geral: e.target.checked })} />Limite geral do contrato</label>
          </div>
        </section>

        <section className="mapa-bloco">
          <h3>Limite geral do contrato</h3>
          {limite ? (
            <p className="nota">
              <b>{limite.fonte ?? 'Limite próprio'}</b>
              {limite.area_km2 ? ` · ${limite.area_km2.toLocaleString('pt-BR')} km²` : ''}
              {' · atualizado em '}{new Date(limite.atualizado_em).toLocaleDateString('pt-BR')}
            </p>
          ) : (
            <p className="nota">{contrato.municipio ? `Sem limite carregado para ${contrato.municipio}/${contrato.uf}.` : 'Informe o município em "Dados do contrato" para buscar o limite oficial.'}</p>
          )}
          {isAdmin && (
            <div className="linha-botoes">
              <button className="btn primario" disabled={!!ocupadoLimite || !contrato.municipio} onClick={atualizarDoIbge}>
                {limite?.fonte?.startsWith('IBGE') ? '⟳ Atualizar do IBGE' : 'Buscar limite no IBGE'}
              </button>
              <button className="btn" disabled={!!ocupadoLimite} onClick={() => desenhar('Polygon', 'geral')}>✎ Desenhar à mão</button>
              {limite && <button className="btn perigo" disabled={!!ocupadoLimite} onClick={removerLimite}>Remover</button>}
            </div>
          )}
          {ocupadoLimite && <p className="nota">{ocupadoLimite}</p>}
        </section>

        {comCenso && (
          <section className="mapa-bloco">
            <h3>Censo anterior</h3>
            {contagem.total > 0 ? (
              <div className="mapa-numeros">
                <span><b>{contagem.total.toLocaleString('pt-BR')}</b> pontos</span>
                <span><b>{contagem.editados.toLocaleString('pt-BR')}</b> editados</span>
                <span><b>{(contagem.total - contagem.despachados).toLocaleString('pt-BR')}</b> sem despacho</span>
                {resumo?.sem_coordenada ? <span className="aviso-txt"><b>{resumo.sem_coordenada}</b> sem coordenada (fora do mapa)</span> : null}
              </div>
            ) : <p className="nota">Nenhum censo anterior carregado ainda.</p>}
            {isAdmin && (
              <div className="linha-botoes">
                <button className="btn primario" onClick={() => setPainel('censo')}>{contagem.total ? 'Substituir censo' : 'Subir censo anterior'}</button>
                {resumo && resumo.total > 0 && <>
                  <button className="btn" onClick={() => setPainel('cores')}>Cores</button>
                  <button className="btn" onClick={() => setPainel('mapeamento')}>Colunas</button>
                </>}
              </div>
            )}
            {painel === 'censo' && isAdmin && (
              <CensoWizard contrato={contrato} layout={layout} onFechar={() => setPainel(null)}
                onConcluido={(c, msg) => { onContratoMudou(c); setPainel(null); setAviso(msg); enquadrado.current = false; recarregar() }} />
            )}
            {painel === 'cores' && isAdmin && resumo && (
              <CoresEditor contrato={contrato} colunas={resumo.colunas} onFechar={() => setPainel(null)}
                onSalvo={(c) => { onContratoMudou(c); setPainel(null); recarregar() }} />
            )}
            {painel === 'mapeamento' && isAdmin && resumo && (
              <MapeamentoEditor contrato={contrato} layout={layout} colunas={resumo.colunas} onFechar={() => setPainel(null)}
                onSalvo={(c) => { onContratoMudou(c); setPainel(null) }} />
            )}
          </section>
        )}

        <section className="mapa-bloco">
          <h3>Limites e despacho</h3>
          <p className="nota">
            Desenhe um limite em volta dos pontos e escolha o cadastrador: {comCenso ? 'os pontos do censo dentro dele vão para o app dele, ' : ''}
            e o limite aparece no mapa do app.
          </p>
          {isAdmin && (
            <div className="linha-botoes">
              <button className="btn primario" onClick={() => desenhar('Polygon')}>✎ Desenhar polígono</button>
              <button className="btn" onClick={() => desenhar('Rectangle')}>▭ Retângulo</button>
            </div>
          )}
          {painel === 'area' && desenho && isAdmin && (
            <AreaForm contrato={contrato} geojson={desenho} equipe={equipeAtiva} proximaCor={PALETA[areas.length % PALETA.length]}
              onFechar={() => { setPainel(null); setDesenho(null) }}
              onSalvo={(msg) => { setPainel(null); setDesenho(null); setAviso(msg); recarregar() }} />
          )}
          <ul className="mapa-lista">
            {areas.map((a) => (
              <AreaItem key={a.id} area={a} contrato={contrato} equipe={equipeAtiva} admin={isAdmin} comCenso={comCenso}
                onFocar={() => mapa.current?.fitBounds(L.geoJSON(a.geojson as GeoJSON.GeoJsonObject).getBounds(), { padding: [20, 20] })}
                onMudou={(msg) => { if (msg) setAviso(msg); recarregar() }} onErro={setErro} />
            ))}
          </ul>
          {isAdmin && equipeAtiva.length === 0 && <p className="nota aviso-txt">Inclua os cadastradores na aba <b>Equipe</b> para poder despachar.</p>}
        </section>

        <section className="mapa-bloco">
          <h3>Transformadores e medidores</h3>
          <ul className="mapa-lista">
            {camadas.map((c) => (
              <CamadaItem key={c.id} camada={c} total={itens.filter((i) => i.camada_id === c.id).length} admin={isAdmin}
                onMudou={recarregar} onErro={setErro} />
            ))}
          </ul>
          {isAdmin && <button className="btn" onClick={() => setPainel('camada')}>+ Subir base</button>}
          {painel === 'camada' && isAdmin && (
            <CamadaWizard contrato={contrato} onFechar={() => setPainel(null)}
              onConcluido={(msg) => { setPainel(null); setAviso(msg); enquadrado.current = false; recarregar() }} />
          )}
        </section>
      </aside>
    </div>
  )
}

function Legenda({ cfg, comCenso, camadas }: { cfg: CensoConfig; comCenso: boolean; camadas: Camada[] }) {
  const [aberta, setAberta] = useState(true)
  const cores = Object.entries(cfg.cores ?? {})
  return (
    <div className="mapa-legenda">
      <button className="link-btn" onClick={() => setAberta(!aberta)}>Legenda {aberta ? '▾' : '▸'}</button>
      {aberta && (
        <ul>
          {comCenso && cfg.cor_coluna && <li className="leg-titulo">{cfg.cor_coluna}</li>}
          {comCenso && cores.map(([v, c]) => <li key={v}><i style={{ background: c }} />{v}</li>)}
          {comCenso && <li><i style={{ background: cfg.cor_padrao || COR_PADRAO }} />{cores.length ? 'outros valores' : 'censo anterior'}</li>}
          {comCenso && <li><i style={{ background: COR_EDITADO }} />já editado em campo</li>}
          {comCenso && <li><i className="vazado" />borda branca = não despachado</li>}
          <li><i className="cad" />ponto cadastrado</li>
          <li><i className="geral" />limite geral (município)</li>
          {camadas.map((c) => (
            <li key={c.id}><span className="leg-icone" dangerouslySetInnerHTML={{ __html: (iconeCamada(c.tipo, c.cor).options.html as string) }} />{c.nome}</li>
          ))}
        </ul>
      )}
    </div>
  )
}

// ======================================================================
// Censo anterior: arquivo → colunas → cores → envio
// ======================================================================
type Alvo = 'REF_ID' | 'LATITUDE' | 'LONGITUDE' | 'TMX' | 'TMY' | string

const ALVOS_FIXOS: { alvo: Alvo; rotulo: string; dica: string; nomes: string[] }[] = [
  { alvo: 'REF_ID', rotulo: 'ID do censo anterior', dica: 'vira a coluna ID_ANTERIOR', nomes: ['ID', 'CODIGO', 'COD', 'ID_PONTO', 'NUMERO', 'N', 'PONTO'] },
  { alvo: 'LATITUDE', rotulo: 'LATITUDE', dica: 'graus decimais', nomes: ['LAT', 'LATITUDE', 'Y_GRAUS'] },
  { alvo: 'LONGITUDE', rotulo: 'LONGITUDE', dica: 'graus decimais', nomes: ['LON', 'LONG', 'LNG', 'LONGITUDE', 'X_GRAUS'] },
  { alvo: 'TMX', rotulo: 'UTM X (se não houver lat/long)', dica: `no EPSG do contrato`, nomes: ['TMX', 'X', 'UTM_X', 'COORD_X', 'E', 'ESTE', 'COORDENADA_X'] },
  { alvo: 'TMY', rotulo: 'UTM Y (se não houver lat/long)', dica: `no EPSG do contrato`, nomes: ['TMY', 'Y', 'UTM_Y', 'COORD_Y', 'N', 'NORTE', 'COORDENADA_Y'] },
]

function mapeamentoAutomatico(cabecalhos: string[], layout: LayoutItem[], atual?: Record<string, string>) {
  const norm = new Map(cabecalhos.map((h) => [normalizarCabecalho(h), h]))
  const m: Record<string, string> = {}
  for (const f of ALVOS_FIXOS) {
    const achado = f.nomes.map((n) => norm.get(n)).find(Boolean)
    if (achado) m[f.alvo] = achado
  }
  for (const c of layout.filter((x) => !x.sistema)) {
    const h = norm.get(c.chave)
    if (h) m[c.column_id!] = h
  }
  for (const [k, v] of Object.entries(atual ?? {})) if (cabecalhos.includes(v)) m[k] = v
  if (m.REF_ID === m.TMY) delete m.TMY
  return m
}

function SeletorMapeamento({ layout, cabecalhos, mapa, setMapa, comCoordenadas }: {
  layout: LayoutItem[]; cabecalhos: string[]; mapa: Record<string, string>; setMapa: (m: Record<string, string>) => void; comCoordenadas: boolean
}) {
  const linha = (alvo: string, rotulo: string, dica?: string) => (
    <tr key={alvo}>
      <th>{rotulo}{dica && <small>{dica}</small>}</th>
      <td>
        <select value={mapa[alvo] ?? ''} onChange={(e) => {
          const n = { ...mapa }
          if (e.target.value) n[alvo] = e.target.value
          else delete n[alvo]
          setMapa(n)
        }}>
          <option value="">— não usar —</option>
          {cabecalhos.map((h) => <option key={h} value={h}>{h}</option>)}
        </select>
      </td>
    </tr>
  )
  return (
    <table className="tabela-mapeamento">
      <thead><tr><th>Coluna do sistema</th><th>Coluna do censo anterior</th></tr></thead>
      <tbody>
        {ALVOS_FIXOS.filter((f) => comCoordenadas || f.alvo === 'REF_ID').map((f) => linha(f.alvo, f.rotulo, f.dica))}
        {layout.filter((c) => !c.sistema).sort((a, b) => a.ordem - b.ordem).map((c) => linha(c.column_id!, `${c.sequencia}. ${c.rotulo}`))}
      </tbody>
    </table>
  )
}

function CensoWizard({ contrato, layout, onFechar, onConcluido }: {
  contrato: Contract; layout: LayoutItem[]; onFechar: () => void; onConcluido: (c: Contract, msg: string) => void
}) {
  const [etapa, setEtapa] = useState<'arquivo' | 'colunas' | 'cores' | 'enviando'>('arquivo')
  const [planilha, setPlanilha] = useState<PlanilhaLida | null>(null)
  const [nomeArq, setNomeArq] = useState('')
  const [mapa, setMapa] = useState<Record<string, string>>({})
  const [corColuna, setCorColuna] = useState(contrato.censo_config?.cor_coluna ?? '')
  const [cores, setCores] = useState<Record<string, string>>({})
  const [corPadrao, setCorPadrao] = useState(contrato.censo_config?.cor_padrao ?? COR_PADRAO)
  const [progresso, setProgresso] = useState(0)
  const [erro, setErro] = useState('')

  async function abrir(f: File | undefined) {
    if (!f) return
    setErro('')
    try {
      const p = await lerPlanilha(f)
      if (!p.linhas.length) throw new Error('A planilha não tem linhas.')
      setPlanilha(p)
      setNomeArq(f.name)
      setMapa(mapeamentoAutomatico(p.cabecalhos, layout, contrato.censo_config?.mapeamento))
      if (!p.cabecalhos.includes(corColuna)) setCorColuna('')
      setEtapa('colunas')
    } catch (e) {
      setErro(msgErro(e))
    }
  }

  const valoresCor = useMemo(() => {
    if (!planilha || !corColuna) return []
    const i = planilha.cabecalhos.indexOf(corColuna)
    const cont = new Map<string, number>()
    for (const l of planilha.linhas) {
      const v = (l[i] ?? '').trim() || '(vazio)'
      cont.set(v, (cont.get(v) ?? 0) + 1)
    }
    return [...cont.entries()].sort((a, b) => b[1] - a[1]).slice(0, 60)
  }, [planilha, corColuna])

  useEffect(() => {
    const antigas = contrato.censo_config?.cores ?? {}
    setCores(Object.fromEntries(valoresCor.map(([v], i) => [v, antigas[v] ?? PALETA[i % PALETA.length]])))
  }, [valoresCor])

  const temCoord = (mapa.LATITUDE && mapa.LONGITUDE) || (mapa.TMX && mapa.TMY)

  async function enviar() {
    if (!planilha) return
    if (!confirm(`Carregar ${planilha.linhas.length.toLocaleString('pt-BR')} pontos do censo anterior em ${contrato.nome}?\n\nO censo anterior já carregado (se houver) será substituído. Os pontos já cadastrados em campo NÃO são alterados.`)) return
    setEtapa('enviando')
    setErro('')
    try {
      const idx = (h?: string) => (h ? planilha.cabecalhos.indexOf(h) : -1)
      const iRef = idx(mapa.REF_ID), iLat = idx(mapa.LATITUDE), iLon = idx(mapa.LONGITUDE), iX = idx(mapa.TMX), iY = idx(mapa.TMY)
      const linhas: LinhaCenso[] = planilha.linhas.map((l) => {
        const dados: Record<string, string> = {}
        planilha.cabecalhos.forEach((h, i) => { if (l[i] !== null) dados[h] = l[i]! })
        return {
          ref_id: iRef >= 0 ? l[iRef] : null, dados,
          latitude: iLat >= 0 ? l[iLat] : null, longitude: iLon >= 0 ? l[iLon] : null,
          tmx: iX >= 0 ? l[iX] : null, tmy: iY >= 0 ? l[iY] : null,
        }
      })
      const r = await importarCenso(contrato.id, linhas, setProgresso)
      const c = await salvarCensoConfig(contrato.id, {
        ...contrato.censo_config, mapeamento: mapa, cor_coluna: corColuna || undefined, cores: corColuna ? cores : {}, cor_padrao: corPadrao,
      })
      onConcluido(c, `${r.inseridos.toLocaleString('pt-BR')} pontos do censo anterior carregados${r.semCoord ? ` (${r.semCoord} sem coordenada, fora do mapa)` : ''}. Agora desenhe os limites e despache para os cadastradores.`)
    } catch (e) {
      setErro(msgErro(e))
      setEtapa('cores')
    }
  }

  return (
    <div className="mapa-wizard">
      <div className="wizard-topo">
        <b>Censo anterior</b>
        <span className="wizard-etapas">
          {(['arquivo', 'colunas', 'cores'] as const).map((e, i) => <span key={e} className={etapa === e ? 'ativa' : ''}>{i + 1}. {e === 'arquivo' ? 'Arquivo' : e === 'colunas' ? 'Colunas' : 'Cores'}</span>)}
        </span>
        <button className="btn-x" onClick={onFechar} aria-label="Fechar">×</button>
      </div>
      {erro && <div className="alerta erro">{erro}</div>}

      {etapa === 'arquivo' && (
        <>
          <p className="nota">Planilha Excel (.xlsx) ou CSV do censo anterior, com cabeçalho na primeira linha. Ele serve só de base: nada vira ponto até o cadastrador conferir e salvar em campo.</p>
          <label className="btn primario arquivo-btn">
            Escolher arquivo
            <input type="file" accept=".xlsx,.csv,.txt" onChange={(e) => abrir(e.target.files?.[0])} hidden />
          </label>
        </>
      )}

      {etapa === 'colunas' && planilha && (
        <>
          <p className="nota"><b>{nomeArq}</b> · {planilha.linhas.length.toLocaleString('pt-BR')} linhas. Ligue cada coluna do sistema à coluna do censo anterior. Ao abrir o ponto em campo, o formulário já vem preenchido com esses valores.</p>
          <SeletorMapeamento layout={layout} cabecalhos={planilha.cabecalhos} mapa={mapa} setMapa={setMapa} comCoordenadas />
          {!temCoord && <div className="alerta aviso">Escolha LATITUDE e LONGITUDE (ou UTM X e Y). Sem coordenada o ponto não aparece no mapa.</div>}
          <div className="acoes">
            <button className="btn" onClick={() => setEtapa('arquivo')}>Voltar</button>
            <button className="btn primario" disabled={!temCoord} onClick={() => setEtapa('cores')}>Próximo: cores</button>
          </div>
        </>
      )}

      {(etapa === 'cores' || etapa === 'enviando') && planilha && (
        <>
          <p className="nota">Escolha a coluna do censo anterior que define a cor dos pontos (ex.: medidos azul-claro, estimados verde neon). Pontos já editados em campo ficam cinza.</p>
          <label className="campo-linha">
            Colorir pela coluna
            <select value={corColuna} onChange={(e) => setCorColuna(e.target.value)}>
              <option value="">— uma cor só —</option>
              {planilha.cabecalhos.map((h) => <option key={h} value={h}>{h}</option>)}
            </select>
          </label>
          <ListaCores valores={valoresCor} cores={cores} setCores={setCores} corPadrao={corPadrao} setCorPadrao={setCorPadrao} />
          {etapa === 'enviando' && (
            <div className="progresso"><div style={{ width: `${(progresso / planilha.linhas.length) * 100}%` }} /><span>Enviando {progresso.toLocaleString('pt-BR')} de {planilha.linhas.length.toLocaleString('pt-BR')}…</span></div>
          )}
          <div className="acoes">
            <button className="btn" disabled={etapa === 'enviando'} onClick={() => setEtapa('colunas')}>Voltar</button>
            <button className="btn primario" disabled={etapa === 'enviando'} onClick={enviar}>Carregar censo</button>
          </div>
        </>
      )}
    </div>
  )
}

function ListaCores({ valores, cores, setCores, corPadrao, setCorPadrao }: {
  valores: [string, number][]; cores: Record<string, string>; setCores: (c: Record<string, string>) => void
  corPadrao: string; setCorPadrao: (c: string) => void
}) {
  return (
    <ul className="lista-cores">
      {valores.map(([v, n]) => (
        <li key={v}>
          <input type="color" value={cores[v] ?? COR_PADRAO} onChange={(e) => setCores({ ...cores, [v]: e.target.value })} aria-label={`Cor de ${v}`} />
          <span className="valor">{v}</span>
          <span className="qtd">{n.toLocaleString('pt-BR')}</span>
        </li>
      ))}
      <li className="padrao">
        <input type="color" value={corPadrao} onChange={(e) => setCorPadrao(e.target.value)} aria-label="Cor padrão" />
        <span className="valor">{valores.length ? 'Demais valores' : 'Cor dos pontos'}</span>
      </li>
      <li className="padrao">
        <i className="amostra" style={{ background: COR_EDITADO }} />
        <span className="valor">Já editado em campo (fixo)</span>
      </li>
    </ul>
  )
}

function CoresEditor({ contrato, colunas, onFechar, onSalvo }: { contrato: Contract; colunas: string[]; onFechar: () => void; onSalvo: (c: Contract) => void }) {
  const cfg = contrato.censo_config ?? {}
  const [coluna, setColuna] = useState(cfg.cor_coluna ?? '')
  const [valores, setValores] = useState<[string, number][]>([])
  const [cores, setCores] = useState<Record<string, string>>(cfg.cores ?? {})
  const [corPadrao, setCorPadrao] = useState(cfg.cor_padrao ?? COR_PADRAO)
  const [erro, setErro] = useState('')
  const [salvando, setSalvando] = useState(false)

  useEffect(() => {
    if (!coluna) { setValores([]); return }
    valoresDaColuna(contrato.id, coluna).then((v) => {
      const lista = v.map((x) => [x.valor, x.qtd] as [string, number])
      setValores(lista)
      setCores((atual) => Object.fromEntries(lista.map(([val], i) => [val, (coluna === cfg.cor_coluna ? atual[val] : undefined) ?? PALETA[i % PALETA.length]])))
    }).catch((e) => setErro(msgErro(e)))
  }, [coluna])

  async function salvar() {
    setSalvando(true)
    try {
      onSalvo(await salvarCensoConfig(contrato.id, { ...cfg, cor_coluna: coluna || undefined, cores: coluna ? cores : {}, cor_padrao: corPadrao }))
    } catch (e) {
      setErro(msgErro(e))
      setSalvando(false)
    }
  }

  return (
    <div className="mapa-wizard">
      <div className="wizard-topo"><b>Cores do censo anterior</b><button className="btn-x" onClick={onFechar} aria-label="Fechar">×</button></div>
      {erro && <div className="alerta erro">{erro}</div>}
      <label className="campo-linha">
        Colorir pela coluna
        <select value={coluna} onChange={(e) => setColuna(e.target.value)}>
          <option value="">— uma cor só —</option>
          {colunas.map((h) => <option key={h} value={h}>{h}</option>)}
        </select>
      </label>
      <ListaCores valores={valores} cores={cores} setCores={setCores} corPadrao={corPadrao} setCorPadrao={setCorPadrao} />
      <div className="acoes"><button className="btn" onClick={onFechar}>Cancelar</button><button className="btn primario" disabled={salvando} onClick={salvar}>Salvar cores</button></div>
    </div>
  )
}

function MapeamentoEditor({ contrato, layout, colunas, onFechar, onSalvo }: {
  contrato: Contract; layout: LayoutItem[]; colunas: string[]; onFechar: () => void; onSalvo: (c: Contract) => void
}) {
  const cfg = contrato.censo_config ?? {}
  const [mapa, setMapa] = useState<Record<string, string>>(() => mapeamentoAutomatico(colunas, layout, cfg.mapeamento))
  const [erro, setErro] = useState('')
  async function salvar() {
    try {
      // coordenadas e ID anterior já foram usados na carga; aqui muda o preenchimento do formulário
      const fixos = Object.fromEntries(Object.entries(cfg.mapeamento ?? {}).filter(([k]) => ['REF_ID', 'LATITUDE', 'LONGITUDE', 'TMX', 'TMY'].includes(k)))
      onSalvo(await salvarCensoConfig(contrato.id, { ...cfg, mapeamento: { ...fixos, ...Object.fromEntries(Object.entries(mapa).filter(([k]) => !(k in fixos) && !['REF_ID', 'LATITUDE', 'LONGITUDE', 'TMX', 'TMY'].includes(k))) } }))
    } catch (e) {
      setErro(msgErro(e))
    }
  }
  return (
    <div className="mapa-wizard">
      <div className="wizard-topo"><b>Colunas do censo → colunas do sistema</b><button className="btn-x" onClick={onFechar} aria-label="Fechar">×</button></div>
      <p className="nota">Define com o que o formulário do app vem preenchido ao abrir um ponto do censo. Vale na próxima atualização do app (automática com internet).</p>
      {erro && <div className="alerta erro">{erro}</div>}
      <SeletorMapeamento layout={layout} cabecalhos={colunas} mapa={mapa} setMapa={setMapa} comCoordenadas={false} />
      <div className="acoes"><button className="btn" onClick={onFechar}>Cancelar</button><button className="btn primario" onClick={salvar}>Salvar</button></div>
    </div>
  )
}

// ======================================================================
// Limites
// ======================================================================
function AreaForm({ contrato, geojson, equipe, proximaCor, onFechar, onSalvo }: {
  contrato: Contract; geojson: GeoJSON.Geometry; equipe: Membro[]; proximaCor: string; onFechar: () => void; onSalvo: (msg: string) => void
}) {
  const [nome, setNome] = useState('')
  const [user, setUser] = useState('')
  const [cor, setCor] = useState(proximaCor)
  const [despachar, setDespachar] = useState(true)
  const [salvando, setSalvando] = useState(false)
  const [erro, setErro] = useState('')
  const comCenso = contrato.modo === 'censo_anterior'

  async function salvar() {
    setSalvando(true)
    setErro('')
    try {
      const quem = equipe.find((m) => m.user_id === user)
      const r = await salvarArea(contrato.id, { nome: nome || (quem ? `Área ${quem.nome ?? quem.email}` : 'Área'), user_id: user || null, cor, geojson, despachar: comCenso && despachar })
      onSalvo(user && comCenso && despachar
        ? `Limite salvo. ${r.despachados.toLocaleString('pt-BR')} ponto(s) do censo despachados para ${quem?.nome ?? quem?.email}.`
        : 'Limite salvo.')
    } catch (e) {
      setErro(msgErro(e))
      setSalvando(false)
    }
  }

  return (
    <div className="mapa-wizard">
      <div className="wizard-topo"><b>Novo limite</b><button className="btn-x" onClick={onFechar} aria-label="Fechar">×</button></div>
      {erro && <div className="alerta erro">{erro}</div>}
      <label className="campo-linha">Nome<input value={nome} onChange={(e) => setNome(e.target.value)} placeholder="ex.: Distrito Jacaúna" /></label>
      <label className="campo-linha">
        Cadastrador
        <select value={user} onChange={(e) => setUser(e.target.value)}>
          <option value="">— só o limite, sem cadastrador —</option>
          {equipe.map((m) => <option key={m.user_id} value={m.user_id}>{m.nome || m.email}</option>)}
        </select>
      </label>
      <label className="campo-linha">Cor do limite<input type="color" value={cor} onChange={(e) => setCor(e.target.value)} /></label>
      {comCenso && user && (
        <label className="check"><input type="checkbox" checked={despachar} onChange={(e) => setDespachar(e.target.checked)} /> Despachar para ele os pontos do censo dentro do limite (os ainda não editados)</label>
      )}
      <div className="acoes"><button className="btn" onClick={onFechar}>Cancelar</button><button className="btn primario" disabled={salvando} onClick={salvar}>{salvando ? 'Salvando…' : 'Salvar limite'}</button></div>
    </div>
  )
}

function AreaItem({ area, contrato, equipe, admin, comCenso, onFocar, onMudou, onErro }: {
  area: Area; contrato: Contract; equipe: Membro[]; admin: boolean; comCenso: boolean
  onFocar: () => void; onMudou: (msg?: string) => void; onErro: (m: string) => void
}) {
  const [ocupado, setOcupado] = useState(false)
  async function trocar(user: string) {
    setOcupado(true)
    try {
      const r = await salvarArea(contrato.id, { id: area.id, nome: area.nome, user_id: user || null, cor: area.cor, geojson: area.geojson, despachar: true })
      const quem = equipe.find((m) => m.user_id === user)
      onMudou(user && comCenso ? `${r.despachados} ponto(s) despachados para ${quem?.nome ?? quem?.email}.` : 'Limite atualizado.')
    } catch (e) { onErro(msgErro(e)) } finally { setOcupado(false) }
  }
  async function excluir() {
    const recolher = comCenso && !!area.user_id && confirm(`Excluir o limite "${area.nome}".\n\nOK = também tirar do cadastrador os pontos do censo ainda não editados dentro dele.\nCancelar = escolher outra opção.`)
    if (!recolher && !confirm(`Excluir só o desenho do limite "${area.nome}"? (os pontos continuam com o cadastrador)`)) return
    setOcupado(true)
    try {
      const n = await excluirArea(area.id, recolher)
      onMudou(recolher ? `Limite excluído; ${n} ponto(s) voltaram para "sem despacho".` : 'Limite excluído.')
    } catch (e) { onErro(msgErro(e)) } finally { setOcupado(false) }
  }
  return (
    <li className="mapa-item">
      <i className="amostra" style={{ background: area.cor }} />
      <button className="link-btn nome" onClick={onFocar}>{area.nome}</button>
      {comCenso && <small>{area.editados}/{area.pontos} editados</small>}
      {admin ? (
        <select value={area.user_id ?? ''} disabled={ocupado} onChange={(e) => trocar(e.target.value)} title="Cadastrador deste limite">
          <option value="">— sem cadastrador —</option>
          {area.user_id && !equipe.some((m) => m.user_id === area.user_id) && <option value={area.user_id}>{area.colaborador} (fora da equipe)</option>}
          {equipe.map((m) => <option key={m.user_id} value={m.user_id}>{m.nome || m.email}</option>)}
        </select>
      ) : <small>{area.colaborador ?? 'sem cadastrador'}</small>}
      {admin && <button className="btn-x" disabled={ocupado} onClick={excluir} title="Excluir limite" aria-label="Excluir limite">×</button>}
    </li>
  )
}

// ======================================================================
// Camadas
// ======================================================================
function CamadaItem({ camada, total, admin, onMudou, onErro }: { camada: Camada; total: number; admin: boolean; onMudou: () => void; onErro: (m: string) => void }) {
  const [cor, setCor] = useState(camada.cor)
  useEffect(() => setCor(camada.cor), [camada.cor])
  async function salvarCor(c: string) {
    try { await atualizarCamada(camada.id, null, c); onMudou() } catch (e) { onErro(msgErro(e)) }
  }
  async function excluir() {
    if (!confirm(`Excluir a camada "${camada.nome}" (${total} itens)?`)) return
    try { await excluirCamada(camada.id); onMudou() } catch (e) { onErro(msgErro(e)) }
  }
  return (
    <li className="mapa-item">
      <span className="leg-icone" dangerouslySetInnerHTML={{ __html: iconeCamada(camada.tipo, cor).options.html as string }} />
      <span className="nome">{camada.nome}</span>
      <small>{total.toLocaleString('pt-BR')}</small>
      {admin && <input type="color" value={cor} onChange={(e) => setCor(e.target.value)} onBlur={() => cor !== camada.cor && salvarCor(cor)} title="Cor do ícone" />}
      {admin && <button className="btn-x" onClick={excluir} title="Excluir camada" aria-label="Excluir camada">×</button>}
    </li>
  )
}

function CamadaWizard({ contrato, onFechar, onConcluido }: { contrato: Contract; onFechar: () => void; onConcluido: (msg: string) => void }) {
  const [tipo, setTipo] = useState<TipoCamada>('transformador')
  const [nome, setNome] = useState('Transformadores')
  const [cor, setCor] = useState('#f97316')
  const [planilha, setPlanilha] = useState<PlanilhaLida | null>(null)
  const [mapa, setMapa] = useState<Record<string, string>>({})
  const [progresso, setProgresso] = useState(-1)
  const [erro, setErro] = useState('')

  async function abrir(f: File | undefined) {
    if (!f) return
    setErro('')
    try {
      const p = await lerPlanilha(f)
      setPlanilha(p)
      const auto = mapeamentoAutomatico(p.cabecalhos, [])
      setMapa({ ROTULO: auto.REF_ID ?? '', LATITUDE: auto.LATITUDE ?? '', LONGITUDE: auto.LONGITUDE ?? '', TMX: auto.TMX ?? '', TMY: auto.TMY ?? '' })
    } catch (e) { setErro(msgErro(e)) }
  }

  async function enviar() {
    if (!planilha) return
    setProgresso(0)
    setErro('')
    try {
      const idx = (k: string) => (mapa[k] ? planilha.cabecalhos.indexOf(mapa[k]) : -1)
      const iR = idx('ROTULO'), iLat = idx('LATITUDE'), iLon = idx('LONGITUDE'), iX = idx('TMX'), iY = idx('TMY')
      const itens = planilha.linhas.map((l) => {
        const dados: Record<string, string> = {}
        planilha.cabecalhos.forEach((h, i) => { if (l[i] !== null) dados[h] = l[i]! })
        return { rotulo: iR >= 0 ? l[iR] : null, latitude: iLat >= 0 ? l[iLat] : null, longitude: iLon >= 0 ? l[iLon] : null, tmx: iX >= 0 ? l[iX] : null, tmy: iY >= 0 ? l[iY] : null, dados }
      })
      await importarCamada(contrato.id, tipo, nome, cor, itens, setProgresso)
      onConcluido(`${NOME_TIPO[tipo]}: ${itens.length.toLocaleString('pt-BR')} itens carregados.`)
    } catch (e) {
      setErro(msgErro(e))
      setProgresso(-1)
    }
  }

  const temCoord = (mapa.LATITUDE && mapa.LONGITUDE) || (mapa.TMX && mapa.TMY)
  const campo = (k: string, rot: string) => (
    <label className="campo-linha" key={k}>
      {rot}
      <select value={mapa[k] ?? ''} onChange={(e) => setMapa({ ...mapa, [k]: e.target.value })}>
        <option value="">— não usar —</option>
        {planilha!.cabecalhos.map((h) => <option key={h} value={h}>{h}</option>)}
      </select>
    </label>
  )

  return (
    <div className="mapa-wizard">
      <div className="wizard-topo"><b>Subir base</b><button className="btn-x" onClick={onFechar} aria-label="Fechar">×</button></div>
      {erro && <div className="alerta erro">{erro}</div>}
      <div className="seg-tipo">
        {(['transformador', 'medidor', 'outro'] as const).map((t) => (
          <button key={t} type="button" className={tipo === t ? 'ativo' : ''} onClick={() => { setTipo(t); setNome(NOME_TIPO[t]); setCor(t === 'transformador' ? '#f97316' : t === 'medidor' ? '#22d3ee' : '#a855f7') }}>
            <span dangerouslySetInnerHTML={{ __html: iconeCamada(t, t === tipo ? cor : '#cbd5e1').options.html as string }} />{NOME_TIPO[t]}
          </button>
        ))}
      </div>
      <label className="campo-linha">Nome da camada<input value={nome} onChange={(e) => setNome(e.target.value)} /></label>
      <label className="campo-linha">Cor do ícone<input type="color" value={cor} onChange={(e) => setCor(e.target.value)} /></label>
      {!planilha ? (
        <label className="btn primario arquivo-btn">Escolher planilha (.xlsx / .csv)<input type="file" accept=".xlsx,.csv,.txt" hidden onChange={(e) => abrir(e.target.files?.[0])} /></label>
      ) : (
        <>
          <p className="nota">{planilha.linhas.length.toLocaleString('pt-BR')} linhas. Escolha as colunas de coordenada (lat/long ou UTM no EPSG {contrato.epsg}).</p>
          {campo('ROTULO', 'Identificação (aparece no mapa)')}
          {campo('LATITUDE', 'LATITUDE')}
          {campo('LONGITUDE', 'LONGITUDE')}
          {campo('TMX', 'UTM X')}
          {campo('TMY', 'UTM Y')}
          {progresso >= 0 && <div className="progresso"><div style={{ width: `${(progresso / planilha.linhas.length) * 100}%` }} /><span>Enviando…</span></div>}
          <div className="acoes"><button className="btn" onClick={onFechar}>Cancelar</button><button className="btn primario" disabled={!temCoord || progresso >= 0} onClick={enviar}>Carregar</button></div>
        </>
      )}
    </div>
  )
}
