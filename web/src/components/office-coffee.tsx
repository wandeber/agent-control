import styles from "./agent-character.module.css";

const sleeves = {
  robot: { outline: "#293d56", midtone: "#829fbd", light: "#adcae9", grip: "#deebfb" },
  corgi: { outline: "#5c342a", midtone: "#cd824f", light: "#efad6e", grip: "#ffe2b2" },
  custom: { outline: "#4a353a", midtone: "#a97974", light: "#d1a093", grip: "#f6d8b8" }
};

export function OfficeCoffee({ kind }: { kind: keyof typeof sleeves }) {
  const { outline, midtone, light, grip } = sleeves[kind];
  // The wrist holds the handle through the lift. The elbow and wrist bend
  // separately so the mug stays level on the way up and tips only at the rim.
  return <g transform={kind === "robot" ? undefined : "translate(40 43) scale(.81 .78) translate(-44 -35)"}>
    <g className={styles.coffeeUpperArm}>
      <path d="M41 34h6v2h2v3h2v6h-6v-2h-2v-3h-2z" fill={outline} />
      <path d="M43 35h3v2h2v3h2v3h-3v-2h-2v-3h-2z" fill={midtone} />
      <path d="M43 35h3v2h-3z" fill={light} />
      <g className={styles.coffeeForearm}>
        <path d="M46 41h6v3h2v7h-5v-2h-2v-3h-1z" fill={outline} />
        <path d="M48 43h3v2h2v4h-3v-2h-2z" fill={midtone} />
        <g className={styles.coffeeWrist}>
          <g transform="translate(52 49)">
            <g className={styles.coffeeVapor}>
              <path className={styles.coffeeSteam} d="M-12-10v-2h2v-2h-1v-3h2v3h1v3h-2v1z" fill="#fff0db" />
              <path className={styles.coffeeSteam} d="M-6-10v-3h1v-2h-1v-3h2v3h1v3h-1v2z" fill="#ffe1b8" />
            </g>
            <path d="M-17-8h14v2h4v2h2v5H1v2h-4v2h-2v1h-9V4h-2V0h-1zM-2-3v3h2v-3z" fill="#472b34" fillRule="evenodd" />
            <path d="M-16-6h13v2h4v4h-2v-3h-2v3h-1v3h-2v1h-7V2h-1v-2h-2z" fill="#db8571" />
            <path d="M-15-7h11v2h-11z" fill="#ffdfb0" />
            <path d="M-13-7h6v1h-6z" fill="#674036" />
            <path d="M-14-4h3v5h-2v-2h-1zM-10 2h4v1h-4z" fill="#f7b487" />
            <path d="M-3-1h5v2h1v3H1v1h-4V4h-1V0h1z" fill={outline} />
            <path d="M-2 0h3v2h1v1H0v1h-2V3h-1V1h1z" fill={grip} />
            <path d="M-2 1h2v1h-2z" fill={light} />
          </g>
        </g>
      </g>
    </g>
  </g>;
}
