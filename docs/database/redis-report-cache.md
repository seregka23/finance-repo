# Redis for dashboard and monthly reports

The Cloudflare Worker can use a Redis database with the Upstash REST API for
repeated dashboard and monthly report reads. D1 still verifies the session and
household membership. A cache hit skips the report queries that scan and
aggregate transactions, account movements and reserve movements.

D1 updates the household's report revision in the same transaction as data
changes. Redis keys include the deployment environment, household, report
revision, month and report type. A committed edit makes the previous key
ineligible immediately. Redis removes old entries after 60 seconds. Filtered
reports go directly to D1. The Worker falls back to D1 if Redis is disabled
or unavailable, or if the revision migration has yet to be applied.

## Cloudflare setup

1. Create a Redis database with an HTTPS REST endpoint in a region suitable for
   your Worker. Use a distinct database for previews if the preview cache is
   enabled. Use access controls and retention settings appropriate for the
   financial data held in report responses.
2. Apply `backend/migrations/0012_report_cache_revisions.sql` through the
   project's normal D1 migration command for the target Worker.
3. Add the two runtime secrets to the Worker under **Settings → Variables and
   Secrets**. Use the Redis REST token with read/write access.

   | Secret | Value |
   | --- | --- |
   | `UPSTASH_REDIS_REST_URL` | HTTPS Redis REST endpoint |
   | `UPSTASH_REDIS_REST_TOKEN` | Redis REST token |

   For the root deployment you can also use Wrangler from the repository root.

   ```sh
   npx wrangler secret put UPSTASH_REDIS_REST_URL --env ""
   npx wrangler secret put UPSTASH_REDIS_REST_TOKEN --env ""
   ```

4. Open the dashboard twice for the same household. Then record a transaction
   and open the dashboard again. It should show the updated totals immediately.
