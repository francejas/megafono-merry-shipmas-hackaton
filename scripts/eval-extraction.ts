/**
 * Corre los casos de tests/fixtures/extraction contra Gemini real.
 * Uso: npm run eval:extraction [-- --delay-ms=5000]
 * Los audios no llevan bytes reales: se mandan como texto con la transcripción de `transcriptHint`.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const FIXTURES_DIR = join(import.meta.dirname, '..', 'tests', 'fixtures', 'extraction');
const TARGET = 22;

interface FixtureMessage {
  id: string;
  kind: string;
  text?: string;
  transcriptHint?: string;
}
interface Fixture {
  input: { messages: FixtureMessage[]; now: string; previousDraft?: unknown };
  expected: { intent: string; category?: string; missingFields?: string[] };
}

function delayMs(): number {
  const arg = process.argv.find((a) => a.startsWith('--delay-ms='));
  const n = arg ? Number(arg.split('=')[1]) : 5000;
  return Number.isFinite(n) && n >= 0 ? n : 5000;
}

const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));

async function main() {
  if (!process.env.GEMINI_API_KEY) {
    console.log('Falta GEMINI_API_KEY (ponela en .env o en el entorno). No se corrió la evaluación.');
    return;
  }
  // env.ts exige DATABASE_URL; esta evaluación no usa la base.
  process.env.DATABASE_URL ??= 'postgres://unused:unused@localhost:5432/unused';
  const { extract } = await import('../src/llm/extract');

  const files = readdirSync(FIXTURES_DIR).filter((f) => f.endsWith('.json')).sort();
  const wait = delayMs();
  let okIntent = 0;
  let okCategory = 0;
  let okMissing = 0;
  let okBoth = 0;
  let categoryCases = 0;
  let missingCases = 0;
  const rows: Record<string, string>[] = [];

  for (const [i, file] of files.entries()) {
    const fx = JSON.parse(readFileSync(join(FIXTURES_DIR, file), 'utf8')) as Fixture;
    const messages = fx.input.messages.map((m) => ({
      id: m.id,
      kind: m.kind,
      text: m.transcriptHint ? `Transcripción del audio: ${m.transcriptHint}` : m.text,
    }));
    let got: Awaited<ReturnType<typeof extract>> | undefined;
    let error = '';
    try {
      got = await extract({
        messages,
        previousDraft: fx.input.previousDraft as never,
        now: new Date(fx.input.now),
      });
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }

    const intentOk = got?.intent === fx.expected.intent;
    const catOk = fx.expected.category === undefined ? true : got?.category === fx.expected.category;
    const missOk = fx.expected.missingFields === undefined ? true : !!got && sameSet(got.missingFields, fx.expected.missingFields);
    if (intentOk) okIntent++;
    if (fx.expected.category !== undefined) {
      categoryCases++;
      if (catOk) okCategory++;
    }
    if (fx.expected.missingFields !== undefined) {
      missingCases++;
      if (missOk) okMissing++;
    }
    if (intentOk && catOk) okBoth++;

    rows.push({
      caso: file.replace(/\.json$/, ''),
      intent: error ? 'ERROR' : `${got!.intent} ${intentOk ? 'OK' : `(esperado ${fx.expected.intent})`}`,
      categoria: error ? '-' : fx.expected.category === undefined ? '-' : `${got!.category ?? 'null'} ${catOk ? 'OK' : `(esperado ${fx.expected.category})`}`,
      faltantes: error ? error.slice(0, 40) : fx.expected.missingFields === undefined ? '-' : `[${got!.missingFields.join(',')}] ${missOk ? 'OK' : `(esperado [${fx.expected.missingFields.join(',')}])`}`,
    });

    if (i < files.length - 1 && wait > 0) await new Promise((r) => setTimeout(r, wait));
  }

  console.table(rows);
  console.log(`Intención correcta:  ${okIntent}/${files.length}`);
  console.log(`Categoría correcta:  ${okCategory}/${categoryCases}`);
  console.log(`Faltantes correctos: ${okMissing}/${missingCases}`);
  console.log(`TOTAL (intención + categoría): ${okBoth}/${files.length} (objetivo: ${TARGET}/${files.length} o más)`);
  if (okBoth < TARGET) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
