# Telesalud (consulta por video)

Flujo: `apolofarmacia.com.mx/consulta` → contacto → motivo (del anuncio, con extras opcionales) → datos y consentimientos → médico ahora o cita →
videollamada → nota y receta firmada → paquete o carrito → pago → envío.

## Piezas
| Parte | Dónde |
|---|---|
| Página pública | `site/pages/consulta.html`, `site/assets/consulta.js`; medición propia: `site/assets/medida.js` |
| Pantallas del paciente (web y app) | `site/assets/telesalud.js` (`ApoloTele.montar`), sección `telesalud` de `public/customer-app` |
| Médico | `src/components/doctor/DoctorTelesalud.jsx`, `TeleLlamada.jsx`, `src/components/telesalud/TeleContext.jsx` |
| Alta de médicos | `/registro-medico#i=<invitación>` (`src/pages/RegistroMedicoPage.jsx`) |
| Admin | `/admin/telesalud?ver=consultas|medicos|paquetes|videos|mensajes|pagos|suscripciones|ajustes` |
| Empaque y envío | `/admin/orders` y `/empaque` (`PedidosTelesalud.jsx`) |
| Servidor | edge function `telesalud` (único acceso a las tablas `tele_*`) |
| Tareas | pg_cron `tele-despacho` (10 s), `tele-mantenimiento` (10 min), `tele-limpia-bitacora` (diaria) |

## Reglas
- Aviso a médicos en línea por turnos cada 30 s; a los 3 min la consulta pasa a `sin_medico`, se ofrece cita y se avisa al admin.
- **`/consulta`: primero el horario**. Orden: día y hora (motivo elegido desde el anuncio) → nombre, celular y correo → `reservar` guarda la solicitud (`agendada` + `por_confirmar` + `datos_pendientes`), avisa a administradores y manda el enlace al paciente → datos, consentimientos y firma (`iniciar` con `t`). Irse en el último paso no pierde la cita. Elegir horario sin dejar contacto no guarda nada. Con `datos_pendientes` no hay sala de espera ni video: lo impiden el servidor y la restricción `tele_consults_datos_antes_de_video`. `intento` (uuid del navegador) evita duplicados si se corta internet. Los horarios se piden en el HTML (`window.APOLO_INICIO`, acción `inicio`).
- **Primera pantalla de /consulta**: dos botones, sin campos. La línea bajo ellos (18 años o más y Aviso de privacidad) se repite donde se piden datos y queda en `tele_leads.acepto_at` y `aviso_version`; no sustituye los consentimientos de salud del último paso.
- **«Ver doctor ahora»** (`tele_fila`): cada toque crea una entrada anónima, haya o no médico conectado: hora y motivo según el anuncio (`utm_campaign`). El nombre es opcional y se borra a las 24 h. La pestaña avisa cada 5 s (`fila_estado`); al salir (`fila_salir`) o tras 45 s sin señal deja de verse. El médico la ve en su panel (suena si está en línea) y la toma con «Atender» (`dr_fila`); el paciente deja contacto, datos y consentimientos y le suena primero a ese médico. Sin médico en 3 minutos: nombre y celular, que quedan en «Por llamar» con la marca «Quiere consulta ahora» y se avisa a los administradores por correo. Estados: `esperando`, `salio`, `tomada`, `agotada` (3 minutos), `datos`. Admin > Telesalud > Consultas muestra «En la fila ahora»; los conteos están en Embudo, sin pruebas ni a quien rechazó cookies (`sin_medir`).
- **«Ver doctor más tarde»**: 1) nombre y celular (`lead`, se guarda al enviarlos), 2) día y hora, 3) correo y motivo (`reservar` con el id del contacto), 4) datos del paciente y consentimientos de salud. Quien no elige horario sale en «Por llamar». El Lead de Meta sale una vez, al guardar el contacto; nunca por entrar a la fila.
- **Recordatorios por Messenger** (`tele_msj`, función `messenger` y `telesalud/mensajes.ts`): el primer mensaje lo manda la respuesta automática de Meta, nunca nosotros. `messenger` recibe el webhook (token de verificación y `X-Hub-Signature-256`), reduce cada evento a persona, tipo y hora, y no guarda texto. Reloj: `inicio_at` (último mensaje antes de que conteste la Página, o chat abierto del formulario, que también se reconoce por la respuesta automática con el enlace a /consulta). `tele_msj_cron` corre cada 5 minutos; `tele_msj_reclama` marca antes de enviar, así que un fallo puede perder un recordatorio pero no repetirlo. De 10 pm a 8 am se pasa a las 8 am si cabe en 24 h; si no, se omite. Una vez por persona. Se cancelan si escribe, pide ALTO o usa el enlace (`r=` + clave + 1 o 2) para fila, datos o cita. **Límite**: quien pide cita con el primer enlace de Meta, sin clave, no se puede reconocer. El id del chat se borra a las 48 h; queda su hash. Llaves solo en secretos: `MESSENGER_APP_SECRET`, `MESSENGER_PAGE_TOKEN`, `MESSENGER_VERIFY_TOKEN`. Prueba: escribir PRUEBA APOLO a la Página y usar Admin > Telesalud > Ajustes. El interruptor no enciende sin llaves y prueba.
- **Medición propia** (`tele_eventos`, Admin > Telesalud > Embudo): 15 pasos, de abrir la página a paquete pagado. Pasos 1 a 3, 5 y 6: eventos anónimos con un id al azar por pestaña; la primera señal sale del primer script del HTML (`PRIMERO` en `tools/build-site.mjs`). Paso 4: `tele_leads`, una persona por celular. Pasos 7 a 15: `tele_consults` y `tele_orders`. Una visita a la página actual empieza con `vista/inicio`; las de la anterior (horarios primero) con `vista/pagina` y solo salen resumidas. No se cuentan los errores de los scripts que inyectan Facebook e Instagram (sin nombre de archivo o `navigation_performance_logger`). Las dos partes no se ligan entre sí; el dispositivo de la solicitud va en `tele_leads.origen`. Se guarda: pasos, toques, campos empezados y terminados, intentos de envío, profundidad, tiempo a la vista, errores, carga, tipo de dispositivo, Facebook/Instagram o navegador normal, dominio de origen y si ya había venido. Nunca lo que se escribe, ni IP, ni el nombre completo del navegador. Solo escribe la función `telesalud` (acción `evento`). «Rechazar» la apaga y borra lo que esa pestaña había enviado (queda solo el conteo del rechazo). Se detiene en el portal privado. Para probar: `/consulta?prueba=1` (marca todo como prueba y no avisa a Meta). Un botón nuevo dentro de `#telesalud` lleva `data-ev="nombre_fijo"` y su etiqueta en `EmbudoPagina.jsx`.
- **Seguimiento de la farmacia** (`tele_consults.gestion`): llamado, no contestó, confirmado, asistió o no asistió, con un toque en Admin > Consultas. Es interno: no avisa al paciente ni confirma la cita (eso se hace asignando médico). `correo_admin` y `correo_paciente` dicen si el proveedor aceptó los primeros correos.
- **Citas sin médico** (`tele_settings.modo_sin_medico`, interruptor en Ajustes; encendido el 28 dic 2026 para medir interés): `/consulta` corre completa, «Ver a un médico ahora» registra el toque (`toco_ahora_at`) y lleva a elegir horario, sin sala de espera. Horarios: `sin_medico_desde/hasta/dias`, cada 30 min, una solicitud por horario. La solicitud queda `agendada` + `por_confirmar`, sin médico y SIN fila en `appointments`: no hay recordatorio ni entrada a la llamada. Al asignarle un médico aprobado en Admin (`tele_confirmar_cita`) se vuelve cita normal y el paciente recibe el enlace. Cada cita avisa por correo a todos los admins con nombre, teléfono, horario y motivo. Con el interruptor apagado todo vuelve a lo normal; las solicitudes pendientes siguen por confirmar.
- **Seguimiento obligatorio**: la nota de telesalud no se guarda sin cita de seguimiento (`dr_seguimiento` → `tele_agendar_seguimiento`; disparador `tele_exige_seguimiento` en `consulta_notes` y `appointments`). Es otra fila de `tele_consults` con `seguimiento_de`, del mismo médico, ya confirmada aunque esté encendido el modo sin médico. El correo sale al cerrar la consulta (o lo manda el cron). No cuenta en el interés por anuncio. El permiso de transcripción no se hereda. El cierre automático de borradores a las 24 h sigue funcionando sin seguimiento (NOM-004); la siguiente versión de la nota lo pide. La consulta en sucursal no cambia.
- Signos vitales opcionales en telesalud (NOM-004 6.2.2, «según se considere necesario»); edad, talla y peso se precargan y la nota dice si vienen del expediente.
- Ficha del médico: `dr_ficha` (una vez por consulta). Paquetes: una pestaña por motivo con los 3, también inactivos y con la razón; nunca hay uno preseleccionado.
- **Paquetes de peso**: 1 = consulta mensual, plan de alimentación y plan de ejercicio (sin productos ni receta). 2 = lo mismo y suplementos en existencia; el médico confirma que son adecuados (`confirmar_suplementos`, queda la hora en `tele_orders.suplementos_confirmados_at`). 3 = más Wegovy (semaglutida), con receta y cadena de frío; inactivo hasta tener precio (`precio` nulo) y producto.
- **Paquete sin productos** (`esServicio`): se paga sin código postal ni dirección, queda en `entrega = 'servicio'` (no sale en empaque), se renueva sin dirección y el paciente puede pedir su devolución durante 7 días; después la hace un administrador.
- Interés por anuncio (`tele_embudo`): personas por `utm_campaign`, sin las marcadas `es_prueba`.
- Motivo: `consulta.js` lo lee de `motivo`, `utm_campaign` o `utm_content` (palabras en `CLAVES`; p. ej. peso, cabello, gripe, presion, masculina, acne) y lo deja elegido, fácil de cambiar; los demás se ofrecen como extras (`tele_consults.adicionales`) con los datos del paciente. Sin parámetro, se pide antes de enviar. Enlace para la pantalla final del formulario de Meta: `https://apolofarmacia.com.mx/consulta?utm_source=facebook&utm_medium=lead_form&utm_campaign=cabello`.
- No hay cuestionario de síntomas (decisión de Cody, 28 dic 2026): solo la línea del 911 y la edad mínima. `respuestas` y `tele_offers.preguntas` quedan por historial.
- Paquetes y estudios se recomiendan solo con médico y paciente dentro de la sala: el servidor lo confirma con la presencia de Daily (`enLlamada`) y si no, responde `SIN_LLAMADA`. El paciente los ve sobre el video; nunca en «Tu médico está listo» ni en su portal mientras la consulta sigue abierta. Si no pagó, los encuentra después en Mi paquete.
- Un médico ve solo a sus pacientes y a los pacientes en espera que nunca han tenido médico (RLS + función).
- El paquete con medicamentos exige receta firmada de esa consulta. El médico nunca ve la tarjeta.
- Precios de paquetes: nunca en anuncios ni en `/consulta`.
- Pago: Stripe, API fijada en `2026-09-30.endive`, solo tarjeta (`allowed_payment_method_types`). `payment_method_types` ya no se acepta.
- Renovación: casilla sin marcar, texto completo junto a ella, aviso 5 días antes, cancelación inmediata; solo si la receta sigue vigente en el siguiente cobro.
- Devolución total antes del envío; después no hay en medicamentos.
- Los nombres de inventario traen espacios de más: compararlos normalizados (`plano`).
- Enlaces: `n.` (navegador que llenó el formulario, ve solo esa visita) y `c.` (solo por correo, ve el historial y puede ligar una cuenta).
- Sin grabación. La transcripción (texto) requiere el ajuste, el permiso del paciente y un plan de pago de Daily. Si Daily la rechaza, el médico ve «La transcripción no está disponible» y la consulta sigue.
- Los interruptores de Ajustes no dependen de la revisión sanitaria (decisión de Cody, 28 dic 2026); la lista queda como registro. Si se apaga «Atender de 12 a 17 años», quitar esa frase de `site/pages/consulta.html`.
- Antibióticos en línea: solo de una receta firmada y vigente de la consulta, y una sola vez por receta.
- WhatsApp a médicos: secretos `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_ID`; plantilla `paciente_en_espera` (es_MX). Sin los secretos no se envía nada, aunque el interruptor esté encendido.
- Meta pixel (`PIXEL_META` en `tools/build-site.mjs`): solo PageView y Lead, salvo que se toque «Rechazar» (decisión de Cody, 28 dic 2026; dicho en el aviso de cookies y en el aviso de privacidad v6). PageView sale del primer script de la página, antes de cargar lo demás. Nunca en enlaces privados ni con `?prueba=1`. Se manda como imagen con dirección fija; `fbevents.js` NO se carga y la CSP lo bloquea, porque sus eventos y coincidencias automáticas se controlan desde Meta. Todos los parámetros (utm, motivo, fbclid) se quitan de la dirección; los utm se guardan solo en `tele_leads.origen`.
- e.firma: la llave y la contraseña se quedan en el navegador; el servidor recibe la firma y la verifica. No se valida la cadena del SAT ni OCSP.

## Videoconsulta de pago anterior
Oculta en la app del paciente con `PAID_VIDEO_ENABLED = false` (`public/customer-app/js/app.js`); con `true` vuelve. No se borró nada: las citas por video ya agendadas se ven y se abren en Mis citas, y la cita en persona sigue igual.

## Para revisión del responsable sanitario
1. Aviso de privacidad v6 (datos de salud, telesalud, proveedores).
2. Consentimiento de teleconsulta, transcripción y firma electrónica.
3. Pacientes de 12 a 17 años con tutor presente (encendido el 28 dic 2026, revisión pendiente).
4. Antibióticos con receta electrónica en pedidos en línea (encendido el 28 dic 2026, revisión pendiente).
5. Pago por consulta y comisión a médicos (LGS, conflicto de interés; interruptor en Ajustes).
6. Productos, textos y precios de los paquetes.
7. Permiso o aviso de publicidad ante COFEPRIS (LGS 310, RLGSMP 40 y 79).
8. Registro sanitario y cadena de frío de los péptidos.
9. Se quitaron las preguntas de alarma antes de la consulta: el médico debe descartar urgencias al iniciar la llamada. El aviso v5 ya no menciona el cuestionario.

## Pruebas
`tools/sql-tests/telesalud.sql` trae su propio `begin` / `rollback`; no se los quites: sin ellos deja usuarios, pedidos y ventas falsas en producción.
