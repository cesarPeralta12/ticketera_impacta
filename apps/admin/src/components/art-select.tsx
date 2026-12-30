/**
 * Diseño de fondo de las entradas impresas: viene elegido el último que se subió. La `key` lo vuelve a elegir al subir
 * otro sin recargar la página; sin ella seguía el anterior (o «Sin diseño») y las entradas salían en blanco.
 */
export function ArtSelect({ name, arts }: { name: string; arts: { id: string; name: string }[] }) {
  const latest = arts[0]?.id ?? "";
  return (
    <select key={latest} name={name} defaultValue={latest} className="field">
      <option value="">Sin diseño (blanco)</option>
      {arts.map((a) => (
        <option key={a.id} value={a.id}>
          {a.name}
        </option>
      ))}
    </select>
  );
}
