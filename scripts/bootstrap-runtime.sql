-- Run once as the migration administrator after migration 018.
-- psql -X -U <administrator> -d reconcilex -f scripts/bootstrap-runtime.sql
-- Use a distinct generated password for each prompt. For rotation, run
-- \password merchant_api_login or \password merchant_worker_login in psql.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL password_encryption = 'scram-sha-256';
CREATE ROLE merchant_api_login LOGIN INHERIT IN ROLE merchant_api;
CREATE ROLE merchant_worker_login LOGIN INHERIT IN ROLE merchant_worker;
GRANT CONNECT ON DATABASE :"DBNAME" TO merchant_api_login, merchant_worker_login;
\password merchant_api_login
\password merchant_worker_login
COMMIT;
