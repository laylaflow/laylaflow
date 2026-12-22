-- Pin the search_path of the append-only trigger function so it cannot be
-- redirected by a role-mutable search_path (Supabase advisor
-- function_search_path_mutable). The body only raises an exception, so the
-- behaviour is unchanged.
alter function public.client_approval_decisions_append_only()
  set search_path = '';
