# Backups

Super admins set up backups in the console under **System, Backups** (API: `GET /api/v1/admin/backups`,
`PUT /api/v1/admin/backups/settings`). Backups are **off** until you turn them on.

## Keep backups in Amazon S3, Azure or another storage

For Azure, follow [Azure Blob Storage](#azure-blob-storage) for steps 1 and 2.

1. Create a bucket with your provider and keep it private.
2. Create an access key that may list that bucket, and read, write and delete files in it. For Amazon S3 the policy is:
   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       { "Effect": "Allow", "Action": "s3:ListBucket", "Resource": "arn:aws:s3:::my-company-backups" },
       { "Effect": "Allow", "Action": ["s3:GetObject", "s3:PutObject", "s3:DeleteObject", "s3:AbortMultipartUpload"], "Resource": "arn:aws:s3:::my-company-backups/*" }
     ]
   }
   ```
3. In **System, Backups**, turn on **Back up every night** and choose where to keep backups:
   - **Amazon S3**: bucket name, region, access key ID and secret access key. Leave both keys empty if the server already
     has an AWS role for the bucket.
   - **Azure Blob Storage**: storage account name, container name and access key.
   - **Other S3-compatible storage** (Cloudflare R2, Wasabi, MinIO, DigitalOcean Spaces): the same, plus the storage
     address (your provider calls it the S3 endpoint). It must use `https`, except for a private address in your own network.
   - **This server only**: a folder. If the server is lost, these backups are lost with it.
4. Press **Save**. A changed place is tested first (write, read, list, delete) and is not saved if the test fails.
5. Press **Back up now** and check that the result says the restore check passed.

After a change of place, the next backup is a new full copy. Older backups stay where they are and are no longer
cleaned up; delete them yourself once the new place holds enough copies.

### Azure Blob Storage

1. In the Azure portal, open or create a storage account and add a container to it. Keep the container private.
2. Under **Security + networking, Access keys**, copy **Key** (not the connection string). Access with account keys must be
   allowed for the account, and its network rules must let this server in.

This key opens the whole storage account, so use an account that holds only backups. Sign-in with a Microsoft Entra
identity or a SAS token is not supported. Leave **Storage address** empty, unless the account is in Azure Government, Azure
in China or behind a private address.

The secret access key or Azure key is stored encrypted with `GATEWAY_SECRET_KEY` and is never shown again.
Keep a copy of `GATEWAY_SECRET_KEY` somewhere other than this server: without it, stored credentials cannot be read after a restore.

## What is saved, and why it stays small
| Copy | When | Contents | Kept |
|---|---|---|---|
| State | every night | every collection except the two big log ones | 14 |
| Log slice | every night | only log rows added since the last slice (plus the last hour, to catch late updates) | 35 days |
| Log baseline | first run, then monthly | full `execution_logs` and `event_audit` | 2 |

Each copy is a gzip file of JSON lines made with the database driver itself (no `mongodump` needed).
After saving, the gateway reads the file back from the destination, restores it into a scratch database,
checks the file's checksum and the document counts, and drops the scratch database. A copy that fails the
check is shown as a warning and nothing is pruned that run.

## Settings
`enabled`, `timeOfDay` (server time zone), `destination`, `keepStateCopies`, `keepLogDays`, `restoreCheck`.
`destination` is `{ "type": "local", "path": "/backups" }` or
`{ "type": "s3", "bucket", "region", "prefix", "endpoint", "accessKeyId", "secretAccessKey" }` or
`{ "type": "azure", "account", "container", "prefix", "endpoint", "accountKey" }`. In Docker, `/backups` is a named volume;
set `BACKUP_HOST_DIR` to a folder (owned by uid 1001) or a mounted drive to keep backups elsewhere.
`POST /admin/backups/test-destination` writes and reads back a small file. `POST /admin/backups/run` starts one now.

Backups on the same disk as the database do not protect against losing the machine: point the folder at
another drive, or copy the folder off the machine.

## Restore
```bash
npm run backup:restore -- --list                         # what would be restored, in order
npm run backup:restore -- --into restored_check          # into another database, to look first
npm run backup:restore -- --into <live database> --yes   # over the live one; stop the gateway first
```
Order: newest baseline, log slices oldest to newest, newest state copy. Documents already present are left alone.

## Adding another destination
Add `backend/src/services/backups/destinations/<type>.js` returning `{ type, describe, put, get, list, remove, test }`
and register it in `destinations/index.js`.

## Alerts

If a scheduled backup fails, or a copy was saved but its restore check does not match, an alert is raised (**A scheduled backup fails or cannot be proven good**). When a good backup follows, an all-clear is sent (**Backups work again**). Each failed night alerts again. A failed backup you start by hand is not alerted: you see the result on the screen.

Alerts live in an organization's Alert Center and alert channels (Slack, email, webhooks), so the gateway needs to pick one: the organization set in Instance settings (**Organization that receives instance alerts**), else the one that sends the gateway's own emails (`MAIL_VIA_INTEGRATION_ORG_ID`), else the lowest-numbered organization. The Backups screen says which one. A channel receives these alerts when it is subscribed to them (a channel that listens to all alerts does).

