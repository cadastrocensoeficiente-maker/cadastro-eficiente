// Censo anterior no app: cores dos pontos e preenchimento do formulário.
import type { CensoConfig, CensoLocal, ColunaCampo, Valor } from './db'

export const COR_EDITADO = '#9ca3af'
export const COR_PADRAO = '#fde047'

export const editado = (c: CensoLocal) => c.editado || !!c.editadoLocal

export function corDoPonto(c: CensoLocal, cfg: CensoConfig | undefined) {
  if (editado(c)) return COR_EDITADO
  const v = cfg?.cor_coluna ? (c.dados[cfg.cor_coluna] ?? '').trim() || '(vazio)' : null
  return (v !== null && cfg?.cores?.[v]) || cfg?.cor_padrao || COR_PADRAO
}

const semAcento = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().trim()

/** Valor do censo anterior para uma coluna do sistema (texto cru), segundo o mapeamento do painel. */
export function valorAnterior(c: CensoLocal, cfg: CensoConfig | undefined, col: ColunaCampo): string | null {
  const origem = cfg?.mapeamento?.[col.column_id]
  if (!origem) return null
  const v = c.dados[origem]
  return v === undefined || v === null || String(v).trim() === '' ? null : String(v).trim()
}

/**
 * Converte o valor do censo anterior para o tipo da coluna. Se não couber
 * (ex.: opção que não existe na lista), devolve null — o cadastrador vê o
 * valor antigo como dica e escolhe a opção certa.
 */
export function converter(bruto: string, col: ColunaCampo): Valor {
  const v = bruto.trim()
  switch (col.tipo) {
    case 'lista_unica': {
      const achou = col.opcoes.find((o) => semAcento(o) === semAcento(v))
      return achou ?? null
    }
    case 'lista': {
      const itens = v.split(/[,;/]/).map((x) => x.trim()).filter(Boolean)
      const ok = col.opcoes.filter((o) => itens.some((i) => semAcento(i) === semAcento(o)))
      return ok.length ? ok.join(', ') : null
    }
    case 'booleano': {
      const s = semAcento(v)
      if (['SIM', 'S', '1', 'TRUE', 'YES', 'X'].includes(s)) return true
      if (['NAO', 'N', '0', 'FALSE', 'NO'].includes(s)) return false
      return null
    }
    case 'numero':
      return /^-?\d+([.,]\d+)?$/.test(v) ? v : null
    case 'inteiro':
      return /^-?\d+$/.test(v) ? v : null
    case 'data': {
      const br = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(v)
      if (br) return `${br[3]}-${br[2].padStart(2, '0')}-${br[1].padStart(2, '0')}`
      return /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null
    }
    default:
      return v
  }
}

/** Valores iniciais do formulário a partir do censo anterior. */
export function preencherDoCenso(c: CensoLocal, cfg: CensoConfig | undefined, colunas: ColunaCampo[]): Record<string, Valor> {
  const out: Record<string, Valor> = {}
  for (const col of colunas) {
    const bruto = valorAnterior(c, cfg, col)
    if (bruto === null) continue
    const v = converter(bruto, col)
    if (v !== null) out[col.column_id] = v
  }
  return out
}
