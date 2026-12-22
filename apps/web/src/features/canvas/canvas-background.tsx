import type { CanvasBackground } from '@edgeless/shared'
import { createContext, useContext } from 'react'
import { useEditor, useUniqueSafeId, useValue } from 'tldraw'

export const CanvasBackgroundMode = createContext<CanvasBackground>('plain')

export function backgroundScreenStep(mode: Exclude<CanvasBackground, 'plain'>, zoom: number) {
  const baseStep = mode === 'lines' ? 32 : 24
  const z = Number.isFinite(zoom) && zoom > 0 ? Math.max(0.02, Math.min(32, zoom)) : 1
  const scale = 2 ** Math.round(Math.log2(1 / z))
  return baseStep * scale * z
}

export function backgroundPatternTransform(camera: { x: number; y: number; z: number }, tile: number, half: number) {
  const { x, y, z } = camera
  if (!Number.isFinite(tile) || tile <= 0 || !Number.isFinite(half)) return 'translate(0 0)'
  const offset = (axis: number) => {
    const scaled = axis * z
    return z > 0 && Number.isFinite(z) && Number.isFinite(scaled) ? (scaled % tile) - half : 0
  }
  return `translate(${offset(x)} ${offset(y)})`
}

export function NotebookCanvasBackground() {
  const mode = useContext(CanvasBackgroundMode)
  return mode === 'plain'
    ? <div className="notebook-canvas-background" aria-hidden="true" />
    : <CanvasPattern mode={mode} />
}

function CanvasPattern({ mode }: { mode: Exclude<CanvasBackground, 'plain'> }) {
  const editor = useEditor()
  const camera = useValue('canvas background camera', () => editor.getCamera(), [editor])
  const id = useUniqueSafeId('notebook-background')
  const majorId = useUniqueSafeId('notebook-background-major')
  const step = backgroundScreenStep(mode, camera.z)
  const half = step / 2
  const majorStep = step * 5
  // Reduce the translation modulo the tile size to keep SVG coordinates small on long pans.
  const translate = (tile: number) => backgroundPatternTransform(camera, tile, half)

  return (
    <svg className="notebook-canvas-background" aria-hidden="true">
      <defs>
        <pattern id={id} width={step} height={step} patternUnits="userSpaceOnUse" patternTransform={translate(step)}>
          {mode === 'dots' && <circle cx={half} cy={half} r={1} fill="var(--line-strong)" />}
          {mode === 'lines' && <path d={`M0 ${half}H${step}`} stroke="var(--line)" shapeRendering="crispEdges" />}
          {mode === 'grid' && <path d={`M0 ${half}H${step}M${half} 0V${step}`} stroke="var(--line-soft)" shapeRendering="crispEdges" />}
        </pattern>
        {mode === 'grid' && (
          <pattern id={majorId} width={majorStep} height={majorStep} patternUnits="userSpaceOnUse"
            patternTransform={translate(majorStep)}>
            <path d={`M0 ${half}H${majorStep}M${half} 0V${majorStep}`} stroke="var(--line)" shapeRendering="crispEdges" />
          </pattern>
        )}
      </defs>
      <rect width="100%" height="100%" fill={`url(#${id})`} />
      {mode === 'grid' && <rect width="100%" height="100%" fill={`url(#${majorId})`} />}
    </svg>
  )
}
