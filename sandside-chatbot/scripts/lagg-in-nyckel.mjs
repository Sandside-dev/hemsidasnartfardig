/**
 * Lägger in API-nyckeln i filen .dev.vars utan att den behöver öppnas i en textredigerare.
 *
 *   npm run nyckel
 *
 * Klistra in nyckeln när skriptet frågar och tryck Enter. Nyckeln visas inte på skärmen
 * och skrivs bara till .dev.vars, som aldrig sparas i git.
 */
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";

const FILE = ".dev.vars";
const NAME = "ANTHROPIC_API_KEY";

function clean(value) {
  // Ta bort styrkoder som terminalen kan lägga till vid inklistring, samt mellanslag och citattecken.
  return value.replace(/\x1b\[[0-9;]*[~A-Za-z]/g, "").replace(/[\x00-\x20\x7f"'`]/g, "");
}

function askHidden(prompt) {
  return new Promise((resolve) => {
    const stdin = process.stdin;

    // Körs skriptet utan terminal (till exempel i ett test) läses allt som skickas in.
    if (!stdin.isTTY) {
      process.stdout.write(prompt);
      let all = "";
      stdin.setEncoding("utf8");
      stdin.on("data", (chunk) => (all += chunk));
      stdin.on("end", () => resolve(all));
      return;
    }

    let value = "";
    // Stäng av terminalens eko innan frågan visas, så att nyckeln aldrig syns på skärmen.
    stdin.setRawMode(true);
    process.stdout.write(prompt);
    stdin.resume();
    stdin.setEncoding("utf8");
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off("data", onData);
          process.stdout.write("\n");
          resolve(value);
          return;
        }
        if (ch === "\u0003") {
          // Ctrl+C avbryter utan att ändra något.
          stdin.setRawMode(false);
          process.stdout.write("\nAvbrutet. Inget ändrades.\n");
          process.exit(1);
        }
        if (ch === "\u007f" || ch === "\b") value = value.slice(0, -1);
        else value += ch;
      }
    };
    stdin.on("data", onData);
  });
}

const key = clean(await askHidden("Klistra in API-nyckeln och tryck Enter (den visas inte på skärmen): "));

if (!key) {
  console.error("Ingen nyckel angavs. Inget ändrades.");
  process.exit(1);
}
if (!key.startsWith("sk-ant-") || key.length < 40) {
  console.error("Det där ser inte ut som en API-nyckel från Anthropic. Den ska börja med sk-ant- och vara lång. Inget ändrades.");
  process.exit(1);
}

const template = existsSync(".dev.vars.example") ? readFileSync(".dev.vars.example", "utf8") : `${NAME}=\n`;
const lines = (existsSync(FILE) ? readFileSync(FILE, "utf8") : template).split("\n");
const index = lines.findIndex((line) => line.trim().startsWith(`${NAME}=`));
if (index === -1) lines.unshift(`${NAME}=${key}`);
else lines[index] = `${NAME}=${key}`;

writeFileSync(FILE, lines.join("\n"), { mode: 0o600 });
chmodSync(FILE, 0o600); // bara du kan läsa filen

console.log("Nyckeln är sparad i .dev.vars.");
console.log('Säg till Claude: "nyckeln är inlagd", så startas servern om.');
