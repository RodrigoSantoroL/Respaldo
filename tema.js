/* Respaldo iOS: el modo claro se pone antes de pintar la página (así no se ve un destello oscuro al abrir) */
if (localStorage.getItem('theme') === 'light') document.documentElement.classList.add('light');
