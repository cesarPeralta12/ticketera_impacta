-- Eventos de control (solo iPass): no se venden ni salen en la web. Los accesos se importan con códigos de afuera y al
-- terminar cada función sale el reporte de accesos por correo.
ALTER TYPE "EventMode" ADD VALUE 'CONTROL';

-- Correos que reciben el reporte de accesos del evento.
ALTER TABLE "Event" ADD COLUMN "accessReportEmails" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- Envío automático del reporte por función: cuándo salió y cuántas veces falló.
ALTER TABLE "EventSession" ADD COLUMN "accessReportSentAt" TIMESTAMP(3),
ADD COLUMN "accessReportAttempts" INTEGER NOT NULL DEFAULT 0;
