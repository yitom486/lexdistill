import { useId } from 'react';

/** 今日任务插画。颜色由主题提供，图形不参与读屏和点击。 */
export function Landscape() {
  const id = useId();
  const trees = [[215,212,0.48],[238,218,0.8],[258,224,0.61],[274,221,0.41],
    [441,166,0.5],[453,164,0.82],[469,163,0.51],[482,163,0.63],
    [584,150,0.55],[600,145,0.8],[620,144,1.22],[641,136,0.66],[662,143,1.28]] as const;
  return (
    <svg viewBox="0 0 680 260" preserveAspectRatio="xMaxYMax meet" aria-hidden
      className="pointer-events-none absolute inset-y-0 right-0 h-full w-[75%] select-none">
      <defs>
        <linearGradient id={id+'sky'} x2="0" y2="1">
          <stop stopColor="var(--land-sky)" />
          <stop offset="0.55" stopColor="var(--land-haze)" />
        </linearGradient>
        <linearGradient id={id+'fade'}>
          <stop stopColor="var(--land-sky)" />
          <stop offset=".2" stopColor="var(--land-sky)" stopOpacity=".89" />
          <stop offset=".54" stopColor="var(--land-sky)" stopOpacity="0" />
        </linearGradient>
        <linearGradient id={id+'water'} x2="0" y2="1">
          <stop stopColor="var(--land-light)" />
          <stop offset=".9" stopColor="var(--land-water)" />
        </linearGradient>
        <g id={id+'pine'}>
          <path d="M0 -76L-9 -50L-5 -51L-15 -32L-9 -34L-20 -12L-12 -16L-23 -3Q0 3 21 -3L13 -16L19 -13L9 -35L14 -32L5 -51L9 -48Z" />
          <path d="M-2 -13H2V5H-2Z" />
        </g>
      </defs>
      <path fill={`url(#${id}sky)`} d="M0 0H680V260H0Z" />
      <circle cx="465" cy="84" r="48" fill="var(--land-sun)" opacity=".14" />
      <circle cx="465" cy="84" r="37" fill="var(--land-sun)" />
      <path fill="var(--land-light)" opacity=".8"
        d="M488 70q8 -5 17 -5q11 -14 25 -6q12 -18 33 -10q9 2 15 10q18 -3 34 11ZM293 54q8 -7 19 -6q14 -19 34 -2q16 -2 24 8ZM393 97q8 -8 19 -6q13 -9 27 0l21 6Z" />
      <path stroke="var(--land-shadow)" strokeWidth="1.8" strokeLinecap="round" fill="none"
        d="M362 77q6 -1 10 5q1 -6 8 -8M390 59q5 0 8 4q2 -5 7 -6M393 82q4 0 6 4q2 -5 6 -5" />
      <path fill="var(--land-far)" d="M0 119L121 108L197 57L260 100L288 89L380 134L421 107L451 126L540 72L574 95L629 48L680 69V260H0Z" />
      <path fill="var(--land-mid)" d="M0 74Q102 48 250 131Q300 151 365 122L458 151L554 118Q629 75 680 83V260H0Z" />
      <path fill="var(--land-near)" d="M0 108Q135 59 239 118T407 154Q475 123 520 139Q585 137 680 91V260H0Z" />
      <path fill={`url(#${id}water)`} d="M0 151H680V260H0Z" />
      <path fill="var(--land-light)" opacity=".8" d="M378 155h111l-56 4h-42ZM431 164h102l-72 3ZM313 173h97l-67 2ZM399 184h81l-41 3ZM472 199h113l-70 3ZM337 211h95l-61 2Z" />
      <path fill="var(--land-pine)" d="M0 102Q115 78 205 139Q285 154 377 161Q325 168 208 165L0 193ZM680 96Q621 120 562 138L465 157L680 167Z" />
      <path fill="var(--land-mid)" d="M680 139Q579 143 498 157L397 173Q551 182 680 179Z" />
      <path fill="var(--land-near)" d="M680 148Q537 159 477 174L680 189Z" />
      <g fill="var(--land-pine)">
        {trees.map(([x,y,s]) => <use key={x} href={'#'+id+'pine'} transform={`translate(${x} ${y}) scale(${s})`} />)}
      </g>
      <g transform="translate(501 123)">
        <path fill="var(--land-roof)" d="M48 6V-8H55V5ZM-5 18L14 -3H57L72 18Z" />
        <path fill="var(--land-light)" d="M0 17L15 1L30 17H67V40H0Z" />
        <path fill="var(--land-sun)" d="M30 17H67V40H30Z" />
        <path fill="var(--land-shadow)" d="M11 23H19V40H11ZM38 23H45V31H38ZM53 23H60V31H53ZM13 12H17V16H13Z" />
        <path stroke="var(--land-light)" opacity=".8" strokeWidth="3" fill="none" d="M51 -14Q52 -21 37 -23T22 -35" />
      </g>
      <path fill="var(--land-near)" d="M0 156Q120 157 204 180Q240 195 338 201Q411 206 468 260H0Z" />
      <path fill="var(--land-pine)" d="M0 172Q139 158 265 214T523 260H0ZM680 165Q625 195 559 210T363 260H680Z" />
      <path fill="var(--land-shadow)" d="M680 188Q602 203 560 228Q518 241 470 260H680Z" />
      <g fill="var(--land-shadow)">
        {[ [529,246,0.6],[553,232,1.06],[581,222,0.8],[605,231,1.48],[642,217,1.14],[673,228,1.9] ].map(
          ([x,y,s]) => <use key={x} href={'#'+id+'pine'} transform={`translate(${x} ${y}) scale(${s})`} />)}
      </g>
      <path fill={`url(#${id}fade)`} d="M-2 0H680V260H-2Z" />
    </svg>
  );
}
