# Tu tienda en tu propio dominio

Guía para el comercio. Con ella tu tienda abre en tu dirección, por ejemplo `www.mitienda.pe`, en lugar de la
dirección de la plataforma. Necesitas el módulo de **marca blanca** y acceso al panel donde administras tu
dominio (Cloudflare, GoDaddy, Punto.pe u otro).

## Antes de empezar

- **Usa un subdominio**, como `www.mitienda.pe` o `tienda.mitienda.pe`. El dominio «desnudo» (`mitienda.pe`)
  depende de que tu proveedor admita registros especiales y es más difícil de conectar.
- **El dominio tiene que ser tuyo.** No se aceptan direcciones de la plataforma.
- **Si otro comercio lo reservó y no lo verificó**, queda libre después de 7 días. Si ya lo verificó, escribe
  a soporte.

## Paso 1 · Escribe tu dominio

En **Tiendas**, edita tu tienda y escribe el dominio sin `https://` ni barras: `www.mitienda.pe`.

## Paso 2 · Publica el registro de verificación

En **Configuración → Dominio** pulsa **Generar registro**. Verás dos datos:

| Tipo | Nombre | Valor |
|---|---|---|
| TXT | `_ebim-verify.www.mitienda.pe` | el código que muestra la pantalla |

Cómo crearlo según tu proveedor:

- **Cloudflare:** DNS → *Records* → *Add record*. Elige el tipo **TXT**. En *Name* escribe
  `_ebim-verify.www`; Cloudflare agrega el dominio solo. En *Content* pega el código y guarda.
- **GoDaddy:** *Mis productos* → tu dominio → *DNS* → *Agregar*. Elige el tipo **TXT**. En *Nombre* escribe
  `_ebim-verify.www`, en *Valor* el código, y deja el TTL en 1 hora.
- **Punto.pe** (o un registrador que administra el DNS de tu `.pe`): busca la zona DNS o «Registros DNS» y
  agrega un registro **TXT** con el nombre `_ebim-verify.www` y el código como valor. Si tu `.pe` usa los
  servidores DNS de otro proveedor, como Cloudflare, crea el registro allí.

Después pulsa **Verificar ahora**. Si todavía no aparece, espera unos minutos y vuelve a intentarlo: la pantalla
deja una comprobación cada 10 segundos.

## Paso 3 · Conecta el sitio

Cuando el dominio aparezca como **verificado**, el equipo de EBIM lo da de alta en el hosting. En
**Configuración → Dominio** verás dos registros nuevos, normalmente **CNAME**: uno valida el certificado
HTTPS y el otro apunta tu dominio a la tienda. Créalos igual que el TXT.

- **Cloudflare:** desactiva el proxy, la nube naranja, en esos registros. Déjalos en «Solo DNS» o el
  certificado no se valida.
- Con **Comprobar registros** ves cuáles ya están publicados.

Cuando el hosting confirme el certificado, tu tienda abre en `https://www.mitienda.pe`. Los correos de pedidos,
de carrito abandonado y de novedades enlazan a tu dominio, y el sitemap también. Quien entre por la dirección
anterior de la plataforma llega a la misma página en tu dominio, y los buscadores indexan tu dominio, no el de
la plataforma.

## Cuánto tarda

- **El TXT:** de unos minutos a 1 hora. Algunos proveedores tardan hasta 24 horas.
- **El certificado HTTPS:** de 15 minutos a unas horas después de publicar los CNAME.

## Si algo falla

| Lo que ves | Qué revisar |
|---|---|
| «No encontramos el registro» | El nombre exacto (`_ebim-verify.` + tu dominio). Algunos paneles agregan el dominio solo y queda duplicado (`_ebim-verify.www.mitienda.pe.mitienda.pe`). |
| «El valor no coincide» | Que pegaste el código completo, sin espacios ni comillas extra. |
| «Ese dominio pertenece a la plataforma» | Usa tu propio dominio. |
| «Otro comercio lo está verificando» | Si es tuyo, espera la fecha que indica el mensaje o escribe a soporte. |
| El certificado no se valida (Cloudflare) | Desactiva el proxy (nube gris) en los CNAME. |
| Te llegó «Tu dominio dejó de apuntar a la tienda» | Alguien cambió o borró los CNAME, o cambiaste de proveedor DNS. Vuelve a crearlos antes de 7 días o la tienda dejará de abrir en tu dominio. |

## Lo que conviene saber

- **El TXT de verificación** lo puedes borrar después de verificar; no se vuelve a exigir.
- **Los CNAME de conexión no los borres**: se comprueban cada día.
- **Recuperar la contraseña y confirmar la cuenta** se abren, por ahora, en la dirección de la plataforma. Es
  una medida de seguridad mientras terminamos el inicio de sesión desde tu dominio.
