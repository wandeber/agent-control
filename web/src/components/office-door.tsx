import styles from "./office-door.module.css";

// The two sliding panels sit in front of a traveler only while crossing the sill.
export function OfficeDoor({ onNewChat }: { onNewChat?: () => void }) {
  return (
    <div className={styles.door} data-office-door="" aria-hidden={onNewChat ? undefined : true}>
      <svg viewBox="0 0 84 100" preserveAspectRatio="none" shapeRendering="crispEdges">
        <path fill="#533e4e" d="M0 0h84v100H0z"/>
        <path fill="#332936" d="M3 9h78v88h3v3H0v-3h3z"/>
        <path fill="#956556" d="M5 10h74v87H5z"/>
        <path fill="#d39871" d="M5 10h74v2H5zM5 13h2v84H5zM77 13h2v84h-2z"/>
        <path fill="#493142" d="M8 14h68v83H8z"/>
        <path fill="#915b50" d="M10 16h64v81H10z"/>
        <path fill="#c17d5c" d="M18 16h48v81H18z"/>
        <path fill="#f3ba79" d="M21 21h42v62H21z"/>
        <path fill="#804957" d="M26 28h32v39H26z"/>
        <path fill="#543c54" d="M28 30h28v37H28z"/>
        <path fill="#c68060" d="M32 36h20v7H32zM32 47h20v3H32z"/>
        <path fill="#fff3b7" d="M30 17h24v4H30z"/>
        <path fill="#82515a" d="M10 75h7v-4h5v-6h40v6h5v4h7v22H10z"/>
        <path fill="#dda06a" d="M10 85h6v-5h6v-5h5v-7h30v7h5v5h6v5h6v12H10z"/>
        <path fill="#ffdb94" d="M10 93h10v-4h44v4h10v4H10zM30 73h24v2H30zM24 80h36v2H24z"/>
        <path fill="#382936" d="M24 3h36v8H24z"/>
        <path fill="#a16f60" d="M25 3h34v2H25z"/>
        <path fill="#2a293a" d="M29 5h26v5H29z"/>
        <path className={styles.light} d="M34 6h16v3H34z"/>
        <path fill="#d19069" d="M1 97h82v2H1z"/>
        <path fill="#fbc187" d="M7 97h70v1H7z"/>
      </svg>
      <svg className={styles.panels} viewBox="0 0 64 81" preserveAspectRatio="none" shapeRendering="crispEdges">
        {[0, 1].map(side =>
          <g key={side} className={side ? styles.right : styles.left}>
            <g transform={side ? "translate(64 0) scale(-1 1)" : undefined}>
              <path fill="#362836" d="M0 0h32v81H0z"/>
              <path fill="#845357" d="M0 1h30v79H0z"/>
              <path fill="#ac7060" d="M3 2h25v74H3z"/>
              <path fill="#c78868" d="M3 2h25v2H3zM27 4h2v71h-2z"/>
              <path fill="#613f4a" d="M6 9h19v33H6zM5 53h20v20H5z"/>
              <path fill="#3c3547" d="M7 10h17v30H7z"/>
              <path fill="#425169" d="M9 12h13v26H9z"/>
              <path fill="#698098" d="M9 12h13v5H9zM9 24h4v-4h4v-3h5v4h-4v4h-4v4H9z"/>
              <path fill="#bc8872" d="M9 31h13v2H9zM9 36h13v2H9z"/>
              <path fill="#d39169" d="M6 42h19v2H6zM6 73h19v2H6z"/>
              <path fill="#995d53" d="M7 55h16v16H7z"/>
              <path fill="#c18061" d="M7 55h16v2H7z"/>
              <path fill="#573e45" d="M20 44h6v8h-6z"/>
              <path fill="#f5c27e" d="M21 45h4v5h-4z"/>
              <path fill="#ffdf92" d="M21 45h4v2h-4z"/>
              <path fill="#5f4950" d="M1 77h28v2H1z"/>
            </g>
          </g>
        )}
      </svg>
      {onNewChat && <button type="button" className={styles.enter} title="Start a new chat" aria-label="Start a new chat"
        onClick={onNewChat}><span aria-hidden="true">+</span></button>}
    </div>
  );
}
