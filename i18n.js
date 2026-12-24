/* Idioma: español (por defecto) y galego. En galego se traduce la interfaz y los mensajes al vuelo. */
(function () {
  var gl = localStorage.getItem('lang') === 'gl';
  window.LANG = gl ? 'gl' : 'es';
  window.LOC = function () { return gl ? 'gl-ES' : 'es-ES'; };
  var FMT = {};
  window.D = function (d, kind) {
    d = new Date(d);
    var p = function (n) { return (n < 10 ? '0' : '') + n; };
    if (!gl) {
      var o = { wd: { weekday: 'long' }, full: { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' }, my: { month: 'long', year: 'numeric' }, dm: { day: '2-digit', month: '2-digit' } }[kind];
      /* el formateador se crea una vez por tipo y se reutiliza (crearlo en cada fecha era lo lento del Archivo) */
      var f = FMT[kind] || (FMT[kind] = new Intl.DateTimeFormat('es-ES', o));
      return f.format(d);
    }
    var WD = ['domingo', 'luns', 'martes', 'mércores', 'xoves', 'venres', 'sábado'];
    var MO = ['xaneiro', 'febreiro', 'marzo', 'abril', 'maio', 'xuño', 'xullo', 'agosto', 'setembro', 'outubro', 'novembro', 'decembro'];
    if (kind === 'wd') return WD[d.getDay()];
    if (kind === 'my') return MO[d.getMonth()] + ' de ' + d.getFullYear();
    if (kind === 'dm') return p(d.getDate()) + '/' + p(d.getMonth() + 1);
    return WD[d.getDay()] + ', ' + p(d.getDate()) + '/' + p(d.getMonth() + 1) + '/' + d.getFullYear();
  };
  window.tr = function (s) { return s; };
  if (!gl) return;
  document.documentElement.lang = 'gl';

  /* frases completas (texto del nodo entero) */
  var EX = {
    "Fotos de entregas": "Fotos de entregas",
    "El iPhone no deja que una web guarde fotos en la galería sin preguntar. Por eso las fotos se guardan aquí al momento y las pasas a Fotos todas juntas con un toque.": "O iPhone non deixa que unha web garde fotos na galería sen preguntar. Por iso as fotos gárdanse aquí ao momento e pásalas a Fotos todas xuntas cun toque.",
    "Guardar en la app y pasarlas luego": "Gardar na app e pasalas despois",
    "Pedir «Guardar imagen» tras cada foto": "Pedir «Gardar imaxe» tras cada foto",
    "Guardar todas en Fotos": "Gardar todas en Fotos",
    "Borrar las ya pasadas a Fotos": "Borrar as xa pasadas a Fotos",
    "Todas las fotos están ya en Fotos.": "Todas as fotos están xa en Fotos.",
    "Foto guardada ✓ (pásalas a Fotos en Ajustes)": "Foto gardada ✓ (pásaas a Fotos en Axustes)",
    "¿Borrar de la app las fotos que ya están en Fotos?": "Borrar da app as fotos que xa están en Fotos?",
    "Fotos borradas de la app ✓": "Fotos borradas da app ✓",
    "Pon el iPhone en vertical. Para que no gire, activa el bloqueo de rotación en el Centro de control.": "Pon o iPhone en vertical. Para que non xire, activa o bloqueo de rotación no Centro de control.",
    "Instálala:": "Instálaa:",
    "en Safari toca el botón Compartir y luego «Añadir a pantalla de inicio». Así funciona sin internet y no se borran los datos.": "en Safari toca o botón Compartir e logo «Engadir á pantalla de inicio». Así funciona sen internet e non se borran os datos.",
    "La copia se guarda cifrada con tu contraseña. Guárdala en Archivos, en Drive o envíatela. Para restaurarla hace falta esa contraseña.": "A copia gárdase cifrada co teu contrasinal. Gárdaa en Arquivos, en Drive ou envíaa a ti mesmo. Para restaurala cómpre ese contrasinal.",
    "Guardar copia de seguridad": "Gardar copia de seguridade",
    "Guardar copia en iCloud": "Gardar copia en iCloud", "Guardar en iCloud": "Gardar en iCloud",
    "Al tocar el botón, elige": "Ao tocar o botón, escolle", "«Guardar en Archivos» → iCloud Drive": "«Gardar en Arquivos» → iCloud Drive",
    ". La copia va cifrada con tu contraseña y lleva la fecha en el nombre. Para restaurarla hace falta esa contraseña.": ". A copia vai cifrada co teu contrasinal e leva a data no nome. Para restaurala cómpre ese contrasinal.",
    "Restaurar una copia (desde iCloud Drive)": "Restaurar unha copia (desde iCloud Drive)",
    "En el menú elige «Guardar en Archivos» y luego iCloud Drive.": "No menú escolle «Gardar en Arquivos» e logo iCloud Drive.",
    "Cambiar la contraseña de las copias": "Cambiar o contrasinal das copias",
    "Recordatorio de copia": "Recordatorio de copia",
    "En iPhone no hay copia automática en Drive. La app te avisa arriba cuando toca hacer una copia.": "No iPhone non hai copia automática en Drive. A app avísate arriba cando toca facer unha copia.",
    "Avisar cada día": "Avisar cada día",
    "Avisar cada 2 días": "Avisar cada 2 días",
    "Avisar cada 3 días": "Avisar cada 3 días",
    "Avisar cada semana": "Avisar cada semana",
    "No avisar": "Non avisar",
    "Archivo con Face ID o PIN": "Arquivo con Face ID ou PIN",
    "Nueva versión lista · tocar para actualizar": "Nova versión lista · tocar para actualizar",
    "Foto hecha con la marca de agua": "Foto feita coa marca de auga",
    "En el menú elige «Guardar imagen». También puedes mantener pulsada la foto.": "No menú escolle «Gardar imaxe». Tamén podes manter premida a foto.",
    "En el menú elige «Guardar en Archivos», Drive o donde quieras.": "No menú escolle «Gardar en Arquivos», Drive ou onde queiras.",
    "Guardar en Fotos": "Gardar en Fotos",
    "Cerrar": "Pechar",
    "Copia de seguridad lista": "Copia de seguridade lista",
    "Guardar la copia": "Gardar a copia",
    "Elige un PIN para el Archivo (4 cifras o más). Sirve si Face ID falla.": "Escolle un PIN para o Arquivo (4 cifras ou máis). Serve se Face ID falla.",
    "El PIN debe tener entre 4 y 12 cifras.": "O PIN debe ter entre 4 e 12 cifras.",
    "Repite el PIN": "Repite o PIN",
    "Los PIN no coinciden.": "Os PIN non coinciden.",
    "PIN del Archivo": "PIN do Arquivo",
    "PIN incorrecto. Vuelve a escribirlo": "PIN incorrecto. Volve escribilo",
    "Usa el micrófono del teclado para dictar.": "Usa o micrófono do teclado para ditar.",
    "Permite el micrófono para buscar por voz.": "Permite o micrófono para buscar por voz.",
    "No se ha entendido. Prueba otra vez.": "Non se entendeu. Proba outra vez.",
    "Datos protegidos: Safari no los borra mientras la app esté en la pantalla de inicio.": "Datos protexidos: Safari non os borra mentres a app estea na pantalla de inicio.",
    "⚠ Añade la app a la pantalla de inicio para que Safari no borre los datos.": "⚠ Engade a app á pantalla de inicio para que Safari non borre os datos.",
    "Elige una contraseña para tus copias de seguridad (6 caracteres o más). Apúntala: sin ella no se puede restaurar la copia en otro móvil.": "Escolle un contrasinal para as túas copias de seguridade (6 caracteres ou máis). Apúntao: sen el non se pode restaurar a copia noutro móbil.",
    "La contraseña debe tener 6 caracteres o más.": "O contrasinal debe ter 6 caracteres ou máis.",
    "Repite la contraseña": "Repite o contrasinal",
    "Las contraseñas no coinciden.": "Os contrasinais non coinciden.",
    "Contraseña de la copia": "Contrasinal da copia",
    "Esta copia es de la app de Android y no se puede abrir en iPhone.": "Esta copia é da app de Android e non se pode abrir no iPhone.",
    "No se pudo leer la copia (¿contraseña correcta? ¿es de esta app?).": "Non se puido ler a copia (contrasinal correcto? é desta app?).",
    "Contraseña de las copias cambiada ✓": "Contrasinal das copias cambiado ✓",
    "Activa el código del iPhone para proteger el Archivo.": "Activa o código do iPhone para protexer o Arquivo.",
    "Preparando foto…": "Preparando foto…",
    "Foto guardada ✓": "Foto gardada ✓",
    "Copia guardada ✓": "Copia gardada ✓",
    "Copia lista para enviar": "Copia lista para enviar", "Enviar": "Enviar", "Archivo con Face ID o PIN": "Arquivo con Face ID ou PIN", "Pide Face ID para ver las entregas.": "Pide Face ID para ver as entregas.",
    'Modo': 'Modo', 'Oscuro': 'Escuro', 'Copias': 'Copias', 'Referencia': 'Referencia', 'Nombre del grupo': 'Nome do grupo', 'Escanea o escribe': 'Escanea ou escribe',
    'Calle, número y localidad': 'Rúa, número e localidade', 'Pide la huella para ver las entregas.': 'Pide a pegada para ver as entregas.', 'recogida': 'recollida', 'recogidas': 'recollidas',
    'Direcciones': 'Enderezos', 'Iniciar pick up': 'Facer pick up', 'Sin paquetes todavía.': 'Sen paquetes aínda.', 'Ocultar la lista ▴': 'Ocultar a lista ▴',
    'Escanea los paquetes que cargas hoy. Se irán quitando al entregarlos en Estándar, Rápida o Pudo. Lo que quede sin entregar se borra a las 23:00.': 'Escanea os paquetes que cargas hoxe. Iranse quitando ao entregalos en Estándar, Rápida ou Pudo. O que quede sen entregar bórrase ás 23:00.',
    'Activar': 'Activar', 'Ajustes': 'Axustes', 'Apariencia': 'Aparencia', 'Archivo': 'Arquivo', 'Cancelar': 'Cancelar',
    'Borrar entregas con más de (días)': 'Borrar entregas con máis de (días)',
    'Entregas, primera y última, media por hora (de la primera a la última) y desglose Paack / iMile.':
      'Entregas, primeira e última, media por hora (da primeira á última) e desglose Paack / iMile.',
    'Copia de seguridad': 'Copia de seguridade', 'Copiar ahora': 'Copiar agora', 'Códigos postales preferidos': 'Códigos postais preferidos',
    'Datos y restauración': 'Datos e restauración', 'Dirección': 'Enderezo', 'Elegir dónde guardar': 'Escoller onde gardar',
    'Escanear recogidas': 'Escanear recollidas', 'Guardar': 'Gardar', 'Guardar cambios': 'Gardar cambios', 'Guardar en Descargas': 'Gardar en Descargas',
    'Leer etiqueta otra vez': 'Ler a etiqueta outra vez', 'Limpiar': 'Limpar', 'No es DNI/NIE': 'Non é DNI/NIE',
    'Nombre de quien recibe': 'Nome de quen recibe', 'Nº de seguimiento': 'Nº de seguimento', 'Otro': 'Outro', 'Recogidas': 'Recollidas',
    'Coordenadas en las fotos': 'Coordenadas nas fotos', 'Punto GPS en la marca de agua.': 'Punto GPS na marca de auga.',
    'Enviar por WhatsApp u otra app': 'Enviar por WhatsApp ou outra app',
    'Restaurar una copia': 'Restaurar unha copia', 'Resumen de entregas': 'Resumo de entregas', 'Solo cuando yo pulse': 'Só cando eu prema',
    'Una vez al día': 'Unha vez ao día', 'Vecino': 'Veciño', 'Semana': 'Semana', 'Día': 'Día',
    '© 2026 Rodrigo Santoro. Todos los derechos reservados.': '© 2026 Rodrigo Santoro. Todos os dereitos reservados.',
    'Calles: Catastro, vía OpenAddresses (CC BY 4.0) y OpenStreetMap (ODbL).': 'Rúas: Catastro, vía OpenAddresses (CC BY 4.0) e OpenStreetMap (ODbL).',
    'Buscar nombre, DNI, calle…': 'Buscar nome, DNI, rúa…', 'Cerrar cámara': 'Pechar cámara', 'Detener escaneo': 'Deter escaneo',
    'Escanear más referencias de este paquete': 'Escanear máis referencias deste paquete', 'Frecuencia de la copia': 'Frecuencia da copia',
    'Hacer foto': 'Facer foto', 'Nombre': 'Nome', 'Nombre de quien recibe (si es otro)': 'Nome de quen recibe (se é outro)',
    'Nombre del cliente': 'Nome do cliente', 'Nombre del grupo (opcional)': 'Nome do grupo (opcional)', 'DNI / NIE': 'DNI / NIE',
    'Borrar': 'Borrar', 'Copiar todo': 'Copiar todo', 'Copiar seguimiento': 'Copiar seguimento', 'Copiar dirección': 'Copiar enderezo',
    'Copiar destinatario': 'Copiar destinatario', 'Copiar nombre': 'Copiar nome', 'Cambiar archivo': 'Cambiar arquivo',
    'Destinatario (etiqueta)': 'Destinatario (etiqueta)', 'Parar cámara': 'Parar cámara', 'Copiar todas': 'Copiar todas',
    'Sin resultados.': 'Sen resultados.', 'Sin referencias todavía.': 'Sen referencias aínda.', 'Todavía no hay entregas.': 'Aínda non hai entregas.',
    'Desactivada.': 'Desactivada.', 'Cerrar ▴': 'Pechar ▴', 'Cerrar opciones ▴': 'Pechar opcións ▴', 'Guardado ✓': 'Gardado ✓',
    'Titular': 'Titular', 'Seguridad': 'Seguridade', 'Archivo libre': 'Arquivo libre', 'Archivo con huella o PIN': 'Arquivo con pegada ou PIN', 'Idioma': 'Idioma', 'Navegación': 'Navegación', 'Manual (solo tocando)': 'Manual (só tocando)', 'Deslizar (y también tocando)': 'Deslizar (e tamén tocando)'
  };
  /* trozos de frase (para textos con números o fechas dentro) */
  var PH = [
    ["fotos sin pasar", "fotos sen pasar"],
    ["foto sin pasar", "foto sen pasar"],
    ["fotos pasadas a Fotos", "fotos pasadas a Fotos"],
    ["fotos listas", "fotos listas"],
    ["(Ajustes → Fotos de entregas)", "(Axustes → Fotos de entregas)"],
    ['La foto NO se ha guardado', 'A foto NON se gardou'], ['cancelado', 'cancelado'],
    ['Hay una entrega que no se puede leer.', 'Hai unha entrega que non se pode ler.'],
    ['ERROR: no se han podido abrir los datos.', 'ERRO: non se puideron abrir os datos.'],
    ['ERROR: no se ha guardado.', 'ERRO: non se gardou.'], ['ERROR: no se ha borrado.', 'ERRO: non se borrou.'],
    ['Solo se ven las 50 más recientes. Escribe algo más para afinar.', 'Só se ven as 50 máis recentes. Escribe algo máis para afinar.'],
    ['Falta el nº de seguimiento.', 'Falta o nº de seguimento.'], ['Falta el documento.', 'Falta o documento.'], ['Falta el nombre: tócalo abajo o acerca la etiqueta y repite.', 'Falta o nome: tócao abaixo ou achega a etiqueta e repite.'],
    ['Falta el nombre.', 'Falta o nome.'],
    ['DNI incompleto. Si es otro documento, pulsa "No es DNI/NIE".', 'DNI incompleto. Se é outro documento, preme "Non é DNI/NIE".'],
    ['La letra no cuadra: toca para poner ', 'A letra non cadra: toca para poñer '], ['La letra no cuadra: revisa el DNI.', 'A letra non cadra: revisa o DNI.'], ['La letra no cuadra', 'A letra non cadra'],
    ['Ese seguimiento ya está guardado. ¿Guardar otra vez?', 'Ese seguimento xa está gardado. Gardar outra vez?'],
    ['Esa referencia ya está guardada. ¿Guardar otra vez?', 'Esa referencia xa está gardada. Gardar outra vez?'],
    ['No parece un DNI/NIE completo. ¿Guardar así?', 'Non parece un DNI/NIE completo. Gardar así?'],
    ['Guardado ✓ · DNI copiado', 'Gardado ✓ · DNI copiado'], ['Cambios guardados ✓', 'Cambios gardados ✓'],
    ['Faltan el seguimiento o el documento.', 'Faltan o seguimento ou o documento.'],
    ['Seguimiento copiado', 'Seguimento copiado'], ['Dirección copiado', 'Enderezo copiado'], ['Nombre copiado', 'Nome copiado'],
    ['¿Borrar esta entrega?', 'Borrar esta entrega?'], ['Toca para más opciones ▾', 'Toca para máis opcións ▾'],
    [' entregas guardadas. Última copia: ', ' entregas gardadas. Última copia: '], [' entregas guardadas', ' entregas gardadas'],
    ['Entrada rápida', 'Entrada rápida'], ['(letra calculada)', '(letra calculada)'],
    ['La copia en Drive ha FALLADO (', 'A copia en Drive FALLOU ('], ['La copia automática ha fallado (', 'A copia automática fallou ('],
    ['Copia preparada para enviar. Comprueba que ha llegado.', 'Copia preparada para enviar. Comproba que chegou.'], ['La copia NO se ha podido enviar (', 'A copia NON se puido enviar ('],
    ['La copia en Descargas NO se ha guardado (', 'A copia en Descargas NON se gardou ('], ['La copia NO se ha guardado (', 'A copia NON se gardou ('],
    ['La foto NO se ha guardado (', 'A foto NON se gardou ('], ['error desconocido', 'erro descoñecido'], ['sin motivo', 'sen motivo'],
    ['No se ha activado (', 'Non se activou ('], ['). Prueba a elegir Drive otra vez.', '). Proba a escoller Drive outra vez.'],
    ['Copia automática activada ✓', 'Copia automática activada ✓'], ['Copia en Drive hecha ✓', 'Copia en Drive feita ✓'], ['Toca para copiar el DNI', 'Toca para copiar o DNI'],
    ['¿Desactivar la copia automática? El archivo de Drive no se borra.', 'Desactivar a copia automática? O arquivo de Drive non se borra.'],
    ['⚠ La última copia falló. ', '⚠ A última copia fallou. '], ['Última escritura: ', 'Última escritura: '], ['ninguna', 'ningunha'], [' Hay cambios pendientes.', ' Hai cambios pendentes.'],
    ['⚠ Ya guardado el ', '⚠ Xa gardado o '],
    ['No se pudo usar el escáner. Revisa el permiso de cámara.', 'Non se puido usar o escáner. Revisa o permiso da cámara.'],
    ['Este móvil no deja encender el flash.', 'Este móbil non deixa acender o flash.'],
    ['Leyendo etiqueta…', 'Lendo a etiqueta…'], ['Buscando en toda la etiqueta…', 'Buscando en toda a etiqueta…'], ['Confirmando datos…', 'Confirmando datos…'], ['Repasando letras gastadas…', 'Repasando letras gastadas…'],
    ['No se ha leído la dirección. Acerca la etiqueta y repite.', 'Non se leu o enderezo. Achega a etiqueta e repite.'],
    ['Etiqueta leída: compruébala.', 'Etiqueta lida: compróbaa.'], ['No se pudo leer la dirección.', 'Non se puido ler o enderezo.'],
    ['Encuadra la etiqueta y vuelve a pulsar el botón.', 'Enmarca a etiqueta e volve premer o botón.'],
    ['No se pudo abrir la cámara. Revisa el permiso.', 'Non se puido abrir a cámara. Revisa o permiso.'], ['No se pudo abrir la cámara.', 'Non se puido abrir a cámara.'],
    ['Guardando foto…', 'Gardando foto…'], ['Foto guardada en la galería ✓', 'Foto gardada na galería ✓'], ['Foto guardada, pero sin coordenadas ✓', 'Foto gardada, pero sen coordenadas ✓'],
    ['Sin coordenadas: falta el permiso de ubicación precisa en los ajustes del móvil.', 'Sen coordenadas: falta o permiso de localización precisa nos axustes do móbil.'],
    ['Todavía no hay entregas que copiar.', 'Aínda non hai entregas que copiar.'],
    ['Copia guardada en Descargas/Respaldo ✓', 'Copia gardada en Descargas/Respaldo ✓'], ['Copia guardada ✓', 'Copia gardada ✓'], ['Copia automática escrita ✓', 'Copia automática escrita ✓'],
    ['No se pudo leer la copia (¿es de esta app?).', 'Non se puido ler a copia (é desta app?).'],
    ['Códigos postales guardados.', 'Códigos postais gardados.'], ['Lista de calles guardada.', 'Lista de rúas gardada.'],
    ['Se borrará lo anterior a ', 'Borrarase o anterior a '], [' días. ¿Seguir?', ' días. Seguir?'],
    ['Calles o lugares que falten, uno por línea', 'Rúas ou lugares que falten, un por liña'], ['(ya hay ', '(xa hai '],
    [' días trabajados · ', ' días traballados · '], ['Semana del ', 'Semana do '],
    ['Escanea alguna referencia antes de finalizar.', 'Escanea algunha referencia antes de finalizar.'],
    ['Pudo entregas guardado en Archivo ✓', 'Pudo entregas gardado en Arquivo ✓'], ['Pudo recogidas guardado en Archivo ✓', 'Pudo recollidas gardado en Arquivo ✓'],
    ['Toca para ver las referencias ▾', 'Toca para ver as referencias ▾'], ['¿Borrar este grupo Pudo?', 'Borrar este grupo Pudo?'],
    ['¿Quitar las referencias escaneadas?', 'Quitar as referencias escaneadas?'],
    ['Recibe: Vecino', 'Recibe: Veciño'], ['Recibe: Otro', 'Recibe: Outro'], ['PUDO recogidas', 'PUDO recollidas'],
    ['Archivo bloqueado.', 'Arquivo bloqueado.'], ['Pon un bloqueo de pantalla en el móvil para proteger el Archivo.', 'Pon un bloqueo de pantalla no móbil para protexer o Arquivo.'], ['No se ha podido activar el bloqueo.', 'Non se puido activar o bloqueo.'],
    ['Aún no has hecho ninguna copia de seguridad.', 'Aínda non fixeches ningunha copia de seguridade.'], ['La copia automática de Drive ha fallado.', 'A copia automática de Drive fallou.'],
    ['Llevas ', 'Levas '], [' días sin copia de seguridad.', ' días sen copia de seguridade.'],
    ['entrega se borrará', 'entrega borrarase'], ['entregas se borrarán', 'entregas borraranse'], [' en menos de 7 días (límite: ', ' en menos de 7 días (límite: '], [' días). Súbelo en Ajustes.', ' días). Súbeo en Axustes.'],
    ['Escanea las entregas', 'Escanea as entregas'],
    ['Lee solo la dirección de cada etiqueta (sin nombres ni códigos) para llevarla a Spoke. Pasa las etiquetas por la cámara: pita al añadir cada una. Toca una dirección para corregirla. La nota de cada una va a las notas de la parada.', 'Le só o enderezo de cada etiqueta (sen nomes nin códigos) para levalo a Spoke. Pasa as etiquetas pola cámara: pita ao engadir cada unha. Toca un enderezo para corrixilo. A nota de cada un vai ás notas da parada.'], ['Nota (tipo de paquete)', 'Nota (tipo de paquete)'], ['Añadir nota', 'Engadir nota'], ['Códigos postales de otras zonas, uno por línea con su localidad (ej. 36500 Lalín). Mejoran la corrección de direcciones; sus calles van en la lista de arriba', 'Códigos postais doutras zonas, un por liña coa súa localidade (ex. 36500 Lalín). Melloran a corrección de enderezos; as súas rúas van na lista de arriba'], ['Otras zonas guardadas: ', 'Outras zonas gardadas: '], [' códigos postales.', ' códigos postais.'], ['Pasa las etiquetas por la cámara: pita al añadir cada dirección.', 'Pasa as etiquetas pola cámara: pita ao engadir cada enderezo.'], ['CSV guardado ✓', 'CSV gardado ✓'], ['¿Borrar la lista de ', 'Borrar a lista de '], ['CSV guardado y lista borrada ✓', 'CSV gardado e lista borrada ✓'],
    ['Leer direcciones', 'Ler enderezos'], ['Finalizar y exportar a Spoke', 'Finalizar e exportar a Spoke'], ['Leer esta etiqueta', 'Ler esta etiqueta'],
    ['Sin direcciones todavía.', 'Sen enderezos aínda.'], [' · Leyendo…', ' · Lendo…'],
    ['Encuadra la etiqueta y toca la imagen para leer la dirección.', 'Encadra a etiqueta e toca a imaxe para ler o enderezo.'],
    ['No se ha leído la dirección. Acerca la etiqueta y vuelve a tocar.', 'Non se leu o enderezo. Achega a etiqueta e volve tocar.'],
    ['Esa dirección ya está en la lista.', 'Ese enderezo xa está na lista.'], ['Dirección añadida ✓', 'Enderezo engadido ✓'],
    ['Lee alguna dirección antes de finalizar.', 'Le algún enderezo antes de finalizar.'],
    ['CSV para Spoke guardado en Descargas/Respaldo ✓', 'CSV para Spoke gardado en Descargas/Respaldo ✓'], ['El CSV NO se ha guardado', 'O CSV NON se gardou'],
    ['Ver la lista (', 'Ver a lista ('], ['Hora estimada de fin del pick up', 'Hora estimada de fin do pick up'], ['No hay ningún pick up que borrar.', 'Non hai ningún pick up que borrar.'], ['¿Borrar todo el pick up de hoy? No se puede deshacer.', 'Borrar todo o pick up de hoxe? Non se pode desfacer.'], ['Pick up borrado.', 'Pick up borrado.'], ['Borrar todo el pick up', 'Borrar todo o pick up'], ['Pick up hecho: ', 'Pick up feito: '], ['Escanea algún paquete antes de finalizar.', 'Escanea algún paquete antes de finalizar.'], ['PickUp: entregados de los cargados hoy', 'PickUp: entregados dos cargados hoxe']
  ];
  PH.sort(function (a, b) { return b[0].length - a[0].length; });
  var RE = [[/(\d+) direcciones\b/g, '$1 enderezos'], [/(\d+) dirección(?![\p{L}])/gu, '$1 enderezo'], [/(\d+) recogidas\b/g, '$1 recollidas'], [/(\d+) recogida\b/g, '$1 recollida']];

  function tr(s) {
    if (!s) return s;
    var k = s.trim(); if (!k) return s;
    if (Object.prototype.hasOwnProperty.call(EX, k)) return s.replace(k, EX[k]);
    var r = s;
    for (var i = 0; i < PH.length; i++) if (r.indexOf(PH[i][0]) >= 0) r = r.split(PH[i][0]).join(PH[i][1]);
    for (var j = 0; j < RE.length; j++) r = r.replace(RE[j][0], RE[j][1]);
    return r;
  }
  window.tr = tr;

  var ATTRS = ['placeholder', 'aria-label', 'title'];
  function fixAttr(el, a) { var v = el.getAttribute(a); if (v) { var o = tr(v); if (o !== v) el.setAttribute(a, o); } }
  function fixText(n) { var v = n.nodeValue, o = tr(v); if (o !== v) n.nodeValue = o; }
  function walk(root) {
    if (root.nodeType === 3) return fixText(root);
    if (root.nodeType !== 1 || /^(SCRIPT|STYLE)$/.test(root.tagName)) return;
    var els = [root].concat(Array.prototype.slice.call(root.querySelectorAll('[placeholder],[aria-label],[title]')));
    els.forEach(function (el) { ATTRS.forEach(function (a) { if (el.hasAttribute && el.hasAttribute(a)) fixAttr(el, a); }); });
    var w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), n, list = [];
    while ((n = w.nextNode())) list.push(n);
    list.forEach(function (t) { if (!/^(SCRIPT|STYLE)$/.test(t.parentNode.tagName)) fixText(t); });
  }
  var _c = window.confirm, _a = window.alert;
  window.confirm = function (m) { return _c.call(window, tr(String(m))); };
  window.alert = function (m) { return _a.call(window, tr(String(m))); };

  function start() {
    walk(document.body);
    new MutationObserver(function (ms) {
      for (var i = 0; i < ms.length; i++) {
        var m = ms[i];
        if (m.type === 'childList') m.addedNodes.forEach(walk);
        else if (m.type === 'characterData') fixText(m.target);
        else if (m.type === 'attributes') fixAttr(m.target, m.attributeName);
      }
    }).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  }
  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
})();
