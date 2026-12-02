-- Schema rollback only. Stop all writers first; this removes the hidden-switch guard.
drop trigger if exists library_keep_hidden_on_switch on public.library_catalog;
drop function if exists public.library_guard_hidden_switch();
