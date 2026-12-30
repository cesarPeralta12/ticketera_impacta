/**
 * Dejar el sistema limpio: borra TODO menos iPass y la cuenta de dueño que se indique. No se puede deshacer.
 *
 *   npm run db:clean                                                         muestra lo que hay, no borra nada
 *   KEEP_EMAIL=dueno@tudominio.bo CONFIRM="BORRAR TODO" npm run db:clean     borra
 *
 * Antes de borrar: hacer una copia de la base (en Coolify, la base → Backups → Backup Now) y comprobar que terminó bien.
 */
import "dotenv/config";
import { prisma } from "../src/client";
import { cleanEverything, planCleanup } from "../src/operations/cleanup";

const PHRASE = "BORRAR TODO";
const keep = (process.env.KEEP_EMAIL ?? "").split(",").map((e) => e.trim()).filter(Boolean);

try {
  const plan = await planCleanup();
  console.log(`\nBase: ${new URL(process.env.DATABASE_URL!).pathname.slice(1)}`);
  console.log("\nLo que hay ahora:");
  for (const [table, n] of Object.entries(plan.counts)) console.log(`  ${table}: ${n}`);
  console.log(`\nEventos (${plan.events.length}):`);
  for (const e of plan.events) console.log(`  ${e.title} · ${e.organization} · ${e.tickets} entradas${e.cashless ? " · USA CASHLESS" : ""}`);
  if (plan.events.some((e) => e.cashless)) console.log("  Los que usan cashless siguen abiertos allá: cancélalos antes en el panel para que cashless reciba el aviso.");
  console.log("\nCuentas de dueño de iPass (se conserva la que pongas en KEEP_EMAIL):");
  for (const o of plan.owners) console.log(`  ${o.email} · ${o.name}`);

  if (process.env.CONFIRM !== PHRASE || keep.length === 0) {
    console.log(`\nNo se borró nada. Para borrar todo lo demás, primero haz una copia de la base y después:\n\n  KEEP_EMAIL=correo@delduenio CONFIRM="${PHRASE}" npm run db:clean\n`);
  } else {
    const { kept } = await cleanEverything(keep);
    const after = await planCleanup();
    console.log(`\nListo. Se conservó: ${kept.join(", ")}`);
    console.log("Lo que quedó:");
    for (const [table, n] of Object.entries(after.counts)) console.log(`  ${table}: ${n}`);
  }
} catch (error) {
  console.error(`\n${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
