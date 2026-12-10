// Metas diárias por contrato (urbana × rural) e desempenho dos cadastradores.
// Regra proporcional: cada ponto urbano vale 1/meta urbana e cada rural 1/meta rural.
// Ex.: meta urbana 80 e rural 40 → 40 urbanos + 20 rurais = 100% da meta do dia.
// Ponto sem POSIÇÃO (anterior a esta versão) conta como urbano.
import type { LinhaProducao } from './api'
import type { Contract } from './types'
import { chaveColab, type Filtros, hojeFortaleza } from './producao'

export type Situacao = 'bem' | 'na_media' | 'abaixo_media' | 'sem_meta'

export interface DesempenhoColab {
  chave: string
  nome: string
  dias: number
  diasMeta: number // dias em que bateu 100%
  mediaPct: number // média do % da meta por dia trabalhado (1 = 100%)
  hojePct: number | null
  hojeUrbana: number
  hojeRural: number
  urbana: number
  rural: number
  situacao: Situacao
  serie: { dia: string; pct: number }[]
}

export interface ResultadoMetas {
  colaboradores: DesempenhoColab[]
  mediaEquipe: number
  contratosSemMeta: string[]
}

/** % do dia (proporcional). null se nenhum ponto daquele dia tem meta definida. */
function pctDia(u: number, r: number, c: Contract | undefined): number | null {
  if (!c) return null
  let pct = 0
  let usou = false
  if (u > 0 && c.meta_urbana) { pct += u / c.meta_urbana; usou = true }
  if (r > 0 && c.meta_rural) { pct += r / c.meta_rural; usou = true }
  return usou ? pct : null
}

export function calcularMetas(linhas: LinhaProducao[], contratos: Contract[], f: Filtros, limiteAbaixo = 0.85): ResultadoMetas {
  const hoje = hojeFortaleza()
  const porId = new Map(contratos.map((c) => [c.id, c]))
  const de = f.de ?? '0000-00-00'
  const ate = f.ate ?? hoje
  const sel = linhas.filter((l) =>
    l.origem !== 'importacao' && l.dia >= de && l.dia <= ate &&
    (!f.contrato || l.contract_id === f.contrato) && (!f.colaborador || chaveColab(l) === f.colaborador))

  // colaborador → dia → contrato → {u, r}
  const m = new Map<string, { nome: string; ultimo: string; dias: Map<string, Map<string, { u: number; r: number }>> }>()
  for (const l of sel) {
    const k = chaveColab(l)
    if (!m.has(k)) m.set(k, { nome: l.colaborador, ultimo: l.ultimo, dias: new Map() })
    const g = m.get(k)!
    if (l.ultimo > g.ultimo) { g.ultimo = l.ultimo; g.nome = l.colaborador }
    if (!g.dias.has(l.dia)) g.dias.set(l.dia, new Map())
    const dc = g.dias.get(l.dia)!
    const x = dc.get(l.contract_id) ?? { u: 0, r: 0 }
    if (l.posicao === 'RURAL') x.r += l.pontos
    else x.u += l.pontos
    dc.set(l.contract_id, x)
  }

  const colaboradores: DesempenhoColab[] = []
  for (const [chave, g] of m) {
    const serie: { dia: string; pct: number }[] = []
    let urbana = 0, rural = 0, hojeU = 0, hojeR = 0
    let hojePct: number | null = null
    for (const [dia, porContrato] of [...g.dias.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      let pct = 0
      let tem = false
      for (const [cid, x] of porContrato) {
        urbana += x.u; rural += x.r
        if (dia === hoje) { hojeU += x.u; hojeR += x.r }
        const p = pctDia(x.u, x.r, porId.get(cid))
        if (p !== null) { pct += p; tem = true }
      }
      if (tem) serie.push({ dia, pct })
      if (dia === hoje && tem) hojePct = pct
    }
    const mediaPct = serie.length ? serie.reduce((s, d) => s + d.pct, 0) / serie.length : 0
    colaboradores.push({
      chave, nome: g.nome, dias: g.dias.size, diasMeta: serie.filter((d) => d.pct >= 0.999).length, mediaPct,
      hojePct, hojeUrbana: hojeU, hojeRural: hojeR, urbana, rural, situacao: serie.length ? 'na_media' : 'sem_meta', serie,
    })
  }
  const comMeta = colaboradores.filter((c) => c.situacao !== 'sem_meta')
  const mediaEquipe = comMeta.length ? comMeta.reduce((s, c) => s + c.mediaPct, 0) / comMeta.length : 0
  for (const c of comMeta) {
    if (c.mediaPct >= 1) c.situacao = 'bem'
    else if (c.mediaPct < mediaEquipe * limiteAbaixo || c.mediaPct < 0.6) c.situacao = 'abaixo_media'
    else c.situacao = 'na_media'
  }
  colaboradores.sort((a, b) => b.mediaPct - a.mediaPct || a.nome.localeCompare(b.nome))

  const usados = new Set(sel.map((l) => l.contract_id))
  const contratosSemMeta = contratos.filter((c) => usados.has(c.id) && !c.meta_urbana && !c.meta_rural).map((c) => c.nome)
  return { colaboradores, mediaEquipe, contratosSemMeta }
}
