-- Clamp the stored inspection-history profile to the min/max of the official scores it is
-- built from (mirrors calculateProfile in src/features/restaurants/score.ts). The nightly
-- import recalculates every profile from the TypeScript implementation, so this only keeps
-- the SQL refresh path (duplicate-rule changes) consistent with it.

create or replace function public.refresh_canonical_restaurant_profile(p_canonical_facility_id text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_restaurant_id uuid;
  v_total_count integer;
  v_recent_scores numeric[];
  v_recent_count integer;
  v_weights numeric[] := array[0.5, 0.3, 0.15, 0.05]::numeric[];
  v_weight_total numeric := 0;
  v_weighted_total numeric := 0;
  v_weighted_history numeric;
  v_standard_deviation numeric;
  v_consistency_adjustment numeric;
  v_trend_adjustment numeric;
  v_profile_score integer;
  v_index integer;
begin
  select id into v_restaurant_id
  from public.restaurants
  where facility_id = p_canonical_facility_id;

  if v_restaurant_id is null then
    return;
  end if;

  if exists (
    select 1 from public.restaurant_duplicate_rules
    where duplicate_facility_id = p_canonical_facility_id
  ) then
    raise exception 'Cannot refresh profile for duplicate facility %', p_canonical_facility_id;
  end if;

  select count(*)::integer into v_total_count
  from public.inspections i
  join public.restaurant_canonical_members member
    on member.restaurant_id = i.restaurant_id
  where member.canonical_facility_id = p_canonical_facility_id;

  if v_total_count = 0 then
    delete from public.inspection_profiles where restaurant_id = v_restaurant_id;
    return;
  end if;

  select array_agg(recent.official_score order by recent.inspection_date desc, recent.id desc)
  into v_recent_scores
  from (
    select i.id, i.inspection_date, i.official_score
    from public.inspections i
    join public.restaurant_canonical_members member
      on member.restaurant_id = i.restaurant_id
    where member.canonical_facility_id = p_canonical_facility_id
    order by i.inspection_date desc, i.id desc
    limit 4
  ) recent;

  v_recent_count := array_length(v_recent_scores, 1);
  for v_index in 1..v_recent_count loop
    v_weight_total := v_weight_total + v_weights[v_index];
    v_weighted_total := v_weighted_total + v_recent_scores[v_index] * v_weights[v_index];
  end loop;
  v_weighted_history := v_weighted_total / v_weight_total;

  select coalesce(stddev_pop(score), 0)
  into v_standard_deviation
  from unnest(v_recent_scores) as scores(score);

  v_consistency_adjustment := -least(5::numeric, v_standard_deviation * 0.25);
  v_trend_adjustment := case
    when v_recent_count > 1 then greatest(
      -3::numeric,
      least(3::numeric, ((v_recent_scores[1] - v_recent_scores[v_recent_count]) / (v_recent_count - 1)) * 0.65)
    )
    else 0
  end;
  -- Keep the profile within the range of the official scores it summarizes, so a
  -- declining history can never read worse than every individual inspection.
  v_profile_score := round(greatest(
    (select min(score) from unnest(v_recent_scores) as scores(score)),
    least(
      (select max(score) from unnest(v_recent_scores) as scores(score)),
      v_weighted_history + v_consistency_adjustment + v_trend_adjustment
    )
  ))::integer;

  insert into public.inspection_profiles (
    restaurant_id,
    profile_score,
    confidence,
    weighted_history_score,
    consistency_adjustment,
    trend_adjustment,
    inspection_count,
    calculated_at,
    algorithm_version
  ) values (
    v_restaurant_id,
    v_profile_score,
    case
      when v_total_count <= 1 then 'Limited'
      when v_total_count = 2 then 'Moderate'
      when v_total_count <= 4 then 'Good'
      else 'High'
    end,
    v_weighted_history,
    v_consistency_adjustment,
    v_trend_adjustment,
    v_total_count,
    now(),
    'v1'
  )
  on conflict (restaurant_id) do update set
    profile_score = excluded.profile_score,
    confidence = excluded.confidence,
    weighted_history_score = excluded.weighted_history_score,
    consistency_adjustment = excluded.consistency_adjustment,
    trend_adjustment = excluded.trend_adjustment,
    inspection_count = excluded.inspection_count,
    calculated_at = excluded.calculated_at,
    algorithm_version = excluded.algorithm_version;
end;
$$;

revoke all on function public.refresh_canonical_restaurant_profile(text) from public, anon, authenticated;
grant execute on function public.refresh_canonical_restaurant_profile(text) to service_role;
