-- Las fotos subidas desde el panel guardaban la dirección completa, con el dominio de la web de ese momento: al cambiar
-- el dominio quedaron rotas. Se dejan solo con su ruta (/imagenes/<id>), que la web pide a su propio sitio.
-- Solo las fotos que existen en "EventImage": un enlace de otro sitio que también termine en /imagenes/<algo> no se toca.
UPDATE "Event"
SET "imageUrl" = regexp_replace("imageUrl", '^https?://[^/]+(/imagenes/[a-z0-9]+)$', '\1')
WHERE "imageUrl" ~ '^https?://[^/]+/imagenes/[a-z0-9]+$'
  AND substring("imageUrl" from '/imagenes/([a-z0-9]+)$') IN (SELECT "id" FROM "EventImage");
