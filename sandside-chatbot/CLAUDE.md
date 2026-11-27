# Sandside chattbot: instruktioner för Claude

- Svara användaren på svenska. Användaren är inte programmerare. Förklara enkelt och gör det tekniska åt hen.
- Chatten svarar bara utifrån Sandsides egen hemsida. Hitta aldrig på priser, datum eller fakta.
- Chatten är en Cloudflare Worker i TypeScript. Samma server kan ha flera kunder. Varje kunds inställningar sparas på servern och ändras i adminpanelen (`/admin`). `src/config.ts` är mallen för kunden `sandside`.
- Kör `npm test` och `npm run typecheck` efter ändringar i `src/`.
- Hantera aldrig användarens API-nyckel. Den ligger i `.dev.vars`, som användaren själv fyller i. Visa aldrig filens innehåll och be aldrig användaren klistra in nyckeln i chatten.
- `npm run test:live` kostar pengar. Kör den bara när användaren ber om det.
