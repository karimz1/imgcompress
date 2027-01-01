import { esMX } from "./es-MX";
import type { TranslationSchema } from "../types";

export const es: TranslationSchema = {
  ...esMX,
  page: {
    ...esMX.page,
    subtitle: "Herramienta de compresión de imágenes",
  },
  langSwitcher: {
    ariaLabel: "Seleccionar idioma",
  },
  aiRemove: {
    title: "Borrado IA",
    hint: "Selecciona un área alrededor del objeto. Borrado IA conserva los detalles cercanos y rellena solo la selección.",
    presetLabel: "Modo de borrado",
    presets: {
      logo: "Quitar logotipo",
      watermark: "Quitar marca de agua",
      text: "Quitar texto",
      object: "Quitar objeto",
      person: "Quitar persona",
    },
    presetHints: {
      logo: "Margen ajustado para bordes de logotipos y sombras.",
      watermark: "Procesamiento en resolución nativa para marcas de agua largas.",
      text: "Margen mínimo para mantener nítidos los detalles cercanos.",
      object: "Margen equilibrado y fusión suave para objetos cotidianos.",
      person: "Margen y contexto más amplios para siluetas y sombras.",
    },
    processing: "Eliminando selección...",
    processingHint: "El procesamiento de alta calidad se ejecuta localmente en CPU y puede tardar un momento.",
    cancel: "Cancelar Borrado IA",
    preview: "Vista previa completa",
    save: "Descargar PNG editado",
    discard: "Descartar resultado",
  },
};
