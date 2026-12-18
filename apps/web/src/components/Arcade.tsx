// A vaulted reading hall in one-point perspective. All receding edges
// share the same vanishing point, including the joints in the marble floor.
const span = (count: number) => Array.from({ length: count }, (_, i) => i);
const depths = [1.8, 1.14, .82, .632, .516, .435, .376, .331, .295];
const ribs = span(23).map(i => Math.PI * i / 22);

export function Arcade() {
  return (
    <svg className="arcade" viewBox="0 0 800 1000" preserveAspectRatio="xMidYMid slice"
      aria-hidden="true" fill="none" stroke="#60222a" strokeWidth="1.6">
      <defs>
        <pattern id="hatch" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(32)">
          <path d="M0 0V4" strokeWidth="2.3"/>
        </pattern>
        <pattern id="shade" width="6" height="6" patternUnits="userSpaceOnUse">
          <path d="M0 0H6 M0 3H6" strokeWidth="1"/>
        </pattern>
        <pattern id="reed" width="9" height="8" patternUnits="userSpaceOnUse">
          <path d="M1 0V8 M3 0V8" strokeWidth="1.2"/>
        </pattern>
        <g id="pier">
          <path fill="#f3e7cf" d="M-34 -295H34V220H-34Z"/>
          <path fill="url(#reed)" d="M-34 -295H34V220H-34Z"/>
          <path fill="url(#hatch)" d="M2 -284H34V218H2Z"/>
          <path fill="#60222a" d="M23 -285H34V207H23Z"/>
          <path fill="#f3e7cf" d="M-52 -330H52L46 -305Q35 -302 34 -279H-34Q-35 -302 -46 -305Z"/>
          <path fill="url(#hatch)" d="M-49 -319H49L36 -285H-35Z"/>
          {[-330,-319,-311,-285,-279,-273,188,194,201,211,222].map((y,i) => (
            <rect key={y} x={-52+i%6*3} y={y} width={104-i%6*6} height="5" fill="#f3e7cf"/>
          ))}
          <path fill="#f3e7cf" d="M-47 210H47V244H-47Z"/>
          <path fill="url(#shade)" d="M-46 216H46V240H-46Z"/>
          <rect x="-54" y="241" width="108" height="9" fill="#f3e7cf"/>
        </g>
        <g id="gallery">
          <path fill="#702534" d="M-900 -632L-94 -83V76L-900 731Z"/>
          {depths.slice(0,-1).map((d,i) => {
            const n = depths[i+1]!;
            const a = -310*d, b = -310*n;
            return (
              <g key={d}>
                <path fill="#e6c9a4" d={`M${a} ${230*d} V${-100*d} C${a} ${-340*d} ${b} ${-340*n} ${b} ${-100*n} V${230*n}Z`}/>
                <path fill="url(#hatch)" d={`M${a} ${230*d} V${-100*d} C${a} ${-340*d} ${b} ${-340*n} ${b} ${-100*n} V${230*n}Z`}/>
                <path fill="#f9edcf" d={`M${a+32*d} ${210*d} V${-100*d} Q${(a+b)/2} ${-295*n} ${b} ${-96*n} V${211*n}Z`}/>
              </g>
            );
          })}
          {depths.slice().reverse().map(d => <use key={d} href="#pier" transform={`scale(${d}) translate(-310 0)`}/>)}
          <path fill="#eddbbb" d="M-570 -710L-90 -112V-93L-570 -580Z"/>
          <path fill="url(#hatch)" d="M-570 -660L-90 -104V-98L-570 -608Z"/>
          {[-385,-373,-367,-361,-347,-335,-330].map((y,i) => (
            <path key={y} stroke={i%2 ? "#702534" : "#efdabc"} strokeWidth={i===4?10:5}
              d={`M-570 ${y*1.84} L-90 ${y*.29}`}/>
          ))}
        </g>
      </defs>
      <rect width="800" height="1000" fill="#efe2c8"/>
      <g transform="translate(400 665)">
        <path fill="url(#shade)" d="M-720 -850H720L90 -100H-90Z"/>
        {ribs.map(a => <path key={a} d={`M0 0 L${930*Math.cos(a)} ${-1140-930*Math.sin(a)}`}/>)}
        {depths.map((d,i) => (
          <g key={d} transform={`scale(${d}) translate(0 -380)`}>
            <path d="M-310 0A310 310 0 0 1 310 0" strokeWidth="30"/>
            <path d="M-310 0A310 310 0 0 1 310 0" stroke="#f4e5c8" strokeWidth="22"/>
            <path d="M-310 0A310 310 0 0 1 310 0" strokeWidth="11" strokeDasharray={i%2?"2 6":"1 3"}/>
            {ribs.map(a => <path key={a} strokeWidth="2.5" d={`M${296*Math.cos(a)} ${-296*Math.sin(a)} L${324*Math.cos(a)} ${-324*Math.sin(a)}`}/>)}
          </g>
        ))}
        <path d="M-96 76V-104A96 96 0 0 1 96 -104V76Z" fill="#f7ebcf" strokeWidth="5"/>
        <path d="M-73 71V-99A73 73 0 0 1 73 -99V71Z" fill="#bb6546" strokeWidth="6"/>
        <circle cy="-66" r="51" fill="#fbe4ad" stroke="none"/>
        {span(9).map(i => <path key={i} d={`M${i*16-64} -99V70`} strokeWidth="2.5"/>)}
        {span(6).map(i => <path key={i} d={`M-74 ${i*30-99}h148`} strokeWidth="3"/>)}
        {ribs.map(a => <path key={a} d={`M0 -99 L${72*Math.cos(a)} ${-99-72*Math.sin(a)}`}/>)}
        <path fill="#edddbf" d="M-103 65H103L760 450H-760Z"/>
        {span(19).map(i => <path key={i} d={`M${(i-9)*12} 65L${(i-9)*80} 433`}/>)}
        {depths.map((d,i) => (
          <g key={d}>
            <path d={`M${-355*d} ${d*250} h${710*d}`} strokeWidth={3*d}/>
            <path fill="url(#hatch)" stroke="none" d={`M${-355*d} ${d*250} h${(i%2?425:490)*d} l${-15*d} ${24*d}H${-385*d}Z`}/>
          </g>
        ))}
        <use href="#gallery"/>
        <use href="#gallery" transform="scale(-1 1)"/>
      </g>
    </svg>
  );
}
