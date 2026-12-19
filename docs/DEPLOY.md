# Deploying to the Mac Mini

The app and its database run in Docker on the Mac Mini and listen only on that machine. You reach the app from other devices through Tailscale. Nothing is exposed to the public internet in this phase.

> These files were written and reviewed but have not yet been run on the Mac Mini. Treat the first run as the test, and expect small fixes.

## 1. One-time setup

1. Install [Docker Desktop](https://www.docker.com/products/docker-desktop/) or [OrbStack](https://orbstack.dev) and set it to start at login. (The Mac Mini runs Docker Desktop.) Nightly backups only work while Docker is running.
2. Install the command-line tools used by backups: `brew install age rclone`.
3. Install [Tailscale](https://tailscale.com/download) on the Mac Mini and on each device you will use, signed in to the same account.
4. Clone this repository on the Mac Mini.

## 2. Configure

```sh
cd deploy
cp .env.example .env
```

Fill in `deploy/.env`:

- `POSTGRES_PASSWORD`: any long random string. `openssl rand -hex 24`
- `NUXT_APP_SECRET`: `openssl rand -base64 48`
- `NUXT_SECRETS_KEY`: `openssl rand -base64 32`

Keep a copy of `NUXT_SECRETS_KEY` in your password manager. It encrypts authenticator secrets and, later, bank connection tokens. Without it a restored database cannot read them.

## 3. Start

```sh
docker compose -f deploy/compose.yml up -d --build
```

The app applies database migrations on start. Check it with `curl http://localhost:3000/api/health`.

Create your account:

```sh
docker compose -f deploy/compose.yml exec db psql -U jlpm -c "select 1"   # confirms the database is up
DATABASE_URL=postgres://jlpm:YOUR_POSTGRES_PASSWORD@localhost:5432/jlpm \
  pnpm user:create --email you@example.com --name "Your Name" --role owner
```

Sign in, open **Security**, and turn on two-step sign-in before storing any client data.

## Office network access (optional, less secure)

To open the app to other computers on the same local network without Tailscale, add these two lines to `deploy/.env` and run the `up -d` command again:

```
JLPM_BIND=0.0.0.0
JLPM_COOKIE_SECURE=false
```

The app is then at `http://<the Mini's name>.local:3000` for every device on that network. Traffic, including passwords, is not encrypted, so anyone on the network could in principle read it. Turn on two-step sign-in, do not use this on shared or guest Wi-Fi, and remove the two lines once Tailscale is set up. The database stays on this machine only either way.

## 4. Remote access with Tailscale

Publish the app to your own devices only, with HTTPS:

```sh
tailscale serve --bg 3000
```

Tailscale prints an address like `https://mac-mini.your-tailnet.ts.net`. It works on any device signed in to your Tailscale account and nowhere else. To give your accountant access later, share the machine with them from the Tailscale admin console.

## 5. Backups

Backups are `pg_dump` files encrypted with [age](https://age-encryption.org) before they touch disk. They are kept for 30 days in `~/jlpm-backups` and, when `RCLONE_DEST` is set, copied off the machine.

**Key.** Create a backup key once. The public key goes in `deploy/.env`. The private key is the only way to open a backup, so a copy of it must live somewhere other than the Mac Mini, such as your password manager. If the Mini is lost and the key was only on the Mini, every backup is lost with it.

```sh
age-keygen -o ~/jlpm-backup.key     # prints the public key
chmod 600 ~/jlpm-backup.key
```

Set `AGE_RECIPIENT` in `deploy/.env` to the public key, then save the whole contents of `~/jlpm-backup.key` as a secure note in your password manager.

**Off-site copy.** Set `RCLONE_DEST` in `deploy/.env`. Any rclone destination works, including a plain folder path, because the files are already encrypted:

- iCloud Drive (no extra account): `RCLONE_DEST="$HOME/Library/Mobile Documents/com~apple~CloudDocs/JLPM Backups"`. macOS syncs that folder to iCloud. Delete old files there by hand now and then; local pruning does not reach it.
- Backblaze B2 or similar: run `rclone config` to add a remote, then for example `RCLONE_DEST=b2:my-bucket/jlpm`, and set a lifecycle rule on the bucket for retention.

**Run a backup and prove it restores.** The restore test restores into a throwaway Postgres container, never the live database, compares the row count of every table with the live database, and removes the container:

```sh
./deploy/backup.sh
AGE_KEY_FILE=~/jlpm-backup.key ./deploy/restore-test.sh
```

**Schedule it nightly at 2:15 AM:**

```sh
./deploy/install-backup-schedule.sh
```

Run it again after pulling changes to the plist. Each run appends to `~/Library/Logs/jlpm-backup.log`. A failed run exits with an error, leaves no partial file, and shows a macOS notification. To check on it: `tail ~/Library/Logs/jlpm-backup.log` and `ls -lt ~/jlpm-backups | head`. To run the scheduled job now: `launchctl kickstart gui/$(id -u)/com.jacoverlaw.jlpm-backup`.

**Not yet in place:** continuous backup that allows restoring to any minute, and an automatic weekly restore test with alerts. Both are added before trust and ledger data goes in (Phase 3). Until then the nightly backup means up to one day of work could be lost in a failure. Run the restore test by hand after any change to the database setup, and at least monthly.

## 6. Protecting the machine

- Turn on FileVault. After a power failure a FileVault Mac waits at the login screen until someone unlocks it, and the app stays down until then. A UPS reduces how often that happens.
- Turn on automatic macOS security updates.
- Keep Time Machine running to a local drive as a second line of defence.

## Updating

```sh
git pull
docker compose -f deploy/compose.yml up -d --build
```

## Restoring after a failure

1. Set up a replacement Mac (steps 1 and 2), using the same `NUXT_SECRETS_KEY`.
2. Start only the database: `docker compose -f deploy/compose.yml up -d db`
3. Copy the newest backup from the off-site destination and the private key from your password manager, then restore: `age -d -i ~/jlpm-backup.key BACKUP_FILE | docker compose -f deploy/compose.yml exec -T db pg_restore -U jlpm -d jlpm --no-owner`
4. Start the app: `docker compose -f deploy/compose.yml up -d --build`

## Bank feed (Plaid)

The Bank tab can bring Chase transactions in by itself through Plaid, instead of waiting for a file.

1. In the Plaid dashboard, under Developers, Keys, copy the client ID and the secret for the mode you want (Sandbox and Production each have their own secret). Production also needs Plaid's approval and its Chase (OAuth) registration to be finished.
2. In the app, Settings, Integrations, Bank feed: choose the mode, paste the keys and Save. The app checks them with Plaid first.
3. Press Connect the bank. Plaid's window opens Chase's own sign-in; share only the firm's accounts.
4. For each account, choose which of our accounts it feeds and press Save. Leaving Starting empty starts the day after the last line already brought in from a file.

The Mini asks Plaid for new transactions every two hours (and when you press Check the bank). Nothing is opened to the internet and no webhook is used. Posted lines land on the Bank tab to review; pending ones are listed above the review list. A file brought in later skips lines the feed already has, and the feed skips lines a file already has, matching on day and amount.

Access tokens and the secret are stored encrypted with `NUXT_SECRETS_KEY`. To cut access: Disconnect in the app (which also tells Plaid, so billing stops), or "Linked apps & websites" in Chase's Security & Privacy Center.
