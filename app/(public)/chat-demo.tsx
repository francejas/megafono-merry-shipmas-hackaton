/**
 * Conversación de ejemplo con el bot, con los textos y botones que usa de verdad (src/bot/copy.ts y
 * src/reports/runner.ts). Es una ilustración: los botones no hacen nada.
 */
export function ChatDemo() {
  return (
    <figure className="chat" aria-labelledby="chat-cap">
      <div className="chat-head" aria-hidden="true">
        <span className="chat-avatar">
          <span className="beacon" />
        </span>
        <span>
          <b>Megáfono</b>
          <small>bot de avisos vecinales</small>
        </span>
      </div>
      <ol className="chat-log">
        <li className="msg msg-me" style={{ '--i': 0 } as React.CSSProperties}>
          <span className="msg-voice" aria-hidden="true">
            <span className="msg-play" />
            <span className="msg-wave" />
            <span className="msg-dur">0:12</span>
          </span>
          <span className="sr-only">Audio del vecino:</span>
          <q>Me robaron la moto recién, en Güemes y Alberti. Una Wave negra, patente A123BCD.</q>
          <time>14:21</time>
        </li>
        <li className="msg msg-bot" style={{ '--i': 1 } as React.CSSProperties}>
          <p>
            Esto es lo que entendí <b>(Robo de moto)</b>:
          </p>
          <dl className="msg-fields">
            <dt>Dónde</dt>
            <dd>Güemes y Alberti</dd>
            <dt>Cuándo</dt>
            <dd>Hoy, 14:15</dd>
            <dt>Vehículo</dt>
            <dd>Honda Wave negra</dd>
            <dt>Patente</dt>
            <dd className="plate">A123BCD</dd>
          </dl>
          <p>¿Está todo bien?</p>
          <span className="msg-btns">
            <span>Confirmar</span>
            <span>Corregir</span>
          </span>
          <time>14:21</time>
        </li>
        <li className="msg msg-me msg-tap" style={{ '--i': 2 } as React.CSSProperties}>
          Confirmar
          <time>14:22</time>
        </li>
        <li className="msg msg-bot" style={{ '--i': 3 } as React.CSSProperties}>
          <p>¿Podemos publicar tu mensaje tal cual lo escribiste?</p>
          <span className="msg-btns">
            <span>Sí, publicar</span>
            <span>No</span>
          </span>
          <time>14:22</time>
        </li>
        <li className="msg msg-me msg-tap" style={{ '--i': 4 } as React.CSSProperties}>
          Sí, publicar
          <time>14:22</time>
        </li>
        <li className="msg msg-bot msg-done" style={{ '--i': 5 } as React.CSSProperties}>
          <p>
            Listo, ya está en el mapa: <u>megafono-mdp.vercel.app/r/…</u>
          </p>
          <time>14:22</time>
        </li>
      </ol>
      <figcaption id="chat-cap" className="chat-cap">
        Así se ve un reporte de punta a punta. El vecino mandó un audio; el resto lo armó el bot.
      </figcaption>
    </figure>
  );
}
