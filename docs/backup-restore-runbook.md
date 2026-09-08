# AgroLink backup and restore runbook

## What must be backed up

AgroLink has two backup parts:

1. MongoDB database data
2. Uploaded application files stored in IDrive e2

MongoDB stores application records and file metadata.

Uploaded files are stored in the IDrive e2 uploads bucket.

MongoDB stores only file metadata such as:

* key
* bucket
* mimetype
* size
* originalName
* uploadedAt

The local folders below are legacy regression detectors only and should normally contain no files except `.gitkeep`:

* `public/uploads/products`
* `public/uploads/profiles`
* `storage/user-documents`
* `storage/report-evidence`

If real uploaded files appear in those folders, some code path may be bypassing IDrive e2.

---

## Main cloud backup command

Run:

```bash
npm run backup
```

This creates and uploads:

* a compressed MongoDB dump archive
* a SHA-256 checksum
* a backup manifest
* an upload bucket inventory
* copied upload objects when enabled

Production should use:

```env
BACKUP_UPLOAD_INVENTORY=true
BACKUP_COPY_UPLOAD_OBJECTS=true
BACKUP_RETENTION_COUNT=0
```

`BACKUP_RETENTION_COUNT=0` disables script-based remote backup deletion.

Keep it set to `0` unless the retention script is later changed to delete complete backup sets safely.

---

## List backups

Run:

```bash
npm run backup:list
```

This lists backup manifests stored in the backup bucket.

---

## Restore test

Run:

```bash
npm run restore:test
```

The restore test must use a separate MongoDB database.

Set this in the environment:

```env
RESTORE_TEST_MONGODB_URI=mongodb+srv://USER:PASSWORD@CLUSTER.mongodb.net/agrolink_restore_test?retryWrites=true&w=majority
```

The restore-test database name must contain one of these words:

```text
test
restore
sandbox
```

Never use the production database for restore testing.

---

## Backup health check

Run:

```bash
npm run backup:health
```

The backup health check verifies:

* upload bucket reachability
* backup bucket reachability
* latest backup manifest exists
* latest backup is recent enough
* database backup key exists
* database checksum exists
* upload object copy was enabled if required
* restore-test report exists if required

Recommended production settings:

```env
BACKUP_HEALTH_MAX_BACKUP_AGE_HOURS=30
BACKUP_HEALTH_MAX_RESTORE_TEST_AGE_HOURS=720
BACKUP_HEALTH_REQUIRE_UPLOAD_OBJECT_COPY=true
BACKUP_HEALTH_REQUIRE_RESTORE_TEST=false
```

Start with:

```env
BACKUP_HEALTH_REQUIRE_RESTORE_TEST=false
```

After the monthly restore-test cron is confirmed working, change it to:

```env
BACKUP_HEALTH_REQUIRE_RESTORE_TEST=true
```

---

## Railway schedule example

Railway cron uses UTC.

Fiji is UTC+12.

Suggested schedule:

```text
Daily backup:        0 14 * * *
Daily health check:  0 16 * * *
Monthly restore:     0 15 1 * *
```

This roughly means:

```text
2:00 AM Fiji daily backup
4:00 AM Fiji daily backup health check
3:00 AM Fiji monthly restore test on the 1st day of the month
```

---

## Recommended production backup environment

Use these values in production:

```env
BACKUP_UPLOAD_INVENTORY=true
BACKUP_COPY_UPLOAD_OBJECTS=true
BACKUP_RETENTION_COUNT=0
BACKUP_HEALTH_REQUIRE_UPLOAD_OBJECT_COPY=true
```

Use this only after monthly restore testing is scheduled and working:

```env
BACKUP_HEALTH_REQUIRE_RESTORE_TEST=true
```

---

## What not to include in Git or release ZIP files

Never include:

```text
.env
certs/
logs/
backup/
backups/
restore-test-output/
MongoDB dump archives
```

Also never include real uploaded files from these folders:

```text
public/uploads/products/
public/uploads/profiles/
storage/user-documents/
storage/report-evidence/
```

Those folders should contain only `.gitkeep` files.

---

## Restore-test evidence

Every successful restore test should upload or record a restore-test report.

Keep restore-test reports as proof that backups are restorable.

---

## Important rule

A backup is only trustworthy after it has been restored successfully into a separate test database.

Do not rely only on the existence of a backup file.
