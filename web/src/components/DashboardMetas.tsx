import { useState } from 'react'
import type { LinhaProducao } from '../lib/api'
import { saveContract } from '../lib/api'
import { msgErro } from '../lib/supabase'
import type { Contract } from '../lib/types'
import type { Filtros } from '../lib/producao'
import { brCurto, n } from '../lib/producao'
import { calcularMetas, type DesempenhoColab } from '../lib/metas'

const p100 = (v: number) => `${Math.round(v * 100)}%`
const ROTULO = { bem: 'Batendo a meta', na_media: 'Na média', abaixo_media: 'Abaixo da média', sem_meta: 'Sem meta definida' } as const

export default function DashboardMetas({ linhas, contratos, filtros, admin, onContratoSalvo }: {
  linhas: LinhaProducao[]; contratos: Contract[]; filtros: Filtros; admin: boolean; onContratoSalvo: (c: Contract) => void
}) {
  const [editando, setEditando] = useState(false)
  const r = calcularMetas(linhas, contratos, filtros)
  const bem = r.colaboradores.filter((c) => c.situacao === 'bem')
  const abaixo = r.colaboradores.filter((c) => c.situacao === 'abaixo_media')
  const max = Math.max(1.2, ...r.colaboradores.map((c) => c.mediaPct))

  return (
    <div className="painel dash-metas">
      <div className="titulo-linha">
        <h3>Metas e desempenho</h3>
        {admin && <button className="btn" onClick={() => setEditando(!editando)}>{editando ? 'Fechar' : 'Editar metas diárias'}</button>}
      </div>
      <p className="nota">
        Meta proporcional por POSIÇÃO do ponto: cada urbano vale 1/meta urbana e cada rural 1/meta rural do contrato (100% = meta do dia).
        Média da equipe no período: <b>{p100(r.mediaEquipe)}</b>.
      </p>

      {editando && admin && <EditorMetas contratos={filtros.contrato ? contratos.filter((c) => c.id === filtros.contrato) : contratos} onSalvo={onContratoSalvo} />}

      {r.contratosSemMeta.length > 0 && (
        <div className="alerta aviso">Sem meta diária definida: {r.contratosSemMeta.join(', ')}.{admin ? ' Toque em “Editar metas diárias”.' : ''}</div>
      )}

      {(bem.length > 0 || abaixo.length > 0) && (
        <div className="dash-alertas">
          {abaixo.map((c) => (
            <div key={c.chave} className="dash-alerta ruim">
              <b>⚠ {c.nome}</b>
              <span>Abaixo da média: {p100(c.mediaPct)} da meta por dia (equipe {p100(r.mediaEquipe)}) · bateu a meta em {c.diasMeta} de {c.serie.length} dia(s)</span>
            </div>
          ))}
          {bem.map((c) => (
            <div key={c.chave} className="dash-alerta bom">
              <b>✔ {c.nome}</b>
              <span>Indo bem: {p100(c.mediaPct)} da meta por dia · bateu a meta em {c.diasMeta} de {c.serie.length} dia(s)</span>
            </div>
          ))}
        </div>
      )}

      {r.colaboradores.length === 0 ? <p className="nota">Nenhum ponto de campo no período.</p> : (
        <>
          <div className="dash-meta-grafico" role="img" aria-label="Percentual médio da meta por cadastrador">
            {r.colaboradores.map((c) => <BarraMeta key={c.chave} c={c} max={max} mediaEquipe={r.mediaEquipe} />)}
            <div className="dash-meta-eixo">
              <span style={{ left: `${(1 / max) * 100}%` }}>meta 100%</span>
              {r.mediaEquipe > 0 && <span className="media" style={{ left: `${(r.mediaEquipe / max) * 100}%` }}>média {p100(r.mediaEquipe)}</span>}
            </div>
          </div>
          <div className="tabela-scroll">
            <table className="tabela">
              <thead>
                <tr>
                  <th>Cadastrador</th><th>Situação</th><th className="num">% meta/dia</th><th className="num">Dias c/ meta</th>
                  <th className="num">Urbanos</th><th className="num">Rurais</th><th className="num">Hoje</th><th>Últimos dias</th>
                </tr>
              </thead>
              <tbody>
                {r.colaboradores.map((c) => (
                  <tr key={c.chave}>
                    <td className="forte">{c.nome}</td>
                    <td><span className={`chip-situacao ${c.situacao}`}>{ROTULO[c.situacao]}</span></td>
                    <td className="num forte">{c.situacao === 'sem_meta' ? '—' : p100(c.mediaPct)}</td>
                    <td className="num">{c.diasMeta}/{c.serie.length}</td>
                    <td className="num">{n(c.urbana)}</td>
                    <td className="num">{n(c.rural)}</td>
                    <td className="num">{c.hojePct === null ? `${c.hojeUrbana + c.hojeRural || '—'}` : `${p100(c.hojePct)} (${c.hojeUrbana}U · ${c.hojeRural}R)`}</td>
                    <td><MiniSerie serie={c.serie.slice(-14)} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  )
}

function BarraMeta({ c, max, mediaEquipe }: { c: DesempenhoColab; max: number; mediaEquipe: number }) {
  return (
    <div className="dash-meta-linha" title={`${c.nome}: ${p100(c.mediaPct)} da meta por dia (equipe ${p100(mediaEquipe)})`}>
      <span className="nome">{c.nome}</span>
      <span className="trilho">
        <span className={`barra ${c.situacao}`} style={{ width: `${Math.min(c.mediaPct / max, 1) * 100}%` }} />
        <span className="marca" style={{ left: `${(1 / max) * 100}%` }} />
        {mediaEquipe > 0 && <span className="marca media" style={{ left: `${(mediaEquipe / max) * 100}%` }} />}
      </span>
      <span className="valor">{c.situacao === 'sem_meta' ? '—' : p100(c.mediaPct)}</span>
    </div>
  )
}

function MiniSerie({ serie }: { serie: { dia: string; pct: number }[] }) {
  if (!serie.length) return <span className="nota">—</span>
  const max = Math.max(1.2, ...serie.map((s) => s.pct))
  return (
    <span className="mini-serie">
      {serie.map((s) => (
        <span key={s.dia} title={`${brCurto(s.dia)}: ${p100(s.pct)}`} className={s.pct >= 1 ? 'ok' : s.pct >= 0.7 ? 'medio' : 'baixo'} style={{ height: `${Math.max(8, (s.pct / max) * 100)}%` }} />
      ))}
    </span>
  )
}

function EditorMetas({ contratos, onSalvo }: { contratos: Contract[]; onSalvo: (c: Contract) => void }) {
  const [valores, setValores] = useState<Record<string, { u: string; r: string }>>(() =>
    Object.fromEntries(contratos.map((c) => [c.id, { u: c.meta_urbana ? String(c.meta_urbana) : '', r: c.meta_rural ? String(c.meta_rural) : '' }])))
  const [salvando, setSalvando] = useState<string | null>(null)
  const [msg, setMsg] = useState('')

  async function salvar(c: Contract) {
    const v = valores[c.id]
    setSalvando(c.id)
    setMsg('')
    try {
      const num = (s: string) => (Number(s) > 0 ? Math.round(Number(s)) : null)
      onSalvo(await saveContract({ ...c, meta_urbana: num(v.u), meta_rural: num(v.r) }))
      setMsg(`Metas de ${c.nome} salvas.`)
    } catch (e) {
      setMsg(msgErro(e))
    } finally {
      setSalvando(null)
    }
  }

  return (
    <div className="dash-editor-metas">
      <table className="tabela">
        <thead><tr><th>Contrato</th><th className="num">Meta urbana / dia</th><th className="num">Meta rural / dia</th><th /></tr></thead>
        <tbody>
          {contratos.map((c) => (
            <tr key={c.id}>
              <td className="forte">{c.nome}</td>
              <td className="num"><input type="number" min={1} value={valores[c.id]?.u ?? ''} onChange={(e) => setValores({ ...valores, [c.id]: { ...valores[c.id], u: e.target.value } })} /></td>
              <td className="num"><input type="number" min={1} value={valores[c.id]?.r ?? ''} onChange={(e) => setValores({ ...valores, [c.id]: { ...valores[c.id], r: e.target.value } })} /></td>
              <td><button className="btn primario" disabled={salvando === c.id} onClick={() => salvar(c)}>{salvando === c.id ? 'Salvando…' : 'Salvar'}</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      {msg && <p className="nota">{msg}</p>}
    </div>
  )
}
