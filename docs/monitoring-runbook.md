# AgroLink monitoring runbook

## Health endpoints

### Liveness

```text
GET /healthz
```

Expected result: the Node.js process is running.

### Readiness

```text
GET /readyz
```

Expected result: the app is ready to serve traffic and required services such as MongoDB are reachable.

---

## Production monitoring targets

Monitor these items in production:

* `/healthz`
* `/readyz`
* Railway deployment logs
* Railway restart or crash events
* backup cron result
* restore-test cron result
* backup-health cron result
* MongoDB connection alerts
* upload scanner errors
* legacy local upload folder growth

---

## Important alerts

Investigate immediately if you see:

* repeated HTTP 5xx errors
* MongoDB disconnect alerts
* SMTP failure alerts
* scanner queue overflow
* qpdf failures
* ClamAV startup failure
* ClamAV signature update failure
* legacy local upload folder growth
* backup failure
* restore-test failure
* backup-health failure

---

## Backup health

Run manually:

```bash
npm run backup:health
```

Healthy result should log:

```text
backup_health.passed
```

Unhealthy result should log:

```text
backup_health.failed
```

and exit with a non-zero status.

---

## Legacy local upload detector

These folders should normally contain only `.gitkeep`:

```text
public/uploads/products
public/uploads/profiles
storage/user-documents
storage/report-evidence
```

If real files appear in those folders, some route may still be saving uploads locally instead of to IDrive e2.

That should be treated as a production issue.

---

## Upload scanner checks

The production container should have these tools available:

```bash
clamscan --version
qpdf --version
```

The startup script should also attempt to run:

```bash
freshclam
```

Check Railway logs after deployment to confirm:

* `freshclam` ran
* `clamscan --version` worked
* `qpdf --version` worked
* the app started successfully after those checks

Production should normally use:

```env
UPLOAD_VIRUS_SCAN_REQUIRED=true
PDF_SECURITY_CHECK_REQUIRED=true
CLAMSCAN_PATH=clamscan
QPDF_PATH=qpdf
```

---

## Railway log checks after deployment

After deploying, check Railway logs for:

```text
Starting AgroLink production container...
Updating ClamAV signatures...
Checking qpdf...
Checking clamscan...
Starting Node app...
```

If `freshclam` fails, investigate before accepting production uploads.

---

## Backup cron checks

The backup cron should run:

```bash
npm run backup
```

A successful backup should create:

* MongoDB archive
* checksum
* manifest
* upload inventory
* upload object copies if enabled

Production should use:

```env
BACKUP_UPLOAD_INVENTORY=true
BACKUP_COPY_UPLOAD_OBJECTS=true
BACKUP_RETENTION_COUNT=0
```

---

## Restore-test cron checks

The restore-test cron should run:

```bash
npm run restore:test
```

The restore-test database must be separate from production.

The restore-test database name must contain one of:

```text
test
restore
sandbox
```

Never restore into the production database during testing.

---

## Backup-health cron checks

The backup-health cron should run:

```bash
npm run backup:health
```

Recommended production settings:

```env
BACKUP_HEALTH_MAX_BACKUP_AGE_HOURS=30
BACKUP_HEALTH_MAX_RESTORE_TEST_AGE_HOURS=720
BACKUP_HEALTH_REQUIRE_UPLOAD_OBJECT_COPY=true
BACKUP_HEALTH_REQUIRE_RESTORE_TEST=false
```

After monthly restore testing is scheduled and confirmed working, use:

```env
BACKUP_HEALTH_REQUIRE_RESTORE_TEST=true
```

---

## Manual incident checklist

When something fails, check in this order:

1. Railway logs
2. MongoDB connection status
3. IDrive e2 upload bucket access
4. IDrive e2 backup bucket access
5. latest backup manifest
6. latest restore-test report
7. ClamAV and qpdf availability
8. local legacy upload detector folders
9. recent deploy changes

---

## Production rule

The app is healthy only if:

* the web process is running
* readiness checks pass
* uploads are going to IDrive e2
* backup health passes
* restore tests are being performed regularly
* scanner tools are available
