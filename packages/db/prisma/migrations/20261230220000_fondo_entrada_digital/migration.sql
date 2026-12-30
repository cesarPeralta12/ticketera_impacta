-- Fondo de la entrada digital: uno para todas las entradas del evento y, si se quiere, otro por sección.
CREATE TABLE "TicketBackground" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "sectionId" TEXT,
    "mimeType" TEXT NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "data" BYTEA NOT NULL,
    "validFrom" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TicketBackground_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "TicketBackground_eventId_idx" ON "TicketBackground"("eventId");

ALTER TABLE "TicketBackground" ADD CONSTRAINT "TicketBackground_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TicketBackground" ADD CONSTRAINT "TicketBackground_sectionId_fkey" FOREIGN KEY ("sectionId") REFERENCES "Section"("id") ON DELETE CASCADE ON UPDATE CASCADE;
