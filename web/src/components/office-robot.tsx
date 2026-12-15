import styles from "./agent-character.module.css";
import { OfficeCoffee } from "./office-coffee";

// The speaker and microphone face inward. The receiver lives in the same
// coordinate system as the head, so it follows both the gait and facing.
export function OfficeReceiver({ id, custom = false }: { id: string; custom?: boolean }) {
  return <g className={styles.receiverLift}>
    {!custom && <g>
      <path fill="#293d56" d="M41 36h5v-2h3v-4h10v8h-3v4h-5v2H40z"/>
      <path fill="#91b4d8" d="M43 38h5v-2h3v-4h6v5h-3v3h-5v2h-6z"/>
      <path fill="#dbeaf8" d="M44 38h5v2h-5z"/>
    </g>}
    <g data-office-caller={id}>
      <path fill="#422738" d="M48 13h8v2h3v3h2v10h-2v4h-3v3h-5v3h-9v-2h-3v-6h3v-2h6v2h3v-3h3v-4h-6v-2h-2v-6h2z"/>
      <path fill="#bd4f4e" d="M49 15h6v2h3v3h1v7h-2v4h-3v2h-5v3h-6v-2h-2v-3h2v-1h4v2h5v-2h2v-3h2v-6h-7z"/>
      <path fill="#ff8964" d="M49 15h5v2h3v3h-8zM43 30h4v2h2v3h-6zM55 21h3v6h-3z"/>
      <path fill="#ffd29a" d="M49 15h5v2h-5zM43 30h4v2h-4z"/>
      <path fill="#803543" d="M48 16h2v5h-2zM41 32h2v3h-2z"/>
    </g>
    <g>
      <path fill={custom ? "#48323e" : "#283955"} d="M54 23h6v2h2v7h-2v2h-6v-2h-2v-7h2z"/>
      <path fill={custom ? "#dfa477" : "#a8c9ea"} d="M55 25h4v2h1v4h-2v1h-3v-2h-1v-4h1z"/>
      <path fill={custom ? "#ffe3bd" : "#e1efff"} d="M55 25h4v2h-4zM54 28h3v2h-3z"/>
    </g>
    <path className={styles.soundNear} fill="#ffde91" d="M61 14h2v2h2v6h-2v-5h-2z"/>
    <path className={styles.soundFar} fill="#ffce79" d="M63 9h2v2h2v3h2v7h-2v-6h-2v-3h-2z"/>
  </g>;
}

export function GoalReticle({ x = 0, y = 0 }: { x?: number; y?: number }) {
  return <g transform={`translate(${x} ${y})`} data-goal-reticle="">
    <path d="M-3-6H3v2h2v2h2v4H5v2H3v2h-6V4h-2V2h-2v-4h2v-2h2z" fill="#222c40" />
    <path d="M-3-4h6v1h2v2h2v2H5v2H3v1h-6V3h-2V1h-2v-2h2v-2h2z
      M-3-2v1h-1v2h1v1h6V1h1v-2H3v-1z" fill="#ffca78" fillRule="evenodd" />
    <path d="M-1-6h2v3h-2zm0 9h2v3h-2zm0-4h2v2h-2z" fill="#fff2b7" />
  </g>;
}

export function OfficeHeadset() {
  return <g data-office-headset="">
    <path d="M5 22v-7h3v-4h4V8h5V5h8V3h14v2h8v3h5v3h4v4h3v7h-5v-6h-3v-4h-5V9h-8V7H26v2h-8v3h-5v4h-3v6z" fill="#22283c" />
    <path d="M7 16h3v-4h4V9h5V7h7V5h12v2h7v2h5v3h4v4h3v4h-2v-3h-3v-4h-4v-3h-5V8H21v2h-5v3h-4v4H9v3H7z" fill="#7772b3" />
    <path d="M5 18h6v2h3v10h-3v3H5v-2H3V20h2zm45 0h8v2h3v11h-3v3h-8v-2h-3V21h3z" fill="#202638" />
    <path d="M6 20h5v2h1v7h-2v2H6v-2H5v-7h1zm45 0h6v2h2v8h-2v2h-6v-2h-2v-8h2z" fill="#4a4774" />
    <path d="M6 23h2v5H6zm46-1h4v2h-4zm4 2h2v5h-2zm-4 5h4v2h-4z" fill="#92f0e2" />
    <path d="M52 29h5v5h-4v3h-5v2h-8v-6h7v-2h5z" fill="#202638" />
    <path d="M53 30h2v3h-3v2h-5v2h-5v-2h5v-2h6z" fill="#8680b7" />
    <path d="M41 34h4v3h-4z" fill="#b9fff0" />
  </g>;
}

// Match the main robot's head bounds and neck joint so both variants use
// the same anchors for facing, coffee, walking and the headset.
function SubagentHead({ state, looking, seated, goalActive }: { state: string; looking?: boolean; seated: boolean; goalActive?: boolean }) {
  const eyeY = state === "waiting" ? 22 : 24;
  return <>
    <path d="M14 1h7v8h2v5H12V9h2zM40 1h7v8h2v5H38V9h2z" fill="#293d56"/>
    <path d="M16 3h3v7h-3zM42 3h3v7h-3z" fill="#ffe1a0"/>
    <path d="M21 7h20v3h6v4h5v5h3v7h-3v5h-6v4H17v-4h-5v-6H8v-6h4v-5h5v-4h4z" fill="#293d56"/>
    <path d="M22 9h18v3h6v4h4v4h3v5h-3v4h-6v4H19v-4h-5v-5h-4v-4h4v-4h5v-4h3z" fill="#ebad61"/>
    <path d="M22 10h18v2h-18zM18 14h5v2h-5zM14 19h4v3h-4z" fill="#fff1bc"/>
    <path d="M19 30h25v3H19zM44 13h3v4h-3zM48 23h3v5h-3z" fill="#bb774d"/>
    <path d="M15 23h5v2h-5zm29 0h4v2h-4z" fill="#694d4c"/>
    <g transform={`translate(${looking ? 39 : 32} ${eyeY})`}>
      <path d="M-5-8H5v2h3v3h2v6H8v3H5v2H-5V6h-3V3h-2v-6h2v-3h3z" fill="#725343"/>
      <path d="M-4-6h8v2h3v8H4v2h-8V4h-3v-8h3z" fill="#26354a"/>
      {goalActive ? <GoalReticle /> : <g className={styles.robotEyes}>
        {state === "completed" ? <path d="m-4 0 4-3 4 3v2L0-1l-4 3z" fill="#95ffcb"/> : <>
          <path d="M-3-3h6v2h1v3H3v2h-6V2h-1v-3h1z" fill="var(--member-status,#a2ffe5)"/>
          <path d="M-2-2h3v2h-3z" fill="#effff3"/>
        </>}
      </g>}
    </g>
    {!seated && <g className={styles.robotBack}>
      <path d="M20 14h22v3h5v11h-5v4H20v-4h-5V17h5z" fill="#bd774a"/>
      <path d="M22 16h18v3h4v8h-4v3H22v-3h-4v-8h4z" fill="#e6a860"/>
      <path d="M23 20h16v2H23zm0 4h16v2H23z" fill="#725343"/>
      <path d="M28 34h11v10H28z" fill="#9c6749"/>
      <path d="M31 37h5v3h-5z" fill="#9ef3ce"/>
    </g>}
  </>;
}

export function OfficeRobot({ pose, state, phone, drinking, looking, variant, goalActive, voiceActive }: {
  pose: "standing" | "walking" | "seated" | "lounging";
  state: string;
  phone?: string;
  drinking?: boolean;
  looking?: boolean;
  variant?: "subagent";
  goalActive?: boolean;
  voiceActive?: boolean;
}) {
  const seated = pose === "seated";
  const lounging = pose === "lounging";
  const coffee = drinking && !phone && pose === "standing";
  const subagent = variant === "subagent";
  return <svg viewBox="0 0 64 64" className={styles.officeRobot} data-office-robot={subagent ? "subagent" : "main"}
    data-pose={pose} data-state={state} data-drinking={coffee || undefined} data-looking={looking || undefined} shapeRendering="crispEdges" aria-hidden="true">
    {!seated && !lounging && <ellipse cx="32" cy="58.5" rx="18" ry="3" fill="#19263c" opacity=".18" />}
    <g className={styles.robotGait}>
      {!seated && !lounging && <>
        <g className={styles.robotLeg} data-side="far">
          <path d="M33 42h10v9h-3v2h-7z" fill="#293d56" />
          <path d="M35 44h5v5h-5z" fill="#7e98b8" />
          <g className={styles.robotShin}>
            <path d="M33 48h9v4h4v5H33z" fill="#293d56" />
            <path d="M35 49h5v5h4v1h-9z" fill="#9ab4d6" />
          </g>
        </g>
        <g className={styles.robotLeg} data-side="near">
          <path d="M21 42h10v10H21z" fill="#293d56" />
          <path d="M23 44h6v6h-6z" fill="#adcae9" />
          <g className={styles.robotShin}>
            <path d="M21 48h10v4h5v5H21z" fill="#293d56" />
            <path d="M23 49h6v5h5v1H23z" fill="#b9d1ee" />
            <path d="M24 50h3v2h-3z" fill="#e1edfc" />
          </g>
        </g>
      </>}
      <g className={styles.robotBody}>
        {!seated && !phone && !coffee && <g className={styles.robotArm} data-side="far" data-office-hand="right">
          <path d="M41 34h7v3h3v6h2v5H42v-4h-1z" fill="#293d56" />
          <path d="M44 36h3v3h2v4h2v3h-6v-4h-1z" fill="#829fbd" />
        </g>}
        <path d="M21 31h22v4h2v10h-4v3H22v-3h-3V34h2z" fill="#293d56" />
        <path d="M23 33h18v3h2v7h-4v3H24v-3h-3v-7h2z" fill={subagent ? "#c98c55" : "#9ab9d7"} />
        <path d="M24 34h15v3H24z" fill={subagent ? "#ffe2a4" : "#deebfb"} />
        <path d="M32 38h7v5h-7z" fill="#293d56" />
        <path d="M34 39h3v2h-3z" fill="#79eccb" />
        {lounging && <g className={styles.lap}>
          <path fill="#293d56" d="M18 42h13v13H16v-8h2zM34 42h13v4h2v9H34z"/>
          <path fill="#84a0c2" d="M20 44h9v4h-9zM36 44h9v4h-9z"/>
          <path fill="#b9d1ea" d="M18 50h10v3H18zM36 50h11v3H36z"/>
          <path fill="#293d56" d="M37 37h10v3h3v7H37z"/>
          <path fill="#afc7df" d="M39 39h6v3h3v3h-9z"/>
        </g>}
        {seated ? <>
          <path d="M7 46h47v6H7z" fill="#24354d" />
          <path d="M10 48h39" stroke="#7193ac" strokeDasharray="3 2" strokeWidth="2" />
          <g className={styles.typingHand} data-office-hand="left">
            <path d="M12 37h10v11H10v-8h2z" fill="#293d56"/>
            <path d="M14 39h6v7h-8v-4h2z" fill="#c6def2"/>
          </g>
          {!phone && <g className={styles.typingHand} data-side="far" data-office-hand="right">
            <path d="M39 37h10v3h3v8H39z" fill="#293d56"/>
            <path d="M41 39h6v3h3v4h-9z" fill="#adcae9"/>
          </g>}
        </> : <g className={styles.robotArm} data-side="near" data-office-hand="left">
          <path d="M15 34h9v9h-2v5H12v-6h2v-6h1z" fill="#293d56" />
          <path d="M17 36h5v6h-2v4h-6v-3h2v-5h1z" fill="#adcae9" />
          <path d="M16 43h3v2h-3z" fill="#e3edfa" />
        </g>}
        <g className={styles.robotHead}>
          {subagent ? <SubagentHead state={state} looking={looking} seated={seated} goalActive={goalActive} /> : <>
          <path d="M29 5h4v7h-4z" fill="#293d56" />
          <path d="M27 1h8v6h-8z" fill="#293d56" />
          <path d="M29 2h4v3h-4z" fill="#79eccb" />
          <path d="M16 9h30v3h4v5h4v11h-4v4h-5v3H16v-3h-5v-4H8V17h3v-5h5z" fill="#293d56" />
          <path d="M17 11h28v3h3v5h4v7h-4v4h-4v3H17v-3h-4v-4h-3v-7h3v-5h4z" fill="#b0c9e5" />
          <path d="M17 12h26v3H17z" fill="#ebf4ff" />
          {looking ? <>
            <path d="M12 17h8v3h2v7h-2v2h-8z" fill="#6283a7"/>
            <path d="M14 20h4v5h-4z" fill="#b7ddf2"/>
            <path d="M29 16h19v3h4v9h-4v3H29v-3h-3v-9h3z" fill="#1e334b"/>
            <path d="M30 18h8v2h-8z" fill="#4a6382"/>
            {goalActive ? <GoalReticle x={43} y={24} /> : <>
              <path d="M37 21h3v5h-3zm10 0h3v5h-3z" fill="var(--member-status,#a2ffe5)"/>
              <path d="M41 26h2v1h2v-1h2v2h-6z" fill="#72dcc4"/>
            </>}
          </> : <>
            <path d="M19 17h27v3h3v7h-3v3H19v-3h-2v-7h2z" fill="#1e334b" />
            <path d="M22 18h10v2H22z" fill="#4a6382" />
            {goalActive ? <GoalReticle x={33} y={24} /> : <>
              <g className={styles.robotEyes}>
              {state === "completed" ? <path d="M24 25l3-3 3 3m8 0 3-3 3 3" fill="none" stroke="#95ffcb" strokeWidth="2"/> :
                <path d={state === "waiting" ? "M26 20h3v5h-3zm14 0h3v5h-3z" : "M26 22h3v5h-3zm14 0h3v5h-3z"} fill="var(--member-status,#a2ffe5)" />}
              </g>
              <path d="M32 26h2v1h3v-1h2v2h-7z" fill="#72dcc4" />
            </>}
          </>}
          {!seated && <g className={styles.robotBack}>
            <path fill="#8aa7c7" d="M17 14h28v2h4v3h3v7h-4v4h-4v3H17v-3h-4v-4h-3v-7h3v-3h4z"/>
            <path fill="#b6d1ed" d="M18 14h26v2h4v3h2v5h-3v3h-4v2H18v-2h-4v-3h-2v-5h2v-3h4z"/>
            <path fill="#6283a7" d="M18 19h2v2h-2zM42 19h2v2h-2zM21 25h20v2H21z"/>
            <path fill="#334766" d="M24 23h2v4h-2zM28 23h2v4h-2zM32 23h2v4h-2zM36 23h2v4h-2zM22 35h19v10H22z"/>
            <path fill="#728eb1" d="M24 36h15v7H24z"/>
            <path fill="#9ef3ce" d="M27 39h9v2h-9z"/>
          </g>}
          </>}
          {voiceActive && <OfficeHeadset />}
          {phone && <OfficeReceiver id={phone}/>}
        </g>
        {coffee && <OfficeCoffee kind="robot" />}
      </g>
    </g>
  </svg>;
}
