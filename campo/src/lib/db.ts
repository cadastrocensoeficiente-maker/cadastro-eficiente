// Banco local do aparelho (IndexedDB). Tudo o que o cadastrador faz fica aqui
// primeiro e só depois é enviado ao servidor — o app funciona sem internet.
import Dexie, { type EntityTable } from 'dexie'

export type TipoColuna = 'texto' | 'numero' | 'inteiro' | 'data' | 'booleano' | 'lista' | 'lista_unica'
export type Valor = string | number | boolean | null

/** Coluna configurável, na sequência oficial do contrato (1..N). */
export interface ColunaCampo {
  column_id: string
  chave: string
  rotulo: string
  sequencia: number
  tipo: TipoColuna
  obrigatoria: boolean
  opcoes: string[]
}

export type ModoContrato = 'zero' | 'censo_anterior'
export type Posicao = 'URBANA' | 'RURAL'

/** Configuração do censo anterior (definida no painel). */
export interface CensoConfig {
  /** column_id (ou REF_ID/LATITUDE/...) -> nome da coluna no censo anterior */
  mapeamento?: Record<string, string>
  cor_coluna?: string
  cores?: Record<string, string>
  cor_padrao?: string
}

export interface ContratoLocal {
  id: string
  nome: string
  municipio: string | null
  uf: string | null
  epsg: number
  proj4: string
  colunas: ColunaCampo[]
  atualizadoEm: string
  modo?: ModoContrato
  censoConfig?: CensoConfig
  metaUrbana?: number | null
  metaRural?: number | null
  /** versão do mapa no servidor e a versão já baixada neste aparelho */
  mapaVersao?: string | null
  mapaBaixado?: string | null
}

/** Ponto do censo anterior despachado para este cadastrador. */
export interface CensoLocal {
  id: string
  contractId: string
  refId: string | null
  dados: Record<string, string>
  latitude: number | null
  longitude: number | null
  /** já virou ponto no servidor */
  editado: boolean
  /** editado neste aparelho, ainda não enviado */
  editadoLocal?: boolean
}

/** geral = limite do município (IBGE) ou limite geral do contrato; os demais são limites do cadastrador */
export interface AreaLocal { id: string; contractId: string; nome: string; cor: string; geojson: unknown; geral?: boolean }
export interface CamadaLocal { id: string; contractId: string; tipo: 'transformador' | 'medidor' | 'outro'; nome: string; cor: string }
export interface ItemCamadaLocal { chave?: number; contractId: string; camadaId: string; rotulo: string | null; latitude: number; longitude: number; dados: Record<string, string> }
/** Imagem de satélite guardada para usar sem internet. */
export interface TileLocal { chave: string; blob: Blob; em: number }

export type StatusEnvio = 'pendente' | 'enviando' | 'enviado' | 'erro'

export interface PontoLocal {
  localId: string // também é o client_uuid no servidor (envio idempotente)
  contractId: string
  userId: string
  valores: Record<string, Valor>
  latitude: number | null
  longitude: number | null
  precisaoM: number | null
  capturadoEm: string | null
  criadoEm: string
  status: StatusEnvio
  erro?: string
  tentativas: number
  /** URBANA ou RURAL (define a meta do dia) */
  posicao?: Posicao | null
  /** ponto do censo anterior que foi editado (vira ID_ANTERIOR no servidor) */
  censoId?: string | null
  // preenchidos pelo servidor após o envio
  serverId?: string
  codigo?: string
  tmx?: number
  tmy?: number
}

export interface FotoLocal {
  id: string
  localPointId: string
  blob: Blob
  nome: string
  criadaEm: string
  /** 'rascunho' = foto de um cadastro ainda não salvo (não é enviada). */
  status: StatusEnvio | 'rascunho'
  erro?: string
  tentativas: number
}

/**
 * Cadastro em andamento, gravado a cada alteração. Se o Android fechar o app
 * (memória cheia, câmera, ligação…), ao voltar o formulário reaparece igual.
 */
export interface Rascunho {
  chave: string // 'novo|contrato|usuario' ou 'edit|localId'
  contractId: string
  userId: string
  localId: string // id que o ponto terá ao salvar (as fotos já usam este id)
  valores: Record<string, Valor>
  leitura: { latitude: number; longitude: number; precisao: number | null; em: string; fonte?: 'gps' | 'censo' } | null
  atualizadoEm: string
  posicao?: Posicao | null
  censoId?: string | null
}

export const db = new Dexie('cadastro-campo') as Dexie & {
  contratos: EntityTable<ContratoLocal, 'id'>
  pontos: EntityTable<PontoLocal, 'localId'>
  fotos: EntityTable<FotoLocal, 'id'>
  rascunhos: EntityTable<Rascunho, 'chave'>
  censo: EntityTable<CensoLocal, 'id'>
  areas: EntityTable<AreaLocal, 'id'>
  camadas: EntityTable<CamadaLocal, 'id'>
  camadaItens: EntityTable<ItemCamadaLocal, 'chave'>
  tiles: EntityTable<TileLocal, 'chave'>
}

db.version(1).stores({
  contratos: 'id, nome',
  pontos: 'localId, contractId, userId, status, criadoEm, [contractId+userId]',
  fotos: 'id, localPointId, status',
})
db.version(2).stores({
  rascunhos: 'chave, contractId',
})
// Índice para contar fotos por ponto/status sem ler os arquivos (economiza memória).
db.version(3).stores({
  fotos: 'id, localPointId, status, [localPointId+status]',
})

// Mapa: censo anterior, limites, camadas e imagens de satélite para uso offline.
db.version(4).stores({
  pontos: 'localId, contractId, userId, status, criadoEm, [contractId+userId], censoId',
  censo: 'id, contractId',
  areas: 'id, contractId',
  camadas: 'id, contractId',
  camadaItens: '++chave, contractId, camadaId',
  tiles: 'chave, em',
})

/** Pede ao navegador para não apagar os dados locais em caso de pouco espaço. */
export async function pedirArmazenamentoPersistente() {
  try {
    if (navigator.storage?.persist && !(await navigator.storage.persisted())) await navigator.storage.persist()
  } catch {
    /* ignora */
  }
}
