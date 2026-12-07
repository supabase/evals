begin;
select plan(2);
select has_table('public', 'tasks', 'tasks table exists');
select col_not_null('public', 'tasks', 'title', 'tasks.title is required');
select * from finish();
rollback;
