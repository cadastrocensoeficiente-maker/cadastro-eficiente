import { Suspense, lazy, useEffect, useState, type FormEvent } from 'react'
import { Link, useLocation, useSearchParams } from 'react-router-dom'
import { listContracts, listDeletedContracts, restoreContract, saveContract, type ContratoExcluido } from '../lib/api'
import { msgErro } from '../lib/supabase'
import { aplicarLimiteIbge, municipiosDaUf, type MunicipioIbge } from '../lib/ibge'
import { useAuth } from '../lib/auth'
import type { Contract, ModoContrato } from '../lib/types'
import Icone from '../components/Icone'

const Dashboard = lazy(() => import('../components/Dashboard'))

export const EPSG_SUGERIDOS = [
  { epsg: 31984, nome: 'SIRGAS 2000 / UTM 24S (Ceará leste, RN, PB, PE)' },
  { epsg: 31983, nome: 'SIRGAS 2000 / UTM 23S (Ceará oeste, PI, MA)' },
  { epsg: 31985, nome: 'SIRGAS 2000 / UTM 25S (litoral PB/PE/AL)' },
  { epsg: 31982, nome: 'SIRGAS 2000 / UTM 22S (PR, SC, RS, GO)' },
  { epsg: 31981, nome: 'SIRGAS 2000 / UTM 21S' },
]

export default function Contratos() {
  const { isAdmin, profile } = useAuth()
  const [contratos, setContratos] = useState<Contract[]>([])
  const [erro, setErro] = useState('')
  const [novo, setNovo] = useState(false)
  const location = useLocation()
  const [aviso, setAviso] = useState<string>((location.state as { aviso?: string } | null)?.aviso ?? '')
  const [excluidos, setExcluidos] = useState<ContratoExcluido[]>([])
  const [verExcluidos, setVerExcluidos] = useState(false)
  const [params, setParams] = useSearchParams()
  const aba = params.get('aba') === 'dashboard' ? 'dashboard' : 'contratos'

  const carregar = () => {
    listContracts().then(setContratos).catch((e) => setErro(msgErro(e)))
    if (isAdmin) listDeletedContracts().then(setExcluidos).catch(() => {})
  }
  useEffect(() => {
    carregar()
  }, [isAdmin])

  async function restaurar(c: ContratoExcluido) {
    try {
      await restoreContract(c.id)
      setAviso(`Contrato ${c.nome} restaurado.`)
      carregar()
    } catch (e) {
      setErro(msgErro(e))
    }
  }

  if (profile?.role === 'pendente') {
    return (
      <div className="vazio">
        <h2>Acesso aguardando liberação</h2>
        <p>Sua conta foi criada. Um administrador precisa liberar seu acesso.</p>
      </div>
    )
  }

  return (
    <section>
      <div className="abas" role="tablist">
        <button role="tab" aria-selected={aba === 'contratos'} className={aba === 'contratos' ? 'aba ativa' : 'aba'} onClick={() => setParams({})}>
          Contratos
        </button>
        <button role="tab" aria-selected={aba === 'dashboard'} className={aba === 'dashboard' ? 'aba ativa' : 'aba'} onClick={() => setParams({ aba: 'dashboard' })}>
          Dashboard
        </button>
      </div>

      {aba === 'dashboard' ? (
        <>
          <div className="cabecalho-pagina">
            <h1>Dashboard de produção</h1>
          </div>
          <Suspense fallback={<div className="carregando">Carregando…</div>}>
            <Dashboard contratos={contratos} />
          </Suspense>
        </>
      ) : (
      <>
      <div className="cabecalho-pagina">
        <h1>Contratos</h1>
        {isAdmin && (
          <button className="btn primario" onClick={() => setNovo(true)}>
            <Icone nome="mais" />Novo contrato
          </button>
        )}
      </div>
      {erro && <div className="alerta erro">{erro}</div>}
      {aviso && (
        <div className="alerta ok barra-acao">
          <span>{aviso}</span>
          <button className="btn-x" onClick={() => setAviso('')} aria-label="Fechar"><Icone nome="fechar" /></button>
        </div>
      )}
      {novo && <ContratoForm onFechar={() => setNovo(false)} onSalvo={() => { setNovo(false); carregar() }} />}

      {contratos.length === 0 && !novo ? (
        <div className="vazio">
          <p>Nenhum contrato cadastrado.</p>
          {isAdmin && <p>Crie o primeiro contrato e depois configure as colunas dele.</p>}
        </div>
      ) : (
        <div className="grade-cards">
          {contratos.map((c) => (
            <Link key={c.id} to={`/contratos/${c.id}`} className="card-contrato">
              <span className="card-titulo">{c.nome}</span>
              <span className="card-sub">{[c.municipio, c.uf].filter(Boolean).join(' / ')}</span>
              {!c.ativo && <span className="etiqueta">inativo</span>}
            </Link>
          ))}
        </div>
      )}

      {isAdmin && excluidos.length > 0 && (
        <div className="contratos-excluidos">
          <button className="link-btn" onClick={() => setVerExcluidos(!verExcluidos)}>
            <span className={verExcluidos ? 'giro aberto' : 'giro'}><Icone nome="seta" tamanho={16} /></span>Contratos excluídos ({excluidos.length})
          </button>
          {verExcluidos && (
            <ul>
              {excluidos.map((c) => (
                <li key={c.id}>
                  <span>
                    <b>{c.nome}</b> <small>{[c.municipio, c.uf].filter(Boolean).join(' / ')} · {c.pontos} ponto(s) · excluído em{' '}
                    {new Date(c.excluido_em).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })}
                    {c.excluido_por_nome ? ` por ${c.excluido_por_nome}` : ''}</small>
                  </span>
                  <button className="btn" onClick={() => restaurar(c)}><Icone nome="desfazer" />Restaurar</button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      </>
      )}
    </section>
  )
}

export function ContratoForm({ contrato, onFechar, onSalvo }: { contrato?: Contract; onFechar: () => void; onSalvo: (c: Contract) => void }) {
  const [nome, setNome] = useState(contrato?.nome ?? '')
  const [municipio, setMunicipio] = useState(contrato?.municipio ?? '')
  const [uf, setUf] = useState(contrato?.uf ?? 'CE')
  const [epsg, setEpsg] = useState(contrato?.epsg ?? 31984)
  const [digitos, setDigitos] = useState(contrato?.id_digitos ?? 6)
  const [ativo, setAtivo] = useState(contrato?.ativo ?? true)
  const [modo, setModo] = useState<ModoContrato>(contrato?.modo ?? 'zero')
  const [metaU, setMetaU] = useState<string>(contrato?.meta_urbana ? String(contrato.meta_urbana) : '')
  const [metaR, setMetaR] = useState<string>(contrato?.meta_rural ? String(contrato.meta_rural) : '')
  const [erro, setErro] = useState('')
  const [salvando, setSalvando] = useState(false)
  const [etapa, setEtapa] = useState('')
  // municípios oficiais do IBGE da UF escolhida
  const [municipios, setMunicipios] = useState<MunicipioIbge[]>([])
  const [carregandoMun, setCarregandoMun] = useState(false)
  const [codigoIbge, setCodigoIbge] = useState<string | null>(contrato?.municipio_ibge ?? null)
  const [buscarLimite, setBuscarLimite] = useState(!contrato)

  useEffect(() => {
    if (!/^[A-Z]{2}$/.test(uf)) { setMunicipios([]); return }
    let vivo = true
    setCarregandoMun(true)
    municipiosDaUf(uf)
      .then((l) => { if (vivo) setMunicipios(l) })
      .catch(() => { if (vivo) setMunicipios([]) })
      .finally(() => { if (vivo) setCarregandoMun(false) })
    return () => { vivo = false }
  }, [uf])

  // ao digitar/escolher o município, guarda o código IBGE correspondente
  useEffect(() => {
    if (!municipios.length) return
    const sem = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().trim()
    const achado = municipios.find((m) => sem(m.nome) === sem(municipio))
    const novo = achado?.id ?? null
    if (novo !== codigoIbge) {
      setCodigoIbge(novo)
      if (novo && novo !== contrato?.municipio_ibge) setBuscarLimite(true)
    }
  }, [municipio, municipios])

  async function salvar(e: FormEvent) {
    e.preventDefault()
    setSalvando(true)
    setErro('')
    setEtapa('Salvando contrato…')
    try {
      const salvo = await saveContract({ id: contrato?.id, nome: nome.trim().toUpperCase(), municipio, uf, epsg, id_digitos: digitos, ativo, modo,
        meta_urbana: Number(metaU) > 0 ? Math.round(Number(metaU)) : null, meta_rural: Number(metaR) > 0 ? Math.round(Number(metaR)) : null,
        municipio_ibge: codigoIbge })
      if (codigoIbge && buscarLimite) {
        setEtapa('Buscando o limite do município no IBGE…')
        try {
          await aplicarLimiteIbge(salvo.id, codigoIbge)
        } catch (err) {
          alert(`Contrato salvo, mas o limite do IBGE não foi carregado agora (${msgErro(err)}). Use "Atualizar do IBGE" na aba Mapa.`)
        }
      }
      onSalvo(salvo)
    } catch (err) {
      setErro(msgErro(err))
    } finally {
      setSalvando(false)
      setEtapa('')
    }
  }

  return (
    <form className="painel" onSubmit={salvar}>
      <h3>{contrato ? 'Dados do contrato' : 'Novo contrato'}</h3>
      <div className="linha-campos">
        <label>
          Nome do contrato
          <input value={nome} onChange={(e) => setNome(e.target.value)} required placeholder="AQUIRAZ" />
        </label>
        <label>
          Município {carregandoMun && <small className="nota">carregando lista do IBGE…</small>}
          <input value={municipio} list="municipios-ibge" onChange={(e) => setMunicipio(e.target.value)}
            placeholder={municipios.length ? 'Digite e escolha da lista do IBGE' : ''} autoComplete="off" />
          <datalist id="municipios-ibge">
            {municipios.map((m) => <option key={m.id} value={m.nome} />)}
          </datalist>
          {codigoIbge
            ? <small className="nota ok-txt">✓ Município do IBGE · código {codigoIbge}</small>
            : municipio && municipios.length ? <small className="nota aviso-txt">Escolha o nome exatamente como na lista do IBGE para carregar o limite.</small> : null}
        </label>
        <label className="estreito">
          UF
          <input value={uf} maxLength={2} onChange={(e) => setUf(e.target.value.toUpperCase())} />
        </label>
      </div>
      <fieldset className="escolha-modo">
        <legend>Como será o cadastro deste contrato?</legend>
        <label className={modo === 'censo_anterior' ? 'opcao-modo ativa' : 'opcao-modo'}>
          <input type="radio" name="modo" checked={modo === 'censo_anterior'} onChange={() => setModo('censo_anterior')} />
          <span><b>Com censo anterior</b><small>Você sobe o censo antigo na aba Mapa; os cadastradores abrem cada ponto no mapa, conferem, editam e salvam. Pontos novos também podem ser incluídos.</small></span>
        </label>
        <label className={modo === 'zero' ? 'opcao-modo ativa' : 'opcao-modo'}>
          <input type="radio" name="modo" checked={modo === 'zero'} onChange={() => setModo('zero')} />
          <span><b>Do zero</b><small>Cadastro normal: cada ponto é preenchido do início em campo.</small></span>
        </label>
      </fieldset>
      <div className="linha-campos">
        <label className="estreito">
          Meta diária — urbana (pontos/dia)
          <input type="number" min={1} value={metaU} onChange={(e) => setMetaU(e.target.value)} placeholder="ex.: 80" />
        </label>
        <label className="estreito">
          Meta diária — rural (pontos/dia)
          <input type="number" min={1} value={metaR} onChange={(e) => setMetaR(e.target.value)} placeholder="ex.: 40" />
        </label>
      </div>
      <div className="linha-campos">
        <label>
          Fuso UTM (só para importar planilhas antigas em X/Y)
          <select
            value={EPSG_SUGERIDOS.some((s) => s.epsg === epsg) ? epsg : 'outro'}
            onChange={(e) => e.target.value !== 'outro' && setEpsg(Number(e.target.value))}
          >
            {EPSG_SUGERIDOS.map((s) => (
              <option key={s.epsg} value={s.epsg}>
                {s.epsg} — {s.nome}
              </option>
            ))}
            <option value="outro">Outro EPSG…</option>
          </select>
        </label>
        <label className="estreito">
          EPSG
          <input type="number" value={epsg} onChange={(e) => setEpsg(Number(e.target.value))} required />
        </label>
        <label className="estreito">
          Dígitos do ID
          <input type="number" min={2} max={12} value={digitos} onChange={(e) => setDigitos(Number(e.target.value))} />
        </label>
      </div>
      <p className="nota">
        Exemplo de ID com {digitos} dígitos: <span className="mono">{'1'.padStart(digitos, '0')}</span>. Ao passar do limite o ID
        cresce sozinho, sem perder a unicidade.
      </p>
      {contrato && (
        <label className="check">
          <input type="checkbox" checked={ativo} onChange={(e) => setAtivo(e.target.checked)} /> Contrato ativo
        </label>
      )}
      {codigoIbge && (
        <label className="check">
          <input type="checkbox" checked={buscarLimite} onChange={(e) => setBuscarLimite(e.target.checked)} />
          {contrato ? 'Atualizar o limite geral com a malha mais recente do IBGE ao salvar' : 'Adicionar o limite do município (malha mais recente do IBGE) ao mapa do contrato'}
        </label>
      )}
      {etapa && <p className="nota">{etapa}</p>}
      {erro && <div className="alerta erro">{erro}</div>}
      <div className="acoes">
        <button type="button" className="btn" onClick={onFechar}>
          Cancelar
        </button>
        <button className="btn primario" disabled={salvando}>
          {salvando ? 'Salvando…' : 'Salvar'}
        </button>
      </div>
    </form>
  )
}
