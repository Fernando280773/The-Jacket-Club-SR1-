-- Step 28: real Stripe order refunds (owner-initiated and synced from Stripe Dashboard webhooks).
-- Idempotent per stripe_refund_id. Full refunds cancel orders that have not yet been collected or delivered.

create or replace function public.record_order_refund(
  p_payment_intent text,
  p_stripe_refund_id text,
  p_amount_pence integer,
  p_reason text default null
)
returns table (
  order_id uuid,
  newly_recorded boolean,
  is_full_refund boolean,
  total_refunded_pence integer
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_payment public.payments;
  v_newly boolean := false;
  v_total integer := 0;
  v_full boolean := false;
begin
  if p_payment_intent is null or p_stripe_refund_id is null or coalesce(p_amount_pence, 0) <= 0 then
    return;
  end if;

  select * into v_payment
  from public.payments p
  where p.stripe_payment_intent_id = p_payment_intent
    and p.order_id is not null
  for update;

  if v_payment.id is null then
    return;
  end if;

  insert into public.refunds (payment_id, stripe_refund_id, amount_pence, reason)
  values (v_payment.id, p_stripe_refund_id, p_amount_pence, nullif(left(trim(coalesce(p_reason, '')), 500), ''))
  on conflict (stripe_refund_id) do nothing;

  v_newly := found;

  select coalesce(sum(r.amount_pence), 0)::integer
  into v_total
  from public.refunds r
  where r.payment_id = v_payment.id;

  v_full := v_total >= v_payment.amount_pence;

  update public.payments
  set status = case when v_full then 'refunded'::public.payment_status else 'partially_refunded'::public.payment_status end
  where id = v_payment.id;

  if v_full then
    update public.orders
    set status = 'cancelled', updated_at = now()
    where id = v_payment.order_id
      and status not in ('collected', 'delivered', 'cancelled');
  end if;

  return query select v_payment.order_id, v_newly, v_full, v_total;
end;
$$;

revoke execute on function public.record_order_refund(text, text, integer, text) from public, anon, authenticated;
grant execute on function public.record_order_refund(text, text, integer, text) to service_role;

comment on function public.record_order_refund is
  'Server only. Records a Stripe refund on a food order idempotently, updates payment status, and cancels unfulfilled orders on full refund.';

-- Extend staff_order_detail with payment refund totals and refund history.
create or replace function public.staff_order_detail(p_order_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_order public.orders;
  v_staff public.staff_users;
  v_owner boolean;
  v_today date := (now() at time zone 'Europe/London')::date;
  v_payment public.payments;
  v_refunded integer := 0;
begin
  select * into v_order from public.orders where id = p_order_id;
  if v_order.id is null then raise exception 'order not found' using errcode = 'P0002'; end if;
  v_staff := private.my_staff(v_order.shop_id);
  if v_staff.id is null or v_staff.role not in ('owner', 'kitchen') then
    raise exception 'order not found' using errcode = 'P0002';
  end if;
  v_owner := v_staff.role = 'owner';
  if not v_owner and (v_order.created_at at time zone 'Europe/London')::date < v_today - 6 then
    raise exception 'order not found' using errcode = 'P0002';
  end if;

  select * into v_payment from public.payments p where p.order_id = v_order.id order by p.created_at desc limit 1;
  if v_payment.id is not null then
    select coalesce(sum(r.amount_pence), 0)::integer into v_refunded from public.refunds r where r.payment_id = v_payment.id;
  end if;

  return jsonb_build_object(
    'id', v_order.id,
    'number', v_order.number,
    'type', v_order.type,
    'status', v_order.status,
    'created_at', v_order.created_at,
    'pickup_at', v_order.pickup_at,
    'note', v_order.note,
    'is_staff_test', v_order.is_staff_test,
    'subtotal_pence', v_order.subtotal_pence,
    'delivery_fee_pence', v_order.delivery_fee_pence,
    'deposit_credit_pence', v_order.deposit_credit_pence,
    'total_pence', v_order.total_pence,
    'paid_pence', coalesce(v_payment.amount_pence, v_order.total_pence),
    'refunded_pence', v_refunded,
    'payment_status', v_payment.status,
    'receipt_sent_at', v_order.receipt_sent_at,
    'owner', v_owner,
    'customer_name', case when v_owner then v_order.customer_name else private.first_name(v_order.customer_name) end,
    'phone', case when v_owner then v_order.customer_phone else right(regexp_replace(coalesce(v_order.customer_phone, ''), '\D', '', 'g'), 4) end,
    'has_email', exists (select 1 from public.customers c where c.id = v_order.customer_id and c.email is not null),
    'table_number', (select t.number from public.dining_tables t where t.id = v_order.dining_table_id),
    'lines', coalesce((
      select jsonb_agg(jsonb_build_object(
        'item_name', l.item_name, 'quantity', l.quantity, 'line_total_pence', l.line_total_pence,
        'options', coalesce((select jsonb_agg(jsonb_build_object('group_name', lo.group_name, 'option_name', lo.option_name, 'count', lo.count) order by lo.group_name, lo.option_name)
                             from public.order_line_options lo where lo.order_line_id = l.id), '[]'::jsonb)
      ) order by l.id)
      from public.order_lines l where l.order_id = v_order.id), '[]'::jsonb),
    'events', coalesce((
      select jsonb_agg(jsonb_build_object('from_status', e.from_status, 'to_status', e.to_status, 'at', e.created_at, 'staff', s.name) order by e.created_at)
      from public.order_events e left join public.staff_users s on s.id = e.staff_id where e.order_id = v_order.id), '[]'::jsonb),
    'delivery', (
      select jsonb_build_object(
        'address', case when v_owner then d.address_text else d.postcode end,
        'postcode', d.postcode, 'note', d.note, 'distance_miles', d.distance_miles,
        'driver', (select s.name from public.driver_assignments a join public.staff_users s on s.id = a.driver_id where a.delivery_id = d.id order by a.assigned_at desc limit 1),
        'picked_up_at', (select a.picked_up_at from public.driver_assignments a where a.delivery_id = d.id order by a.assigned_at desc limit 1),
        'delivered_at', (select a.delivered_at from public.driver_assignments a where a.delivery_id = d.id order by a.assigned_at desc limit 1))
      from public.deliveries d where d.order_id = v_order.id),
    'issues', coalesce((
      select jsonb_agg(jsonb_build_object('kind', i.kind, 'item_names', i.item_names, 'note', i.note, 'action', i.action,
                                          'refund_pence', i.refund_pence, 'staff', s.name, 'at', i.created_at) order by i.created_at)
      from public.order_issues i left join public.staff_users s on s.id = i.staff_id where i.order_id = v_order.id), '[]'::jsonb),
    'refunds', case when v_payment.id is null then '[]'::jsonb else coalesce((
      select jsonb_agg(jsonb_build_object('amount_pence', r.amount_pence, 'reason', r.reason, 'at', r.created_at) order by r.created_at)
      from public.refunds r where r.payment_id = v_payment.id), '[]'::jsonb) end
  );
end;
$$;
