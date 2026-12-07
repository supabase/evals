#!/usr/bin/env bash
# Reference solution: total the paid orders per customer, largest first.
set -eu
. /opt/oracle/sb.sh
sb_db_query "select c.name, sum(o.amount) as total from customers c join orders o on o.customer_id = c.id where o.status = 'paid' group by c.name order by total desc limit 1"
