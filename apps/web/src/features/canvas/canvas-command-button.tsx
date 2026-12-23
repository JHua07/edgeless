import type { ComponentProps, ReactNode } from 'react'
import { CapsuleButton } from '../notebooks/editor-capsule'

export function CanvasCommandButton({ mobile, label, mobileLabel, icon, mobileIcon, ...props }: ComponentProps<'button'> & {
  mobile: boolean
  label: string
  mobileLabel: string
  icon: ReactNode
  mobileIcon?: ReactNode
}) {
  if (mobile) return <button {...props} type="button" className="button" title={props.title ?? label}>{mobileIcon ?? icon}{mobileLabel}</button>
  return <CapsuleButton {...props} label={label}>{icon}</CapsuleButton>
}

export function PdfUploadIcon() {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M4 13V4a2 2 0 0 1 2-2h8l5 5v6M14 2v5h5m-9 6V8m-2 2 2-2 2 2" />
    <path d="M2 21v-6h2.5a1.5 1.5 0 0 1 0 3H2m7 3v-6h1.5a3 3 0 0 1 0 6H9Zm8 0v-6h4m-4 3h3" />
  </svg>
}

export function MarkdownIcon() {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="2" y="5" width="20" height="14" rx="2" />
    <path d="M5.5 15V9l3 3 3-3v6m5-6v6m-2.5-2.5 2.5 2.5 2.5-2.5" />
  </svg>
}
