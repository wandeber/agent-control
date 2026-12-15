// The skyline uses a fixed pattern so polling never moves the windows.
const blocks = [43,27,51,60,35,46,74,53,35,30,69,48,31,45,38,47,63,38,42,29,59,47,35,53,72,37,44,66];

export function City() {
  return <div className="office-city" aria-hidden="true">
    <svg viewBox="0 0 720 200" preserveAspectRatio="xMidYMin slice" shapeRendering="crispEdges">
      <path fill="#ffe5ae" d="M624 17h12v3h-7v4h-3v9h3v3h8v-2h3v4h-4v3h-12v-3h-5V21h5z"/>
      <path fill="#9c8aac" opacity=".63" d="M0 49h17v-6h28v-4h14v4h6v3h19v4h22v3H0zM82 58h31v3H82zM387 45h28v-6h16v3h19v4h17v3h-80zM537 67h12v-3h15v-3h18v5h23v4h-68zM674 50h20v-3h17v-4h13v9h-50z"/>
      <g fill="#f1d7bc">{Array.from({length:58},(_,i) => <rect key={i} x={i*139%720} y={5+i*29%66} width={i%13?1:2} height={i%13?1:2}/>)}</g>
      <path fill="#ffefc2" d="M154 24h1v2h2v1h-2v2h-1v-2h-2v-1h2zM353 35h1v2h2v1h-2v2h-1v-2h-2v-1h2zM682 11h1v2h2v1h-2v2h-1v-2h-2v-1h2z"/>
      <g fill="#4a456f">{blocks.map((h,i) => <path key={i} transform={"translate("+(i*27-12)+" "+(132-h)+")"} d="M0 0h8v-3h6v3h9v12h4v130H0z"/>)}</g>
      {blocks.map((h,i) => <g key={i} transform={"translate("+(i*27-4)+" "+(150-blocks[(i+7)%blocks.length])+")"}>
        <path fill="#292c50" d="M0 0h6v-5h1v5h8v-2h5v2h6v127H0z" />
        <path fill="#373958" d="M0 2h3v120H0zM5 2h19v1H5z"/>
        {Array.from({length:15},(_,j) => <rect key={j} x={5+j%3*7} y={5+Math.floor(j/3)*8} width={4} height={3} fill={(h+j*7)%11<4?"#dfa978":"#555077"}/>)}
      </g>)}
    </svg>
  </div>;
}

export function Rooftop() {
  return <div className="office-roof" aria-hidden="true">
    <svg viewBox="0 0 560 48" preserveAspectRatio="xMidYMax meet" shapeRendering="crispEdges">
      <g fill="#202238">
        <path d="M19 48V35h4V21h-3v-4h4v-3h6v-3h14v3h6v3h4v4h-3v14h3v13h-5v-8H24v8z"/>
        <path d="M27 37h3v3h3v2h4v3h4v3h-7v-3h-4v-3h-3zM39 42h4v-3h5v3h-3v3h-5v3h-3v-3h2z"/>
        <path d="M75 48V35h9v-8h8v9h7v12zM136 48V34h20v5h5v9zM440 48V34h8v-6h9v20zM478 48V36h28v12z"/>
        <path d="M515 48v-9h8V11h3v28h8v9zM515 19h19v2h-19zM519 14h11v2h-11zM518 28h13v2h-13z"/>
      </g>
      <path fill="#804d61" d="M25 21h24v13H25zM25 36h24v2H25zM28 17h19v2H28z"/>
      <path fill="#ce876b" d="M26 21h2v12h-2zM31 21h1v12h-1zM36 21h1v12h-1zM23 18h28v1H23z"/>
      <path fill="#47324d" d="M24 24h26v2H24zM24 31h26v2H24zM44 21h5v13h-5z"/>
      <path fill="#524762" d="M76 35h8v2h-8zM85 28h6v3h-6zM137 35h18v2h-18zM441 35h6v2h-6zM449 29h7v2h-7zM480 37h24v9h-24z"/>
      <path fill="#26263e" d="M483 39h18v1h-18zM483 42h18v1h-18zM483 45h18v1h-18z"/>
      <path className="office-beacon" fill="#ff936d" d="M522 7h5v5h-5z"/>
      <path fill="#ffe197" d="M523 7h3v2h-3z"/>
      <g transform="translate(345 34)" fill="#25233a">
        <path d="M0 14v-2h3V7h1V0h2v2h4V0h2v7h2v5h2v2z"/>
        <path className="office-tail" d="M13 11h5V8h3V4h3v6h-3v3h-8z"/>
        <path fill="#ffdd99" d="M5 4h1v1H5zM9 4h1v1H9z"/>
      </g>
    </svg>
  </div>;
}
