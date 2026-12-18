// Decorative linework, intentionally separate from quantitative charts.
export function Contours() {
  return (
    <svg className="contours" aria-hidden="true" viewBox="0 0 800 400" preserveAspectRatio="none" fill="none">
      {Array.from({length: 52}, (_, i) => (
        <path key={i} stroke="currentColor" strokeWidth="1.2"
          opacity={0.95 - i * 0.014}
          d={`M-10 ${176+i*5} C230 ${470-i*4}, 365 ${-80+i*9}, 550 ${140+i*3} S780 ${90+i*6}, 850 ${-90+i*8}`} />
      ))}
    </svg>
  );
}
