# Atril · app de partituras

Atril es una app para organizar y leer partituras. Puedes crear setlists, importar PDF e imágenes y anotar mientras tocas, y el original nunca se pierde.

- **Instalar (Android):** https://melvinfranco99.github.io/atril-partituras/
- **Versión web:** https://melvinfranco99.github.io/atril-partituras/app/

## Funciones

- **Setlists**: crear, renombrar, duplicar y eliminar. Las partituras se reordenan arrastrándolas, y se pueden **copiar o mover** entre setlists, de una en una o varias a la vez.
- **Importar PDF e imágenes** (JPG, PNG, WebP…). Si importas varias imágenes, puedes unirlas en una sola partitura.
- **Dos modos de lectura**:
  - *continuo*: la partitura se desliza hacia abajo, como un PDF;
  - *libro*: se pasa de hoja en hoja, con una o dos páginas a la vez.
- **Zoom** ampliando y reduciendo: se pellizca la pantalla, se usa Ctrl + rueda o los botones.
- **Anotación en directo**: lápiz, marcador, subrayado recto, línea, texto (fuente, tamaño, negrita, cursiva), símbolos musicales (dinámicas, indicaciones, digitaciones), borrador, seleccionar/mover, deshacer/rehacer. Hay 10 colores más un selector libre.
- **Original + editada**: al editar una partitura original, los cambios se guardan automáticamente en una copia «(editada)» del mismo setlist. Puedes eliminar cualquiera de las dos.
- **Editar páginas**: recortar con asas, quitar márgenes automáticamente, girar, voltear en horizontal y vertical, y cambiar el tamaño del contenido (40–200 %). Los cambios se aplican a una página o a todas.
- **Gestor de páginas**: reordenar, duplicar, eliminar, añadir páginas de otro PDF o imagen, o añadir páginas en blanco.
- **Exportar a PDF** con las anotaciones, y **copia de seguridad / restauración** de toda la biblioteca en un `.zip`.
- **Pedales Bluetooth** y teclado (← → AvPág RePág Espacio). La pantalla se mantiene encendida y hay un modo noche.

Todos los datos se guardan en el dispositivo, en IndexedDB.

## Desarrollo

```bash
npm install
npm run dev          # servidor de desarrollo
npm run build        # compila la web en dist/
npm run android      # compila y sincroniza con el proyecto Android (Capacitor)
```

## Publicación

Cada `push` a `main` lanza el workflow `.github/workflows/build.yml`, que:

1. compila la web y el APK firmado (`versionCode` = número de ejecución);
2. publica el APK como *release* `v1.0.N` (`atril.apk`);
3. despliega en GitHub Pages la web de instalación (`site/`) y la versión web (`/app/`).

El APK se firma con los secretos del repositorio `ATRIL_KEYSTORE_B64`, `ATRIL_KEYSTORE_PASSWORD`, `ATRIL_KEY_ALIAS` y `ATRIL_KEY_PASSWORD`. La clave **no** está en el repositorio. Guarda una copia de seguridad de ella: sin la misma clave, Android no deja instalar las actualizaciones encima de la versión anterior.
