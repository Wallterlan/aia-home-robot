// Deterministic notices: printer file names are spoken as data, never executed.
export function printerNoticeText(job,timezone,now=Date.now()) {
 const late=now-Date.parse(job.dueAt)>30000;
 const when=late?new Intl.DateTimeFormat('pt-BR',{timeZone:timezone,day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'}).format(new Date(job.dueAt)):null;
 return `${when?'Aviso registrado em '+when+': ':''}${job.label}`;
}
