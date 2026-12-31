import { createContext, useContext, type ReactElement } from 'react'
import {
  Tooltip,
  TooltipTrigger,
  TooltipPortal,
  TooltipContent,
} from '@/components/animate-ui/primitives/radix/tooltip'

export const PanelOpen = createContext(false)

export function Hint({ text, children }: { text: string; children: ReactElement }) {
  const modal = useContext(PanelOpen)
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      {!modal && (
        <TooltipPortal>
          <TooltipContent sideOffset={8} collisionPadding={12} className="hint">
            {text}
          </TooltipContent>
        </TooltipPortal>
      )}
    </Tooltip>
  )
}
