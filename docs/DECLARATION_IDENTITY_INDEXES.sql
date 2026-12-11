-- Proposal only. NOT auto-applied by Prisma or the build.
-- Approval, fresh backup, a maintenance window and a disposable-clone test are required.
-- Execute each statement separately in autocommit; CONCURRENTLY cannot run in a transaction.
-- Never silently reuse an invalid prior index. Inspect and resolve it first.
SET lock_timeout = '5s';
SET statement_timeout = '5min';

CREATE INDEX CONCURRENTLY "Declaration_company_guid_normalized_idx"
    ON "Declaration" ("companyId", (lower(btrim("customsId", U&'\0009\000a\000b\000c\000d\0020\00a0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200a\2028\2029\202f\205f\3000\feff') COLLATE "C")));
CREATE INDEX CONCURRENTLY "Declaration_company_mrn_normalized_idx"
    ON "Declaration" ("companyId", (upper(btrim(mrn, U&'\0009\000a\000b\000c\000d\0020\00a0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200a\2028\2029\202f\205f\3000\feff') COLLATE "C")));

-- Before any code release: both indexes must be ready and valid with the expected definition.
SELECT i.relname, x.indisready, x.indisvalid, pg_get_indexdef(i.oid)
FROM pg_index x JOIN pg_class i ON i.oid=x.indexrelid
WHERE x.indrelid='"Declaration"'::regclass
    AND i.relname IN ('Declaration_company_guid_normalized_idx', 'Declaration_company_mrn_normalized_idx');
