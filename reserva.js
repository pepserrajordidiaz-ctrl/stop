// Vía de reserva: servicios de mensajes públicos y gratuitos (MQTT sobre WebSocket), por si el servidor no responde.
// Son públicos, así que todo va cifrado con una clave que sale del código de la sala; allí solo se ve ruido.
window.Reserva = (() => {
  const URLS = window.RESERVAS || ['wss://broker.emqx.io:8084/mqtt', 'wss://broker.hivemq.com:8884/mqtt'];
  const enc = new TextEncoder(), dec = new TextDecoder(), hex = b => Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
  const azar = n => hex(crypto.getRandomValues(new Uint8Array(n))), claves = new Map();
  const claveDe = sala => {
    if (!claves.has(sala)) claves.set(sala, (async () => {
      const k = await crypto.subtle.importKey('raw', enc.encode(sala), 'PBKDF2', false, ['deriveBits']);
      const b = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode('stop-musical'), iterations: 100000 }, k, 384));
      return { tema: 'stopmusical/' + hex(b.slice(0, 16)), k: await crypto.subtle.importKey('raw', b.slice(16), 'AES-GCM', false, ['encrypt', 'decrypt']) };
    })());
    return claves.get(sala);
  };
  const cifrar = async (k, m) => { const iv = crypto.getRandomValues(new Uint8Array(12)), c = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, enc.encode(JSON.stringify(m)))); const r = new Uint8Array(12 + c.length); r.set(iv); r.set(c, 12); return r; };
  const descifrar = async (k, b) => JSON.parse(dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b.slice(0, 12) }, k, b.slice(12))));
  const campo = x => { const b = typeof x === 'string' ? enc.encode(x) : x; return [b.length >> 8, b.length & 255, ...b]; };
  const paquete = (tipo, cuerpo) => { const l = []; let n = cuerpo.length; do { l.push(n % 128 | (n > 127 ? 128 : 0)); n = Math.floor(n / 128); } while (n); return new Uint8Array([tipo, ...l, ...cuerpo]); };

  // Una conexión. o: { oye: temas, adios: [tema, mensaje] que se envía solo si se corta, listo, llega(mensaje), cierra }
  function abrir(url, sala, o) {
    let ws = null, k, tema, pulso = 0, resto = new Uint8Array(0), cerrado = false, avisado = false, sale = Promise.resolve(), entra = Promise.resolve();
    const fin = () => { if (avisado) return; avisado = true; clearInterval(pulso); clearTimeout(tope); try { ws?.close(); } catch {} o.cierra?.(); };
    const tope = setTimeout(fin, 7000), pon = b => { if (ws?.readyState === 1) ws.send(b); };
    const yo = { get open() { return !avisado && ws?.readyState === 1; },
      send: (a, m) => { sale = sale.then(async () => pon(paquete(0x30, [...campo(tema + a), ...await cifrar(k, m)]))).catch(() => {}); },
      close: () => { if (cerrado) return; cerrado = true; sale.then(() => { pon(new Uint8Array([0xe0, 0])); fin(); }); } };
    const llega = (tipo, b) => {
      if (tipo >> 4 === 2) { if (b[1]) return fin(); pon(paquete(0x82, [0, 1, ...o.oye.flatMap(t => [...campo(tema + t), 0])])); pulso = setInterval(() => pon(new Uint8Array([0xc0, 0])), 20000); }
      else if (tipo >> 4 === 9) { clearTimeout(tope); if (!avisado) o.listo?.(); }
      else if (tipo >> 4 === 3) { const n = 2 + (b[0] << 8 | b[1]), c = b.slice(n + (tipo & 6 ? 2 : 0)); entra = entra.then(async () => { const m = await descifrar(k, c); if (!avisado && !cerrado) o.llega(m); }).catch(() => {}); }
    };
    (async () => {
      ({ k, tema } = await claveDe(sala)); const adios = o.adios && [...campo(tema + o.adios[0]), ...campo(await cifrar(k, o.adios[1]))]; if (cerrado || avisado) return;
      ws = new WebSocket(url, 'mqtt'); ws.binaryType = 'arraybuffer';
      ws.onopen = () => pon(paquete(0x10, [...campo('MQTT'), 4, adios ? 6 : 2, 0, 30, ...campo('sm' + azar(8)), ...(adios || [])]));
      ws.onmessage = e => {
        const j = new Uint8Array(resto.length + e.data.byteLength); j.set(resto); j.set(new Uint8Array(e.data), resto.length); resto = j;
        for (;;) { let n = 0, f = 1, i = 1; for (;; i++) { if (i >= resto.length) return; n += (resto[i] & 127) * f; f *= 128; if (!(resto[i] & 128)) break; if (i > 4) return fin(); }
          if (resto.length < i + 1 + n) return; const t = resto[0], b = resto.slice(i + 1, i + 1 + n); resto = resto.slice(i + 1 + n); llega(t, b); }
      };
      ws.onclose = ws.onerror = fin;
    })().catch(fin);
    return yo;
  }
  // Lado de la tele: escucha en un servicio, vuelve sola si se corta y maneja cada móvil como una conexión propia.
  function tele(url, sala, { listo, llega, sale }) {
    const cons = new Map(); let c = null, espera = 5000, reloj = 0, parada = false;
    const quita = (id, con) => { con.open = false; cons.delete(id); sale(con); };
    const conecta = () => {
      c = abrir(url, sala, { oye: ['/t'], adios: ['/todos', { t: '_sin' }], listo: () => { espera = 5000; c.send('/todos', { t: '_hola' }); listo(); },
        llega: d => { const id = String(d?.c || ''); if (!/^[a-f0-9]{16}$/.test(id)) return; let con = cons.get(id); if (d.x) return void (con && quita(id, con));
          if (!con) { if (cons.size >= 60) return; cons.set(id, con = { open: true, send: m => c.send('/m/' + id, m), close: () => { con.open = false; cons.delete(id); } }); } llega(con, d.m); },
        cierra: () => { for (const [id, con] of [...cons]) quita(id, con); if (!parada) { reloj = setTimeout(conecta, espera); espera = Math.min(espera * 2, 60000); } } });
    };
    conecta(); return { get open() { return !!c?.open; }, close: () => { parada = true; clearTimeout(reloj); c.close(); } };
  }
  // Lado del móvil.
  function movil(url, sala, { listo, llega, cierra }) {
    const id = azar(8), c = abrir(url, sala, { oye: ['/m/' + id, '/todos'], adios: ['/t', { c: id, x: 1 }], listo, llega, cierra });
    return { get open() { return c.open; }, send: m => c.send('/t', { c: id, m }), close: () => { if (c.open) c.send('/t', { c: id, x: 1 }); c.close(); } };
  }
  return { URLS, tele, movil };
})();
