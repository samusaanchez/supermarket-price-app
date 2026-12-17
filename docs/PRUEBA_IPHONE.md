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
   Después permite el acceso y fotografía solo el ticket ficticio. Comprueba
   la vista previa, la subida, el OCR, la sucursal y el guardado de los dos
   importes. No se necesita permiso de micrófono para una foto.
3. Repite con JPEG y HEIC procedentes del teléfono. Anota los formatos que
   genera el selector y si el OCR puede leerlos; no registres la foto, los
   metadatos o el token. Si el OCR no puede leer un formato, comprueba que se
   pueda seguir revisando las líneas manualmente. No des por válida la prueba
   HEIC en el simulador: [el selector documenta esa limitación][picker].
4. Comprueba que la foto del ticket solo está disponible en la sesión de
   prueba de su dueño. Que el selector no solicite todos los metadatos **no**
   significa que el archivo esté limpio. No uses una foto real como imagen
   pública de catálogo hasta verificar la eliminación de esos metadatos.

[picker]: https://pub.dev/packages/image_picker
