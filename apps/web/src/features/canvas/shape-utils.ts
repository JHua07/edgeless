import { defaultShapeUtils } from 'tldraw'
import { EdgelessFileShapeUtil } from './edgeless-file-shape'
import { EdgelessLinkShapeUtil } from './shapes/link-card/link-shape'
import { EdgelessMarkdownShapeUtil } from './shapes/markdown/markdown-shape'
import { EdgelessMindmapShapeUtil } from './shapes/mindmap/mindmap-shape'

export const shapeUtils = [EdgelessFileShapeUtil, EdgelessMindmapShapeUtil, EdgelessMarkdownShapeUtil, EdgelessLinkShapeUtil]
// An explicit shape list describes the full sync schema, including built-in shapes.
export const syncedShapeUtils = [...defaultShapeUtils, ...shapeUtils]
