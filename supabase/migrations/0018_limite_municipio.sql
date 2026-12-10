-- =====================================================================
-- CADASTRO EFICIENTE — 0018 LIMITE GERAL DO CONTRATO (MUNICÍPIO IBGE)
--
-- Só ADICIONA. Cada contrato pode ter um limite geral:
--   * municipio_ibge: código IBGE de 7 dígitos do município do contrato
--   * contrato_limites: polígono do limite (malha municipal do IBGE, a mais
--     recente, ou desenhado à mão pelo admin) e de onde veio
--     (ex.: "IBGE — Malha Municipal 2025")
-- O painel baixa a malha direto do serviço oficial do IBGE e grava aqui.
-- O app recebe uma versão simplificada (~10 m) junto com o mapa.
-- =====================================================================

alter table public.contracts add column if not exists municipio_ibge text;
alter table public.contracts drop constraint if exists contracts_municipio_ibge_check;
alter table public.contracts add constraint contracts_municipio_ibge_check
  check (municipio_ibge is null or municipio_ibge ~ '^[0-9]{7}$');
-- O polígono fica numa tabela à parte, para a lista de contratos continuar leve.
create table if not exists public.contrato_limites (
  contract_id    uuid primary key references public.contracts(id) on delete cascade,
  geojson        jsonb not null,
  geom           extensions.geometry(MultiPolygon, 4326) not null,
  fonte          text,
  atualizado_em  timestamptz not null default now(),
  atualizado_por uuid references auth.users(id) default auth.uid()
);
alter table public.contrato_limites enable row level security;
create index if not exists contrato_limites_geom_idx on public.contrato_limites using gist (geom);
drop policy if exists contrato_limites_select on public.contrato_limites;
create policy contrato_limites_select on public.contrato_limites
  for select to authenticated using (public.can_see_contract(contract_id));
revoke insert, update, delete on public.contrato_limites from anon, authenticated;
grant select on public.contrato_limites to authenticated;

-- Grava (ou remove, com p_geojson nulo) o limite geral do contrato.
create or replace function public.admin_contrato_limite(p_contract uuid, p_geojson jsonb, p_fonte text, p_municipio_ibge text default null)
returns table (area_km2 numeric, fonte text)
language plpgsql security definer
set search_path = public, extensions
as $$
declare
  v_g geometry;
begin
  perform private.exigir_admin_mapa();
  if not exists (select 1 from public.contracts where id = p_contract and excluido_em is null) then
    raise exception 'Contrato não encontrado.' using errcode = 'no_data_found';
  end if;
  if p_geojson is null then
    delete from public.contrato_limites where contract_id = p_contract;
    perform private.mapa_mudou(p_contract);
    return query select null::numeric, null::text;
    return;
  end if;
  -- aceita Feature, FeatureCollection (une as feições) ou geometria
  if p_geojson->>'type' = 'FeatureCollection' then
    select st_union(private.geom_de_geojson(f)) into v_g from jsonb_array_elements(p_geojson->'features') f;
    v_g := st_multi(st_collectionextract(st_makevalid(v_g), 3));
  else
    v_g := private.geom_de_geojson(p_geojson);
  end if;
  if v_g is null or st_isempty(v_g) then
    raise exception 'O limite recebido não tem polígono válido.' using errcode = 'check_violation';
  end if;
  insert into public.contrato_limites (contract_id, geojson, geom, fonte, atualizado_em, atualizado_por)
  values (p_contract, st_asgeojson(v_g, 7)::jsonb, v_g, nullif(btrim(p_fonte), ''), now(), auth.uid())
  on conflict (contract_id) do update
     set geojson = excluded.geojson, geom = excluded.geom, fonte = excluded.fonte,
         atualizado_em = now(), atualizado_por = auth.uid();
  if nullif(btrim(p_municipio_ibge), '') is not null then
    update public.contracts set municipio_ibge = btrim(p_municipio_ibge) where id = p_contract;
  end if;
  perform private.mapa_mudou(p_contract);
  return query select round((st_area(v_g::geography) / 1e6)::numeric, 2), nullif(btrim(p_fonte), '');
end;
$$;

-- Limite para o painel (completo) — contrato visível para quem consulta.
create or replace function public.contrato_limite(p_contract uuid)
returns table (geojson jsonb, fonte text, atualizado_em timestamptz, area_km2 numeric)
language sql stable security definer
set search_path = public, extensions
as $$
  select l.geojson, l.fonte, l.atualizado_em, round((st_area(l.geom::geography) / 1e6)::numeric, 2)
    from public.contrato_limites l
   where l.contract_id = p_contract and public.can_see_contract(p_contract);
$$;

-- Limite para o app: simplificado (~10 m) para pesar pouco no celular.
create or replace function public.campo_limite_contrato(p_contract uuid)
returns table (geojson jsonb, fonte text)
language sql stable security definer
set search_path = public, extensions
as $$
  select st_asgeojson(st_simplifypreservetopology(l.geom, 0.0001), 6)::jsonb, l.fonte
    from public.contrato_limites l
   where l.contract_id = p_contract and public.can_see_contract(p_contract);
$$;

revoke execute on function public.admin_contrato_limite(uuid, jsonb, text, text) from public, anon;
revoke execute on function public.contrato_limite(uuid) from public, anon;
revoke execute on function public.campo_limite_contrato(uuid) from public, anon;
grant execute on function public.admin_contrato_limite(uuid, jsonb, text, text) to authenticated;
grant execute on function public.contrato_limite(uuid) to authenticated;
grant execute on function public.campo_limite_contrato(uuid) to authenticated;
