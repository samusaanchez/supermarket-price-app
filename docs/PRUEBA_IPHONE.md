# Prueba del flujo de tickets en iPhone

La prueba física queda pendiente. El navegador de escritorio validó la subida
con galería, el OCR y la confirmación de un ticket sintético contra un backend
y PostgreSQL desechables. También confirmó que, si la API guarda y se pierde
solo su respuesta, la interfaz pide comprobar el estado y no repite el POST.
Eso no verifica la cámara, la fototeca, Safari ni el empaquetado de iOS.

## Antes de instalar

- Usa un iPhone de prueba y una compilación firmada, sin publicarla. No uses
  una cuenta, un ticket ni una base de datos personales.
- Indica explícitamente `--dart-define=API_ORIGIN=https://…`, con el origen
  de la API de pruebas, sin ruta y con un certificado aceptado por el iPhone.
  `localhost` en un iPhone apunta al teléfono; no es la dirección del equipo
  donde se ejecuta la API. No relajes la seguridad de transporte de iOS.
- Usa `backend/test/ticket-synthetic.png` para la galería y una impresión de
  esa imagen para la cámara. Los importes esperados son 1,29 € y 2,15 €.

## Qué verificar y anotar

1. En una instalación limpia, abre la galería. Cancela primero y comprueba
   que nada se suba. Vuelve y elige el PNG. Comprueba la vista previa y la
   subida. El selector no solicita los metadatos completos de la imagen.
2. Abre la cámara. Deniega el permiso y comprueba que la app sigue operativa.
   Comprueba que muestra un aviso sin detalles internos y que puedes abrir la
   galería después. Vuelve desde Ajustes sin cambiar el permiso y comprueba que
   no se abre sola. Después permite el acceso desde Ajustes y vuelve a pulsar
   **Cámara**; si iOS reinicia la app, vuelve al flujo desde el inicio. Fotografía
   solo el ticket ficticio. Comprueba
   la vista previa, la subida, el OCR, la sucursal y el guardado de los dos
   importes. No se necesita permiso de micrófono para una foto.
3. Repite con copias ficticias en JPEG y HEIC. Anota por separado el tipo
   original, el tipo enviado en el campo `foto`, si la API acepta la subida,
   y si el OCR obtiene los dos importes. La app envía los bytes que devuelve
   el selector y, para el tipo, usa el que indica el selector o lo deduce de
   la extensión. Que una foto HEIC original se suba no demuestra que la API
   recibiera HEIC. Si no se puede comprobar el formato recibido sin guardar
   la foto, anótalo como no comprobado. No registres fotos, metadatos ni el
   token. Si el OCR no puede leer un formato, comprueba que se pueda seguir
   revisando las líneas manualmente. No des por válida la prueba HEIC en el
   simulador: [el selector documenta esa limitación][picker].
4. Cierra la pantalla del ticket y vuelve a abrirlo desde la lista. Comprueba
   que su foto privada se carga después, por separado de la vista previa y del
   OCR. Comprueba que solo está disponible en la sesión de prueba de su dueño.
   Que el selector no solicite todos los metadatos **no** significa que el
   archivo esté limpio. No uses fotos reales para probar el catálogo.

[picker]: https://pub.dev/packages/image_picker

## Safari en un iPhone físico (versión web)

Esta prueba también queda pendiente. WebKitGTK de escritorio no cuenta como
Safari en iOS. Usa la web y la API de pruebas por HTTPS, con certificados que
el iPhone acepte y una cuenta ficticia. Anota la versión de iOS y el resultado
como comprobado, fallido o no comprobado. No guardes imágenes, tokens,
identificadores ni metadatos del archivo.

- **Selector y cancelación.** Abre el selector de la web, cancela y comprueba
  que no aparece un ticket nuevo en la lista. Vuelve a abrirlo y elige
  `backend/test/ticket-synthetic.png`. Anota por separado si ves la vista
  previa, si aparece el ticket
  y si el OCR devuelve los importes esperados de 1,29 € y 2,15 €. La vista
  previa no demuestra que el servidor haya recibido la imagen. Una subida
  correcta tampoco demuestra qué formato llegó al servidor.
- **Volver tras guardar.** En la sucursal de prueba, confirma una sola vez.
  Usa Atrás y Adelante en Safari sin pulsar de nuevo el botón de confirmar.
  Si la navegación sale de esa pantalla, vuelve a la lista desde la app.
  Anota si el ticket aparece una sola vez como completado. Para afirmar que
  no se duplicó la escritura, comprueba en la base de pruebas que se añadió
  una fila de historial por cada línea confirmada, sin registrar su contenido.
  Si no puedes consultar ese total, la comprobación del servidor queda
  pendiente.

## Ubicación del mapa

Abre el mapa sin pulsar **Centrarme**: no debe pedir ubicación. Pulsa el botón,
deniega primero el permiso y comprueba que puedes seguir moviendo el mapa.
Después concede el permiso de uso y comprueba que centra la ubicación, incluso
si eliges una ubicación aproximada. La app pide una posición puntual, no hace
seguimiento en segundo plano ni envía la posición al backend para centrar el
mapa. Las teselas externas representan la zona visible del mapa.

Se probó en Chrome con ubicación simulada y las teselas externas bloqueadas:
cero solicitudes de ubicación al abrir, una denegada y otra permitida al
pulsar. En iOS solo se declara `NSLocationWhenInUseUsageDescription`. Queda por
comprobar el binario en Xcode y en el iPhone físico; el `Package.swift` de
`geolocator_apple` 2.3.14 fijado en este proyecto no aplica el flag de permiso
siempre de Swift Package Manager descrito en la documentación actual del plugin.
