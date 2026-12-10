// POST /api/ibge  { caminho }
// Repassa ao serviço oficial do IBGE (servicodados.ibge.gov.br) as consultas de
// municípios e malhas, para quando o navegador não conseguir falar direto com ele.
// Só aceita os caminhos de localidades e de malhas municipais; exige login.
import { HttpError, responder, usuario } from './_r2.js'

const PERMITIDOS = [
  /^\/api\/v1\/localidades\/estados\/[A-Z]{2}\/municipios(\?orderBy=nome)?$/,
  /^\/api\/v3\/malhas\/municipios\/\d{7}(\?formato=application\/vnd\.geo%2Bjson&qualidade=(minima|intermediaria|maxima))?$/,
  /^\/api\/v3\/malhas\/municipios\/\d{7}\/metadados$/,
]

export const POST = responder(async (req) => {
  const { role } = await usuario(req)
  if (role !== 'admin' && role !== 'visualizador') throw new HttpError(403, 'Somente o painel administrativo consulta o IBGE.')
  const { caminho } = (await req.json()) as { caminho?: string }
  if (!caminho || !PERMITIDOS.some((r) => r.test(caminho))) throw new HttpError(400, 'Consulta ao IBGE não permitida.')
  const r = await fetch(`https://servicodados.ibge.gov.br${caminho}`, { signal: AbortSignal.timeout(60_000) })
  if (!r.ok) throw new HttpError(502, `O IBGE respondeu ${r.status}.`)
  return await r.json()
})
