# Firebase migration

The React app uses Firebase Authentication and Cloud Firestore. Netlify hosts the frontend and the optional admin email function. The old Supabase SQL files remain available for export and rollback.

## Set up a destination

1. Create a Firebase project on the Spark plan. Register a web app and copy its web configuration.
2. Create the default Firestore database in production mode. Choose the region carefully because it cannot be changed in place.
3. Enable Anonymous and Google under Authentication > Sign-in method. Configure the Google support email and authorized domains for your production and preview hosts. Google requires an eligible support email or Google Group. Add localhost for local testing if needed. Email/password is disabled for new users in this flow. Existing password accounts need a separately reviewed sign-in or recovery plan before cutover.
4. The AnimeBoxD public web configuration is included in `src/lib/firebase.ts`. To use a different Firebase project, set these Netlify build variables.

```text
VITE_FIREBASE_API_KEY
VITE_FIREBASE_AUTH_DOMAIN
VITE_FIREBASE_PROJECT_ID
VITE_FIREBASE_APP_ID
VITE_SITE_URL
VITE_ADMIN_NOTIFICATIONS_ENABLED=false
```

Set `VITE_SITE_URL` to the full production URL, such as `https://animeboxd.app/`. Use the preview URL for preview builds. Firebase web configuration is public. Never put a service account key or email API key in a variable beginning with `VITE_`.

5. Deploy the checked-in rules and indexes to the destination project. They can also be published in the Firebase console.

```sh
npx firebase-tools login
npx firebase-tools deploy --only firestore:rules,firestore:indexes --project YOUR_PROJECT_ID
```

6. Create an admin role in the Firebase console for each trusted administrator. Create a document at `admins/USER_UID` with `role` set to `admin`. Client apps cannot create admin roles.
7. Deploy this branch as a Netlify preview and test it before changing production.

## Existing Supabase data

The app does not automatically copy data from a paused Supabase project. Resume access or restore a database backup first. The export contains password hashes, emails and private libraries. Keep it outside the repository in a restricted directory and delete it securely when the migration is complete.

Use a privileged PostgreSQL connection to the source project. Avoid putting credentials in shell history. The export reads authentication records and application tables.

```sh
umask 077
psql "$SUPABASE_DB_URL" -X -qAt -v ON_ERROR_STOP=1 -f migration/export.sql > /secure/path/animeboxd-export.private.json
```

Install the isolated importer dependencies and authenticate with Google Application Default Credentials for the destination. Set `FIREBASE_PROJECT_ID` to the destination project ID. Grant the migration identity only the permissions needed for Firebase Authentication and Firestore.

```sh
npm install --prefix migration
export FIREBASE_PROJECT_ID=YOUR_PROJECT_ID
node migration/import.mjs /secure/path/animeboxd-export.private.json
```

The default run is a dry run. It checks for supported email/password bcrypt hashes or Google identities. Resolve unsupported accounts before importing. Confirm the destination project and take a backup before running the following command against an empty destination.

```sh
node migration/import.mjs /secure/path/animeboxd-export.private.json --apply
```

The importer preserves user IDs and copies profiles, libraries, reports, activity, page views and favorite picks. Admin roles are copied from trusted source profiles. Google identities use their provider subject. Firebase may reject unsupported password hashes or provider conflicts. An interrupted import can leave partial data. Inspect the destination before retrying, and use a fresh destination or an explicitly reviewed recovery procedure.

## Admin email notifications

Optional signup and favorite-pick emails use a Netlify Function and Resend. This avoids deploying Firebase Cloud Functions. Netlify usage and Resend email quotas still apply. The admin dashboard works without email configuration.

Set the following variables in Netlify. Keep the first four server-only. The service account must belong to the Firebase project and have access to Auth and Firestore.

```text
FIREBASE_SERVICE_ACCOUNT_JSON
RESEND_API_KEY
ADMIN_EMAIL
ADMIN_EMAIL_FROM
VITE_ADMIN_NOTIFICATIONS_ENABLED=true
```

Use a verified Resend sender for `ADMIN_EMAIL_FROM`. Signup notification is sent on the first verified sign-in. The function verifies the Firebase ID token, reads the stored record and deduplicates deliveries. Check Netlify function logs if delivery fails. Set the public flag to false to disable calls.

## Verification and cutover

- Run `npm ci` and `npm run build`. The GitHub workflow also runs Firestore security tests against the emulator.
- Test email signup, verification, password reset, Google sign-in, sign-out and account deletion with test accounts.
- Confirm the updated Firestore rules are deployed before testing guest sessions.
- Test library changes, reviews, lists, diary, favorites and profile settings across two browsers.
- Confirm users cannot read another user's private data or grant themselves admin access.
- Test reports, admin analytics, consent choices, favorite picks and optional email notifications.
- Compare source and destination record counts and sample private libraries. Firestore limits each document to 1 MiB, so check unusually large libraries.
- Freeze source writes or repeat a reviewed final export before cutover. Keep the original deployment and backup available for rollback.
- Switch Netlify production settings and deploy only after the preview passes. Keep Supabase data until the migration is verified.

## Free-tier limits

Spark has daily Firestore read/write limits and authentication email quotas. The app records optional page visits only after analytics consent. The admin dashboard reads multiple documents, so monitor usage. Netlify Functions and Resend have separate allowances. Do not enable billing unless you choose to.

## Importing a downloaded Supabase backup

The backup contains private data. Store it outside the repository with restricted permissions. The extractor supports Supabase logical SQL backups compressed with gzip. It does not restore Storage objects.

```sh
umask 077
python3 migration/from-backup.py /private/source.backup.gz /private/export.json
npm install --prefix migration
export FIREBASE_PROJECT_ID=YOUR_PROJECT_ID
node migration/import.mjs /private/export.json
```

Use an authenticated Google Application Default Credentials environment for the reviewed destination. The dry run makes no remote writes. After approval, run the import once against an empty destination and verify the results.

```sh
node migration/import.mjs /private/export.json --apply
node migration/verify.mjs /private/export.json
```

The verifier compares collection counts, account identifiers and emails, library contents and administrator roles. If the import fails after writing data, inspect the destination before retrying. The importer refuses to overwrite existing accounts.

The Google and guest experience leaves email/password sign-in disabled. Imported password-only users need a Google account with a matching verified email for account linking to work. Test this with an affected account before cutover. Users unable to link need a separately approved recovery plan. A backup reflects its snapshot date and excludes later changes.

Remove temporary private exports after verification under the agreed retention plan. Never commit exports or credentials.
