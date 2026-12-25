# Bingo 75 para red local

Aplicación web multijugador para una computadora anfitriona y teléfonos en la misma red. Incluye tómbola animada, código QR, cartones únicos, marcado manual, verificación asistida y resolución de empates.

## Estructura y stack

```text
Bingo/
├─ server/
│  ├─ index.js       Servidor HTTP, Socket.IO, QR y acceso por roles
│  └─ game.js        Reglas, cartones, sorteos y reclamos
├─ public/
│  ├─ index.html     Entrada de ambas vistas
│  ├─ app.js         Interfaz anfitrión y jugador
│  ├─ voice.js       Locución de las 75 bolas en español
│  └─ styles.css     Diseño responsivo y animaciones
├─ test/
│  └─ game.test.js   Pruebas de reglas
└─ package.json
```

Node.js 20 o superior, Express, Socket.IO y `qrcode`. El navegador no descarga recursos de Internet; después de instalar dependencias, la partida funciona sin conexión externa.

## Iniciar la partida en LAN

1. Instala [Node.js](https://nodejs.org/) en la computadora anfitriona.
2. Abre PowerShell en esta carpeta y ejecuta:

   ```powershell
   npm install
   npm start
   ```

3. La terminal muestra una **URL privada de anfitrión**, similar a `http://localhost:3000/?host=CLAVE`. Ábrela en la computadora que controla la partida. No compartas esa URL.
4. La pantalla del anfitrión muestra un QR y una dirección como `http://192.168.1.10:3000/play`. Los teléfonos deben estar en la misma red Wi-Fi o LAN. Escanean el QR o escriben esa dirección en su navegador. No necesitan instalar ninguna aplicación.
5. Los jugadores escriben su nombre y eligen entre 1 y 12 cartones. El anfitrión configura la figura y las opciones, pulsa **Guardar configuración** y luego **Iniciar partida**.
6. Usa **Sacar número** o configura un intervalo automático. Los jugadores marcan manualmente sus casillas y pulsan **¡BINGO!** cuando crean haber completado la figura. En su pantalla pueden abrir **Reglas rápidas**, elegir el sello **Clásico**, **Frijol** o **Arroz**, y tocar **⛶** para pantalla completa.

Si los teléfonos no conectan, comprueba que todos estén en la misma red, que el Wi-Fi no tenga aislamiento entre clientes y que el firewall de la computadora permita conexiones entrantes al puerto `3000` para Node.js. Si hay varias interfaces de red, el anfitrión puede cambiar la dirección que aparece en el QR. El servidor escucha en todas las interfaces IPv4. Puedes usar otro puerto con `$env:PORT=3001` antes de `npm start`.

## Jugar desde cualquier lugar durante unos días

En otra terminal, desde esta carpeta, ejecuta:

```powershell
npm run online
```

La primera vez se descarga `cloudflared` en `.tools/` desde [Cloudflare](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/). El comando detecta si Bingo ya está abierto y **conserva la partida**; si no lo está, también inicia el servidor. Crea un enlace público temporal `https://…trycloudflare.com/play` sin cuenta, dominio ni cambios en el router. Recarga la pantalla del anfitrión: el QR cambia automáticamente al enlace público. Los jugadores lo abren desde cualquier red en el navegador. El enlace también aparece en la terminal.

Mantén la computadora encendida y ambas terminales abiertas. Al detener `npm run online` con `Ctrl+C`, el QR vuelve a la dirección LAN. Si reinicias el túnel, se crea otro enlace y debes compartir el nuevo QR. Quien tenga el enlace público puede entrar como jugador; guarda en privado la URL del anfitrión. [Cloudflare indica](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/) que estos túneles son temporales y no tienen garantía de disponibilidad, por lo que convienen para partidas ocasionales.

## Reglas y verificación

- Cartón 5×5: B 1–15, I 16–30, N 31–45, G 46–60, O 61–75; centro libre. Todos los cartones de una ronda son únicos.
- El sello elegido por el jugador solo cambia cómo se ven sus marcas en ese dispositivo. Las marcas siguen guardadas en el servidor y no se colocan automáticamente.
- La sala muestra **En línea** solo cuando el teléfono mantiene actividad reciente. Al cerrar o dejar en segundo plano la página, pasa a **Desconectado**. El anfitrión puede pulsar **Expulsar** para retirar un jugador y sus cartones de la sala. Si tiene un reclamo en revisión, primero debe resolverlo.
- Figuras: línea horizontal o vertical, diagonal, cuatro esquinas, X, T, L, cruz, marco, cartón lleno o figura personalizada. En las figuras de línea basta cualquiera de las líneas posibles.
- Las bolas salen aleatoriamente sin repetirse. Durante la partida aparece la actual y las últimas cinco. El tablero completo aparece al verificar o finalizar.
- La tómbola gira dos segundos antes de revelar cada bola a todos. El tiempo para cantar empieza cuando aparece el número y la extracción automática respeta ese plazo. Si el anfitrión pausa, reinicia o recibe un bingo durante el giro, el giro se cancela sin gastar una bola.
- Pulsa el altavoz para activar los efectos de giro, caída de la bola y celebración del bingo. Cada pantalla controla su sonido. Cuando abras o recargues la página, toca el botón para habilitarlo.
- Pulsa **Voz** para oír la letra y el número de cada bola al salir, por ejemplo «Be, doce». Al activarla oirás la bola actual o una confirmación si aún no hay bola visible. **Repetir** lee la última bola solo en tu dispositivo, incluso con la voz automática apagada. No modifica el sorteo ni el tiempo para cantar. La voz y los efectos se activan por separado al abrir o recargar la página. Para jugar sin Internet, comprueba que el dispositivo tenga una voz en español instalada. En una misma habitación puedes activar la voz solo en la pantalla del anfitrión para evitar ecos.
- Al cantar bingo se pausa la tómbola. Durante cinco segundos se aceptan otros cantos de la misma bola. El anfitrión ve cada cartón, las marcas válidas en verde, las marcas de números no extraídos en rojo y si la figura se completó. Su decisión es final.
- **Rechazar** descarta ese reclamo; **Descalificar** impide que ese cartón vuelva a cantar en la ronda. Con varios reclamos confirmados, el anfitrión puede dividir el premio o sacar bolas de desempate. En un desempate siguen los cartones que contengan la bola extraída; si ninguno la contiene, siguen todos. Cuando queda uno, el anfitrión confirma.
- Después de otorgar un premio, la ronda queda pausada. Puede reanudarse para otro premio. La opción “un mismo cartón puede ganar varios premios” controla si ese cartón puede volver a cantar.
- El tiempo opcional para cantar comienza al sacar cada bola; `0` lo desactiva. Al pausar manualmente se conserva el tiempo restante.

## Sesiones y alcance

La clave de anfitrión se genera al iniciar el servidor. Cada jugador recibe un identificador privado en el almacenamiento de su navegador para recuperar sus cartones al reconectarse. Los cartones, marcas, sorteos y decisiones se mantienen en la memoria del servidor. **Si se cierra o reinicia el servidor, la partida actual se pierde** y las sesiones anteriores dejan de ser válidas. Está pensada para una red local de confianza.

## Pruebas

```powershell
npm test
```
