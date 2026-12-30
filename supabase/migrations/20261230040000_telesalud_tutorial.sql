-- Doctor how-to video. Off until the updated cut is in place: Admin > Telesalud > Ajustes turns it on.
alter table tele_settings add column if not exists tutorial_activo boolean not null default false;
alter table tele_doctors add column if not exists tutorial_visto_at timestamptz;
