// Censo anterior, camadas (transformadores/medidores), limites e despacho — migração 0017.
import { supabase } from './supabase'
import type { CensoConfig, Contract } from './types'

const unwrap = <T,>(r: { data: T | null; error: unknown }): T => {
  if (r.error) throw r.error
  return r.data as T
}

/** Lê uma RPC que devolve muitas linhas, em páginas de 1000 (limite da API). */
async function paginado<T>(fn: string, args: Record<string, unknown>): Promise<T[]> {
  const todas: T[] = []
  const size = 1000
  for (let from = 0; ; from += size) {
    const r = await supabase.rpc(fn, args).range(from, from + size - 1)
    if (r.error) throw r.error
    const linhas = (r.data ?? []) as T[]
    todas.push(...linhas)
    if (linhas.length < size) break
  }
  return todas
}

/** Paleta padrão das cores (contraste bom sobre satélite). */
export const PALETA = ['#7dd3fc', '#39ff14', '#f97316', '#e11d48', '#a855f7', '#facc15', '#14b8a6', '#ec4899', '#ffffff', '#fb7185', '#84cc16', '#38bdf8']
export const COR_EDITADO = '#9ca3af'
export const COR_PADRAO = '#fde047'

export const corDoCenso = (cfg: CensoConfig, valor: string | null | undefined) =>
  (valor != null && cfg.cores?.[valor]) || cfg.cor_padrao || COR_PADRAO

// ---------------- Censo anterior ----------------
export interface LinhaCenso {
  ref_id?: string | null
  dados: Record<string, string>
  latitude?: string | null
  longitude?: string | null
  tmx?: string | null
  tmy?: string | null
}

/** Envia o censo em partes de 2000 linhas. A primeira parte substitui o censo já carregado. */
export async function importarCenso(contractId: string, linhas: LinhaCenso[], aoAvancar?: (n: number) => void) {
  let inseridos = 0
  let semCoord = 0
  const parte = 2000
  for (let i = 0; i < linhas.length; i += parte) {
    const r = unwrap(await supabase.rpc('admin_censo_importar', {
      p_contract: contractId, p_linhas: linhas.slice(i, i + parte), p_substituir: i === 0,
    })) as { inseridos: number; sem_coordenada: number }[]
    inseridos += r[0]?.inseridos ?? 0
    semCoord += r[0]?.sem_coordenada ?? 0
    aoAvancar?.(Math.min(i + parte, linhas.length))
  }
  return { inseridos, semCoord }
}

export interface ResumoCenso { total: number; editados: number; despachados: number; sem_coordenada: number; colunas: string[] }
export async function resumoCenso(contractId: string) {
  const r = unwrap(await supabase.rpc('admin_censo_resumo', { p_contract: contractId })) as ResumoCenso[]
  const x = r[0]
  return x ? { ...x, total: Number(x.total), editados: Number(x.editados), despachados: Number(x.despachados), sem_coordenada: Number(x.sem_coordenada) } : null
}

export async function valoresDaColuna(contractId: string, coluna: string) {
  return (unwrap(await supabase.rpc('admin_censo_valores', { p_contract: contractId, p_coluna: coluna })) as { valor: string; qtd: number }[])
    .map((v) => ({ valor: v.valor, qtd: Number(v.qtd) }))
}

export async function salvarCensoConfig(contractId: string, cfg: CensoConfig) {
  return unwrap(await supabase.from('contracts').update({ censo_config: cfg }).eq('id', contractId).select().single()) as Contract
}

export interface PontoCensoMapa {
  id: string
  ref_id: string | null
  latitude: number
  longitude: number
  valor_cor: string
  atribuido_a: string | null
  editado: boolean
}
export const mapaCenso = (contractId: string) => paginado<PontoCensoMapa>('admin_mapa_censo', { p_contract: contractId })

export async function dadosCenso(id: string) {
  return unwrap(await supabase.from('censo_pontos').select('ref_id, dados, atribuido_a, atribuido_em').eq('id', id).single()) as {
    ref_id: string | null; dados: Record<string, string>; atribuido_a: string | null; atribuido_em: string | null
  }
}

export interface PontoCadastradoMapa {
  id: string
  codigo: string
  latitude: number
  longitude: number
  created_by: string | null
  colaborador: string
  posicao: 'URBANA' | 'RURAL' | null
  do_censo: boolean
  dia: string
}
export const pontosCadastrados = (contractId: string | null, de?: string, ate?: string) =>
  paginado<PontoCadastradoMapa>('mapa_pontos_cadastrados', { p_contract: contractId, p_de: de ?? null, p_ate: ate ?? null })

// ---------------- Camadas ----------------
export type TipoCamada = 'transformador' | 'medidor' | 'outro'
export const NOME_TIPO: Record<TipoCamada, string> = { transformador: 'Transformadores', medidor: 'Medidores', outro: 'Outros' }
export interface Camada { id: string; tipo: TipoCamada; nome: string; cor: string }
export interface ItemCamada { camada_id: string; rotulo: string | null; latitude: number; longitude: number; dados: Record<string, string> }

export async function listarCamadas(contractId: string) {
  return unwrap(await supabase.from('mapa_camadas').select('id, tipo, nome, cor').eq('contract_id', contractId).order('created_at')) as Camada[]
}
export const itensCamadas = (contractId: string) => paginado<ItemCamada>('mapa_camada_itens_do_contrato', { p_contract: contractId })

export async function importarCamada(contractId: string, tipo: TipoCamada, nome: string, cor: string,
  itens: { rotulo?: string | null; latitude?: string | null; longitude?: string | null; tmx?: string | null; tmy?: string | null; dados: Record<string, string> }[],
  aoAvancar?: (n: number) => void) {
  let camada: string | null = null
  const parte = 2000
  for (let i = 0; i < itens.length; i += parte) {
    camada = unwrap(await supabase.rpc('admin_camada_importar', {
      p_contract: contractId, p_camada: camada, p_tipo: tipo, p_nome: nome, p_cor: cor, p_itens: itens.slice(i, i + parte),
    })) as string
    aoAvancar?.(Math.min(i + parte, itens.length))
  }
  return camada
}
export async function atualizarCamada(id: string, nome: string | null, cor: string | null) {
  unwrap(await supabase.rpc('admin_camada_atualizar', { p_camada: id, p_nome: nome, p_cor: cor }))
}
export async function excluirCamada(id: string) {
  unwrap(await supabase.rpc('admin_camada_excluir', { p_camada: id }))
}

// ---------------- Limites e despacho ----------------
export interface Area {
  id: string
  nome: string
  user_id: string | null
  colaborador: string | null
  cor: string
  geojson: GeoJSON.Geometry
  pontos: number
  editados: number
}
export async function listarAreas(contractId: string) {
  return (unwrap(await supabase.rpc('admin_areas', { p_contract: contractId })) as Area[])
    .map((a) => ({ ...a, pontos: Number(a.pontos), editados: Number(a.editados) }))
}
export async function salvarArea(contractId: string, a: { id?: string | null; nome: string; user_id: string | null; cor: string; geojson: GeoJSON.Geometry; despachar: boolean }) {
  const r = unwrap(await supabase.rpc('admin_area_salvar', {
    p_contract: contractId, p_area: a.id ?? null, p_nome: a.nome, p_user: a.user_id, p_cor: a.cor, p_geojson: a.geojson, p_despachar: a.despachar,
  })) as { area_id: string; despachados: number }[]
  return r[0]
}
export async function excluirArea(id: string, recolher: boolean) {
  return unwrap(await supabase.rpc('admin_area_excluir', { p_area: id, p_recolher: recolher })) as number
}

export interface Membro { user_id: string; nome: string | null; email: string | null; role: string; membro: boolean }
export async function equipe(contractId: string) {
  return (unwrap(await supabase.rpc('equipe_do_contrato', { p_contract: contractId })) as Membro[])
}
