-- Manillas con QR: la entrada abre la puerta principal y la manilla vinculada, las zonas internas. Todo se activa por
-- evento («Manillas con QR»): los eventos que ya existen siguen igual.
CREATE TYPE "AccessCredential" AS ENUM ('TICKET', 'WRISTBAND');

ALTER TABLE "Event" ADD COLUMN "wristbandAccess" BOOLEAN NOT NULL DEFAULT false;

-- Zona interna: las que ya estaban más adentro que la general (nivel 2 o más: VIP, Súper VIP) quedan marcadas.
ALTER TABLE "AccessZone" ADD COLUMN "internal" BOOLEAN NOT NULL DEFAULT false;
UPDATE "AccessZone" SET "internal" = true WHERE "level" >= 2;

-- La manilla vinculada a cada entrada, con su historial (cambios y bajas).
CREATE TABLE "TicketWristband" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "activeKey" TEXT,
    "source" TEXT NOT NULL DEFAULT 'DESK',
    "linkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "linkedById" TEXT,
    "revokedAt" TIMESTAMP(3),
    "revokedById" TEXT,
    "revokeReason" TEXT,

    CONSTRAINT "TicketWristband_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "TicketWristband_sessionId_key_idx" ON "TicketWristband"("sessionId", "key");
CREATE INDEX "TicketWristband_ticketId_idx" ON "TicketWristband"("ticketId");
CREATE UNIQUE INDEX "TicketWristband_sessionId_activeKey_key" ON "TicketWristband"("sessionId", "activeKey");
ALTER TABLE "TicketWristband" ADD CONSTRAINT "TicketWristband_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "EventSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TicketWristband" ADD CONSTRAINT "TicketWristband_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "Ticket"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TicketWristband" ADD CONSTRAINT "TicketWristband_linkedById_fkey" FOREIGN KEY ("linkedById") REFERENCES "StaffUser"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "TicketWristband" ADD CONSTRAINT "TicketWristband_revokedById_fkey" FOREIGN KEY ("revokedById") REFERENCES "StaffUser"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Con qué se leyó cada vez en la puerta: la entrada o la manilla (y cuál).
ALTER TABLE "AccessScan" ADD COLUMN "credential" "AccessCredential",
ADD COLUMN "wristbandId" TEXT;
CREATE INDEX "AccessScan_wristbandId_idx" ON "AccessScan"("wristbandId");
ALTER TABLE "AccessScan" ADD CONSTRAINT "AccessScan_wristbandId_fkey" FOREIGN KEY ("wristbandId") REFERENCES "TicketWristband"("id") ON DELETE SET NULL ON UPDATE CASCADE;
