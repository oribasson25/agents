export default {
  id: 'ops',
  label: "Infrastructure",
  title: "Infrastructure and upkeep",
  where: 'Not a screen: for whoever runs this installation of the platform',
  who: 'The people who deploy and run the platform',
  about: `### Environment variables

- \`DATABASE_URL\` — the Neon connection string
- \`JWT_SECRET\` — signs session tokens and the Gmail OAuth state
- \`GOOGLE_CLIENT_ID\` / \`GOOGLE_CLIENT_SECRET\` — needed for connecting Gmail
- \`APP_URL\` — the base address OAuth returns to (derived from the request when unset)
- \`ADMIN_USERNAME\` / \`ADMIN_PASSWORD\` — used once, to create the first administrator on an empty database

### Migrations

The base schema is in \`schema.sql\`, and every change after it lives in \`migrations/\`. To run them:

\`\`\`
npm install
npm run migrate -- --dry   # what would run
npm run migrate            # run it
\`\`\`

The runner reads \`DATABASE_URL\` from the environment or from a \`.env\` file, runs each file once and records it in \`schema_migrations\`. The files are written so that running one again does no harm.

### Public pages

\`/privacy\` and \`/terms\` are plain static pages served from the same domain as the app, linked from the sign-in screen. They exist because Google’s OAuth review will not proceed without them — see the Email section — and they need editing whenever what the platform stores changes.

### Scheduled work

Crawling every agent’s sites runs twice a day through Vercel Cron. The WhatsApp webhook and the crawls have longer time limits than the default.`,
  tasks: [
  ],
};
