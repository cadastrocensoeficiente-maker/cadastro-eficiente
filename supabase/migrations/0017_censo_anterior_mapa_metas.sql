-- =====================================================================
-- CADASTRO EFICIENTE — 0017 CENSO ANTERIOR, MAPA, DESPACHO E METAS
--
-- Só ADICIONA: nenhum ponto, coluna ou regra existente é alterado.
--
-- 1) Contrato ganha:
--    * modo: 'zero' (cadastro do zero, como hoje) ou 'censo_anterior'
--    * censo_config: mapeamento coluna do censo antigo -> coluna do sistema
--      e regra de cores (coluna do censo antigo + cor por valor)
--    * meta_urbana / meta_rural: meta diária de pontos por cadastrador
--    * mapa_atualizado_em: muda sempre que o mapa muda (o app só baixa de novo
--      o censo, as camadas e os limites quando isso muda)
-- 2) censo_pontos: o censo anterior (somente referência). Cada linha guarda a
--    linha original da planilha e para quem foi despachada. Um ponto do censo
--    está "editado" quando existe um ponto novo (fora da lixeira) ligado a ele.
-- 3) mapa_camadas / mapa_camada_itens: base de transformadores e medidores.
-- 4) mapa_areas: limites desenhados pelo admin; cada limite pode ser de um
--    cadastrador, e os pontos do censo dentro dele são despachados para ele.
-- 5) points: POSICAO (URBANA/RURAL), ligação com o censo anterior (censo_id)
--    e o ID anterior (ref_anterior), que vira a coluna ID_ANTERIOR.
-- 6) Layout: ID · 1..N · POSICAO · LATITUDE · LONGITUDE · DATA · HORA ·
--    COLABORADOR · [ID_ANTERIOR, só no modo censo anterior] · LINK_FOTOS
-- 7) App: campo_salvar_pontos aceita "posicao" e "censo_id" (versões antigas
--    do app continuam funcionando: os campos são opcionais).
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1) CONTRATO
-- ---------------------------------------------------------------------
alter table public.contracts add column if not exists modo text not null default 'zero';
alter table public.contracts drop constraint if exists contracts_modo_check;
alter table public.contracts add constraint contracts_modo_check check (modo in ('zero', 'censo_anterior'));
alter table public.contracts add column if not exists censo_config jsonb not null default '{}'::jsonb;
alter table public.contracts drop constraint if exists contracts_censo_config_obj;
alter table public.contracts add constraint contracts_censo_config_obj check (jsonb_typeof(censo_config) = 'object');
alter table public.contracts add column if not exists meta_urbana integer;
alter table public.contracts add column if not exists meta_rural integer;
alter table public.contracts drop constraint if exists contracts_metas_check;
alter table public.contracts add constraint contracts_metas_check
  check ((meta_urbana is null or meta_urbana > 0) and (meta_rural is null or meta_rural > 0));
alter table public.contracts add column if not exists mapa_atualizado_em timestamptz not null default now();

create or replace function private.contracts_mapa_versao()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.censo_config is distinct from old.censo_config or new.modo is distinct from old.modo then
    new.mapa_atualizado_em := now();
  end if;
  return new;
end;
$$;

drop trigger if exists contracts_mapa_versao on public.contracts;
create trigger contracts_mapa_versao
  before update on public.contracts
  for each row execute function private.contracts_mapa_versao();

create or replace function private.exigir_admin_mapa()
returns void
language plpgsql security definer
set search_path = public
as $$
begin
  if not public.is_admin() then
    raise exception 'Somente administradores alteram o censo, o mapa e os despachos do contrato.' using errcode = 'insufficient_privilege';
  end if;
end;
$$;

create or replace function private.mapa_mudou(p_contract uuid)
returns void
language sql security definer
set search_path = public
as $$
  update public.contracts set mapa_atualizado_em = now() where id = p_contract;
$$;

-- ---------------------------------------------------------------------
-- 2) CENSO ANTERIOR
-- ---------------------------------------------------------------------
create table if not exists public.censo_pontos (
  id            uuid primary key default gen_random_uuid(),
  contract_id   uuid not null references public.contracts(id) on delete cascade,
  linha         integer not null,
  ref_id        text,
  dados         jsonb not null default '{}'::jsonb check (jsonb_typeof(dados) = 'object'),
  latitude      double precision,
  longitude     double precision,
  geom          extensions.geometry(Point, 4326),
  atribuido_a   uuid references auth.users(id) on delete set null,
  atribuido_em  timestamptz,
  created_by    uuid references auth.users(id) default auth.uid(),
  created_at    timestamptz not null default now(),
  constraint censo_pontos_lat check (latitude is null or latitude between -90 and 90),
  constraint censo_pontos_lon check (longitude is null or longitude between -180 and 180)
);
alter table public.censo_pontos enable row level security;
create index if not exists censo_pontos_contract_idx on public.censo_pontos (contract_id, linha);
create index if not exists censo_pontos_atrib_idx on public.censo_pontos (contract_id, atribuido_a);
create index if not exists censo_pontos_geom_idx on public.censo_pontos using gist (geom);

-- Admin / visualizador: tudo do contrato. Cadastrador: só o que foi despachado para ele.
drop policy if exists censo_pontos_select on public.censo_pontos;
create policy censo_pontos_select on public.censo_pontos
  for select to authenticated
  using (public.can_see_contract(contract_id)
         and (public.my_role() in ('admin', 'visualizador') or atribuido_a = (select auth.uid())));
revoke insert, update, delete on public.censo_pontos from anon, authenticated;

-- ---------------------------------------------------------------------
-- 3) CAMADAS (transformadores, medidores…)
-- ---------------------------------------------------------------------
create table if not exists public.mapa_camadas (
  id           uuid primary key default gen_random_uuid(),
  contract_id  uuid not null references public.contracts(id) on delete cascade,
  tipo         text not null check (tipo in ('transformador', 'medidor', 'outro')),
  nome         text not null,
  cor          text not null default '#f59e0b' check (cor ~ '^#[0-9a-fA-F]{6}$'),
  created_at   timestamptz not null default now()
);
create table if not exists public.mapa_camada_itens (
  id           uuid primary key default gen_random_uuid(),
  camada_id    uuid not null references public.mapa_camadas(id) on delete cascade,
  contract_id  uuid not null references public.contracts(id) on delete cascade,
  rotulo       text,
  latitude     double precision not null check (latitude between -90 and 90),
  longitude    double precision not null check (longitude between -180 and 180),
  dados        jsonb not null default '{}'::jsonb
);
alter table public.mapa_camadas enable row level security;
alter table public.mapa_camada_itens enable row level security;
create index if not exists mapa_camada_itens_camada_idx on public.mapa_camada_itens (camada_id);
create index if not exists mapa_camada_itens_contract_idx on public.mapa_camada_itens (contract_id);

drop policy if exists mapa_camadas_select on public.mapa_camadas;
create policy mapa_camadas_select on public.mapa_camadas
  for select to authenticated using (public.can_see_contract(contract_id));
drop policy if exists mapa_camada_itens_select on public.mapa_camada_itens;
create policy mapa_camada_itens_select on public.mapa_camada_itens
  for select to authenticated using (public.can_see_contract(contract_id));
revoke insert, update, delete on public.mapa_camadas, public.mapa_camada_itens from anon, authenticated;

-- ---------------------------------------------------------------------
-- 4) LIMITES (áreas de cada cadastrador)
-- ---------------------------------------------------------------------
create table if not exists public.mapa_areas (
  id           uuid primary key default gen_random_uuid(),
  contract_id  uuid not null references public.contracts(id) on delete cascade,
  nome         text not null,
  user_id      uuid references auth.users(id) on delete set null,
  cor          text not null default '#2563eb' check (cor ~ '^#[0-9a-fA-F]{6}$'),
  geojson      jsonb not null,
  geom         extensions.geometry(MultiPolygon, 4326) not null,
  created_by   uuid references auth.users(id) default auth.uid(),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
alter table public.mapa_areas enable row level security;
create index if not exists mapa_areas_contract_idx on public.mapa_areas (contract_id);
create index if not exists mapa_areas_geom_idx on public.mapa_areas using gist (geom);

drop policy if exists mapa_areas_select on public.mapa_areas;
create policy mapa_areas_select on public.mapa_areas
  for select to authenticated
  using (public.can_see_contract(contract_id)
         and (public.my_role() in ('admin', 'visualizador') or user_id = (select auth.uid())));
revoke insert, update, delete on public.mapa_areas from anon, authenticated;

-- ---------------------------------------------------------------------
-- 5) PONTOS: POSIÇÃO e ligação com o censo anterior
-- ---------------------------------------------------------------------
alter table public.points add column if not exists posicao text;
alter table public.points drop constraint if exists points_posicao_check;
alter table public.points add constraint points_posicao_check check (posicao is null or posicao in ('URBANA', 'RURAL'));
alter table public.points add column if not exists censo_id uuid references public.censo_pontos(id) on delete set null;
alter table public.points add column if not exists ref_anterior text;
create index if not exists points_censo_idx on public.points (censo_id) where censo_id is not null;

-- O painel pode definir a posição; censo_id e ref_anterior só pelo app (RPC).
grant insert (posicao) on public.points to authenticated;
grant update (posicao) on public.points to authenticated;

alter table public.contract_columns drop constraint if exists contract_columns_name_reserved_3;
alter table public.contract_columns add constraint contract_columns_name_reserved_3
  check (name not in ('POSICAO', 'ID_ANTERIOR'));

-- points_view: mesma definição da 0016 + POSICAO, ID_ANTERIOR e censo_id no fim.
create or replace view public.points_view
with (security_invoker = true)
as
select
  p.id,
  p.contract_id,
  p.seq,
  p.codigo                                                           as "ID",
  p.valores,
  p.tmx                                                              as "TMX",
  p.tmy                                                              as "TMY",
  '/contratos/' || p.contract_id || '/pontos/' || p.id || '/fotos'   as "LINK_FOTOS",
  (select count(*) from public.point_photos f where f.point_id = p.id)::int as total_fotos,
  p.latitude,
  p.longitude,
  p.precisao_m,
  p.capturado_em,
  p.origem_coord,
  p.created_by,
  p.created_at,
  p.updated_at,
  (p.codigo || ' ' || coalesce((select string_agg(v.value #>> '{}', ' ') from jsonb_each(p.valores) v(key, value)), '')
     || ' ' || coalesce(p.colaborador_nome, public.nome_colaborador(p.created_by), '')
     || ' ' || coalesce(p.ref_anterior, ''))                           as busca,
  round(p.latitude::numeric, 7)                                      as "LATITUDE",
  round(p.longitude::numeric, 7)                                     as "LONGITUDE",
  coalesce(p.cadastrado_em, p.capturado_em, p.created_at)            as cadastrado_em,
  to_char(coalesce(p.cadastrado_em, p.capturado_em, p.created_at) at time zone 'America/Fortaleza', 'DD/MM/YYYY') as "DATA_CADASTRO",
  to_char(coalesce(p.cadastrado_em, p.capturado_em, p.created_at) at time zone 'America/Fortaleza', 'HH24:MI')    as "HORA_CADASTRO",
  coalesce(p.colaborador_nome, public.nome_colaborador(p.created_by)) as "COLABORADOR",
  '/f/' || p.link_publico                                            as "LINK_PUBLICO",
  p.posicao                                                          as "POSICAO",
  p.ref_anterior                                                     as "ID_ANTERIOR",
  p.censo_id
from public.points p;

-- ---------------------------------------------------------------------
-- 6) LAYOUT OFICIAL
-- ---------------------------------------------------------------------
create or replace function public.contract_layout(p_contract uuid)
returns table(ordem integer, chave text, rotulo text, sistema boolean, sequencia integer, column_id uuid, tipo text, obrigatoria boolean, opcoes jsonb)
language sql stable
set search_path to 'public'
as $$
  with cfg as (
    select * from public.contract_columns where contract_id = p_contract
  ), n as (
    select count(*)::int as total,
           exists (select 1 from public.contracts c where c.id = p_contract and c.modo = 'censo_anterior') as censo
      from cfg
  ), fixas(k, ord) as (
    select * from (values ('POSICAO', 2), ('LATITUDE', 3), ('LONGITUDE', 4), ('DATA_CADASTRO', 5),
                          ('HORA_CADASTRO', 6), ('COLABORADOR', 7), ('ID_ANTERIOR', 8), ('LINK_FOTOS', 9)) v
  )
  select 1, 'ID', 'ID', true, null::int, null::uuid, 'sistema', true, '[]'::jsonb
  union all
  select 1 + c.position, c.name, c.label, false, c.position, c.id, c.type, c.required, c.options from cfg c
  union all
  select (row_number() over (order by f.ord))::int + 1 + n.total, f.k,
         case f.k when 'POSICAO' then 'POSIÇÃO' else f.k end,
         true, null, null, 'sistema', f.k = 'POSICAO', '[]'::jsonb
    from fixas f, n
   where f.k <> 'ID_ANTERIOR' or n.censo
  order by 1;
$$;

-- ---------------------------------------------------------------------
-- 7) ADMIN: importar censo anterior
--   Item: { "ref_id"?, "dados": {coluna: valor}, "latitude"?, "longitude"?, "tmx"?, "tmy"? }
--   p_substituir = true na primeira parte: apaga o censo anterior já carregado.
--   Pontos do censo que já viraram ponto novo continuam ligados ao ponto novo
--   (o ponto novo guarda o ID anterior em ref_anterior).
-- ---------------------------------------------------------------------
create or replace function public.admin_censo_importar(p_contract uuid, p_linhas jsonb, p_substituir boolean default false)
returns table (inseridos integer, sem_coordenada integer)
language plpgsql security definer
set search_path = public, extensions
as $$
declare
  v_epsg  integer;
  v_item  jsonb;
  v_lat   double precision;
  v_lon   double precision;
  v_geo   record;
  v_ins   integer := 0;
  v_sem   integer := 0;
  v_linha integer;
begin
  perform private.exigir_admin_mapa();
  if jsonb_typeof(p_linhas) is distinct from 'array' or jsonb_array_length(p_linhas) > 5000 then
    raise exception 'Envie de 1 a 5000 linhas por parte.' using errcode = 'check_violation';
  end if;
  select epsg into v_epsg from public.contracts where id = p_contract and excluido_em is null for update;
  if v_epsg is null then
    raise exception 'Contrato não encontrado.' using errcode = 'no_data_found';
  end if;
  if p_substituir then
    delete from public.censo_pontos where contract_id = p_contract;
  end if;
  select coalesce(max(linha), 0) into v_linha from public.censo_pontos where contract_id = p_contract;
  for v_item in select value from jsonb_array_elements(p_linhas) loop
    v_lat := null; v_lon := null;
    begin
      v_lat := nullif(replace(v_item->>'latitude', ',', '.'), '')::double precision;
      v_lon := nullif(replace(v_item->>'longitude', ',', '.'), '')::double precision;
    exception when others then
      v_lat := null; v_lon := null;
    end;
    if (v_lat is null or v_lon is null)
       and nullif(v_item->>'tmx', '') is not null and nullif(v_item->>'tmy', '') is not null then
      begin
        select * into v_geo from public.coord_from_projected(
          replace(v_item->>'tmx', ',', '.')::double precision,
          replace(v_item->>'tmy', ',', '.')::double precision, v_epsg);
        v_lat := v_geo.latitude;
        v_lon := v_geo.longitude;
      exception when others then
        v_lat := null; v_lon := null;
      end;
    end if;
    if v_lat is null or v_lon is null or v_lat not between -90 and 90 or v_lon not between -180 and 180 then
      v_lat := null; v_lon := null;
      v_sem := v_sem + 1;
    end if;
    v_linha := v_linha + 1;
    insert into public.censo_pontos (contract_id, linha, ref_id, dados, latitude, longitude, geom)
    values (p_contract, v_linha, nullif(btrim(v_item->>'ref_id'), ''),
            case when jsonb_typeof(v_item->'dados') = 'object' then v_item->'dados' else '{}'::jsonb end,
            v_lat, v_lon,
            case when v_lat is not null then st_setsrid(st_makepoint(v_lon, v_lat), 4326) end);
    v_ins := v_ins + 1;
  end loop;
  perform private.mapa_mudou(p_contract);
  return query select v_ins, v_sem;
end;
$$;

-- Resumo do censo para o painel
create or replace function public.admin_censo_resumo(p_contract uuid)
returns table (total bigint, editados bigint, despachados bigint, sem_coordenada bigint, colunas text[])
language sql stable security definer
set search_path = public
as $$
  select count(*),
         count(*) filter (where exists (select 1 from public.points p where p.censo_id = c.id and p.excluido_em is null)),
         count(*) filter (where c.atribuido_a is not null),
         count(*) filter (where c.latitude is null),
         coalesce((select array_agg(k order by k) from (
            select distinct jsonb_object_keys(x.dados) k from (select dados from public.censo_pontos where contract_id = p_contract limit 200) x) t), '{}')
    from public.censo_pontos c
   where c.contract_id = p_contract and public.is_admin();
$$;

-- Valores distintos de uma coluna do censo (para o questionário de cores)
create or replace function public.admin_censo_valores(p_contract uuid, p_coluna text)
returns table (valor text, qtd bigint)
language sql stable security definer
set search_path = public
as $$
  select coalesce(nullif(btrim(dados->>p_coluna), ''), '(vazio)'), count(*)
    from public.censo_pontos
   where contract_id = p_contract and public.is_admin()
   group by 1
   order by 2 desc
   limit 60;
$$;

-- Pontos do censo para o mapa do painel (compacto; os dados completos são lidos ao clicar).
create or replace function public.admin_mapa_censo(p_contract uuid)
returns table (id uuid, ref_id text, latitude double precision, longitude double precision,
               valor_cor text, atribuido_a uuid, editado boolean)
language sql stable security definer
set search_path = public
as $$
  select c.id, c.ref_id, c.latitude, c.longitude,
         coalesce(nullif(btrim(c.dados->>(k.censo_config->>'cor_coluna')), ''), '(vazio)'),
         c.atribuido_a,
         exists (select 1 from public.points p where p.censo_id = c.id and p.excluido_em is null)
    from public.censo_pontos c
    join public.contracts k on k.id = c.contract_id
   where c.contract_id = p_contract and c.latitude is not null
     and public.my_role() in ('admin', 'visualizador') and public.can_see_contract(p_contract)
   order by c.linha;
$$;

-- Pontos novos (cadastrados) para os mapas do painel e do dashboard.
create or replace function public.mapa_pontos_cadastrados(p_contract uuid, p_de date default null, p_ate date default null)
returns table (id uuid, codigo text, latitude double precision, longitude double precision, created_by uuid,
               colaborador text, posicao text, do_censo boolean, dia date)
language sql stable security invoker
set search_path = public
as $$
  select p.id, p.codigo, p.latitude, p.longitude, p.created_by,
         coalesce(p.colaborador_nome, public.nome_colaborador(p.created_by)),
         p.posicao, p.censo_id is not null,
         (coalesce(p.cadastrado_em, p.capturado_em, p.created_at) at time zone 'America/Fortaleza')::date
    from public.points p
   where (p_contract is null or p.contract_id = p_contract)
     and p.latitude is not null and p.excluido_em is null
     and public.can_see_contract(p.contract_id)
     and (p_de is null or (coalesce(p.cadastrado_em, p.capturado_em, p.created_at) at time zone 'America/Fortaleza')::date >= p_de)
     and (p_ate is null or (coalesce(p.cadastrado_em, p.capturado_em, p.created_at) at time zone 'America/Fortaleza')::date <= p_ate)
   order by p.seq;
$$;

-- ---------------------------------------------------------------------
-- 8) ADMIN: camadas
-- ---------------------------------------------------------------------
-- Item: { "rotulo"?, "latitude"?, "longitude"?, "tmx"?, "tmy"?, "dados"? }
create or replace function public.admin_camada_importar(p_contract uuid, p_camada uuid, p_tipo text, p_nome text, p_cor text, p_itens jsonb)
returns uuid
language plpgsql security definer
set search_path = public, extensions
as $$
declare
  v_epsg  integer;
  v_id    uuid := p_camada;
  v_item  jsonb;
  v_lat   double precision;
  v_lon   double precision;
  v_geo   record;
begin
  perform private.exigir_admin_mapa();
  select epsg into v_epsg from public.contracts where id = p_contract and excluido_em is null;
  if v_epsg is null then
    raise exception 'Contrato não encontrado.' using errcode = 'no_data_found';
  end if;
  if jsonb_typeof(p_itens) is distinct from 'array' or jsonb_array_length(p_itens) > 5000 then
    raise exception 'Envie de 1 a 5000 itens por parte.' using errcode = 'check_violation';
  end if;
  if v_id is null then
    insert into public.mapa_camadas (contract_id, tipo, nome, cor)
    values (p_contract, coalesce(p_tipo, 'outro'), coalesce(nullif(btrim(p_nome), ''), 'Camada'), coalesce(p_cor, '#f59e0b'))
    returning id into v_id;
  elsif not exists (select 1 from public.mapa_camadas where id = v_id and contract_id = p_contract) then
    raise exception 'Camada não encontrada.' using errcode = 'no_data_found';
  end if;
  for v_item in select value from jsonb_array_elements(p_itens) loop
    v_lat := null; v_lon := null;
    begin
      v_lat := nullif(replace(v_item->>'latitude', ',', '.'), '')::double precision;
      v_lon := nullif(replace(v_item->>'longitude', ',', '.'), '')::double precision;
      if (v_lat is null or v_lon is null) and nullif(v_item->>'tmx', '') is not null and nullif(v_item->>'tmy', '') is not null then
        select * into v_geo from public.coord_from_projected(
          replace(v_item->>'tmx', ',', '.')::double precision, replace(v_item->>'tmy', ',', '.')::double precision, v_epsg);
        v_lat := v_geo.latitude; v_lon := v_geo.longitude;
      end if;
    exception when others then
      v_lat := null; v_lon := null;
    end;
    continue when v_lat is null or v_lon is null or v_lat not between -90 and 90 or v_lon not between -180 and 180;
    insert into public.mapa_camada_itens (camada_id, contract_id, rotulo, latitude, longitude, dados)
    values (v_id, p_contract, nullif(btrim(v_item->>'rotulo'), ''), v_lat, v_lon,
            case when jsonb_typeof(v_item->'dados') = 'object' then v_item->'dados' else '{}'::jsonb end);
  end loop;
  perform private.mapa_mudou(p_contract);
  return v_id;
end;
$$;

create or replace function public.admin_camada_atualizar(p_camada uuid, p_nome text, p_cor text)
returns void
language plpgsql security definer
set search_path = public
as $$
declare v_contract uuid;
begin
  perform private.exigir_admin_mapa();
  update public.mapa_camadas
     set nome = coalesce(nullif(btrim(p_nome), ''), nome), cor = coalesce(p_cor, cor)
   where id = p_camada
   returning contract_id into v_contract;
  if v_contract is null then
    raise exception 'Camada não encontrada.' using errcode = 'no_data_found';
  end if;
  perform private.mapa_mudou(v_contract);
end;
$$;

create or replace function public.admin_camada_excluir(p_camada uuid)
returns void
language plpgsql security definer
set search_path = public
as $$
declare v_contract uuid;
begin
  perform private.exigir_admin_mapa();
  delete from public.mapa_camadas where id = p_camada returning contract_id into v_contract;
  if v_contract is not null then
    perform private.mapa_mudou(v_contract);
  end if;
end;
$$;

-- Itens das camadas do contrato (painel e app). No app, se o cadastrador tem
-- limites, vêm só os itens perto deles (~1 km) para não pesar no celular.
create or replace function public.mapa_camada_itens_do_contrato(p_contract uuid)
returns table (camada_id uuid, rotulo text, latitude double precision, longitude double precision, dados jsonb)
language sql stable security definer
set search_path = public, extensions
as $$
  with minhas as (
    select st_union(a.geom) g from public.mapa_areas a
     where a.contract_id = p_contract and a.user_id = auth.uid()
       and public.my_role() not in ('admin', 'visualizador')
  )
  select i.camada_id, i.rotulo, i.latitude, i.longitude, i.dados
    from public.mapa_camada_itens i, minhas m
   where i.contract_id = p_contract
     and public.can_see_contract(p_contract)
     and (m.g is null or st_dwithin(m.g, st_setsrid(st_makepoint(i.longitude, i.latitude), 4326), 0.01))
   order by i.camada_id, i.id;
$$;

-- ---------------------------------------------------------------------
-- 9) ADMIN: limites e despacho
--   Salvar um limite com cadastrador e p_despachar = true despacha para ele
--   todos os pontos do censo dentro do polígono (que ainda não foram editados).
-- ---------------------------------------------------------------------
create or replace function private.geom_de_geojson(p_geojson jsonb)
returns extensions.geometry
language plpgsql immutable
set search_path = public, extensions
as $$
declare g geometry;
begin
  g := st_setsrid(st_geomfromgeojson(coalesce(p_geojson->'geometry', p_geojson)::text), 4326);
  g := st_collectionextract(st_makevalid(g), 3);
  if g is null or st_isempty(g) then
    raise exception 'Desenhe um polígono válido.' using errcode = 'check_violation';
  end if;
  return st_multi(g);
end;
$$;

create or replace function public.admin_area_salvar(
  p_contract  uuid,
  p_area      uuid,
  p_nome      text,
  p_user      uuid,
  p_cor       text,
  p_geojson   jsonb,
  p_despachar boolean default true
)
returns table (area_id uuid, despachados integer)
language plpgsql security definer
set search_path = public, extensions
as $$
declare
  v_id  uuid := p_area;
  v_g   geometry;
  v_n   integer := 0;
begin
  perform private.exigir_admin_mapa();
  if not exists (select 1 from public.contracts where id = p_contract and excluido_em is null) then
    raise exception 'Contrato não encontrado.' using errcode = 'no_data_found';
  end if;
  if p_user is not null and not exists (
      select 1 from public.contract_members m where m.contract_id = p_contract and m.user_id = p_user and m.ativo) then
    raise exception 'Este colaborador não está na equipe do contrato. Inclua-o na aba Equipe.' using errcode = 'check_violation';
  end if;
  v_g := private.geom_de_geojson(p_geojson);
  if v_id is null then
    insert into public.mapa_areas (contract_id, nome, user_id, cor, geojson, geom)
    values (p_contract, coalesce(nullif(btrim(p_nome), ''), 'Área'), p_user, coalesce(p_cor, '#2563eb'), p_geojson, v_g)
    returning id into v_id;
  else
    update public.mapa_areas
       set nome = coalesce(nullif(btrim(p_nome), ''), nome), user_id = p_user, cor = coalesce(p_cor, cor),
           geojson = p_geojson, geom = v_g, updated_at = now()
     where id = v_id and contract_id = p_contract;
    if not found then
      raise exception 'Limite não encontrado.' using errcode = 'no_data_found';
    end if;
  end if;
  if p_despachar and p_user is not null then
    update public.censo_pontos c
       set atribuido_a = p_user, atribuido_em = now()
     where c.contract_id = p_contract
       and c.geom is not null
       and st_intersects(v_g, c.geom)
       and c.atribuido_a is distinct from p_user
       and not exists (select 1 from public.points p where p.censo_id = c.id and p.excluido_em is null);
    get diagnostics v_n = row_count;
  end if;
  perform private.mapa_mudou(p_contract);
  return query select v_id, v_n;
end;
$$;

-- Excluir limite; p_recolher = true tira do cadastrador os pontos ainda não editados dentro dele.
create or replace function public.admin_area_excluir(p_area uuid, p_recolher boolean default false)
returns integer
language plpgsql security definer
set search_path = public, extensions
as $$
declare
  v_a public.mapa_areas;
  v_n integer := 0;
begin
  perform private.exigir_admin_mapa();
  select * into v_a from public.mapa_areas where id = p_area;
  if v_a.id is null then
    raise exception 'Limite não encontrado.' using errcode = 'no_data_found';
  end if;
  if p_recolher and v_a.user_id is not null then
    update public.censo_pontos c
       set atribuido_a = null, atribuido_em = now()
     where c.contract_id = v_a.contract_id and c.atribuido_a = v_a.user_id
       and c.geom is not null and st_intersects(v_a.geom, c.geom)
       and not exists (select 1 from public.points p where p.censo_id = c.id and p.excluido_em is null);
    get diagnostics v_n = row_count;
  end if;
  delete from public.mapa_areas where id = p_area;
  perform private.mapa_mudou(v_a.contract_id);
  return v_n;
end;
$$;

create or replace function public.admin_areas(p_contract uuid)
returns table (id uuid, nome text, user_id uuid, colaborador text, cor text, geojson jsonb,
               pontos bigint, editados bigint)
language sql stable security definer
set search_path = public, extensions
as $$
  select a.id, a.nome, a.user_id, public.nome_colaborador(a.user_id), a.cor, a.geojson,
         (select count(*) from public.censo_pontos c where c.contract_id = a.contract_id and c.geom is not null and st_intersects(a.geom, c.geom)),
         (select count(*) from public.censo_pontos c where c.contract_id = a.contract_id and c.geom is not null and st_intersects(a.geom, c.geom)
             and exists (select 1 from public.points p where p.censo_id = c.id and p.excluido_em is null))
    from public.mapa_areas a
   where a.contract_id = p_contract and public.my_role() in ('admin', 'visualizador') and public.can_see_contract(p_contract)
   order by a.created_at;
$$;

-- ---------------------------------------------------------------------
-- 10) APP DE CAMPO
-- ---------------------------------------------------------------------
drop function if exists public.campo_meus_contratos();
create function public.campo_meus_contratos()
returns table (id uuid, nome text, municipio text, uf text, epsg integer, proj4 text, id_digitos integer,
               modo text, censo_config jsonb, meta_urbana integer, meta_rural integer, mapa_versao timestamptz)
language sql stable security definer
set search_path = public, extensions
as $$
  select c.id, c.nome, c.municipio, c.uf, c.epsg, s.proj4text::text, c.id_digitos,
         c.modo, c.censo_config, c.meta_urbana, c.meta_rural, c.mapa_atualizado_em
    from public.contracts c
    join extensions.spatial_ref_sys s on s.srid = c.epsg
   where c.ativo
     and c.excluido_em is null
     and public.my_role() in ('admin', 'cadastrador')
     and public.can_see_contract(c.id)
   order by c.nome;
$$;

-- Pontos do censo despachados para quem está logado.
create or replace function public.campo_meu_censo(p_contract uuid)
returns table (id uuid, ref_id text, dados jsonb, latitude double precision, longitude double precision, editado boolean)
language sql stable security definer
set search_path = public
as $$
  select c.id, c.ref_id, c.dados, c.latitude, c.longitude,
         exists (select 1 from public.points p where p.censo_id = c.id and p.excluido_em is null)
    from public.censo_pontos c
   where c.contract_id = p_contract
     and c.atribuido_a = auth.uid()
     and public.can_see_contract(p_contract)
   order by c.linha;
$$;

create or replace function public.campo_minhas_areas(p_contract uuid)
returns table (id uuid, nome text, cor text, geojson jsonb)
language sql stable security definer
set search_path = public
as $$
  select a.id, a.nome, a.cor, a.geojson
    from public.mapa_areas a
   where a.contract_id = p_contract and a.user_id = auth.uid() and public.can_see_contract(p_contract)
   order by a.created_at;
$$;

create or replace function public.campo_camadas(p_contract uuid)
returns table (id uuid, tipo text, nome text, cor text)
language sql stable security definer
set search_path = public
as $$
  select id, tipo, nome, cor from public.mapa_camadas
   where contract_id = p_contract and public.can_see_contract(p_contract)
   order by created_at;
$$;

-- Salvar ponto (versão com POSIÇÃO e censo anterior). Mesmas regras da v1.
create or replace function public.campo_salvar_ponto_v2(
  p_contract     uuid,
  p_client_uuid  uuid,
  p_latitude     double precision,
  p_longitude    double precision,
  p_precisao_m   numeric,
  p_capturado_em timestamptz,
  p_valores      jsonb,
  p_posicao      text,
  p_censo        uuid
)
returns table (id uuid, codigo text, tmx numeric, tmy numeric, ja_existia boolean)
language plpgsql security definer
set search_path = public
as $$
declare
  v_row   public.points;
  v_pos   text := nullif(upper(btrim(coalesce(p_posicao, ''))), '');
  v_ref   text;
begin
  if public.my_role() not in ('admin', 'cadastrador') then
    raise exception 'Seu perfil não pode cadastrar pontos.' using errcode = 'insufficient_privilege';
  end if;
  if not public.can_see_contract(p_contract) then
    raise exception 'Você não está atribuído a este contrato.' using errcode = 'insufficient_privilege';
  end if;
  if p_client_uuid is null then
    raise exception 'client_uuid obrigatório.' using errcode = 'check_violation';
  end if;
  if v_pos is not null and v_pos not in ('URBANA', 'RURAL') then
    raise exception 'POSIÇÃO inválida (use URBANA ou RURAL).' using errcode = 'check_violation';
  end if;

  select * into v_row from public.points p where p.client_uuid = p_client_uuid;
  if found then
    if v_row.contract_id <> p_contract then
      raise exception 'Identificador do envio já usado em outro contrato.' using errcode = 'unique_violation';
    end if;
    return query select v_row.id, v_row.codigo, v_row.tmx, v_row.tmy, true;
    return;
  end if;

  if p_censo is not null then
    select c.ref_id into v_ref from public.censo_pontos c where c.id = p_censo and c.contract_id = p_contract;
    if not found then
      -- censo substituído pelo admin depois do despacho: salva como ponto novo, sem perder nada
      p_censo := null;
    end if;
  end if;

  insert into public.points (contract_id, client_uuid, latitude, longitude, precisao_m, capturado_em, valores,
                             origem_coord, posicao, censo_id, ref_anterior)
  values (p_contract, p_client_uuid, p_latitude, p_longitude, p_precisao_m, p_capturado_em, coalesce(p_valores, '{}'::jsonb),
          'gps', v_pos, p_censo, v_ref)
  returning * into v_row;

  return query select v_row.id, v_row.codigo, v_row.tmx, v_row.tmy, false;
end;
$$;

-- Envio em lote: agora repassa "posicao" e "censo_id" (opcionais).
create or replace function public.campo_salvar_pontos(p_pontos jsonb)
returns table (client_uuid uuid, id uuid, codigo text, erro text)
language plpgsql security definer
set search_path = public
as $$
declare
  e jsonb;
  r record;
begin
  if jsonb_typeof(p_pontos) is distinct from 'array' or jsonb_array_length(p_pontos) > 200 then
    raise exception 'Lote inválido (máximo 200 pontos).' using errcode = 'check_violation';
  end if;
  for e in select x from jsonb_array_elements(p_pontos) as t(x) loop
    client_uuid := (e->>'client_uuid')::uuid;
    id := null; codigo := null; erro := null;
    perform set_config('campo.cadastrado_em', coalesce(e->>'cadastrado_em', ''), true);
    begin
      select s.id, s.codigo into r
        from public.campo_salvar_ponto_v2(
          (e->>'contract')::uuid,
          (e->>'client_uuid')::uuid,
          (e->>'latitude')::double precision,
          (e->>'longitude')::double precision,
          (e->>'precisao_m')::numeric,
          (e->>'capturado_em')::timestamptz,
          coalesce(e->'valores', '{}'::jsonb),
          e->>'posicao',
          nullif(e->>'censo_id', '')::uuid
        ) s;
      id := r.id;
      codigo := r.codigo;
    exception when others then
      erro := sqlerrm;
    end;
    return next;
  end loop;
  perform set_config('campo.cadastrado_em', '', true);
end;
$$;

-- Produção do cadastrador no app: total e hoje, separando urbana/rural.
create or replace function public.campo_minha_producao_v2(p_contract uuid)
returns table (hoje bigint, total bigint, hoje_urbana bigint, hoje_rural bigint)
language sql stable security definer
set search_path = public
as $$
  with b as (
    select posicao, (coalesce(cadastrado_em, capturado_em, created_at) at time zone 'America/Fortaleza')::date = (now() at time zone 'America/Fortaleza')::date as hoje
      from public.points
     where contract_id = p_contract and created_by = auth.uid() and excluido_em is null
  )
  select count(*) filter (where hoje), count(*),
         count(*) filter (where hoje and coalesce(posicao, 'URBANA') = 'URBANA'),
         count(*) filter (where hoje and posicao = 'RURAL')
    from b;
$$;

-- ---------------------------------------------------------------------
-- 11) DASHBOARD: produção com POSIÇÃO e tipo (novo × censo anterior)
-- ---------------------------------------------------------------------
create or replace function public.dashboard_producao_v2()
returns table (
  contract_id uuid,
  dia date,
  colaborador_id uuid,
  colaborador text,
  origem text,
  posicao text,
  do_censo boolean,
  pontos integer,
  com_foto integer,
  fotos integer,
  primeiro timestamptz,
  ultimo timestamptz
)
language sql stable
security invoker
set search_path = public
as $$
  with base as (
    select p.id, p.contract_id,
           coalesce(p.cadastrado_em, p.capturado_em, p.created_at) as quando,
           p.created_by,
           coalesce(p.colaborador_nome, public.nome_colaborador(p.created_by), '(sem nome)') as colaborador,
           p.origem_coord::text as origem,
           p.posicao,
           p.censo_id is not null as do_censo
      from public.points p
      join public.contracts c on c.id = p.contract_id
     where p.excluido_em is null and c.excluido_em is null
       and public.can_see_contract(p.contract_id)
  ), fotos as (
    select f.point_id, count(*)::int as n
      from public.point_photos f join base b on b.id = f.point_id
     group by f.point_id
  )
  select b.contract_id, (b.quando at time zone 'America/Fortaleza')::date, b.created_by, b.colaborador, b.origem,
         b.posicao, b.do_censo,
         count(*)::int, count(f.point_id)::int, coalesce(sum(f.n), 0)::int, min(b.quando), max(b.quando)
    from base b left join fotos f on f.point_id = b.id
   group by 1, 2, 3, 4, 5, 6, 7
   order by 2, 1, 4;
$$;

-- ---------------------------------------------------------------------
-- PERMISSÕES
-- ---------------------------------------------------------------------
revoke execute on function private.contracts_mapa_versao() from public, anon, authenticated;
revoke execute on function private.mapa_mudou(uuid) from public, anon, authenticated;
revoke execute on function private.exigir_admin_mapa() from public, anon, authenticated;
revoke execute on function private.geom_de_geojson(jsonb) from public, anon, authenticated;

do $$
declare f text;
begin
  foreach f in array array[
    'public.admin_censo_importar(uuid, jsonb, boolean)',
    'public.admin_censo_resumo(uuid)',
    'public.admin_censo_valores(uuid, text)',
    'public.admin_mapa_censo(uuid)',
    'public.mapa_pontos_cadastrados(uuid, date, date)',
    'public.admin_camada_importar(uuid, uuid, text, text, text, jsonb)',
    'public.admin_camada_atualizar(uuid, text, text)',
    'public.admin_camada_excluir(uuid)',
    'public.mapa_camada_itens_do_contrato(uuid)',
    'public.admin_area_salvar(uuid, uuid, text, uuid, text, jsonb, boolean)',
    'public.admin_area_excluir(uuid, boolean)',
    'public.admin_areas(uuid)',
    'public.campo_meus_contratos()',
    'public.campo_meu_censo(uuid)',
    'public.campo_minhas_areas(uuid)',
    'public.campo_camadas(uuid)',
    'public.campo_salvar_ponto_v2(uuid, uuid, double precision, double precision, numeric, timestamptz, jsonb, text, uuid)',
    'public.campo_salvar_pontos(jsonb)',
    'public.campo_minha_producao_v2(uuid)',
    'public.dashboard_producao_v2()'
  ] loop
    execute format('revoke execute on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end;
$$;

grant select on public.censo_pontos, public.mapa_camadas, public.mapa_camada_itens, public.mapa_areas to authenticated;
