export function BrandMark({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 512 512" fill="none" aria-hidden="true">
      <g transform="translate(256 256) scale(0.8) translate(-256 -256)">
        <path
          d="M229 286C205 316 177 332 148 326C106 318 86 274 102 232C116 196 154 176 190 190C216 200 236 226 256 256C276 286 296 312 322 322C358 336 396 316 410 280C426 238 406 194 364 186C335 180 307 196 283 226"
          stroke="currentColor"
          strokeWidth="44"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </g>
    </svg>
  )
}
