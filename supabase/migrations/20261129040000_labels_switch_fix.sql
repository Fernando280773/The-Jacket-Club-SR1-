-- Step 25: the owner's labels on/off switch failed, because admin_set_labels() called public.is_staff(),
-- which lives in the private schema. Same function as before, with the right helper.
create or replace function public.admin_set_labels(p_shop_id uuid, p_enabled boolean, p_types public.order_type[])
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_staff(p_shop_id, array['owner']::public.staff_role[]) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  update public.shop_settings
  set labels_enabled = coalesce(p_enabled, false),
      label_order_types = coalesce(p_types, '{}')
  where shop_id = p_shop_id;
end;
$$;

revoke execute on function public.admin_set_labels(uuid, boolean, public.order_type[]) from public, anon;
grant execute on function public.admin_set_labels(uuid, boolean, public.order_type[]) to authenticated;
