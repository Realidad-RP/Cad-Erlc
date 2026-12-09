// Copia los fondos de la web (web/assets/fondo-*.jpg) a la carpeta del CAD
// (src/assets) para que el tema frío se vea igual en la página y en la app.
// Se ejecuta solo antes de "npm start" y "npm run build".
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const from = path.join(root, 'web', 'assets');
const to = path.join(root, 'src', 'assets');

const names = ['fondo-1.jpg', 'fondo-2.jpg', 'fondo-3.jpg'];
let copied = 0;

for (const name of names) {
  const src = path.join(from, name);
  if (!fs.existsSync(src)) continue;
  try {
    fs.copyFileSync(src, path.join(to, name));
    copied += 1;
  } catch (err) {
    console.warn(`[Fondos] No se pudo copiar ${name}: ${err.message}`);
  }
}

if (copied) console.log(`[Fondos] ${copied} imagen(es) copiadas a src/assets.`);
else console.log('[Fondos] No hay imágenes en web/assets (se usarán los degradados del tema).');
