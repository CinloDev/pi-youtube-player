<h1><img src="docs/readme/repo-title.svg" width="100%" alt="pi-youtube-player" /></h1>

<strong>Extensión modular ultra-liviana para controlar tu sesión nativa de YouTube Music y YouTube desde Pi y Gentle Shell, sin anuncios ni procesos pesados.</strong>

<p align="center">
  <a href="#inicio-rápido"><img src="docs/readme/action-primary.svg" height="36" alt="01: Inicio rápido" /></a>&nbsp;
  <a href="#comandos-yt"><img src="docs/readme/action-secondary.svg" height="36" alt="02: Comandos /yt" /></a>
</p>

<p align="center">
  <img src="./public/music-gs.png" alt="Panel YouTube Player en la pestaña YT de Gentle Shell controlando YouTube Music con ventana flotante Picture-in-Picture" width="320" />&nbsp;&nbsp;
  <img src="./public/music-gs2.png" alt="Panel YouTube Player en la pestaña YT de Gentle Shell controlando YouTube tradicional con ventana flotante Picture-in-Picture" width="320" />
  <br />
  <sub>Panel Violet Deck en Gentle Shell (<code>YT</code>) sincronizado con YouTube Music, YouTube estándar y Picture-in-Picture nativo.</sub>
</p>

<img src="docs/readme/divider.svg" width="100%" alt="" />

## <img src="docs/readme/neko-idea.png" width="40" align="absmiddle" alt="" /> Qué hace

`pi-youtube-player` enlaza tu navegador con la terminal mediante un WebSocket local (`ws://127.0.0.1:7788`), usando tu sesión activa y sin levantar navegadores headless ni instancias extra de Electron.

- **Soporte dual transparente:** detecta automáticamente si tenés abierto `music.youtube.com` o `www.youtube.com` y adapta los controles, la carátula y la cola de reproducción.
- **Aislamiento estricto de medios:** a diferencia de MPRIS/D-Bus, se conecta únicamente a tu pestaña de YouTube sin mezclarse con llamadas u otras apps.
- **Controles completos y cola interactiva:** play/pausa, siguiente/anterior, volumen, repetición (`↻` / `↻1`), aleatorio (`⇄`), progreso en tiempo real y cola clickeable de hasta 15 temas.
- **Picture-in-Picture nativo:** abre la ventana flotante de video con `/yt pip` o desde el panel, y mantiene el modo Video activo al cambiar de canción mientras el PiP está abierto.
- **Daemon multi-terminal y API desacoplada:** `pi-youtube-daemon` retransmite el estado a múltiples sesiones de Pi en paralelo y expone el reproductor vía `Symbol.for('pi-youtube-player')`.

## Inicio rápido

Requiere **Google Chrome** (o Chromium), **Node.js / pnpm** y **Pi** (`@earendil-works/pi-coding-agent`).

### 1. Cargar la extensión en Chrome

1. Abrí `chrome://extensions/` y activá el **Modo de desarrollador**.
2. Hacé clic en **Cargar descomprimida** (*Load unpacked*).
3. Seleccioná la carpeta `extension/` de este repositorio.
4. Abrí `https://music.youtube.com/` o `https://www.youtube.com/` y reproducí cualquier tema o video.

### 2. Compilar e iniciar el daemon (systemd)

```sh
pnpm run build
mkdir -p ~/.config/systemd/user
cp pi-youtube-daemon.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now pi-youtube-daemon
```

### 3. Habilitar en Pi

Creá el loader en `~/.pi/agent/extensions/pi-youtube-player.ts` apuntando a tu copia local:

```typescript
import activate from "<ruta-al-proyecto>/dist/index.js";

export default activate;
```

Para probarlo directo sin modificar tu configuración:

```sh
pi --no-session --no-extensions -e "$HOME/Projects/experiments/pi-youtube-player/dist/index.js"
```

## <img src="docs/readme/neko-cool.png" width="40" align="absmiddle" alt="" /> Panel en Gentle Shell

El panel **YouTube Player** (Violet Deck) muestra título, artista, progreso en vivo, fila de reproducción/volumen/modos y la cola interactiva. Ocultar la pestaña no detiene la música, y la extensión normal junto con la sidebar de CUTE siguen funcionando sin cambios.

Requiere `CinloDev/gentle-shell` con registro compartido de paneles (PR #31 en adelante). Para probarlo en una sesión:

```sh
gshc -e "$HOME/Projects/experiments/pi-youtube-player/dist/gentle-shell-panel.js"
```

Para cargarlo siempre, agregá este loader en `~/.gentle-shell/agent/extensions/pi-youtube-player-panel.ts` (este entrypoint ya activa `/yt`, así que no cargues `dist/index.js` en la misma sesión):

```typescript
import activate from "<ruta-al-proyecto>/dist/gentle-shell-panel.js";

export default activate;
```

1. En una terminal de al menos 140 columnas, abrí `/gentle:customize` → **Layout** → **Tabs: shown** → **Configure tabs**.
2. Elegí **Add custom tab**, nombrala `YT` y en **Assign content: YT** seleccioná **YouTube Player**.
3. Cerrá el menú y hacé clic en la pestaña `YT` para ver el panel sincronizado.

## Comandos /yt

| Comando | Acción |
| --- | --- |
| `/yt` o `/yt play` | Alterna entre reproducir y pausar |
| `/yt next` o `/yt skip` | Salta a la siguiente canción |
| `/yt prev` o `/yt back` | Vuelve a la canción anterior |
| `/yt repeat` o `/yt loop` | Cicla repetición: desactivada → lista (`🔁`) → tema actual (`🔂`) |
| `/yt shuffle` o `/yt random` | Alterna el modo aleatorio (`🔀`) |
| `/yt pip` o `/yt video` | Abre o cierra la ventana flotante Picture-in-Picture |
| `/yt vol <0-100>` | Ajusta el volumen al porcentaje exacto |
| `/yt vol +10` / `/yt vol -10` | Sube o baja el volumen en pasos de 10% |
| `/yt mute` | Alterna el silencio |
| `/yt search <query>` | Busca y reproduce un tema, video o artista |
| `/yt likes` | Carga y reproduce tu playlist de "Canciones que te gustan" |
| `/yt queue` | Lista los próximos 15 temas en cola |
| `/yt <número>` | Salta directo al ítem indicado de la cola |
| `/yt remove <#n>` | Quita un tema de la cola |
| `/yt clear` | Vacía la cola de reproducción |
| `/yt status` | Muestra un resumen de una línea de lo que está sonando |

## <img src="docs/readme/neko-focused.png" width="40" align="absmiddle" alt="" /> Arquitectura

```text
┌────────────────────────────────────────────────────────┐
│              Google Chrome (Manifest V3)               │
│     music.youtube.com (Music) / youtube.com (Video)    │
│                                                        │
│  ┌─ MAIN World (main-world.js) ─────────────────────┐  │
│  │  ytmusic-player-bar & movie_player API direct     │  │
│  └───────────────────▲──────────────────────────────┘  │
│                      │ window.postMessage              │
│  ┌─ ISOLATED World (content-script.js) ─────────────┐  │
│  │  MusicAdapter / StandardAdapter (Detección DOM)  │  │
│  └───────────────────▲──────────────────────────────┘  │
│                      │ chrome.runtime                  │
│  ┌─ Background Service Worker (background.js) ──────┐  │
│  │  Socket local + chrome.debugger para PiP nativo  │  │
│  └───────────────────▲──────────────────────────────┘  │
└──────────────────────┼─────────────────────────────────┘
                       │ ws://127.0.0.1:7788
┌──────────────────────▼─────────────────────────────────┐
│              pi-youtube-daemon (systemd)               │
│  - Servidor WebSocket centralizado                     │
│  - Descarga y caché de carátulas en /tmp               │
│  - Broadcast reactivo a múltiples terminales           │
└──────────▲─────────────────────────────────▲───────────┘
           │ ws://127.0.0.1:7788             │ ws://127.0.0.1:7788
┌──────────▼───────────────┐     ┌───────────▼───────────────┐
│   Pi / Gentle Shell 1    │     │   Pi / Gentle Shell 2    │
│   - Cliente WS ligero    │     │   - Cliente WS ligero     │
│   - Comandos /yt         │     │   - Comandos /yt          │
│   - Panel Violet Deck    │     │   - Panel Violet Deck     │
└──────────────────────────┘     └───────────────────────────┘
```

## Documentación

<p>
  <a href="./ARCHITECTURE.md"><img src="docs/readme/card-architecture.svg" width="520" alt="Arquitectura y Protocolo" /></a>
</p>

Detalle del protocolo WebSocket, adaptadores del DOM y sincronización entre Chrome, el daemon y Pi.

<p>
  <a href="./ROADMAP.md"><img src="docs/readme/card-roadmap.svg" width="520" alt="Roadmap de Implementación" /></a>
</p>

Fases completadas, mejoras en curso y próximos pasos del reproductor.

## Licencia

[MIT](./LICENSE) © CinloDev

<img src="docs/readme/footer.svg" width="100%" alt="Tu música en la terminal, sin distracciones — CinloDev · YouTube Music & YouTube · Daemon WS · Pi & Gentle Shell" />
