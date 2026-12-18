export function BrandMark() {
  return (
    <svg className="monogram" width="33" height="36" viewBox="0 0 33 36" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.2">
      {[2,6,10].map((x,i) => <path key={x} d={`M${x} 34V${16+i*2} a${14-i*4} ${14-i*4} 0 0 1 ${28-i*8} 0V34`}/>)}
      <path d="M13 34h7m-6-4h5m-4-4h3" strokeWidth="1.6"/>
    </svg>
  );
}
