/* Iconos de línea (SVG en el propio código: sin descargas ni internet). 24×24, trazo redondeado. */
(() => {
  const P = {
    cart: '<circle cx="9" cy="20" r="1.4"/><circle cx="18" cy="20" r="1.4"/><path d="M2 3h3l2.6 12.2a1 1 0 0 0 1 .8h8.8a1 1 0 0 0 1-.8L20 7H6"/>',
    bus: '<rect x="4" y="3" width="16" height="14" rx="3"/><path d="M4 11h16M8 21v-4M16 21v-4"/><circle cx="8" cy="14.2" r=".7"/><circle cx="16" cy="14.2" r=".7"/>',
    car: '<path d="M4 15l1.8-5.2A2 2 0 0 1 7.7 8.5h8.6a2 2 0 0 1 1.9 1.3L20 15"/><rect x="3" y="15" width="18" height="4" rx="1.5"/><path d="M7 19v1.5M17 19v1.5"/>',
    food: '<path d="M6 3v7a2 2 0 0 0 2 2v9M10 3v7a2 2 0 0 1-2 2M17 21V3c-2.5 1.5-3.5 4-3.5 7 0 2 1 3 3.5 3"/>',
    coffee: '<path d="M4 8h13v6a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5zM17 10h1.5a2.5 2.5 0 0 1 0 5H17M7 3v2M11 3v2M14 3v2"/>',
    home: '<path d="M4 11l8-7 8 7M6 10v10h12V10"/><path d="M10 20v-5h4v5"/>',
    bolt: '<path d="M13 3L5 13h6l-1 8 8-10h-6z"/>',
    drop: '<path d="M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11z"/>',
    wifi: '<path d="M2 9a15 15 0 0 1 20 0M5 12.5a10 10 0 0 1 14 0M8.5 16a5 5 0 0 1 7 0"/><circle cx="12" cy="19" r="1"/>',
    heart: '<path d="M12 20s-7-4.5-7-10a4 4 0 0 1 7-2.5A4 4 0 0 1 19 10c0 5.5-7 10-7 10z"/>',
    film: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4"/>',
    shirt: '<path d="M8 3l-5 3 2.5 4L8 9v12h8V9l2.5 1L21 6l-5-3a4 4 0 0 1-8 0z"/>',
    cap: '<path d="M2 9l10-5 10 5-10 5z"/><path d="M6 11.5V16c0 1.5 3 3 6 3s6-1.5 6-3v-4.5M22 9v6"/>',
    paw: '<circle cx="6" cy="10" r="1.8"/><circle cx="10" cy="6" r="1.8"/><circle cx="14" cy="6" r="1.8"/><circle cx="18" cy="10" r="1.8"/><path d="M12 12c-3 0-5.5 3-5.5 5.5 0 2 1.5 2.5 3 2.5 1 0 1.5-.5 2.5-.5s1.5.5 2.5.5c1.5 0 3-.5 3-2.5C17.5 15 15 12 12 12z"/>',
    briefcase: '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M3 13h18"/>',
    gift: '<rect x="3" y="8" width="18" height="4" rx="1"/><path d="M5 12v8h14v-8M12 8v12M12 8c-1-3-5-3-5-1s3 1 5 1zM12 8c1-3 5-3 5-1s-3 1-5 1z"/>',
    plane: '<path d="M21 3L3 10l7 3 3 7z"/><path d="M10 13l11-10"/>',
    shield: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/>',
    trend: '<path d="M3 17l6-6 4 4 8-8M15 7h6v6"/>',
    swap: '<path d="M4 8h14l-3-3M20 16H6l3 3"/>',
    tag: '<path d="M3 12V4h8l10 10-8 8z"/><circle cx="7.5" cy="8.5" r="1.2"/>',
    card: '<rect x="2.5" y="5" width="19" height="14" rx="2.5"/><path d="M2.5 10h19M6.5 15h3"/>',
    cash: '<rect x="2.5" y="6" width="19" height="12" rx="2"/><circle cx="12" cy="12" r="2.6"/><path d="M6 9.5v.01M18 14.5v.01"/>',
    phone: '<rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M11 18.5h2"/>',
    bank: '<path d="M3 10l9-6 9 6M5 10v8M9.5 10v8M14.5 10v8M19 10v8M3 20h18"/>',
    coins: '<ellipse cx="12" cy="6.5" rx="7" ry="3"/><path d="M5 6.5v5c0 1.7 3.1 3 7 3s7-1.3 7-3v-5M5 11.5v5c0 1.7 3.1 3 7 3s7-1.3 7-3v-5"/>',
    wallet: '<path d="M3 7a2 2 0 0 1 2-2h12v4"/><path d="M3 7v11a2 2 0 0 0 2 2h14a1 1 0 0 0 1-1v-9a1 1 0 0 0-1-1H5a2 2 0 0 1-2-2z"/><circle cx="16.5" cy="14" r="1"/>',
    down: '<path d="M12 4v14M6 12l6 6 6-6"/>',
    up: '<path d="M12 20V6M6 12l6-6 6 6"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    repeat: '<path d="M4 9a5 5 0 0 1 5-5h9l-3-3M20 15a5 5 0 0 1-5 5H6l3 3"/>',
    tools: '<path d="M14.7 6.3a4 4 0 0 0 5 5L21 12.6 12.6 21a2.2 2.2 0 0 1-3.1-3.1L17.9 9.5z"/><path d="M6.5 3.5l3 3-3 3-3-3z"/>',
    doc: '<path d="M6 2h8l5 5v15H6z"/><path d="M14 2v5h5M9 13h7M9 17h5"/>',
    star: '<path d="M12 3l2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9z"/>',
    debt: '<rect x="2.5" y="7" width="19" height="10" rx="2.5"/><path d="M6.5 12h9M12.8 9.2l3 2.8-3 2.8"/>',
    music: '<path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/>',
  };
  const svg = (name) => `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">${P[name] || P.tag}</svg>`;

  // palabra clave en el nombre de la categoría -> icono (se compara sin tildes y en minúsculas)
  const KEYS = [
    ['cart', /merc|super|tienda|compras|plaza/], ['coffee', /cafe|panader/],
    ['food', /comida|restaur|almuerzo|domicilio|rappi|aliment|cena/],
    ['car', /gasolina|combustible|carro|vehic|moto|parqueo|peaje/], ['bus', /transp|taxi|uber|bus\b|metro|didi/],
    ['home', /vivienda|arriendo|casa|hogar|alquiler|administraci/], ['drop', /agua/],
    ['wifi', /internet|telefon|celular|plan de datos|wifi|minutos/], ['bolt', /servicio|luz|energia|\bgas\b/],
    ['heart', /salud|medic|farmacia|drogu|eps|dentist|doctor/], ['film', /ocio|entreten|divers|netflix|cine|salida|spotify|juego/],
    ['shirt', /ropa|vestu|calzado|zapato/], ['cap', /educa|estudi|univers|colegio|curso|libro/], ['paw', /mascota|perro|gato|veterin/],
    ['briefcase', /salario|nomina|sueldo|honorario|trabajo|ingreso/], ['gift', /regalo|donaci|propina/],
    ['plane', /viaje|vacac|turism|hotel|vuelo/], ['shield', /seguro/], ['trend', /inversi|rendim|interes|dividendo/],
    ['swap', /transfer|entre mis/], ['repeat', /suscrip|mensualidad|plan\b/], ['tools', /hogar|arreglo|reparac|manteni/],
    ['doc', /impuesto|comision|declarac|tramite|factura/], ['music', /music|concierto/], ['star', /favorito|premium/], ['card', /deuda|prestamo|credito|tarjeta|cuota/],
  ];
  const plain = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  /* El icono guardado manda; si no hay, se adivina por el nombre. */
  const catIconName = (c) => {
    if (c && c.icon && P[c.icon]) return c.icon;
    const n = plain(c && c.name);
    const k = KEYS.find(([, rx]) => rx.test(n));
    return k ? k[0] : (c && c.kind === 'ingreso' ? 'coins' : 'tag');
  };
  const accIconName = (a) => {
    const n = plain(a && a.name);
    if (/nequi|daviplata|dale|movii|billetera/.test(n)) return 'phone';
    return { efectivo: 'cash', billetera: 'phone', banco: 'bank', tarjeta: 'card', ahorro: 'coins', deuda: 'debt' }[a && a.kind] || 'wallet';
  };
    /* Iconos que se pueden elegir a mano (las flechas de la interfaz no van en la lista). */
  const pickable = Object.keys(P).filter((k) => !['down', 'up', 'plus'].includes(k));
  window.IC = { svg, catIconName, accIconName, names: Object.keys(P), pickable };
})();
