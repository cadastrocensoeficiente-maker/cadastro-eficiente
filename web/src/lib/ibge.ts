// Municípios e limites oficiais do IBGE (servicodados.ibge.gov.br).
// Malha municipal: a API devolve sempre a edição mais recente quando o
// período não é informado (hoje, Malha Municipal 2025).
import { supabase } from './supabase'

const BASE = 'https://servicodados.ibge.gov.br'

/** Tenta direto do navegador; se falhar (rede/CORS), passa pelo /api/ibge do painel. */
async function consultar<T>(caminho: string): Promise<T> {
  try {
    const r = await fetch(BASE + caminho, { signal: AbortSignal.timeout(45_000) })
    if (!r.ok) throw new Error(`IBGE ${r.status}`)
    return (await r.json()) as T
  } catch {
    const { data } = await supabase.auth.getSession()
    const r = await fetch('/api/ibge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${data.session?.access_token ?? ''}` },
      body: JSON.stringify({ caminho }),
    })
    const j = await r.json().catch(() => ({}))
    if (!r.ok) throw new Error(j.error ?? 'Não foi possível consultar o IBGE agora. Tente de novo em instantes.')
    return j as T
  }
}

export interface MunicipioIbge { id: string; nome: string }

const cache = new Map<string, MunicipioIbge[]>()
export async function municipiosDaUf(uf: string): Promise<MunicipioIbge[]> {
  const u = uf.trim().toUpperCase()
  if (!/^[A-Z]{2}$/.test(u)) return []
  if (cache.has(u)) return cache.get(u)!
  const lista = (await consultar<{ id: number; nome: string }[]>(`/api/v1/localidades/estados/${u}/municipios?orderBy=nome`))
    .map((m) => ({ id: String(m.id), nome: m.nome }))
  cache.set(u, lista)
  return lista
}

const sem = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().trim()

/** Acha o município pelo nome (sem acento/maiúsculas). */
export async function acharMunicipio(nome: string, uf: string) {
  const alvo = sem(nome)
  return (await municipiosDaUf(uf)).find((m) => sem(m.nome) === alvo) ?? null
}

/** Ano da malha que o IBGE está servindo (pelos metadados), se informado. */
async function periodoDaMalha(codigo: string): Promise<string | null> {
  try {
    const m = await consultar<unknown>(`/api/v3/malhas/municipios/${codigo}/metadados`)
    const txt = JSON.stringify(m)
    const ano = /"(?:periodo|versao|ano)[^"]*"\s*:\s*"?(\d{4})/i.exec(txt)
    return ano ? ano[1] : null
  } catch {
    return null
  }
}

/** Baixa o limite oficial do município (qualidade máxima). */
export async function malhaDoMunicipio(codigo: string) {
  const [geo, periodo] = await Promise.all([
    consultar<GeoJSON.FeatureCollection | GeoJSON.Feature | GeoJSON.Geometry>(
      `/api/v3/malhas/municipios/${codigo}?formato=application/vnd.geo%2Bjson&qualidade=maxima`),
    periodoDaMalha(codigo),
  ])
  const fonte = `IBGE — Malha Municipal ${periodo ?? '(edição mais recente)'} · código ${codigo}`
  return { geojson: geo, fonte }
}

/** Grava o limite geral do contrato (ou remove, com geojson nulo). */
export async function salvarLimite(contractId: string, geojson: unknown | null, fonte: string | null, codigo?: string | null) {
  const { data, error } = await supabase.rpc('admin_contrato_limite', {
    p_contract: contractId, p_geojson: geojson, p_fonte: fonte, p_municipio_ibge: codigo ?? null,
  })
  if (error) throw error
  return (data as { area_km2: number | null }[])?.[0]?.area_km2 ?? null
}

/** Busca no IBGE e grava no contrato. Devolve a área em km² e a fonte. */
export async function aplicarLimiteIbge(contractId: string, codigo: string) {
  const { geojson, fonte } = await malhaDoMunicipio(codigo)
  const area = await salvarLimite(contractId, geojson, fonte, codigo)
  return { area, fonte }
}

export interface LimiteContrato { geojson: GeoJSON.Geometry; fonte: string | null; atualizado_em: string; area_km2: number | null }
export async function limiteDoContrato(contractId: string): Promise<LimiteContrato | null> {
  const { data, error } = await supabase.rpc('contrato_limite', { p_contract: contractId })
  if (error) {
    if (/contrato_limite|PGRST202/.test(JSON.stringify(error))) return null // banco ainda sem a 0018
    throw error
  }
  const l = (data as LimiteContrato[])?.[0]
  return l ? { ...l, area_km2: l.area_km2 === null ? null : Number(l.area_km2) } : null
}
