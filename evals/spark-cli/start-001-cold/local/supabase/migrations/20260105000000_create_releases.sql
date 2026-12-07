create table releases (
  id integer primary key,
  version text not null,
  shipped_on date not null,
  codename text not null
);
