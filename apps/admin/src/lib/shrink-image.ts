/**
 * Achica una imagen en el navegador y la pasa a JPG: entra bajo el tope del servidor aunque venga directo de la cámara,
 * y pierde los datos ocultos del archivo (como la ubicación donde se sacó). Si con menos calidad no alcanza, baja también
 * el tamaño. Falla si el navegador no puede leer la imagen.
 */
export async function shrinkImage(file: Blob, { maxSide, maxBytes }: { maxSide: number; maxBytes: number }): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    for (const side of [maxSide, maxSide * 0.7, maxSide * 0.45]) {
      const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const ctx = canvas.getContext("2d")!;
      // JPG no tiene transparencia: lo transparente de un PNG queda blanco (no negro).
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      for (const quality of [0.85, 0.72, 0.6]) {
        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
        if (blob && blob.size <= maxBytes) return blob;
      }
    }
  } finally {
    bitmap.close();
  }
  throw new Error("La imagen sigue siendo muy pesada.");
}
