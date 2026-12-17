# AnimeBoxD

AnimeBoxD is a Letterboxd-style anime and manga tracker built with React, Vite and TypeScript.

## Features

- Search anime, manga, manhwa and light novels with Tenrai and Jikan
- Track watch and read status, ratings, favorites and notes
- Create reviews, diary entries and custom lists
- View dashboard insights and activity visualizations
- Manage profiles and themes
- Sync accounts and libraries with Firebase Authentication and Firestore
- Review reports, activity and consent-based analytics in the admin dashboard

## Local development

```sh
npm ci
cp .env.example .env
npm run dev
```

Fill in the Firebase configuration in `.env` to use cloud accounts. Local development without configuration uses demo storage. Production account access requires Firebase configuration.

```sh
npm run build
npm run preview
```

## Firebase setup and migration

See [docs/firebase-migration.md](docs/firebase-migration.md) for setup, data export, import, security rules, optional email notifications and deployment checks.

The Supabase SQL files are retained for historical reference and data export.

## Credits

Anime and manga metadata comes from Tenrai and MyAnimeList reference APIs, with Jikan as a backup. Third-party titles, artwork and trademarks belong to their respective owners.
