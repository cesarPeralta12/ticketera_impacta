-- El equipo de un cliente: el organizador que es la misma empresa. Sus cuentas trabajan los eventos que iPass le opera a
-- ese cliente, sin tener que pasarlas a iPass.
ALTER TABLE "Client" ADD COLUMN "teamOrganizationId" TEXT;
CREATE INDEX "Client_teamOrganizationId_idx" ON "Client"("teamOrganizationId");
ALTER TABLE "Client" ADD CONSTRAINT "Client_teamOrganizationId_fkey" FOREIGN KEY ("teamOrganizationId") REFERENCES "Organization"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Los que ya existen con el mismo nombre (sin mirar mayúsculas, acentos ni espacios de más) quedan unidos. Si dos
-- organizadores se llaman igual no se adivina: se elige en Clientes.
WITH organizer AS (
    SELECT
        min("id") AS "id",
        translate(lower(btrim(regexp_replace("name", '\s+', ' ', 'g'))), 'áàäâéèëêíìïîóòöôúùüûñ', 'aaaaeeeeiiiioooouuuun') AS "plain"
    FROM "Organization"
    WHERE NOT "isPlatform"
    GROUP BY 2
    HAVING count(*) = 1
)
UPDATE "Client" c
SET "teamOrganizationId" = organizer."id"
FROM organizer, "Organization" owner
WHERE owner."id" = c."organizationId"
    AND owner."isPlatform"
    AND organizer."plain" = translate(lower(btrim(regexp_replace(c."name", '\s+', ' ', 'g'))), 'áàäâéèëêíìïîóòöôúùüûñ', 'aaaaeeeeiiiioooouuuun');
