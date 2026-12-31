import { fechaHora } from '@/lib/telesalud';

const TIPOS = [['confirmacion', 'Confirmación'], ['medico', 'Médico asignado'], ['24h', '24 horas antes'], ['1h', '1 hora antes'], ['5min', '5 minutos antes']];
const DIA = 864e5;
// Why there is no email of this kind yet, for the time and doctor the visit has now.
const sinEnvio = (c, tipo) => {
  const hora = Date.parse(c.programada); const falta = hora - Date.now();
  if (c.es_prueba) return 'No se envía: es prueba';
  if (c.estado === 'cancelada') return 'No se envió: cita cancelada';
  const tarde = (ms) => [c.hora_fijada_at, c.medico_fijado_at].some((x) => x && Date.parse(x) > hora - ms);
  if (falta > 0 && tipo !== 'confirmacion' && c.por_confirmar) return 'Falta asignar médico';
  if (tipo === '24h' && tarde(DIA)) return 'No aplica: quedó lista con menos de 24 horas';
  if (tipo === '1h' && tarde(DIA / 24)) return 'No aplica: quedó lista con menos de 1 hora';
  if (falta <= 0 || ['confirmacion', 'medico'].includes(tipo) || (tipo === '24h' && falta < DIA - 20 * 60000)) return 'Sin registro';
  return 'Programado';
};
const TEXTO = { enviando: 'Sin confirmar', fallo: 'No salió', sin_correo: 'No tiene correo' };
const Dato = ({ x, c, tipo }) => !x ? <span className="text-slate-500">{sinEnvio(c, tipo)}</span>
  : <span className={x.estado === 'enviado' ? 'text-emerald-800' : 'font-medium text-red-700'}>{x.estado === 'enviado' ? 'Enviado' : TEXTO[x.estado]}, {fechaHora(x.at)}</span>;

// Which emails of this visit went out. Failures show without opening it.
const CorreosCita = ({ c }) => {
  if (!c.programada) return null; const de = (tipo, para) => (c.correos || []).find((x) => x.tipo === tipo && x.para === para);
  const mal = c.estado === 'cancelada' ? [] : (c.correos || []).filter((x) => ['fallo', 'sin_correo'].includes(x.estado)); const van = TIPOS.filter(([k]) => de(k, 'paciente')?.estado === 'enviado').length;
  return <div className="mt-1 text-xs">{mal.map((x) => <span key={x.tipo + x.para} className="block font-medium text-red-700">{TIPOS.find(([k]) => k === x.tipo)?.[1]}: {x.estado === 'fallo' ? 'no salió el correo' : 'no tiene correo'} {x.para === 'medico' ? '(médico)' : '(paciente)'}</span>)}
    <details><summary className="cursor-pointer py-1 text-[#1E2A8A] underline">Correos: {van === 1 ? '1 enviado' : `${van} enviados`}</summary>
      <table className="mt-1 whitespace-normal"><thead className="text-left text-slate-500"><tr>{['Correo', 'Paciente', 'Médico'].map((h) => <th key={h} className="pr-4 font-medium">{h}</th>)}</tr></thead>
        <tbody>{TIPOS.map(([k, t]) => <tr key={k} className="align-top"><td className="whitespace-nowrap py-1 pr-4 text-slate-900">{t}</td><td className="min-w-[150px] py-1 pr-4"><Dato x={de(k, 'paciente')} c={c} tipo={k} /></td><td className="min-w-[150px] py-1">{k === 'confirmacion' ? '' : <Dato x={de(k, 'medico')} c={c} tipo={k} />}</td></tr>)}</tbody></table>
      <p className="text-slate-500">«Enviado» es que el servicio de correo lo aceptó, no que lo abrieron.</p></details></div>;
};
export default CorreosCita;
