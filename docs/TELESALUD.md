# Telesalud (consulta por video)

Flujo: `apolofarmacia.com.mx/consulta` → datos → preguntas de alarma → consentimientos → médico ahora o cita →
videollamada → nota y receta firmada → paquete o carrito → pago → envío.

## Piezas
| Parte | Dónde |
|---|---|
| Página pública | `site/pages/consulta.html`, `site/assets/consulta.js` |
| Pantallas del paciente (web y app) | `site/assets/telesalud.js` (`ApoloTele.montar`), sección `telesalud` de `public/customer-app` |
| Médico | `src/components/doctor/DoctorTelesalud.jsx`, `TeleLlamada.jsx`, `src/components/telesalud/TeleContext.jsx` |
| Alta de médicos | `/registro-medico#i=<invitación>` (`src/pages/RegistroMedicoPage.jsx`) |
| Admin | `/admin/telesalud?ver=consultas|medicos|paquetes|videos|mensajes|pagos|suscripciones|ajustes` |
| Empaque y envío | `/admin/orders` y `/empaque` (`PedidosTelesalud.jsx`) |
| Servidor | edge function `telesalud` (único acceso a las tablas `tele_*`) |
| Tareas | pg_cron `tele-despacho` (10 s), `tele-mantenimiento` (10 min), `tele-limpia-bitacora` (diaria) |

## Reglas
- Aviso a médicos en línea por turnos cada 30 s; a los 3 min la consulta pasa a `sin_medico`, se ofrece cita y se avisa al admin.
- Un médico ve solo a sus pacientes y a los pacientes en espera que nunca han tenido médico (RLS + función).
- El paquete con medicamentos exige receta firmada de esa consulta. El médico nunca ve la tarjeta.
- Precios de paquetes: nunca en anuncios ni en `/consulta`.
- Pago: Stripe, API fijada en `2026-09-30.endive`, solo tarjeta (`allowed_payment_method_types`). `payment_method_types` ya no se acepta.
- Renovación: casilla sin marcar, texto completo junto a ella, aviso 5 días antes, cancelación inmediata; solo si la receta sigue vigente en el siguiente cobro.
- Devolución total antes del envío; después no hay en medicamentos.
- Los nombres de inventario traen espacios de más: compararlos normalizados (`plano`).
- Enlaces: `n.` (navegador que llenó el formulario, ve solo esa visita) y `c.` (solo por correo, ve el historial y puede ligar una cuenta).
- Sin grabación. La transcripción (texto) requiere el ajuste, el permiso del paciente y el plan de pago de Daily.
- WhatsApp a médicos: secretos `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_ID`; plantilla `paciente_en_espera` (es_MX). Apagado hasta tenerlos.
- Meta pixel (1576151074275630, en Ajustes): solo PageView y Lead, con cookies aceptadas y nunca en enlaces privados. Se manda como imagen con dirección fija; `fbevents.js` NO se carga y la CSP lo bloquea, porque sus eventos y coincidencias automáticas se controlan desde Meta. Todos los parámetros (utm, motivo, fbclid) se quitan de la dirección; los utm se guardan solo en `tele_leads.origen`.
- e.firma: la llave y la contraseña se quedan en el navegador; el servidor recibe la firma y la verifica. No se valida la cadena del SAT ni OCSP.

## Videoconsulta de pago anterior
Oculta en la app del paciente con `PAID_VIDEO_ENABLED = false` (`public/customer-app/js/app.js`); con `true` vuelve. No se borró nada: las citas por video ya agendadas se ven y se abren en Mis citas, y la cita en persona sigue igual.

## Para revisión del responsable sanitario
1. Aviso de privacidad v4 (datos de salud, telesalud, proveedores).
2. Consentimiento de teleconsulta, transcripción y firma electrónica.
3. Pacientes de 12 a 17 años con tutor presente (apagado).
4. Antibióticos con receta electrónica en pedidos en línea (apagado).
5. Pago por consulta y comisión a médicos (LGS, conflicto de interés; interruptor en Ajustes).
6. Productos, textos y precios de los paquetes.
7. Permiso o aviso de publicidad ante COFEPRIS (LGS 310, RLGSMP 40 y 79).
8. Registro sanitario y cadena de frío de los péptidos.

## Pruebas
`tools/sql-tests/telesalud.sql` trae su propio `begin` / `rollback`; no se los quites: sin ellos deja usuarios, pedidos y ventas falsas en producción.
