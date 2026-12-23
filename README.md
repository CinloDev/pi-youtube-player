<h1><img src="docs/readme/repo-title.svg" width="100%" alt="pi-youtube-player" /></h1>

<img src="docs/readme/neko-wave.png" width="48" align="absmiddle" alt="" /> **Extensión modular ultra-liviana para el arnés de agentes Pi (`@earendil-works/pi-coding-agent`)** que permite controlar tu sesión nativa de **YouTube Music** y **YouTube tradicional** (con tu cuenta **Premium**, cero anuncios y máxima fidelidad de audio/video) directamente desde la terminal y la sidebar interactiva, sin consumir memoria extra y con total aislamiento de medios.

<p align="center">
  <a href="#instalación-y-puesta-en-marcha"><img src="docs/readme/action-primary.svg" height="36" alt="01: Instalación" /></a>&nbsp;
  <a href="#comandos-slash-en-pi"><img src="docs/readme/action-secondary.svg" height="36" alt="02: Comandos /yt" /></a>
</p>

<p align="center">
  <img src="docs/readme/showcase-pi.png" width="100%" alt="pi-youtube-player en la sidebar de Pi con CUTE mostrando YouTube Music con Picture-in-Picture a la izquierda y YouTube Standard a la derecha" />
  <br />
  <sub>Sidebar interactiva en Pi + CUTE: YouTube Music con ventana flotante Picture-in-Picture y YouTube tradicional.</sub>
</p>

<img src="docs/readme/divider.svg" width="100%" alt="" />

## <img src="docs/readme/neko-idea.png" width="40" align="absmiddle" alt="" /> Visión y Filosofía

1. **Soporte Universal YouTube & YouTube Music:** No utiliza librerías de scraping ni APIs externas no oficiales. Se enlaza de forma segura y transparente con la pestaña que tengas abierta en tu navegador (`music.youtube.com` o `www.youtube.com`), adaptándose dinámicamente según la plataforma.
2. **Cero Consumo Adicional de Recursos:** No levanta navegadores headless ni instancias de Electron extra. La extensión se comunica mediante un WebSocket local minúsculo (<1 MB RAM, 0% CPU).
3. **Aislamiento Estricto de Medios:** A diferencia del protocolo genérico D-Bus/MPRIS de Linux (que mezcla Spotify, Netflix, Discord o llamadas), este reproductor se conecta **única y exclusivamente** con tu pestaña activa de YouTube.
4. **Desacoplado y Extensible:** La lógica vive en esta extensión independiente. Expone su estado y API a través de un `Symbol` global canónico (`Symbol.for('pi-youtube-player')`), lo que permite que cualquier tema (como `pi-cinlodev-cute`) o componente TUI dibuje controles interactivos y gestione clics del mouse sin acoplamiento.

## Características Principales

- **🌐 Soporte Dual Transparente:** Cambiá entre escuchar música en YouTube Music y ver un podcast o tutorial en YouTube tradicional; el reproductor detecta la pestaña activa automáticamente y mapea sus controles.
- **🎮 Controles Completos:** Play, Pausa, Siguiente tema/video, Anterior y control fino de Volumen con botones táctiles y anchos (`[ - ]` y `[ + ]`), sincronizados con la barra nativa y el reproductor de YouTube.
- **🔁 Modos de Repetición y Aleatorio:** Botones interactivos en la sidebar con soporte para Bucle cíclico (`[ 🔁 ]` para lista completa, `[ 🔂 ]` para un solo tema) y Aleatorio / Shuffle (`[ 🔀 ]`), conmutables con un clic de mouse o vía comandos de terminal. El panel Música de Herdr solo habilita estas acciones si la pestaña seleccionada expone un control y un estado legible; muestra lo observado, no un éxito inferido del envío.
- **📺 Ventana Flotante de Video (Picture-in-Picture Nativo):** Botón interactivo `[ 📺 ]` y comando `/yt pip` que abren o cierran al instante la ventana flotante nativa de video en vivo (con cambio inteligente de canción a video en Music y PiP directo en YouTube tradicional).
- **⏱️ Telemetría en Tiempo Real:** Barra de progreso dinámica que avanza segundo a segundo con el tiempo real de la pista actual.
- **📜 Cola Dinámica (Up Next / Playlist) Clickeable:** Ventana deslizante que detecta la canción o video que está sonando y lista los próximos 15 elementos (de la cola de Music, de una Playlist o de los recomendados de YouTube). Hacé clic con el mouse en cualquier elemento para reproducirlo al instante.
- **🔍 Búsqueda y Favoritos Directos:** Buscá y reproducí temas, videos o canales (`/yt search <query>`) y cargá tu playlist de canciones que te gustan (`/yt likes`) al instante.
- **🧹 Gestión de Cola:** Vaciá la lista (`/yt clear`) o eliminá canciones específicas (`/yt remove <#n>`).
- **🛡️ Arquitectura Segura Manifest V3 y Bypass de CSP:** El Service Worker (`background.js`) maneja el WebSocket local, mientras que un script dedicado en el `MAIN` world (`main-world.js`) interactúa de forma nativa con los controladores y stores internos sin ser bloqueado por la Content Security Policy de Google.
- **🔄 Daemon Centralizado Multi-Terminal:** Un servicio de fondo desacoplado (`daemon.js` / systemd) administra la conexión exclusiva con Chrome y retransmite a múltiples terminales de Pi en simultáneo sin conflictos de puertos.
- **⚡ Reconexión Silenciosa:** Si cerrás o recargás Pi o el navegador, la conexión se restablece sola en milisegundos sin tirar errores.

## <img src="docs/readme/neko-focused.png" width="40" align="absmiddle" alt="" /> Arquitectura General

<p align="center">
  <img src="docs/readme/architecture.svg" width="100%" alt="Arquitectura de pi-youtube-player: Google Chrome (Manifest V3) conectado por ws://127.0.0.1:7788 a pi-youtube-daemon, retransmitiendo a Pi + CUTE y Gentle Shell" />
</p>

## Instalación y Puesta en Marcha

### 1. Cargar la Mini Extensión en Chrome
1. Abrí Google Chrome y navegá a `chrome://extensions/`.
2. Activá el interruptor **"Modo de desarrollador"** (arriba a la derecha).
3. Hacé clic en **"Cargar descomprimida" (Load unpacked)**.
4. Seleccioná la carpeta `extension/` clonada en tu máquina local:
   ```sh
   <ruta-al-proyecto>/extension
   ```
5. Abrí `https://music.youtube.com/` o `https://www.youtube.com/`, poné play a cualquier canción o video y el reproductor se sincronizará automáticamente.

### 2. Iniciar el Daemon de Fondo (Systemd Service)
Para que todas las terminales de Pi compartan la música en simultáneo sin bloquear puertos:
```sh
# Compilar el proyecto
pnpm run build

# Iniciar el daemon como servicio de usuario
mkdir -p ~/.config/systemd/user
cp pi-youtube-daemon.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now pi-youtube-daemon
```

### 3. Habilitar la Extensión en Pi
Creá o agregá el loader en tu directorio de extensiones de Pi (`~/.pi/agent/extensions/pi-youtube-player.ts`):
```typescript
import activate from '<ruta-al-proyecto>/dist/index.js';
export default activate;
```

### 4. <img src="docs/readme/neko-cool.png" width="36" align="absmiddle" alt="" /> Panel opcional en Gentle Shell

<p align="center">
  <img src="docs/readme/showcase-gentle-shell.png" width="100%" alt="Panel YouTube Player en la pestaña YT de Gentle Shell mostrando YouTube Music con PiP a la izquierda y YouTube Standard con PiP a la derecha" />
  <br />
  <sub>Panel Violet Deck en la pestaña <code>YT</code> de Gentle Shell: YouTube Music y YouTube tradicional con Picture-in-Picture.</sub>
</p>

El panel **YouTube Player** muestra título, artista y progreso. La primera fila tiene anterior, reproducir/pausar y siguiente; la segunda, repetición (`↻`), volumen (`−`/`+`, en pasos de 5), aleatorio (`⇄`) y PiP (`▣`). Cuando hay espacio, `↻1` indica repetición de un tema y `•` indica que un modo está activo. Usa el mismo reproductor que `/yt`. Ocultar la pestaña no detiene la reproducción. La extensión normal y la sidebar de CUTE no necesitan ningún cambio.

Requiere el fork `CinloDev/gentle-shell` con registro compartido de paneles (PR #31 en adelante; el prefijo de `gshc` lo trae desde `gshcup`). El panel se registra solo en el registro global, sin variables de entorno ni imports de Shell:

```sh
gshc -e "<ruta-al-proyecto>/dist/gentle-shell-panel.js"
```

Para cargarlo siempre, agregá este loader al home que usa tu `gshc` (`~/.gentle-shell/agent/extensions/pi-youtube-player-panel.ts`):

```typescript
import activate from "<ruta-al-proyecto>/dist/gentle-shell-panel.js";

export default activate;
```

Ese punto de entrada también enciende el reproductor (`/yt`), así que no cargues `dist/index.js` en la misma sesión.

1. Usá una terminal de al menos 140 columnas. Abrí `/gentle:customize` → **Layout** → **Tabs: shown** → **Configure tabs**.
2. Elegí **Add custom tab**, nombrala `YT` y en **Assign content: YT** elegí **YouTube Player**. Cerrá el menú y hacé clic en `YT`.
3. Con el daemon y la extensión de Chrome de los pasos anteriores funcionando, reproducí un tema. Comprobá que avance el progreso y probá las dos filas de controles.
4. Mientras suena un tema, volvé a **Configure tabs** y cambiá `YT` a **off**. La música debe seguir. Volvé a **on** y abrí `YT`: debe mostrar el progreso actual.

Para usar Pi sin Shell, cargá el punto de entrada normal y probá `/yt status`:

```sh
pi --no-session --no-extensions -e "<ruta-al-proyecto>/dist/index.js"
```

## Comandos Slash en Pi

| Comando | Acción |
|---|---|
| `/yt` o `/yt toggle` | Alterna entre reproducir y pausar |
| `/yt play` / `/yt pause` | Reproduce o pausa explícitamente |
| `/yt next` o `/yt skip` | Salta a la siguiente canción |
| `/yt prev` o `/yt back` | Vuelve a la canción anterior |
| `/yt repeat` o `/yt loop` | Cicla modo bucle: desactivado ➡️ toda la lista (`🔁`) ➡️ canción actual (`🔂`) |
| `/yt shuffle` o `/yt random` | Alterna modo aleatorio (`🔀`) |
| `/yt pip` o `/yt video` | Abre o cierra la ventana flotante nativa de video (Picture-in-Picture) |
| `/yt vol <0-100>` | Ajusta el volumen al porcentaje exacto |
| `/yt vol +10` / `/yt vol -10` | Sube o baja el volumen en saltos de 10% |
| `/yt mute` | Alterna el mute de audio |
| `/yt search <query>` | Busca y reproduce inmediatamente un tema o artista |
| `/yt likes` | Carga y reproduce tu lista de "Canciones que te gustan" |
| `/yt queue` | Lista los próximos 15 temas en espera |
| `/yt <número>` | Salta directo a reproducir ese número de la cola |
| `/yt remove <#n>` | Quita la canción indicada de la cola de reproducción |
| `/yt clear` | Vacía la cola de reproducción |
| `/yt status` | Muestra un resumen de una sola línea de lo que está sonando |

## Documentación Técnica Adicional

<p>
  <a href="./ARCHITECTURE.md"><img src="docs/readme/card-architecture.svg" width="100%" alt="Arquitectura y Protocolo" /></a>
</p>

Protocolo WebSocket, adaptadores del DOM y sincronización entre Chrome, el daemon y Pi.

<p>
  <a href="./ROADMAP.md"><img src="docs/readme/card-roadmap.svg" width="100%" alt="Roadmap de Implementación" /></a>
</p>

Fases completadas, mejoras en curso y próximos pasos del proyecto.

## Licencia

[MIT](./LICENSE) © CinloDev

<img src="docs/readme/footer.svg" width="100%" alt="Tu música en la terminal, sin distracciones — CinloDev · YouTube Music & YouTube · Daemon WS · Pi & Gentle Shell" />
