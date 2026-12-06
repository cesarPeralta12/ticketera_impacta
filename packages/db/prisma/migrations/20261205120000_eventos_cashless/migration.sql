-- «Usa cashless»: el evento se avisa al sistema cashless y sus entradas se canjean por manillas. Aditiva: los
-- eventos que ya existen quedan sin cashless.

-- AlterTable
ALTER TABLE "Event" ADD COLUMN "cashless" BOOLEAN NOT NULL DEFAULT false;
