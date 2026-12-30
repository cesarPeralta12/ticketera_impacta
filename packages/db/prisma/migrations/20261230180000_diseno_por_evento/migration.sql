-- Cada diseño de entrada es de un solo evento: el de uno ya no se ofrece en los demás.
ALTER TABLE "TicketArt" ADD COLUMN "eventId" TEXT;
CREATE INDEX "TicketArt_eventId_idx" ON "TicketArt"("eventId");
ALTER TABLE "TicketArt" ADD CONSTRAINT "TicketArt_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Los que ya existen quedan en el evento cuyos lotes los usan. Si lo usan varios, el primero se queda con el original…
UPDATE "TicketArt" a
SET "eventId" = used."eventId"
FROM (
    SELECT b."artId", min(s."eventId") AS "eventId"
    FROM "PrintBatch" b
    JOIN "EventSession" s ON s."id" = b."sessionId"
    WHERE b."artId" IS NOT NULL
    GROUP BY b."artId"
) used
WHERE used."artId" = a."id";

-- …y cada uno de los otros recibe su copia, para que sus lotes se sigan imprimiendo igual.
INSERT INTO "TicketArt" ("id", "organizationId", "eventId", "name", "mimeType", "data", "createdAt")
SELECT DISTINCT ON (a."id", s."eventId") a."id" || '_' || s."eventId", a."organizationId", s."eventId", a."name", a."mimeType", a."data", a."createdAt"
FROM "PrintBatch" b
JOIN "EventSession" s ON s."id" = b."sessionId"
JOIN "TicketArt" a ON a."id" = b."artId"
WHERE a."eventId" <> s."eventId";

UPDATE "PrintBatch" b
SET "artId" = a."id" || '_' || s."eventId"
FROM "EventSession" s, "TicketArt" a
WHERE s."id" = b."sessionId"
    AND a."id" = b."artId"
    AND a."eventId" <> s."eventId";
