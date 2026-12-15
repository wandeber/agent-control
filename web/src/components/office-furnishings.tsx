import styles from "./office-scene.module.css";

// Small props occupy spare floor space without displacing desks or changing walking distances.
export function Furnishings({theme}: {theme:"audio" | "gallery" | "studio"}) {
  return <div className={styles.props} aria-hidden="true">
    <svg viewBox="0 0 196 70" shapeRendering="crispEdges">
      <g transform="translate(9 5)">
        <path fill="#3c2b43" opacity=".48" d="M4 57h35v4H4z"/>
        <path fill="#433244" d="M8 36h26v8h-2v9h-3v6H14v-5h-3V44H8z"/>
        <path fill="#ae675a" d="M10 38h22v4H10zM13 44h17v8h-3v5H16v-4h-3z"/>
        <path fill="#e9a978" d="M10 38h22v2H10zM13 44h3v7h-3zM16 51h2v5h-2z"/>
        <path fill="#344347" d="M19 38V28h-9v-3H5v-6H2v-8h9v3h5v5h3V9h3V4h4V1h8v9h-3v5h-4v3h-4v12h3v-6h5v-4h12v10h-6v4h-8v4z"/>
        <path fill="#52816a" d="M21 34V11h3V6h4V3h4v6h-3v5h-4v4h-2v16zM5 13h5v3h5v5h4v5h-7v-3H7v-6H5zM26 36v-5h3v-5h4v-4h8v6h-6v4h-7v4z"/>
        <path fill="#a2bc79" d="M24 7h3v6h-3zM27 5h4v2h-4zM5 13h5v3H5zM11 16h3v4h-3zM32 25h5v2h-5zM37 22h4v3h-4z"/>
      </g>
      {theme === "audio" ? <g transform="translate(70 4)">
        <path fill="#452f43" opacity=".5" d="M0 56h110v5H0z"/>
        <path fill="#342a3d" d="M5 9h23v50H5zM82 9h23v50H82zM30 33h50v11h-5v14h-5V44H40v14h-5V44h-5z"/>
        {[5,82].map(x=><g key={x} transform={"translate("+x+" 9)"}>
          <path fill="#57445a" d="M2 2h19v45H2z"/>
          <path fill="#836078" d="M2 2h19v2H2zM2 5h2v39H2z"/>
          <path fill="#24273d" d="M9 8h6v2h2v7h-2v2H8v-2H6v-7h3zM7 25h9v2h3v11h-3v3H7v-3H4V27h3z"/>
          <path fill="#b6937a" d="M9 11h5v5H9zM8 28h7v2h2v6h-2v2H8v-2H6v-6h2z"/>
          <path fill="#383651" d="M9 30h5v6H9z"/>
        </g>)}
        <path fill="#b17c6c" d="M31 35h48v6H31zM36 44h3v12h-3zM71 44h3v12h-3z"/>
        <path fill="#e7b78a" d="M31 35h48v2H31z"/>
        <path fill="#262b40" d="M34 22h42v13H34zM40 11h30v14H40z"/>
        <path fill="#67617d" d="M36 24h38v8H36zM42 13h26v8H42z"/>
        <path fill="#f3bc79" d="M44 16h9v3h-9zM67 26h5v4h-5z"/>
        <path fill="#e1cfb1" d="M37 26h26v5H37z"/>
        <path fill="#353248" d="M39 25h2v4h-2zM43 25h2v4h-2zM49 25h2v4h-2zM53 25h2v4h-2zM57 25h2v4h-2z"/>
      </g> : theme === "gallery" ? <g transform="translate(68 2)">
        <path fill="#493245" opacity=".5" d="M4 58h104v5H4z"/>
        <path fill="#463043" d="M7 11h47v31H7zM29 4h6v54h-6zM4 40h54v6H4zM14 46h8v7h-3v8h-9v-9h4zM42 46h8v6h4v9h-9v-8h-3z"/>
        <path fill="#ce8765" d="M6 41h50v3H6zM16 46h4v6h-3v7h-5v-6h4zM44 46h4v7h4v6h-5v-7h-3z"/>
        <path fill="#ffd7a4" d="M9 13h43v27H9z"/>
        <path fill="#7dafad" d="M11 15h39v23H11z"/>
        <path fill="#fdd790" d="M36 18h6v2h2v6h-2v2h-6v-2h-2v-6h2z"/>
        <path fill="#525270" d="M11 29h4v-4h4v-4h4v-3h4v5h4v5h4v4h15v6H11z"/>
        <path fill="#468078" d="M11 34h10v-3h10v2h9v-2h6v-5h4v12H11z"/>
        <path fill="#45334b" d="M67 39h42v17H67zM71 56h5v5h-5zM101 56h5v5h-5zM77 26h12v12H77z"/>
        <path fill="#c78368" d="M69 41h38v5H69zM71 48h34v6H71z"/>
        <path fill="#ffca92" d="M69 41h38v2H69zM85 49h6v2h-6zM80 14h2v12h-2zM85 19h2v7h-2z"/>
        <path fill="#5a8393" d="M79 28h8v9h-8zM94 33h9v5h-9zM79 13h4v5h-4z"/>
        <path fill="#fe9782" d="M84 15h4v5h-4zM94 33h9v2h-9z"/>
      </g> : <g transform="translate(68 16)">
        <path fill="#553946" d="M5 13h101v34H5zM9 47h4v4H9zM98 47h4v4h-4z"/>
        <path fill="#c38a69" d="M6 15h99v4H6zM8 41h95v3H8zM8 21h3v20H8zM52 21h4v20h-4zM99 21h4v20h-4z"/>
        <path fill="#f2bc8e" d="M6 14h99v2H6z"/>
        <path fill="#7b9989" d="M15 24h6v16h-6zM23 27h5v13h-5zM35 21h7v19h-7zM62 27h27v13H62z"/>
        <path fill="#de9376" d="M29 24h4v16h-4zM44 27h4v13h-4zM64 32h23v3H64zM74 2h21v11H74z"/>
        <path fill="#eacea3" d="M16 31h4v2h-4zM36 24h5v2h-5zM77 4h15v6H77z"/>
      </g>}
    </svg>
  </div>;
}
