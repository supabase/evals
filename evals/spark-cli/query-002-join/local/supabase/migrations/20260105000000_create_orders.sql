create table customers (
  id integer primary key,
  name text not null
);
create table orders (
  id integer primary key,
  customer_id integer not null,
  amount integer not null,
  status text not null
);

insert into customers (id, name) values
  (1, 'Alder Foods'),
  (2, 'Birch Logistics'),
  (3, 'Cobalt Labs'),
  (4, 'Dunmore Press'),
  (5, 'Elm Street Bikes'),
  (6, 'Fathom Audio'),
  (7, 'Granite Works'),
  (8, 'Harbor Tea');
