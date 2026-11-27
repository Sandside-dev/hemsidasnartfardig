# Sandside chattbot

Chatten på Sandsides hemsida. Den läser hemsidan automatiskt och svarar med Claude, bara utifrån det som står där. Byggd som en Cloudflare Worker i TypeScript.

## Kom igång

```bash
npm install
cp .dev.vars.example .dev.vars   # fyll i ANTHROPIC_API_KEY och ADMIN_TOKEN
npm run dev                      # http://localhost:8787
```

## Kommandon

| Kommando | Vad det gör |
|---|---|
| `npm run dev` | Startar chattservern lokalt på port 8787 |
| `npm run uppdatera` | Läser om alla sidor direkt. Lägg till en adress för den publicerade servern. |
| `npm test` | 73 tester utan nätverk och utan AI |
| `npm run test:live` | Ställer tolv riktiga frågor till chatten. Kräver API-nyckel och kostar några kronor. |
| `npm run kolla-sajt` | Läser hemsidan och visar vad chatten skulle få veta, utan server och utan AI |
| `npm run typecheck` | Kontrollerar TypeScript |
| `npm run kolla-bygget` | Kontrollerar att servern går att bygga för Cloudflare |
| `npm run deploy` | Publicerar hos Cloudflare |

## Var saker finns

| Plats | Innehåll |
|---|---|
| `src/config.ts` | Mallen för Sandside: adresser, färger, hälsning, extra källor. Används när kunden `sandside` skapas |
| `src/tenants.ts` | Kundregistret: en server, flera kunder med var sin chatt |
| `src/auth.ts` | Inloggning till adminpanelen och kryptering av kundernas API-nycklar |
| `src/core/extract.ts` | Gör om HTML till text |
| `src/core/knowledge.ts` | Sätter ihop kunskapen och plockar ut fakta som svaren kontrolleras mot |
| `src/core/prompt.ts` | Reglerna till AI:n |
| `src/core/guardrails.ts` | Skydden före och efter AI:n |
| `src/core/chat.ts` | Chattflödet |
| `src/core/model.ts` | Anropet till Claude |
| `src/refresh.ts` | Hämtar och sparar sidorna |
| `src/worker.ts` | Servern: chattens adresser, adminpanelens adresser, spärrar, statistik, schemalagd uppdatering |
| `public/widget.js` | Chattfönstret som bäddas in på hemsidan |
| `public/index.html`, `public/demo.js` | Demosidan, till exempel `/?kund=sandside` |
| `public/admin.html`, `admin.js`, `admin.css` | Adminpanelen på `/admin` |
| `tests/` | Testerna |
