-- Step 29: atomic checkout basket creation, 15-minute table deposit holds (preventing concurrent double-spend),
-- single-transaction fulfilment (is_staff_test + customer account link + saved address), and lazy self-cleaning
-- of abandoned baskets (>24h) and old print_jobs (>30d).

-- 1. Deposit hold tracking on bookings (so two diners at the same table cannot claim the same deposit at once).
alter table public.bookings
  add column if not exists deposit_hold_basket_id uuid references public.baskets(id) on delete set null,
  add column if not exists deposit_hold_until timestamptz,
  add column if not exists deposit_hold_coupon_id text;

create index if not exists bookings_deposit_hold_basket_idx
  on public.bookings (deposit_hold_basket_id)
  where deposit_hold_basket_id is not null;

-- 2. Atomic basket creation + lazy cleanup of abandoned baskets (>24h).
create or replace function public.create_checkout_basket(
  p_shop_id uuid,
  p_device_token text,
  p_order_type public.order_type,
  p_dining_table_id uuid default null,
  p_delivery jsonb default null,
  p_lines jsonb default '[]'::jsonb
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_basket_id uuid;
  v_line jsonb;
  v_item_id uuid;
  v_line_id uuid;
  v_opt jsonb;
begin
  -- Self-cleaning: remove abandoned baskets older than 24 hours.
  delete from public.baskets
  where shop_id = p_shop_id
    and updated_at < now() - interval '24 hours';

  insert into public.baskets (
    shop_id,
    device_token,
    order_type,
    dining_table_id,
    delivery_address,
    delivery_postcode,
    delivery_latitude,
    delivery_longitude,
    delivery_distance_miles,
    delivery_fee_pence,
    delivery_note
  )
  values (
    p_shop_id,
    p_device_token,
    p_order_type,
    p_dining_table_id,
    p_delivery ->> 'label',
    p_delivery ->> 'postcode',
    (p_delivery ->> 'latitude')::numeric,
    (p_delivery ->> 'longitude')::numeric,
    (p_delivery ->> 'miles')::numeric,
    (p_delivery ->> 'feePence')::integer,
    nullif(p_delivery ->> 'note', '')
  )
  returning id into v_basket_id;

  for v_line in select * from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb))
  loop
    select i.id into v_item_id
    from public.items i
    where i.shop_id = p_shop_id and i.code = v_line ->> 'itemCode';

    if v_item_id is null then
      raise exception 'unknown item %', v_line ->> 'itemCode';
    end if;

    insert into public.basket_lines (basket_id, item_id, quantity)
    values (v_basket_id, v_item_id, (v_line ->> 'quantity')::integer)
    returning id into v_line_id;

    for v_opt in select * from jsonb_array_elements(coalesce(v_line -> 'options', '[]'::jsonb))
    loop
      insert into public.basket_line_options (basket_line_id, option_id, count)
      values (v_line_id, (v_opt ->> 'optionId')::uuid, (v_opt ->> 'count')::integer);
    end loop;
  end loop;

  return v_basket_id;
end;
$$;

revoke execute on function public.create_checkout_basket(uuid, text, public.order_type, uuid, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.create_checkout_basket(uuid, text, public.order_type, uuid, jsonb, jsonb) to service_role;

-- 3. Atomically claim a booking's deposit for 15 minutes during table checkout.
create or replace function public.claim_table_deposit(
  p_table_id uuid,
  p_basket_id uuid,
  p_subtotal_pence integer,
  p_hold_minutes integer default 15
)
returns table (booking_id uuid, credit_pence integer)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_booking public.bookings;
  v_credit integer;
begin
  select b.* into v_booking
  from public.booking_tables bt
  join public.bookings b on b.id = bt.booking_id
  where bt.dining_table_id = p_table_id
    and bt.is_active
    and bt.starts_at <= now() + interval '15 minutes'
    and bt.ends_at > now()
    and b.status = 'confirmed'
    and b.deposit_used_order_id is null
    and (b.deposit_hold_until is null or b.deposit_hold_until < now())
  order by bt.starts_at
  limit 1
  for update of b skip locked;

  if v_booking.id is null then
    return;
  end if;

  -- Leave at least 30p to pay by card (Stripe minimum).
  v_credit := greatest(0, least(v_booking.deposit_pence, coalesce(p_subtotal_pence, 0) - 30));
  if v_credit <= 0 then
    return;
  end if;

  update public.bookings
  set deposit_hold_basket_id = p_basket_id,
      deposit_hold_until = now() + make_interval(mins => greatest(1, least(coalesce(p_hold_minutes, 15), 60))),
      deposit_hold_coupon_id = null
  where id = v_booking.id;

  return query select v_booking.id, v_credit;
end;
$$;

create or replace function public.set_deposit_hold_coupon(
  p_booking_id uuid,
  p_basket_id uuid,
  p_coupon_id text
)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.bookings
  set deposit_hold_coupon_id = p_coupon_id
  where id = p_booking_id and deposit_hold_basket_id = p_basket_id;
$$;

create or replace function public.release_deposit_hold(p_basket_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare v_coupon text;
begin
  update public.bookings
  set deposit_hold_basket_id = null,
      deposit_hold_until = null,
      deposit_hold_coupon_id = null
  where deposit_hold_basket_id = p_basket_id
  returning deposit_hold_coupon_id into v_coupon;
  return v_coupon;
end;
$$;

revoke execute on function public.claim_table_deposit(uuid, uuid, integer, integer) from public, anon, authenticated;
revoke execute on function public.set_deposit_hold_coupon(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function public.release_deposit_hold(uuid) from public, anon, authenticated;
grant execute on function public.claim_table_deposit(uuid, uuid, integer, integer) to service_role;
grant execute on function public.set_deposit_hold_coupon(uuid, uuid, text) to service_role;
grant execute on function public.release_deposit_hold(uuid) to service_role;

-- 4. Single-transaction fulfilment: move is_staff_test, customer account link, and saved address into create_order_from_basket.
drop function if exists public.create_order_from_basket(uuid, text, integer, text, text, text, timestamptz, uuid, integer);

create or replace function public.create_order_from_basket(
  p_basket_id uuid,
  p_payment_intent text,
  p_amount_pence integer,
  p_name text,
  p_phone text,
  p_email text,
  p_pickup_at timestamptz,
  p_booking_id uuid default null,
  p_credit_pence integer default 0,
  p_is_staff_test boolean default false,
  p_account_user_id uuid default null,
  p_save_address boolean default false
) returns table (order_id uuid, order_number integer, created boolean)
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_basket public.baskets%rowtype;
  v_existing uuid;
  v_customer uuid;
  v_order uuid;
  v_number integer;
  v_subtotal integer := 0;
  v_credit integer := 0;
  v_fee integer := 0;
  v_note text;
  v_line record;
  v_line_id uuid;
  v_unit integer;
  v_account_id uuid;
begin
  select p.order_id into v_existing from public.payments p where p.stripe_payment_intent_id = p_payment_intent;
  if v_existing is not null then
    return query select o.id, o.number, false from public.orders o where o.id = v_existing;
    return;
  end if;

  select * into v_basket from public.baskets b where b.id = p_basket_id for update;
  if not found then
    select p.order_id into v_existing from public.payments p where p.stripe_payment_intent_id = p_payment_intent;
    if v_existing is not null then
      return query select o.id, o.number, false from public.orders o where o.id = v_existing;
      return;
    end if;
    raise exception 'basket % not found', p_basket_id;
  end if;

  select p.order_id into v_existing from public.payments p where p.stripe_payment_intent_id = p_payment_intent;
  if v_existing is not null then
    return query select o.id, o.number, false from public.orders o where o.id = v_existing;
    return;
  end if;

  perform 1 from public.shops s where s.id = v_basket.shop_id for update;
  select coalesce(max(o.number), 1000) + 1 into v_number from public.orders o where o.shop_id = v_basket.shop_id;

  insert into public.customers (shop_id, auth_user_id, name, phone, email)
  values (v_basket.shop_id, p_account_user_id, p_name, p_phone, nullif(p_email, ''))
  returning id into v_customer;

  insert into public.orders (shop_id, number, customer_id, customer_name, customer_phone, type, pickup_at, dining_table_id,
                             subtotal_pence, delivery_fee_pence, total_pence, is_staff_test)
  values (v_basket.shop_id, v_number, v_customer, p_name, p_phone, v_basket.order_type,
          case when v_basket.order_type in ('collect', 'delivery') then p_pickup_at end,
          case when v_basket.order_type = 'table' then v_basket.dining_table_id end,
          0, 0, 0, coalesce(p_is_staff_test, false))
  returning id into v_order;

  for v_line in
    select bl.id, bl.quantity, i.id as item_id, i.name, i.price_pence
    from public.basket_lines bl join public.items i on i.id = bl.item_id
    where bl.basket_id = v_basket.id
    order by bl.id
  loop
    select v_line.price_pence + coalesce(sum(o.price_change_pence * blo.count), 0)::integer into v_unit
    from public.basket_line_options blo join public.options o on o.id = blo.option_id
    where blo.basket_line_id = v_line.id;

    insert into public.order_lines (order_id, item_id, item_name, unit_price_pence, quantity, line_total_pence)
    values (v_order, v_line.item_id, v_line.name, v_unit, v_line.quantity, v_unit * v_line.quantity)
    returning id into v_line_id;

    insert into public.order_line_options (order_line_id, option_id, group_name, option_name, price_change_pence, count)
    select v_line_id, o.id, g.name, o.name, o.price_change_pence, blo.count
    from public.basket_line_options blo
    join public.options o on o.id = blo.option_id
    join public.option_groups g on g.id = o.group_id
    where blo.basket_line_id = v_line.id
    order by g.code, o.sort;

    v_subtotal := v_subtotal + v_unit * v_line.quantity;
  end loop;

  if v_subtotal = 0 then
    raise exception 'basket % is empty', p_basket_id;
  end if;

  if p_booking_id is not null and p_credit_pence > 0 then
    update public.bookings b
    set deposit_used_order_id = v_order,
        deposit_hold_basket_id = null,
        deposit_hold_until = null,
        deposit_hold_coupon_id = null
    where b.id = p_booking_id and b.deposit_used_order_id is null and b.status = 'confirmed'
    returning least(p_credit_pence, b.deposit_pence, v_subtotal) into v_credit;
    v_credit := coalesce(v_credit, 0);
  end if;

  if v_basket.order_type = 'delivery' then
    v_fee := coalesce(v_basket.delivery_fee_pence, 0);
    insert into public.deliveries (order_id, address_text, postcode, distance_miles, fee_pence, latitude, longitude, note)
    values (v_order, v_basket.delivery_address, coalesce(v_basket.delivery_postcode, ''), v_basket.delivery_distance_miles, v_fee,
            v_basket.delivery_latitude, v_basket.delivery_longitude, v_basket.delivery_note);

    if p_account_user_id is not null and coalesce(p_save_address, false) and v_basket.delivery_address is not null then
      select a.id into v_account_id
      from public.customer_accounts a
      where a.shop_id = v_basket.shop_id and a.auth_user_id = p_account_user_id;

      if v_account_id is not null then
        insert into public.saved_addresses (shop_id, account_id, address_text, postcode)
        values (v_basket.shop_id, v_account_id, left(v_basket.delivery_address, 200), left(coalesce(v_basket.delivery_postcode, ''), 10))
        on conflict (account_id, address_text) do nothing;
      end if;
    end if;
  end if;

  if v_subtotal - v_credit + v_fee <> p_amount_pence then
    v_note := format('Check payment: paid %s pence, menu total %s pence less deposit %s plus delivery %s', p_amount_pence, v_subtotal, v_credit, v_fee);
  end if;

  update public.orders
  set subtotal_pence = v_subtotal, deposit_credit_pence = v_credit, delivery_fee_pence = v_fee,
      total_pence = v_subtotal - v_credit + v_fee,
      booking_id = case when v_credit > 0 then p_booking_id end, note = v_note
  where id = v_order;

  insert into public.payments (shop_id, order_id, stripe_payment_intent_id, amount_pence, status)
  values (v_basket.shop_id, v_order, p_payment_intent, p_amount_pence, 'succeeded');

  delete from public.baskets where id = v_basket.id;

  return query select v_order, v_number, true;
end;
$$;

revoke execute on function public.create_order_from_basket(uuid, text, integer, text, text, text, timestamptz, uuid, integer, boolean, uuid, boolean) from public, anon, authenticated;
grant execute on function public.create_order_from_basket(uuid, text, integer, text, text, text, timestamptz, uuid, integer, boolean, uuid, boolean) to service_role;

-- 5. Self-cleaning print_jobs (>30 days) inside printer_poll.
create or replace function public.printer_poll(p_shop_id uuid, p_mac text, p_status text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_job uuid;
begin
  insert into public.label_printers (shop_id, mac, status, last_seen_at)
  values (p_shop_id, left(coalesce(p_mac, 'unknown'), 40), left(p_status, 80), now())
  on conflict (shop_id, mac) do update set status = excluded.status, last_seen_at = now();

  -- A job the printer took but never confirmed goes back in the queue (three tries, then failed).
  update public.print_jobs
  set status = case when attempts >= 3 then 'failed' else 'queued' end
  where shop_id = p_shop_id and status = 'printing' and claimed_at < now() - interval '2 minutes';

  -- Labels nobody collected for 2 hours are dropped, so a printer switched on later doesn't print old orders.
  update public.print_jobs set status = 'failed'
  where shop_id = p_shop_id and status = 'queued' and created_at < now() - interval '2 hours';

  -- Self-cleaning: remove completed/failed label history older than 30 days.
  delete from public.print_jobs
  where shop_id = p_shop_id
    and status in ('done', 'failed')
    and created_at < now() - interval '30 days';

  select id into v_job from public.print_jobs
  where shop_id = p_shop_id and status = 'queued'
  order by created_at, (label ->> 'position')::int
  limit 1;
  return v_job;
end;
$$;
